/**
 * Generator cennika: walidacja usług, wklejanie listy, formatowanie i układ
 * grafiki kwadratowej (src/lib/free-tools/price-list.ts).
 */
import { describe, expect, it } from "vitest";
import { NBSP } from "@/lib/free-tools/empty-slots";
import {
  PRICE_LIST_DEFAULT_TITLE,
  PRICE_LIST_FOOTER,
  PRICE_LIST_LIMITS,
  SQUARE_IMAGE,
  emptyServiceRow,
  evaluatePriceList,
  formatServiceDuration,
  formatServicePrice,
  mergePastedServices,
  parsePastedServices,
  priceListFileName,
  priceListTitle,
  servicesCountLabel,
  squareImageLayout,
  type ServiceRowValues,
} from "@/lib/free-tools/price-list";

function row(name: string, price: string, duration = ""): ServiceRowValues {
  return { name, price, duration };
}

describe("evaluatePriceList — poprawne dane", () => {
  it("usługi z ceną i czasem; nazwa salonu i nazwy przycięte", () => {
    const evaluation = evaluatePriceList({
      salonName: "  Studio Ania  ",
      services: [row(" Strzyżenie damskie ", "120", "60"), row("Koloryzacja", "249,99 zł", "120 min")],
    });
    expect(evaluation).toEqual({
      ok: true,
      priceList: {
        salonName: "Studio Ania",
        services: [
          { name: "Strzyżenie damskie", price: 120, duration: 60 },
          { name: "Koloryzacja", price: 249.99, duration: 120 },
        ],
      },
    });
  });

  it("czas jest opcjonalny, a puste wiersze są pomijane", () => {
    const evaluation = evaluatePriceList({
      salonName: "",
      services: [emptyServiceRow(), row("Konsultacja", "0"), emptyServiceRow()],
    });
    expect(evaluation).toEqual({
      ok: true,
      priceList: { salonName: "", services: [{ name: "Konsultacja", price: 0, duration: null }] },
    });
  });

  it("wartości graniczne: cena 100 000 zł, czas 5 i 600 minut, nazwa 80 znaków", () => {
    const longName = "a".repeat(PRICE_LIST_LIMITS.serviceNameMax);
    const evaluation = evaluatePriceList({
      salonName: "s".repeat(PRICE_LIST_LIMITS.salonNameMax),
      services: [row(longName, "100000", "5"), row("Pakiet", "0,29", "600")],
    });
    expect(evaluation.ok).toBe(true);
    if (!evaluation.ok) return;
    expect(evaluation.priceList.services[1]?.price).toBe(0.29);
  });

  it(`limit ${PRICE_LIST_LIMITS.maxServices} usług przechodzi`, () => {
    const services = Array.from({ length: PRICE_LIST_LIMITS.maxServices }, (_, i) => row(`Usługa ${i + 1}`, "50"));
    expect(evaluatePriceList({ salonName: "", services }).ok).toBe(true);
  });
});

describe("evaluatePriceList — błędne dane", () => {
  it("brak usług: komunikat listy", () => {
    const evaluation = evaluatePriceList({ salonName: "", services: [emptyServiceRow()] });
    expect(evaluation).toEqual({ ok: false, errors: { list: "Dodaj co najmniej jedną usługę.", services: {} } });
  });

  it("za dużo usług: komunikat listy", () => {
    const services = Array.from({ length: PRICE_LIST_LIMITS.maxServices + 1 }, (_, i) => row(`U${i}`, "10"));
    const evaluation = evaluatePriceList({ salonName: "", services });
    expect(evaluation.ok).toBe(false);
    if (evaluation.ok) return;
    expect(evaluation.errors.list).toBe(`Najwyżej ${PRICE_LIST_LIMITS.maxServices} usług.`);
  });

  it("błędy przypisane do wierszy formularza, także za pominiętym pustym wierszem", () => {
    const evaluation = evaluatePriceList({
      salonName: "",
      services: [emptyServiceRow(), row("", "abc", "2,5"), row("Manicure", "-10", "4")],
    });
    expect(evaluation.ok).toBe(false);
    if (evaluation.ok) return;
    expect(evaluation.errors.services).toEqual({
      1: {
        name: "Nazwa usługi: wpisz nazwę.",
        price: "Cena: wpisz liczbę, np. 120 albo 99,50.",
        duration: "Czas: wpisz pełne minuty, np. 45.",
      },
      2: {
        price: "Cena: wpisz liczbę, np. 120 albo 99,50.",
        duration: "Czas: od 5 do 600 minut.",
      },
    });
  });

  it.each([
    ["99,999", "Cena: najwyżej dwa miejsca po przecinku."],
    ["100000,01", "Cena: od 0 do 100000 zł."],
    ["", "Cena: wpisz liczbę, np. 120 albo 99,50."],
  ])("cena %j → %s", (price, message) => {
    const evaluation = evaluatePriceList({ salonName: "", services: [row("Usługa", price)] });
    expect(evaluation.ok).toBe(false);
    if (evaluation.ok) return;
    expect(evaluation.errors.services[0]?.price).toBe(message);
  });

  it("czas 601 minut i nazwa dłuższa niż limit", () => {
    const evaluation = evaluatePriceList({
      salonName: "x".repeat(PRICE_LIST_LIMITS.salonNameMax + 1),
      services: [row("n".repeat(PRICE_LIST_LIMITS.serviceNameMax + 1), "10", "601")],
    });
    expect(evaluation.ok).toBe(false);
    if (evaluation.ok) return;
    expect(evaluation.errors.salonName).toBe(`Nazwa salonu: najwyżej ${PRICE_LIST_LIMITS.salonNameMax} znaków.`);
    expect(evaluation.errors.services[0]).toEqual({
      name: `Nazwa usługi: najwyżej ${PRICE_LIST_LIMITS.serviceNameMax} znaków.`,
      duration: "Czas: od 5 do 600 minut.",
    });
  });
});

describe("parsePastedServices — lista z notatek", () => {
  it("średniki i tabulatory, puste linie pomijane, czas opcjonalny", () => {
    const text = "Strzyżenie damskie; 120; 60\r\n\n  Koloryzacja\t250\t120  \nKonsultacja;0";
    expect(parsePastedServices(text)).toEqual({
      rows: [row("Strzyżenie damskie", "120", "60"), row("Koloryzacja", "250", "120"), row("Konsultacja", "0", "")],
      truncated: 0,
    });
  });

  it("linia bez separatora trafia w całości do nazwy (walidacja upomni się o cenę)", () => {
    expect(parsePastedServices("Henna brwi 40 zł").rows).toEqual([row("Henna brwi 40 zł", "", "")]);
  });

  it("pusty tekst: zero wierszy", () => {
    expect(parsePastedServices("  \n\n ")).toEqual({ rows: [], truncated: 0 });
  });

  it("nadmiar ponad limit jest odcinany i liczony", () => {
    const text = Array.from({ length: PRICE_LIST_LIMITS.maxServices + 3 }, (_, i) => `U${i};10`).join("\n");
    const parsed = parsePastedServices(text);
    expect(parsed.rows).toHaveLength(PRICE_LIST_LIMITS.maxServices);
    expect(parsed.truncated).toBe(3);
  });
});

describe("formatowanie", () => {
  it("cena: bez groszy, gdy pełna; grosze z przecinkiem; tysiące ze spacją", () => {
    expect(formatServicePrice(120)).toBe(`120${NBSP}zł`);
    expect(formatServicePrice(99.5)).toBe(`99,50${NBSP}zł`);
    expect(formatServicePrice(0)).toBe(`0${NBSP}zł`);
    expect(formatServicePrice(1200)).toBe(`1${NBSP}200${NBSP}zł`);
    expect(formatServicePrice(100000)).toBe(`100${NBSP}000${NBSP}zł`);
  });

  it("czas: minuty, pełne godziny, godziny z minutami", () => {
    expect(formatServiceDuration(45)).toBe(`45${NBSP}min`);
    expect(formatServiceDuration(60)).toBe(`1${NBSP}h`);
    expect(formatServiceDuration(90)).toBe(`1${NBSP}h 30${NBSP}min`);
    expect(formatServiceDuration(600)).toBe(`10${NBSP}h`);
  });

  it("tytuł: nazwa salonu albo „Cennik”", () => {
    expect(priceListTitle({ salonName: "" })).toBe(PRICE_LIST_DEFAULT_TITLE);
    expect(priceListTitle({ salonName: "Studio Ania" })).toBe("Studio Ania");
  });

  it("dopisek na pliku", () => {
    expect(PRICE_LIST_FOOTER).toBe("Cennik przygotowany w MyHelper");
  });

  it("nazwa pliku: polskie litery bez ogonków, bez znaków specjalnych", () => {
    expect(priceListFileName("", "pdf")).toBe("cennik.pdf");
    expect(priceListFileName("Salon Łucja & Żaneta", "png")).toBe("cennik-salon-lucja-zaneta.png");
    expect(priceListFileName("!!!", "pdf")).toBe("cennik.pdf");
    expect(priceListFileName("a".repeat(60), "pdf")).toBe(`cennik-${"a".repeat(40)}.pdf`);
  });

  it.each([
    [1, "1 usługa"],
    [2, "2 usługi"],
    [4, "4 usługi"],
    [5, "5 usług"],
    [12, "12 usług"],
    [14, "14 usług"],
    [22, "22 usługi"],
    [25, "25 usług"],
  ])("odmiana: %d → %s", (count, label) => {
    expect(servicesCountLabel(count)).toBe(label);
  });
});

describe("squareImageLayout — grafika na Instagram", () => {
  const available = SQUARE_IMAGE.size - SQUARE_IMAGE.padding * 2 - SQUARE_IMAGE.headerHeight - SQUARE_IMAGE.footerHeight;

  it("kilka usług: największe wiersze, wszystko widać", () => {
    expect(squareImageLayout(3)).toEqual({
      rowHeight: SQUARE_IMAGE.maxRowHeight,
      fontSize: Math.round(SQUARE_IMAGE.maxRowHeight * SQUARE_IMAGE.fontRatio),
      visibleCount: 3,
      hiddenCount: 0,
    });
  });

  it("więcej usług: wiersze maleją, ale wszystko mieści się w polu", () => {
    const layout = squareImageLayout(12);
    expect(layout.visibleCount).toBe(12);
    expect(layout.rowHeight * 12).toBeLessThanOrEqual(available);
    expect(layout.rowHeight).toBeGreaterThanOrEqual(SQUARE_IMAGE.minRowHeight);
  });

  it("limit usług: minimalna wysokość wiersza, reszta poza grafiką", () => {
    const layout = squareImageLayout(PRICE_LIST_LIMITS.maxServices);
    expect(layout.rowHeight).toBe(SQUARE_IMAGE.minRowHeight);
    expect(layout.visibleCount).toBe(Math.floor(available / SQUARE_IMAGE.minRowHeight));
    expect(layout.visibleCount + layout.hiddenCount).toBe(PRICE_LIST_LIMITS.maxServices);
    expect(layout.hiddenCount).toBeGreaterThan(0);
  });

  it("zero usług: nic do pokazania", () => {
    expect(squareImageLayout(0)).toMatchObject({ visibleCount: 0, hiddenCount: 0 });
  });
});

describe("mergePastedServices — wklejone usługi do formularza", () => {
  const max = PRICE_LIST_LIMITS.maxServices;
  const many = (count: number, prefix: string) => Array.from({ length: count }, (_, i) => row(`${prefix} ${i + 1}`, "50"));

  it("puste wiersze znikają, wklejone trafiają na koniec", () => {
    const current = [{ key: 1, ...row("Manicure", "80") }, { key: 2, ...row("", "") }, { key: 3, ...row(" ", "", " ") }];
    const result = mergePastedServices(current, [row("Pedicure", "110")]);
    expect(result.kept).toEqual([{ key: 1, ...row("Manicure", "80") }]);
    expect(result.inserted).toEqual([row("Pedicure", "110")]);
    expect(result.skipped).toBe(0);
  });

  it("limit liczony razem z wypełnionymi: 30 + 20 wklejonych = 10 wstawionych, 10 pominiętych", () => {
    const result = mergePastedServices(many(30, "Stara"), many(20, "Nowa"));
    expect(result.kept).toHaveLength(30);
    expect(result.inserted).toHaveLength(max - 30);
    expect(result.inserted[0]).toEqual(row("Nowa 1", "50"));
    expect(result.skipped).toBe(10);
  });

  it("dokładnie do limitu: nic nie pominięte", () => {
    const result = mergePastedServices(many(max - 2, "Stara"), many(2, "Nowa"));
    expect(result.inserted).toHaveLength(2);
    expect(result.skipped).toBe(0);
  });

  it("pełny cennik: nic nie wstawione, wszystkie pominięte", () => {
    const result = mergePastedServices(many(max, "Stara"), many(3, "Nowa"));
    expect(result.kept).toHaveLength(max);
    expect(result.inserted).toEqual([]);
    expect(result.skipped).toBe(3);
  });

  it("wiersz tylko z ceną albo czasem liczy się jako wypełniony", () => {
    const result = mergePastedServices([row("", "80"), row("", "", "30")], []);
    expect(result.kept).toHaveLength(2);
  });
});
