/**
 * Dostęp do AI wg subskrypcji i flagi `AI_IN_PLAN` — bramka tras AI
 * (`requireProPlan` / `requireProAI`) z prawdziwym `hasAIAccess`
 * (`@/lib/subscription`) i prawdziwym odczytem flagi (`@/lib/features`).
 *
 * Mockowane: sesja, salon z sesji, odczyt wierszy subskrypcji
 * (`forSalon().raw`), limit zapytań, budżet, model. Reguła dostępu
 * (`resolveSalonAccess`) jest prawdziwa.
 *
 * Mutacja kontrolna: `aiAvailableFor` bez warunku `access.mode === "full"`
 * → czerwone „flaga on: okres próbny po terminie → 403”.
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
import { POST as autoSummary } from "@/app/api/ai/appointments/auto-summary/route";
import { GET as trends } from "@/app/api/ai/business/trends/route";
import { POST as newsletter } from "@/app/api/ai/content/newsletter/route";
import { aiAvailableFor, hasAIAccess } from "@/lib/subscription";
import { isAIInPlanOpen } from "@/lib/features";

const SALON = "salon-1";
const DAY = 86_400_000;

/** Wiersz subskrypcji w kształcie odczytu `readSalonAccess`. */
function sub(planSlug: "basic" | "pro", status: string, dates: { trialEndsAt?: Date; currentPeriodEnd?: Date } = {}) {
  return {
    planSlug,
    planName: planSlug === "pro" ? "Pro" : "Basic",
    status,
    trialEndsAt: dates.trialEndsAt ?? null,
    currentPeriodStart: null,
    currentPeriodEnd: dates.currentPeriodEnd ?? null,
    createdAt: new Date(Date.now() - 30 * DAY),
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

async function expect403(r: unknown) {
  expect(r).toBeInstanceOf(Response);
  const res = r as Response;
  expect(res.status).toBe(403);
  expect(await res.json()).toEqual({ error: AI_ACCESS_REQUIRED_MESSAGE, code: "PLAN_UPGRADE_REQUIRED" });
}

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

describe("aiAvailableFor — reguła na stanie dostępu", () => {
  const full = (planSlug: string) => ({ state: "active" as const, mode: "full" as const, planSlug, until: null });
  const readOnly = { state: "expired" as const, mode: "read_only" as const, planSlug: null, until: null };

  it("flaga wyłączona: tylko Pro z pełnym dostępem", () => {
    expect(aiAvailableFor(full("pro"))).toBe(true);
    expect(aiAvailableFor(full("basic"))).toBe(false);
    expect(aiAvailableFor(readOnly)).toBe(false);
  });

  it("flaga on: każdy plan z pełnym dostępem, nigdy tylko odczyt", () => {
    flagOn();
    expect(aiAvailableFor(full("basic"))).toBe(true);
    expect(aiAvailableFor(full("pro"))).toBe(true);
    expect(aiAvailableFor(readOnly)).toBe(false);
  });
});

describe("requireProPlan — flaga wyłączona (jak dotąd: tylko Pro)", () => {
  it("Basic w okresie próbnym → 403 PLAN_UPGRADE_REQUIRED z nowym komunikatem", async () => {
    rows(BASIC_TRIAL);
    await expect403(await requireProPlan());
  });

  it("Basic opłacony → 403", async () => {
    rows(BASIC_PAID);
    await expect403(await requireProPlan());
  });

  it("Pro → { salonId }", async () => {
    rows(PRO_ACTIVE);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
  });

  it("wartość flagi inna niż \"on\" → Basic 403", async () => {
    vi.stubEnv("AI_IN_PLAN", "ON");
    rows(BASIC_TRIAL);
    await expect403(await requireProPlan());
  });
});

describe("requireProPlan — flaga on (AI w cenie planu)", () => {
  beforeEach(flagOn);

  it("Basic w okresie próbnym → { salonId }", async () => {
    rows(BASIC_TRIAL);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
  });

  it("Basic opłacony → { salonId }", async () => {
    rows(BASIC_PAID);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
  });

  it("Pro dalej → { salonId }", async () => {
    rows(PRO_ACTIVE);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
  });

  it.each([
    ["Basic z zaległą płatnością w okresie łaski", PAST_DUE_IN_GRACE],
    ["Basic anulowany przed końcem opłaconego okresu", CANCELED_BEFORE_END],
  ])("%s → { salonId }", async (_label, r) => {
    rows(r);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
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
    await expect403(await requireProPlan());
  });

  it("błąd odczytu subskrypcji (unavailable) → 403, bez otwierania", async () => {
    m.raw.mockRejectedValueOnce(new Error("db down"));
    await expect403(await requireProPlan());
  });

  it("brak salonu → 404, bez odczytu subskrypcji", async () => {
    m.getUserSalonId.mockResolvedValue(null);
    const r = (await requireProPlan()) as Response;
    expect(r.status).toBe(404);
    expect(m.raw).not.toHaveBeenCalled();
  });

  it("brak sesji → 401, bez odczytu subskrypcji", async () => {
    m.requireAuth.mockResolvedValue(NextResponse.json({ error: "x" }, { status: 401 }));
    const r = (await requireProPlan()) as Response;
    expect(r.status).toBe(401);
    expect(m.raw).not.toHaveBeenCalled();
  });

  it("flaga czytana przy każdym żądaniu: wyłączenie zamyka bez restartu", async () => {
    rows(BASIC_TRIAL);
    expect(await requireProPlan()).toEqual({ salonId: SALON });
    vi.stubEnv("AI_IN_PLAN", "");
    rows(BASIC_TRIAL);
    await expect403(await requireProPlan());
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

describe("requireProAI — limity bez zmian przy fladze on", () => {
  beforeEach(flagOn);

  it("Basic w okresie próbnym: limit zapytań i budżet nadal sprawdzane", async () => {
    rows(BASIC_TRIAL);
    expect(await requireProAI({ op: "text" })).toEqual({ salonId: SALON });
    expect(m.rateCheck).toHaveBeenCalledWith(`salon:${SALON}`);
    expect(m.checkAIBudget).toHaveBeenCalledWith(SALON, "text");
  });

  it("Basic w okresie próbnym, wyczerpany budżet → 429", async () => {
    rows(BASIC_TRIAL);
    m.checkAIBudget.mockResolvedValue({ allowed: false, usage: 20, budget: 20 });
    const r = (await requireProAI({ op: "text" })) as Response;
    expect(r.status).toBe(429);
  });

  it("okres próbny po terminie → 403 przed limitem zapytań", async () => {
    rows(TRIAL_EXPIRED);
    await expect403(await requireProAI({ op: "text" }));
    expect(m.rateCheck).not.toHaveBeenCalled();
  });
});

describe("trasy przy fladze on", () => {
  beforeEach(flagOn);

  it("trends: Basic w okresie próbnym → 200", async () => {
    rows(BASIC_TRIAL);
    const res = await trends(createMockRequest("http://localhost/api/ai/business/trends"));
    expect(res.status).toBe(200);
    expect(m.generateBusinessTrends).toHaveBeenCalledWith(SALON);
  });

  it("trends: Basic opłacony → 200", async () => {
    rows(BASIC_PAID);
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

  it("podsumowanie wizyty: opcja salonu wyłączona → 403 AI_VISIT_SUMMARY_DISABLED, bez modelu", async () => {
    rows(BASIC_TRIAL); // odczyt subskrypcji w bramce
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
