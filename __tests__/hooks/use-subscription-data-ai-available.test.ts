import { renderHook, waitFor, act } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useSubscriptionData } from "@/app/dashboard/subscription/_hooks/use-subscription-data";

// Dostęp do AI na stronie subskrypcji pochodzi wyłącznie z pola `aiAvailable`
// odpowiedzi GET /api/subscriptions/current. Tylko `true` daje dostęp; brak
// pola, inna wartość albo błąd odczytu = brak dostępu.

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

describe("useSubscriptionData — aiAvailable z odpowiedzi serwera", () => {
  it("aiAvailable: true → true", async () => {
    currentBody = currentResponse({ aiAvailable: true });
    const { result } = await loaded();
    expect(result.current.aiAvailable).toBe(true);
  });

  it.each([
    ["false", false],
    ["napis \"true\"", "true"],
    ["liczba 1", 1],
    ["null", null],
  ])("aiAvailable: %s → false", async (_label, value) => {
    currentBody = currentResponse({ aiAvailable: value });
    const { result } = await loaded();
    expect(result.current.aiAvailable).toBe(false);
  });

  it("odpowiedź bez pola → false", async () => {
    currentBody = currentResponse({});
    const { result } = await loaded();
    expect(result.current.subscription).not.toBeNull();
    expect(result.current.aiAvailable).toBe(false);
  });

  it("błąd serwera po wcześniejszym true → false", async () => {
    currentBody = currentResponse({ aiAvailable: true });
    const { result } = await loaded();
    expect(result.current.aiAvailable).toBe(true);

    currentStatus = 500;
    currentBody = { success: false, error: "boom" };
    await act(async () => {
      await result.current.fetchSubscription();
    });

    expect(result.current.error).not.toBeNull();
    expect(result.current.aiAvailable).toBe(false);
  });
});
