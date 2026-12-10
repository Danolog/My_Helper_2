/**
 * `useSubscription`: zakres planu (`planScope`) i limit osób (`employeeLimit`)
 * bierze z serwera (`GET /api/subscriptions/current`), nie liczy ich sam.
 * Brak pola, inna wartość albo błąd odczytu = Basic z limitem (fail-closed).
 */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSubscription } from "@/hooks/use-subscription";

const mockFetch = vi.fn();

function respond(body: Record<string, unknown>) {
  mockFetch.mockResolvedValueOnce({ ok: true, json: async () => body });
}

async function load() {
  const { result } = renderHook(() => useSubscription());
  await waitFor(() => expect(result.current.loading).toBe(false));
  return result.current;
}

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useSubscription — planScope i employeeLimit", () => {
  it("pro bez limitu z serwera", async () => {
    respond({ plan: null, planScope: "pro", employeeLimit: null });
    const s = await load();
    expect(s.planScope).toBe("pro");
    expect(s.employeeLimit).toBeNull();
  });

  it("basic z limitem 2 z serwera", async () => {
    respond({ plan: null, planScope: "basic", employeeLimit: 2 });
    const s = await load();
    expect(s.planScope).toBe("basic");
    expect(s.employeeLimit).toBe(2);
  });

  it("brak pól (starszy serwer) → basic, limit 2", async () => {
    respond({ plan: null });
    const s = await load();
    expect(s.planScope).toBe("basic");
    expect(s.employeeLimit).toBe(2);
  });

  it.each([["PRO"], ["enterprise"], [1], [true]])("planScope %j → basic", async (value) => {
    respond({ plan: null, planScope: value, employeeLimit: null });
    const s = await load();
    expect(s.planScope).toBe("basic");
    expect(s.employeeLimit).toBe(2);
  });

  it("sprzeczność: basic z limitem null → limit 2 (fail-closed)", async () => {
    respond({ plan: null, planScope: "basic", employeeLimit: null });
    expect((await load()).employeeLimit).toBe(2);
  });

  it.each([["2"], [-1], [1.5], [Number.NaN]])("niepoprawny limit %j przy basic → 2", async (value) => {
    respond({ plan: null, planScope: "basic", employeeLimit: value });
    expect((await load()).employeeLimit).toBe(2);
  });

  it("błąd HTTP → basic, limit 2", async () => {
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    const s = await load();
    expect(s.error).toBe("HTTP 500");
    expect(s.planScope).toBe("basic");
    expect(s.employeeLimit).toBe(2);
  });

  it("w trakcie ładowania → basic, limit 2", () => {
    mockFetch.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useSubscription());
    expect(result.current.planScope).toBe("basic");
    expect(result.current.employeeLimit).toBe(2);
  });
});
