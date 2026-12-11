/**
 * Dostęp do AI wg subskrypcji, poziomu AI planu i flagi `AI_IN_PLAN` — bramka
 * tras AI (`requireProPlan` / `requireProAI`) z prawdziwym
 * `getSalonAIAccess` (`@/lib/subscription`), prawdziwym rejestrem poziomów
 * (`@/lib/ai/plan-ai-limits`) i prawdziwym odczytem flagi (`@/lib/features`).
 *
 * Poziomy: Basic — tylko tanie funkcje (`CHEAP_AI_FEATURES`) i bez kosztu,
 * Pro — wszystko; flaga zamknięta = brak AI w każdym planie, także w Pro.
 *
 * Mockowane: sesja, salon z sesji, odczyt wierszy subskrypcji
 * (`forSalon().raw`), limit zapytań, budżet, model. Reguła dostępu
 * (`resolveSalonAccess`) jest prawdziwa.
 *
 * Mutacje kontrolne: `aiAccessFor` bez warunku `access.mode === "full"`
 * → czerwone „flaga on: okres próbny po terminie → 403”; bez warunku flagi
 * → czerwone „flaga zamknięta: Pro → 403 AI_DISABLED”; `tierAllowsFeature`
 * z `cheap` jak `full` → czerwone „Basic: droga funkcja → 403”.
 */
import { NextResponse } from "next/server";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createMockRequest, parseResponse } from "./helpers";

const m = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  getUserSalonId: vi.fn(),
  raw: vi.fn(),
  rateCheck: vi.fn(),
  checkAIBudget: vi.fn(),
  getChatModel: vi.fn(),
  generateText: vi.fn(),
  generateBusinessTrends: vi.fn(),
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...a: unknown[]) => m.requireAuth(...a),
  isAuthError: (r: unknown) => r instanceof NextResponse,
}));
vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: (...a: unknown[]) => m.getUserSalonId(...a),
}));
vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (...a: unknown[]) => m.raw(...a) }),
}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/rate-limit", () => ({
  aiRateLimit: { checkAsync: (...a: unknown[]) => m.rateCheck(...a) },
}));
vi.mock("@/lib/ai/usage-limits", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/usage-limits")>()),
  checkAIBudget: (...a: unknown[]) => m.checkAIBudget(...a),
}));
vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...a: unknown[]) => m.getChatModel(...a),
}));
vi.mock("ai", async (importActual) => ({
  ...(await importActual<typeof import("ai")>()),
  generateText: (...a: unknown[]) => m.generateText(...a),
}));
vi.mock("@/lib/ai/business/trends", () => ({
  generateBusinessTrends: (...a: unknown[]) => m.generateBusinessTrends(...a),
}));

import { AI_ACCESS_REQUIRED_MESSAGE, requireProAI, requireProPlan } from "@/lib/ai/gate";
import {
  AI_DISABLED_MESSAGE,
  AI_PRO_ONLY_MESSAGE,
  CHEAP_AI_FEATURES,
  FREE_AI_FEATURES,
  aiCallLimitReachedMessage,
} from "@/lib/ai/plan-ai-limits";
import { POST as autoSummary } from "@/app/api/ai/appointments/auto-summary/route";
import { GET as trends } from "@/app/api/ai/business/trends/route";
import { POST as newsletter } from "@/app/api/ai/content/newsletter/route";
import { aiAccessFor, aiAvailableFor, aiTierFor, hasAIAccess } from "@/lib/subscription";
import { isAIInPlanOpen } from "@/lib/features";

const SALON = "salon-1";
const DAY = 86_400_000;

/** Wiersz subskrypcji w kształcie odczytu `readSalonAccess`. */
function sub(
  planSlug: "basic" | "pro",
  status: string,
  dates: { trialEndsAt?: Date; currentPeriodEnd?: Date; pilotEndsAt?: Date } = {}
) {
  return {
    planSlug,
    planName: planSlug === "pro" ? "Pro" : "Basic",
    status,
    trialEndsAt: dates.trialEndsAt ?? null,
    currentPeriodStart: null,
    currentPeriodEnd: dates.currentPeriodEnd ?? null,
    createdAt: new Date(Date.now() - 30 * DAY),
    pilotEndsAt: dates.pilotEndsAt ?? null,
  };
}
const inDays = (n: number) => new Date(Date.now() + n * DAY);

const BASIC_TRIAL = [sub("basic", "trialing", { trialEndsAt: inDays(7) })];
const BASIC_PAID = [sub("basic", "active", { currentPeriodEnd: inDays(20) })];
const PRO_ACTIVE = [sub("pro", "active", { currentPeriodEnd: inDays(20) })];
const TRIAL_EXPIRED = [sub("basic", "trialing", { trialEndsAt: inDays(-1) })];
const PAST_DUE_IN_GRACE = [sub("basic", "past_due", { currentPeriodEnd: inDays(-2) })];
const PAST_DUE_AFTER_GRACE = [sub("basic", "past_due", { currentPeriodEnd: inDays(-60) })];
const PAST_DUE_JUST_AFTER_GRACE = [sub("basic", "past_due", { currentPeriodEnd: inDays(-8) })];
const CANCELED_BEFORE_END = [sub("basic", "canceled", { currentPeriodEnd: inDays(5) })];
const CANCELED_AFTER_END = [sub("pro", "canceled", { currentPeriodEnd: inDays(-1) })];
const OTHER_STATUS = [sub("basic", "incomplete")];

const flagOn = () => vi.stubEnv("AI_IN_PLAN", "on");
const rows = (r: unknown[]) => m.raw.mockResolvedValueOnce(r);

async function expect403(r: unknown, error = AI_ACCESS_REQUIRED_MESSAGE, code = "PLAN_UPGRADE_REQUIRED") {
  expect(r).toBeInstanceOf(Response);
  const res = r as Response;
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error, code });
}
/** 403 dla funkcji spoza poziomu planu (Basic → tylko Pro). */
const expectProOnly = (r: unknown) => expect403(r, AI_PRO_ONLY_MESSAGE);
/** 403, gdy wyłącznik `AI_IN_PLAN` jest zamknięty. */
const expectDisabled = (r: unknown) => expect403(r, AI_DISABLED_MESSAGE, "AI_DISABLED");
/** Tania funkcja Basic (wyszukiwanie). */
const CHEAP = { feature: "search", op: "text" } as const;
/** Funkcja spoza listy tanich (czat asystenta). */
const EXPENSIVE = { feature: "business_chat", op: "text" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  m.raw.mockReset();
  m.requireAuth.mockResolvedValue({ user: { id: "u1" }, session: {} });
  m.getUserSalonId.mockResolvedValue(SALON);
  m.rateCheck.mockResolvedValue({ success: true, reset: 0 });
  m.checkAIBudget.mockResolvedValue({ allowed: true });
  m.getChatModel.mockReturnValue({ modelId: "test-model" });
  m.generateBusinessTrends.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isAIInPlanOpen — tylko dokładne \"on\"", () => {
  it("brak zmiennej → zamknięte", () => {
    vi.stubEnv("AI_IN_PLAN", undefined);
    expect(isAIInPlanOpen()).toBe(false);
  });

  it.each(["", "ON", "On", " on", "on ", "true", "1", "yes", "off"])("%j → zamknięte", (value) => {
    vi.stubEnv("AI_IN_PLAN", value);
    expect(isAIInPlanOpen()).toBe(false);
  });

  it("\"on\" → otwarte; czytane przy każdym wywołaniu", () => {
    flagOn();
    expect(isAIInPlanOpen()).toBe(true);
    vi.stubEnv("AI_IN_PLAN", "off");
    expect(isAIInPlanOpen()).toBe(false);
  });
});

describe("aiAccessFor / aiTierFor / aiAvailableFor — reguła na stanie dostępu", () => {
  const full = (planSlug: string) => ({ state: "active" as const, mode: "full" as const, planSlug, until: null, pilot: false });
  const readOnly = { state: "expired" as const, mode: "read_only" as const, planSlug: null, until: null, pilot: false };

  it("flaga zamknięta: żaden plan nie ma AI, także Pro (wyłącznik)", () => {
    expect(aiAccessFor(full("pro"))).toEqual({ tier: "none", planSlug: null, switchedOff: true });
    expect(aiAccessFor(full("basic"))).toEqual({ tier: "none", planSlug: null, switchedOff: true });
    expect(aiAvailableFor(full("pro"))).toBe(false);
    expect(aiAvailableFor(full("basic"))).toBe(false);
    // Bez pełnego dostępu to nie wyłącznik, tylko brak subskrypcji.
    expect(aiAccessFor(readOnly)).toEqual({ tier: "none", planSlug: null, switchedOff: false });
  });

  it("flaga on: Basic → cheap, Pro → full, tylko odczyt → none", () => {
    flagOn();
    expect(aiAccessFor(full("basic"))).toEqual({ tier: "cheap", planSlug: "basic", switchedOff: false });
    expect(aiAccessFor(full("pro"))).toEqual({ tier: "full", planSlug: "pro", switchedOff: false });
    expect(aiTierFor(readOnly)).toBe("none");
    expect(aiAvailableFor(full("basic"))).toBe(true);
    expect(aiAvailableFor(full("pro"))).toBe(true);
    expect(aiAvailableFor(readOnly)).toBe(false);
  });

  it.each(["enterprise", "Pro", "BASIC", "", "toString", "__proto__"])(
    "flaga on: plan spoza rejestru %j → none (deny by default)",
    (slug) => {
      flagOn();
      expect(aiAccessFor(full(slug))).toEqual({ tier: "none", planSlug: null, switchedOff: false });
    },
  );
});

describe("poziomy AI per plan — bramka (flaga on)", () => {
  beforeEach(flagOn);

  it.each(CHEAP_AI_FEATURES)("Basic: tania funkcja %s → { salonId }", async (feature) => {
    rows(BASIC_TRIAL);
    expect(await requireProAI({ feature, op: "text" })).toEqual({ salonId: SALON });
  });

  it.each(FREE_AI_FEATURES)("Basic: funkcja bez kosztu %s → { salonId }", async (feature) => {
    rows(BASIC_PAID);
    expect(await requireProAI({ feature })).toEqual({ salonId: SALON });
  });

  it("Basic: droga funkcja → 403 PLAN_UPGRADE_REQUIRED z komunikatem odmowy, bez limitu zapytań i budżetu", async () => {
    rows(BASIC_TRIAL);
    await expectProOnly(await requireProAI(EXPENSIVE));
    expect(AI_PRO_ONLY_MESSAGE).toMatch(/W planie Basic AI obejmuje/);
    expect(m.rateCheck).not.toHaveBeenCalled();
    expect(m.checkAIBudget).not.toHaveBeenCalled();
  });

  it("Basic: bramka bez funkcji (trasa bez wpisu) → tylko Pro", async () => {
    rows(BASIC_PAID);
    await expectProOnly(await requireProAI());
    rows(BASIC_PAID);
    await expectProOnly(await requireProAI({ op: "image" }));
  });

  it.each(["SEARCH", "search ", "chat", "", "toString"])(
    "Basic: funkcja spoza listy %j → tylko Pro",
    async (feature) => {
      rows(BASIC_PAID);
      await expectProOnly(await requireProAI({ feature }));
    },
  );

  it("Basic: requireProPlan (trasy analityki bez modelu) → tylko Pro", async () => {
    rows(BASIC_TRIAL);
    await expectProOnly(await requireProPlan());
  });

  it("Pro: tania i droga funkcja → { salonId }; budżet dostaje plan i funkcję", async () => {
    rows(PRO_ACTIVE);
    expect(await requireProAI(CHEAP)).toEqual({ salonId: SALON });
    expect(m.checkAIBudget).toHaveBeenLastCalledWith(SALON, { plan: "pro", ...CHEAP });
    rows(PRO_ACTIVE);
    expect(await requireProAI(EXPENSIVE)).toEqual({ salonId: SALON });
    expect(m.checkAIBudget).toHaveBeenLastCalledWith(SALON, { plan: "pro", ...EXPENSIVE });
    rows(PRO_ACTIVE);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
  });

  it("Basic: limit wywołań → 429 AI_LIMIT_REACHED z komunikatem z limitu", async () => {
    rows(BASIC_TRIAL);
    m.checkAIBudget.mockResolvedValue({
      allowed: false,
      code: "AI_LIMIT_REACHED",
      reason: aiCallLimitReachedMessage(100),
      usage: { totalCostUSD: 3, imageCount: 0, cheapCallCount: 100 },
      budget: { monthlyBudgetUSD: 3, monthlyImageLimit: 100, monthlyCallLimit: 100 },
    });
    const r = (await requireProAI(CHEAP)) as Response;
    expect(r.status).toBe(429);
    const json = await r.json();
    expect(json.code).toBe("AI_LIMIT_REACHED");
    // Tekst zależny od sprzedaży planu Pro — sprawdza plan-ai-limits.test.ts.
    expect(json.error).toBe(aiCallLimitReachedMessage(100));
    expect(m.checkAIBudget).toHaveBeenCalledWith(SALON, { plan: "basic", ...CHEAP });
  });
});

describe("wyłącznik AI_IN_PLAN zamknięty — AI wyłączone w każdym planie", () => {
  it.each([
    ["Basic", BASIC_TRIAL],
    ["Pro", PRO_ACTIVE],
  ])("%s: tania i droga funkcja → 403 AI_DISABLED, bez limitu zapytań i budżetu", async (_label, r) => {
    rows(r);
    await expectDisabled(await requireProAI(CHEAP));
    rows(r);
    await expectDisabled(await requireProAI(EXPENSIVE));
    rows(r);
    await expectDisabled(await requireProPlan());
    expect(m.rateCheck).not.toHaveBeenCalled();
    expect(m.checkAIBudget).not.toHaveBeenCalled();
  });

  it.each(["", "ON", "On", " on", "true", "off"])("wartość %j → Pro 403 AI_DISABLED", async (value) => {
    vi.stubEnv("AI_IN_PLAN", value);
    rows(PRO_ACTIVE);
    await expectDisabled(await requireProAI(EXPENSIVE));
  });

  it("brak subskrypcji przy zamkniętej fladze → komunikat o subskrypcji, nie o wyłączeniu", async () => {
    rows(TRIAL_EXPIRED);
    await expect403(await requireProAI(CHEAP));
  });
});

describe("requireProAI — kolejność: sesja i salon przed odczytem subskrypcji", () => {
  beforeEach(flagOn);

  it("brak sesji → 401, bez odczytu subskrypcji (tania i droga funkcja)", async () => {
    m.requireAuth.mockResolvedValue(NextResponse.json({ error: "x" }, { status: 401 }));
    expect(((await requireProAI(CHEAP)) as Response).status).toBe(401);
    expect(((await requireProAI(EXPENSIVE)) as Response).status).toBe(401);
    expect(m.raw).not.toHaveBeenCalled();
  });

  it("brak salonu → 404, bez odczytu subskrypcji", async () => {
    m.getUserSalonId.mockResolvedValue(null);
    expect(((await requireProAI(CHEAP)) as Response).status).toBe(404);
    expect(m.raw).not.toHaveBeenCalled();
  });
});

describe("dostęp wg stanu subskrypcji — flaga on, tania funkcja", () => {
  beforeEach(flagOn);

  it.each([
    ["Basic w okresie próbnym", BASIC_TRIAL],
    ["Basic opłacony", BASIC_PAID],
    ["Pro", PRO_ACTIVE],
    ["Basic z zaległą płatnością w okresie łaski", PAST_DUE_IN_GRACE],
    ["Basic anulowany przed końcem opłaconego okresu", CANCELED_BEFORE_END],
  ])("%s → { salonId }", async (_label, r) => {
    rows(r);
    expect(await requireProAI(CHEAP)).toEqual({ salonId: SALON });
  });

  it.each([
    ["okres próbny po terminie", TRIAL_EXPIRED],
    ["zaległa płatność po okresie łaski (read_only)", PAST_DUE_AFTER_GRACE],
    ["zaległa płatność dzień po końcu okresu łaski (read_only)", PAST_DUE_JUST_AFTER_GRACE],
    ["anulowana po końcu okresu (read_only)", CANCELED_AFTER_END],
    ["inny status (inactive)", OTHER_STATUS],
    ["brak subskrypcji (none)", []],
  ])("%s → 403", async (_label, r) => {
    rows(r);
    await expect403(await requireProAI(CHEAP));
  });

  it("błąd odczytu subskrypcji (unavailable) → 403, bez otwierania", async () => {
    m.raw.mockRejectedValueOnce(new Error("db down"));
    await expect403(await requireProAI(CHEAP));
  });

  it("flaga czytana przy każdym żądaniu: wyłączenie zamyka bez restartu", async () => {
    rows(BASIC_TRIAL);
    expect(await requireProAI(CHEAP)).toEqual({ salonId: SALON });
    vi.stubEnv("AI_IN_PLAN", "");
    rows(BASIC_TRIAL);
    await expectDisabled(await requireProAI(CHEAP));
  });
});

describe("hasAIAccess — salon z argumentu", () => {
  it("czyta subskrypcję podanego salonu, nie z sesji", async () => {
    flagOn();
    rows(BASIC_TRIAL);
    expect(await hasAIAccess("salon-x")).toBe(true);
    expect(m.getUserSalonId).not.toHaveBeenCalled();
  });
});

describe("requireProAI — salon pilotażowy (flaga on)", () => {
  beforeEach(flagOn);

  const PILOT_TRIAL = [sub("basic", "trialing", { trialEndsAt: inDays(60), pilotEndsAt: inDays(60) })];
  const PILOT_ENDED = [sub("basic", "trialing", { trialEndsAt: inDays(10), pilotEndsAt: inDays(-1) })];
  const PILOT_AFTER_PURCHASE = [sub("basic", "active", { currentPeriodEnd: inDays(20), pilotEndsAt: inDays(20) })];

  it("pilot w okresie próbnym na wierszu basic: droga funkcja przechodzi, budżet z limitami planu Pro", async () => {
    rows(PILOT_TRIAL);
    expect(await requireProAI(EXPENSIVE)).toEqual({ salonId: SALON });
    expect(m.checkAIBudget).toHaveBeenLastCalledWith(SALON, { plan: "pro", ...EXPENSIVE });
    rows(PILOT_TRIAL);
    expect(await requireProAI(CHEAP)).toEqual({ salonId: SALON });
    expect(m.checkAIBudget).toHaveBeenLastCalledWith(SALON, { plan: "pro", ...CHEAP });
    rows(PILOT_TRIAL);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
  });

  it("pilotaż po terminie przy trwającym okresie próbnym → tanie AI planu Basic", async () => {
    rows(PILOT_ENDED);
    await expectProOnly(await requireProAI(EXPENSIVE));
    rows(PILOT_ENDED);
    expect(await requireProAI(CHEAP)).toEqual({ salonId: SALON });
    expect(m.checkAIBudget).toHaveBeenLastCalledWith(SALON, { plan: "basic", ...CHEAP });
  });

  it("po zakupie Basic oznaczenie nie działa → tylko tanie AI", async () => {
    rows(PILOT_AFTER_PURCHASE);
    await expectProOnly(await requireProAI(EXPENSIVE));
  });
});

describe("requireProAI — limity przy fladze on", () => {
  beforeEach(flagOn);

  it("Basic w okresie próbnym: limit zapytań i budżet planu nadal sprawdzane", async () => {
    rows(BASIC_TRIAL);
    expect(await requireProAI(CHEAP)).toEqual({ salonId: SALON });
    expect(m.rateCheck).toHaveBeenCalledWith(`salon:${SALON}`);
    expect(m.checkAIBudget).toHaveBeenCalledWith(SALON, { plan: "basic", ...CHEAP });
  });

  it("Pro, wyczerpany budżet → 429 AI_BUDGET_EXCEEDED", async () => {
    rows(PRO_ACTIVE);
    m.checkAIBudget.mockResolvedValue({ allowed: false, usage: 8, budget: 8 });
    const r = (await requireProAI(EXPENSIVE)) as Response;
    expect(r.status).toBe(429);
    expect((await r.json()).code).toBe("AI_BUDGET_EXCEEDED");
  });

  it("okres próbny po terminie → 403 przed limitem zapytań", async () => {
    rows(TRIAL_EXPIRED);
    await expect403(await requireProAI(CHEAP));
    expect(m.rateCheck).not.toHaveBeenCalled();
  });
});

describe("trasy przy fladze on", () => {
  beforeEach(flagOn);

  it("trends (analityka, requireProPlan): Basic → 403 z komunikatem o Pro, bez danych", async () => {
    rows(BASIC_TRIAL);
    const res = await trends(createMockRequest("http://localhost/api/ai/business/trends"));
    await expectProOnly(res);
    expect(m.generateBusinessTrends).not.toHaveBeenCalled();
  });

  it("trends: Pro → 200", async () => {
    rows(PRO_ACTIVE);
    const res = await trends(createMockRequest("http://localhost/api/ai/business/trends"));
    expect(res.status).toBe(200);
    expect(m.generateBusinessTrends).toHaveBeenCalledWith(SALON);
  });

  it("trends: okres próbny po terminie → 403, bez danych", async () => {
    rows(TRIAL_EXPIRED);
    const res = await trends(createMockRequest("http://localhost/api/ai/business/trends"));
    expect(res.status).toBe(403);
    expect(m.generateBusinessTrends).not.toHaveBeenCalled();
  });

  it("podsumowanie wizyty: Basic → 403 z komunikatem o Pro, bez opcji salonu i modelu", async () => {
    rows(BASIC_TRIAL);
    const res = await autoSummary(
      createMockRequest("http://localhost/api/ai/appointments/auto-summary", {
        method: "POST",
        body: { appointmentId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890" },
      }),
    );
    await expectProOnly(res);
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.raw).toHaveBeenCalledTimes(1);
  });

  it("podsumowanie wizyty: Pro, opcja salonu wyłączona → 403 AI_VISIT_SUMMARY_DISABLED, bez modelu", async () => {
    rows(PRO_ACTIVE); // odczyt subskrypcji w bramce
    rows([{ option: null }]); // opcja salonu: brak wpisu = wyłączona
    const res = await autoSummary(
      createMockRequest("http://localhost/api/ai/appointments/auto-summary", {
        method: "POST",
        body: { appointmentId: "a1b2c3d4-e5f6-7890-abcd-ef1234567890" },
      }),
    );
    const { status, body } = await parseResponse(res);
    expect(status).toBe(403);
    expect(body.code).toBe("AI_VISIT_SUMMARY_DISABLED");
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.generateText).not.toHaveBeenCalled();
    expect(m.raw).toHaveBeenCalledTimes(2);
  });

  it("moduł zamrożony (newsletter): 404 MODULE_DISABLED, bez bramki i bez bazy", async () => {
    const res = await newsletter(
      createMockRequest("http://localhost/api/ai/content/newsletter", { method: "POST", body: { topic: "x" } }),
    );
    const { status, body } = await parseResponse(res);
    expect(status).toBe(404);
    expect(body.code).toBe("MODULE_DISABLED");
    expect(m.requireAuth).not.toHaveBeenCalled();
    expect(m.raw).not.toHaveBeenCalled();
  });
});
