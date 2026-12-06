import { logger } from "@/lib/logger";
import { isValidUuid } from "@/lib/uuid";

/**
 * Wyłącznik wysyłki SMS przez dostawcę dla wybranych salonów (zmienna
 * SMS_BLOCKED_SALON_IDS): identyfikatory salonów (UUID) rozdzielone
 * przecinkami, spacje ignorowane, pusta albo brak = nikt. Konto JustSend jest
 * jedno dla wszystkich salonów, więc salon łamiący regulamin dostawcy grozi
 * blokadą konta dla wszystkich — operator wyłącza go zmianą zmiennej i nowym
 * wdrożeniem, bez migracji bazy.
 */

export interface SmsBlockedSalonIds {
  /** Poprawne UUID, małymi literami. */
  ids: ReadonlySet<string>;
  /** Liczba wpisów pominiętych jako niepoprawne (do logu zamiast wartości). */
  invalid: number;
}

/** Czyste parsowanie wartości zmiennej (bez logu). */
export function parseSmsBlockedSalonIds(raw: string | undefined): SmsBlockedSalonIds {
  const ids = new Set<string>();
  let invalid = 0;
  for (const part of (raw ?? "").split(",")) {
    const entry = part.trim();
    if (entry === "") continue;
    if (isValidUuid(entry)) ids.add(entry.toLowerCase());
    else invalid++;
  }
  return { ids, invalid };
}

let cache: { raw: string; parsed: SmsBlockedSalonIds } | null = null;

/**
 * Lista z bieżącej wartości zmiennej. Wynik zapamiętany dla tej samej
 * wartości, więc ostrzeżenie o niepoprawnych wpisach idzie raz na wartość —
 * z liczbą wpisów, bez ich treści.
 */
function blockedSalonIds(): ReadonlySet<string> {
  const raw = process.env.SMS_BLOCKED_SALON_IDS ?? "";
  if (cache?.raw !== raw) {
    const parsed = parseSmsBlockedSalonIds(raw);
    if (parsed.invalid > 0) {
      logger.warn("SMS_BLOCKED_SALON_IDS: niepoprawne wpisy pominięte", { invalid: parsed.invalid });
    }
    cache = { raw, parsed };
  }
  return cache.parsed.ids;
}

/** Czy wysyłka SMS przez dostawcę jest wyłączona dla tego salonu? */
export function isSmsSalonBlocked(salonId: string): boolean {
  const ids = blockedSalonIds();
  return ids.size > 0 && ids.has(salonId.toLowerCase());
}
