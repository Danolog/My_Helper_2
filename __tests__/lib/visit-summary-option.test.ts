/**
 * Podsumowanie wizyty jako opcja salonu: treść ostrzeżenia, skrót treści per
 * wersja i odczyt zapisu `settingsJson.aiVisitSummary`.
 *
 * Mapa skrótów: nowa wersja treści = nowy wpis; istniejących wpisów się nie
 * edytuje. Zmiana zdania ostrzeżenia albo etykiety pola bez nowej wersji daje
 * czerwony wynik.
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  AI_VISIT_SUMMARY_CONFIRM_LABEL,
  AI_VISIT_SUMMARY_DISABLED,
  AI_VISIT_SUMMARY_DISABLED_MESSAGE,
  AI_VISIT_SUMMARY_HISTORY_LIMIT,
  AI_VISIT_SUMMARY_KEY,
  AI_VISIT_SUMMARY_NOTICE,
  AI_VISIT_SUMMARY_NOTICE_VERSION,
  readVisitSummaryOption,
} from "@/lib/ai/visit-summary-option";
import { MODULES, TOGGLEABLE_MODULES } from "@/lib/features";

const CONTENT_SHA256_BY_VERSION: Record<string, string> = {
  "2026-11-29": "011e86d401b2fbf7f15c6fefb56fab87894aba7af8e9e51a9abee0bd15d67708",
};

function contentSha256(): string {
  return createHash("sha256")
    .update([AI_VISIT_SUMMARY_NOTICE, AI_VISIT_SUMMARY_CONFIRM_LABEL].join("\n"), "utf8")
    .digest("hex");
}

/** Zapis opcji w kształcie, który nadaje serwer. */
function stored(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
    changedAt: "2026-11-29T18:00:00.000Z",
    changedBy: "owner-a",
    history: [],
    ...overrides,
  };
}

describe("treść ostrzeżenia", () => {
  it("cztery zdania dosłownie", () => {
    expect(AI_VISIT_SUMMARY_NOTICE).toBe(
      "Podsumowanie wizyty wysyła do Google (usługa Vertex AI) notatki z wizyty, notatki zabiegów i materiałów, preferencje klienta oraz notatki z pięciu poprzednich wizyt, bez imienia i nazwiska klienta. " +
        "Google może przechowywać te dane do 90 dni w Unii Europejskiej w celu wykrywania nadużyć, a upoważnieni pracownicy Google mogą je przejrzeć. " +
        "Nie wpisuj do notatek informacji o zdrowiu klientów: jako administrator danych odpowiadasz za to, co w nich zapisujesz. " +
        "Funkcję wyłączysz tutaj w każdej chwili."
    );
  });

  it("etykieta pola potwierdzenia dosłownie", () => {
    expect(AI_VISIT_SUMMARY_CONFIRM_LABEL).toBe("Rozumiem ostrzeżenie i włączam podsumowanie wizyty");
  });

  it("skrót treści zgadza się z wpisem bieżącej wersji (zmiana treści wymaga nowej wersji)", () => {
    expect(CONTENT_SHA256_BY_VERSION[AI_VISIT_SUMMARY_NOTICE_VERSION]).toBe(contentSha256());
  });

  it("wersja w formacie RRRR-MM-DD", () => {
    expect(AI_VISIT_SUMMARY_NOTICE_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("komunikat odmowy i kod dosłownie", () => {
    expect(AI_VISIT_SUMMARY_DISABLED).toBe("AI_VISIT_SUMMARY_DISABLED");
    expect(AI_VISIT_SUMMARY_DISABLED_MESSAGE).toBe(
      "Podsumowanie wizyty jest wyłączone. Właściciel salonu może je włączyć w Ustawieniach, w sekcji funkcji AI."
    );
  });

  it("klucz zapisu i limit historii", () => {
    expect(AI_VISIT_SUMMARY_KEY).toBe("aiVisitSummary");
    expect(AI_VISIT_SUMMARY_HISTORY_LIMIT).toBe(50);
  });
});

describe("readVisitSummaryOption", () => {
  it("włączona przy bieżącej wersji ostrzeżenia", () => {
    expect(readVisitSummaryOption({ aiVisitSummary: stored() })).toEqual({
      enabled: true,
      current: true,
      storedEnabled: true,
      changedAt: "2026-11-29T18:00:00.000Z",
    });
  });

  it("włączona przy starszej wersji ostrzeżenia działa jak wyłączona (zapis: włączenie)", () => {
    expect(readVisitSummaryOption({ aiVisitSummary: stored({ noticeVersion: "2026-01-01" }) })).toEqual({
      enabled: false,
      current: false,
      storedEnabled: true,
      changedAt: "2026-11-29T18:00:00.000Z",
    });
  });

  it("wyłączona przy starszej wersji ostrzeżenia (zapis: wyłączenie)", () => {
    expect(
      readVisitSummaryOption({ aiVisitSummary: stored({ enabled: false, noticeVersion: "2026-01-01" }) })
    ).toEqual({
      enabled: false,
      current: false,
      storedEnabled: false,
      changedAt: "2026-11-29T18:00:00.000Z",
    });
  });

  it("wyłączona przy bieżącej wersji", () => {
    expect(readVisitSummaryOption({ aiVisitSummary: stored({ enabled: false }) })).toEqual({
      enabled: false,
      current: true,
      storedEnabled: false,
      changedAt: "2026-11-29T18:00:00.000Z",
    });
  });

  it.each([
    ["brak settingsJson", null],
    ["settingsJson nie jest obiektem", "tekst"],
    ["settingsJson jako tablica", [{ aiVisitSummary: stored() }]],
    ["brak klucza (domyślnie wyłączona, także plan Pro)", { modules: { products: true } }],
    ["klucz null", { aiVisitSummary: null }],
    ["klucz jako napis", { aiVisitSummary: "true" }],
    ["klucz jako tablica", { aiVisitSummary: [stored()] }],
  ])("%s → wyłączona", (_label, settingsJson) => {
    expect(readVisitSummaryOption(settingsJson)).toEqual({
      enabled: false,
      current: false,
      storedEnabled: false,
      changedAt: null,
    });
  });

  it.each([
    ["enabled jako napis", { enabled: "true" }],
    ["enabled jako liczba", { enabled: 1 }],
    ["brak enabled", { enabled: undefined }],
    ["wersja jako liczba", { noticeVersion: 20261129 }],
    ["brak wersji", { noticeVersion: undefined }],
  ])("obcy kształt — %s → wyłączona", (_label, overrides) => {
    expect(readVisitSummaryOption({ aiVisitSummary: stored(overrides) }).enabled).toBe(false);
  });

  it.each([
    ["enabled jako napis", { enabled: "true" }],
    ["enabled jako liczba", { enabled: 1 }],
    ["brak enabled", { enabled: undefined }],
  ])("storedEnabled tylko przy jawnym true — %s → false", (_label, overrides) => {
    expect(readVisitSummaryOption({ aiVisitSummary: stored(overrides) }).storedEnabled).toBe(false);
  });

  it("changedAt innego typu niż napis → null", () => {
    expect(readVisitSummaryOption({ aiVisitSummary: stored({ changedAt: 123 }) }).changedAt).toBeNull();
  });
});

describe("opcja poza ogólnym przełącznikiem modułów", () => {
  it("klucz aiVisitSummary nie jest modułem ani modułem przełączalnym", () => {
    const keys = [...MODULES, ...TOGGLEABLE_MODULES].map((m) => String(m.key));
    expect(keys).not.toContain(AI_VISIT_SUMMARY_KEY);
    expect(keys.map((k) => k.toLowerCase()).filter((k) => k.includes("summary"))).toEqual([]);
  });
});
