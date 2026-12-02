/**
 * Kontrast kart w Ustawienia → Powiadomienia (zgłoszenie z iPhone'a: ciemna karta,
 * ciemne tytuły na jasnym motywie).
 *
 * Przyczyna: Tailwind 4 domyślnie wiąże wariant dark: z @media (prefers-color-scheme),
 * a tokeny motywu (--foreground, --card) idą za klasą .dark z next-themes. Telefon
 * w trybie ciemnym z motywem „Jasny” dostawał dark:bg-gray-900 przy ciemnym
 * --foreground. Test pilnuje obu warstw: wariantu w globals.css i kart na tokenach.
 */
import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NotificationTypeSettings } from "@/app/dashboard/settings/notifications/_components/NotificationTypeSettings";
import type { NotificationChannelSettings } from "@/app/dashboard/settings/notifications/_types";

vi.mock("@/components/dashboard/modules-provider", () => ({
  useModuleEnabled: () => true,
}));

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** Surowe tła spoza tokenów, które nie zmieniają się razem z kolorem tekstu motywu. */
const RAW_SURFACE = /\b(?:dark:)?bg-(?:white|black|gray-\d+|slate-\d+|zinc-\d+|neutral-\d+)\b/;

const SETTINGS: NotificationChannelSettings = {
  smsReminders: false,
  pushReminders: true,
  paymentConfirmations: true,
  smsMode: "phone",
};

function renderSettings() {
  return render(
    <NotificationTypeSettings
      channelSettings={SETTINGS}
      savingChannels={false}
      channelsSavedSuccessfully={false}
      onChannelChange={vi.fn()}
      onSave={vi.fn(async () => {})}
    />,
  );
}

describe("wariant dark: w globals.css", () => {
  it("idzie za klasą .dark, nie za ustawieniem systemu", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/@custom-variant\s+dark\s+\(&:where\(\.dark,\s*\.dark \*\)\);/);
  });
});

describe("NotificationTypeSettings — kontrast kart", () => {
  it.each(["Powiadomienia Push", "Potwierdzenia płatności", "SMS do klientów", "Wyłączone", "Z telefonu salonu"])(
    "tytuł „%s” leży na karcie z tokenów motywu, bez surowego tła",
    (title) => {
      renderSettings();
      const node = screen.getAllByText(title).find((el) => !el.classList.contains("sr-only"));
      expect(node).toBeDefined();

      // Każdy przodek do sekcji: żadnego surowego tła (bg-white / dark:bg-gray-900 itd.).
      let el: HTMLElement | null = node!;
      let card: HTMLElement | null = null;
      while (el && el.dataset.testid !== "notification-channels-settings") {
        expect(el.className).not.toMatch(RAW_SURFACE);
        if (!card && el.className.includes("bg-card")) card = el;
        el = el.parentElement;
      }
      // Wiersz albo fieldset SMS to karta: tło i kolor tekstu z jednej pary tokenów.
      expect(card?.className).toContain("text-card-foreground");
    },
  );

  it("ikony w wierszach nie dają się ścisnąć obok długiego opisu", () => {
    const { container } = renderSettings();
    const rowIcons = container.querySelectorAll("svg.text-info");
    expect(rowIcons.length).toBeGreaterThanOrEqual(3);
    for (const icon of Array.from(rowIcons).slice(1)) {
      expect(icon.getAttribute("class")).toContain("shrink-0");
    }
  });

  it("opis sekcji bez literówki", () => {
    renderSettings();
    expect(screen.getByText(/kanały powiadomień mają być aktywne/)).toBeInTheDocument();
    expect(screen.queryByText(/maja być/)).not.toBeInTheDocument();
  });
});

describe("karty ustawień powiadomień — źródło", () => {
  it.each([
    "src/app/dashboard/settings/notifications/_components/NotificationTypeSettings.tsx",
    "src/app/dashboard/settings/notifications/_components/BirthdaySettings.tsx",
  ])("%s nie używa surowego tła bg-white / dark:bg-gray-*", (file) => {
    expect(read(file)).not.toMatch(RAW_SURFACE);
  });
});
