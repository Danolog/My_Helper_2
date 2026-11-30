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
  "src/components/unsaved-changes-dialog.tsx"
];

const RAW = /\b(?:text|bg|border|ring|fill|stroke)-(?:orange|amber|yellow|green|emerald|red|rose|blue|sky)-\d{2,3}\b/g;

describe("brak surowych kolorów statusów w plikach na tokenach", () => {
  it.each(FILES)("%s", (f) => {
    const src = readFileSync(join(process.cwd(), f), "utf8");
    expect(src.match(RAW) ?? []).toEqual([]);
  });
});
