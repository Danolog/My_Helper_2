/**
 * Strona `/zdjecie#<token>` po stronie przeglądarki (autopilot A4b): token z fragmentu, od razu
 * usuwany z adresu (history.replaceState), wysyłany wyłącznie w treści POST; nic nie dzieje się
 * bez kliknięcia; pola zgody bez zaznaczenia z góry; „social” i „galeria” tylko ze zgodą „karta”.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: m.fetch }));

import { PhotoConsentLinkPage } from "@/components/visit-photos/photo-consent-link-page";

const TOKEN = "A".repeat(43);
const CONTACT = "e-mail: kontakt@salon.pl, tel. 500 600 700";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Odpowiedzi tras: akcja z treści POST → odpowiedź; miniatura zawsze jako obraz. */
function routeWith(responses: Record<string, Response | (() => Response)>) {
  m.fetch.mockImplementation(async (url: string, init: RequestInit) => {
    if (url === "/api/visit-photos/link/photo") return new Response(new Blob([new Uint8Array([1])]), { status: 200 });
    const { action } = JSON.parse(String(init.body)) as { action: string };
    const r = responses[action];
    return typeof r === "function" ? r() : (r ?? json({ success: false }, 500));
  });
}

function bodies(): Array<Record<string, unknown>> {
  return m.fetch.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, "", `/zdjecie#${TOKEN}`);
  vi.spyOn(window.history, "replaceState");
  URL.createObjectURL = vi.fn(() => "blob:zdjecie");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("PhotoConsentLinkPage", () => {
  it("token z fragmentu: adres czyszczony, stan przez POST z tokenem w treści", async () => {
    routeWith({ open: json({ success: true, data: { status: "pending", salonName: "Salon Ania", salonContact: CONTACT } }) });
    render(<PhotoConsentLinkPage />);
    await screen.findByTestId("photo-decision");
    expect(window.history.replaceState).toHaveBeenCalledWith(null, "", "/zdjecie");
    expect(window.location.hash).toBe("");
    expect(m.fetch.mock.calls[0]![0]).toBe("/api/visit-photos/link");
    expect(bodies()[0]).toEqual({ action: "open", token: TOKEN });
    expect(await screen.findByTestId("photo-preview")).toHaveAttribute("src", "blob:zdjecie");
    expect(screen.getByTestId("photo-processing-info")).toHaveTextContent("Administratorem Twoich danych");
    expect(screen.getByTestId("photo-processing-info")).toHaveTextContent(`Kontakt z salonem: ${CONTACT}.`);
    expect(screen.getByRole("link", { name: "/privacy" })).toHaveAttribute("href", "/privacy");
  });

  it("decyzja bez kontaktu do salonu: komunikat zamiast pól (informacja art. 13 bez kontaktu)", async () => {
    routeWith({ open: json({ success: true, data: { status: "pending", salonName: "Salon Ania" } }) });
    render(<PhotoConsentLinkPage />);
    expect(await screen.findByTestId("photo-message")).toBeInTheDocument();
    expect(screen.queryByTestId("photo-decision")).not.toBeInTheDocument();
  });

  it("wycofanie bez kontaktu do salonu: formularz działa, kontakt przez MyHelper (art. 7 ust. 3)", async () => {
    routeWith({
      open: json({ success: true, data: { status: "active", salonName: "Salon Ania", salonContact: null, preview: false } }),
      withdraw: json({ success: true, data: { status: "withdrawn", salonName: "Salon Ania" } }),
    });
    render(<PhotoConsentLinkPage />);
    await screen.findByTestId("photo-withdraw");
    expect(screen.getByTestId("photo-processing-info")).toHaveTextContent(
      "Kontakt z salonem: przez MyHelper: napisz na kontakt@nordsignal.cc, a przekażemy Twoją wiadomość salonowi."
    );
    fireEvent.click(screen.getByTestId("photo-withdraw-submit"));
    expect(await screen.findByText("Zgoda wycofana. Zdjęcie zostało usunięte.")).toBeInTheDocument();
    expect(bodies().at(-1)).toEqual({ action: "withdraw", token: TOKEN });
  });

  it("zły fragment: komunikat, żadnego żądania", async () => {
    window.history.replaceState(null, "", "/zdjecie#krotki");
    render(<PhotoConsentLinkPage />);
    expect(await screen.findByTestId("photo-message")).toHaveTextContent("Ten link nie działa");
    expect(m.fetch).not.toHaveBeenCalled();
  });

  it("pola: nic zaznaczone z góry; social i galeria dopiero z kartą; odznaczenie karty czyści zależne", async () => {
    routeWith({ open: json({ success: true, data: { status: "pending", salonName: "Salon Ania", salonContact: CONTACT } }) });
    render(<PhotoConsentLinkPage />);
    const card = (await screen.findByTestId("photo-consent-zdjecie_karta")) as HTMLInputElement;
    const social = screen.getByTestId("photo-consent-zdjecie_social") as HTMLInputElement;
    expect(card.checked).toBe(false);
    expect(social.checked).toBe(false);
    expect(social).toBeDisabled();
    expect(screen.getByTestId("photo-decision-submit")).toHaveTextContent("Nie zgadzam się, usuń zdjęcie");
    fireEvent.click(card);
    expect(social).not.toBeDisabled();
    fireEvent.click(social);
    expect(social.checked).toBe(true);
    fireEvent.click(card);
    expect(social.checked).toBe(false);
    expect(social).toBeDisabled();
  });

  it("decyzja po kliknięciu: wybrane zakresy, potem trwały link wycofania", async () => {
    const url = `http://localhost:3000/zdjecie#${"B".repeat(43)}`;
    routeWith({
      open: json({ success: true, data: { status: "pending", salonName: "Salon Ania", salonContact: CONTACT } }),
      decide: json({ success: true, data: { status: "decided", photoDeleted: false, withdrawalUrl: url, withdrawalEmailed: true } }),
    });
    render(<PhotoConsentLinkPage />);
    fireEvent.click(await screen.findByTestId("photo-consent-zdjecie_karta"));
    fireEvent.click(screen.getByTestId("photo-consent-zdjecie_galeria"));
    expect(bodies().some((b) => b.action === "decide")).toBe(false);
    fireEvent.click(screen.getByTestId("photo-decision-submit"));
    expect(await screen.findByTestId("photo-withdrawal-url")).toHaveTextContent(url);
    expect(screen.getByTestId("photo-decided")).toHaveTextContent("wysłaliśmy go też e-mailem");
    expect(bodies().find((b) => b.action === "decide")).toEqual({
      action: "decide",
      token: TOKEN,
      granted: ["zdjecie_karta", "zdjecie_galeria"],
    });
  });

  it("błąd zapisu: komunikat z trasy, formularz zostaje", async () => {
    routeWith({
      open: json({ success: true, data: { status: "pending", salonName: "Salon Ania", salonContact: CONTACT } }),
      decide: json({ success: false, error: "Ten link wygasł." }, 410),
    });
    render(<PhotoConsentLinkPage />);
    fireEvent.click(await screen.findByTestId("photo-decision-submit"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ten link wygasł.");
  });

  it("trwały link wycofania: jeden przycisk, wycofanie po kliknięciu", async () => {
    routeWith({
      open: json({ success: true, data: { status: "active", salonName: "Salon Ania", salonContact: CONTACT } }),
      withdraw: json({ success: true, data: { status: "withdrawn", salonName: "Salon Ania" } }),
    });
    render(<PhotoConsentLinkPage />);
    expect(await screen.findByTestId("photo-withdraw")).toHaveTextContent("usuwa całe zdjęcie");
    fireEvent.click(screen.getByTestId("photo-withdraw-submit"));
    await waitFor(() => expect(screen.getByTestId("photo-message")).toHaveTextContent("Zgoda wycofana"));
    expect(bodies().find((b) => b.action === "withdraw")).toEqual({ action: "withdraw", token: TOKEN });
  });

  it("link wycofania bez podglądu (funkcja wyłączona): przycisk wycofania, bez miniatury i bez komunikatu o błędzie", async () => {
    routeWith({
      open: json({ success: true, data: { status: "active", salonName: "Salon Ania", salonContact: CONTACT, preview: false } }),
      withdraw: json({ success: true, data: { status: "withdrawn", salonName: "Salon Ania" } }),
    });
    render(<PhotoConsentLinkPage />);
    expect(await screen.findByTestId("photo-withdraw")).toHaveTextContent("usuwa całe zdjęcie");
    expect(screen.queryByTestId("photo-preview")).toBeNull();
    expect(screen.queryByText("Nie udało się wczytać zdjęcia.")).toBeNull();
    expect(m.fetch.mock.calls.some(([url]) => url === "/api/visit-photos/link/photo")).toBe(false);
    fireEvent.click(screen.getByTestId("photo-withdraw-submit"));
    await waitFor(() => expect(screen.getByTestId("photo-message")).toHaveTextContent("Zgoda wycofana"));
    expect(screen.getByTestId("photo-message")).toHaveAttribute("role", "status");
  });

  it("strona otwarta przez 404 trasy (np. link decyzji przy wyłączonej funkcji): komunikat bez formularza", async () => {
    routeWith({ open: json({ success: false, error: "Ten link nie działa." }, 404) });
    render(<PhotoConsentLinkPage />);
    expect(await screen.findByTestId("photo-message")).toHaveTextContent("Ten link nie działa.");
    expect(screen.queryByTestId("photo-decision")).toBeNull();
    expect(screen.queryByTestId("photo-withdraw")).toBeNull();
  });

  it.each([
    ["expired", "wygasł"],
    ["withdrawn", "już wycofana"],
    ["invalid", "nie działa"],
  ])("stan %s: komunikat bez formularza", async (status, text) => {
    routeWith({ open: json({ success: true, data: { status } }) });
    render(<PhotoConsentLinkPage />);
    expect(await screen.findByTestId("photo-message")).toHaveTextContent(text);
    expect(screen.queryByTestId("photo-decision")).toBeNull();
  });
});
