/**
 * Zegar salonu (Europe/Warsaw) przy procesie w UTC: dzień, minuty, początek doby
 * (także w dni zmiany czasu) i arytmetyka kluczy dnia.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addDaysToDayKey,
  addMonthsToDayKey,
  dayKeyInSalonZone,
  formatSalonDate,
  formatSalonDateTime,
  formatSalonTime,
  isValidDayKey,
  minutesOfDayInSalonZone,
  mondayOfDayKey,
  salonDayEnd,
  salonDayStart,
  salonMonthStart,
  salonMonthStartDayKey,
  salonRangeEnd,
  salonRangeStart,
  salonWallClockToInstant,
  salonYearMonth,
  weekdayOfDayKey,
  type SalonDateFormatOptions,
} from "@/lib/salon-clock";

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("dayKeyInSalonZone / minutesOfDayInSalonZone", () => {
  it("proces w UTC: 08:00Z latem to 10:00 w Warszawie", () => {
    expect(new Date("2026-07-07T08:00:00Z").getHours()).toBe(8);
    expect(minutesOfDayInSalonZone(new Date("2026-07-07T08:00:00Z"))).toBe(600);
    expect(dayKeyInSalonZone(new Date("2026-07-07T08:00:00Z"))).toBe("2026-07-07");
  });

  it("zimą przesunięcie +01:00", () => {
    expect(minutesOfDayInSalonZone(new Date("2026-01-13T09:00:00Z"))).toBe(600);
  });

  it("22:30Z to już następny dzień w Warszawie, 00:30", () => {
    const d = new Date("2026-07-06T22:30:00Z");
    expect(dayKeyInSalonZone(d)).toBe("2026-07-07");
    expect(minutesOfDayInSalonZone(d)).toBe(30);
  });

  it("23:30Z 1 grudnia: proces jeszcze 12-01, dzień salonu już 12-02 (urodziny \"dziś\")", () => {
    vi.setSystemTime(new Date("2026-12-01T23:30:00Z"));
    const now = new Date();
    expect(now.getMonth() + 1).toBe(12);
    expect(now.getDate()).toBe(1);
    expect(dayKeyInSalonZone(now)).toBe("2026-12-02");
    expect(dayKeyInSalonZone(now).slice(5)).toBe("12-02");
  });

  it("północ w Warszawie to minuta 0", () => {
    expect(minutesOfDayInSalonZone(new Date("2026-07-06T22:00:00Z"))).toBe(0);
  });
});

describe("salonDayStart", () => {
  it.each([
    ["2026-07-07", "2026-07-06T22:00:00.000Z"],
    ["2026-01-13", "2026-01-12T23:00:00.000Z"],
    // Dzień zmiany czasu na letni (29.03.2026) zaczyna się jeszcze w CET.
    ["2026-03-29", "2026-03-28T23:00:00.000Z"],
    ["2026-03-30", "2026-03-29T22:00:00.000Z"],
    // Dzień zmiany czasu na zimowy (25.10.2026) zaczyna się jeszcze w CEST.
    ["2026-10-25", "2026-10-24T22:00:00.000Z"],
    ["2026-10-26", "2026-10-25T23:00:00.000Z"],
  ])("%s zaczyna się o %s", (dayKey, iso) => {
    expect(salonDayStart(dayKey).toISOString()).toBe(iso);
  });

  it("zły dzień → RangeError", () => {
    expect(() => salonDayStart("2026-02-31")).toThrow(RangeError);
  });
});

describe("salonWallClockToInstant", () => {
  it.each([
    // Lato (+02:00) i zima (+01:00).
    ["2026-07-07", 540, "2026-07-07T07:00:00.000Z"],
    ["2026-01-13", 540, "2026-01-13T08:00:00.000Z"],
    // 29.03.2026: do 02:00 CET, od 03:00 CEST.
    ["2026-03-29", 90, "2026-03-29T00:30:00.000Z"],
    ["2026-03-29", 210, "2026-03-29T01:30:00.000Z"],
    ["2026-03-29", 540, "2026-03-29T07:00:00.000Z"],
    ["2026-03-29", 1020, "2026-03-29T15:00:00.000Z"],
    // 25.10.2026: do 03:00 CEST, potem 02:00 CET.
    ["2026-10-25", 60, "2026-10-24T23:00:00.000Z"],
    ["2026-10-25", 540, "2026-10-25T08:00:00.000Z"],
    ["2026-10-25", 1020, "2026-10-25T16:00:00.000Z"],
    // Granica doby: 23:30 i 00:30 w Warszawie; 00:30 to w UTC jeszcze poprzednia data.
    ["2026-07-06", 1410, "2026-07-06T21:30:00.000Z"],
    ["2026-07-07", 30, "2026-07-06T22:30:00.000Z"],
    // Koniec zmiany „24:00” → północ następnego dnia salonu.
    ["2026-07-07", 1440, "2026-07-07T22:00:00.000Z"],
    ["2026-03-29", 1440, "2026-03-29T22:00:00.000Z"],
  ])("%s, minuta %i → %s", (dayKey, minutes, iso) => {
    const instant = salonWallClockToInstant(dayKey, minutes);
    expect(instant.toISOString()).toBe(iso);
  });

  it("wynik wraca na ten sam zegar salonu (poza godziną zmiany czasu)", () => {
    for (const dayKey of ["2026-03-29", "2026-10-25", "2026-07-07"]) {
      for (const minutes of [0, 60, 180, 540, 1020, 1410]) {
        const instant = salonWallClockToInstant(dayKey, minutes);
        expect(dayKeyInSalonZone(instant)).toBe(dayKey);
        expect(minutesOfDayInSalonZone(instant)).toBe(minutes);
      }
    }
  });

  it("skrót salonDayStart + minuty myli się w dzień zmiany czasu, funkcja nie", () => {
    const naive = new Date(salonDayStart("2026-03-29").getTime() + 540 * 60_000);
    expect(minutesOfDayInSalonZone(naive)).toBe(600);
    expect(minutesOfDayInSalonZone(salonWallClockToInstant("2026-03-29", 540))).toBe(540);
  });

  it("godzina, której nie ma (02:30 w dniu zmiany na czas letni), przesuwa się do przodu: 03:30 CEST", () => {
    const instant = salonWallClockToInstant("2026-03-29", 150);
    expect(instant.toISOString()).toBe("2026-03-29T01:30:00.000Z");
    expect(dayKeyInSalonZone(instant)).toBe("2026-03-29");
    expect(minutesOfDayInSalonZone(instant)).toBe(210);
  });

  it("godzina podwójna (02:30 w dniu zmiany na czas zimowy) to późniejsze wystąpienie, CET", () => {
    // 02:30 CEST = 00:30Z, 02:30 CET = 01:30Z; funkcja wybiera drugie.
    const instant = salonWallClockToInstant("2026-10-25", 150);
    expect(instant.toISOString()).toBe("2026-10-25T01:30:00.000Z");
    expect(minutesOfDayInSalonZone(instant)).toBe(150);
  });

  it.each([-1, 1441, 1.5, Number.NaN])("minuty %s → RangeError", (minutes) => {
    expect(() => salonWallClockToInstant("2026-07-07", minutes)).toThrow(RangeError);
  });

  it("zły dzień → RangeError", () => {
    expect(() => salonWallClockToInstant("2026-02-30", 540)).toThrow(RangeError);
  });
});

describe("klucze dnia", () => {
  it.each(["2026-07-07", "2028-02-29"])("%s jest poprawny", (key) => {
    expect(isValidDayKey(key)).toBe(true);
  });

  it.each(["2026-02-31", "2026-7-7", "2026-07-07T00:00", "", "nie-data", "2027-02-29"])(
    "%j jest niepoprawny",
    (key) => {
      expect(isValidDayKey(key)).toBe(false);
    }
  );

  it("addDaysToDayKey przechodzi przez koniec miesiąca i roku", () => {
    expect(addDaysToDayKey("2026-12-01", 90)).toBe("2027-03-01");
    expect(addDaysToDayKey("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToDayKey("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("addMonthsToDayKey przycina do końca miesiąca i przechodzi przez rok", () => {
    expect(addMonthsToDayKey("2026-07-15", -3)).toBe("2026-04-15");
    expect(addMonthsToDayKey("2026-05-31", -3)).toBe("2026-02-28");
    expect(addMonthsToDayKey("2028-05-31", -3)).toBe("2028-02-29");
    expect(addMonthsToDayKey("2026-02-15", -3)).toBe("2025-11-15");
    expect(addMonthsToDayKey("2026-11-30", 3)).toBe("2027-02-28");
  });

  it("weekdayOfDayKey nie zależy od strefy procesu", () => {
    expect(weekdayOfDayKey("2026-07-07")).toBe(2); // wtorek
    expect(weekdayOfDayKey("2026-07-05")).toBe(0); // niedziela
  });

  it("zły klucz w arytmetyce → RangeError", () => {
    expect(() => addDaysToDayKey("x", 1)).toThrow(RangeError);
    expect(() => weekdayOfDayKey("2026-13-01")).toThrow(RangeError);
  });
});

describe("salonDayEnd — ostatnia ms dnia salonu", () => {
  it.each([
    ["2026-07-07", "2026-07-07T21:59:59.999Z"],
    ["2026-01-13", "2026-01-13T22:59:59.999Z"],
    // 29.03.2026 trwa 23 h: 23:00Z poprzedniego dnia – 22:00Z.
    ["2026-03-29", "2026-03-29T21:59:59.999Z"],
    // 25.10.2026 trwa 25 h: 22:00Z poprzedniego dnia – 23:00Z.
    ["2026-10-25", "2026-10-25T22:59:59.999Z"],
    ["2026-12-31", "2026-12-31T22:59:59.999Z"],
  ])("%s kończy się o %s", (dayKey, iso) => {
    expect(salonDayEnd(dayKey).toISOString()).toBe(iso);
  });

  it("długość doby: 24 h, 23 h (29.03) i 25 h (25.10)", () => {
    const hours = (d: string) => (salonDayEnd(d).getTime() + 1 - salonDayStart(d).getTime()) / 3_600_000;
    expect(hours("2026-07-07")).toBe(24);
    expect(hours("2026-03-29")).toBe(23);
    expect(hours("2026-10-25")).toBe(25);
  });

  it("stare setHours(23,59,59,999) w UTC kończyło dzień o 01:59 następnego dnia w Warszawie", () => {
    const naive = new Date("2026-07-07");
    naive.setHours(23, 59, 59, 999);
    expect(dayKeyInSalonZone(naive)).toBe("2026-07-08");
    expect(dayKeyInSalonZone(salonDayEnd("2026-07-07"))).toBe("2026-07-07");
  });

  it("zły dzień → RangeError", () => {
    expect(() => salonDayEnd("2026-02-30")).toThrow(RangeError);
  });
});

describe("salonRangeStart / salonRangeEnd — parametry dateFrom/dateTo", () => {
  it("dzień z formularza → północ i koniec dnia salonu", () => {
    expect(salonRangeStart("2026-07-07").toISOString()).toBe("2026-07-06T22:00:00.000Z");
    expect(salonRangeEnd("2026-07-07").toISOString()).toBe("2026-07-07T21:59:59.999Z");
  });

  it("dni zmiany czasu", () => {
    expect(salonRangeStart("2026-03-29").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(salonRangeEnd("2026-03-29").toISOString()).toBe("2026-03-29T21:59:59.999Z");
    expect(salonRangeStart("2026-10-25").toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(salonRangeEnd("2026-10-25").toISOString()).toBe("2026-10-25T22:59:59.999Z");
  });

  it("pełna data z godziną: start dokładny, koniec = koniec dnia salonu tej chwili", () => {
    expect(salonRangeStart("2026-07-07T10:15:00Z").toISOString()).toBe("2026-07-07T10:15:00.000Z");
    // 22:30Z 06.07 to w Warszawie już 07.07, 00:30 — granica doby.
    expect(salonRangeEnd("2026-07-06T22:30:00Z").toISOString()).toBe("2026-07-07T21:59:59.999Z");
  });

  it("napis nieczytelny → Invalid Date, bez wyjątku (jak dotąd)", () => {
    expect(Number.isNaN(salonRangeStart("nie-data").getTime())).toBe(true);
    expect(Number.isNaN(salonRangeEnd("nie-data").getTime())).toBe(true);
  });
});

describe("salonMonthStart / salonMonthStartDayKey", () => {
  it("23:30 31.07 w Warszawie (21:30Z) to jeszcze lipiec, 22:30Z to już sierpień", () => {
    expect(salonMonthStartDayKey(new Date("2026-07-31T21:30:00Z"))).toBe("2026-07-01");
    expect(salonMonthStartDayKey(new Date("2026-07-31T22:30:00Z"))).toBe("2026-08-01");
  });

  it("północ salonu pierwszego dnia: lato +02:00, zima +01:00", () => {
    expect(salonMonthStart(new Date("2026-07-15T12:00:00Z")).toISOString()).toBe("2026-06-30T22:00:00.000Z");
    expect(salonMonthStart(new Date("2026-01-15T12:00:00Z")).toISOString()).toBe("2025-12-31T23:00:00.000Z");
  });

  it("przesunięcie o miesiące przez granicę roku", () => {
    const now = new Date("2026-01-15T12:00:00Z");
    expect(salonMonthStartDayKey(now, -1)).toBe("2025-12-01");
    expect(salonMonthStartDayKey(now, -2)).toBe("2025-11-01");
    expect(salonMonthStartDayKey(now, 1)).toBe("2026-02-01");
    expect(salonMonthStartDayKey(new Date("2026-12-15T12:00:00Z"), 1)).toBe("2027-01-01");
  });

  it("miesiąc ze zmianą czasu: koniec marca = północ 1.04 CEST minus 1 ms", () => {
    const end = new Date(salonMonthStart(new Date("2026-03-15T12:00:00Z"), 1).getTime() - 1);
    expect(end.toISOString()).toBe("2026-03-31T21:59:59.999Z");
  });
});

describe("mondayOfDayKey", () => {
  it.each([
    ["2026-07-06", "2026-07-06"], // poniedziałek
    ["2026-07-08", "2026-07-06"], // środa
    ["2026-07-12", "2026-07-06"], // niedziela należy do tygodnia od poniedziałku
    ["2026-03-29", "2026-03-23"], // niedziela zmiany czasu
    ["2027-01-01", "2026-12-28"], // przez granicę roku
  ])("%s → %s", (dayKey, monday) => {
    expect(mondayOfDayKey(dayKey)).toBe(monday);
  });
});

describe("salonYearMonth", () => {
  it.each([
    // 1.04 00:30 CEST — proces w UTC widzi jeszcze 31.03.
    ["2026-03-31T22:30:00Z", 2026, 4],
    // 31.03 23:30 CEST — granica doby: jeszcze marzec.
    ["2026-03-31T21:30:00Z", 2026, 3],
    // Dzień zmiany na czas letni (29.03): 03:30 CEST.
    ["2026-03-29T01:30:00Z", 2026, 3],
    // 1.01.2027 00:30 CET — proces w UTC widzi jeszcze 31.12.2026.
    ["2026-12-31T23:30:00Z", 2027, 1],
    // 31.10 po zmianie na czas zimowy (25.10): 23:30 CET to jeszcze październik…
    ["2026-10-31T22:30:00Z", 2026, 10],
    // …a 00:00 CET 1.11 to już listopad.
    ["2026-10-31T23:00:00Z", 2026, 11],
  ])("%s → %i-%i", (iso, year, month) => {
    expect(salonYearMonth(new Date(iso))).toEqual({ year, month });
  });

  it("proces w UTC dałby miesiąc poprzedni", () => {
    const d = new Date("2026-03-31T22:30:00Z");
    expect(d.getMonth() + 1).toBe(3);
    expect(salonYearMonth(d).month).toBe(4);
  });
});

describe("formatSalonDate / formatSalonTime / formatSalonDateTime (tekst dla klienta i salonu)", () => {
  it("proces naprawdę w UTC (bez tego test przeszedłby na pusto)", () => {
    expect(new Date("2026-07-07T08:00:00Z").getHours()).toBe(8);
  });

  it.each([
    ["lato (CEST)", "2026-07-07T08:00:00Z"],
    ["zima (CET)", "2026-01-13T09:00:00Z"],
    ["29.03.2026, zmiana na czas letni", "2026-03-29T08:00:00Z"],
    ["25.10.2026, zmiana na czas zimowy", "2026-10-25T09:00:00Z"],
  ])("wizyta 10:00 w Warszawie → „10:00”: %s", (_label, iso) => {
    expect(formatSalonTime(new Date(iso))).toBe("10:00");
  });

  it("noc zmiany czasu: 01:30 CET i 03:30 CEST (godziny 02:00–03:00 nie ma)", () => {
    expect(formatSalonTime(new Date("2026-03-29T00:30:00Z"))).toBe("01:30");
    expect(formatSalonTime(new Date("2026-03-29T01:30:00Z"))).toBe("03:30");
  });

  it("granica doby: 00:30 w Warszawie to w UTC jeszcze dzień poprzedni", () => {
    const at = new Date("2026-07-07T22:30:00Z");
    expect(at.toLocaleDateString("pl-PL")).toBe("7.07.2026");
    expect(formatSalonDate(at)).toBe("8.07.2026");
    expect(formatSalonTime(at)).toBe("00:30");
    expect(formatSalonDate(at, { weekday: "long", day: "numeric", month: "long" })).toBe("środa, 8 lipca");
  });

  it("23:30 w Warszawie zostaje tym samym dniem (21:30Z latem, 22:30Z zimą)", () => {
    expect(formatSalonDate(new Date("2026-07-07T21:30:00Z"))).toBe("7.07.2026");
    expect(formatSalonTime(new Date("2026-07-07T21:30:00Z"))).toBe("23:30");
    expect(formatSalonDate(new Date("2026-12-31T22:30:00Z"))).toBe("31.12.2026");
    expect(formatSalonTime(new Date("2026-12-31T22:30:00Z"))).toBe("23:30");
  });

  it("sylwester: 00:30 1 stycznia w Warszawie to inny rok w UTC", () => {
    expect(formatSalonDate(new Date("2026-12-31T23:30:00Z"), { day: "numeric", month: "long", year: "numeric" })).toBe(
      "1 stycznia 2027"
    );
  });

  it("formatSalonDateTime bez opcji: domyślny format pl-PL w strefie salonu", () => {
    expect(formatSalonDateTime(new Date("2026-07-07T22:30:00Z"))).toBe("8.07.2026, 00:30:00");
  });

  it("strefy nie da się nadpisać opcjami (strefa salonu ma pierwszeństwo)", () => {
    const at = new Date("2026-07-07T22:30:00Z");
    const smuggled = { timeZone: "UTC" } as unknown as SalonDateFormatOptions;
    expect(formatSalonDate(at, smuggled)).toBe("8.07.2026");
    expect(formatSalonDateTime(at, smuggled)).toBe("8.07.2026, 00:30:00");
  });
});
