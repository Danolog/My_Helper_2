/**
 * Wypisanie linkiem (token we fragmencie, wzór `/zdjecie`):
 * - strona `/wypisz`: metadane stałe, noindex, dynamiczna;
 * - komponent `UnsubscribeLinkPage`: token z fragmentu, od razu usuwany z adresu
 *   (history.replaceState), wysyłany wyłącznie w treści POST; otwarcie (`action: open`)
 *   niczego nie wycofuje, wycofuje dopiero przycisk (`{ token }`); zgoda już wycofana:
 *   od razu tekst po wypisaniu; zły token bez danych; limit; błąd bez szczegółów;
 * - stary link `/wypisz/<token>`: przekierowanie na `/wypisz#<token>` bez odczytu bazy.
 * Trasę POST sprawdza consents-link-routes.test.ts.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: m.fetch }));

const { default: UnsubscribePage, metadata, dynamic } = await import("@/app/wypisz/page");
const { GET: legacyGET } = await import("@/app/wypisz/[token]/route");
const { UnsubscribeLinkPage } = await import("@/components/consents/unsubscribe-link-page");

const TOKEN = "A".repeat(43);

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function bodies(): Array<Record<string, unknown>> {
  return m.fetch.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

function legacy(token: string) {
  return legacyGET(new Request(`http://localhost/wypisz/${token}`), { params: Promise.resolve({ token }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", `/wypisz#${TOKEN}`);
  vi.spyOn(window.history, "replaceState");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("UnsubscribeLinkPage (/wypisz#<token>)", () => {
  it("aktywna zgoda: adres czyszczony, stan przez POST open, przycisk z nazwą salonu; nic nie wycofuje", async () => {
    m.fetch.mockResolvedValue(json({ success: true, data: { status: "active", salonName: "Salon Ania" } }));
    render(<UnsubscribeLinkPage />);
    expect(await screen.findByRole("button", { name: "Wypisz mnie" })).toBeTruthy();
    expect(window.history.replaceState).toHaveBeenCalledWith(null, "", "/wypisz");
    expect(window.location.hash).toBe("");
    expect(m.fetch).toHaveBeenCalledTimes(1);
    expect(m.fetch.mock.calls[0]![0]).toBe("/api/consents/unsubscribe");
    expect(bodies()).toEqual([{ action: "open", token: TOKEN }]);
    expect(screen.getByTestId("unsubscribe-action").textContent).toContain("Salon Ania");
    expect(screen.queryByRole("heading", { name: "Wypisano." })).toBeNull();
  });

  it("kliknięcie: wypisanie POST-em z samym tokenem w treści, potem tekst trasy", async () => {
    m.fetch
      .mockResolvedValueOnce(json({ success: true, data: { status: "active", salonName: "Salon Ania" } }))
      .mockResolvedValueOnce(
        json({ success: true, heading: "Wypisano.", message: "Nie dostaniesz już wiadomości o wolnych terminach od Salon Ania." })
      );
    render(<UnsubscribeLinkPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Wypisz mnie" }));
    expect((await screen.findByTestId("unsubscribe-action-message")).textContent).toBe(
      "Nie dostaniesz już wiadomości o wolnych terminach od Salon Ania."
    );
    expect(bodies()).toEqual([{ action: "open", token: TOKEN }, { token: TOKEN }]);
  });

  it("zgoda już wycofana → od razu „Wypisano.” i tekst z nazwą salonu, bez przycisku", async () => {
    m.fetch.mockResolvedValue(json({ success: true, data: { status: "withdrawn", salonName: "Salon Ania" } }));
    render(<UnsubscribeLinkPage />);
    expect(await screen.findByRole("heading", { name: "Wypisano." })).toBeTruthy();
    expect(screen.getByTestId("unsubscribe-message").textContent).toBe(
      "Nie dostaniesz już wiadomości o wolnych terminach od Salon Ania."
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([["#krotki"], [""], [`#${TOKEN}x`]])("zły albo pusty fragment %j → tekst bez nazwy salonu, żadnego żądania", async (hash) => {
    window.history.replaceState(null, "", `/wypisz${hash}`);
    render(<UnsubscribeLinkPage />);
    expect((await screen.findByTestId("unsubscribe-message")).textContent).toContain("Ten link wypisania nie działa");
    expect(screen.getByRole("heading", { name: "Wypisanie" })).toBeTruthy();
    expect(m.fetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("nieznany token (404) → jeden tekst bez nazwy salonu", async () => {
    m.fetch.mockResolvedValue(json({ success: false, error: "x" }, 404));
    render(<UnsubscribeLinkPage />);
    expect((await screen.findByTestId("unsubscribe-message")).textContent).toBe(
      "Ten link wypisania nie działa. Sprawdź, czy skopiowano go w całości."
    );
  });

  it("limit (429) → tekst limitu z trasy", async () => {
    m.fetch.mockResolvedValue(json({ success: false, error: "Za dużo prób w krótkim czasie. Spróbuj ponownie za minutę." }, 429));
    render(<UnsubscribeLinkPage />);
    expect((await screen.findByTestId("unsubscribe-message")).textContent).toContain("Za dużo prób");
  });

  it.each([
    ["500", () => Promise.resolve(json({ success: false, error: "connection lost" }, 500))],
    ["sieć", () => Promise.reject(new Error("offline"))],
    ["odpowiedź bez JSON", () => Promise.resolve(new Response("<html>", { status: 502 }))],
  ])("błąd (%s) → prośba o ponowienie, bez szczegółów", async (_l, respond) => {
    m.fetch.mockImplementation(respond);
    render(<UnsubscribeLinkPage />);
    const text = (await screen.findByTestId("unsubscribe-message")).textContent;
    expect(text).toContain("Spróbuj ponownie");
    expect(text).not.toContain("connection lost");
  });
});

describe("strona /wypisz", () => {
  it("dynamiczna, noindex, metadane bez nazwy salonu; renderuje komponent kliencki", () => {
    expect(dynamic).toBe("force-dynamic");
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(JSON.stringify(metadata)).not.toMatch(/Salon/);
    expect(UnsubscribePage().type).toBe(UnsubscribeLinkPage);
  });
});

describe("stary link /wypisz/<token>", () => {
  it("poprawny token → 307 na /wypisz#<token> (adres względny), bez cache i referera", async () => {
    const res = await legacy(TOKEN);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`/wypisz#${TOKEN}`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it.each([["krotki"], [`${TOKEN}x`], ["%3Cscript%3E"]])("token o złym kształcie %j → /wypisz bez fragmentu", async (token) => {
    const res = await legacy(token);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("/wypisz");
  });
});
