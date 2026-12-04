// @vitest-environment node
/**
 * Strażnik przełącznika E2E importu klientek (decyzja Ethana 2026-12-04,
 * wariant C, warunek 5). `CLIENT_IMPORT_E2E=1` pokazuje ekran importu tylko
 * poza hostingiem (`src/lib/server/client-import-flag.ts`). Ten plik pilnuje,
 * żeby zmienna nie dotarła tam, gdzie nie powinna:
 *
 *  1. nazwa nie występuje w żadnym workflow poza `quality-gate.yml` (w tym
 *     `deploy-cloud-run.yml`), w `Dockerfile*` ani w `infra/gcp/` — poza
 *     `env-manifest.json`, gdzie musi mieć klasę `ci-only` (pomijana przy
 *     wdrożeniu przez `run-deploy.sh`);
 *  2. w `quality-gate.yml` stoi wyłącznie w `env:` kroków uruchamiających
 *     Playwrighta, z wartością dokładnie "1" — nie w env workflow ani joba;
 *     poza komentarzami każde inne wystąpienie nazwy w tekście pliku (np.
 *     `echo CLIENT_IMPORT_E2E=1 >> $GITHUB_ENV` w `run`, które przeniosłoby
 *     zmienną do kolejnych kroków, w tym `pnpm build:ci`) jest błędem
 *     (uwaga Ryana z recenzji #702);
 *  3. wariant `NEXT_PUBLIC_` (wpiekany w paczkę przeglądarki) nie istnieje;
 *  4. w `src` zmienną czyta tylko `src/lib/server/client-import-flag.ts`,
 *     a ten moduł importują wyłącznie pliki serwerowe z jawnej listy — nigdy
 *     plik `"use client"` (uwaga Ryana: sprawdzenie zmiennej nie może trafić
 *     do kodu przeglądarki); `src/lib/features.ts` (czytany przez UI) nie
 *     eksportuje już `isClientImportEnabled`.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const NAME = "CLIENT_IMPORT_E2E";
const FLAG_MODULE = "src/lib/server/client-import-flag.ts";
const FLAG_IMPORT = "@/lib/server/client-import-flag";
/** Jedyni importerzy modułu flagi: layout panelu (serwerowy) i bramka tras importu. */
const ALLOWED_IMPORTERS = ["src/app/dashboard/layout.tsx", "src/lib/server/frozen-guard.ts"];
const WORKFLOWS_DIR = ".github/workflows";
const QUALITY_GATE = `${WORKFLOWS_DIR}/quality-gate.yml`;
const MANIFEST = "infra/gcp/env-manifest.json";

const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

function walk(rel: string): string[] {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return [];
  return readdirSync(abs).flatMap((name) => {
    const child = `${rel}/${name}`;
    return statSync(join(ROOT, child)).isDirectory() ? walk(child) : [child];
  });
}

const mentions = (text: string) => text.includes(NAME);

/** Pierwsza niepusta linia to dyrektywa `"use client"`. */
function isClientModule(source: string): boolean {
  const first = source.split(/\r?\n/).find((l) => l.trim() !== "");
  return first !== undefined && /^\s*(["'])use client\1;?\s*$/.test(first);
}

/** Import modułu flagi (statyczny, re-eksport albo dynamiczny), także ścieżką względną. */
function importsFlagModule(source: string): boolean {
  const spec = String.raw`(?:@\/lib\/server\/client-import-flag|[^"']*\/client-import-flag)(?:\.ts)?`;
  return (
    new RegExp(String.raw`\bfrom\s+["']${spec}["']`).test(source) ||
    new RegExp(String.raw`\bimport\s*\(\s*["']${spec}["']\s*\)`).test(source) ||
    new RegExp(String.raw`^\s*import\s+["']${spec}["']`, "m").test(source)
  );
}

type Step = { run?: unknown; env?: Record<string, unknown> };
type Job = { env?: Record<string, unknown>; steps?: Step[] };
type Workflow = { env?: Record<string, unknown>; jobs?: Record<string, Job> };

/** Linia `env:` kroku E2E dopuszczona w tekście quality-gate.yml (blokowy YAML, wartość "1"). */
const ALLOWED_ENV_LINE = new RegExp(String.raw`^\s*${NAME}:\s*"1"\s*$`);

/**
 * Tekst quality-gate.yml linia po linii: nazwa może stać tylko w komentarzu
 * albo w linii `CLIENT_IMPORT_E2E: "1"`. Łapie to, czego drzewo YAML nie
 * pokazuje jako env kroku: zapis do `$GITHUB_ENV`/`$GITHUB_OUTPUT` w `run`,
 * `with:`, wyrażenia `${{ }}`, zapis w stylu `{ … }`.
 */
function qualityGateTextViolations(text: string): { violations: string[]; envLines: number } {
  const violations: string[] = [];
  let envLines = 0;
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!mentions(line) || line.trim().startsWith("#")) continue;
    if (ALLOWED_ENV_LINE.test(line)) envLines += 1;
    else violations.push(`linia ${i + 1}: ${line.trim()}`);
  }
  return { violations, envLines };
}

/** Miejsca zmiennej w drzewie workflow: poziom workflow/joba = błąd; krok musi uruchamiać Playwrighta. */
function workflowViolations(wf: Workflow): { violations: string[]; e2eSteps: number } {
  const violations: string[] = [];
  let e2eSteps = 0;
  if (wf.env && NAME in wf.env) violations.push("env workflow");
  for (const [jobName, job] of Object.entries(wf.jobs ?? {})) {
    if (job.env && NAME in job.env) violations.push(`env joba ${jobName}`);
    for (const [i, step] of (job.steps ?? []).entries()) {
      if (!step.env || !(NAME in step.env)) continue;
      const run = typeof step.run === "string" ? step.run : "";
      if (!/\bplaywright test\b/.test(run)) violations.push(`${jobName}#${i}: krok bez playwright test`);
      else if (step.env[NAME] !== "1") violations.push(`${jobName}#${i}: wartość inna niż "1"`);
      else e2eSteps += 1;
    }
  }
  return { violations, e2eSteps };
}

describe("przełącznik CLIENT_IMPORT_E2E — poza ścieżką wdrożenia", () => {
  it("workflow poza quality-gate.yml (w tym deploy-cloud-run.yml) nie zawierają nazwy", () => {
    const files = walk(WORKFLOWS_DIR).filter((f) => f !== QUALITY_GATE);
    expect(files).toContain(`${WORKFLOWS_DIR}/deploy-cloud-run.yml`);
    expect(files.filter((f) => mentions(read(f)))).toEqual([]);
  });

  it("Dockerfile* w katalogu głównym nie zawierają nazwy", () => {
    const dockerfiles = readdirSync(ROOT).filter((n) => n.startsWith("Dockerfile"));
    expect(dockerfiles).toContain("Dockerfile");
    expect(dockerfiles.filter((f) => mentions(read(f)))).toEqual([]);
  });

  it("infra/gcp nie zawiera nazwy poza manifestem, a w manifeście klasa to ci-only", () => {
    const files = walk("infra/gcp");
    expect(files).toContain(MANIFEST);
    expect(files.filter((f) => f !== MANIFEST && mentions(read(f)))).toEqual([]);
    const manifest = JSON.parse(read(MANIFEST)) as { variables: Record<string, { class: string }> };
    expect(manifest.variables[NAME]?.class).toBe("ci-only");
  });

  it("quality-gate.yml: tylko env kroków z playwright test, wartość dokładnie \"1\", smoke i full", () => {
    const { violations, e2eSteps } = workflowViolations(load(read(QUALITY_GATE)) as Workflow);
    expect(violations).toEqual([]);
    expect(e2eSteps).toBe(2);
  });

  it("quality-gate.yml (tekst): poza komentarzami nazwa tylko w 2 liniach env kroków E2E", () => {
    const { violations, envLines } = qualityGateTextViolations(read(QUALITY_GATE));
    expect(violations).toEqual([]);
    expect(envLines).toBe(2);
  });

  it("nigdzie nie ma wariantu NEXT_PUBLIC_ (wpiekanego w paczkę przeglądarki)", () => {
    const files = [
      ...walk("src"),
      ...walk(WORKFLOWS_DIR),
      ...walk("infra/gcp"),
      "next.config.ts",
      "env.example",
    ].filter((f) => existsSync(join(ROOT, f)));
    expect(files.filter((f) => read(f).includes(`NEXT_PUBLIC_${NAME}`))).toEqual([]);
  });
});

describe("przełącznik CLIENT_IMPORT_E2E — tylko kod serwera", () => {
  const sources = walk("src").filter((f) => /\.(ts|tsx|js|jsx|mjs)$/.test(f));

  it("w src zmienną czyta wyłącznie moduł flagi", () => {
    expect(sources.filter((f) => mentions(read(f)))).toEqual([FLAG_MODULE]);
  });

  it("moduł flagi nie jest kliencki", () => {
    expect(isClientModule(read(FLAG_MODULE))).toBe(false);
  });

  it("moduł flagi importują tylko pliki serwerowe z listy (nigdy \"use client\")", () => {
    const importers = sources.filter((f) => f !== FLAG_MODULE && importsFlagModule(read(f)));
    expect(importers.sort()).toEqual([...ALLOWED_IMPORTERS].sort());
    expect(importers.filter((f) => isClientModule(read(f)))).toEqual([]);
  });

  it("src/lib/features.ts (czytany przez UI) nie eksportuje isClientImportEnabled", () => {
    expect(read("src/lib/features.ts")).not.toMatch(/export\s+function\s+isClientImportEnabled\b/);
  });
});

describe("predykaty strażnika — przypadki kontrolne", () => {
  it.each([
    [`import { isClientImportEnabled } from "${FLAG_IMPORT}";`, true],
    [`export { isClientImportEnabled } from "${FLAG_IMPORT}";`, true],
    [`const m = await import("${FLAG_IMPORT}");`, true],
    [`import "${FLAG_IMPORT}";`, true],
    ['import { isClientImportEnabled } from "../server/client-import-flag";', true],
    ['import { isClientImportEnabled } from "@/lib/features";', false],
  ])("importsFlagModule(%s) = %s", (source, expected) => {
    expect(importsFlagModule(source)).toBe(expected);
  });

  it('isClientModule rozpoznaje "use client" w pierwszej niepustej linii', () => {
    expect(isClientModule('\n"use client";\nexport {}')).toBe(true);
    expect(isClientModule('import x from "x";\n"use client";')).toBe(false);
  });

  it("workflowViolations: env joba, krok bez Playwrighta i zła wartość są czerwone", () => {
    const red: Workflow = {
      env: { [NAME]: "1" },
      jobs: {
        a: { env: { [NAME]: "1" }, steps: [{ run: "pnpm build:ci", env: { [NAME]: "1" } }] },
        b: { steps: [{ run: "pnpm exec playwright test --grep @smoke", env: { [NAME]: "true" } }] },
      },
    };
    expect(workflowViolations(red).violations).toHaveLength(4);
    const green: Workflow = {
      jobs: { b: { steps: [{ run: "pnpm exec playwright test --grep @full", env: { [NAME]: "1" } }] } },
    };
    expect(workflowViolations(green)).toEqual({ violations: [], e2eSteps: 1 });
  });

  it("qualityGateTextViolations: zapis do GITHUB_ENV w run jest czerwony, env kroku i komentarz nie", () => {
    const red = [
      "      - name: Build",
      "        run: |",
      `          echo "${NAME}=1" >> "$GITHUB_ENV"`,
      "          pnpm build:ci",
      `      - run: echo ${NAME}=1 >> $GITHUB_ENV`,
      `        env: { ${NAME}: "1" }`,
      `          ${NAME}: "true"`,
    ].join("\n");
    expect(qualityGateTextViolations(red).violations).toHaveLength(4);
    const green = [
      `        # ${NAME}=1: ekran importu tylko poza hostingiem`,
      "        run: pnpm exec playwright test --grep @smoke",
      "        env:",
      `          ${NAME}: "1"`,
    ].join("\r\n");
    expect(qualityGateTextViolations(green)).toEqual({ violations: [], envLines: 1 });
  });
});
