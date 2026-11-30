import { eq, sql } from "drizzle-orm";
import {
  AI_VISIT_SUMMARY_KEY,
  readVisitSummaryOption,
  type VisitSummaryOption,
} from "@/lib/ai/visit-summary-option";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/**
 * Stan opcji podsumowania wizyty salonu z bazy (tylko serwer). Jedno miejsce
 * odczytu dla ustawień (`/api/salon/ai-visit-summary`) i bramki trasy
 * podsumowania (`/api/ai/appointments/auto-summary`).
 *
 * Czyta wyłącznie poddrzewo `settingsJson -> AI_VISIT_SUMMARY_KEY` przez
 * warstwę forSalon (salons: tabela nadrzędna — filtr jawny po id = salonId).
 * Klucz idzie jako parametr zapytania, nie jako tekst SQL. Bez pamięci
 * podręcznej: zmiana opcji działa od następnego odczytu.
 *
 * `null`, gdy wiersza salonu nie ma — wywołujący decyduje (404 albo
 * wyłączenie). Błąd bazy wychodzi wyjątkiem.
 */
export async function readSalonVisitSummaryOption(
  salonId: string
): Promise<VisitSummaryOption | null> {
  const [salon] = await forSalon(salonId).raw((tx) =>
    tx
      .select({ option: sql<unknown>`${salons.settingsJson} -> ${AI_VISIT_SUMMARY_KEY}::text` })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1)
  );
  if (!salon) return null;
  return readVisitSummaryOption({ [AI_VISIT_SUMMARY_KEY]: salon.option });
}
