// @vitest-environment node
/** Czas zgłoszenia do bety: ISO 8601 w czasie Warszawy z przesunięciem (zima/lato). */
import { describe, expect, it } from "vitest";
import { formatWarsawIsoTimestamp } from "@/lib/beta-signup";

describe("formatWarsawIsoTimestamp", () => {
  it.each([
    ["zima (+01:00)", "2026-12-10T11:30:05Z", "2026-12-10T12:30:05+01:00"],
    ["lato (+02:00)", "2026-07-01T22:15:00Z", "2026-07-02T00:15:00+02:00"],
    ["północ lokalnie, godzina 00, nie 24", "2026-01-01T23:00:00Z", "2026-01-02T00:00:00+01:00"],
    ["tuż przed zmianą czasu na letni", "2026-03-29T00:59:59Z", "2026-03-29T01:59:59+01:00"],
    ["tuż po zmianie czasu na letni", "2026-03-29T01:00:00Z", "2026-03-29T03:00:00+02:00"],
  ])("%s", (_label, utc, expected) => {
    expect(formatWarsawIsoTimestamp(new Date(utc))).toBe(expected);
  });

  it("wynik wskazuje tę samą chwilę co wejście", () => {
    const date = new Date("2026-10-25T00:30:00Z");
    expect(new Date(formatWarsawIsoTimestamp(date)).getTime()).toBe(date.getTime());
  });
});
