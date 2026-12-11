// @vitest-environment node
/**
 * quality-gate.yml: oszczędność minut GitHub Actions (repo prywatne, płatne minuty)
 * przy tym samym bezpieczeństwie bramki.
 *
 * - concurrency: grupa per workflow + ref; anulowanie poprzedniego przebiegu
 *   tylko na pull_request. Push na main i ręczne uruchomienie biegną do końca
 *   (każdy commit main ma pełny wynik; wdrożenie czeka na zielony main).
 * - permissions: contents: read na poziomie workflow, żaden job nie podnosi.
 * - timeout-minutes na każdym jobie (zawieszony job nie zjada 360 min).
 * - PR tylko z dokumentacją: bez E2E Smoke (w nim test:pg). Job "changes"
 *   klasyfikuje zmiany skryptem scripts/ci-docs-only.sh; gdy "changes" padnie
 *   albo nie da wyniku, E2E Smoke biegnie (bezpieczny domyślny wynik).
 *   Unit Tests biegną zawsze — część testów czyta pliki docs/.
 *
 * Mutacje: cancel-in-progress: true → czerwony; brak permissions albo
 * write → czerwony; job bez timeout-minutes → czerwony; warunek E2E Smoke bez
 * !cancelled() albo pomijający przy pustym wyniku → czerwony; skrypt uznający
 * src/** albo pustą listę za dokumentację → czerwony.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

type Job = {
  if?: string;
  needs?: string[] | string;
  permissions?: unknown;
  "timeout-minutes"?: unknown;
  outputs?: Record<string, string>;
};
type Workflow = {
  concurrency?: { group?: string; "cancel-in-progress"?: unknown };
  permissions?: unknown;
  jobs: Record<string, Job>;
};

const QG = load(readFileSync(join(process.cwd(), ".github/workflows/quality-gate.yml"), "utf8")) as Workflow;
const DOCS_ONLY_SCRIPT = join(process.cwd(), "scripts/ci-docs-only.sh");

/** Wyrażenie GitHub Actions policzone dla podanych wartości (tylko składnia tych warunków). */
function evalExpr(expr: string, vars: Record<string, string>): boolean {
  let js = expr.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, "$1");
  js = js.replace(/!cancelled\(\)/g, "true");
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

function docsOnly(files: string[]): string {
  return execFileSync("bash", [DOCS_ONLY_SCRIPT], { input: files.join("\n"), encoding: "utf8" }).trim();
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

describe("quality-gate.yml: PR tylko z dokumentacją", () => {
  it("job changes wystawia docs_only", () => {
    expect(QG.jobs.changes?.outputs?.docs_only).toMatch(/steps\.[a-z_-]+\.outputs\.docs_only/);
  });

  it("E2E Smoke zależy od changes i ma !cancelled()", () => {
    expect(needsOf(QG.jobs["e2e-smoke"])).toContain("changes");
    expect(QG.jobs["e2e-smoke"]?.if ?? "").toContain("!cancelled()");
  });

  it.each([
    ["true", false],
    ["false", true],
    ["", true], // changes padł albo nie dał wyniku → E2E biegnie
  ])("E2E Smoke przy docs_only=%j → %s", (docsOnlyValue, expected) => {
    const cond = QG.jobs["e2e-smoke"]?.if;
    expect(typeof cond).toBe("string");
    expect(evalExpr(cond as string, { "needs.changes.outputs.docs_only": docsOnlyValue })).toBe(expected);
  });

  it.each(["unit-tests", "typecheck", "security"])("%s nie zależy od changes (biegnie zawsze)", (job) => {
    expect(QG.jobs[job]).toBeDefined();
    expect(needsOf(QG.jobs[job])).not.toContain("changes");
    expect(QG.jobs[job]?.if).toBeUndefined();
  });
});

describe("scripts/ci-docs-only.sh", () => {
  it.each<[string[], string]>([
    [["docs/a.md"], "true"],
    [["docs/business/x.md", "README.md", "docs/img/zrzut.png"], "true"],
    [["CHANGELOG.md", ".github/PULL_REQUEST_TEMPLATE.md"], "true"],
    [[], "false"],
    [["docs/a.md", "src/lib/utils.ts"], "false"],
    [["src/lib/ai/CLAUDE.md"], "false"],
    [["src/app/api/CLAUDE.md"], "false"],
    [["public/llms.md"], "false"],
    [["tests/README.md"], "false"],
    [["package.json"], "false"],
    [[".github/workflows/quality-gate.yml"], "false"],
    [["docsy/a.ts"], "false"],
  ])("%j → %s", (files, expected) => {
    expect(docsOnly(files)).toBe(expected);
  });
});
