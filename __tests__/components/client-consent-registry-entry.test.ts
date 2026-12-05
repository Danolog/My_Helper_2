/**
 * Opis wiersza rejestru w karcie klienta (`describeEntry`): stan aktywna,
 * niepotwierdzona (z terminem), wygasła, wycofana; sposób potwierdzenia.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const { describeEntry } = await import("@/components/clients/client-consent-registry");

const NOW = new Date("2026-12-05T12:00:00Z");
const base = {
  id: "c1",
  purpose: "okienka",
  channel: "sms",
  source: "rezerwacja",
  contentVersion: "okienka.zgoda.v1",
  grantedAt: "2026-12-01T12:00:00.000Z",
  confirmedAt: null,
  confirmedVia: null,
  withdrawnAt: null,
  withdrawnSource: null,
};

describe("describeEntry", () => {
  it("niepotwierdzona: czeka na klienta, z terminem, bez wiadomości", () => {
    const text = describeEntry(base, NOW);
    expect(text).toContain("niepotwierdzona");
    expect(text).toContain("bez wiadomości");
    expect(text).not.toContain("aktywna");
  });

  it("potwierdzona linkiem: aktywna ze sposobem potwierdzenia", () => {
    const text = describeEntry({ ...base, confirmedAt: "2026-12-02T12:00:00.000Z", confirmedVia: "link" }, NOW);
    expect(text).toContain("link z SMS-a");
    expect(text).toMatch(/— aktywna$/);
  });

  it("personel: potwierdzona przy zapisie, bez zdania o potwierdzeniu przez klienta", () => {
    const text = describeEntry({ ...base, source: "personel", confirmedAt: base.grantedAt }, NOW);
    expect(text).toMatch(/— aktywna$/);
    expect(text).not.toContain("potwierdzona przez klienta");
  });

  it("po 30 dniach bez potwierdzenia: wygasła", () => {
    expect(describeEntry({ ...base, grantedAt: "2026-10-01T12:00:00.000Z" }, NOW)).toContain("wygasła");
  });

  it("wycofana (także niepotwierdzona) ze sposobem wycofania", () => {
    const text = describeEntry({ ...base, withdrawnAt: "2026-12-03T12:00:00.000Z", withdrawnSource: "link" }, NOW);
    expect(text).toContain("wycofana");
    expect(text).not.toContain("niepotwierdzona");
  });
});
