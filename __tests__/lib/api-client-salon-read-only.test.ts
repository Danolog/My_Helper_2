/**
 * `mutationFetch` a odmowa 403 SALON_READ_ONLY (panel tylko do odczytu, D2):
 * komunikat serwera trafia do toastu (stały id — jeden toast naraz),
 * a wołający dalej czyta treść odpowiedzi.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mutationFetch } from "@/lib/api-client";
import { SALON_READ_ONLY_CODE } from "@/lib/salon-read-only";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

const MESSAGE = "Okres próbny zakończony – panel w trybie tylko do odczytu. Twoje dane są bezpieczne.";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  toastError.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("mutationFetch — 403 SALON_READ_ONLY", () => {
  it("pokazuje komunikat serwera w toaście; wołający nadal czyta treść", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { success: false, code: SALON_READ_ONLY_CODE, error: MESSAGE }));

    const res = await mutationFetch("/api/appointments", { method: "POST" });

    expect(toastError).toHaveBeenCalledWith(MESSAGE, { id: SALON_READ_ONLY_CODE });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: SALON_READ_ONLY_CODE, error: MESSAGE });
  });

  it("inna odmowa 403 (np. brak uprawnień) → bez toastu", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(403, { success: false, error: "Brak uprawnień" }));

    await mutationFetch("/api/services", { method: "POST" });

    expect(toastError).not.toHaveBeenCalled();
  });

  it("403 z treścią nie-JSON → bez toastu i bez wyjątku", async () => {
    fetchMock.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));

    const res = await mutationFetch("/api/services", { method: "DELETE" });

    expect(res.status).toBe(403);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("sukces 201 → bez toastu", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(201, { success: true }));

    await mutationFetch("/api/appointments", { method: "POST" });

    expect(toastError).not.toHaveBeenCalled();
  });
});
