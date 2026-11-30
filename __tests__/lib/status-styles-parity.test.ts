/**
 * Kolor statusu wizyty ma jedno znaczenie w całej aplikacji: odznaka na ekranie „Dziś”
 * (STATUS_STYLES) i blok w kalendarzu (STATUS_COLORS) biorą ten sam token i to samo tło.
 * Test zatrzymuje rozjazd mapowania status → token między dwoma miejscami.
 */
import { describe, expect, it } from "vitest";
import { STATUS_COLORS } from "../../src/components/calendar/calendar-event";
import { STATUS_STYLES } from "../../src/components/dashboard/dashboard-types";

describe("STATUS_STYLES (Dziś) i STATUS_COLORS (kalendarz)", () => {
  it("obejmują te same statusy", () => {
    expect(Object.keys(STATUS_STYLES).sort()).toEqual(Object.keys(STATUS_COLORS).sort());
  });

  it.each(Object.keys(STATUS_COLORS))("status %s: odznaka ma tło bloku z kalendarza", (status) => {
    const block = STATUS_COLORS[status as keyof typeof STATUS_COLORS];
    const badge = STATUS_STYLES[status] ?? "";
    expect(badge.split(/\s+/)).toContain(block.surface);
    expect(badge.split(/\s+/)).toContain(`hover:${block.surface}`);
  });

  it("anulowana jest przekreślona i wyszarzona w obu miejscach", () => {
    expect(STATUS_COLORS.cancelled.text).toBe("text-muted-foreground");
    expect(STATUS_STYLES.cancelled).toContain("text-muted-foreground");
    expect(STATUS_STYLES.cancelled).toContain("line-through");
  });
});
