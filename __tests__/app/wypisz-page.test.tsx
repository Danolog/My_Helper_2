/**
 * Strona `/wypisz/<token>`: otwarcie (GET) niczego nie zmienia — pokazuje nazwę
 * salonu i przycisk; wycofanie wyłącznie przez `POST /api/consents/unsubscribe`
 * (test trasy: consents-link-routes.test.ts). Zgoda już wycofana: od razu tekst
 * po wypisaniu. Zły token bez danych; limit zapytań; błąd bez szczegółów.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  check: vi.fn(),
  withdraw: vi.fn(),
  limit: vi.fn(async (_ip: string) => ({ success: true })),
}));

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers({ "x-forwarded-for": "203.0.113.5" })) }));
vi.mock("@/lib/consents/registry", () => ({ checkUnsubscribeToken: h.check, withdrawByUnsubscribeToken: h.withdraw }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: h.limit }) }));
vi.mock("@/lib/trusted-proxies", () => ({ resolveClientIp: () => "203.0.113.5" }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const { default: UnsubscribePage, metadata, dynamic } = await import("@/app/wypisz/[token]/page");

const TOKEN = "A".repeat(43);

async function open(token = TOKEN) {
  render(await UnsubscribePage({ params: Promise.resolve({ token }) }));
}

beforeEach(() => {
  h.check.mockReset();
  h.withdraw.mockReset();
  h.limit.mockReset();
  h.limit.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe("/wypisz/[token]", () => {
  it("aktywna zgoda → przycisk „Wypisz mnie” z nazwą salonu; GET niczego nie wycofuje", async () => {
    h.check.mockResolvedValue({ status: "active", purpose: "okienka", salonName: "Salon Ania" });
    await open();
    expect(screen.getByRole("button", { name: "Wypisz mnie" })).toBeTruthy();
    expect(screen.getByTestId("unsubscribe-action").textContent).toContain("Salon Ania");
    expect(h.check).toHaveBeenCalledWith(TOKEN);
    expect(h.withdraw).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Wypisano." })).toBeNull();
  });

  it("dwa otwarcia z rzędu → dalej przycisk, bez wycofania", async () => {
    h.check.mockResolvedValue({ status: "active", purpose: "okienka", salonName: "Salon Ania" });
    await open();
    cleanup();
    await open();
    expect(screen.getByRole("button", { name: "Wypisz mnie" })).toBeTruthy();
    expect(h.withdraw).not.toHaveBeenCalled();
  });

  it("zgoda już wycofana → od razu „Wypisano.” i tekst z nazwą salonu, bez przycisku", async () => {
    h.check.mockResolvedValue({ status: "withdrawn", purpose: "okienka", salonName: "Salon Ania" });
    await open();
    expect(screen.getByRole("heading", { name: "Wypisano." })).toBeTruthy();
    expect(screen.getByTestId("unsubscribe-message").textContent).toBe(
      "Nie dostaniesz już wiadomości o wolnych terminach od Salon Ania."
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("zły albo nieznany token → jeden tekst bez nazwy salonu i bez przycisku", async () => {
    h.check.mockResolvedValue({ status: "invalid" });
    await open("x");
    expect(screen.getByTestId("unsubscribe-message").textContent).toContain("Ten link wypisania nie działa");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("limit przekroczony → komunikat limitu, bez odczytu", async () => {
    h.limit.mockResolvedValue({ success: false });
    await open();
    expect(screen.getByTestId("unsubscribe-message").textContent).toContain("Za dużo prób");
    expect(h.check).not.toHaveBeenCalled();
  });

  it("błąd bazy → prośba o ponowienie, bez szczegółów", async () => {
    h.check.mockRejectedValue(new Error("connection lost"));
    await open();
    const text = screen.getByTestId("unsubscribe-message").textContent;
    expect(text).toContain("Spróbuj ponownie");
    expect(text).not.toContain("connection lost");
  });

  it("strona dynamiczna, noindex, metadane bez nazwy salonu", () => {
    expect(dynamic).toBe("force-dynamic");
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(JSON.stringify(metadata)).not.toMatch(/Salon/);
  });
});
