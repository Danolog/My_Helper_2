/**
 * SMS z telefonu salonu przy wizycie: karta w szczegółach wizyty, przyciski
 * „Otwórz SMS” (link `sms:`) i „Kopiuj treść”, hook trybu salonu.
 *
 * - tryb "off", błąd odczytu albo nieznana odpowiedź → karta się nie renderuje;
 * - link: `sms:+48…?&body=…`, numer klienta albo `guestPhone` gościa;
 * - zły numer → bez „Otwórz SMS”, kopiowanie zostaje;
 * - pracownik: tylko przy własnej wizycie (zawężenie z serwera);
 * - „Kopiuj treść” woła schowek i pokazuje toast; błąd schowka → toast błędu;
 * - teksty nie mówią, że wysyła MyHelper.
 */
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SMS_FROM_PHONE_TEXTS,
  SendSmsFromPhone,
  SendSmsFromPhoneCard,
  canSendSmsForAppointment,
  smsRecipient,
} from "@/components/appointments/send-sms-from-phone";
import { parseSmsModeResponse, useSmsMode } from "@/hooks/use-sms-mode";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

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
  employeeId: "emp-1",
  status: "scheduled",
  startTime: "2026-12-03T13:30:00.000Z",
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
    expect(body.startsWith("Przypomnienie: Anna, wizyta w Salon Ewa")).toBe(true);
    expect(body).toContain("/s/salon-ewa");
    expect(body.length).toBeLessThanOrEqual(160);
  });

  it("zdanie o numerze nadawcy przy przycisku „Otwórz SMS”", async () => {
    respondPhone();
    await renderCard();
    expect(screen.getByTestId("sms-from-phone-sender")).toHaveTextContent("SMS wyjdzie z numeru tego telefonu.");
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
    expect(screen.queryByTestId("sms-from-phone-sender")).not.toBeInTheDocument();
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
    expect(result.current).toEqual({ info: null, loading: true });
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
