/**
 * useCalendarData.handleConfirmReschedule — przeniesienie z okna w kalendarzu panelu.
 *
 * - Zaznaczenie „powiadom klienta” trafia do PUT jako `notifyClient`.
 * - Komunikat sukcesu opisuje FAKTYCZNY wynik wysyłki z odpowiedzi API
 *   (`clientNotification`), a nie samo zaznaczenie w oknie.
 * - Błąd zapisu → komunikat błędu, wynik false.
 * - Tryb SMS z telefonu salonu → osobny komunikat z treścią o nowym terminie
 *   (pracownik po zmianie, bez komunikatu przy trybie off i przy błędzie).
 *   Lista wizyt nie ma telefonów: numer adresata ze szczegółów wizyty
 *   (GET /api/appointments/[id]); błąd szczegółów → komunikat bez numeru.
 *   Odczyt szczegółów idzie po odświeżeniu kalendarza i bez czekania:
 *   zawieszone szczegóły nie wstrzymują wyniku przeniesienia.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { CalendarEvent } from "@/types/calendar";

const h = vi.hoisted(() => ({
  mutationFetch: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
  notifyChange: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...a: unknown[]) => h.mutationFetch(...a) }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null, isPending: false }) }));
vi.mock("@/hooks/use-tab-sync", () => ({ useTabSync: () => ({ notifyChange: h.notifyChange }) }));

import { useCalendarData } from "@/app/dashboard/calendar/_hooks/use-calendar-data";

const EVENT = {
  id: "apt-1",
  title: "Strzyżenie",
  start: new Date("2026-12-07T09:00:00.000Z"),
  end: new Date("2026-12-07T10:00:00.000Z"),
  employeeId: "emp-1",
  employeeColor: "#3b82f6",
  appointment: {},
} as unknown as CalendarEvent;
const NEW_START = new Date("2026-12-08T13:30:00.000Z");
const PENDING = { event: EVENT, newStartTime: NEW_START, newEmployeeId: "emp-2" };

function respond(body: unknown) {
  h.mutationFetch.mockResolvedValue({ json: async () => body });
}

async function confirm(notifyClient: boolean) {
  const { result } = renderHook(() => useCalendarData({ currentDate: new Date("2026-12-07"), currentView: "day" }));
  let ok: boolean | undefined;
  await act(async () => {
    ok = await result.current.handleConfirmReschedule(PENDING, notifyClient);
  });
  return ok;
}

beforeEach(() => {
  vi.clearAllMocks();
  // Stały zegar przed NEW_START: komunikat SMS dotyczy tylko przyszłego terminu,
  // więc bez tego test przestaje przechodzić, gdy NEW_START minie.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T12:00:00.000Z"));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useCalendarData — przeniesienie z powiadomieniem", () => {
  it("wysyła notifyClient i nowy termin w PUT", async () => {
    respond({ success: true, clientNotification: { notified: true, sms: "sent", push: "skipped" } });
    await confirm(true);

    expect(h.mutationFetch).toHaveBeenCalledWith(
      "/api/appointments/apt-1",
      expect.objectContaining({ method: "PUT" })
    );
    const body = JSON.parse(h.mutationFetch.mock.calls[0]![1].body as string);
    expect(body).toEqual({
      startTime: NEW_START.toISOString(),
      endTime: new Date("2026-12-08T14:30:00.000Z").toISOString(),
      employeeId: "emp-2",
      notifyClient: true,
    });
  });

  it("wysłano → „Klient otrzymał powiadomienie” z kanałem", async () => {
    respond({ success: true, clientNotification: { notified: true, sms: "sent", push: "skipped" } });
    expect(await confirm(true)).toBe(true);

    expect(h.toast.success).toHaveBeenCalledWith("Wizyta została przeniesiona", {
      description: "Klient otrzymał powiadomienie o nowym terminie (SMS)",
    });
  });

  it("nie wysłano → „Nie udało się wysłać powiadomienia”", async () => {
    respond({ success: true, clientNotification: { notified: false, sms: "failed", push: "skipped" } });
    expect(await confirm(true)).toBe(true);

    expect(h.toast.success).toHaveBeenCalledWith("Wizyta została przeniesiona", {
      description: "Nie udało się wysłać powiadomienia do klienta",
    });
  });

  it("bez zaznaczenia → notifyClient: false i komunikat bez opisu", async () => {
    respond({ success: true });
    await confirm(false);

    const body = JSON.parse(h.mutationFetch.mock.calls[0]![1].body as string);
    expect(body.notifyClient).toBe(false);
    expect(h.toast.success).toHaveBeenCalledWith("Wizyta została przeniesiona", { description: undefined });
  });

  it("zaznaczone, ale API nie podjęło wysyłki (wizyta bez klienta) → bez obietnicy", async () => {
    respond({ success: true, clientNotification: null });
    await confirm(true);

    expect(h.toast.success).toHaveBeenCalledWith("Wizyta została przeniesiona", { description: undefined });
  });

  it("błąd zapisu → komunikat błędu i false", async () => {
    respond({ success: false, error: "Termin koliduje z istniejącą wizytą. Wybierz inną godzinę" });
    expect(await confirm(true)).toBe(false);

    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.toast.error).toHaveBeenCalledWith("Nie udało się przenieść wizyty", {
      description: "Termin koliduje z istniejącą wizytą. Wybierz inną godzinę",
    });
  });
});

describe("useCalendarData — SMS z telefonu salonu po przeniesieniu", () => {
  const SMS_EVENT = {
    ...EVENT,
    appointment: {
      status: "scheduled",
      employeeId: "emp-1",
      // Kształt listy wizyt: klient bez telefonu.
      client: { id: "cl-1", firstName: "Anna", lastName: "Test", allergies: null, preferences: null },
    },
  } as unknown as CalendarEvent;

  const DETAIL_URL = "/api/appointments/apt-1";

  function smsMode(data: Record<string, unknown>, detail?: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url === "/api/salon/sms-mode") return { ok: true, json: async () => ({ success: true, data }) };
        if (url === DETAIL_URL && detail) return { ok: true, json: async () => ({ success: true, data: detail }) };
        return { ok: false, json: async () => ({}) };
      })
    );
  }

  function smsToastPhone(): unknown {
    const [, options] = vi.mocked(h.toast).mock.calls[0]!;
    return (options as { description: { props: { phone: unknown } } }).description.props.phone;
  }

  async function confirmWithSms(newEmployeeId = "emp-2") {
    const { result } = renderHook(() => useCalendarData({ currentDate: new Date("2026-12-07"), currentView: "day" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/salon/sms-mode", expect.anything()));
    await act(async () => {});
    await act(async () => {
      await result.current.handleConfirmReschedule({ event: SMS_EVENT, newStartTime: NEW_START, newEmployeeId }, false);
    });
  }

  const PHONE_MODE = { smsMode: "phone", salonName: "Salon Ewa", salonSlug: "salon-ewa", restrictToEmployeeId: null };

  it("tryb phone → komunikat z nowym terminem obok komunikatu o przeniesieniu", async () => {
    smsMode(PHONE_MODE);
    respond({ success: true });
    await confirmWithSms();

    expect(h.toast.success).toHaveBeenCalledWith("Wizyta została przeniesiona", { description: undefined });
    expect(h.toast).toHaveBeenCalledTimes(1);
    const [title, options] = vi.mocked(h.toast).mock.calls[0]!;
    expect(title).toBe("Wyślij klientowi SMS o nowym terminie");
    expect(options).toMatchObject({ id: "sms-from-phone" });
  });

  it("tryb phone → numer klienta ze szczegółów wizyty, nie z listy", async () => {
    smsMode(PHONE_MODE, { client: { firstName: "Anna", phone: "+48 000 600 701" }, guestName: null, guestPhone: null });
    respond({ success: true });
    await confirmWithSms();

    expect(fetch).toHaveBeenCalledWith(DETAIL_URL, { signal: expect.any(AbortSignal) });
    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(smsToastPhone()).toBe("+48 000 600 701");
  });

  it("najpierw odświeżenie kalendarza, potem szczegóły; zawieszone szczegóły nie wstrzymują wyniku", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) => {
        if (url === "/api/salon/sms-mode") return Promise.resolve({ ok: true, json: async () => ({ success: true, data: PHONE_MODE }) });
        // Szczegóły nie odpowiadają (do limitu czasu w fetchRescheduledSms).
        if (url === DETAIL_URL) return new Promise(() => {});
        return Promise.resolve({ ok: false, json: async () => ({}) });
      })
    );
    respond({ success: true });
    const { result } = renderHook(() => useCalendarData({ currentDate: new Date("2026-12-07"), currentView: "day" }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/salon/sms-mode", expect.anything()));
    await act(async () => {});
    let ok: boolean | undefined;
    await act(async () => {
      ok = await result.current.handleConfirmReschedule({ event: SMS_EVENT, newStartTime: NEW_START, newEmployeeId: "emp-2" }, false);
    });

    expect(ok).toBe(true);
    expect(h.notifyChange).toHaveBeenCalledTimes(1);
    const detailCall = vi.mocked(fetch).mock.calls.findIndex(([url]) => url === DETAIL_URL);
    expect(detailCall).toBeGreaterThanOrEqual(0);
    const detailOrder = vi.mocked(fetch).mock.invocationCallOrder[detailCall]!;
    expect(h.notifyChange.mock.invocationCallOrder[0]!).toBeLessThan(detailOrder);
    // Komunikat SMS czeka na szczegóły; komunikat o przeniesieniu już jest.
    expect(h.toast.success).toHaveBeenCalledTimes(1);
    expect(h.toast).not.toHaveBeenCalled();
  });

  it("szczegóły wizyty niedostępne → komunikat zostaje, bez numeru (samo kopiowanie)", async () => {
    smsMode(PHONE_MODE);
    respond({ success: true });
    await confirmWithSms();

    expect(h.toast).toHaveBeenCalledTimes(1);
    expect(smsToastPhone()).toBeNull();
  });

  it("pracownik: przeniesienie do siebie → komunikat; do kogoś innego → bez komunikatu", async () => {
    smsMode({ ...PHONE_MODE, restrictToEmployeeId: "emp-2" });
    respond({ success: true });
    await confirmWithSms("emp-2");
    expect(h.toast).toHaveBeenCalledTimes(1);

    vi.mocked(h.toast).mockClear();
    await confirmWithSms("emp-3");
    expect(h.toast).not.toHaveBeenCalled();
    // Cudza wizyta po przeniesieniu: szczegółów nie czytamy (trasa i tak dałaby 404).
    const detailCalls = vi.mocked(fetch).mock.calls.filter(([url]) => url === DETAIL_URL);
    expect(detailCalls).toHaveLength(1);
  });

  it("tryb off → bez komunikatu SMS i bez odczytu szczegółów wizyty", async () => {
    smsMode({ smsMode: "off" });
    respond({ success: true });
    await confirmWithSms();
    expect(h.toast.success).toHaveBeenCalledTimes(1);
    expect(h.toast).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => url === DETAIL_URL)).toHaveLength(0);
  });

  it("błąd zapisu → bez komunikatu SMS", async () => {
    smsMode(PHONE_MODE);
    respond({ success: false, error: "Kolizja" });
    await confirmWithSms();
    expect(h.toast.error).toHaveBeenCalledTimes(1);
    expect(h.toast).not.toHaveBeenCalled();
  });
});
