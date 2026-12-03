import { NextResponse } from "next/server";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  AI_VISIT_SUMMARY_HISTORY_LIMIT,
  AI_VISIT_SUMMARY_KEY,
  AI_VISIT_SUMMARY_NOTICE_OUTDATED,
  AI_VISIT_SUMMARY_NOTICE_VERSION,
  readVisitSummaryOption,
  type VisitSummaryOptionChange,
} from "@/lib/ai/visit-summary-option";
import { parseBody } from "@/lib/api-validation";
import { logger } from "@/lib/logger";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { readSalonVisitSummaryOption } from "@/lib/server/visit-summary-option";

/**
 * /api/salon/ai-visit-summary — opcja podsumowania wizyty (AI) salonu.
 *
 * Włączenie to polecenie administratora danych (salonu), więc wydać je (PUT)
 * może wyłącznie właściciel salonu z sesji: recepcja i pracownik 403. Odczyt
 * (GET) ma każdy personel salonu, ale poza właścicielem tylko `{ enabled }`.
 * Salonu nie bierzemy z żądania (requireSalonStaff: 401 bez sesji, 404 konto
 * bez salonu).
 * Włączenie wymaga wersji ostrzeżenia równej bieżącej (inna — 409
 * `NOTICE_OUTDATED`); wyłączenie działa bez wersji.
 *
 * Zapis w `salons.settingsJson.aiVisitSummary` (bez migracji, jak `deposits`):
 * `{ enabled, noticeVersion, changedAt, changedBy, history }`. Z body tylko
 * `enabled`; resztę nadaje serwer — `changedBy` z sesji, `changedAt` z zegara
 * serwera, wersja ze stałej. Historia zmian (także wyłączeń) dopisywana w tym samym UPDATE,
 * najwyżej `AI_VISIT_SUMMARY_HISTORY_LIMIT` ostatnich wpisów.
 *
 * Bramka trasy podsumowania (`/api/ai/appointments/auto-summary`) czyta opcję
 * z bazy przy każdym żądaniu, więc zmiana działa od następnego użycia.
 * W logu tylko `salonId`, `enabled`, `noticeVersion`.
 */

/** Zapis tylko właściciel — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

/**
 * Body PUT. Pola spoza schematu (np. podrobione `changedBy`, `changedAt`)
 * schemat pomija. Włączenie bez wersji — 400; wersję porównuje trasa (409).
 */
const visitSummaryOptionSchema = z
  .object({
    enabled: z.boolean(),
    noticeVersion: z.string().max(32).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.enabled && v.noticeVersion === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["noticeVersion"],
        message: "Brak wersji ostrzeżenia. Odśwież stronę",
      });
    }
  });

function salonNotFound() {
  return NextResponse.json({ success: false, error: "Salon not found" }, { status: 404 });
}

/**
 * Nowa wartość klucza `aiVisitSummary` liczona w SQL z bieżącej kolumny:
 * wpis zmiany `||` `{ history }`, gdzie historia = (poprzednia tablica albo
 * `[]` przy obcym kształcie) `||` [wpis], z której zostaje
 * `AI_VISIT_SUMMARY_HISTORY_LIMIT` ostatnich elementów w kolejności.
 * Wynik idzie do `jsonb_set` w jednym UPDATE bez wcześniejszego odczytu, więc
 * równoległa zmiana (Postgres liczy wyrażenie na najnowszej wersji wiersza)
 * nie gubi wpisu, a inne klucze `settingsJson` zostają.
 */
function nextOptionValue(change: VisitSummaryOptionChange) {
  const entry = JSON.stringify(change);
  const previous = sql`${salons.settingsJson} -> ${AI_VISIT_SUMMARY_KEY}::text -> 'history'`;
  const appended = sql`(case when jsonb_typeof(${previous}) = 'array' then ${previous} else '[]'::jsonb end || jsonb_build_array(${entry}::jsonb))`;
  const history = sql`(select coalesce(jsonb_agg(h.entry order by h.pos), '[]'::jsonb) from jsonb_array_elements(${appended}) with ordinality as h(entry, pos) where h.pos > jsonb_array_length(${appended}) - ${AI_VISIT_SUMMARY_HISTORY_LIMIT}::int)`;
  return sql`${entry}::jsonb || jsonb_build_object('history', ${history})`;
}

/**
 * GET — stan opcji salonu z sesji, bez historii. Właściciel dostaje
 * `{ enabled, current, changedAt }`; recepcja i pracownik tylko `{ enabled }`
 * (interfejs wyłącza im przycisk podsumowania), bez daty i wersji.
 */
export async function GET() {
  try {
    // Każdy personel salonu z sesji; zakres odpowiedzi zależy od roli.
    const guard = await requireSalonStaff();
    if (guard.error) return guard.error;
    const { salonId, role } = guard.ctx;

    // Czytamy tylko poddrzewo opcji — reszta ustawień salonu jest tu zbędna.
    const option = await readSalonVisitSummaryOption(salonId);
    if (!option) return salonNotFound();

    return NextResponse.json({
      success: true,
      data: role === "owner" ? option : { enabled: option.enabled },
    });
  } catch (error) {
    logger.error("[AiVisitSummary API] GET Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się pobrać ustawienia podsumowania wizyty" },
      { status: 500 }
    );
  }
}

/**
 * PUT — body `{ enabled: boolean, noticeVersion?: string }`. Włączenie
 * wymaga `noticeVersion` (brak — 400) równej bieżącej (inna — 409
 * `NOTICE_OUTDATED`, bez zapisu). Odpowiedź w kształcie GET.
 */
export async function PUT(request: Request) {
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;
    const salonReadOnly = await requireWritableSalon(guard.ctx.salonId);
    if (salonReadOnly) return salonReadOnly;
    const { salonId, userId } = guard.ctx;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: "Nieprawidłowe dane żądania" },
        { status: 400 }
      );
    }

    const parsed = parseBody(visitSummaryOptionSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const { enabled, noticeVersion } = parsed.data;

    // Wersja porównywana wyłącznie ze stałą w kodzie.
    if (enabled && noticeVersion !== AI_VISIT_SUMMARY_NOTICE_VERSION) {
      logger.info("[AiVisitSummary API] Enable rejected: notice outdated", { salonId });
      return NextResponse.json(
        {
          success: false,
          code: AI_VISIT_SUMMARY_NOTICE_OUTDATED,
          error: "Treść ostrzeżenia została zmieniona. Odśwież stronę i przeczytaj ją ponownie",
        },
        { status: 409 }
      );
    }

    const change: VisitSummaryOptionChange = {
      enabled,
      noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
      changedAt: new Date().toISOString(),
      changedBy: userId,
    };

    // Zapis atomowy jednym UPDATE (jsonb_set): podmienia tylko klucz
    // `AI_VISIT_SUMMARY_KEY` (ścieżka jako parametr, nie tekst SQL).
    // salons: tabela nadrzędna — filtr jawny po id = salonId z sesji.
    const updated = await forSalon(salonId).raw((tx) =>
      tx
        .update(salons)
        .set({
          settingsJson: sql`jsonb_set(coalesce(${salons.settingsJson}, '{}'::jsonb), array[${AI_VISIT_SUMMARY_KEY}::text], ${nextOptionValue(change)})`,
        })
        .where(eq(salons.id, salonId))
        .returning({ id: salons.id })
    );
    if (updated.length === 0) return salonNotFound();

    logger.info("[AiVisitSummary API] Option changed", {
      salonId,
      enabled: change.enabled,
      noticeVersion: change.noticeVersion,
    });

    return NextResponse.json({
      success: true,
      data: readVisitSummaryOption({ [AI_VISIT_SUMMARY_KEY]: change }),
    });
  } catch (error) {
    logger.error("[AiVisitSummary API] PUT Error", { error });
    return NextResponse.json(
      { success: false, error: "Nie udało się zapisać ustawienia podsumowania wizyty" },
      { status: 500 }
    );
  }
}
