// @vitest-environment node
/**
 * quality-gate.yml: uprawnienia, limity czasu i anulowanie starych przebiegów PR.
 *
 * - concurrency: grupa per workflow + ref; anulowanie poprzedniego przebiegu
 *   tylko na pull_request. Push na main i ręczne uruchomienie biegną do końca
 *   (każdy commit main ma pełny wynik; wdrożenie czeka na zielony main).
 * - permissions: contents: read na poziomie workflow, żaden job nie podnosi.
 * - timeout-minutes na każdym jobie (zawieszony job nie zjada 360 min).
 * - Pełna bramka na każdym PR: TypeScript, Unit, E2E Smoke i Security bez
 *   warunków i zależności; warunek ma tylko E2E Full (push na main, ręcznie).
 *
 * Mutacje: cancel-in-progress: true → czerwony; brak permissions albo
 * write → czerwony; job bez timeout-minutes → czerwony; warunek albo
 * zależność pomijająca job bramki PR → czerwony.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

type Job = {
  if?: string;
  needs?: string[] | string;
  permissions?: unknown;
  "timeout-minutes"?: unknown;
};
type Workflow = {
  concurrency?: { group?: string; "cancel-in-progress"?: unknown };
  permissions?: unknown;
  jobs: Record<string, Job>;
};

const QG = load(readFileSync(join(process.cwd(), ".github/workflows/quality-gate.yml"), "utf8")) as Workflow;

/** Wyrażenie GitHub Actions policzone dla podanych wartości (tylko składnia tych warunków). */
function evalExpr(expr: string, vars: Record<string, string>): boolean {
  let js = expr.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  for (const [name, value] of Object.entries(vars)) {
    js = js.split(name).join(JSON.stringify(value));
  }
  js = js.replace(/'([^']*)'/g, (_m, s: string) => JSON.stringify(s));
  if (!/^[\s"a-z0-9_/\-.=!&|()]*$/i.test(js)) throw new Error(`nieoczekiwana składnia: ${expr}`);
  return Function(`"use strict"; return (${js});`)() as boolean;
}

function needsOf(job: Job | undefined): string[] {
  const n = job?.needs;
  return n === undefined ? [] : Array.isArray(n) ? n : [n];
}


describe("quality-gate.yml: concurrency", () => {
  it("grupa per workflow i ref", () => {
    const group = QG.concurrency?.group ?? "";
    expect(group).toContain("github.workflow");
    expect(group).toContain("github.ref");
  });

  it.each([
    ["pull_request", true],
    ["push", false],
    ["workflow_dispatch", false],
  ])("cancel-in-progress przy %s → %s", (eventName, expected) => {
    const cancel = QG.concurrency?.["cancel-in-progress"];
    expect(typeof cancel).toBe("string");
    expect(evalExpr(cancel as string, { "github.event_name": eventName })).toBe(expected);
  });
});

describe("quality-gate.yml: uprawnienia i limity czasu", () => {
  it("workflow: permissions contents: read", () => {
    expect(QG.permissions).toEqual({ contents: "read" });
  });

  it("żaden job nie podnosi uprawnień", () => {
    for (const [name, job] of Object.entries(QG.jobs)) {
      expect(job.permissions, name).toBeUndefined();
    }
  });

  it("każdy job ma timeout-minutes (liczba 1–60)", () => {
    for (const [name, job] of Object.entries(QG.jobs)) {
      const t = job["timeout-minutes"];
      expect(typeof t, name).toBe("number");
      expect(t as number, name).toBeGreaterThan(0);
      expect(t as number, name).toBeLessThanOrEqual(60);
    }
  });
});

describe("quality-gate.yml: pełna bramka na każdym PR", () => {
  it("jobs: dokładnie typecheck, unit-tests, e2e-smoke, e2e-full, security", () => {
    expect(Object.keys(QG.jobs).sort()).toEqual(["e2e-full", "e2e-smoke", "security", "typecheck", "unit-tests"]);
  });

  it.each(["typecheck", "unit-tests", "e2e-smoke", "security"])("%s bez warunku i bez zależności", (job) => {
    expect(QG.jobs[job]).toBeDefined();
    expect(QG.jobs[job]?.if).toBeUndefined();
    expect(needsOf(QG.jobs[job])).toEqual([]);
  });
});
