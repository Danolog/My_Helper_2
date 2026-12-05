/**
 * Słownik tekstów kreatora 4.0 (`src/lib/onboarding/wizard-copy.ts`):
 * pasek postępu „Krok X z 3” (Z4), wariant Barber „klienci” (Z2), licznik
 * błędów nad przyciskiem (Z1) z polską odmianą, ukryty link pomocy (Z6).
 */
import { describe, expect, it } from "vitest";
import {
  DAY_SHORT_NAMES,
  HOURS_SCREEN_COPY,
  READY_SCREEN_COPY,
  SETUP_SCREEN_COPY,
  WIZARD_HELP_LINK_VISIBLE,
  audienceWords,
  hoursErrorCounter,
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
    expect(audienceWords("barbershop")).toEqual({
      Nom: "Klienci",
      nom: "klienci",
      gen: "klientów",
      dat: "klientom",
      one: "klient",
      selves: "sami",
      them: "ich",
    });
  });

  it.each([...SALON_INDUSTRY_TYPES.filter((t) => t !== "barbershop"), null, undefined])(
    "%s → klientki, klientek",
    (industry) => {
      expect(audienceWords(industry)).toEqual({
        Nom: "Klientki",
        nom: "klientki",
        gen: "klientek",
        dat: "klientkom",
        one: "klientka",
        selves: "same",
        them: "je",
      });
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

describe("teksty ekranu 2 (aneks A 2.1–2.9)", () => {
  it("dosłownie", () => {
    expect(HOURS_SCREEN_COPY.title).toBe("Kiedy przyjmujesz?");
    expect(HOURS_SCREEN_COPY.subtitle).toBe("Tak zwykle wygląda tydzień w salonie. Popraw to, co się nie zgadza.");
    expect(HOURS_SCREEN_COPY.personLabel).toBe("Przyjmuje");
    expect(HOURS_SCREEN_COPY.personChange).toBe("Zmień");
    expect(HOURS_SCREEN_COPY.firstNameLabel).toBe("Twoje imię");
    expect(HOURS_SCREEN_COPY.lastNameLabel).toBe("Nazwisko");
    expect(HOURS_SCREEN_COPY.lastNameHint).toBe("Wystarczy pierwsza litera");
    expect(HOURS_SCREEN_COPY.dayOff).toBe("Wolne");
    expect(HOURS_SCREEN_COPY.copyMonday).toBe("Skopiuj poniedziałek na pozostałe dni pracy");
    expect(HOURS_SCREEN_COPY.moreStaff).toBe("Masz w salonie więcej osób? Dodasz je później w zakładce Zespół.");
    expect(HOURS_SCREEN_COPY.skip).toBe("Ustawię później");
    expect(HOURS_SCREEN_COPY.next).toBe("Dalej");
    expect(HOURS_SCREEN_COPY.exitToPanel).toBe("Przejdę do panelu");
    expect(HOURS_SCREEN_COPY.offline).toBe(SETUP_SCREEN_COPY.offline);
    expect(HOURS_SCREEN_COPY.changeSalonData).toBe("Zmień dane salonu");
    expect(HOURS_SCREEN_COPY.loading).toBe("Wczytujemy Twoje godziny…");
  });

  it("przełącznik i pola dnia mają pełną nazwę dnia (makieta)", () => {
    expect(HOURS_SCREEN_COPY.dayWorks("Poniedziałek")).toBe("Poniedziałek — pracuję");
    expect(HOURS_SCREEN_COPY.dayFrom("Sobota")).toBe("Sobota, od");
    expect(HOURS_SCREEN_COPY.dayTo("Sobota")).toBe("Sobota, do");
    expect(DAY_SHORT_NAMES).toEqual(["Nd", "Pn", "Wt", "Śr", "Cz", "Pt", "Sb"]);
  });

  it("błędy zapisu i wczytania mają kontakt", () => {
    expect(HOURS_SCREEN_COPY.saveError).toContain(SUPPORT_CONTACT);
    expect(HOURS_SCREEN_COPY.loadError).toContain(SUPPORT_CONTACT);
  });

  it.each([
    [1, "Popraw 1 pole, żeby zapisać godziny."],
    [3, "Popraw 3 pola, żeby zapisać godziny."],
    [7, "Popraw 7 pól, żeby zapisać godziny."],
  ])("licznik ekranu 2: %s → „%s”", (count, text) => {
    expect(hoursErrorCounter(count)).toBe(text);
  });
});

describe("teksty ekranu 4 (aneks A 4.1–4.8, G1–G4)", () => {
  it("dosłownie dla klientek", () => {
    expect(READY_SCREEN_COPY.title).toBe("Twój salon jest gotowy na rezerwacje");
    expect(READY_SCREEN_COPY.subtitle("nails")).toBe("To Twój link. Klientki umówią się przez niego same, o każdej porze.");
    expect(READY_SCREEN_COPY.linkLabel).toBe("Twój link do rezerwacji");
    expect(READY_SCREEN_COPY.copy).toBe("Kopiuj link");
    expect(READY_SCREEN_COPY.copied).toBe("Skopiowano ✓");
    expect(READY_SCREEN_COPY.share).toBe("Udostępnij");
    expect(READY_SCREEN_COPY.downloadQr).toBe("Pobierz kod QR");
    expect(READY_SCREEN_COPY.preview(null)).toBe("Zobacz, co widzi klientka");
    expect(READY_SCREEN_COPY.goToPanel).toBe("Przejdź do panelu");
    expect(READY_SCREEN_COPY.guidesTitle("hair_salon")).toBe("Wklej link tam, gdzie szukają Cię klientki");
    expect(READY_SCREEN_COPY.instagramTitle).toBe("Instagram — przycisk „Zarezerwuj”");
    expect(READY_SCREEN_COPY.facebookTitle).toBe("Facebook — przycisk „Zarezerwuj”");
    expect(READY_SCREEN_COPY.googleTitle).toBe("Wizytówka Google — link do rezerwacji");
    expect(READY_SCREEN_COPY.googleSteps("nails")).toEqual([
      "Zaloguj się w Google na konto, które zarządza wizytówką salonu, i wyszukaj nazwę salonu w Google lub w Mapach Google.",
      "Otwórz edycję wizytówki i znajdź pole na link do rezerwacji albo umawiania wizyt.",
      "Wklej swój link i zapisz. Google może potrzebować kilku dni, zanim pokaże przycisk klientkom.",
    ]);
    expect(READY_SCREEN_COPY.googleNoProfile).toBe(
      "Nie masz jeszcze wizytówki? Załóż ją bezpłatnie w Google — szukaj hasła „Profil Firmy w Google”."
    );
    expect(READY_SCREEN_COPY.closing("nails")).toBe("Gdy klientka umówi się przez link, zobaczysz wizytę na ekranie Dziś.");
    expect(READY_SCREEN_COPY.hoursSkipped("nails")).toBe(
      "Klientki zobaczą link, ale nie zobaczą wolnych terminów, dopóki nie ustawisz godzin."
    );
    expect(READY_SCREEN_COPY.setHours).toBe("Ustaw godziny");
    expect(READY_SCREEN_COPY.importClients("nails")).toBe("Masz listę klientek? Zaproś je");
  });

  it("Barber: te same zdania w formie „klienci”", () => {
    expect(READY_SCREEN_COPY.subtitle("barbershop")).toBe("To Twój link. Klienci umówią się przez niego sami, o każdej porze.");
    expect(READY_SCREEN_COPY.preview("barbershop")).toBe("Zobacz, co widzi klient");
    expect(READY_SCREEN_COPY.guidesTitle("barbershop")).toBe("Wklej link tam, gdzie szukają Cię klienci");
    expect(READY_SCREEN_COPY.googleSteps("barbershop")[2]).toMatch(/przycisk klientom\.$/);
    expect(READY_SCREEN_COPY.closing("barbershop")).toBe("Gdy klient umówi się przez link, zobaczysz wizytę na ekranie Dziś.");
    expect(READY_SCREEN_COPY.hoursSkipped("barbershop")).toMatch(/^Klienci zobaczą link/);
    expect(READY_SCREEN_COPY.importClients("barbershop")).toBe("Masz listę klientów? Zaproś ich");
  });
});
