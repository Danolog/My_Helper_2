import { NextRequest, NextResponse } from "next/server";
import { eq, and, isNull, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
import { renderEmailLayout, sendEmail } from "@/lib/email";
import { isDemoSalon } from "@/lib/demo-salon";
import { escapeHtml } from "@/lib/escape-html";
import { getUserSalonId } from "@/lib/get-user-salon";
import { logger } from "@/lib/logger";
import { strictRateLimit, getClientIp } from "@/lib/rate-limit";
import { requireWritableSalon } from "@/lib/salon-write-access";
import {
  clients,
  marketingConsents,
  newsletters,
  notifications,
} from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

const sendSchema = z.object({
  // Optional: send only to specific client IDs. If not provided, send to all consented.
  recipientIds: z.array(z.string().uuid()).optional(),
});

/**
 * POST /api/newsletters/[id]/send
 *
 * Send a saved newsletter to all consenting clients (or a subset).
 * In development mode, emails are logged to the console.
 * Each send attempt is recorded in the notifications table.
 * The newsletter is updated with sentAt and recipientsCount.
 *
 * Salon demo dostaje 409 `DEMO_SALON` przed jakimkolwiek odczytem i wysyłką.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // Rate limit: mass email sending is a sensitive operation
  const ip = getClientIp(request);
  const rateLimitResult = strictRateLimit.check(ip);
  if (!rateLimitResult.success) {
    return NextResponse.json(
      { success: false, error: "Zbyt wiele żądań. Spróbuj ponownie później." },
      { status: 429, headers: { "Retry-After": String(Math.ceil(rateLimitResult.reset / 1000)) } }
    );
  }

  const authResult = await requireAuth();
  if (isAuthError(authResult)) return authResult;

  const salonId = await getUserSalonId();
  if (!salonId) {
    return Response.json({ error: "Salon not found" }, { status: 404 });
  }
  const salonReadOnly = await requireWritableSalon(salonId);
  if (salonReadOnly) return salonReadOnly;

  // Strażnik przed odczytem i wysyłką: salon demo nie czyta odbiorców i nie
  // zapisuje sentAt, bo nic nie wychodzi. Blokada w sendEmail (salonId niżej)
  // jest drugą linią. Bez zapisu sentAt — nic nie wyszło.
  if (isDemoSalon(salonId)) {
    return Response.json(
      {
        error: "Salon demonstracyjny nie wysyła newsletterów do klientów.",
        code: "DEMO_SALON",
      },
      { status: 409 }
    );
  }

  const { id: newsletterId } = await params;

  // Parse request body
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const parsed = sendSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Nieprawidłowe dane",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 }
    );
  }

  const { recipientIds } = parsed.data;

  try {
    // Fetch newsletter
    const [newsletter] = await forSalon(salonId).raw((tx) =>
      tx
      .select()
      .from(newsletters)
      .where(
        and(
          eq(newsletters.id, newsletterId),
          eq(newsletters.salonId, salonId)
        )
      )
      .limit(1)
    );

    if (!newsletter) {
      return Response.json(
        { error: "Newsletter nie został znaleziony" },
        { status: 404 }
      );
    }

    // Get consented clients with email
    const allConsented = await forSalon(salonId).raw((tx) =>
      tx
      .select({
        clientId: clients.id,
        firstName: clients.firstName,
        lastName: clients.lastName,
        email: clients.email,
      })
      .from(marketingConsents)
      .innerJoin(clients, eq(marketingConsents.clientId, clients.id))
      .where(
        and(
          eq(marketingConsents.salonId, salonId),
          eq(marketingConsents.consentType, "email"),
          isNull(marketingConsents.revokedAt),
          isNotNull(clients.email)
        )
      )
    );

    // Filter to valid emails
    let recipients = allConsented.filter(
      (c) => c.email && c.email.trim().length > 0
    );

    // If specific recipientIds provided, filter further
    if (recipientIds && recipientIds.length > 0) {
      const idSet = new Set(recipientIds);
      recipients = recipients.filter((r) => idSet.has(r.clientId));
    }

    if (recipients.length === 0) {
      return Response.json(
        {
          error:
            "Brak odbiorców z aktywną zgodą na email. Dodaj zgody marketingowe dla klientów.",
        },
        { status: 400 }
      );
    }

    // Process email sends first (external side-effects stay outside the transaction)
    let sentCount = 0;
    let failedCount = 0;
    const sentDetails: {
      clientId: string;
      email: string;
      name: string;
      status: string;
    }[] = [];

    // Treść newslettera to zwykły tekst od salonu: escapowana, nowe linie jako <br/>.
    // Temat (title) escapuje renderEmailLayout.
    const escapedContent = escapeHtml(newsletter.content).replace(/\n/g, "<br/>");
    const newsletterHtml = renderEmailLayout(newsletter.subject, `<p>${escapedContent}</p>`);

    for (const recipient of recipients) {
      const fullName = `${recipient.firstName} ${recipient.lastName}`;
      const email = recipient.email || "";

      // salonId dla blokady salonu demo w sendEmail; wpis w notifications robi
      // trasa zbiorczo w transakcji niżej, więc sendEmail go nie zapisuje.
      const result = await sendEmail({
        to: email,
        salonId,
        recordNotification: false,
        subject: newsletter.subject,
        html: newsletterHtml,
        text: newsletter.content,
      });

      if (result.success) {
        sentCount++;
        sentDetails.push({
          clientId: recipient.clientId,
          email,
          name: fullName,
          status: "sent",
        });
      } else {
        logger.error("Newsletter send failed for client", {
          clientId: recipient.clientId,
          error: result.error,
        });
        failedCount++;
        sentDetails.push({
          clientId: recipient.clientId,
          email,
          name: fullName,
          status: "failed",
        });
      }
    }

    // Wrap all database writes in a transaction for atomicity:
    // - batch insert notification records for each recipient
    // - update the newsletter with sent timestamp and recipient count
    await forSalon(salonId).raw(async (tx) => {
      const notificationRows = sentDetails.map((detail) => ({
        salonId: salonId,
        clientId: detail.clientId,
        type: "email" as const,
        message:
          detail.status === "sent"
            ? `Newsletter: ${newsletter.subject}`
            : `Newsletter (failed): ${newsletter.subject}`,
        status: detail.status === "sent" ? ("sent" as const) : ("failed" as const),
        sentAt: detail.status === "sent" ? new Date() : undefined,
      }));

      if (notificationRows.length > 0) {
        await tx.insert(notifications).values(notificationRows);
      }

      await tx
        .update(newsletters)
        .set({
          sentAt: new Date(),
          recipientsCount: sentCount,
        })
        .where(and(eq(newsletters.id, newsletterId), eq(newsletters.salonId, salonId)));
    });

    return Response.json({
      success: true,
      message: `Newsletter wysłany do ${sentCount} odbiorców`,
      sentCount,
      failedCount,
      totalRecipients: recipients.length,
      details: sentDetails,
    });
  } catch (error) {
    logger.error("Newsletter send error", { error });
    return Response.json(
      { error: "Błąd podczas wysyłania newslettera" },
      { status: 500 }
    );
  }
}
