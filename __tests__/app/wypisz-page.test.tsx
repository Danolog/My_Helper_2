/**
 * Strona `/wypisz/<token>`: wypisanie od razu przy otwarciu, bez logowania;
 * ten sam tekst przy ponownym otwarciu; zły token bez danych; limit zapytań;
 * błąd bez szczegółów. Logikę wycofania sprawdza consents-registry.test.ts.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  withdraw: vi.fn(),
  limit: vi.fn(async (_ip: string) => ({ success: true })),
}));

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers({ "x-forwarded-for": "203.0.113.5" })) }));
vi.mock("@/lib/consents/registry", () => ({ withdrawByUnsubscribeToken: h.withdraw }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: h.limit }) }));
vi.mock("@/lib/trusted-proxies", () => ({ resolveClientIp: () => "203.0.113.5" }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { default: UnsubscribePage, metadata, dynamic } = await import("@/app/wypisz/[token]/page");

const TOKEN = "A".repeat(43);

async function open(token = TOKEN) {
  render(await UnsubscribePage({ params: Promise.resolve({ token }) }));
  return screen.getByTestId("unsubscribe-message").textContent;
}

beforeEach(() => {
  h.withdraw.mockReset();
  h.limit.mockReset();
  h.limit.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe("/wypisz/[token]", () => {
  it("ważny token → „Wypisano.” i tekst z nazwą salonu", async () => {
    h.withdraw.mockResolvedValue({ status: "withdrawn", purpose: "okienka", salonName: "Salon Ania" });
    const text = await open();
    expect(screen.getByRole("heading", { name: "Wypisano." })).toBeTruthy();
    expect(text).toBe("Nie dostaniesz już wiadomości o wolnych terminach od Salon Ania.");
    expect(h.withdraw).toHaveBeenCalledWith(TOKEN);
  });

  it("zły albo nieznany token → jeden tekst bez nazwy salonu", async () => {
    h.withdraw.mockResolvedValue({ status: "invalid" });
    const text = await open("x");
    expect(text).toContain("Ten link wypisania nie działa");
    expect(screen.queryByRole("heading", { name: "Wypisano." })).toBeNull();
  });

  it("limit przekroczony → komunikat limitu, bez wycofania", async () => {
    h.limit.mockResolvedValue({ success: false });
    const text = await open();
    expect(text).toContain("Za dużo prób");
    expect(h.withdraw).not.toHaveBeenCalled();
  });

  it("błąd bazy → prośba o ponowienie, bez szczegółów", async () => {
    h.withdraw.mockRejectedValue(new Error("connection lost"));
    const text = await open();
    expect(text).toContain("Spróbuj ponownie");
    expect(text).not.toContain("connection lost");
  });

  it("strona dynamiczna, noindex, metadane bez nazwy salonu", () => {
    expect(dynamic).toBe("force-dynamic");
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(JSON.stringify(metadata)).not.toMatch(/Salon/);
  });
});
