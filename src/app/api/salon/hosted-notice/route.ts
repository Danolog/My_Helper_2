import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { isDemoSalon } from "@/lib/demo-salon";
import {
  checkSalonNoticeData,
  CURRENT_SALON_NOTICE_TEMPLATE,
  type SalonNoticeMissing,
} from "@/lib/legal/salon-notice";
import {
  readHostedNoticeAcceptance,
  SALON_HOSTED_NOTICE_KEY,
  SALON_NOTICE_WITHDRAWN_VERSION,
  type HostedNoticeAcceptance,
} from "@/lib/legal/salon-notice/hosted";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { readSalonSellerLegalName } from "@/lib/salon-seller-legal-name";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { legalAcceptances, salons } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";

/**
 * /api/salon/hosted-notice — akceptacja (POST) i wycofanie (DELETE) informacji salonu
 * o danych klientów według wzoru MyHelpera (`@/lib/legal/salon-notice`).
 *
 * Tylko właściciel salonu z sesji (`roles: []`: recepcja i pracownik 403; salonu nie
 * bierzemy z żądania; 401 bez sesji, 404 konto bez salonu). Salon demo 409 `DEMO_SALON`,
 * salon tylko do odczytu 403 `SALON_READ_ONLY`.
 *
 * Jedna transakcja forSalon (rola bez BYPASSRLS, kontekst salonu): wiersz salonu
 * `FOR UPDATE`, wiersz historii w `legal_acceptances` (document `salon_notice`, source
 * `settings`, version = id wzoru albo `withdrawn`) i stan w `settingsJson.hostedNotice`
 * jednym `jsonb_set`. Czas akceptacji nadaje baza (`accepted_at` wiersza historii), ten
 * sam trafia do ustawień. Błąd którejkolwiek części cofa obie.
 *
 * POST `{ templateId }`: tylko bieżąca wersja wzoru (inna 409 `SALON_NOTICE_TEMPLATE_STALE`).
 * Brak danych wymaganych do publikacji: 409 `SALON_NOTICE_DATA_MISSING` z listą
 * `missing` z `checkSalonNoticeData` (pełna nazwa firmy z `settingsJson.sellerLegalName`,
 * nazwa salonu, e-mail, dane operatora). Ponowienie przy zaakceptowanej bieżącej wersji
 * zwraca stan bez nowego wiersza.
 *
 * DELETE: przy akceptacji dopisuje wiersz `withdrawn` i zeruje `hostedNotice` (JSON null,
 * odczyt traktuje jak brak). Uszkodzony stan (wartość, której czytnik nie uznaje za akceptację)
 * zeruje bez wiersza historii: akceptacji nie było, więc nie ma czego wycofywać. Bez akceptacji
 * i bez śmieci w kluczu 200 bez zapisu.
 */

/** Tylko właściciel — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

const DOCUMENT = "salon_notice";
const SOURCE = "settings";

const acceptSchema = z
  .object({ templateId: z.string().trim().min(1, "Brak wersji wzoru").max(64, "Nieznana wersja wzoru") })
  .strict();

type AcceptResult =
  | { kind: "not_found" }
  | { kind: "missing"; missing: SalonNoticeMissing[] }
  | { kind: "accepted"; acceptance: HostedNoticeAcceptance; created: boolean };

type WithdrawResult = { kind: "not_found" } | { kind: "withdrawn"; created: boolean; cleared: boolean };

function salonNotFound() {
  return NextResponse.json({ success: false, error: "Salon not found" }, { status: 404 });
}

function serverError(method: string, error: unknown, message: string) {
  logger.error(`[Hosted Notice API] ${method} Error`, { error });
  return NextResponse.json({ success: false, error: message }, { status: 500 });
}

/** Wspólne bramki: sesja właściciela, salon demo, tryb tylko do odczytu. */
async function ownerOfWritableSalon() {
  const guard = await requireSalonStaff(OWNER_ONLY);
  if (guard.error) return { error: guard.error };
  const { salonId, userId } = guard.ctx;
  if (isDemoSalon(salonId)) {
    return {
      error: NextResponse.json(
        {
          success: false,
          code: "DEMO_SALON",
          error: "Salon demonstracyjny nie publikuje informacji o danych klientów.",
        },
        { status: 409 }
      ),
    };
  }
  const salonReadOnly = await requireWritableSalon(salonId);
  if (salonReadOnly) return { error: salonReadOnly };
  return { salonId, userId };
}

/** Wiersz salonu zablokowany do końca transakcji (równoległa akceptacja i wycofanie po kolei). */
async function lockSalon(tx: DbTx, salonId: string) {
  const [row] = await tx
    .select({ name: salons.name, email: salons.email, settingsJson: salons.settingsJson })
    .from(salons)
    .where(eq(salons.id, salonId))
    .limit(1)
    .for("update");
  return row ?? null;
}

/**
 * Klucz ma wartość, której czytnik nie uznaje za akceptację (obcy kształt, zła data). Odczyt
 * i tak traktuje ją jak brak akceptacji, ale DELETE ją zeruje, żeby nie zostały śmieci.
 */
function hasDamagedHostedNotice(settingsJson: unknown): boolean {
  if (!settingsJson || typeof settingsJson !== "object" || Array.isArray(settingsJson)) return false;
  const raw = (settingsJson as Record<string, unknown>)[SALON_HOSTED_NOTICE_KEY];
  return raw !== undefined && raw !== null && readHostedNoticeAcceptance(settingsJson) === null;
}

/** Dopisuje wiersz historii; zwraca czas akceptacji nadany przez bazę. */
async function appendHistory(tx: DbTx, salonId: string, userId: string, version: string): Promise<Date> {
  const [row] = await tx
    .insert(legalAcceptances)
    .values({ salonId, userId, document: DOCUMENT, version, source: SOURCE })
    .returning({ acceptedAt: legalAcceptances.acceptedAt });
  if (!row) throw new Error("legal_acceptances: brak wiersza po zapisie");
  return row.acceptedAt;
}

/** Podmienia tylko klucz `hostedNotice` (null = wycofanie). */
async function writeHostedNotice(tx: DbTx, salonId: string, value: HostedNoticeAcceptance | null) {
  await tx
    .update(salons)
    .set({
      settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), '{hostedNotice}', ${JSON.stringify(value)}::jsonb)`,
    })
    .where(eq(salons.id, salonId));
}

/** POST — akceptacja bieżącej wersji wzoru przez właściciela. */
export async function POST(request: Request) {
  try {
    const gate = await ownerOfWritableSalon();
    if (gate.error) return gate.error;
    const { salonId, userId } = gate;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, error: "Nieprawidłowe dane żądania" }, { status: 400 });
    }
    const parsed = parseBody(acceptSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });

    const templateId = CURRENT_SALON_NOTICE_TEMPLATE;
    if (parsed.data.templateId !== templateId) {
      logger.info("[Hosted Notice API] Stale template rejected", { salonId });
      return NextResponse.json(
        {
          success: false,
          code: "SALON_NOTICE_TEMPLATE_STALE",
          error: "Treść informacji została zaktualizowana. Odśwież stronę",
          currentTemplateId: templateId,
        },
        { status: 409 }
      );
    }

    const result = await forSalon(salonId).raw(async (tx): Promise<AcceptResult> => {
      const salon = await lockSalon(tx, salonId);
      if (!salon) return { kind: "not_found" };

      const existing = readHostedNoticeAcceptance(salon.settingsJson);
      if (existing && existing.templateId === templateId) {
        return { kind: "accepted", acceptance: existing, created: false };
      }

      const check = checkSalonNoticeData({
        legalName: readSalonSellerLegalName(salon.settingsJson),
        salonName: salon.name,
        email: salon.email,
      });
      if (!check.ok) return { kind: "missing", missing: check.missing };

      const acceptedAt = await appendHistory(tx, salonId, userId, templateId);
      const acceptance: HostedNoticeAcceptance = {
        templateId,
        acceptedAt: acceptedAt.toISOString(),
        acceptedBy: userId,
      };
      await writeHostedNotice(tx, salonId, acceptance);
      return { kind: "accepted", acceptance, created: true };
    });

    if (result.kind === "not_found") return salonNotFound();
    if (result.kind === "missing") {
      logger.info("[Hosted Notice API] Acceptance rejected: data missing", { salonId, missing: result.missing });
      return NextResponse.json(
        {
          success: false,
          code: "SALON_NOTICE_DATA_MISSING",
          error: "Uzupełnij dane salonu, zanim zaakceptujesz informację o danych klientów",
          missing: result.missing,
        },
        { status: 409 }
      );
    }

    logger.info("[Hosted Notice API] Accepted", { salonId, templateId, created: result.created });
    return NextResponse.json({
      success: true,
      data: {
        accepted: true,
        templateId: result.acceptance.templateId,
        acceptedAt: result.acceptance.acceptedAt,
      },
    });
  } catch (error) {
    return serverError("POST", error, "Nie udało się zapisać akceptacji informacji o danych");
  }
}

/** DELETE — wycofanie akceptacji przez właściciela. */
export async function DELETE() {
  try {
    const gate = await ownerOfWritableSalon();
    if (gate.error) return gate.error;
    const { salonId, userId } = gate;

    const result = await forSalon(salonId).raw(async (tx): Promise<WithdrawResult> => {
      const salon = await lockSalon(tx, salonId);
      if (!salon) return { kind: "not_found" };
      if (!readHostedNoticeAcceptance(salon.settingsJson)) {
        if (!hasDamagedHostedNotice(salon.settingsJson)) return { kind: "withdrawn", created: false, cleared: false };
        await writeHostedNotice(tx, salonId, null);
        return { kind: "withdrawn", created: false, cleared: true };
      }

      await appendHistory(tx, salonId, userId, SALON_NOTICE_WITHDRAWN_VERSION);
      await writeHostedNotice(tx, salonId, null);
      return { kind: "withdrawn", created: true, cleared: true };
    });

    if (result.kind === "not_found") return salonNotFound();

    logger.info("[Hosted Notice API] Withdrawn", { salonId, created: result.created, cleared: result.cleared });
    return NextResponse.json({ success: true, data: { accepted: false } });
  } catch (error) {
    return serverError("DELETE", error, "Nie udało się wycofać akceptacji informacji o danych");
  }
}
