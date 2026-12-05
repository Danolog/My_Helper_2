import { NextResponse } from "next/server";
import { eq, and } from "drizzle-orm";
import { validateBody, clientReviewSchema } from "@/lib/api-validation";
import { requireAuth, isAuthError } from "@/lib/auth-middleware";
// ADR-001: ścieżka user-scoped (nie salon-scoped) — świadomie surowe db
import { db } from "@/lib/db";
import { DEMO_SALON_REVIEW_MESSAGE, demoSalonRefusal, isDemoSalon } from "@/lib/demo-salon";
import { logger } from "@/lib/logger";
import { appointments, reviews } from "@/lib/schema";
import { frozenModuleResponse } from "@/lib/server/frozen-guard";
import { isUniqueViolation } from "@/lib/subscription-predicates";

/**
 * Pola opinii zwracane klientce (GET i POST): te, które renderuje sekcja opinii
 * portalu (`ReviewInfo` w src/app/(client)/appointments/[id]/_types.ts). Jawna
 * lista zamiast całego wiersza: bez clientId (id karty salonu), salonId,
 * employeeId i nowych kolumn bez decyzji (kryterium 19, uwaga U2).
 */
const PORTAL_REVIEW_COLUMNS = {
  id: reviews.id,
  rating: reviews.rating,
  comment: reviews.comment,
  status: reviews.status,
  createdAt: reviews.createdAt,
};

/** One review per appointment: same 409 for the SELECT fast path and the unique-index race. */
function reviewAlreadyExists() {
  return NextResponse.json(
    { success: false, error: "Opinia dla tej wizyty została już wystawiona" },
    { status: 409 }
  );
}

// GET /api/client/appointments/[id]/review - Check if a review exists for this appointment
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("reviews");
  if (frozen) return frozen;

  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const userId = authResult.user.id;
    const { id } = await context.params;

    // Verify the appointment belongs to this user (bez notatek personelu: tylko id)
    const appointmentResult = await db
      .select({ id: appointments.id })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, id),
          eq(appointments.bookedByUserId, userId)
        )
      )
      .limit(1);

    if (!appointmentResult[0]) {
      return NextResponse.json(
        { success: false, error: "Wizyta nie została znaleziona" },
        { status: 404 }
      );
    }

    // Look for an existing review for this appointment
    const existingReview = await db
      .select(PORTAL_REVIEW_COLUMNS)
      .from(reviews)
      .where(eq(reviews.appointmentId, id))
      .limit(1);

    const review = existingReview[0] || null;

    return NextResponse.json({
      success: true,
      data: review,
    });
  } catch (error) {
    logger.error("[Client Review API] GET Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać opinii" },
      { status: 500 }
    );
  }
}

// POST /api/client/appointments/[id]/review - Submit a new review for a completed appointment
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("reviews");
  if (frozen) return frozen;

  try {
    const authResult = await requireAuth();
    if (isAuthError(authResult)) return authResult;

    const userId = authResult.user.id;
    const { id } = await context.params;

    // Parse and validate request body
    const body = await request.json();
    const validationError = validateBody(clientReviewSchema, body);
    if (validationError) {
      return NextResponse.json(validationError, { status: 400 });
    }
    const { rating, comment } = body;

    // Rating is optional (null for text-only reviews), but if provided must be 1-5
    const hasRating = rating !== null && rating !== undefined && rating !== 0;
    const hasComment = typeof comment === "string" && comment.trim().length > 0;

    if (!hasRating && !hasComment) {
      return NextResponse.json(
        { success: false, error: "Musisz podac ocene lub komentarz" },
        { status: 400 }
      );
    }

    if (hasRating && (typeof rating !== "number" || !Number.isInteger(rating) || rating < 1 || rating > 5)) {
      return NextResponse.json(
        { success: false, error: "Ocena musi być liczbą całkowitą od 1 do 5" },
        { status: 400 }
      );
    }

    // Fetch the appointment and verify ownership (pola potrzebne do zapisu opinii,
    // bez notatek personelu)
    const appointmentResult = await db
      .select({
        id: appointments.id,
        salonId: appointments.salonId,
        employeeId: appointments.employeeId,
        clientId: appointments.clientId,
        status: appointments.status,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, id),
          eq(appointments.bookedByUserId, userId)
        )
      )
      .limit(1);

    const appointment = appointmentResult[0];
    if (!appointment) {
      return NextResponse.json(
        { success: false, error: "Wizyta nie została znaleziona" },
        { status: 404 }
      );
    }

    // Salon demo: opinie demo są zmyślone, a prawdziwa opinia trafiłaby do
    // kartoteki pokazowej. Po sprawdzeniu własności wizyty (cudza = 404).
    if (isDemoSalon(appointment.salonId)) {
      return NextResponse.json(demoSalonRefusal(DEMO_SALON_REVIEW_MESSAGE), { status: 409 });
    }

    // Verify the appointment is completed
    if (appointment.status !== "completed") {
      return NextResponse.json(
        { success: false, error: "Opinie można wystawiać tylko dla zakończonych wizyt" },
        { status: 400 }
      );
    }

    // Fast path: a review already exists for this appointment
    const existingReview = await db
      .select({ id: reviews.id })
      .from(reviews)
      .where(eq(reviews.appointmentId, id))
      .limit(1);

    if (existingReview[0]) {
      return reviewAlreadyExists();
    }

    // Insert the new review with salonId and employeeId from the appointment.
    // Two concurrent requests can both pass the SELECT above; the partial unique
    // index reviews_appointment_id_uq rejects the second INSERT (23505) → 409.
    let newReview:
      | { id: string; rating: number | null; comment: string | null; status: string; createdAt: Date }
      | undefined;
    try {
      [newReview] = await db
        .insert(reviews)
        .values({
          salonId: appointment.salonId,
          employeeId: appointment.employeeId,
          appointmentId: appointment.id,
          clientId: appointment.clientId,
          rating: hasRating ? rating : null,
          comment: hasComment ? comment.trim() : null,
          status: "pending",
        })
        .returning(PORTAL_REVIEW_COLUMNS);
    } catch (insertError) {
      if (isUniqueViolation(insertError)) {
        return reviewAlreadyExists();
      }
      throw insertError;
    }

    logger.info(`[Client Review API] User ${userId} submitted review for appointment ${id}`,
      { rating: hasRating ? rating : null, hasComment, reviewId: newReview?.id });

    return NextResponse.json({
      success: true,
      data: newReview,
      message: "Opinia została dodana pomyślnie",
    });
  } catch (error) {
    logger.error("[Client Review API] POST Error", { error: error });
    return NextResponse.json(
      { success: false, error: "Nie udało się dodać opinii" },
      { status: 500 }
    );
  }
}
