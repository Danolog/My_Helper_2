/**
 * Strona `/potwierdz/<token>`: otwarcie (GET) niczego nie potwierdza — przycisk
 * dla zgody czekającej; stany końcowe od razu jako tekst; bez danych klienta.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  check: vi.fn(),
  confirm: vi.fn(),
  limit: vi.fn(async (_ip: string) => ({ success: true })),
}));

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/consents/registry", () => ({ checkConfirmToken: h.check, confirmByToken: h.confirm }));
vi.mock("@/lib/rate-limit", () => ({ createRateLimit: () => ({ checkAsync: h.limit }) }));
vi.mock("@/lib/trusted-proxies", () => ({ resolveClientIp: () => "203.0.113.5" }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const { default: ConfirmPage, metadata, dynamic } = await import("@/app/potwierdz/[token]/page");
const T = await import("@/lib/consents/texts");

const TOKEN = "A".repeat(43);

async function open(token = TOKEN) {
  render(await ConfirmPage({ params: Promise.resolve({ token }) }));
}

beforeEach(() => {
  h.check.mockReset();
  h.confirm.mockReset();
  h.limit.mockResolvedValue({ success: true });
});
afterEach(cleanup);

describe("/potwierdz/[token]", () => {
  it("czekająca zgoda → przycisk z nazwą salonu; GET niczego nie potwierdza", async () => {
    h.check.mockResolvedValue({ status: "pending", salonName: "Salon Ania" });
    await open();
    expect(screen.getByRole("button", { name: T.CONFIRM_BUTTON_TEXT })).toBeTruthy();
    expect(screen.getByTestId("confirm-action").textContent).toContain("Salon Ania");
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it.each([
    ["confirmed", T.confirmedText("Salon Ania")],
    ["withdrawn", T.CONFIRM_WITHDRAWN_TEXT],
    ["expired", T.CONFIRM_EXPIRED_TEXT],
  ])("%s → tekst bez przycisku", async (status, text) => {
    h.check.mockResolvedValue({ status, salonName: "Salon Ania" });
    await open();
    expect(screen.getByTestId("confirm-message").textContent).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("zły token → jeden tekst bez nazwy salonu", async () => {
    h.check.mockResolvedValue({ status: "invalid" });
    await open("x");
    expect(screen.getByTestId("confirm-message").textContent).toBe(T.CONFIRM_INVALID_TEXT);
  });

  it("limit przekroczony → bez odczytu", async () => {
    h.limit.mockResolvedValue({ success: false });
    await open();
    expect(screen.getByTestId("confirm-message").textContent).toContain("Za dużo prób");
    expect(h.check).not.toHaveBeenCalled();
  });

  it("błąd bazy → bez szczegółów", async () => {
    h.check.mockRejectedValue(new Error("connection lost"));
    await open();
    expect(screen.getByTestId("confirm-message").textContent).not.toContain("connection lost");
  });

  it("strona dynamiczna, noindex, metadane bez nazwy salonu", () => {
    expect(dynamic).toBe("force-dynamic");
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(JSON.stringify(metadata)).not.toMatch(/Salon/);
  });
});
