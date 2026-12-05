import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportInviteKit } from "@/app/dashboard/clients/import/_components/ImportInviteKit";
import {
  INVITE_COPY_ERROR_TEXT,
  INVITE_INTRO_PAGE,
  INVITE_INTRO_RESULT,
  INVITE_LOAD_ERROR_TEXT,
  INVITE_NO_SLUG_TEXT,
  INVITE_READ_ONLY_MESSAGE,
  INVITE_WEEK_STEPS,
  PRIVACY_SENTENCE_INTRO,
  inviteCardText,
  invitePostText,
  privacySentenceText,
} from "@/lib/client-import/invite-texts";
import { logger } from "@/lib/logger";
import { PUBLIC_LINK_UNAVAILABLE_MESSAGE } from "@/lib/public-app-origin";
import { ONLINE_BOOKING_UNAVAILABLE_MESSAGE } from "@/lib/salon-read-only";
import { salonShortUrl } from "@/lib/salon-slug";
import { INVITE_CARD_PDF_ERROR, INVITE_CARD_PDF_HINT, INVITE_CARD_PDF_LABEL } from "@/lib/client-import/invite-texts";

/**
 * Sekcja „Zaproś klientki” (spec PR-8 v2, 2.1, 3.1, 6.2): link i kod QR,
 * teksty A, B, D do skopiowania, stany bez sluga, tylko do odczytu i błędu.
 * Atrapy: fetch, schowek, useSubscription, sonner, logger, qrcode-generator.
 */

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const subscription = { readOnly: false, loading: false };
vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => ({ readOnly: subscription.readOnly, loading: subscription.loading }),
}));

/** Generator kartek PDF ładowany dynamicznie po kliknięciu — tu atrapa (sam generator: invite-card-pdf.test.ts). */
const downloadInviteCardsPdf = vi.fn();
vi.mock("@/lib/client-import/invite-card-pdf", () => ({
  downloadInviteCardsPdf: (...args: unknown[]) => downloadInviteCardsPdf(...args),
}));

const addDataSpy = vi.fn();
vi.mock("qrcode-generator", () => ({
  default: vi.fn(() => ({
    addData: addDataSpy,
    make: vi.fn(),
    getModuleCount: () => 21,
    isDark: (row: number, col: number) => (row + col) % 2 === 0,
  })),
}));

const SLUG = "salon-anna";
const SALON_MINE = "/api/salons/mine";

const fetchMock = vi.fn();
const writeText = vi.fn();

function salonReply(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 500, json: async () => body } as unknown as Response;
}

function stubSalon(slug: string | null) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === SALON_MINE) return salonReply({ success: true, salon: { id: "salon-1", slug } });
    throw new Error(`nieoczekiwany adres: ${url}`);
  });
}

/** Adres publiczny ze zmiennej — inny niż adres strony testowej (localhost w happy-dom). */
const APP_ORIGIN = "https://app.example.com";
const origin = () => APP_ORIGIN;
const link = () => salonShortUrl(origin(), SLUG);

/** Kliknięcia linków (Otwórz, pobranie pliku) bez nawigacji w happy-dom. */
const preventNavigation = (e: Event) => {
  if ((e.target as Element | null)?.closest?.("a")) e.preventDefault();
};

beforeEach(() => {
  subscription.readOnly = false;
  subscription.loading = false;
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP_ORIGIN);
  fetchMock.mockReset();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  addDataSpy.mockReset();
  downloadInviteCardsPdf.mockReset();
  downloadInviteCardsPdf.mockResolvedValue(true);
  vi.mocked(toast.success).mockReset();
  vi.mocked(toast.error).mockReset();
  for (const fn of Object.values(logger)) vi.mocked(fn as () => void).mockReset();
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  document.addEventListener("click", preventNavigation, true);
});

afterEach(() => {
  document.removeEventListener("click", preventNavigation, true);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function renderKit(variant: "result" | "page" = "result") {
  const view = render(<ImportInviteKit variant={variant} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  return view;
}

async function renderReady(variant: "result" | "page" = "result") {
  stubSalon(SLUG);
  const view = await renderKit(variant);
  await screen.findByTestId("import-invite-link");
  return view;
}

describe("ImportInviteKit — link, kod QR i bloki", () => {
  it("P8-2: kod QR i pole linku mają dokładnie krótki adres salonu, bez znaczników", async () => {
    await renderReady();
    expect(screen.getByTestId("import-invite-link")).toHaveValue(link());
    expect(screen.getByLabelText("Link do wizytówki")).toHaveValue(link());
    expect(addDataSpy).toHaveBeenCalled();
    for (const [text] of addDataSpy.mock.calls) {
      expect(text).toBe(link());
      expect(text).not.toMatch(/[?#]/);
    }
    expect(screen.getByTestId("booking-link-qr-preview")).toHaveAttribute("aria-label", `Kod QR z linkiem ${link()}`);
    expect(screen.getByTestId("import-invite-open")).toHaveAttribute("href", link());
    expect(screen.getByTestId("import-invite-open")).toHaveAttribute("target", "_blank");
    expect(screen.getByTestId("import-invite-open")).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("PR-8c: link, kod QR, A, B i D biorą domenę ze zmiennej, nie z adresu strony", async () => {
    await renderReady();
    expect(window.location.origin).not.toBe(APP_ORIGIN);
    const prefix = `${APP_ORIGIN}/`;
    expect(screen.getByTestId("import-invite-link")).toHaveValue(`${APP_ORIGIN}/s/${SLUG}`);
    expect(screen.getByTestId("import-invite-open").getAttribute("href")!.startsWith(prefix)).toBe(true);
    expect(addDataSpy.mock.calls.every(([text]) => String(text).startsWith(prefix))).toBe(true);
    for (const id of ["import-invite-post", "import-invite-card", "import-invite-privacy"]) {
      const value = (screen.getByTestId(id) as HTMLTextAreaElement).value;
      expect(value).toContain(prefix);
      expect(value).not.toContain(window.location.origin);
    }
  });

  it("U-3: slug z 50 znaków — pole nie poszerza strony, A i B mają cały link", async () => {
    const longSlug = `salon-${"a".repeat(44)}`;
    expect(longSlug).toHaveLength(50);
    stubSalon(longSlug);
    await renderKit();
    const field = await screen.findByTestId("import-invite-link");
    const longLink = salonShortUrl(APP_ORIGIN, longSlug);
    expect(field).toHaveValue(longLink);
    expect(field).toHaveClass("w-full", "min-w-0");
    expect(screen.getByTestId("import-invite-post")).toHaveValue(invitePostText(longLink));
    expect(screen.getByTestId("import-invite-card")).toHaveValue(inviteCardText(longLink));
    expect((screen.getByTestId("import-invite-post") as HTMLTextAreaElement).value).toContain(longLink);
    expect((screen.getByTestId("import-invite-card") as HTMLTextAreaElement).value).toContain(longLink);
  });

  it("P8-13: podgląd kodu QR ma białe tło (także w ciemnym motywie)", async () => {
    await renderReady();
    expect(screen.getByTestId("booking-link-qr-preview")).toHaveClass("bg-white");
  });

  it("teksty A, B i D w polach tylko do odczytu, z etykietą równą tytułowi bloku", async () => {
    await renderReady();
    const fields = [
      ["import-invite-post", invitePostText(link()), "Post na Facebooka i Instagrama"],
      ["import-invite-card", inviteCardText(link()), "Kartka przy lustrze albo w recepcji"],
      ["import-invite-privacy", privacySentenceText(origin()), "Zdanie do Twojej klauzuli RODO"],
    ] as const;
    for (const [id, text, title] of fields) {
      const field = screen.getByTestId(id);
      expect(field.tagName).toBe("TEXTAREA");
      expect(field).toHaveValue(text);
      expect(field).toHaveAttribute("readonly");
      expect(field).not.toBeDisabled();
      expect(field).toHaveAttribute("aria-label", title);
      expect(field).toHaveClass("text-base", "resize-none");
      expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    }
    expect(screen.getByText(PRIVACY_SENTENCE_INTRO)).toBeInTheDocument();
  });

  it("lista tygodnia przeprowadzki: cztery punkty z dniami", async () => {
    await renderReady();
    const items = within(screen.getByTestId("import-invite-week")).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([...INVITE_WEEK_STEPS]);
  });

  it("P8-5: ekran nie renderuje tekstu C", async () => {
    await renderReady();
    const section = screen.getByTestId("import-invite");
    expect(section.textContent).not.toContain("Zapisy na wizyty są teraz pod linkiem");
    expect(section.textContent).not.toContain("Dzień dobry, tu");
    for (const field of section.querySelectorAll("textarea")) {
      expect(field.value).not.toContain("Dzień dobry, tu");
    }
  });

  it("wszystkie przyciski i link w sekcji mają co najmniej 44 px wysokości (min-h-11)", async () => {
    await renderReady();
    for (const id of [
      "import-invite-copy-link",
      "import-invite-open",
      "import-invite-copy-post",
      "import-invite-copy-card",
      "import-invite-copy-privacy",
      "booking-link-qr-png",
      "booking-link-qr-svg",
      "import-invite-card-pdf",
    ]) {
      expect(screen.getByTestId(id)).toHaveClass("min-h-11");
    }
  });

  it("wariant result: nagłówek „Teraz zaproś klientki” i wstęp o kartotece", async () => {
    await renderReady("result");
    expect(screen.getByRole("heading", { name: "Teraz zaproś klientki" })).toBeInTheDocument();
    expect(screen.getByText(INVITE_INTRO_RESULT)).toBeInTheDocument();
    expect(screen.queryByText(INVITE_INTRO_PAGE)).not.toBeInTheDocument();
  });

  it("wariant page: wstęp bez zdania o kartotece", async () => {
    await renderReady("page");
    expect(screen.getByText(INVITE_INTRO_PAGE)).toBeInTheDocument();
    expect(screen.queryByText(INVITE_INTRO_RESULT)).not.toBeInTheDocument();
    expect(screen.getByTestId("import-invite").textContent).not.toContain("Klientki są już w kartotece");
    expect(INVITE_INTRO_PAGE).toContain("Nie wysyłamy klientkom zaproszeń w Twoim imieniu");
  });

  it("kolejność bloków: link, kod QR, post, kartka, zdanie RODO, tydzień", async () => {
    await renderReady();
    const order = [
      "import-invite-link",
      "booking-link-qr",
      "import-invite-post",
      "import-invite-card",
      "import-invite-privacy",
      "import-invite-week",
    ].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

describe("ImportInviteKit — kopiowanie", () => {
  it("P8-3: każdy przycisk kopiuje dokładnie swój tekst; przycisk pokazuje „Skopiowano”", async () => {
    await renderReady();
    const cases = [
      ["import-invite-copy-link", link()],
      ["import-invite-copy-post", invitePostText(link())],
      ["import-invite-copy-card", inviteCardText(link())],
      ["import-invite-copy-privacy", privacySentenceText(origin())],
    ] as const;
    for (const [id, text] of cases) {
      fireEvent.click(screen.getByTestId(id));
      await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(text));
      await waitFor(() => expect(screen.getByTestId(id)).toHaveTextContent("Skopiowano"));
      expect(text).not.toMatch(/[[\]]/);
    }
    expect(writeText).toHaveBeenCalledTimes(4);
    expect(toast.success).toHaveBeenCalledWith("Skopiowano");
  });

  it("„Skopiowano” znika po 2 s", async () => {
    await renderReady();
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(screen.getByTestId("import-invite-copy-post"));
    });
    expect(screen.getByTestId("import-invite-copy-post")).toHaveTextContent("Skopiowano");
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("import-invite-copy-post")).toHaveTextContent("Kopiuj post");
  });

  it("P8-9: błąd schowka — toast i zaznaczony cały tekst w polu danego bloku", async () => {
    await renderReady();
    writeText.mockRejectedValue(new Error("denied"));
    for (const [button, field] of [
      ["import-invite-copy-post", "import-invite-post"],
      ["import-invite-copy-card", "import-invite-card"],
      ["import-invite-copy-privacy", "import-invite-privacy"],
      ["import-invite-copy-link", "import-invite-link"],
    ] as const) {
      vi.mocked(toast.error).mockClear();
      fireEvent.click(screen.getByTestId(button));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(INVITE_COPY_ERROR_TEXT));
      const el = screen.getByTestId(field) as HTMLTextAreaElement | HTMLInputElement;
      expect(el.selectionStart).toBe(0);
      expect(el.selectionEnd).toBe(el.value.length);
      expect(screen.getByTestId(button)).not.toHaveTextContent("Skopiowano");
    }
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("P8-6: poza useSubscription tylko GET /api/salons/mine; kliknięcia nic nie wysyłają i nie logują", async () => {
    URL.createObjectURL = vi.fn(() => "blob:qr");
    URL.revokeObjectURL = vi.fn();
    await renderReady();
    expect(writeText).not.toHaveBeenCalled();
    const calls = () =>
      fetchMock.mock.calls.map(([url, init]) => [String(url), (init as RequestInit | undefined)?.method ?? "GET"]);
    expect(calls()).toEqual([[SALON_MINE, "GET"]]);

    for (const id of [
      "import-invite-copy-link",
      "import-invite-open",
      "import-invite-copy-post",
      "import-invite-copy-card",
      "import-invite-copy-privacy",
      "booking-link-qr-png",
      "booking-link-qr-svg",
      "import-invite-card-pdf",
    ]) {
      fireEvent.click(screen.getByTestId(id));
    }
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(downloadInviteCardsPdf).toHaveBeenCalledTimes(1));
    expect(calls()).toEqual([[SALON_MINE, "GET"]]);
    for (const fn of Object.values(logger)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("ImportInviteKit — stany bez linku", () => {
  function expectNoLinkBlocks() {
    for (const id of [
      "import-invite-link",
      "booking-link-qr",
      "import-invite-post",
      "import-invite-card",
      "import-invite-copy-post",
      "import-invite-copy-card",
      "import-invite-card-pdf",
    ]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
    expect(screen.getByTestId("import-invite-privacy")).toHaveValue(privacySentenceText(origin()));
  }

  it("P8-7: salon bez sluga — tekst o braku adresu i link do ustawień, blok D zostaje", async () => {
    stubSalon(null);
    await renderKit();
    expect(await screen.findByTestId("import-invite-no-slug")).toHaveTextContent(INVITE_NO_SLUG_TEXT);
    const setSlug = screen.getByRole("link", { name: "Ustaw adres wizytówki" });
    expect(setSlug).toHaveAttribute("href", "/dashboard/settings/booking-link");
    expect(setSlug).toHaveClass("min-h-11");
    expectNoLinkBlocks();
  });

  it("P8-8: tryb tylko do odczytu — komunikat dla właścicielki, bloki 2–4 ukryte, D zostaje", async () => {
    subscription.readOnly = true;
    stubSalon(SLUG);
    await renderKit();
    expect(await screen.findByTestId("import-invite-read-only")).toHaveTextContent(INVITE_READ_ONLY_MESSAGE);
    expect(screen.queryByText(ONLINE_BOOKING_UNAVAILABLE_MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-invite-no-slug")).not.toBeInTheDocument();
    expectNoLinkBlocks();
  });

  it.each([
    ["błąd sieci", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["success: false", async () => salonReply({ success: false, error: "x" }, false)],
    ["200 bez salonu", async () => salonReply({ success: true, salon: null })],
  ])("P8-10: %s — komunikat błędu, bez QR i bez A/B, D zostaje", async (_name, reply) => {
    fetchMock.mockImplementation(reply);
    await renderKit();
    expect(await screen.findByTestId("import-invite-load-error")).toHaveTextContent(INVITE_LOAD_ERROR_TEXT);
    expectNoLinkBlocks();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("P8-10: przerwanie przy odmontowaniu nie pokazuje toastu ani błędu", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        })
    );
    const { unmount } = await renderKit();
    expect(signal).toBeDefined();
    unmount();
    expect(signal!.aborted).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(toast.error).not.toHaveBeenCalled();
    for (const fn of Object.values(logger)) expect(fn).not.toHaveBeenCalled();
  });
});

describe("ImportInviteKit — brak adresu publicznego (PR-8c)", () => {
  const happyDom = () => (window as unknown as { happyDOM: { setURL(url: string): void } }).happyDOM;
  let pageUrl = "";

  beforeEach(() => {
    pageUrl = window.location.href;
  });

  afterEach(() => {
    if (window.location.href !== pageUrl) happyDom().setURL(pageUrl);
  });

  function expectNoPublicLink() {
    for (const id of [
      "import-invite-link",
      "import-invite-open",
      "booking-link-qr",
      "import-invite-post",
      "import-invite-card",
      "import-invite-privacy",
      "import-invite-copy-link",
      "import-invite-copy-post",
      "import-invite-copy-card",
      "import-invite-copy-privacy",
      "import-invite-card-pdf",
    ]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
  }

  it.each([
    ["pusta zmienna", "", null],
    ["nie adres", "not-a-url", null],
    ["http poza localhost", "http://app.example.com", null],
    ["localhost przy stronie nielokalnej", "http://localhost:3000", "https://salon.example.com/dashboard/clients/import"],
  ])("%s: komunikat zamiast linku, QR, A, B i D; jedno zapytanie", async (_name, value, page) => {
    if (page) happyDom().setURL(page);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", value);
    stubSalon(SLUG);
    await renderKit();
    const message = await screen.findByTestId("import-invite-no-origin");
    expect(message).toHaveTextContent(PUBLIC_LINK_UNAVAILABLE_MESSAGE);
    expect(message).toHaveAttribute("role", "status");
    expectNoPublicLink();
    expect(screen.getByTestId("import-invite").textContent).not.toContain("localhost");
    expect(screen.getByTestId("import-invite-week")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("tryb tylko do odczytu ma pierwszeństwo przed brakiem adresu", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    subscription.readOnly = true;
    stubSalon(SLUG);
    await renderKit();
    expect(await screen.findByTestId("import-invite-read-only")).toBeInTheDocument();
    expect(screen.queryByTestId("import-invite-no-origin")).not.toBeInTheDocument();
  });

  it("plan w trakcie ładowania: komunikat o braku adresu się nie pokazuje, po załadowaniu tak", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    subscription.loading = true;
    stubSalon(SLUG);
    const view = await renderKit();
    await waitFor(() => expect(screen.getByTestId("import-invite")).toHaveAttribute("aria-busy", "false"));
    expect(screen.queryByTestId("import-invite-no-origin")).not.toBeInTheDocument();
    subscription.loading = false;
    view.rerender(<ImportInviteKit variant="result" />);
    expect(await screen.findByTestId("import-invite-no-origin")).toBeInTheDocument();
  });

  it("salon bez sluga ma pierwszeństwo przed brakiem adresu", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    stubSalon(null);
    await renderKit();
    expect(await screen.findByTestId("import-invite-no-slug")).toBeInTheDocument();
    expect(screen.queryByTestId("import-invite-no-origin")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-invite-privacy")).not.toBeInTheDocument();
  });

  it("błąd ładowania ma pierwszeństwo przed brakiem adresu", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    fetchMock.mockImplementation(async () => salonReply({ success: false }, false));
    await renderKit();
    expect(await screen.findByTestId("import-invite-load-error")).toBeInTheDocument();
    expect(screen.queryByTestId("import-invite-no-origin")).not.toBeInTheDocument();
  });
});

describe("ImportInviteKit — stan planu jeszcze się ładuje (U-1)", () => {
  it("loading: true — bez linku, kodu QR, A, B i D, mimo gotowego sluga", async () => {
    subscription.loading = true;
    stubSalon(SLUG);
    await renderKit();
    await waitFor(() => expect(screen.getByTestId("import-invite")).toHaveAttribute("aria-busy", "false"));
    for (const id of [
      "import-invite-link",
      "booking-link-qr",
      "import-invite-post",
      "import-invite-card",
      "import-invite-privacy",
    ]) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
    expect(addDataSpy).not.toHaveBeenCalled();
  });
});

describe("ImportInviteKit — kartki do druku (PDF, PR-8b)", () => {
  it("przycisk w bloku kartki, z dopiskiem o czterech kartkach A4; generator dostaje tylko adres i slug", async () => {
    await renderReady();
    const button = screen.getByTestId("import-invite-card-pdf");
    expect(button).toHaveTextContent(INVITE_CARD_PDF_LABEL);
    expect(INVITE_CARD_PDF_LABEL).toBe("Pobierz kartki do druku (PDF)");
    expect(screen.getByText(INVITE_CARD_PDF_HINT)).toBeInTheDocument();
    expect(
      screen.getByTestId("import-invite-card").compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      button.compareDocumentPosition(screen.getByTestId("import-invite-privacy")) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(downloadInviteCardsPdf).toHaveBeenCalledWith({ url: link(), slug: SLUG }));
    expect(String(downloadInviteCardsPdf.mock.calls[0]![0].url)).not.toMatch(/[?#]/);
  });

  it("w trakcie przygotowania przycisk jest zablokowany; drugie kliknięcie nie robi drugiego pliku", async () => {
    let finish: (value: boolean) => void = () => {};
    downloadInviteCardsPdf.mockImplementation(() => new Promise<boolean>((resolve) => (finish = resolve)));
    await renderReady();
    const button = screen.getByTestId("import-invite-card-pdf");
    fireEvent.click(button);
    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    await act(async () => finish(true));
    await waitFor(() => expect(button).toBeEnabled());
    expect(downloadInviteCardsPdf).toHaveBeenCalledTimes(1);
  });

  it("nie udało się wczytać generatora: toast z błędem, przycisk znów aktywny", async () => {
    downloadInviteCardsPdf.mockRejectedValue(new Error("chunk load failed"));
    await renderReady();
    const button = screen.getByTestId("import-invite-card-pdf");
    fireEvent.click(button);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(INVITE_CARD_PDF_ERROR));
    await waitFor(() => expect(button).toBeEnabled());
  });

  it("brak adresu publicznego: przycisku PDF nie ma", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    stubSalon(SLUG);
    await renderKit();
    await screen.findByTestId("import-invite-no-origin");
    expect(screen.queryByTestId("import-invite-card-pdf")).not.toBeInTheDocument();
    expect(screen.queryByText(INVITE_CARD_PDF_HINT)).not.toBeInTheDocument();
  });

  it("tryb tylko do odczytu: przycisku PDF nie ma (jak pobierania kodu QR)", async () => {
    subscription.readOnly = true;
    stubSalon(SLUG);
    await renderKit();
    await screen.findByTestId("import-invite-read-only");
    expect(screen.queryByTestId("import-invite-card-pdf")).not.toBeInTheDocument();
    expect(screen.queryByTestId("booking-link-qr-png")).not.toBeInTheDocument();
  });

  it("salon bez sluga: przycisku PDF nie ma", async () => {
    stubSalon(null);
    await renderKit();
    await screen.findByTestId("import-invite-no-slug");
    expect(screen.queryByTestId("import-invite-card-pdf")).not.toBeInTheDocument();
  });
});
