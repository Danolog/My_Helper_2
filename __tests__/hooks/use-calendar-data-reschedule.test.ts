/**
 * useCalendarData.handleConfirmReschedule — przeniesienie z okna w kalendarzu panelu.
 *
 * - Zaznaczenie „powiadom klienta” trafia do PUT jako `notifyClient`.
 * - Komunikat sukcesu opisuje FAKTYCZNY wynik wysyłki z odpowiedzi API
 *   (`clientNotification`), a nie samo zaznaczenie w oknie.
 * - Błąd zapisu → komunikat błędu, wynik false.
 */
import { act, renderHook } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CalendarEvent } from "@/types/calendar";

const h = vi.hoisted(() => ({
  mutationFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: h.toast }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...a: unknown[]) => h.mutationFetch(...a) }));
vi.mock("@/lib/auth-client", () => ({ useSession: () => ({ data: null, isPending: false }) }));
vi.mock("@/hooks/use-tab-sync", () => ({ useTabSync: () => ({ notifyChange: vi.fn() }) }));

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
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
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
