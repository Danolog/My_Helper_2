import type { SalonNotice, SalonNoticeMissing } from "@/lib/legal/salon-notice";

/**
 * Kształt odpowiedzi GET /api/salon/privacy-notice (`data.hosted`) w jednym miejscu: trasa
 * go składa, panel (karta informacji MyHelper, strona Dane salonu) go czyta. Same typy,
 * bez kodu serwerowego, więc importuje je też przeglądarka.
 */

/**
 * Stan informacji hostowanej dla panelu właściciela (GET /api/salon/privacy-notice).
 * `accepted`, `templateId`, `acceptedAt` z `readHostedNoticeAcceptance`; `publishable` =
 * `buildHostedSalonNotice` ≠ null (akceptacja i komplet danych, bez trybu dostępu, który
 * trasa podaje osobno); `missing` z `checkSalonNoticeData`, także po akceptacji (dane mogły
 * zniknąć). `preview`: treść zaakceptowanej wersji, a bez akceptacji treść bieżącej wersji
 * z dzisiejszą datą (to, co salon przyjmie przyciskiem); null przy brakach albo w salonie demo.
 */
export type HostedSalonNoticeState = {
  accepted: boolean;
  templateId: string | null;
  acceptedAt: string | null;
  publishable: boolean;
  missing: SalonNoticeMissing[];
  currentTemplateId: string;
  preview: SalonNotice | null;
};

/**
 * Blokada zmian w panelu: `demo` (salon demonstracyjny) albo `read_only` (bez pełnego dostępu,
 * strona informacji odpowiada 404). Liczona na serwerze; null = przyciski dostępne.
 */
export type HostedSalonNoticeLock = "demo" | "read_only" | null;

/** `data.hosted` w odpowiedzi GET /api/salon/privacy-notice. */
export type HostedSalonNoticePanel = HostedSalonNoticeState & { lock: HostedSalonNoticeLock };
