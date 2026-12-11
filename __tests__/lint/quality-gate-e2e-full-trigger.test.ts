// @vitest-environment node
/**
 * Wyzwalacze quality-gate.yml i warunek joba E2E Full.
 *
 * E2E Full (@full) biegnie na pushu do main i — od recenzji #874 — także na
 * ręcznym uruchomieniu (workflow_dispatch) z gałęzi PR. Dzięki temu zmianę,
 * która może zaczerwienić pełne E2E (np. seed, przełącznik planów), sprawdza
 * się przed scaleniem: `gh workflow run quality-gate.yml --ref <gałąź>`.
 * Na pull_request job nadal się nie uruchamia (35 min na każdy push PR).
 *
 * Mutacje: usunąć workflow_dispatch z `on:` → czerwony; warunek joba bez
 * workflow_dispatch → czerwony; warunek dopuszczający pull_request → czerwony.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

type Workflow = {
  on: Record<string, unknown>;
  jobs: Record<string, { if?: string; needs?: string[] | string }>;
};

const QG = load(readFileSync(join(process.cwd(), ".github/workflows/quality-gate.yml"), "utf8")) as Workflow;

/** Warunek joba policzony dla zdarzenia i gałęzi (tylko składnia użyta w tym warunku). */
function e2eFullRuns(eventName: string, ref: string): boolean {
  const cond = QG.jobs["e2e-full"]?.if;
  if (typeof cond !== "string") throw new Error("e2e-full bez warunku if");
  const js = cond
    .replace(/github\.event_name/g, JSON.stringify(eventName))
    .replace(/github\.ref/g, JSON.stringify(ref));
  if (!/^[\s"'a-z0-9_/\-.=&|()]*$/i.test(js)) throw new Error(`nieoczekiwana składnia warunku: ${cond}`);
  return Function(`"use strict"; return (${js});`)() as boolean;
}

describe("quality-gate.yml: wyzwalacze i E2E Full", () => {
  it("wyzwalacze: push i pull_request na main oraz workflow_dispatch bez wejść", () => {
    expect(Object.keys(QG.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
    expect(QG.on.push).toEqual({ branches: ["main"] });
    expect(QG.on.pull_request).toEqual({ branches: ["main"] });
    expect(QG.on.workflow_dispatch ?? null).toBeNull();
  });

  it.each([
    ["push", "refs/heads/main", true],
    ["workflow_dispatch", "refs/heads/feat/tiery-przelaczenie", true],
    ["workflow_dispatch", "refs/heads/main", true],
    ["push", "refs/heads/feat/tiery-przelaczenie", false],
    ["pull_request", "refs/pull/874/merge", false],
    ["pull_request", "refs/heads/main", false],
  ])("e2e-full przy %s na %s → %s", (eventName, ref, expected) => {
    expect(e2eFullRuns(eventName, ref)).toBe(expected);
  });

  it("e2e-full nadal po E2E Smoke", () => {
    expect(QG.jobs["e2e-full"]?.needs).toEqual(["e2e-smoke"]);
  });
});
