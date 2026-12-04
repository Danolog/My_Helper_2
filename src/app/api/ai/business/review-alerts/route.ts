import { NextResponse } from "next/server";
import { generateText } from "ai";
import { eq, and, gte, lte, desc } from "drizzle-orm";
import { firstNameForReply, reviewCommentForModel } from "@/lib/ai/client-context";
import {
  aiErrorMessage,
  aiErrorResponse,
  assertUsableFinish,
  getChatModel,
  type ChatModel,
} from "@/lib/ai/model";
import { withCountedModelCall } from "@/lib/ai/counted-model-call";
import { isProAIError, requireProAI } from "@/lib/ai/helpers";
import { logger } from "@/lib/logger";
import { reviews, clients, employees, services, appointments } from "@/lib/schema";
import { frozenModuleResponse } from "@/lib/server/frozen-guard";
import { forSalon } from "@/lib/server/repository";

/** Nazwa funkcji AI w zapisie zużycia i w logu błędów modelu. */
const AI_FEATURE = "review_alerts";

/**
 * Severity classification for negative reviews.
 * - critical: 1-2 star reviews that require immediate attention
 * - warning: 3 star reviews that indicate areas for improvement
 */
type ReviewAlertSeverity = "critical" | "warning";

interface ReviewAlert {
  id: string;
  reviewId: string;
  rating: number;
  comment: string | null;
  clientName: string;
  employeeName: string;
  serviceName: string;
  appointmentDate: string | null;
  createdAt: string;
  severity: ReviewAlertSeverity;
  suggestedResponse: string;
  responseType: "ai" | "template";
}

/**
 * Returns a template-based response suggestion for a negative review.
 * Used as a fallback when AI generation is unavailable or fails.
 */
function getTemplateResponse(rating: number, clientName: string): string {
  if (rating <= 1) {
    return `Szanowny/a ${clientName}, bardzo przepraszamy za negatywne doświadczenie. Zależy nam na jakości naszych usług i chcielibyśmy naprawić tę sytuację. Prosimy o kontakt - chętnie omówimy, jak możemy to wynagrodzić.`;
  }
  if (rating <= 2) {
    return `Szanowny/a ${clientName}, dziękujemy za szczerą opinię. Przykro nam, że usługa nie spełniła Pana/Pani oczekiwań. Weźmiemy Pana/Pani uwagi pod rozwagę i dołożymy starań, aby poprawić jakość. Zapraszamy do kontaktu.`;
  }
  // Rating 3
  return `Szanowny/a ${clientName}, dziękujemy za opinię. Doceniamy feedback i będziemy pracować nad poprawą w obszarach, które Pan/Pani wskazał/a. Mamy nadzieję na kolejną wizytę.`;
}

/**
 * Attempts to generate a professional response using AI.
 * Falls back to a template response when the model call fails, the provider
 * content filter blocks the answer or the answer is empty: one failed
 * suggestion must not hide the whole list of alerts.
 *
 * The generated text is a reply addressed to the client who wrote the review,
 * so the request carries only the client's first name (`firstNameForReply`).
 * The full name (`clientName`) is used only by the template, built on the
 * server, and never reaches the model.
 */
async function generateResponseSuggestion(
  review: {
    rating: number;
    comment: string | null;
    /** Full client name for the template response; not sent to the model. */
    clientName: string;
    /** First name only, for the request to the model; `null` = no client line. */
    clientFirstName: string | null;
    serviceName: string;
  },
  model: ChatModel,
  salonId: string
): Promise<{ text: string; type: "ai" | "template" }> {
  try {
    // Jeden wiersz zużycia na każde wywołanie modelu, na które model
    // odpowiedział (także zablokowane i puste), przez withCountedModelCall.
    const text = await withCountedModelCall(
      salonId,
      AI_FEATURE,
      async () => {
        const result = await generateText({
          model,
          maxOutputTokens: 300,
          system: [
            "Jesteś asystentem salonu kosmetycznego/fryzjerskiego.",
            "Twoim zadaniem jest napisanie profesjonalnej, empatycznej odpowiedzi na negatywną opinię klienta.",
            "Odpowiedź musi być w języku polskim, z polskimi znakami, uprzejma i konstruktywna.",
            "Zachowaj długość do 3 zdań.",
          ].join(" "),
          prompt: [
            ...(review.clientFirstName ? [`Klient: ${review.clientFirstName}`] : []),
            `Usługa: ${review.serviceName}`,
            `Ocena: ${review.rating}/5`,
            `Komentarz: ${reviewCommentForModel(review.comment) ?? "(brak komentarza)"}`,
            "",
            "Napisz profesjonalną odpowiedź od właściciela salonu, która:",
            "- Odnosi się do konkretnych uwag klienta (jeśli podane)",
            "- Wyraża empatię i przeprosiny",
            "- Proponuje rozwiązanie lub zaprasza do kontaktu",
          ].join("\n"),
        });
        assertUsableFinish(result.finishReason);
        return result.text.trim();
      },
      { isUsable: (answer) => answer.length > 0 },
    );
    if (text) return { text, type: "ai" };
  } catch (error) {
    // Wspólny log błędu modelu: kod i status dostawcy, bez komunikatu wyjątku
    // i treści opinii. Tekst dla użytkownika nie jest potrzebny — alert
    // dostaje szablon.
    aiErrorMessage(error, { feature: AI_FEATURE, salonId });
  }
  return {
    text: getTemplateResponse(review.rating, review.clientName),
    type: "template",
  };
}

export async function GET(_request: Request) {
  // Druga linia obrony zamrożenia (pierwsza: src/proxy.ts).
  const frozen = frozenModuleResponse("reviews");
  if (frozen) return frozen;

  const gate = await requireProAI({ op: "text" });
  if (isProAIError(gate)) return gate;
  const { salonId } = gate;

  // Konfiguracja modelu przed odczytem danych i zapisem zużycia: brak projektu
  // albo klucz w pliku → 503 AI_UNAVAILABLE, bez zapytań do bazy.
  let model: ChatModel;
  try {
    model = getChatModel();
  } catch (error) {
    return aiErrorResponse(error, { feature: AI_FEATURE, salonId });
  }

  try {
    const now = new Date();
    const thirtyDaysAgo = new Date(now);
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    // Query negative reviews (rating <= 3) from the last 30 days,
    // joining with clients, employees, services, and appointments
    // to provide full context for each alert.
    const negativeReviews = await forSalon(salonId).raw((tx) =>
      tx
      .select({
        reviewId: reviews.id,
        rating: reviews.rating,
        comment: reviews.comment,
        reviewCreatedAt: reviews.createdAt,
        clientFirstName: clients.firstName,
        clientLastName: clients.lastName,
        employeeFirstName: employees.firstName,
        employeeLastName: employees.lastName,
        serviceName: services.name,
        appointmentStartTime: appointments.startTime,
      })
      .from(reviews)
      .leftJoin(clients, eq(reviews.clientId, clients.id))
      .leftJoin(employees, eq(reviews.employeeId, employees.id))
      .leftJoin(appointments, eq(reviews.appointmentId, appointments.id))
      .leftJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          eq(reviews.salonId, salonId),
          lte(reviews.rating, 3),
          gte(reviews.createdAt, thirtyDaysAgo)
        )
      )
      .orderBy(desc(reviews.createdAt))
      .limit(5)
    );

    const totalNegativeReviewsResult = await forSalon(salonId).raw((tx) =>
      tx
      .select({
        reviewId: reviews.id,
      })
      .from(reviews)
      .where(
        and(
          eq(reviews.salonId, salonId),
          lte(reviews.rating, 3),
          gte(reviews.createdAt, thirtyDaysAgo)
        )
      )
    );

    const totalNegativeReviews = totalNegativeReviewsResult.length;

    // Generate response suggestions for all reviews in parallel
    const responseResults = await Promise.allSettled(
      negativeReviews.map((review) => {
        const clientName = [review.clientFirstName, review.clientLastName]
          .filter(Boolean)
          .join(" ") || "Kliencie";
        const serviceName = review.serviceName || "usługa";

        return generateResponseSuggestion(
          {
            rating: review.rating!,
            comment: review.comment,
            clientName,
            clientFirstName: firstNameForReply({ firstName: review.clientFirstName }),
            serviceName,
          },
          model,
          salonId
        );
      })
    );

    // Build the alerts array by combining review data with generated responses
    const alerts: ReviewAlert[] = negativeReviews.map((review, index) => {
      const clientName = [review.clientFirstName, review.clientLastName]
        .filter(Boolean)
        .join(" ") || "Nieznany klient";
      const employeeName = [review.employeeFirstName, review.employeeLastName]
        .filter(Boolean)
        .join(" ") || "Nieprzypisany";
      const serviceName = review.serviceName || "Nieokreślona";

      // Extract the response from Promise.allSettled result
      const responseResult = responseResults[index] as
        | PromiseSettledResult<{ text: string; type: "ai" | "template" }>
        | undefined;
      let suggestedResponse: string;
      let responseType: "ai" | "template";

      if (responseResult && responseResult.status === "fulfilled") {
        suggestedResponse = responseResult.value.text;
        responseType = responseResult.value.type;
      } else {
        // If the promise was rejected or result is missing, fall back to template
        suggestedResponse = getTemplateResponse(review.rating!, clientName);
        responseType = "template";
      }

      const severity: ReviewAlertSeverity =
        review.rating !== null && review.rating <= 2 ? "critical" : "warning";

      return {
        id: `review-alert-${review.reviewId}`,
        reviewId: review.reviewId,
        rating: review.rating!,
        comment: review.comment,
        clientName,
        employeeName,
        serviceName,
        appointmentDate: review.appointmentStartTime
          ? review.appointmentStartTime.toISOString()
          : null,
        createdAt: review.reviewCreatedAt.toISOString(),
        severity,
        suggestedResponse,
        responseType,
      };
    });

    return NextResponse.json({
      success: true,
      alerts,
      totalNegativeReviews,
      generatedAt: now.toISOString(),
    });
  } catch (error) {
    logger.error("[AI Review Alerts] Error", { error: error });
    return NextResponse.json(
      { error: "Failed to generate review alerts" },
      { status: 500 }
    );
  }
}
