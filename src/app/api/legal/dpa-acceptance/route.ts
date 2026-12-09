import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import { requiredLegalVersions } from "@/lib/legal/acceptance";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { DPA_NOT_PUBLISHED_CODE, DPA_VERSION_MISMATCH_CODE } from "@/lib/legal/dpa-acceptance";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireSalonStaff } from "@/lib/salon-context";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { legalAcceptances, salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/**
 * POST /api/legal/dpa-acceptance — akceptacja bieżącej wersji umowy powierzenia (DPA)
 * przez właścicielkę salonu, z ekranu importu klientek (#840/#841). Zastępuje ręczny
 * wpis po kontakcie z pomocą: dowodem jest wiersz `legal_acceptances` z kontem z sesji.
 *
 * Bramki jak w trasach importu: 401 bez sesji, 403 rola inna niż właścicielka
 * (`roles: []`), 404 konto bez salonu, 403 `SALON_READ_ONLY`. Salon i konto wyłącznie
 * z sesji (body `.strict()`: `salonId` w treści → 400).
 *
 * Body `{ version }`: musi równać się bieżącej wersji DPA z rejestru dokumentów
 * (`requiredLegalVersions()`, ta sama co bramka importu i zakup planu). Inna → 409
 * `DPA_VERSION_MISMATCH` z bieżącą wersją i odnośnikiem; dokumenty nieopublikowane →
 * 409 `DPA_NOT_PUBLISHED`. Zapisywana jest wersja z serwera.
 *
 * Zapis w jednej transakcji forSalon (rola bez BYPASSRLS, kontekst salonu): wiersz salonu
 * `FOR UPDATE` (równoległe akceptacje po kolei), potem — tylko gdy salon nie ma jeszcze
 * wiersza DPA tej wersji — INSERT (document `dpa`, source `settings` = akceptacja
 * w panelu; para mieści się w istniejących CHECK-ach, bez migracji). Czas nadaje baza.
 * Ponowienie tej samej wersji: 200 z czasem pierwszej akceptacji, bez nowego wiersza.
 *
 * Log: id salonu, wersja i czy powstał wiersz — bez id konta i bez danych osobowych.
 */

/** Tylko właścicielka — `roles: []` wyklucza recepcję i pracownika. */
const OWNER_ONLY = { roles: [] } as const;

/** Akceptacja w panelu salonu (to samo źródło co informacja salonu w ustawieniach). */
const SOURCE = "settings";

const acceptSchema = z
  .object({ version: z.string().trim().min(1, "Brak wersji umowy").max(64, "Nieznana wersja umowy") })
  .strict();

type AcceptResult =
  | { kind: "not_found" }
  | { kind: "accepted"; acceptedAt: Date; created: boolean };

export async function POST(request: Request) {
  let salonId: string | undefined;
  try {
    const guard = await requireSalonStaff(OWNER_ONLY);
    if (guard.error) return guard.error;
    salonId = guard.ctx.salonId;
    const { userId } = guard.ctx;

    const salonReadOnly = await requireWritableSalon(salonId);
    if (salonReadOnly) return salonReadOnly;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ success: false, error: "Nieprawidłowe dane żądania" }, { status: 400 });
    }
    const parsed = parseBody(acceptSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });

    // Flaga włączona przy DPA bez wersji to błąd konfiguracji: wyjątek → 500.
    const required = requiredLegalVersions();
    if (required === null) {
      return NextResponse.json(
        {
          success: false,
          code: DPA_NOT_PUBLISHED_CODE,
          error: "Umowa powierzenia nie jest jeszcze opublikowana",
        },
        { status: 409 }
      );
    }
    const version = required.dpa;
    if (parsed.data.version !== version) {
      logger.info("[DPA Acceptance API] Stale version rejected", { salonId });
      return NextResponse.json(
        {
          success: false,
          code: DPA_VERSION_MISMATCH_CODE,
          error: "Umowa powierzenia zmieniła się. Przeczytaj aktualną wersję i zaakceptuj ją jeszcze raz",
          dpaVersion: version,
          dpaHref: LEGAL_DOCUMENTS.dpa.href,
        },
        { status: 409 }
      );
    }

    const sid = salonId;
    const result = await forSalon(sid).raw(async (tx): Promise<AcceptResult> => {
      const [salon] = await tx
        .select({ id: salons.id })
        .from(salons)
        .where(eq(salons.id, sid))
        .limit(1)
        .for("update");
      if (!salon) return { kind: "not_found" };

      const [existing] = await tx
        .select({ acceptedAt: legalAcceptances.acceptedAt })
        .from(legalAcceptances)
        .where(
          and(
            eq(legalAcceptances.salonId, sid),
            eq(legalAcceptances.document, "dpa"),
            eq(legalAcceptances.version, version)
          )
        )
        .limit(1);
      if (existing) return { kind: "accepted", acceptedAt: existing.acceptedAt, created: false };

      const [row] = await tx
        .insert(legalAcceptances)
        .values({ salonId: sid, userId, document: "dpa", version, source: SOURCE })
        .returning({ acceptedAt: legalAcceptances.acceptedAt });
      if (!row) throw new Error("legal_acceptances: brak wiersza po zapisie");
      return { kind: "accepted", acceptedAt: row.acceptedAt, created: true };
    });

    if (result.kind === "not_found") {
      return NextResponse.json({ success: false, error: "Salon not found" }, { status: 404 });
    }

    logger.info("[DPA Acceptance API] Accepted", { salonId, version, created: result.created });
    return NextResponse.json({
      success: true,
      data: {
        accepted: true,
        version,
        acceptedAt: result.acceptedAt.toISOString(),
        created: result.created,
      },
    });
  } catch (error) {
    logger.error("[DPA Acceptance API] POST Error", { salonId, ...toErrorIdentity(error) });
    return NextResponse.json(
      { success: false, error: "Nie udało się zapisać akceptacji umowy powierzenia" },
      { status: 500 }
    );
  }
}
