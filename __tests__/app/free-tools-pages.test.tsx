/**
 * Darmowe narzędzia bez konta: flaga `FREE_TOOLS` i strony
 * `/narzedzia/kalkulator-pustych-terminow`, `/narzedzia/generator-cennika`.
 *
 * - flaga tylko przy wartości dokładnie "on", domyślnie wyłączona;
 * - bez flagi obie strony odpowiadają 404 (`notFound()`);
 * - z flagą: kalkulator liczy na bieżąco, generator pokazuje podgląd z
 *   dopiskiem widocznym przed pobraniem; na końcu link do rejestracji;
 * - żadna strona nie wysyła niczego na serwer (fetch nie jest wołany).
 *
 * `toHaveTextContent` sprowadza spacje niełamliwe do zwykłych, więc kwoty
 * porównujemy ze zwykłymi spacjami (dokładny znak sprawdzają testy formatowania).
 */
import type { ReactElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PriceListGeneratorPage, { generateMetadata as priceListMetadata } from "@/app/(site)/narzedzia/generator-cennika/page";
import EmptySlotsCalculatorPage, { generateMetadata as emptySlotsMetadata } from "@/app/(site)/narzedzia/kalkulator-pustych-terminow/page";
import { FREE_TOOLS_ON_VALUE, isFreeToolsOn } from "@/lib/features";
import { PRICE_LIST_FOOTER, PRICE_LIST_LIMITS } from "@/lib/free-tools/price-list";

const mocks = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

const fetchSpy = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock(EXPORT_MODULE);
  vi.resetModules();
});

const EXPORT_MODULE = "@/lib/free-tools/price-list-export";

/** `count` linii „Usługa n; 50; 30” do wklejenia. */
function pastedLines(count: number, from = 1): string {
  return Array.from({ length: count }, (_, index) => `Usługa ${from + index}; 50; 30`).join("\n");
}

describe("isFreeToolsOn — flaga FREE_TOOLS", () => {
  it('włączona tylko przy wartości dokładnie "on"', () => {
    expect(FREE_TOOLS_ON_VALUE).toBe("on");
    vi.stubEnv("FREE_TOOLS", "on");
    expect(isFreeToolsOn()).toBe(true);
  });

  it.each([
    ["brak zmiennej", undefined],
    ["pusty napis", ""],
    ["wielka litera", "On"],
    ["spacja na brzegu", " on"],
    ["true", "true"],
    ["1", "1"],
  ])("wyłączona: %s", (_label, value) => {
    vi.stubEnv("FREE_TOOLS", value);
    expect(isFreeToolsOn()).toBe(false);
  });

  it("czytana przy każdym wywołaniu", () => {
    vi.stubEnv("FREE_TOOLS", "on");
    expect(isFreeToolsOn()).toBe(true);
    vi.stubEnv("FREE_TOOLS", "off");
    expect(isFreeToolsOn()).toBe(false);
  });
});

const PAGES = [
  ["kalkulator", EmptySlotsCalculatorPage],
  ["generator cennika", PriceListGeneratorPage],
] as const;

describe("strony za flagą", () => {
  it.each(PAGES)("%s: bez flagi 404", (_name, Page) => {
    vi.stubEnv("FREE_TOOLS", undefined);
    expect(() => Page()).toThrow("NEXT_NOT_FOUND");
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it.each(PAGES)("%s: z flagą strona z nagłówkiem, notą o danych i linkiem do rejestracji", (_name, Page) => {
    vi.stubEnv("FREE_TOOLS", "on");
    render(Page() as ReactElement);
    expect(mocks.notFound).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId("free-tool-privacy-note")).toHaveTextContent("nic nie wysyłamy i nic nie zapisujemy");
    expect(screen.getByTestId("free-tool-signup-link")).toHaveAttribute("href", "/register");
  });
});

const METADATA = [
  ["kalkulator", emptySlotsMetadata, "Kalkulator pustych terminów"],
  ["generator cennika", priceListMetadata, "Generator cennika"],
] as const;

describe("metadane za flagą", () => {
  it.each(METADATA)("%s: bez flagi 404, tytuł i opis nie wyciekają", async (_name, generateMetadata) => {
    vi.stubEnv("FREE_TOOLS", undefined);
    await expect(generateMetadata()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.notFound).toHaveBeenCalledTimes(1);
  });

  it.each(METADATA)("%s: z flagą tytuł i opis narzędzia", async (_name, generateMetadata, titleStart) => {
    vi.stubEnv("FREE_TOOLS", "on");
    const metadata = await generateMetadata();
    expect(String(metadata.title)).toMatch(new RegExp(`^${titleStart}`));
    expect(metadata.description).toMatch(/Bez konta/);
    expect(mocks.notFound).not.toHaveBeenCalled();
  });
});

describe("kalkulator pustych terminów", () => {
  beforeEach(() => {
    vi.stubEnv("FREE_TOOLS", "on");
  });

  it("po wypełnieniu pól pokazuje kwotę miesięczną, roczną i rachunek", async () => {
    const user = userEvent.setup();
    render(EmptySlotsCalculatorPage() as ReactElement);
    expect(screen.getByTestId("empty-slots-placeholder")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Liczba stanowisk"), "2");
    await user.type(screen.getByLabelText("Godziny pracy w tygodniu"), "40");
    await user.type(screen.getByLabelText("Średni czas wizyty"), "60");
    await user.type(screen.getByLabelText("Średnia cena wizyty"), "120");
    await user.type(screen.getByLabelText("Odsetek pustych terminów"), "15");
    await user.type(screen.getByLabelText("Odsetek nieprzyjść"), "5");

    expect(screen.getByTestId("empty-slots-monthly")).toHaveTextContent("8 008 zł");
    expect(screen.getByTestId("empty-slots-yearly")).toHaveTextContent("96 096 zł");
    expect(screen.getByTestId("empty-slots-explanation")).toHaveTextContent("= 80.");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("czytnik ekranu dostaje jedno zdanie z kwotami, nie całą sekcję wyniku", async () => {
    const user = userEvent.setup();
    render(EmptySlotsCalculatorPage() as ReactElement);
    const announcement = screen.getByRole("status");
    expect(announcement).toHaveAttribute("aria-live", "polite");
    expect(announcement).toBeEmptyDOMElement();
    expect(screen.getByTestId("empty-slots-result")).not.toHaveAttribute("aria-live");

    await user.type(screen.getByLabelText("Liczba stanowisk"), "2");
    await user.type(screen.getByLabelText("Godziny pracy w tygodniu"), "40");
    await user.type(screen.getByLabelText("Średni czas wizyty"), "60");
    await user.type(screen.getByLabelText("Średnia cena wizyty"), "120");
    await user.type(screen.getByLabelText("Odsetek pustych terminów"), "15");
    await user.type(screen.getByLabelText("Odsetek nieprzyjść"), "5");

    expect(announcement).toHaveTextContent("Tracisz 8 008 zł miesięcznie i 96 096 zł rocznie.");
    expect(announcement).not.toHaveTextContent("Jak to liczymy");

    await user.clear(screen.getByLabelText("Odsetek nieprzyjść"));
    expect(announcement).toBeEmptyDOMElement();
  });

  it("błędna wartość: komunikat przy polu, pole oznaczone, brak wyniku", async () => {
    const user = userEvent.setup();
    render(EmptySlotsCalculatorPage() as ReactElement);
    const stations = screen.getByLabelText("Liczba stanowisk");
    await user.type(stations, "0");
    expect(stations).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Liczba stanowisk: od 1 do 50.")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-slots-monthly")).not.toBeInTheDocument();
  });

  it("pusty formularz nie zaczyna się od błędów; błąd po opuszczeniu pustego pola", async () => {
    const user = userEvent.setup();
    render(EmptySlotsCalculatorPage() as ReactElement);
    expect(screen.queryByText(/wpisz liczbę/)).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("Liczba stanowisk"));
    await user.tab();
    expect(screen.getByText("Liczba stanowisk: wpisz liczbę.")).toBeInTheDocument();
  });
});

describe("generator cennika", () => {
  beforeEach(() => {
    vi.stubEnv("FREE_TOOLS", "on");
  });

  it("podgląd na żywo z dopiskiem widocznym przed pobraniem", async () => {
    const user = userEvent.setup();
    render(PriceListGeneratorPage() as ReactElement);
    expect(screen.getByTestId("price-list-footer-note")).toHaveTextContent(PRICE_LIST_FOOTER);

    await user.type(screen.getByLabelText("Nazwa salonu (opcjonalnie)"), "Studio Ania");
    const firstRow = screen.getAllByTestId("price-list-row")[0]!;
    await user.type(within(firstRow).getByLabelText("Nazwa usługi"), "Strzyżenie damskie");
    await user.type(within(firstRow).getByLabelText("Cena (zł)"), "120");
    await user.type(within(firstRow).getByLabelText("Czas (min, opcjonalnie)"), "90");

    const preview = screen.getByTestId("price-list-preview");
    expect(preview).toHaveTextContent("Studio Ania");
    expect(preview).toHaveTextContent("Strzyżenie damskie");
    expect(preview).toHaveTextContent("120 zł");
    expect(preview).toHaveTextContent("1 h 30 min");
    expect(screen.getByTestId("price-list-footer")).toHaveTextContent(PRICE_LIST_FOOTER);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("wklejona lista zastępuje puste wiersze", async () => {
    const user = userEvent.setup();
    render(PriceListGeneratorPage() as ReactElement);
    await user.click(screen.getByText("Wklej listę z notatek"));
    await user.type(screen.getByLabelText(/Jedna usługa w linii/), "Manicure; 80; 45{enter}Pedicure; 110; 60");
    await user.click(screen.getByRole("button", { name: "Wstaw usługi" }));

    expect(screen.getAllByTestId("price-list-row")).toHaveLength(2);
    expect(screen.getByTestId("price-list-status")).toHaveTextContent("Wstawiono 2 usługi.");
    const preview = screen.getByTestId("price-list-preview");
    expect(preview).toHaveTextContent("Manicure");
    expect(preview).toHaveTextContent("Pedicure");
  });

  it("pobranie bez usług: komunikat zamiast pliku", async () => {
    const user = userEvent.setup();
    render(PriceListGeneratorPage() as ReactElement);
    await user.click(screen.getByRole("button", { name: "Pobierz PDF do druku" }));
    expect(screen.getByTestId("price-list-status")).toHaveTextContent("Dodaj co najmniej jedną usługę.");
  });

  it("usunięcie wiersza i dodanie nowego", async () => {
    const user = userEvent.setup();
    render(PriceListGeneratorPage() as ReactElement);
    expect(screen.getAllByTestId("price-list-row")).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: "Usuń usługę 3" }));
    expect(screen.getAllByTestId("price-list-row")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Dodaj usługę" }));
    expect(screen.getAllByTestId("price-list-row")).toHaveLength(3);
  });

  it("wklejanie ponad wolne miejsca: komunikat podaje faktycznie wstawione i pominięte", async () => {
    const user = userEvent.setup();
    render(PriceListGeneratorPage() as ReactElement);
    await user.click(screen.getByText("Wklej listę z notatek"));
    const textarea = screen.getByLabelText(/Jedna usługa w linii/);
    const insert = screen.getByRole("button", { name: "Wstaw usługi" });

    await user.click(textarea);
    await user.paste(pastedLines(30));
    await user.click(insert);
    expect(screen.getAllByTestId("price-list-row")).toHaveLength(30);
    expect(screen.getByTestId("price-list-status")).toHaveTextContent("Wstawiono 30 usług.");

    await user.click(textarea);
    await user.paste(pastedLines(20, 31));
    await user.click(insert);
    expect(screen.getAllByTestId("price-list-row")).toHaveLength(PRICE_LIST_LIMITS.maxServices);
    expect(screen.getByTestId("price-list-status")).toHaveTextContent(
      `Wstawiono 10 usług. Pominięto 10 ponad limit ${PRICE_LIST_LIMITS.maxServices}.`
    );
  });

  it("wklejanie do pełnego cennika: błąd, wiersze bez zmian, tekst zostaje w polu", async () => {
    const user = userEvent.setup();
    render(PriceListGeneratorPage() as ReactElement);
    await user.click(screen.getByText("Wklej listę z notatek"));
    const textarea = screen.getByLabelText(/Jedna usługa w linii/);
    const insert = screen.getByRole("button", { name: "Wstaw usługi" });

    await user.click(textarea);
    await user.paste(pastedLines(PRICE_LIST_LIMITS.maxServices + 2));
    await user.click(insert);
    expect(screen.getByTestId("price-list-status")).toHaveTextContent(
      `Wstawiono ${PRICE_LIST_LIMITS.maxServices} usług. Pominięto 2 ponad limit`
    );

    await user.click(textarea);
    await user.paste("Masaż; 150; 60");
    await user.click(insert);
    expect(screen.getAllByTestId("price-list-row")).toHaveLength(PRICE_LIST_LIMITS.maxServices);
    expect(screen.getByTestId("price-list-status")).toHaveTextContent(
      `Cennik ma już ${PRICE_LIST_LIMITS.maxServices} usług, to limit.`
    );
    expect(textarea).toHaveValue("Masaż; 150; 60");
  });

  it.each([
    [
      "moduł eksportu się nie ładuje",
      () => {
        throw new Error("Failed to fetch dynamically imported module");
      },
    ],
    [
      "pobranie odrzuca obietnicę",
      () => ({
        downloadPriceListPdf: vi.fn().mockRejectedValue(new Error("font")),
        downloadPriceListImage: vi.fn().mockRejectedValue(new Error("canvas")),
      }),
    ],
  ])("błąd pobrania (%s): komunikat i odblokowane przyciski", async (_label, factory) => {
    vi.doMock(EXPORT_MODULE, factory);
    const user = userEvent.setup();
    render(PriceListGeneratorPage() as ReactElement);
    const firstRow = screen.getAllByTestId("price-list-row")[0]!;
    await user.type(within(firstRow).getByLabelText("Nazwa usługi"), "Manicure");
    await user.type(within(firstRow).getByLabelText("Cena (zł)"), "80");
    for (const row of screen.getAllByTestId("price-list-row").slice(1)) {
      await user.click(within(row).getByRole("button", { name: /Usuń usługę/ }));
    }

    await user.click(screen.getByRole("button", { name: "Pobierz PDF do druku" }));
    expect(await screen.findByText(/Nie udało się przygotować PDF/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pobierz PDF do druku" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Pobierz grafikę na Instagram" })).toBeEnabled();
  });
});
