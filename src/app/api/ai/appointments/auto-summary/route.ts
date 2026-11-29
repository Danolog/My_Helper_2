import { generateText } from "ai";
import { eq, and, desc } from "drizzle-orm";
import { z } from "zod";
import { buildClientContext } from "@/lib/ai/client-context";
import {
  aiErrorResponse,
  assertUsableFinish,
  getChatModel,
  type ChatModel,
} from "@/lib/ai/model";
import {
  requireProAI,
  isProAIError,
  getSalonContext,
  trackAIUsage,
} from "@/lib/ai/openrouter";
import { logger } from "@/lib/logger";
import {
  appointments,
  clients,
  services,
  treatmentHistory,
  appointmentMaterials,
  products,
} from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/** Nazwa funkcji AI w zapisie zużycia i w logu błędów modelu. */
const AI_FEATURE = "auto_summary";

const requestSchema = z.object({
  appointmentId: z.string().uuid("Nieprawidlowy format ID wizyty"),
});

export async function POST(req: Request) {
  // Combined auth + salon + Pro plan check
  const proResult = await requireProAI();
  if (isProAIError(proResult)) return proResult;
  const { salonId } = proResult;

  // Parse request body
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      {
        error: "Invalid request",
        details: parsed.error.flatten().fieldErrors,
      },
      { status: 400 },
    );
  }

  const { appointmentId } = parsed.data;

  // Konfiguracja modelu przed odczytem danych i zapisem zużycia: brak projektu
  // albo klucz w pliku → 503 AI_UNAVAILABLE, bez zapytań do bazy.
  let model: ChatModel;
  try {
    model = getChatModel();
  } catch (error) {
    return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
  }

  try {
    // Fetch appointment with related data (client, service)
    const [appointmentData] = await forSalon(salonId).raw((tx) =>
      tx
        .select({
          appointment: appointments,
          client: clients,
          service: services,
        })
        .from(appointments)
        .leftJoin(clients, eq(appointments.clientId, clients.id))
        .leftJoin(services, eq(appointments.serviceId, services.id))
        .where(
          and(
            eq(appointments.id, appointmentId),
            eq(appointments.salonId, salonId),
          ),
        )
        .limit(1)
    );

    if (!appointmentData) {
      return Response.json(
        { error: "Wizyta nie zostala znaleziona" },
        { status: 404 },
      );
    }

    // Fetch treatment history for this appointment. treatment_history nie ma
    // wlasnej kolumny salon_id — izolacje wymusza polityka RLS posrednia
    // (EXISTS na appointments.salon_id, migracja 0005), aktywna w kontekscie raw().
    const treatments = await forSalon(salonId).raw((tx) =>
      tx
        .select()
        .from(treatmentHistory)
        .where(eq(treatmentHistory.appointmentId, appointmentId))
    );

    // Fetch materials used during this appointment (with product names).
    // appointment_materials rowniez bez salon_id — izolacja przez RLS posrednia.
    const materials = await forSalon(salonId).raw((tx) =>
      tx
        .select({
          quantityUsed: appointmentMaterials.quantityUsed,
          notes: appointmentMaterials.notes,
          productName: products.name,
          productUnit: products.unit,
        })
        .from(appointmentMaterials)
        .leftJoin(products, eq(appointmentMaterials.productId, products.id))
        .where(eq(appointmentMaterials.appointmentId, appointmentId))
    );

    // Fetch client's previous completed appointments (last 5) for context
    let previousAppointments: Array<{
      serviceName: string | null;
      startTime: Date;
      notes: string | null;
    }> = [];
    if (appointmentData.client) {
      previousAppointments = await forSalon(salonId).raw((tx) =>
        tx
          .select({
            serviceName: services.name,
            startTime: appointments.startTime,
            notes: appointments.notes,
          })
          .from(appointments)
          .leftJoin(services, eq(appointments.serviceId, services.id))
          .where(
            and(
              eq(appointments.clientId, appointmentData.client!.id),
              eq(appointments.salonId, salonId),
              eq(appointments.status, "completed"),
            ),
          )
          .orderBy(desc(appointments.startTime))
          .limit(5)
      );
    }

    const { salonName, industryLabel } = await getSalonContext(salonId);

    // Build context string for the AI prompt
    const contextParts: string[] = [];
    contextParts.push(`Salon: "${salonName}" (${industryLabel})`);
    contextParts.push(
      `Usluga: ${appointmentData.service?.name || "Nieznana"} (${appointmentData.service?.basePrice || "?"} PLN, ${appointmentData.service?.baseDuration || "?"} min)`,
    );

    // Linie klienta tylko przez pomocnik z białą listą pól.
    contextParts.push(
      ...buildClientContext(appointmentData.client, {
        labels: { preferences: "Preferencje klienta" },
      }),
    );
    if (appointmentData.appointment.notes) {
      contextParts.push(
        `Notatki z wizyty: ${appointmentData.appointment.notes}`,
      );
    }

    if (treatments.length > 0) {
      const treatmentInfo = treatments
        .map((t) => {
          const parts: string[] = [];
          if (t.recipe) parts.push(`Receptura: ${t.recipe}`);
          if (t.techniques) parts.push(`Techniki: ${t.techniques}`);
          if (t.notes) parts.push(`Notatki: ${t.notes}`);
          return parts.join("; ");
        })
        .join("\n");
      contextParts.push(`Historia zabiegu:\n${treatmentInfo}`);
    }

    if (materials.length > 0) {
      const materialsInfo = materials
        .map(
          (m) =>
            `${m.productName || "Nieznany"}: ${m.quantityUsed} ${m.productUnit || "szt."}${m.notes ? ` (${m.notes})` : ""}`,
        )
        .join(", ");
      contextParts.push(`Uzyte materialy: ${materialsInfo}`);
    }

    if (previousAppointments.length > 0) {
      const historyInfo = previousAppointments
        .map(
          (a) =>
            `${a.startTime.toLocaleDateString("pl-PL")}: ${a.serviceName || "?"}${a.notes ? ` - ${a.notes}` : ""}`,
        )
        .join("\n");
      contextParts.push(`Poprzednie wizyty klienta:\n${historyInfo}`);
    }

    const systemPrompt = `Jestes asystentem salonu "${salonName}" (${industryLabel}). Twoje zadanie to wygenerowac ustrukturyzowane podsumowanie wizyty na podstawie dostarczonych danych.

Zwroc odpowiedz w formacie JSON (i TYLKO JSON, bez dodatkowego tekstu):
{
  "keyPoints": ["punkt 1", "punkt 2", ...],
  "productRecommendations": ["rekomendacja 1", ...],
  "followUpTiming": "za X tygodni/dni - uzasadnienie",
  "fullSummary": "pelne podsumowanie w 3-5 zdaniach"
}

Zasady:
- Pisz TYLKO po polsku
- keyPoints: 3-5 kluczowych punktow z zabiegu (co zrobiono, jakie produkty, jakie techniki)
- productRecommendations: 1-3 produkty do domowej pielegnacji lub do nastepnej wizyty (bazuj na zabiegu i materialach)
- followUpTiming: sugerowany termin nastepnej wizyty z uzasadnieniem
- fullSummary: zwiezle podsumowanie calej wizyty
- Bazuj TYLKO na dostarczonych danych, nie wymyslaj
- Jezeli brakuje danych na dany punkt, wpisz "Brak danych"`;

    // Błąd dostawcy i odpowiedź zablokowana filtrem → polski tekst z kodem AI_*.
    // Błędy bazy wyżej zostają 500 z ogólnym tekstem trasy.
    let responseText: string;
    try {
      const result = await generateText({
        model,
        system: systemPrompt,
        prompt: contextParts.join("\n\n"),
        maxOutputTokens: 1000,
      });
      assertUsableFinish(result.finishReason);
      responseText = result.text.trim();
    } catch (error) {
      return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
    }

    // Parse JSON response from AI, with fallback for malformed output
    let summary;
    try {
      // Extract JSON even if AI wraps it in markdown code blocks
      const jsonMatch = responseText.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error("No JSON found in AI response");
      summary = JSON.parse(jsonMatch[0]);
    } catch {
      // Bez treści odpowiedzi: może zawierać dane klientki z notatek wizyty.
      logger.warn("[AI Appointments] Failed to parse AI summary as JSON", {
        salonId,
      });
      summary = {
        keyPoints: [responseText],
        productRecommendations: [],
        followUpTiming: "Brak danych",
        fullSummary: responseText,
      };
    }

    void trackAIUsage(salonId, AI_FEATURE);

    return Response.json({ success: true, summary });
  } catch (error) {
    logger.error("[AI Appointments] Error generating auto-summary", { error });
    return Response.json(
      { error: "Blad podczas generowania podsumowania. Sprobuj ponownie." },
      { status: 500 },
    );
  }
}
