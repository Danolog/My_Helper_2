/**
 * Słownik tekstów kreatora 4.0 (`src/lib/onboarding/wizard-copy.ts`):
 * pasek postępu „Krok X z 3” (Z4), wariant Barber „klienci” (Z2), licznik
 * błędów nad przyciskiem (Z1) z polską odmianą, ukryty link pomocy (Z6).
 */
import { describe, expect, it } from "vitest";
import {
  SETUP_SCREEN_COPY,
  WIZARD_HELP_LINK_VISIBLE,
  audienceWords,
  setupErrorCounter,
  wizardProgressLabel,
} from "@/lib/onboarding/wizard-copy";
import { SALON_INDUSTRY_TYPES, WIZARD_INDUSTRY_TILES } from "@/lib/salon-industry";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

describe("pasek postępu (P1)", () => {
  it.each([
    [1, "Krok 1 z 3 · Twój salon"],
    [2, "Krok 2 z 3 · Godziny"],
    [3, "Krok 3 z 3 · Usługi"],
    [4, "Gotowe — wszystkie kroki za Tobą"],
  ] as const)("krok %s → „%s”", (step, label) => {
    expect(wizardProgressLabel(step)).toBe(label);
  });
});

describe("„klientki” / „klienci” zależnie od branży (Z2)", () => {
  it("Barber → klienci, klientów", () => {
    expect(audienceWords("barbershop")).toEqual({ Nom: "Klienci", nom: "klienci", gen: "klientów" });
  });

  it.each([...SALON_INDUSTRY_TYPES.filter((t) => t !== "barbershop"), null, undefined])(
    "%s → klientki, klientek",
    (industry) => {
      expect(audienceWords(industry)).toEqual({ Nom: "Klientki", nom: "klientki", gen: "klientek" });
    }
  );

  it("podpowiedź telefonu (1.5) idzie przez słownik", () => {
    expect(SETUP_SCREEN_COPY.phoneHint("barbershop")).toBe("Klienci zobaczą go na wizytówce.");
    expect(SETUP_SCREEN_COPY.phoneHint("nails")).toBe("Klientki zobaczą go na wizytówce.");
    expect(SETUP_SCREEN_COPY.addressHint("barbershop")).toBe("Klienci zobaczą go na wizytówce.");
    expect(SETUP_SCREEN_COPY.addressHint("nails")).toBe("Klientki zobaczą go na wizytówce.");
    expect(SETUP_SCREEN_COPY.addressHint(undefined)).toBe("Klientki zobaczą go na wizytówce.");
  });
});

describe("licznik błędów ekranu 1 (Z1)", () => {
  it.each([
    [1, "Popraw 1 pole, żeby założyć salon."],
    [2, "Popraw 2 pola, żeby założyć salon."],
    [4, "Popraw 4 pola, żeby założyć salon."],
    [5, "Popraw 5 pól, żeby założyć salon."],
    [12, "Popraw 12 pól, żeby założyć salon."],
    [22, "Popraw 22 pola, żeby założyć salon."],
  ])("%s → „%s”", (count, text) => {
    expect(setupErrorCounter(count)).toBe(text);
  });
});

describe("teksty ekranu 1 (aneks A)", () => {
  it("1.1, 1.2, 1.9, 1.11, 2.8 dosłownie", () => {
    expect(SETUP_SCREEN_COPY.title).toBe("Załóżmy Twój salon");
    expect(SETUP_SCREEN_COPY.subtitle).toBe("To zajmie kilka minut. Wszystko zmienisz później w ustawieniach.");
    expect(SETUP_SCREEN_COPY.submit).toBe("Zakładam salon");
    expect(SETUP_SCREEN_COPY.submitting).toBe("Zakładam…");
    expect(SETUP_SCREEN_COPY.lockBusy).toBe("Zakładanie trwa. Spróbuj za chwilę.");
    expect(SETUP_SCREEN_COPY.offline).toBe("Brak połączenia. Twoje dane są na ekranie — spróbuj ponownie.");
    expect(SETUP_SCREEN_COPY.noPremises).toBe("Nie mam lokalu — przyjmuję w domu albo dojeżdżam");
  });

  it("1.3: przykład adresu wizytówki z podanym hostem", () => {
    expect(SETUP_SCREEN_COPY.nameHint("myhelper.pl")).toBe(
      "Z nazwy powstanie adres Twojej wizytówki, np. myhelper.pl/s/studio-paznokci-ania"
    );
  });

  it("ogólny błąd ma kontakt", () => {
    expect(SETUP_SCREEN_COPY.genericError).toContain(SUPPORT_CONTACT);
  });

  it("formy neutralne: żadnego „sama”, „-łaś”, „-łyśmy” w tekstach ekranu 1", () => {
    const texts = Object.values(SETUP_SCREEN_COPY as Record<string, unknown>).filter(
      (v): v is string => typeof v === "string"
    );
    for (const text of texts) expect(text).not.toMatch(/\bsama\b|łaś\b|łyśmy\b/);
  });
});

describe("kafelki branży (Z11)", () => {
  it("Paznokcie, Fryzjerstwo, Kosmetyka, Barber, Inne; „Inne” = null; wartości z listy branż", () => {
    expect(WIZARD_INDUSTRY_TILES.map((t) => t.label)).toEqual([
      "Paznokcie",
      "Fryzjerstwo",
      "Kosmetyka",
      "Barber",
      "Inne",
    ]);
    expect(WIZARD_INDUSTRY_TILES.at(-1)?.value).toBeNull();
    for (const tile of WIZARD_INDUSTRY_TILES) {
      if (tile.value !== null) expect(SALON_INDUSTRY_TYPES).toContain(tile.value);
    }
  });
});

it("„Potrzebuję pomocy” ukryte do decyzji Olivera (Z6)", () => {
  expect(WIZARD_HELP_LINK_VISIBLE).toBe(false);
});
