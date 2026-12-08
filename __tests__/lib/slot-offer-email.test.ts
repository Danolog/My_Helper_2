// @vitest-environment node
/**
 * Treść e-maila o okienku (`src/lib/slot-notifications/email.ts`): nazwa salonu
 * jako nadawcy, termin, link rezerwacji, link wypisania, bez reklamy MyHelper.
 */
import { describe, expect, it } from "vitest";
import { formatSlotDay, renderSlotOfferEmail, slotOfferLabel } from "@/lib/slot-notifications/email";

const BOOKING = "https://app.example.test/s/studio?termin=2026-12-09T14%3A00&zrodlo=okienko";
const UNSUBSCRIBE = `https://app.example.test/wypisz/${"T".repeat(43)}`;

const input = {
  salonName: "Studio <Ola>",
  date: "2026-12-09",
  time: "14:00",
  serviceName: "Manicure",
  bookingUrl: BOOKING,
  unsubscribeUrl: UNSUBSCRIBE,
};

describe("formatSlotDay / slotOfferLabel", () => {
  it("dzień tygodnia i miesiąc po polsku, bez przesunięcia strefy", () => {
    expect(formatSlotDay("2026-12-09")).toBe("środa, 9 grudnia");
    expect(formatSlotDay("2027-01-01")).toBe("piątek, 1 stycznia");
  });

  it("z usługą i bez", () => {
    expect(slotOfferLabel(input)).toBe("środa, 9 grudnia, godz. 14:00 (Manicure)");
    expect(slotOfferLabel({ ...input, serviceName: null })).toBe("środa, 9 grudnia, godz. 14:00");
  });
});

describe("renderSlotOfferEmail", () => {
  const email = renderSlotOfferEmail(input);

  it("temat zaczyna się nazwą salonu i ma termin", () => {
    expect(email.subject).toBe("Studio <Ola>: wolny termin — środa, 9 grudnia, godz. 14:00 (Manicure)");
  });

  it("tekst: termin, link rezerwacji, kto pierwszy, podpis salonu, link wypisania", () => {
    expect(email.text).toContain(BOOKING);
    expect(email.text).toContain(UNSUBSCRIBE);
    expect(email.text).toContain("pierwsza go zarezerwuje");
    expect(email.text).toContain("\nStudio <Ola>\n");
  });

  it("HTML: nazwa salonu zabezpieczona, oba linki, bez reklamy i stopki MyHelper", () => {
    expect(email.html).toContain("Studio &lt;Ola&gt;");
    expect(email.html).not.toContain("<Ola>");
    expect(email.html).toContain(UNSUBSCRIBE);
    expect(email.html).toContain("Zarezerwuj termin");
    expect(email.html).toContain("zrodlo=okienko");
    expect(email.html + email.text + email.subject).not.toMatch(/MyHelper/i);
  });

  it("link rezerwacji spoza http(s) → błąd (renderEmailButton)", () => {
    expect(() => renderSlotOfferEmail({ ...input, bookingUrl: "javascript:alert(1)" })).toThrow();
  });
});
