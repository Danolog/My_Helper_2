/**
 * Karta pulpitu „SMS do wysłania”:
 * - tryb SMS „off” (info null) → nic się nie renderuje i nie ma zapytania o listę;
 * - tryb „phone” → licznik i wiersze: imię, godzina (Warszawa), link sms: z treścią
 *   przypomnienia, „Kopiuj treść”, jedno zdanie o nadawcy nad listą;
 * - „Wysłane” → POST z nagłówkiem CSRF, wiersz znika, licznik maleje;
 *   409/404 → wiersz też znika; 500 → wiersz zostaje, toast błędu;
 * - błąd listy → komunikat; pusta lista → tekst „nie ma przypomnień”;
 * - teksty nie mówią, że wysyła MyHelper;
 * - cisza nocna (21–8 czasu salonu) → podpowiedź: wieczorem (21–24) o tym, że
 *   lista o północy przełączy się na kolejny dzień, w nocy (0–8) „po 8:00”.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DashboardSmsOutbox,
  SMS_OUTBOX_TEXTS,
  isQuietHours,
  quietHoursHint,
  parseSmsOutboxResponse,
} from "@/components/dashboard/dashboard-sms-outbox";

const h = vi.hoisted(() => ({
  info: null as null | {
    smsMode: "phone";
    salonName: string | null;
    salonSlug: string | null;
    restrictToEmployeeId: string | null;
  },
}));

vi.mock("@/hooks/use-sms-mode", () => ({ useSmsMode: () => ({ info: h.info, loading: false }) }));
vi.mock("@/hooks/use-tab-sync", () => ({ useTabSync: () => ({ notifyChange: vi.fn() }) }));
vi.mock("sonner", () => ({
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }),
}));

const PHONE_INFO = { smsMode: "phone" as const, salonName: "Salon Ewa", salonSlug: "salon-ewa", restrictToEmployeeId: null };
const ROW_A = { id: "11111111-1111-4111-8111-111111111111", startTime: "2026-12-03T09:00:00.000Z", clientName: "Anna", phone: "+48000600701" };
const ROW_B = { id: "22222222-2222-4222-8222-222222222222", startTime: "2026-12-03T13:30:00.000Z", clientName: null, phone: "+48000600702" };

const fetchMock = vi.fn();

function json(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
}

function outbox(rows: unknown[]) {
  return json(200, { success: true, data: { day: "2026-12-03", appointments: rows } });
}

/** Lista z GET, a POST „Wysłane” z podanym statusem. */
function api(rows: unknown[], postStatus = 200) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (url === "/api/sms-outbox") return outbox(rows);
    if (init?.method === "POST") return json(postStatus, { success: postStatus === 200 });
    throw new Error(`nieoczekiwany adres: ${url}`);
  });
}

async function renderCard() {
  render(<DashboardSmsOutbox />);
  await act(async () => {});
}

beforeEach(() => {
  h.info = PHONE_INFO;
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  document.cookie = "csrf-token=tok-123";
  vi.useFakeTimers({ toFake: ["Date"] });
  // 2 grudnia 2026, 15:00 w Warszawie — poza ciszą nocną.
  vi.setSystemTime(new Date("2026-12-02T14:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("DashboardSmsOutbox", () => {
  it("tryb off: nic się nie renderuje i nie ma zapytania o listę", async () => {
    h.info = null;
    const { container } = render(<DashboardSmsOutbox />);
    await act(async () => {});
    expect(container).toBeEmptyDOMElement();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tryb phone: licznik, wiersze z godziną i linkiem sms: z treścią przypomnienia", async () => {
    api([ROW_A, ROW_B]);
    await renderCard();

    expect(screen.getByTestId("sms-outbox-count")).toHaveTextContent("2");
    const rows = screen.getAllByTestId("sms-outbox-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("data-appointment-id", ROW_A.id);
    expect(within(rows[0]!).getByText("10:00")).toBeInTheDocument();
    expect(within(rows[0]!).getByText("Anna")).toBeInTheDocument();
    // Gość bez imienia: zastępcze „Klient” w wierszu.
    expect(within(rows[1]!).getByText(SMS_OUTBOX_TEXTS.clientFallback)).toBeInTheDocument();

    const href = within(rows[0]!).getByTestId("sms-from-phone-open").getAttribute("href") ?? "";
    expect(href.startsWith("sms:+48000600701?&body=")).toBe(true);
    const body = decodeURIComponent(href.split("&body=")[1] ?? "");
    expect(body).toContain("Przypomnienie: Anna");
    expect(body).toContain("godz. 10:00");
    expect(within(rows[0]!).getByTestId("sms-from-phone-copy")).toBeInTheDocument();
    // Zdanie o nadawcy raz nad listą, nie w każdym wierszu.
    expect(screen.queryAllByTestId("sms-from-phone-sender")).toHaveLength(0);
    expect(screen.getAllByText(/SMS wyjdzie z Twojego telefonu/)).toHaveLength(1);
  });

  it("„Wysłane” → POST z CSRF, wiersz znika, licznik maleje", async () => {
    api([ROW_A, ROW_B]);
    await renderCard();

    fireEvent.click(within(screen.getAllByTestId("sms-outbox-row")[0]!).getByTestId("sms-outbox-mark-sent"));

    await waitFor(() => expect(screen.getAllByTestId("sms-outbox-row")).toHaveLength(1));
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST")!;
    expect(post[0]).toBe(`/api/appointments/${ROW_A.id}/reminder-sms-handled`);
    expect(new Headers((post[1] as RequestInit).headers).get("x-csrf-token")).toBe("tok-123");
    expect(screen.getByTestId("sms-outbox-count")).toHaveTextContent("1");
    expect(toast.success).toHaveBeenCalledWith(SMS_OUTBOX_TEXTS.marked);
  });

  it.each([[409], [404]])("„Wysłane” z odpowiedzią %i: wiersz znika, toast informacyjny", async (status) => {
    api([ROW_A], status);
    await renderCard();

    fireEvent.click(screen.getByTestId("sms-outbox-mark-sent"));

    await waitFor(() => expect(screen.queryAllByTestId("sms-outbox-row")).toHaveLength(0));
    expect(toast.info).toHaveBeenCalledWith(SMS_OUTBOX_TEXTS.alreadyHandled);
    expect(screen.getByTestId("sms-outbox-empty")).toHaveTextContent(SMS_OUTBOX_TEXTS.empty);
  });

  it("„Wysłane” z błędem 500: wiersz zostaje, toast błędu, przycisk znów aktywny", async () => {
    api([ROW_A], 500);
    await renderCard();

    fireEvent.click(screen.getByTestId("sms-outbox-mark-sent"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(SMS_OUTBOX_TEXTS.markFailed));
    expect(screen.getAllByTestId("sms-outbox-row")).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("sms-outbox-mark-sent")).toBeEnabled());
  });

  it("pusta lista: licznik 0 i tekst „nie ma przypomnień”", async () => {
    api([]);
    await renderCard();

    expect(screen.getByTestId("sms-outbox-count")).toHaveTextContent("0");
    expect(screen.getByTestId("sms-outbox-empty")).toBeInTheDocument();
  });

  it.each([
    ["403", () => json(403, { success: false, code: "SMS_MODE_OFF" })],
    ["500", () => json(500, { success: false, error: "x" })],
    ["zły kształt", () => json(200, { success: true, data: { appointments: "x" } })],
    ["sieć", () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("błąd listy (%s): komunikat zamiast listy, bez licznika", async (_label, reply) => {
    fetchMock.mockImplementation(reply);
    await renderCard();

    expect(screen.getByTestId("sms-outbox-error")).toHaveTextContent(SMS_OUTBOX_TEXTS.loadError);
    expect(screen.queryByTestId("sms-outbox-count")).not.toBeInTheDocument();
  });

  it("teksty karty nie mówią, że wysyła MyHelper", async () => {
    api([ROW_A]);
    await renderCard();

    expect(screen.getByTestId("sms-outbox")).not.toHaveTextContent(/MyHelper/i);
    for (const text of Object.values(SMS_OUTBOX_TEXTS)) expect(text).not.toMatch(/MyHelper/i);
  });

  it("cisza nocna wieczorem: o 22:00 w Warszawie podpowiedź o północy, bez „wróć po 8:00” do tej listy", async () => {
    vi.setSystemTime(new Date("2026-12-02T21:00:00.000Z"));
    api([ROW_A]);
    await renderCard();

    const hint = screen.getByTestId("sms-outbox-quiet-hours");
    expect(hint).toHaveTextContent(SMS_OUTBOX_TEXTS.quietHoursEvening);
    expect(hint).toHaveTextContent(/północy/);
    expect(hint).not.toHaveTextContent(SMS_OUTBOX_TEXTS.quietHoursNight);
  });

  it("cisza nocna w nocy: o 02:00 w Warszawie podpowiedź „po 8:00”", async () => {
    vi.setSystemTime(new Date("2026-12-03T01:00:00.000Z"));
    api([ROW_A]);
    await renderCard();

    const hint = screen.getByTestId("sms-outbox-quiet-hours");
    expect(hint).toHaveTextContent(SMS_OUTBOX_TEXTS.quietHoursNight);
    expect(hint).not.toHaveTextContent(/północy/);
  });

  it("poza ciszą nocną bez podpowiedzi", async () => {
    api([ROW_A]);
    await renderCard();
    expect(screen.queryByTestId("sms-outbox-quiet-hours")).not.toBeInTheDocument();
  });
});

describe("quietHoursHint (zegar salonu)", () => {
  it.each([
    ["20:59 CET → brak", "2026-12-02T19:59:00.000Z", null],
    ["21:00 CET → wieczór", "2026-12-02T20:00:00.000Z", SMS_OUTBOX_TEXTS.quietHoursEvening],
    ["23:59 CET → wieczór", "2026-12-02T22:59:00.000Z", SMS_OUTBOX_TEXTS.quietHoursEvening],
    ["00:00 CET → noc", "2026-12-02T23:00:00.000Z", SMS_OUTBOX_TEXTS.quietHoursNight],
    ["07:59 CET → noc", "2026-12-03T06:59:00.000Z", SMS_OUTBOX_TEXTS.quietHoursNight],
    ["08:00 CET → brak", "2026-12-03T07:00:00.000Z", null],
    ["22:00 CEST (20:00 UTC) → wieczór", "2026-07-07T20:00:00.000Z", SMS_OUTBOX_TEXTS.quietHoursEvening],
  ])("%s", (_label, iso, expected) => {
    expect(quietHoursHint(new Date(iso))).toBe(expected);
  });

  it("tekst wieczorny trzyma się zasady wysyłki 8–21 (nie podsuwa pory przed 8:00)", () => {
    expect(SMS_OUTBOX_TEXTS.quietHoursEvening).toContain("po 8:00");
    expect(SMS_OUTBOX_TEXTS.quietHoursEvening).toContain("szczegółów wizyty");
  });
});

describe("isQuietHours (zegar salonu)", () => {
  it.each([
    ["20:59 CET", "2026-12-02T19:59:00.000Z", false],
    ["21:00 CET", "2026-12-02T20:00:00.000Z", true],
    ["07:59 CET", "2026-12-03T06:59:00.000Z", true],
    ["08:00 CET", "2026-12-03T07:00:00.000Z", false],
    ["21:00 CEST (19:00 UTC)", "2026-07-07T19:00:00.000Z", true],
  ])("%s → %s", (_label, iso, expected) => {
    expect(isQuietHours(new Date(iso))).toBe(expected);
  });
});

describe("parseSmsOutboxResponse", () => {
  it("poprawna odpowiedź → dane", () => {
    expect(parseSmsOutboxResponse({ success: true, data: { day: "2026-12-03", appointments: [ROW_A] } })).toEqual({
      day: "2026-12-03",
      appointments: [ROW_A],
    });
  });

  it.each([
    [null],
    [{ success: false }],
    [{ success: true, data: { day: 1, appointments: [] } }],
    [{ success: true, data: { day: "2026-12-03", appointments: [{ id: 1 }] } }],
  ])("zły kształt %j → null", (body) => {
    expect(parseSmsOutboxResponse(body)).toBeNull();
  });
});
