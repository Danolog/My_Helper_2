/**
 * Kolor statusu wizyty ma jedno znaczenie w całej aplikacji: odznaka na ekranie „Dziś”
 * (STATUS_STYLES), blok w kalendarzu (STATUS_COLORS) i plakietka w portalu klienta
 * (STATUS_CONFIG, lista i szczegóły wizyty) biorą ten sam token i to samo tło
 * z src/lib/status-tint.ts. Test zatrzymuje rozjazd mapowania status → token.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STATUS_CONFIG } from "../../src/app/(client)/appointments/[id]/_types";
import { STATUS_COLORS } from "../../src/components/calendar/calendar-event";
import { STATUS_STYLES } from "../../src/components/dashboard/dashboard-types";
import { STATUS_BADGE, STATUS_TOKEN, TINT } from "../../src/lib/status-tint";

const STATUSES = Object.keys(STATUS_TOKEN) as Array<keyof typeof STATUS_TOKEN>;
const classesOf = (s: string) => s.split(/\s+/);

describe("mapa status → token", () => {
  it("jest zgodna z #588 (kalendarz)", () => {
    expect(STATUS_TOKEN).toEqual({
      scheduled: "warning",
      confirmed: "info",
      completed: "success",
      cancelled: "muted",
      no_show: "destructive",
    });
  });

  it("każdy status ma inny token (potwierdzona ≠ zakończona)", () => {
    expect(new Set(Object.values(STATUS_TOKEN)).size).toBe(STATUSES.length);
  });

  it("klasy tokenów to pełne literały, bez interpolacji (Tailwind v4 ich nie wyliczy)", () => {
    const src = readFileSync(join(process.cwd(), "src/lib/status-tint.ts"), "utf8");
    expect(src).not.toMatch(/`[^`]*\$\{/);
    for (const t of Object.values(TINT)) {
      for (const cls of [t.surface, t.hover, t.border, t.bar, t.dot]) {
        expect(src, cls).toContain(`"${cls}"`);
      }
    }
  });
});

describe("STATUS_STYLES (Dziś), STATUS_COLORS (kalendarz) i portal klienta", () => {
  it("obejmują te same statusy", () => {
    const expected = [...STATUSES].sort();
    expect(Object.keys(STATUS_STYLES).sort()).toEqual(expected);
    expect(Object.keys(STATUS_COLORS).sort()).toEqual(expected);
    expect(Object.keys(STATUS_CONFIG).sort()).toEqual(expected);
  });

  it.each(STATUSES)("status %s: kalendarz bierze token z mapy", (status) => {
    expect(STATUS_COLORS[status].token).toBe(STATUS_TOKEN[status]);
  });

  it.each(STATUSES)("status %s: odznaka „Dziś” ma tło bloku z kalendarza, także po najechaniu", (status) => {
    const block = STATUS_COLORS[status];
    const badge = classesOf(STATUS_STYLES[status] ?? "");
    expect(badge).toContain(block.surface);
    expect(badge).toContain(`hover:${block.surface}`);
  });

  it.each(STATUSES)("status %s: plakietka portalu ma tło bloku z kalendarza, także po najechaniu", (status) => {
    const block = STATUS_COLORS[status];
    const badge = classesOf(STATUS_CONFIG[status].className);
    expect(STATUS_CONFIG[status].className).toBe(STATUS_BADGE[status]);
    expect(badge).toContain(block.surface);
    expect(badge).toContain(`hover:${block.surface}`);
    expect(badge).toContain(block.text);
    // Jedyne hover:bg-* to powtórzone tło; inne (np. primary/80 wariantu default) psuje kontrast.
    expect(badge.filter((c) => c.startsWith("hover:bg-"))).toEqual([`hover:${block.surface}`]);
  });

  it("anulowana jest przekreślona i wyszarzona we wszystkich miejscach", () => {
    expect(STATUS_COLORS.cancelled.text).toBe("text-muted-foreground");
    for (const classes of [STATUS_STYLES.cancelled ?? "", STATUS_CONFIG.cancelled.className]) {
      expect(classesOf(classes)).toContain("text-muted-foreground");
      expect(classesOf(classes)).toContain("line-through");
    }
  });

  it("lista wizyt w portalu rysuje plakietkę tym samym komponentem co szczegóły", () => {
    const src = readFileSync(join(process.cwd(), "src/app/(client)/appointments/page.tsx"), "utf8");
    expect(src).toContain("<StatusBadge status={apt.status} />");
    expect(src).not.toMatch(/TINT_BADGE|getStatusBadge/);
  });

  it("plakietka w szczegółach wizyty używa wariantu outline (bez hover:bg-primary/80)", () => {
    const src = readFileSync(
      join(process.cwd(), "src/app/(client)/appointments/[id]/_components/status-badge.tsx"),
      "utf8",
    );
    expect(src).toContain('<Badge variant="outline" className={config.className}>');
  });
});
