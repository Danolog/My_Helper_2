/**
 * Ekran 4 kreatora 4.0 — „Gotowe” (`WizardReadyScreen`, spec 1.1 sekcja 3,
 * aneks A 4.1–4.8, G1–G4).
 *
 * - link z końcówki salonu (`GET /api/salons/mine`) i adresu publicznego
 *   (`NEXT_PUBLIC_APP_URL`); brak adresu → `PUBLIC_LINK_UNAVAILABLE_MESSAGE`;
 * - Z3: „Kopiuj link” główny („Skopiowano ✓” przez 2 s), „Udostępnij” tylko
 *   z `navigator.share`, „Pobierz kod QR”, podgląd w nowej karcie;
 * - instrukcje IG i FB z `SOCIAL_GUIDES` (jedna kopia kroków) i Google;
 * - ostrzeżenie 4.8 po pominięciu godzin, link importu tylko z flagą;
 * - „Przejdź do panelu” z ciasteczkiem pominięcia.
 */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SOCIAL_GUIDES } from "@/components/dashboard/booking-link-guides";
import { downloadBookingLinkQrPng } from "@/components/dashboard/booking-link-qr";
import { ClientImportFlagProvider } from "@/components/dashboard/client-import-flag-provider";
import { COPIED_FEEDBACK_MS, WizardReadyScreen } from "@/components/onboarding/wizard-ready-screen";
import { exitWizardToPanel } from "@/lib/onboarding/wizard-client";
import { READY_SCREEN_COPY as COPY } from "@/lib/onboarding/wizard-copy";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE } from "@/lib/public-app-origin";

vi.mock("@/components/dashboard/booking-link-qr", () => ({ downloadBookingLinkQrPng: vi.fn() }));
vi.mock("@/lib/onboarding/wizard-client", () => ({ exitWizardToPanel: vi.fn() }));
const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/onboarding/track-event", () => ({ trackOnboardingEvent: track }));

const APP_ORIGIN = "https://app.example.com";
const SLUG = "studio-anny";
const URL_ = `${APP_ORIGIN}/s/${SLUG}`;
const fetchMock = vi.fn();
const onSetHours = vi.fn();

function stubSalon(salon: Record<string, unknown> | null, status = 200) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url !== "/api/salons/mine") throw new Error(`nieoczekiwany adres: ${url}`);
    const body = status === 200 ? { success: true, salon } : { success: false, error: "x" };
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  });
}

async function setup({
  hoursSkipped = false,
  clientImport = false,
}: { hoursSkipped?: boolean; clientImport?: boolean } = {}) {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  render(
    <ClientImportFlagProvider enabled={clientImport}>
      <WizardReadyScreen hoursSkipped={hoursSkipped} onSetHours={onSetHours} />
    </ClientImportFlagProvider>
  );
  await screen.findByRole("heading", { level: 2 });
  return user;
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP_ORIGIN);
  fetchMock.mockReset();
  stubSalon({ id: "salon-1", slug: SLUG, industryType: "nails" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Reflect.deleteProperty(navigator, "share");
});

describe("wejście", () => {
  it("ładowanie: tekst dla czytnika, tytuł od razu", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<WizardReadyScreen hoursSkipped={false} onSetHours={onSetHours} />);
    expect(screen.getByRole("heading", { level: 1, name: COPY.title })).toBeInTheDocument();
    expect(screen.getByText(COPY.loading)).toHaveClass("sr-only");
  });

  it.each([401, 500])("błąd odczytu salonu (%s): komunikat i ponowienie", async (status) => {
    stubSalon(null, status);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<WizardReadyScreen hoursSkipped={false} onSetHours={onSetHours} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.loadError);

    stubSalon({ slug: SLUG, industryType: "nails" });
    await user.click(screen.getByRole("button", { name: COPY.retry }));
    expect(await screen.findByLabelText(COPY.linkLabel)).toHaveValue(URL_);
  });

  it("salon: null (konto bez salonu): komunikat błędu", async () => {
    stubSalon(null);
    render(<WizardReadyScreen hoursSkipped={false} onSetHours={onSetHours} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.loadError);
  });
});

describe("link (4.1–4.4)", () => {
  it("tytuł, podtytuł i krótki adres z domeny NEXT_PUBLIC_APP_URL w polu tylko do odczytu", async () => {
    await setup();
    expect(screen.getByText(COPY.subtitle("nails"))).toBeInTheDocument();
    const field = screen.getByLabelText(COPY.linkLabel);
    expect(field).toHaveValue(URL_);
    expect(field).toHaveAttribute("readonly");
  });

  it("„Kopiuj link”: schowek dostaje link, przycisk „Skopiowano ✓” przez 2 s (aria-live)", async () => {
    const user = await setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const copy = screen.getByRole("button", { name: COPY.copy });
    expect(copy).toHaveAttribute("aria-live", "polite");
    await user.click(copy);
    expect(writeText).toHaveBeenCalledWith(URL_);
    expect(screen.getByRole("button", { name: COPY.copied })).toBeInTheDocument();

    // Licznik powrotu etykiety startuje w efekcie po renderze „Skopiowano ✓”.
    // Pod obciążeniem efekt może ruszyć dopiero po przesunięciu zegara, więc
    // przesuwamy go asynchronicznie w act i czekamy dłużej niż COPIED_FEEDBACK_MS
    // (zegar płynie też realnie: shouldAdvanceTime).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COPIED_FEEDBACK_MS + 50);
    });
    await waitFor(
      () => expect(screen.getByRole("button", { name: COPY.copy })).toBeInTheDocument(),
      { timeout: COPIED_FEEDBACK_MS + 1500 }
    );
    expect(COPIED_FEEDBACK_MS).toBe(2000);
  });

  it("schowek niedostępny: podpowiedź ręcznego kopiowania", async () => {
    const user = await setup();
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(screen.getByRole("button", { name: COPY.copy }));
    expect(await screen.findByText(COPY.copyFailed)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: COPY.copy })).toBeInTheDocument();
  });

  it("bez navigator.share: brak „Udostępnij”, „Pobierz kod QR” na całą szerokość", async () => {
    await setup();
    expect(screen.queryByRole("button", { name: COPY.share })).toBeNull();
    expect(screen.getByRole("button", { name: COPY.downloadQr })).toHaveClass("col-span-2");
  });

  it("z navigator.share: „Udostępnij” otwiera systemowe okno z linkiem; zamknięcie okna bez błędu", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("closed", "AbortError"));
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const user = await setup();
    await user.click(screen.getByRole("button", { name: COPY.share }));
    expect(share).toHaveBeenCalledWith({ url: URL_ });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("„Pobierz kod QR”: PNG z tym samym linkiem i końcówką w nazwie pliku", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: COPY.downloadQr }));
    expect(downloadBookingLinkQrPng).toHaveBeenCalledWith(URL_, SLUG);
  });

  it("„Zobacz, co widzi klientka ↗”: nowa karta, bez dostępu do okna kreatora", async () => {
    await setup();
    const link = screen.getByRole("link", { name: COPY.preview("nails") });
    expect(link).toHaveAttribute("href", URL_);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveTextContent("↗");
  });

  it("brak adresu publicznego: komunikat zamiast linku i przycisków", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    await setup();
    expect(screen.getByTestId("wizard-ready-no-link")).toHaveTextContent(PUBLIC_LINK_UNAVAILABLE_MESSAGE);
    expect(screen.queryByLabelText(COPY.linkLabel)).toBeNull();
    expect(screen.queryByRole("button", { name: COPY.copy })).toBeNull();
  });

  it("salon bez końcówki adresu: ten sam komunikat", async () => {
    stubSalon({ slug: null, industryType: null });
    await setup();
    expect(screen.getByTestId("wizard-ready-no-link")).toHaveTextContent(PUBLIC_LINK_UNAVAILABLE_MESSAGE);
  });
});

describe("instrukcje (4.5, 4.6, G1–G4)", () => {
  it("nagłówek i trzy rozwijane instrukcje; Google otwarta, kroki IG i FB z SOCIAL_GUIDES", async () => {
    await setup();
    expect(screen.getByRole("heading", { level: 2, name: COPY.guidesTitle("nails") })).toBeInTheDocument();

    const instagram = screen.getByTestId("wizard-ready-guide-instagram");
    const facebook = screen.getByTestId("wizard-ready-guide-facebook");
    const google = screen.getByTestId("wizard-ready-guide-google");
    expect(instagram).not.toHaveAttribute("open");
    expect(google).toHaveAttribute("open");
    expect(within(instagram).getByText(COPY.instagramTitle)).toBeInTheDocument();
    expect(within(facebook).getByText(COPY.facebookTitle)).toBeInTheDocument();
    expect(within(google).getByText(COPY.googleTitle)).toBeInTheDocument();

    const [ig, fb] = SOCIAL_GUIDES;
    expect(within(instagram).getAllByRole("listitem", { hidden: true }).map((li) => li.textContent)).toEqual([...ig.steps]);
    expect(within(facebook).getAllByRole("listitem", { hidden: true }).map((li) => li.textContent)).toEqual([...fb.steps]);
    expect(within(google).getAllByRole("listitem").map((li) => li.textContent)).toEqual([...COPY.googleSteps("nails")]);
    expect(within(google).getByText(COPY.googleNoProfile)).toBeInTheDocument();
  });

  it("zdanie końcowe 4.7", async () => {
    await setup();
    expect(screen.getByText(COPY.closing("nails"))).toBeInTheDocument();
  });

  it("Barber: „klienci” w podtytule, nagłówku, podglądzie i zdaniu końcowym", async () => {
    stubSalon({ slug: SLUG, industryType: "barbershop" });
    await setup();
    expect(screen.getByText(COPY.subtitle("barbershop"))).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: COPY.guidesTitle("barbershop") })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: COPY.preview("barbershop") })).toBeInTheDocument();
    expect(screen.getByText(COPY.closing("barbershop"))).toBeInTheDocument();
  });
});

describe("godziny pominięte (4.8) i import", () => {
  it("pominięte: ostrzeżenie nad linkiem, „Ustaw godziny” wraca na ekran 2", async () => {
    const user = await setup({ hoursSkipped: true });
    const banner = screen.getByTestId("wizard-ready-hours-skipped");
    expect(banner).toHaveTextContent(COPY.hoursSkipped("nails"));
    expect(
      banner.compareDocumentPosition(screen.getByLabelText(COPY.linkLabel)) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await user.click(within(banner).getByRole("button", { name: COPY.setHours }));
    expect(onSetHours).toHaveBeenCalledTimes(1);
  });

  it("zapisane: bez ostrzeżenia", async () => {
    await setup();
    expect(screen.queryByTestId("wizard-ready-hours-skipped")).toBeNull();
  });

  it("import klientek wyłączony: bez linku", async () => {
    await setup();
    expect(screen.queryByRole("link", { name: COPY.importClients("nails") })).toBeNull();
  });

  it("import klientek włączony: link do /dashboard/clients/import", async () => {
    await setup({ clientImport: true });
    expect(screen.getByRole("link", { name: COPY.importClients("nails") })).toHaveAttribute(
      "href",
      "/dashboard/clients/import"
    );
  });
});

describe("wyjście", () => {
  it("„Przejdź do panelu” (drugorzędny, w stopce): ciasteczko pominięcia i „Dziś”", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: COPY.goToPanel }));
    await waitFor(() => expect(exitWizardToPanel).toHaveBeenCalledTimes(1));
  });
});

describe("zdarzenia pomiaru (spec 7.3)", () => {
  it("skopiowanie linku → link_copied; nieudane kopiowanie → bez zdarzenia", async () => {
    const user = await setup();
    const writeText = vi.fn().mockRejectedValueOnce(new Error("denied")).mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    await user.click(screen.getByRole("button", { name: COPY.copy }));
    await screen.findByText(COPY.copyFailed);
    expect(track).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: COPY.copy }));
    await screen.findByRole("button", { name: COPY.copied });
    expect(track).toHaveBeenCalledWith({ name: "link_copied" });
  });

  it("udostępnienie → link_shared; zamknięcie okna bez udostępnienia → bez zdarzenia", async () => {
    const share = vi.fn().mockRejectedValueOnce(new DOMException("closed", "AbortError")).mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, "share", { value: share, configurable: true });
    const user = await setup();

    await user.click(screen.getByRole("button", { name: COPY.share }));
    expect(track).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: COPY.share }));
    await waitFor(() => expect(track).toHaveBeenCalledWith({ name: "link_shared" }));
  });

  it("pobranie kodu QR → qr_downloaded, bez linku i końcówki w zdarzeniu", async () => {
    const user = await setup();
    await user.click(screen.getByRole("button", { name: COPY.downloadQr }));
    expect(track).toHaveBeenCalledWith({ name: "qr_downloaded" });
    expect(JSON.stringify(track.mock.calls)).not.toContain(SLUG);
  });
});
