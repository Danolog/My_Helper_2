/**
 * Link do wolnego terminu (`?termin=`, `usluga`, `pracownik`) i jego odczyt
 * w formularzu rezerwacji: `src/lib/slot-announcements/slot-link.ts`.
 */
import { describe, expect, it } from "vitest";
import {
  hasSlotRequestPassed,
  isRequestedTimeFree,
  parseSlotRequest,
  SLOT_ANNOUNCEMENT_SOURCE,
  slotAnnouncementUrl,
  slotBookingPath,
  slotRequestFromSearch,
  slotRequestMissReason,
  withSlotRequest,
} from "@/lib/slot-announcements/slot-link";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SERVICE = "11111111-1111-4111-8111-111111111111";
const EMPLOYEE = "22222222-2222-4222-8222-222222222222";
const SLOT = { date: "2026-12-06", time: "14:00", serviceId: SERVICE, employeeId: EMPLOYEE };

describe("slotRequestFromSearch", () => {
  it("czyta termin, usługę i pracownika", () => {
    expect(slotRequestFromSearch(`?termin=2026-12-06T14:00&usluga=${SERVICE}&pracownik=${EMPLOYEE}`)).toEqual(SLOT);
  });

  it("bez usługi i pracownika — pola null", () => {
    expect(slotRequestFromSearch("termin=2026-12-06T09:30")).toEqual({
      date: "2026-12-06",
      time: "09:30",
      serviceId: null,
      employeeId: null,
    });
  });

  it("zła usługa albo pracownik — tylko to pole pominięte", () => {
    expect(slotRequestFromSearch("termin=2026-12-06T09:30&usluga=abc&pracownik=1")).toMatchObject({
      serviceId: null,
      employeeId: null,
    });
  });

  it.each([
    ["brak terminu", ""],
    ["zły dzień", "termin=2026-13-40T10:00"],
    ["zła godzina", "termin=2026-12-06T24:00"],
    ["bez godziny", "termin=2026-12-06"],
    ["dopisek", "termin=2026-12-06T10:00T1"],
    ["godzina bez zera", "termin=2026-12-06T9:00"],
  ])("odrzuca: %s", (_label, search) => {
    expect(slotRequestFromSearch(search)).toBeNull();
  });

  it("parametr podany dwa razy (tablica) jest pomijany", () => {
    expect(parseSlotRequest(() => ["2026-12-06T10:00", "2026-12-07T10:00"])).toBeNull();
  });
});

describe("withSlotRequest / slotBookingPath", () => {
  it("dopisuje termin, usługę, pracownika i źródło; zachowuje inne parametry", () => {
    const href = withSlotRequest("/salons/x/book?motyw=granat", SLOT, "okienko");
    const params = new URL(href, "https://example.test").searchParams;
    expect(params.get("motyw")).toBe("granat");
    expect(params.get("termin")).toBe("2026-12-06T14:00");
    expect(params.get("usluga")).toBe(SERVICE);
    expect(params.get("pracownik")).toBe(EMPLOYEE);
    expect(params.get("zrodlo")).toBe("okienko");
  });

  it("bez usługi i pracownika — parametry pominięte; bez źródła — bez zrodlo", () => {
    const href = slotBookingPath(SALON, { ...SLOT, serviceId: null, employeeId: null });
    expect(href).toBe(`/salons/${SALON}/book?termin=2026-12-06T14%3A00`);
  });

  it("link → odczyt daje ten sam termin", () => {
    const href = slotBookingPath(SALON, SLOT, "okienko");
    expect(slotRequestFromSearch(href.split("?")[1]!)).toEqual(SLOT);
  });
});

describe("slotAnnouncementUrl", () => {
  it("krótki adres salonu z terminem i źródłem okienko", () => {
    expect(SLOT_ANNOUNCEMENT_SOURCE).toBe("okienko");
    const url = slotAnnouncementUrl("https://myhelper.example/", { id: SALON, slug: "salon-a" }, SLOT);
    expect(url.startsWith("https://myhelper.example/s/salon-a?termin=2026-12-06T14%3A00")).toBe(true);
    expect(new URL(url).searchParams.get("zrodlo")).toBe("okienko");
  });

  it("salon bez krótkiego adresu → formularz rezerwacji", () => {
    const url = slotAnnouncementUrl("https://myhelper.example", { id: SALON, slug: null }, SLOT);
    expect(new URL(url).pathname).toBe(`/salons/${SALON}/book`);
  });
});

describe("isRequestedTimeFree", () => {
  const data = { date: "2026-12-06", dayOff: false, slots: [{ time: "14:00", available: true }, { time: "14:15" }] };

  it("godzina na liście wolnych tego dnia → wolna", () => {
    expect(isRequestedTimeFree(data, SLOT)).toBe(true);
    expect(isRequestedTimeFree(data, { ...SLOT, time: "14:15" })).toBe(true);
  });

  it("zajęta, inny dzień, dzień wolny albo brak danych → nie", () => {
    expect(isRequestedTimeFree(data, { ...SLOT, time: "15:00" })).toBe(false);
    expect(isRequestedTimeFree(data, { ...SLOT, date: "2026-12-07" })).toBe(false);
    expect(isRequestedTimeFree({ ...data, dayOff: true }, SLOT)).toBe(false);
    expect(isRequestedTimeFree({ ...data, slots: [{ time: "14:00", available: false }] }, SLOT)).toBe(false);
    expect(isRequestedTimeFree(null, SLOT)).toBe(false);
  });
});

describe("hasSlotRequestPassed (zegar salonu, Europe/Warsaw)", () => {
  // 5.12.2026, 12:00 w Warszawie (zima, UTC+1).
  const NOON = new Date("2026-12-05T11:00:00Z");

  it.each([
    ["wczoraj", "2026-12-04", "23:45", true],
    ["dziś, godzina wcześniejsza", "2026-12-05", "11:45", true],
    ["dziś, dokładnie teraz", "2026-12-05", "12:00", true],
    ["dziś, później", "2026-12-05", "12:15", false],
    ["jutro", "2026-12-06", "00:00", false],
  ])("%s → %s", (_label, date, time, passed) => {
    expect(hasSlotRequestPassed({ date, time }, NOON)).toBe(passed);
  });

  it("po północy w salonie, przed północą UTC: dzień salonu już nowy", () => {
    const now = new Date("2026-12-05T23:30:00Z"); // 00:30 6.12 w Warszawie
    expect(hasSlotRequestPassed({ date: "2026-12-05", time: "23:45" }, now)).toBe(true);
    expect(hasSlotRequestPassed({ date: "2026-12-06", time: "00:15" }, now)).toBe(true);
    expect(hasSlotRequestPassed({ date: "2026-12-06", time: "00:45" }, now)).toBe(false);
  });

  it("przed północą w salonie: dzień salonu jeszcze trwa", () => {
    const now = new Date("2026-12-05T22:30:00Z"); // 23:30 5.12 w Warszawie
    expect(hasSlotRequestPassed({ date: "2026-12-05", time: "23:45" }, now)).toBe(false);
  });
});

describe("slotRequestMissReason", () => {
  it("link z usługą → zajęty", () => {
    expect(slotRequestMissReason({ serviceId: SERVICE })).toBe("taken");
  });

  it("link bez usługi → usługa może się nie zmieścić", () => {
    expect(slotRequestMissReason({ serviceId: null })).toBe("service-may-not-fit");
  });
});
