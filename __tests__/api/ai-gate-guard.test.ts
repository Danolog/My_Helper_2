/**
 * Strażnik bramki tras AI (statyczny odczyt źródeł, wzorzec frozen-routes-guard).
 *
 * 1. Każda trasa pod src/app/api/ai/** woła requireProAI( albo requireProPlan(.
 * 2. Każda trasa w src/app/api/**, która woła model, woła requireProAI(
 *    (requireProPlan nie wystarcza — bez limitu zapytań i budżetu).
 * 3. Żadna trasa nie woła isProPlan( bezpośrednio.
 * 4. Każda trasa, która woła model, zapisuje zużycie (trackAIUsage().
 * 5. Wyjątki tylko z jawnej listy, z powodem; wpis, który przestał być
 *    potrzebny albo prawdziwy, czerwieni test.
 * 7. Poziom AI każdej trasy (Basic / Pro) jest w tabeli `AI_ROUTE_TIERS` i
 *    zgadza się z funkcją, którą trasa podaje bramce. Nowa trasa AI bez wpisu
 *    czerwieni test; w działaniu i tak jest tylko dla Pro (deny by default).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import {
  CHEAP_AI_FEATURES,
  isCheapAIFeature,
  isFreeAIFeature,
} from "@/lib/ai/plan-ai-limits";
import { frozenModuleForApiPath } from "@/lib/features";

const ROOT = process.cwd();
const API_DIR = join(ROOT, "src", "app", "api");

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...routeFiles(full));
    else if (/^route\.(m|c)?[jt]sx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Kod bez komentarzy — komentarz z nazwą bramki nie może zaliczyć reguły. */
export function codeOnly(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

/** Wywołanie albo import modelu (SDK AI, dostawca, helpery wołające model). */
export const MODEL_CALL =
  /\b(generateText|streamText|generateObject|streamObject|generateImage|streamBusinessChat|createAIClient|createOpenRouter|getChatModel)\s*\(|\bfrom\s*["'`](ai|@openrouter\/ai-sdk-provider|@google\/genai|@ai-sdk\/[^"'`]+)["'`]/;
const REQUIRE_PRO_AI = /\brequireProAI\s*\(/;
const REQUIRE_PRO_PLAN = /\brequireProPlan\s*\(/;
const IS_PRO_PLAN = /\bisProPlan\s*\(/;
const TRACK_USAGE = /\btrackAIUsage\s*\(/;
const FROZEN_GUARD = /\bfrozenModuleResponse\s*\(/;

type Route = { path: string; api: string; code: string };

const ROUTES: Route[] = routeFiles(API_DIR).map((file) => {
  const path = relative(ROOT, file).split(sep).join("/");
  const api = "/" + path.replace(/^src\/app\//, "").replace(/\/route\.(m|c)?[jt]sx?$/, "");
  return { path, api, code: codeOnly(readFileSync(file, "utf8")) };
});

const AI_ROUTES = ROUTES.filter((r) => r.path.startsWith("src/app/api/ai/"));
const MODEL_ROUTES = ROUTES.filter((r) => MODEL_CALL.test(r.code));

/**
 * Crony: bez sesji (CRON_SECRET), plan salonu sprawdzają przez isProPlan(salonId).
 * Zapis zużycia i budżet dla nich — osobna zmiana.
 */
const CRON_EXCEPTIONS: Record<string, string> = {
  "src/app/api/notifications/birthday/route.ts": "cron bez sesji, osobna zmiana",
  "src/app/api/notifications/we-miss-you/route.ts": "cron bez sesji, osobna zmiana",
};

/** Trasy zamrożone (404 przed bramką). Wpis pada, gdy moduł zostanie odmrożony. */
const FROZEN_NO_TRACK_EXCEPTIONS: Record<string, string> = {
  "src/app/api/ai/image/generate/route.ts": "zamrożone, zapis zużycia w R3-C",
  "src/app/api/ai/image/service-illustration/route.ts": "zamrożone, zapis zużycia w R3-C",
};

const isCron = (p: string) => p in CRON_EXCEPTIONS;

/**
 * Poziom trasy w bramce: `cheap` — Basic i Pro, liczona do limitu wywołań
 * Basic; `free` — Basic i Pro, bez kosztu modelu, poza limitem; `full` —
 * tylko Pro (bramka bez funkcji albo z funkcją spoza list).
 */
type RouteTier = "cheap" | "free" | "full";

/**
 * Tabela poziomów tras AI — przegląd przy każdej nowej trasie. Zmiana poziomu
 * trasy to zmiana tego, za co salon płaci: wpis tutaj i funkcja podana bramce
 * (`requireProAI({ feature: AI_FEATURE })`) muszą się zgadzać.
 *
 * Trasy tanich funkcji (wyszukiwanie, opis usługi, podpis zdjęcia) i
 * poprawianie zdjęcia przejdą na `cheap` / `free` razem z podaniem funkcji
 * bramce — do tego czasu są, jak każda trasa bez funkcji, tylko dla Pro.
 */
const AI_ROUTE_TIERS: Record<string, RouteTier> = {
  "src/app/api/ai/appointments/auto-summary/route.ts": "full",
  "src/app/api/ai/business/alerts/route.ts": "full",
  "src/app/api/ai/business/analytics/route.ts": "full",
  "src/app/api/ai/business/chat/route.ts": "full",
  "src/app/api/ai/business/daily-recommendations/route.ts": "full",
  "src/app/api/ai/business/review-alerts/route.ts": "full",
  "src/app/api/ai/business/suggestions/route.ts": "full",
  "src/app/api/ai/business/trends/route.ts": "full",
  "src/app/api/ai/business/weekly-recommendations/route.ts": "full",
  "src/app/api/ai/content/generate-description/route.ts": "full",
  "src/app/api/ai/content/generate-review-response/route.ts": "full",
  "src/app/api/ai/content/newsletter/route.ts": "full",
  "src/app/api/ai/content/photo-caption/route.ts": "full",
  "src/app/api/ai/image/banner/route.ts": "full",
  "src/app/api/ai/image/enhance/route.ts": "full",
  "src/app/api/ai/image/generate/route.ts": "full",
  "src/app/api/ai/image/service-illustration/route.ts": "full",
  "src/app/api/ai/notifications/personalize/route.ts": "full",
  "src/app/api/ai/search/route.ts": "full",
  "src/app/api/ai/usage/route.ts": "full",
};

/** Funkcje podane bramce `requireProAI({ feature: … })` w kodzie trasy (stała albo napis). */
export function gateFeatures(code: string): string[] {
  const out: string[] = [];
  for (const call of code.matchAll(/\brequireProAI\s*\(\s*\{([^}]*)\}/g)) {
    const arg = /\bfeature\s*:\s*(?:"([^"]*)"|'([^']*)'|([A-Za-z_$][\w$]*))/.exec(call[1] ?? "");
    if (!arg) continue;
    const literal = arg[1] ?? arg[2];
    if (literal !== undefined) {
      out.push(literal);
      continue;
    }
    const name = arg[3]!;
    const decl = new RegExp(`\\bconst\\s+${name}\\s*=\\s*["'\`]([^"'\`]*)["'\`]`).exec(code);
    // Nierozwiązana nazwa: nie wiadomo, co trafia do bramki — traktujemy jak
    // funkcję spoza list (tylko Pro), a test pokaże rozbieżność z tabelą.
    out.push(decl ? decl[1]! : `<nierozwiązane: ${name}>`);
  }
  return out;
}

/** Poziom trasy z jej kodu: najwyższy wymagany przez którekolwiek wywołanie bramki. */
export function routeTier(code: string): RouteTier {
  const gateCalls = (code.match(/\brequireProAI\s*\(/g) ?? []).length;
  const features = gateFeatures(code);
  // Wywołanie bez funkcji, requireProPlan albo funkcja spoza list → Pro.
  if (REQUIRE_PRO_PLAN.test(code) || features.length < gateCalls) return "full";
  if (features.length === 0) return "full";
  if (features.every(isFreeAIFeature)) return "free";
  if (features.every((f) => isCheapAIFeature(f) || isFreeAIFeature(f))) return "cheap";
  return "full";
}

/** Wartość stałej `AI_FEATURE` trasy (nazwa funkcji w zapisie zużycia). */
function aiFeatureConst(code: string): string | null {
  return /\bconst\s+AI_FEATURE\s*=\s*["'`]([^"'`]*)["'`]/.exec(code)?.[1] ?? null;
}

describe("strażnik bramki tras AI", () => {
  it("kontrola: skaner widzi trasy (test nie jest pusty)", () => {
    expect(ROUTES.length).toBeGreaterThan(100);
    expect(AI_ROUTES.length).toBeGreaterThan(15);
    expect(MODEL_ROUTES.length).toBeGreaterThan(10);
  });

  it("1. każda trasa pod api/ai/** woła requireProAI albo requireProPlan", () => {
    const missing = AI_ROUTES.filter(
      (r) => !REQUIRE_PRO_AI.test(r.code) && !REQUIRE_PRO_PLAN.test(r.code),
    ).map((r) => r.path);
    expect(missing).toEqual([]);
  });

  it("2. każda trasa wołająca model woła requireProAI", () => {
    const missing = MODEL_ROUTES.filter(
      (r) => !isCron(r.path) && !REQUIRE_PRO_AI.test(r.code),
    ).map((r) => r.path);
    expect(missing).toEqual([]);
  });

  it("3. żadna trasa nie woła isProPlan bezpośrednio", () => {
    const hits = ROUTES.filter(
      (r) => !isCron(r.path) && IS_PRO_PLAN.test(r.code),
    ).map((r) => r.path);
    expect(hits).toEqual([]);
  });

  it("4. każda trasa wołająca model zapisuje zużycie (trackAIUsage)", () => {
    const missing = MODEL_ROUTES.filter(
      (r) =>
        !isCron(r.path) &&
        !(r.path in FROZEN_NO_TRACK_EXCEPTIONS) &&
        !TRACK_USAGE.test(r.code),
    ).map((r) => r.path);
    expect(missing).toEqual([]);
  });

  describe("5. lista wyjątków jest aktualna", () => {
    const byPath = new Map(ROUTES.map((r) => [r.path, r]));

    it.each(Object.keys(CRON_EXCEPTIONS))("cron %s istnieje, woła model i isProPlan", (path) => {
      const r = byPath.get(path);
      expect(r, path).toBeDefined();
      expect(MODEL_CALL.test(r!.code)).toBe(true);
      expect(IS_PRO_PLAN.test(r!.code)).toBe(true);
      expect(REQUIRE_PRO_AI.test(r!.code)).toBe(false);
    });

    it.each(Object.keys(FROZEN_NO_TRACK_EXCEPTIONS))(
      "%s nadal jest zamrożona i nadal potrzebuje wyjątku",
      (path) => {
        const r = byPath.get(path);
        expect(r, path).toBeDefined();
        // Odmrożenie modułu bez poprawki zapisu zużycia czerwieni ten test.
        expect(frozenModuleForApiPath(r!.api), r!.api).not.toBeNull();
        expect(FROZEN_GUARD.test(r!.code)).toBe(true);
        expect(MODEL_CALL.test(r!.code)).toBe(true);
        expect(TRACK_USAGE.test(r!.code), "zapis zużycia jest — usuń wpis z listy").toBe(false);
      },
    );

    it("każdy wpis ma powód", () => {
      for (const reason of [
        ...Object.values(CRON_EXCEPTIONS),
        ...Object.values(FROZEN_NO_TRACK_EXCEPTIONS),
      ]) {
        expect(reason.trim().length).toBeGreaterThan(5);
      }
    });
  });

  describe("6. podsumowanie wizyty: opcja salonu przed body, wizytą i modelem", () => {
    const AUTO_SUMMARY = "src/app/api/ai/appointments/auto-summary/route.ts";
    const OPTION_HELPER = "src/lib/server/visit-summary-option.ts";
    const READ_SALON_OPTION = /\breadSalonVisitSummaryOption\s*\(/;

    it("trasa woła readSalonVisitSummaryOption, a pomocnik czyta przez forSalon i readVisitSummaryOption", () => {
      const r = ROUTES.find((x) => x.path === AUTO_SUMMARY);
      expect(r, AUTO_SUMMARY).toBeDefined();
      expect(READ_SALON_OPTION.test(r!.code)).toBe(true);

      const helper = codeOnly(readFileSync(join(ROOT, OPTION_HELPER), "utf8"));
      expect(helper).toMatch(/\bforSalon\s*\(/);
      expect(helper).toMatch(/\breadVisitSummaryOption\s*\(/);
    });

    it("w POST odczyt opcji stoi po requireProAI, a przed req.json, odczytem wizyty i getChatModel", () => {
      const code = ROUTES.find((x) => x.path === AUTO_SUMMARY)!.code;
      const post = code.slice(code.search(/export\s+async\s+function\s+POST\s*\(/));
      const at = (re: RegExp) => {
        const i = post.search(re);
        expect(i, String(re)).toBeGreaterThanOrEqual(0);
        return i;
      };
      // Pomocnik z odczytem opcji wołany w POST; sam pomocnik woła readVisitSummaryOption.
      const gate = at(READ_SALON_OPTION);
      expect(at(REQUIRE_PRO_AI)).toBeLessThan(gate);
      expect(gate).toBeLessThan(at(/\breq\.json\s*\(/));
      expect(gate).toBeLessThan(at(/\bgetChatModel\s*\(/));
      expect(gate).toBeLessThan(at(/\.from\(\s*appointments\s*\)/));
      expect(gate).toBeLessThan(at(/\bgenerateText\s*\(/));
    });
  });

  describe("7. poziom AI każdej trasy (Basic / Pro) — tabela AI_ROUTE_TIERS", () => {
    const tiered = [
      ...new Set([...AI_ROUTES, ...MODEL_ROUTES.filter((r) => !isCron(r.path))].map((r) => r.path)),
    ];

    it("każda trasa AI i każda trasa wołająca model ma wpis (nowa trasa bez wpisu = czerwone)", () => {
      const missing = tiered.filter((p) => !(p in AI_ROUTE_TIERS));
      expect(missing).toEqual([]);
    });

    it("tabela nie ma wpisów dla tras, których nie ma", () => {
      const known = new Set(tiered);
      expect(Object.keys(AI_ROUTE_TIERS).filter((p) => !known.has(p))).toEqual([]);
    });

    it("poziom z tabeli = poziom z kodu (funkcja podana bramce)", () => {
      const byPath = new Map(ROUTES.map((r) => [r.path, r]));
      const mismatched = Object.entries(AI_ROUTE_TIERS)
        .map(([path, tier]) => ({ path, tier, actual: routeTier(byPath.get(path)?.code ?? "") }))
        .filter((x) => x.tier !== x.actual);
      expect(mismatched).toEqual([]);
    });

    it("każda tania funkcja to stała AI_FEATURE dokładnie jednej trasy (licznik Basic liczy po tej nazwie)", () => {
      for (const feature of CHEAP_AI_FEATURES) {
        const owners = ROUTES.filter((r) => aiFeatureConst(r.code) === feature).map((r) => r.path);
        expect(owners, feature).toHaveLength(1);
      }
    });

    it("kontrola: odczyt poziomu z kodu", () => {
      const route = (feature: string, call: string) => `const AI_FEATURE = "${feature}";\n${call}`;
      expect(routeTier(route("search", "await requireProAI({ feature: AI_FEATURE, op: \"text\" });"))).toBe("cheap");
      expect(routeTier(route("search", "await requireProAI({ op: \"text\", feature: AI_FEATURE });"))).toBe("cheap");
      expect(routeTier(`await requireProAI({ feature: "image_enhance" });`)).toBe("free");
      expect(routeTier(route("business_chat", "await requireProAI({ feature: AI_FEATURE });"))).toBe("full");
      expect(routeTier(`await requireProAI({ op: "text" });`)).toBe("full");
      expect(routeTier(`await requireProAI();`)).toBe("full");
      expect(routeTier(`await requireProPlan();`)).toBe("full");
      expect(routeTier(`await requireProAI({ feature: UNKNOWN });`)).toBe("full");
      // Dwa wywołania, jedno bez funkcji → Pro.
      expect(
        routeTier(route("search", "await requireProAI({ feature: AI_FEATURE });\nawait requireProAI();")),
      ).toBe("full");
    });
  });

  it("kontrola: reguły łapią warianty, a komentarz nie zalicza bramki", () => {
    for (const sample of [
      `const r = await generateText({ model });`,
      `return streamText({ model, messages });`,
      `import { generateText } from "ai";`,
      `import { createOpenRouter } from "@openrouter/ai-sdk-provider";`,
      `import { GoogleGenAI } from "@google/genai";`,
      `const img = await generateImage(prompt);`,
      `return streamBusinessChat({ salonId, apiKey, messages });`,
      `const model = getChatModel();`,
    ]) {
      expect(MODEL_CALL.test(sample), sample).toBe(true);
    }
    expect(MODEL_CALL.test(`import { aiRateLimit } from "@/lib/rate-limit";`)).toBe(false);
    expect(REQUIRE_PRO_AI.test(codeOnly(`// requireProAI({ op: "text" })\nconst x = 1;`))).toBe(false);
    expect(REQUIRE_PRO_AI.test(codeOnly(`/* requireProAI() */`))).toBe(false);
    expect(REQUIRE_PRO_PLAN.test(codeOnly(`const g = await requireProPlan();`))).toBe(true);
    expect(codeOnly(`const u = "https://x.test/a"; // c`)).toContain("https://x.test/a");
  });
});
