/**
 * Kolory znaczeniowe (ostrzeżenie, sukces, błąd, informacja) w panelu idą z tokenów motywu
 * (--warning, --success, --destructive, --info), sprawdzanych w theme-contrast.test.ts.
 * Pliki poniżej przeszły już na tokeny — surowa paleta Tailwinda nie może do nich wrócić.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const FILES = [
  "src/app/dashboard/error.tsx",
  "src/app/dashboard/notifications/_components/BirthdaySection.tsx",
  "src/app/dashboard/notifications/_components/NotificationsList.tsx",
  "src/app/dashboard/products/_components/low-stock-notifications.tsx",
  "src/app/dashboard/products/_components/low-stock-warning.tsx",
  "src/app/dashboard/products/_components/product-stats.tsx",
  "src/components/appointments/detail/appointment-commission.tsx",
  "src/components/clients/client-consents-card.tsx",
  "src/components/clients/client-loyalty-tab.tsx",
  "src/components/clients/client-no-show-count.tsx",
  "src/components/dashboard/daily-recommendations.tsx",
  "src/components/dashboard/dashboard-employees-today.tsx",
  "src/components/dashboard/dashboard-stats-row.tsx",
  "src/components/dashboard/salon-profile-banner.tsx",
  "src/components/dashboard/weekly-recommendations.tsx",
  "src/components/form-recovery-banner.tsx",
  "src/components/network-error-handler.tsx",
  "src/components/push-notification-manager.tsx",
  "src/components/setup-checklist.tsx",
  "src/components/unsaved-changes-dialog.tsx",
  // Portal klienta i rezerwacja (bez płatności/zadatków/cen — te czekają na pełny proces)
  "src/app/(client)/appointments/[id]/_types.ts",
  "src/app/(client)/portal/login/page.tsx",
  "src/app/(client)/portal/verify-email/page.tsx",
  "src/app/(client)/waiting-list/page.tsx",
  "src/app/dashboard/booking/_components/promo-code-card.tsx",
  "src/app/dashboard/booking/_components/time-slots-card.tsx",
  "src/components/booking/time-slot-picker.tsx",
  // Partia 3: asystent AI, promocje, kody, ustawienia, lista oczekujących
  "src/app/dashboard/ai-assistant/business/_components/analytics-summary.tsx",
  "src/app/dashboard/ai-assistant/business/_components/business-alerts.tsx",
  "src/app/dashboard/ai-assistant/business/_components/copy-button.tsx",
  "src/app/dashboard/ai-assistant/business/_components/proactive-suggestions.tsx",
  "src/app/dashboard/ai-assistant/business/_types.ts",
  "src/app/dashboard/ai-assistant/trends/_components/trend-indicators.tsx",
  "src/app/dashboard/content-generator/newsletters/_components/send-newsletter-dialog.tsx",
  "src/app/dashboard/promo-codes/_components/PromoCodesFilters.tsx",
  "src/app/dashboard/promo-codes/_components/PromoCodesTable.tsx",
  "src/app/dashboard/promotions/_components/promotion-summary-cards.tsx",
  "src/app/dashboard/settings/ai/_components/ai-visit-summary-section.tsx",
  "src/app/dashboard/settings/notifications/_components/BirthdaySettings.tsx",
  "src/app/dashboard/settings/notifications/_components/NotificationTypeSettings.tsx",
  "src/app/dashboard/waiting-list/page.tsx"
];

// Pliki, w których zostały świadomie surowe kolory: gwiazdki ocen (nie status), etykiety
// płatności i ceny (pełny proces). Test przypina dokładną listę, więc nowy surowy kolor
// w takim pliku też go wywala.
const PARTIAL_FILES: Record<string, string[]> = {
  "src/app/(client)/appointments/page.tsx": ["text-green-600","text-green-400","text-amber-600","text-amber-400"],
  "src/app/(client)/appointments/[id]/_components/review-section.tsx": ["fill-yellow-400","text-yellow-400","fill-yellow-400","text-yellow-400"],
  // Partia 3: gwiazdki ocen i nagrody oraz akcent funkcji „Tęsknimy za Tobą” (kategoria) zostają surowe.
  "src/app/dashboard/ai-assistant/business/_components/review-alerts.tsx": ["text-yellow-500", "fill-yellow-500"],
  "src/app/dashboard/reviews/page.tsx": ["fill-yellow-400", "text-yellow-400"],
  "src/app/dashboard/settings/loyalty/page.tsx": ["text-yellow-500"],
  "src/app/dashboard/settings/notifications/_components/WeMissYouSettings.tsx": ["bg-amber-50", "bg-amber-950", "border-amber-200", "border-amber-800", "text-amber-600", "text-amber-800", "text-amber-300", "text-amber-600", "border-amber-400", "text-amber-600", "bg-amber-100", "bg-amber-900", "text-amber-700", "text-amber-300", "bg-amber-100", "bg-amber-900", "text-amber-700", "text-amber-300", "bg-amber-100", "bg-amber-900", "text-amber-700", "text-amber-300", "bg-amber-100", "bg-amber-900", "text-amber-700", "text-amber-300", "text-amber-600", "border-amber-300", "text-amber-700", "text-amber-300", "bg-amber-50", "bg-amber-950", "text-amber-600"],
  "src/app/dashboard/booking/_components/package-booking-flow.tsx": ["text-green-600","text-green-600","text-green-600"],
  // „Cena po rabacie” zostaje surowa jak inne ceny; reszta wskaźnika promocji jest na tokenach.
  "src/app/dashboard/booking/_components/service-select-card.tsx": ["text-green-700","text-green-400"]
};

const RAW = /\b(?:text|bg|border|ring|fill|stroke)-(?:orange|amber|yellow|green|emerald|red|rose|blue|sky)-\d{2,3}\b/g;

describe("brak surowych kolorów statusów w plikach na tokenach", () => {
  it.each(FILES)("%s", (f) => {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    expect(src.match(RAW) ?? []).toEqual([]);
  });

  it.each(Object.entries(PARTIAL_FILES))("%s: tylko przypięte wyjątki", (f, expected) => {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    expect(src.match(RAW) ?? []).toEqual(expected);
  });
});
