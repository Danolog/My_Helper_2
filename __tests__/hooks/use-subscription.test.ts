import { renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock fetch
const mockFetch = vi.fn();
global.fetch = mockFetch;

// Mock the constants module
vi.mock("@/lib/constants", () => ({
  PLANS: {
    basic: {
      slug: "basic",
      name: "Basic",
      priceMonthly: 49,
    },
    pro: {
      slug: "pro",
      name: "Pro",
      priceMonthly: 149,
    },
  },
}));

import { useSubscription } from "@/hooks/use-subscription";

describe("useSubscription", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // --- Initialization ---

  it("should start with loading=true and plan=null", () => {
    mockFetch.mockReturnValue(new Promise(() => {}));

    const { result } = renderHook(() => useSubscription());

    expect(result.current.loading).toBe(true);
    expect(result.current.plan).toBeNull();
    expect(result.current.error).toBeNull();
  });

  // --- Happy path: Pro plan ---

  it("should fetch and set Pro plan data", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: {
          slug: "pro",
          name: "Pro",
          priceMonthly: "149.00",
          features: ["AI Assistant", "Content Marketing"],
        },
        subscription: {
          status: "active",
          trialEndsAt: null,
        },
        effectivePlanSlug: "pro",
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.plan?.slug).toBe("pro");
    expect(result.current.plan?.name).toBe("Pro");
    expect(result.current.plan?.priceMonthly).toBe("149.00");
    expect(result.current.plan?.features).toEqual([
      "AI Assistant",
      "Content Marketing",
    ]);
    expect(result.current.isProPlan).toBe(true);
    expect(result.current.isBasicPlan).toBe(false);
    expect(result.current.isTrialing).toBe(false);
    expect(result.current.trialEndsAt).toBeNull();
    expect(result.current.trialDaysRemaining).toBeNull();
    expect(result.current.error).toBeNull();
  });

  // --- Happy path: Basic plan ---

  it("should fetch and set Basic plan data", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: {
          slug: "basic",
          name: "Basic",
          priceMonthly: "49.00",
          features: [],
        },
        subscription: {
          status: "active",
          trialEndsAt: null,
        },
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.isProPlan).toBe(false);
    expect(result.current.isBasicPlan).toBe(true);
  });

  // --- No plan from API (default to basic) ---

  it("should default to basic plan when API returns no plan", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: null,
        subscription: null,
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.plan?.slug).toBe("basic");
    expect(result.current.plan?.name).toBe("Basic");
    expect(result.current.plan?.priceMonthly).toBe("49.00");
    expect(result.current.isBasicPlan).toBe(true);
    expect(result.current.isProPlan).toBe(false);
  });

  // --- Trial status ---

  it("should detect trialing status and calculate days remaining", async () => {
    // Mock Date.now() so trial calculation is deterministic
    // "now" = 2026-03-01T12:00:00Z, trial ends 2026-03-15T12:00:00Z = 14 days
    const mockNow = new Date("2026-03-01T12:00:00Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(mockNow);
    const OriginalDate = globalThis.Date;
    const MockDate = class extends OriginalDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) {
          super(mockNow);
        } else {
           
          super(...(args as [any]));
        }
      }
    } as DateConstructor;
    // Preserve static methods
    MockDate.now = () => mockNow;
    MockDate.parse = OriginalDate.parse;
    MockDate.UTC = OriginalDate.UTC;
    globalThis.Date = MockDate;

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: {
          slug: "pro",
          name: "Pro",
          priceMonthly: "149.00",
          features: [],
        },
        subscription: {
          status: "trialing",
          trialEndsAt: "2026-03-15T12:00:00Z",
        },
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.isTrialing).toBe(true);
    expect(result.current.trialEndsAt).toBe("2026-03-15T12:00:00Z");
    expect(result.current.trialDaysRemaining).toBe(14);

    globalThis.Date = OriginalDate;
  });

  it("should return 0 trial days remaining when trial has expired", async () => {
    // "now" = 2026-03-01, trial ended 2026-02-20 (in the past)
    const mockNow = new Date("2026-03-01T12:00:00Z").getTime();
    vi.spyOn(Date, "now").mockReturnValue(mockNow);
    const OriginalDate = globalThis.Date;
    const MockDate = class extends OriginalDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) {
          super(mockNow);
        } else {
           
          super(...(args as [any]));
        }
      }
    } as DateConstructor;
    MockDate.now = () => mockNow;
    MockDate.parse = OriginalDate.parse;
    MockDate.UTC = OriginalDate.UTC;
    globalThis.Date = MockDate;

    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: {
          slug: "pro",
          name: "Pro",
          priceMonthly: "149.00",
          features: [],
        },
        subscription: {
          status: "trialing",
          trialEndsAt: "2026-02-20T12:00:00Z",
        },
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.isTrialing).toBe(true);
    expect(result.current.trialDaysRemaining).toBe(0);

    globalThis.Date = OriginalDate;
  });

  it("should have null trialDaysRemaining when not trialing", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: {
          slug: "pro",
          name: "Pro",
          priceMonthly: "149.00",
          features: [],
        },
        subscription: { status: "active", trialEndsAt: null },
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.isTrialing).toBe(false);
    expect(result.current.trialDaysRemaining).toBeNull();
  });

  // --- Error handling ---

  it("should set error and default to basic plan on HTTP error", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 500,
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe("HTTP 500");
    // Should fallback to basic plan
    expect(result.current.plan?.slug).toBe("basic");
    expect(result.current.isBasicPlan).toBe(true);
  });

  it("should set error and default to basic plan on network failure", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe("Failed to fetch");
    expect(result.current.plan?.slug).toBe("basic");
  });

  it("should set generic error for non-Error thrown values", async () => {
    mockFetch.mockRejectedValueOnce("something bad");

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe("Nie udalo sie pobrac planu");
    expect(result.current.plan?.slug).toBe("basic");
  });

  // --- Edge cases ---

  it("should call fetch with correct URL and cache option", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ plan: null, subscription: null }),
    });

    renderHook(() => useSubscription());

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith("/api/subscriptions/current", {
        cache: "no-store",
      });
    });
  });

  it("should handle plan with missing features array", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: {
          slug: "pro",
          name: "Pro",
          priceMonthly: "149.00",
          // features omitted
        },
        subscription: { status: "active" },
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.plan?.features).toEqual([]);
  });

  it("should handle subscription without trialEndsAt", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: {
          slug: "basic",
          name: "Basic",
          priceMonthly: "49.00",
          features: [],
        },
        subscription: { status: "active" },
      }),
    });

    const { result } = renderHook(() => useSubscription());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.trialEndsAt).toBeNull();
    expect(result.current.isTrialing).toBe(false);
  });

  // --- Plan efektywny (effectivePlanSlug z /api/subscriptions/current) ---

  const proResponse = (extra: Record<string, unknown>) => ({
    ok: true,
    json: async () => ({
      plan: { slug: "pro", name: "Pro", priceMonthly: "149.00", features: [] },
      subscription: { status: "trialing", trialEndsAt: "2026-02-20T12:00:00Z" },
      ...extra,
    }),
  });

  it("zapisany plan Pro, plan efektywny Basic (trial po terminie) -> isProPlan false", async () => {
    mockFetch.mockResolvedValueOnce(proResponse({ effectivePlanSlug: "basic" }));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.plan?.slug).toBe("pro");
    expect(result.current.isProPlan).toBe(false);
    expect(result.current.isBasicPlan).toBe(true);
  });

  it("plan efektywny Pro -> isProPlan true", async () => {
    mockFetch.mockResolvedValueOnce(proResponse({ effectivePlanSlug: "pro" }));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.isProPlan).toBe(true);
    expect(result.current.isBasicPlan).toBe(false);
  });

  it.each([
    ["brak pola", {}],
    ["null", { effectivePlanSlug: null }],
    ["nieznana wartosc", { effectivePlanSlug: "enterprise" }],
    ["wielkie litery", { effectivePlanSlug: "PRO" }],
  ])("effectivePlanSlug: %s -> Basic (fail-closed)", async (_label, extra) => {
    mockFetch.mockResolvedValueOnce(proResponse(extra));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.isProPlan).toBe(false);
    expect(result.current.isBasicPlan).toBe(true);
  });

  // --- Dostęp do AI (aiAvailable z /api/subscriptions/current) ---

  it("na starcie aiAvailable false", () => {
    mockFetch.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSubscription());
    expect(result.current.aiAvailable).toBe(false);
  });

  it("aiAvailable true z serwera -> true, niezależnie od planu", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        plan: { slug: "basic", name: "Basic", priceMonthly: "49.00", features: [] },
        subscription: { status: "trialing", trialEndsAt: null },
        effectivePlanSlug: "basic",
        aiAvailable: true,
      }),
    });
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiAvailable).toBe(true);
    expect(result.current.isProPlan).toBe(false);
  });

  it("plan efektywny Pro, aiAvailable false -> false", async () => {
    mockFetch.mockResolvedValueOnce(proResponse({ effectivePlanSlug: "pro", aiAvailable: false }));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.isProPlan).toBe(true);
    expect(result.current.aiAvailable).toBe(false);
  });

  it.each([
    ["brak pola", {}],
    ["null", { aiAvailable: null }],
    ["napis", { aiAvailable: "true" }],
    ["liczba", { aiAvailable: 1 }],
  ])("aiAvailable: %s -> false (fail-closed)", async (_label, extra) => {
    mockFetch.mockResolvedValueOnce(proResponse({ effectivePlanSlug: "pro", ...extra }));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiAvailable).toBe(false);
  });

  it("błąd HTTP -> aiAvailable false", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiAvailable).toBe(false);
  });

  it("błąd sieci -> aiAvailable false", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Failed to fetch"));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiAvailable).toBe(false);
  });

  it("niepoprawny JSON -> aiAvailable false", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    });
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiAvailable).toBe(false);
    expect(result.current.aiTier).toBe("none");
  });

  // --- Poziom AI (aiTier z /api/subscriptions/current) ---

  it("na starcie aiTier none", () => {
    mockFetch.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSubscription());
    expect(result.current.aiTier).toBe("none");
  });

  it.each([
    ["cheap", "basic"],
    ["full", "pro"],
  ] as const)("aiTier %s z serwera -> %s (przy aiAvailable true)", async (tier, slug) => {
    mockFetch.mockResolvedValueOnce(
      proResponse({ effectivePlanSlug: slug, aiAvailable: true, aiTier: tier }),
    );
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiTier).toBe(tier);
  });

  it.each([
    ["brak pola aiTier", { aiAvailable: true }],
    ["aiTier spoza typu", { aiAvailable: true, aiTier: "pro" }],
    ["aiTier z wielkiej litery", { aiAvailable: true, aiTier: "Full" }],
    ["aiTier full przy aiAvailable false", { aiAvailable: false, aiTier: "full" }],
    ["aiTier cheap bez aiAvailable", { aiTier: "cheap" }],
  ])("%s -> none (fail-closed)", async (_label, extra) => {
    mockFetch.mockResolvedValueOnce(proResponse({ effectivePlanSlug: "pro", ...extra }));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiTier).toBe("none");
  });

  it("błąd HTTP -> aiTier none", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.aiTier).toBe("none");
  });

  // --- Pełny dostęp (access.mode z /api/subscriptions/current) ---

  it("na starcie fullAccess false", () => {
    mockFetch.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSubscription());
    expect(result.current.fullAccess).toBe(false);
  });

  it("access.mode full -> fullAccess true (także przy aiTier none)", async () => {
    mockFetch.mockResolvedValueOnce(
      proResponse({ aiAvailable: false, access: { state: "active", mode: "full", planSlug: "basic", until: null } }),
    );
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.fullAccess).toBe(true);
    expect(result.current.aiTier).toBe("none");
  });

  it.each([
    ["read_only", { access: { state: "expired", mode: "read_only", planSlug: "basic", until: null } }],
    ["brak pola access", {}],
    ["access null", { access: null }],
    ["access napis", { access: "full" }],
    ["mode z wielkiej litery", { access: { mode: "Full" } }],
  ])("%s -> fullAccess false", async (_label, extra) => {
    mockFetch.mockResolvedValueOnce(proResponse(extra));
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.fullAccess).toBe(false);
  });

  it("błąd HTTP -> fullAccess false", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 });
    const { result } = renderHook(() => useSubscription());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.fullAccess).toBe(false);
  });
});
