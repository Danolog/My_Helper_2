/**
 * Sekcja „Zgody” w karcie klienta: opis drogi potwierdzenia zgody gościa.
 * Link potwierdzenia idzie wyłącznie SMS-em na numer klienta i nie jest
 * pokazywany w panelu; bez niego zgoda wygasa, a na prośbę klienta personel
 * zapisuje ją sam, ze swoim kontem jako autorem.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientConsentRegistry } from "@/components/clients/client-consent-registry";

vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const PENDING = {
  id: "c1",
  purpose: "okienka",
  channel: "sms",
  source: "rezerwacja",
  contentVersion: "okienka.zgoda.v1",
  grantedAt: new Date().toISOString(),
  confirmedAt: null,
  confirmedVia: null,
  withdrawnAt: null,
  withdrawnSource: null,
};

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function respond(status: number, body: unknown) {
  fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

describe("ClientConsentRegistry — opis potwierdzenia", () => {
  it("lista wczytana → opis: aktywna dopiero po linku z SMS-a, wygasa, zapis personelu na prośbę klienta", async () => {
    respond(200, { success: true, data: [PENDING], salonName: "Salon Ania" });
    render(<ClientConsentRegistry clientId="client-1" />);

    const help = await screen.findByTestId("consent-confirmation-help");
    expect(help).toHaveTextContent("linkiem z SMS-a");
    expect(help).toHaveTextContent("wygasa po 30 dniach");
    expect(help).toHaveTextContent("Zapisz zgodę na prośbę klienta");
    expect(help).toHaveTextContent("Twoje konto jako autora");
    // Przycisk, do którego odsyła opis, jest w sekcji (brak aktywnej zgody).
    expect(screen.getByTestId("consent-grant-open-okienka")).toHaveTextContent("Zapisz zgodę na prośbę klienta");
    // Panel nie pokazuje żadnego linku potwierdzenia.
    expect(document.body.innerHTML).not.toContain("/potwierdz/");
  });

  it("błąd wczytania → bez opisu, komunikat błędu", async () => {
    respond(500, { success: false });
    render(<ClientConsentRegistry clientId="client-1" />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(screen.queryByTestId("consent-confirmation-help")).toBeNull();
  });

  it("flaga wyłączona (404) → sekcja niewidoczna", async () => {
    respond(404, { success: false });
    const { container } = render(<ClientConsentRegistry clientId="client-1" />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await vi.waitFor(() => expect(container.querySelector("[data-testid='client-consent-registry']")).toBeNull());
  });
});
