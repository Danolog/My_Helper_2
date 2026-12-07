/**
 * Stan akceptacji informacji salonu hostowanej przez MyHelpera:
 * `salons.settingsJson.hostedNotice = { templateId, acceptedAt, acceptedBy }`.
 * Zapis (akceptacja) i wyczyszczenie (wycofanie, wartość JSON null) robi wyłącznie
 * trasa /api/salon/hosted-notice, w tej samej transakcji co wiersz historii
 * w `legal_acceptances` (document `salon_notice`, source `settings`).
 *
 * Odczyt jest fail-closed: brak klucza, null albo obcy kształt = brak akceptacji.
 * Nieznany `templateId` przechodzi tu jako napis; to, czy wersja jest w rejestrze,
 * sprawdza `buildSalonNotice`.
 */

export const SALON_HOSTED_NOTICE_KEY = "hostedNotice";

/** Wersja w `legal_acceptances.version` dla wiersza wycofania. */
export const SALON_NOTICE_WITHDRAWN_VERSION = "withdrawn";

export type HostedNoticeAcceptance = {
  templateId: string;
  /** ISO 8601, czas transakcji zapisu (ten sam co `legal_acceptances.accepted_at`). */
  acceptedAt: string;
  /** Id konta właściciela, który zaakceptował. */
  acceptedBy: string;
};

/** Akceptacja z ustawień salonu albo null. */
export function readHostedNoticeAcceptance(settingsJson: unknown): HostedNoticeAcceptance | null {
  if (!settingsJson || typeof settingsJson !== "object" || Array.isArray(settingsJson)) return null;
  const raw = (settingsJson as Record<string, unknown>)[SALON_HOSTED_NOTICE_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { templateId, acceptedAt, acceptedBy } = raw as Record<string, unknown>;
  if (typeof templateId !== "string" || templateId.length === 0) return null;
  if (typeof acceptedBy !== "string" || acceptedBy.length === 0) return null;
  if (typeof acceptedAt !== "string" || Number.isNaN(Date.parse(acceptedAt))) return null;
  return { templateId, acceptedAt, acceptedBy };
}
