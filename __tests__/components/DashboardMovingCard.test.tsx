import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientImportFlagProvider } from "@/components/dashboard/client-import-flag-provider";
import {
  DashboardMovingCard,
  isMovingPeriod,
  MOVING_PERIOD_DAYS,
} from "@/components/dashboard/dashboard-moving-card";
import { RoleProvider } from "@/components/dashboard/role-provider";
import type { SalonRole } from "@/lib/salon-context";

/**
 * Kafelek „Przeprowadzka” na ekranie „Dziś” (spec PR-8 v2, sekcja 8 pkt 1):
 * przez 14 dni od założenia salonu, tylko właścicielka, tylko przy włączonej
 * fladze importu (wartość z layoutu przez `ClientImportFlagProvider`).
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-12-05T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY_MS).toISOString();

function renderCard(
  createdAt: string | null | undefined,
  { role = "owner" as SalonRole, enabled = true, readOnly }: { role?: SalonRole; enabled?: boolean; readOnly?: boolean } = {},
) {
  return render(
    <RoleProvider role={role}>
      <ClientImportFlagProvider enabled={enabled}>
        <DashboardMovingCard createdAt={createdAt} {...(readOnly === undefined ? {} : { readOnly })} />
      </ClientImportFlagProvider>
    </RoleProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("isMovingPeriod — 14 dni od założenia salonu", () => {
  it("okres to 14 dni", () => {
    expect(MOVING_PERIOD_DAYS).toBe(14);
  });

  it.each([
    ["dziś założony", daysAgo(0), true],
    ["13 dni i 23 godziny", new Date(NOW.getTime() - 14 * DAY_MS + 60 * 60 * 1000).toISOString(), true],
    ["dokładnie 14 dni", daysAgo(14), false],
    ["30 dni", daysAgo(30), false],
    ["data z przyszłości (zegar serwera do przodu)", new Date(NOW.getTime() + 60 * 1000).toISOString(), true],
  ])("%s → %s", (_label, createdAt, expected) => {
    expect(isMovingPeriod(createdAt, NOW)).toBe(expected);
  });

  it.each([null, undefined, "", "nie-data"])("brak albo zła data (%s) → false", (createdAt) => {
    expect(isMovingPeriod(createdAt, NOW)).toBe(false);
  });
});

describe("DashboardMovingCard", () => {
  it("właścicielka, flaga włączona, salon sprzed 3 dni: trzy kroki z linkami 44 px", () => {
    renderCard(daysAgo(3));
    const card = screen.getByTestId("dashboard-moving-card");
    expect(within(card).getByRole("heading", { name: "Przeprowadzka" })).toBeInTheDocument();

    const steps = within(card).getAllByRole("listitem");
    expect(steps).toHaveLength(3);
    expect(card.querySelector("ol")).not.toBeNull();

    const importLink = within(card).getByRole("link", { name: "Przenieś klientki" });
    expect(importLink).toHaveAttribute("href", "/dashboard/clients/import");
    const qrLink = within(card).getByRole("link", { name: "Pobierz wizytówkę z kodem QR" });
    expect(qrLink).toHaveAttribute("href", "#wizytowka");
    const inviteLink = within(card).getByRole("link", { name: "Zaproś klientki" });
    expect(inviteLink).toHaveAttribute("href", "/dashboard/clients/import#zaproszenia");

    for (const link of [importLink, qrLink, inviteLink]) expect(link).toHaveClass("min-h-11");
    // Kolejność kroków jak w spec: import, wizytówka, zaproszenia.
    expect(steps.map((step) => step.textContent)).toEqual([
      expect.stringContaining("Przenieś klientki"),
      expect.stringContaining("Pobierz wizytówkę z kodem QR"),
      expect.stringContaining("Zaproś klientki"),
    ]);
  });

  it("w kafelku nie ma nazwy salonu ani danych klientek, tylko stałe teksty", () => {
    renderCard(daysAgo(1));
    expect(screen.getByTestId("dashboard-moving-card").textContent).toBe(
      "Przeprowadzka1Przenieś klientki2Pobierz wizytówkę z kodem QR3Zaproś klientki",
    );
  });

  it("tryb tylko do odczytu: brak kafelka mimo właścicielki, flagi i salonu sprzed 3 dni", () => {
    const { container } = renderCard(daysAgo(3), { readOnly: true });
    expect(container).toBeEmptyDOMElement();
  });

  it("readOnly false albo brak propa: kafelek jest", () => {
    renderCard(daysAgo(3), { readOnly: false });
    expect(screen.getByTestId("dashboard-moving-card")).toBeInTheDocument();
    cleanup();
    renderCard(daysAgo(3));
    expect(screen.getByTestId("dashboard-moving-card")).toBeInTheDocument();
  });

  it("flaga wyłączona: brak kafelka także dla właścicielki nowego salonu", () => {
    const { container } = renderCard(daysAgo(1), { enabled: false });
    expect(container).toBeEmptyDOMElement();
  });

  it("bez providera flagi: brak kafelka (domyślnie wyłączona)", () => {
    const { container } = render(
      <RoleProvider role="owner">
        <DashboardMovingCard createdAt={daysAgo(1)} />
      </RoleProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it.each(["receptionist", "employee"] as const)("%s: brak kafelka przy włączonej fladze", (role) => {
    const { container } = renderCard(daysAgo(1), { role });
    expect(container).toBeEmptyDOMElement();
  });

  it.each([
    ["po 14 dniach", daysAgo(14)],
    ["bez daty założenia", null],
    ["z nieczytelną datą", "nie-data"],
  ])("%s: brak kafelka", (_label, createdAt) => {
    const { container } = renderCard(createdAt);
    expect(container).toBeEmptyDOMElement();
  });
});
