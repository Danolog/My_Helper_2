/**
 * SMS z telefonu salonu przy wizycie: karta w szczegółach wizyty, przyciski
 * „Otwórz SMS” (link `sms:`) i „Kopiuj treść”, hook trybu salonu.
 *
 * - tryb "off", błąd odczytu albo nieznana odpowiedź → karta się nie renderuje;
 * - link: `sms:+48…?&body=…`, numer klienta albo `guestPhone` gościa;
 * - zły numer → bez „Otwórz SMS”, kopiowanie zostaje;
 * - pracownik: tylko przy własnej wizycie (zawężenie z serwera);
 * - „Kopiuj treść” woła schowek i pokazuje toast; błąd schowka → toast błędu;
 * - teksty nie mówią, że wysyła MyHelper;
 * - zdanie o nadawcy zawsze widoczne, także przy samym kopiowaniu;
 * - przy minionym terminie bez szablonu „Przypomnienie”;
 * - komunikat po odwołaniu i przeniesieniu (followUpSms, rescheduledSms);
 * - jeden odczyt trybu na stronę (wspólny dla wielu komponentów).
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SMS_FROM_PHONE_TEXTS,
  SendSmsFromPhone,
  SendSmsFromPhoneCard,
  canSendSmsForAppointment,
  fetchRescheduledSms,
  RESCHEDULED_SMS_DETAIL_TIMEOUT_MS,
  followUpSms,
  rescheduledSms,
  showSmsFromPhoneToast,
  smsRecipient,
} from "@/components/appointments/send-sms-from-phone";
import { VISIT_LINKS_REVOKE_TEXTS, VisitLinksRevoke } from "@/components/appointments/visit-links-revoke";
import { parseSmsModeResponse, parseVisitLinkEnabled, useSmsMode } from "@/hooks/use-sms-mode";
import { PHONE_SMS_MAX_LENGTH } from "@/lib/salon-phone-sms";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const SMS_MODE_URL = "/api/salon/sms-mode";
const CLIENT_PHONE = "+48 000 600 701";
const GUEST_PHONE = "+48000600702";

const PHONE_INFO = {
  smsMode: "phone",
  salonName: "Salon Ewa",
  salonSlug: "salon-ewa",
  restrictToEmployeeId: null as string | null,
};

const APPOINTMENT = {
  id: "11111111-1111-4111-8111-111111111111",
  employeeId: "emp-1",
  status: "scheduled",
  startTime: "2099-12-03T13:30:00.000Z",
  guestName: null as string | null,
  guestPhone: null as string | null,
  client: { firstName: "Anna", phone: CLIENT_PHONE } as { firstName: string; phone: string | null } | null,
};

const fetchMock = vi.fn();
const writeText = vi.fn();

function respond(status: number, body: unknown) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url !== SMS_MODE_URL) throw new Error(`nieoczekiwany adres: ${url}`);
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
  });
}

function respondPhone(overrides: Partial<typeof PHONE_INFO> = {}) {
  respond(200, { success: true, data: { ...PHONE_INFO, ...overrides } });
}

/** Render karty i czekanie na koniec odczytu trybu. */
async function renderCard(appointment: Partial<typeof APPOINTMENT> = {}) {
  const view = render(<SendSmsFromPhoneCard appointment={{ ...APPOINTMENT, ...appointment }} />);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(SMS_MODE_URL, expect.anything()));
  // Jeden obrót pętli na setState po odpowiedzi.
  await act(async () => {});
  return view;
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  writeText.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fetchMock.mockReset();
});

describe("SendSmsFromPhoneCard — widoczność", () => {
  it("tryb off → brak karty i przycisków", async () => {
    respond(200, { success: true, data: { smsMode: "off" } });
    await renderCard();
    expect(screen.queryByTestId("sms-from-phone-card")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sms-from-phone-open")).not.toBeInTheDocument();
  });

  it.each([
    ["500", () => respond(500, { success: false })],
    ["błąd sieci", () => fetchMock.mockRejectedValue(new Error("offline"))],
    ["nieznany tryb", () => respond(200, { success: true, data: { ...PHONE_INFO, smsMode: "provider" } })],
    ["brak pola zawężenia", () => respond(200, { success: true, data: { smsMode: "phone", salonName: "X" } })],
  ])("%s → brak karty (fail-closed)", async (_label, setup) => {
    setup();
    await renderCard();
    expect(screen.queryByTestId("sms-from-phone-card")).not.toBeInTheDocument();
  });

  it.each(["cancelled", "completed", "no_show"])("wizyta %s → brak karty", async (status) => {
    respondPhone();
    await renderCard({ status });
    expect(screen.queryByTestId("sms-from-phone-card")).not.toBeInTheDocument();
  });

  it.each(["scheduled", "confirmed"])("wizyta %s przy trybie phone → karta", async (status) => {
    respondPhone();
    await renderCard({ status });
    expect(screen.getByTestId("sms-from-phone-card")).toBeInTheDocument();
  });

  it("pracownik przy cudzej wizycie → brak karty", async () => {
    respondPhone({ restrictToEmployeeId: "emp-2" });
    await renderCard({ employeeId: "emp-1" });
    expect(screen.queryByTestId("sms-from-phone-card")).not.toBeInTheDocument();
  });

  it("pracownik przy własnej wizycie → karta", async () => {
    respondPhone({ restrictToEmployeeId: "emp-1" });
    await renderCard({ employeeId: "emp-1" });
    expect(screen.getByTestId("sms-from-phone-open")).toBeInTheDocument();
  });
});

describe("SendSmsFromPhoneCard — link i treść", () => {
  it("href zaczyna się od sms:+48 numeru klienta i ma body= z treścią przypomnienia", async () => {
    respondPhone();
    await renderCard();

    const href = screen.getByTestId("sms-from-phone-open").getAttribute("href")!;
    expect(href.startsWith("sms:+48000600701?")).toBe(true);
    expect(href).toContain("&body=");
    const body = decodeURIComponent(href.split("&body=")[1]!);
    expect(body).toBe(screen.getByTestId("sms-from-phone-body").textContent);
    expect(body.startsWith("Przypomnienie: Anna, wizyta w salonie „Salon Ewa”")).toBe(true);
    expect(body).toContain("/s/salon-ewa");
    expect(body.length).toBeLessThanOrEqual(PHONE_SMS_MAX_LENGTH);
  });

  it("zdanie o nadawcy przy przycisku „Otwórz SMS”, poprawne także na komputerze", async () => {
    respondPhone();
    await renderCard();
    expect(screen.getByTestId("sms-from-phone-sender")).toHaveTextContent(
      "SMS wyjdzie z Twojego telefonu lub połączonego z nim urządzenia."
    );
  });

  it("minął termin wizyty → bez „Przypomnienie”, treść potwierdzenia", async () => {
    respondPhone();
    await renderCard({ startTime: "2020-01-07T09:00:00.000Z" });

    expect(screen.queryByTestId("sms-from-phone-template-reminder")).not.toBeInTheDocument();
    expect(screen.getByTestId("sms-from-phone-template-confirmation")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("sms-from-phone-body").textContent!.startsWith("Potwierdzenie rezerwacji:")).toBe(true);
  });

  it("przyszły termin → oba szablony, domyślnie przypomnienie", async () => {
    respondPhone();
    await renderCard();
    expect(screen.getByTestId("sms-from-phone-template-reminder")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("sms-from-phone-template-confirmation")).toBeInTheDocument();
  });

  it("przełączenie na potwierdzenie zmienia treść i link", async () => {
    respondPhone();
    await renderCard();

    fireEvent.click(screen.getByTestId("sms-from-phone-template-confirmation"));

    expect(screen.getByTestId("sms-from-phone-template-confirmation")).toHaveAttribute("aria-pressed", "true");
    const body = screen.getByTestId("sms-from-phone-body").textContent!;
    expect(body.startsWith("Potwierdzenie rezerwacji: Anna")).toBe(true);
    expect(screen.getByTestId("sms-from-phone-open").getAttribute("href")).toContain(encodeURIComponent(body));
  });

  it("gość bez konta → numer i imię z guestPhone / guestName", async () => {
    respondPhone();
    await renderCard({ client: null, guestName: "Ola", guestPhone: GUEST_PHONE });

    const href = screen.getByTestId("sms-from-phone-open").getAttribute("href")!;
    expect(href.startsWith(`sms:${GUEST_PHONE}?`)).toBe(true);
    expect(screen.getByTestId("sms-from-phone-body").textContent).toContain("Ola,");
  });

  it("klient bez telefonu, ale z telefonem gościa na wizycie → guestPhone", async () => {
    respondPhone();
    await renderCard({ client: { firstName: "Anna", phone: null }, guestPhone: GUEST_PHONE });
    expect(screen.getByTestId("sms-from-phone-open").getAttribute("href")!.startsWith(`sms:${GUEST_PHONE}?`)).toBe(true);
  });

  it("zły albo brak numeru → bez „Otwórz SMS”, z podpowiedzią i kopiowaniem", async () => {
    respondPhone();
    await renderCard({ client: { firstName: "Anna", phone: "123" } });

    expect(screen.queryByTestId("sms-from-phone-open")).not.toBeInTheDocument();
    // Skopiowana treść też wyjdzie z numeru personelu — zdanie zostaje.
    expect(screen.getByTestId("sms-from-phone-sender")).toHaveTextContent(SMS_FROM_PHONE_TEXTS.senderNotice);
    expect(screen.getByTestId("sms-from-phone-no-phone")).toHaveTextContent(SMS_FROM_PHONE_TEXTS.noPhone);
    expect(screen.getByTestId("sms-from-phone-copy")).toBeInTheDocument();
  });
});

describe("SendSmsFromPhone — kopiowanie", () => {
  it("„Kopiuj treść” woła schowek z treścią i pokazuje toast", async () => {
    render(<SendSmsFromPhone phone={CLIENT_PHONE} body="Treść testowa" />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("sms-from-phone-copy"));
    });

    expect(writeText).toHaveBeenCalledWith("Treść testowa");
    expect(toast.success).toHaveBeenCalledWith(SMS_FROM_PHONE_TEXTS.copied);
  });

  it("odmowa schowka → toast błędu, bez toastu sukcesu", async () => {
    writeText.mockRejectedValue(new Error("NotAllowedError"));
    render(<SendSmsFromPhone phone={CLIENT_PHONE} body="Treść testowa" />);

    await act(async () => {
      fireEvent.click(screen.getByTestId("sms-from-phone-copy"));
    });

    expect(toast.error).toHaveBeenCalledWith(SMS_FROM_PHONE_TEXTS.copyFailed);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("teksty nie mówią, że wysyła MyHelper", () => {
    for (const text of Object.values(SMS_FROM_PHONE_TEXTS)) {
      expect(text).not.toMatch(/MyHelper/i);
      expect(text).not.toMatch(/wyślemy|wysyłamy/i);
    }
  });
});

describe("pomocnicze", () => {
  it("smsRecipient: klient ma pierwszeństwo przed gościem", () => {
    expect(
      smsRecipient({ employeeId: "e", client: { firstName: "Anna", phone: "1" }, guestName: "Ola", guestPhone: "2" })
    ).toEqual({ name: "Anna", phone: "1" });
    expect(smsRecipient({ employeeId: "e", client: null, guestName: "Ola", guestPhone: "2" })).toEqual({
      name: "Ola",
      phone: "2",
    });
    expect(smsRecipient({ employeeId: "e", client: null })).toEqual({ name: null, phone: null });
  });

  it("canSendSmsForAppointment: null = każda wizyta, pusty tekst = żadna", () => {
    expect(canSendSmsForAppointment({ restrictToEmployeeId: null }, "emp-1")).toBe(true);
    expect(canSendSmsForAppointment({ restrictToEmployeeId: "emp-1" }, "emp-1")).toBe(true);
    expect(canSendSmsForAppointment({ restrictToEmployeeId: "emp-1" }, "emp-2")).toBe(false);
    expect(canSendSmsForAppointment({ restrictToEmployeeId: "" }, "")).toBe(false);
    expect(canSendSmsForAppointment({ restrictToEmployeeId: "" }, null)).toBe(false);
  });

  it("parseSmsModeResponse: tylko poprawna odpowiedź phone daje dane", () => {
    expect(parseSmsModeResponse({ success: true, data: PHONE_INFO })).toEqual(PHONE_INFO);
    expect(parseSmsModeResponse({ success: true, data: { smsMode: "off" } })).toBeNull();
    // Brak pola trybu w odpowiedzi → brak przycisków (domyślny "phone" rozstrzyga serwer, nie klient).
    const { smsMode: _omitted, ...withoutMode } = PHONE_INFO;
    expect(parseSmsModeResponse({ success: true, data: withoutMode })).toBeNull();
    expect(parseSmsModeResponse({ success: false, data: PHONE_INFO })).toBeNull();
    expect(parseSmsModeResponse(null)).toBeNull();
    expect(parseSmsModeResponse({ success: true, data: { ...PHONE_INFO, restrictToEmployeeId: 5 } })).toBeNull();
    expect(
      parseSmsModeResponse({ success: true, data: { ...PHONE_INFO, salonName: 7, salonSlug: undefined } })
    ).toEqual({ ...PHONE_INFO, salonName: null, salonSlug: null });
  });
});

describe("useSmsMode", () => {
  it("odmontowanie przerywa odczyt", async () => {
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise(() => {});
    });

    const { result, unmount } = renderHook(() => useSmsMode());
    expect(result.current).toEqual({ info: null, loading: true, visitLinkEnabled: false });
    await waitFor(() => expect(signal).toBeDefined());
    unmount();
    expect(signal!.aborted).toBe(true);
  });

  it("phone → info i koniec ładowania", async () => {
    respondPhone();
    const { result } = renderHook(() => useSmsMode());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.info).toEqual(PHONE_INFO);
  });
});

describe("useSmsMode — jeden odczyt na stronę", () => {
  it("dwa komponenty naraz → jedno pobranie, oba dostają dane", async () => {
    respondPhone();
    const first = renderHook(() => useSmsMode());
    const second = renderHook(() => useSmsMode());

    await waitFor(() => expect(first.result.current.loading).toBe(false));
    await waitFor(() => expect(second.result.current.loading).toBe(false));
    expect(first.result.current.info).toEqual(PHONE_INFO);
    expect(second.result.current.info).toEqual(PHONE_INFO);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("komponent dołączony po odczycie → bez drugiego pobrania", async () => {
    respondPhone();
    const first = renderHook(() => useSmsMode());
    await waitFor(() => expect(first.result.current.loading).toBe(false));

    const late = renderHook(() => useSmsMode());
    await waitFor(() => expect(late.result.current.info).toEqual(PHONE_INFO));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("odmontowanie jednego z dwóch nie przerywa odczytu drugiego", async () => {
    let signal: AbortSignal | undefined;
    let resolve: (r: Response) => void = () => {};
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((r) => {
        resolve = r;
      });
    });

    const first = renderHook(() => useSmsMode());
    const second = renderHook(() => useSmsMode());
    await waitFor(() => expect(signal).toBeDefined());
    first.unmount();
    expect(signal!.aborted).toBe(false);

    await act(async () => {
      resolve({ ok: true, status: 200, json: async () => ({ success: true, data: PHONE_INFO }) } as unknown as Response);
    });
    await waitFor(() => expect(second.result.current.info).toEqual(PHONE_INFO));
  });

  it("po odmontowaniu wszystkich następna strona pobiera tryb od nowa (zmiana w ustawieniach widoczna)", async () => {
    respondPhone();
    const page1 = renderHook(() => useSmsMode());
    await waitFor(() => expect(page1.result.current.info).toEqual(PHONE_INFO));
    page1.unmount();

    respond(200, { success: true, data: { smsMode: "off" } });
    const page2 = renderHook(() => useSmsMode());
    await waitFor(() => expect(page2.result.current.loading).toBe(false));
    expect(page2.result.current.info).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("followUpSms — komunikat po odwołaniu i przeniesieniu", () => {
  const INFO = { ...PHONE_INFO, smsMode: "phone" as const };
  const NOW = new Date("2026-12-02T12:00:00.000Z");
  const FUTURE = new Date("2026-12-05T15:00:00.000Z");
  const APPT = {
    status: "scheduled",
    employeeId: "emp-1",
    client: { firstName: "Anna", phone: CLIENT_PHONE },
    guestName: null,
    guestPhone: null,
  };

  it("odwołanie: numer klienta i treść o odwołaniu z terminem", () => {
    const sms = followUpSms(INFO, "cancelled", APPT, FUTURE, NOW);
    expect(sms).not.toBeNull();
    expect(sms!.kind).toBe("cancelled");
    expect(sms!.phone).toBe(CLIENT_PHONE);
    expect(sms!.body.startsWith("Odwołanie: Anna, wizyta w salonie „Salon Ewa”")).toBe(true);
    expect(sms!.body).toContain("została odwołana");
    expect(sms!.body.length).toBeLessThanOrEqual(PHONE_SMS_MAX_LENGTH);
  });

  it("przeniesienie: treść z nowym terminem", () => {
    const sms = followUpSms(INFO, "rescheduled", APPT, FUTURE, NOW);
    expect(sms!.body.startsWith("Zmiana terminu: Anna")).toBe(true);
    expect(sms!.body).toContain("nowy termin:");
    expect(sms!.body).toContain("godz. 16:00");
  });

  it("tryb off / nieodczytany → null", () => {
    expect(followUpSms(null, "cancelled", APPT, FUTURE, NOW)).toBeNull();
  });

  it.each(["completed", "cancelled", "no_show"])("wizyta %s → null", (status) => {
    expect(followUpSms(INFO, "cancelled", { ...APPT, status }, FUTURE, NOW)).toBeNull();
  });

  it("pracownik przy cudzej wizycie → null; przy własnej → SMS", () => {
    expect(followUpSms({ ...INFO, restrictToEmployeeId: "emp-2" }, "cancelled", APPT, FUTURE, NOW)).toBeNull();
    expect(followUpSms({ ...INFO, restrictToEmployeeId: "emp-1" }, "cancelled", APPT, FUTURE, NOW)).not.toBeNull();
  });

  it("pracownik bez rekordu (pusty tekst zawężenia) → null", () => {
    expect(followUpSms({ ...INFO, restrictToEmployeeId: "" }, "cancelled", APPT, FUTURE, NOW)).toBeNull();
  });

  it("termin minął albo równy teraz → null", () => {
    expect(followUpSms(INFO, "cancelled", APPT, new Date("2026-12-01T10:00:00.000Z"), NOW)).toBeNull();
    expect(followUpSms(INFO, "rescheduled", APPT, NOW, NOW)).toBeNull();
  });

  it("gość bez konta → guestPhone i guestName", () => {
    const sms = followUpSms(INFO, "cancelled", { ...APPT, client: null, guestName: "Ola", guestPhone: GUEST_PHONE }, FUTURE, NOW);
    expect(sms!.phone).toBe(GUEST_PHONE);
    expect(sms!.body).toContain("Ola,");
  });

  it("wizyta bez klienta i bez gościa → null (nie ma do kogo pisać)", () => {
    expect(followUpSms(INFO, "cancelled", { ...APPT, client: null }, FUTURE, NOW)).toBeNull();
  });

  it("klient bez telefonu → SMS bez numeru (zostaje kopiowanie)", () => {
    const sms = followUpSms(INFO, "cancelled", { ...APPT, client: { firstName: "Anna", phone: null } }, FUTURE, NOW);
    expect(sms).not.toBeNull();
    expect(sms!.phone).toBeNull();
  });

  it("rescheduledSms: zawężenie liczone dla pracownika po zmianie", () => {
    const restricted = { ...INFO, restrictToEmployeeId: "emp-1" };
    const calendarAppt = { status: "confirmed", client: { firstName: "Anna", phone: CLIENT_PHONE } };
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000);
    expect(rescheduledSms(restricted, calendarAppt, "emp-1", future)).not.toBeNull();
    expect(rescheduledSms(restricted, calendarAppt, "emp-2", future)).toBeNull();
    expect(rescheduledSms(INFO, { status: "scheduled", guestName: "Ola", guestPhone: GUEST_PHONE }, "emp-2", future)!.phone).toBe(
      GUEST_PHONE
    );
  });
});

describe("fetchRescheduledSms — numer ze szczegółów wizyty", () => {
  const INFO_PHONE = { ...PHONE_INFO, smsMode: "phone" as const };
  const ID = "apt-9";
  const DETAIL = `/api/appointments/${ID}`;
  const LIST_APPT = { status: "scheduled", client: { firstName: "Anna" } };
  const future = () => new Date(Date.now() + 24 * 60 * 60 * 1000);

  function detail(status: number, body: unknown) {
    fetchMock.mockImplementation(async (url: string) => {
      if (url !== DETAIL) throw new Error(`nieoczekiwany adres: ${url}`);
      return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
    });
  }

  it("klient z kartoteki → telefon ze szczegółów", async () => {
    detail(200, { success: true, data: { client: { firstName: "Anna", phone: CLIENT_PHONE }, guestName: null, guestPhone: null } });
    const sms = await fetchRescheduledSms(INFO_PHONE, ID, LIST_APPT, "emp-1", future());
    expect(fetchMock).toHaveBeenCalledWith(DETAIL, { signal: expect.any(AbortSignal) });
    expect(sms!.phone).toBe(CLIENT_PHONE);
    expect(sms!.body).toContain("Anna");
  });

  it("gość → guestPhone ze szczegółów", async () => {
    detail(200, { success: true, data: { client: null, guestName: "Ola", guestPhone: GUEST_PHONE } });
    const sms = await fetchRescheduledSms(INFO_PHONE, ID, { status: "confirmed", guestName: "Ola" }, "emp-1", future());
    expect(sms!.phone).toBe(GUEST_PHONE);
  });

  it("szczegóły 404 albo błąd sieci → komunikat bez numeru", async () => {
    detail(404, { success: false });
    expect((await fetchRescheduledSms(INFO_PHONE, ID, LIST_APPT, "emp-1", future()))!.phone).toBeNull();
    fetchMock.mockRejectedValue(new Error("offline"));
    expect((await fetchRescheduledSms(INFO_PHONE, ID, LIST_APPT, "emp-1", future()))!.phone).toBeNull();
  });

  it("odczyt z limitem czasu 5 s; przekroczony limit → komunikat bez numeru", async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");
    fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    const sms = await fetchRescheduledSms(INFO_PHONE, ID, LIST_APPT, "emp-1", future());
    expect(timeoutSpy).toHaveBeenCalledWith(RESCHEDULED_SMS_DETAIL_TIMEOUT_MS);
    expect(RESCHEDULED_SMS_DETAIL_TIMEOUT_MS).toBe(5000);
    expect(sms!.phone).toBeNull();
    expect(sms!.body).toContain("Anna");
    timeoutSpy.mockRestore();
  });

  it("bez komunikatu (tryb off, cudza wizyta, przeszły termin, anulowana) → null bez zapytania", async () => {
    detail(200, { success: true, data: { client: { firstName: "Anna", phone: CLIENT_PHONE } } });
    const past = new Date(Date.now() - 60 * 60 * 1000);
    expect(await fetchRescheduledSms(null, ID, LIST_APPT, "emp-1", future())).toBeNull();
    expect(await fetchRescheduledSms({ ...INFO_PHONE, restrictToEmployeeId: "emp-1" }, ID, LIST_APPT, "emp-2", future())).toBeNull();
    expect(await fetchRescheduledSms(INFO_PHONE, ID, LIST_APPT, "emp-1", past)).toBeNull();
    expect(await fetchRescheduledSms(INFO_PHONE, ID, { ...LIST_APPT, status: "cancelled" }, "emp-1", future())).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("showSmsFromPhoneToast", () => {
  it("toast z tytułem, stałym id, minutą wyświetlania i przyciskami SMS w opisie", () => {
    showSmsFromPhoneToast({ kind: "rescheduled", phone: CLIENT_PHONE, body: "Zmiana terminu: test" });

    const call = vi.mocked(toast).mock.calls[0]!;
    expect(call[0]).toBe(SMS_FROM_PHONE_TEXTS.rescheduledToastTitle);
    expect(call[1]).toMatchObject({ id: "sms-from-phone", duration: 60_000, closeButton: true });

    render(<>{(call[1] as { description: ReactNode }).description}</>);
    expect(screen.getByTestId("sms-from-phone-open").getAttribute("href")).toBe(
      `sms:+48000600701?&body=${encodeURIComponent("Zmiana terminu: test")}`
    );
    expect(screen.getByTestId("sms-from-phone-sender")).toHaveTextContent(SMS_FROM_PHONE_TEXTS.senderNotice);
  });

  it("tytuł odwołania", () => {
    showSmsFromPhoneToast({ kind: "cancelled", phone: null, body: "x" });
    expect(vi.mocked(toast).mock.calls[0]![0]).toBe(SMS_FROM_PHONE_TEXTS.cancelledToastTitle);
  });
});

describe("SendSmsFromPhoneCard — link „Twoja wizyta” (sposób A, tylko po kliknięciu)", () => {
  const ORIGIN = "https://app.example.pl";
  const TOKEN = "AbCdEfGhIjKlMnOpQr_-12";
  const ISSUE_URL = `/api/appointments/${APPOINTMENT.id}/visit-links`;

  function respondWithIssue(phone: Record<string, unknown>, issue: { status: number; body: unknown } | "network") {
    fetchMock.mockImplementation(async (url: string) => {
      if (url === SMS_MODE_URL) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { ...PHONE_INFO, ...phone } }) } as unknown as Response;
      }
      if (url === ISSUE_URL) {
        if (issue === "network") throw new Error("offline");
        return {
          ok: issue.status >= 200 && issue.status < 300,
          status: issue.status,
          json: async () => issue.body,
        } as unknown as Response;
      }
      throw new Error(`nieoczekiwany adres: ${url}`);
    });
  }

  const OK_ISSUE = { status: 200, body: { success: true, data: { visitLink: `${ORIGIN}/w/${TOKEN}` } } };

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const issueCalls = () => fetchMock.mock.calls.filter(([url]) => url === ISSUE_URL);
  const bodyText = () => screen.getByTestId("sms-from-phone-body").textContent!;
  const clickAdd = async () => {
    await act(async () => {
      fireEvent.click(screen.getByTestId("sms-from-phone-add-visit-link"));
    });
  };

  it("flaga wyłączona na serwerze (brak pola) → bez przycisku i bez wydania, link do strony salonu", async () => {
    respondWithIssue({}, OK_ISSUE);
    await renderCard();
    expect(screen.queryByTestId("sms-from-phone-add-visit-link")).toBeNull();
    expect(issueCalls()).toHaveLength(0);
    expect(bodyText()).toContain("Strona salonu:");
  });

  it("samo wyświetlenie karty przy włączonej fladze → 0 wydań (zero POST), treść z linkiem salonu", async () => {
    respondWithIssue({ visitLinkEnabled: true }, OK_ISSUE);
    const view = await renderCard();
    await act(async () => {});
    expect(issueCalls()).toHaveLength(0);
    expect(screen.getByTestId("sms-from-phone-add-visit-link")).toBeInTheDocument();
    expect(bodyText()).toContain("Strona salonu:");
    // Ponowny render (np. odświeżenie wizyty) też nic nie wydaje.
    view.rerender(<SendSmsFromPhoneCard appointment={{ ...APPOINTMENT, startTime: "2099-12-04T13:30:00.000Z" }} />);
    await act(async () => {});
    expect(issueCalls()).toHaveLength(0);
  });

  it("klik „Dodaj link do wizyty” → dokładnie 1 POST i treść „Twoja wizyta: <link>”; szablon i podwójny klik bez kolejnego", async () => {
    respondWithIssue({ visitLinkEnabled: true }, OK_ISSUE);
    await renderCard();
    expect(issueCalls()).toHaveLength(0);

    await clickAdd();
    await waitFor(() => expect(bodyText()).toContain(`Twoja wizyta: ${ORIGIN}/w/${TOKEN}`));
    expect(issueCalls()).toHaveLength(1);
    expect((issueCalls()[0]![1] as RequestInit).method).toBe("POST");
    expect(bodyText()).not.toContain("Strona salonu:");
    expect(bodyText().length).toBeLessThanOrEqual(PHONE_SMS_MAX_LENGTH);
    // Jeden token na kartę: przycisk znika, link w przycisku „Otwórz SMS”.
    expect(screen.queryByTestId("sms-from-phone-add-visit-link")).toBeNull();
    expect(screen.getByTestId("sms-from-phone-open").getAttribute("href")).toContain(encodeURIComponent(`/w/${TOKEN}`));

    fireEvent.click(screen.getByTestId("sms-from-phone-template-confirmation"));
    expect(bodyText()).toContain(`Twoja wizyta: ${ORIGIN}/w/${TOKEN}`);
    expect(issueCalls()).toHaveLength(1);
  });

  it("podwójny klik w trakcie wydania → jedno wydanie", async () => {
    let release: (r: Response) => void = () => {};
    fetchMock.mockImplementation(async (url: string) => {
      if (url === SMS_MODE_URL) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { ...PHONE_INFO, visitLinkEnabled: true } }) } as unknown as Response;
      }
      if (url === ISSUE_URL) return new Promise<Response>((r) => (release = r));
      throw new Error(`nieoczekiwany adres: ${url}`);
    });
    await renderCard();
    const button = screen.getByTestId("sms-from-phone-add-visit-link");
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(issueCalls()).toHaveLength(1);
    await act(async () => {
      release({ ok: true, status: 200, json: async () => OK_ISSUE.body } as unknown as Response);
    });
    await waitFor(() => expect(bodyText()).toContain("Twoja wizyta:"));
    expect(issueCalls()).toHaveLength(1);
  });

  it.each([
    ["visitLink: null (np. tryb tylko do odczytu)", { status: 200, body: { success: true, data: { visitLink: null } } }],
    ["link spoza naszej domeny", { status: 200, body: { success: true, data: { visitLink: `https://evil.example/w/${TOKEN}` } } }],
  ] as const)("%s → SMS z linkiem do strony salonu", async (_name, issue) => {
    respondWithIssue({ visitLinkEnabled: true }, issue);
    await renderCard();
    await clickAdd();
    await act(async () => {});
    expect(issueCalls()).toHaveLength(1);
    expect(bodyText()).toContain("Strona salonu:");
    expect(bodyText()).not.toContain("Twoja wizyta:");
  });

  it("visitLink: null → przycisk znika (bez ponawiania), informacja dla personelu", async () => {
    respondWithIssue({ visitLinkEnabled: true }, { status: 200, body: { success: true, data: { visitLink: null } } });
    await renderCard();
    await clickAdd();
    expect(screen.queryByTestId("sms-from-phone-add-visit-link")).toBeNull();
    expect(toast).toHaveBeenCalledWith(SMS_FROM_PHONE_TEXTS.visitLinkUnavailable);
  });

  it.each([
    ["500", { status: 500, body: { success: false } } as const],
    ["błąd sieci", "network" as const],
  ])("%s → link salonu, toast błędu, przycisk zostaje do ponowienia", async (_name, issue) => {
    respondWithIssue({ visitLinkEnabled: true }, issue);
    await renderCard();
    await clickAdd();
    await act(async () => {});
    expect(issueCalls()).toHaveLength(1);
    expect(bodyText()).toContain("Strona salonu:");
    expect(toast.error).toHaveBeenCalledWith(SMS_FROM_PHONE_TEXTS.visitLinkFailed);
    expect(screen.getByTestId("sms-from-phone-add-visit-link")).not.toBeDisabled();
  });

  it("wizyta odwołana → brak karty i brak wydania", async () => {
    respondWithIssue({ visitLinkEnabled: true }, OK_ISSUE);
    await renderCard({ status: "cancelled" });
    expect(screen.queryByTestId("sms-from-phone-card")).toBeNull();
    expect(issueCalls()).toHaveLength(0);
  });

  it("karta nie ma przycisku unieważnienia (jest w szczegółach wizyty)", async () => {
    respondWithIssue({ visitLinkEnabled: true }, OK_ISSUE);
    await renderCard();
    expect(screen.queryByTestId("visit-links-revoke")).toBeNull();
  });

  it("parseSmsModeResponse: visitLinkEnabled tylko przy dokładnie true", () => {
    expect(parseSmsModeResponse({ success: true, data: { ...PHONE_INFO, visitLinkEnabled: true } })?.visitLinkEnabled).toBe(true);
    for (const v of ["true", 1, false, null, undefined]) {
      const parsed = parseSmsModeResponse({ success: true, data: { ...PHONE_INFO, visitLinkEnabled: v } });
      expect(parsed).not.toBeNull();
      expect(parsed && "visitLinkEnabled" in parsed).toBe(false);
    }
  });
});

describe("VisitLinksRevoke — „Unieważnij linki” w szczegółach wizyty", () => {
  const REVOKE_URL = `/api/appointments/${APPOINTMENT.id}/visit-links`;

  function respondMode(data: Record<string, unknown>, del: { status: number } = { status: 200 }) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === SMS_MODE_URL) {
        return { ok: true, status: 200, json: async () => ({ success: true, data }) } as unknown as Response;
      }
      if (url === REVOKE_URL && init?.method === "DELETE") {
        return { ok: del.status === 200, status: del.status, json: async () => ({ success: del.status === 200 }) } as unknown as Response;
      }
      throw new Error(`nieoczekiwany adres: ${url}`);
    });
  }

  async function renderRevoke(onRevoked = vi.fn()) {
    render(<VisitLinksRevoke appointmentId={APPOINTMENT.id} onRevoked={onRevoked} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(SMS_MODE_URL, expect.anything()));
    await act(async () => {});
    return onRevoked;
  }

  it("flaga wyłączona → brak przycisku", async () => {
    respondMode({ ...PHONE_INFO });
    await renderRevoke();
    expect(screen.queryByTestId("visit-links-revoke")).toBeNull();
  });

  it.each([
    ["tryb phone", { ...PHONE_INFO, visitLinkEnabled: true }],
    ["tryb off (bez karty SMS)", { smsMode: "off", visitLinkEnabled: true }],
  ])("flaga włączona, %s → przycisk widoczny", async (_name, data) => {
    respondMode(data);
    await renderRevoke();
    expect(screen.getByTestId("visit-links-revoke")).toHaveTextContent(VISIT_LINKS_REVOKE_TEXTS.revoke);
  });

  it("klik → DELETE, toast, onRevoked", async () => {
    respondMode({ smsMode: "off", visitLinkEnabled: true });
    const onRevoked = await renderRevoke();
    await act(async () => {
      fireEvent.click(screen.getByTestId("visit-links-revoke"));
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(VISIT_LINKS_REVOKE_TEXTS.revoked));
    expect(fetchMock.mock.calls.filter(([url, init]) => url === REVOKE_URL && (init as RequestInit)?.method === "DELETE")).toHaveLength(1);
    expect(onRevoked).toHaveBeenCalledTimes(1);
  });

  it("błąd DELETE → toast błędu, bez onRevoked", async () => {
    respondMode({ smsMode: "off", visitLinkEnabled: true }, { status: 500 });
    const onRevoked = await renderRevoke();
    await act(async () => {
      fireEvent.click(screen.getByTestId("visit-links-revoke"));
    });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(VISIT_LINKS_REVOKE_TEXTS.failed));
    expect(onRevoked).not.toHaveBeenCalled();
  });

  it("parseVisitLinkEnabled: tylko poprawna odpowiedź z dokładnie true (każdy tryb)", () => {
    expect(parseVisitLinkEnabled({ success: true, data: { smsMode: "off", visitLinkEnabled: true } })).toBe(true);
    expect(parseVisitLinkEnabled({ success: true, data: { smsMode: "off" } })).toBe(false);
    expect(parseVisitLinkEnabled({ success: true, data: { smsMode: "off", visitLinkEnabled: "true" } })).toBe(false);
    expect(parseVisitLinkEnabled({ success: false, data: { visitLinkEnabled: true } })).toBe(false);
    expect(parseVisitLinkEnabled(null)).toBe(false);
  });
});
