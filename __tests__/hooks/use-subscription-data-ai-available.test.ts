import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useSubscriptionData } from "@/app/dashboard/subscription/_hooks/use-subscription-data";

// Poziom AI na stronie subskrypcji (opis w oknie zmiany planu) pochodzi
// wyłącznie z pól `aiAvailable` i `aiTier` odpowiedzi GET
// /api/subscriptions/current — ta sama reguła co `useSubscription`: poziom
// tylko przy `aiAvailable === true` i znanej wartości; brak pola, inna
// wartość, sprzeczne pola albo błąd odczytu = `none`.

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

const SUBSCRIPTION = {
  id: "sub-row-1",
  salonId: "salon-1",
  planId: "plan-basic",
  stripeSubscriptionId: null,
  stripeCustomerId: null,
  status: "trialing",
  trialEndsAt: "2026-12-14T12:00:00.000Z",
  currentPeriodStart: "2026-11-30T12:00:00.000Z",
  currentPeriodEnd: "2026-12-14T12:00:00.000Z",
  canceledAt: null,
  scheduledPlanId: null,
  scheduledChangeAt: null,
  createdAt: "2026-11-30T12:00:00.000Z",
};

let currentBody: Record<string, unknown>;
let currentStatus = 200;

function currentResponse(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    success: true,
    subscription: SUBSCRIPTION,
    plan: null,
    scheduledPlan: null,
    access: null,
    purchaseBlockedUntil: null,
    ...extra,
  };
}

const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  let body: unknown = { success: true, data: [] };
  let status = 200;
  if (url === "/api/subscriptions/current") {
    body = currentBody;
    status = currentStatus;
  } else if (url === "/api/subscriptions/expiration-warning") body = { success: false };
  return new Response(JSON.stringify(body), { status });
});

beforeEach(() => {
  mockFetch.mockClear();
  currentStatus = 200;
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function loaded() {
  const hook = renderHook(() => useSubscriptionData());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

describe("useSubscriptionData — aiTier z odpowiedzi serwera", () => {
  it.each(["cheap", "full"] as const)("aiAvailable true, aiTier %s → %s", async (tier) => {
    currentBody = currentResponse({ aiAvailable: true, aiTier: tier });
    const { result } = await loaded();
    expect(result.current.aiTier).toBe(tier);
  });

  it.each([
    ["brak pola aiTier (starsza odpowiedź)", { aiAvailable: true }],
    ["aiTier spoza typu", { aiAvailable: true, aiTier: "pro" }],
    ["aiTier z wielkiej litery", { aiAvailable: true, aiTier: "Cheap" }],
    ["aiTier full przy aiAvailable false", { aiAvailable: false, aiTier: "full" }],
    ["aiTier cheap bez aiAvailable", { aiTier: "cheap" }],
    ["aiAvailable napis \"true\"", { aiAvailable: "true", aiTier: "cheap" }],
    ["aiAvailable null", { aiAvailable: null, aiTier: "cheap" }],
  ])("%s → none (fail-closed)", async (_label, extra) => {
    currentBody = currentResponse(extra);
    const { result } = await loaded();
    expect(result.current.aiTier).toBe("none");
  });

  it("odpowiedź bez pól → none", async () => {
    currentBody = currentResponse({});
    const { result } = await loaded();
    expect(result.current.subscription).not.toBeNull();
    expect(result.current.aiTier).toBe("none");
  });

  it("błąd serwera po wcześniejszym cheap → none", async () => {
    currentBody = currentResponse({ aiAvailable: true, aiTier: "cheap" });
    const { result } = await loaded();
    expect(result.current.aiTier).toBe("cheap");

    currentStatus = 500;
    currentBody = { success: false, error: "boom" };
    await act(async () => {
      await result.current.fetchSubscription();
    });

    expect(result.current.error).not.toBeNull();
    expect(result.current.aiTier).toBe("none");
  });
});
