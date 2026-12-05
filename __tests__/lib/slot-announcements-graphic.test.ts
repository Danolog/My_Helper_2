/**
 * Treść grafiki okienka i napisy dni (`slot-graphic.ts`, `slot-labels.ts`).
 * Rysowanie na płótnie wymaga przeglądarki — tu sprawdzamy, co trafia na grafikę.
 */
import { describe, expect, it } from "vitest";
import {
  displayLink,
  SLOT_GRAPHIC_HEIGHT,
  SLOT_GRAPHIC_MAX_NAME_LENGTH,
  SLOT_GRAPHIC_WIDTH,
  slotGraphicContent,
  slotGraphicFileName,
  slotShareText,
} from "@/lib/slot-announcements/slot-graphic";
import { displayTime, slotDateLong, slotDayLabel, slotShortLabel } from "@/lib/slot-announcements/slot-labels";

const NOW = new Date("2026-12-05T10:00:00Z");
const URL_WITH_SLOT = "https://myhelper.example/s/salon-a?termin=2026-12-06T14%3A00&zrodlo=okienko";

describe("slot-labels", () => {
  it("dziś / jutro / pojutrze, dalej nazwa dnia z datą", () => {
    expect(slotDayLabel("2026-12-05", NOW)).toBe("Dziś");
    expect(slotDayLabel("2026-12-06", NOW)).toBe("Jutro");
    expect(slotDayLabel("2026-12-07", NOW)).toBe("Pojutrze");
    expect(slotDayLabel("2026-12-08", NOW)).toBe("Wtorek, 8 grudnia");
  });

  it("„dziś” liczone na zegarze salonu (23:30Z to już niedziela)", () => {
    expect(slotDayLabel("2026-12-06", new Date("2026-12-05T23:30:00Z"))).toBe("Dziś");
  });

  it("data długa i godzina bez zera na początku", () => {
    expect(slotDateLong("2026-12-06")).toBe("niedziela, 6 grudnia");
    expect(displayTime("09:30")).toBe("9:30");
    expect(displayTime("14:00")).toBe("14:00");
    expect(slotShortLabel("2026-12-06", "09:00", NOW)).toBe("Jutro, 9:00");
  });
});

describe("slotGraphicContent", () => {
  it("nazwa salonu, dzień, godzina, usługa i krótki adres bez parametrów", () => {
    const content = slotGraphicContent({
      salonName: "Studio Ania",
      date: "2026-12-06",
      time: "14:00",
      serviceName: "Manicure hybrydowy",
      url: URL_WITH_SLOT,
    });
    expect(content).toEqual({
      heading: "Wolne okienko",
      day: "Niedziela, 6 grudnia",
      time: "14:00",
      service: "Manicure hybrydowy",
      salonName: "Studio Ania",
      linkLabel: "myhelper.example/s/salon-a",
    });
  });

  it("„dowolna usługa” — bez wiersza usługi; długa nazwa skrócona", () => {
    const content = slotGraphicContent({
      salonName: "A".repeat(100),
      date: "2026-12-06",
      time: "09:15",
      serviceName: null,
      url: URL_WITH_SLOT,
    });
    expect(content.service).toBeNull();
    expect(content.time).toBe("9:15");
    expect(content.salonName.length).toBe(SLOT_GRAPHIC_MAX_NAME_LENGTH);
    expect(content.salonName.endsWith("…")).toBe(true);
  });

  it("format 9:16 i nazwa pliku", () => {
    expect(SLOT_GRAPHIC_WIDTH / SLOT_GRAPHIC_HEIGHT).toBeCloseTo(9 / 16);
    expect(slotGraphicFileName("2026-12-06", "14:00")).toBe("okienko-2026-12-06-1400.png");
  });

  it("tekst udostępnienia zawiera pełny link z terminem", () => {
    const content = slotGraphicContent({
      salonName: "Studio",
      date: "2026-12-06",
      time: "14:00",
      serviceName: null,
      url: URL_WITH_SLOT,
    });
    expect(slotShareText(content, URL_WITH_SLOT)).toBe(
      `Wolne okienko: Niedziela, 6 grudnia, 14:00. Zarezerwuj: ${URL_WITH_SLOT}`
    );
  });

  it("displayLink: niepoprawny adres — bez protokołu i parametrów", () => {
    expect(displayLink("myhelper.example/s/a?x=1")).toBe("myhelper.example/s/a");
  });
});
