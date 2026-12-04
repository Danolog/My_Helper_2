/**
 * refund-fix RF3 — okno odwołania wizyty przez salon: teksty z
 * `cancel-appointment-texts.ts` faktycznie w oknie, toast nieudanego zwrotu
 * bez auto-zamknięcia. Odmowa serwera: wizyty nie ma / już odwołana zamyka
 * okno i odświeża kalendarz; 500 z opisem bez powtórzenia tytułu.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CancelAppointmentDialog } from "@/components/appointments/cancel-appointment-dialog";
import { SMS_FROM_PHONE_TEXTS } from "@/components/appointments/send-sms-from-phone";
import {
  CANCEL_DIALOG_BACK,
  CANCEL_DIALOG_BODY_NO_DEPOSIT,
  CANCEL_DIALOG_CONFIRM,
  CANCEL_DIALOG_TITLE,
  CANCEL_NOTIFY_HINT,
  CANCEL_NOTIFY_LABEL,
  CANCELLED_TOAST_TITLE,
  CLIENT_NOT_NOTIFIED_TEXT,
  CLIENT_SMS_FROM_PHONE_HINT,
  REFUND_FAILED_TOAST_TITLE,
  cancelDialogBodyManual,
  cancelDialogBodyOnline,
  cancelledToastRefundDescription,
  refundFailedToastDescription,
} from "@/components/appointments/cancel-appointment-texts";

const { toastPlain, toastSuccess, toastError, toastInfo, toastWarning } = vi.hoisted(() => ({
  toastPlain: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastInfo: vi.fn(),
  toastWarning: vi.fn(),
}));
vi.mock("sonner", () => ({
  toast: Object.assign(toastPlain, { success: toastSuccess, error: toastError, info: toastInfo, warning: toastWarning }),
}));

function cancelInfo(
  deposit: { amount: number; paid: boolean; variant: "online" | "manual" | "none" },
  phone: string | null = null,
  overrides: Record<string, unknown> = {}
) {
  return {
    success: true,
    data: {
      appointmentId: "appt-1",
      status: "scheduled",
      employeeId: "emp-1",
      guestName: null,
      guestPhone: null,
      startTime: "2099-11-20T10:00:00Z",
      endTime: "2026-11-20T11:00:00Z",
      hoursUntilAppointment: 2,
      isMoreThan24h: false,
      isPast: false,
      deposit: { ...deposit, action: deposit.paid ? "refund" : "none" },
      client: { id: "c-1", name: "Anna Test", firstName: "Anna", phone, email: null },
      employee: null,
      service: { id: "s-1", name: "Strzyżenie", price: "100.00" },
      ...overrides,
    },
  };
}

/** Odpowiedź GET /api/salon/sms-mode; domyślnie `{}` = brak trybu (fail-closed). */
let smsModeBody: unknown = {};

function mockFetch(info: unknown, deleteBody?: unknown, deleteStatus = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const isDelete = init?.method === "DELETE";
      const body = isDelete
        ? deleteBody
        : String(url).includes("cancel-info")
          ? info
          : String(url).includes("/api/salon/sms-mode")
            ? smsModeBody
            : {};
      return new Response(JSON.stringify(body), {
        status: isDelete ? deleteStatus : 200,
        headers: { "content-type": "application/json" },
      });
    })
  );
}

function renderDialog(onOpenChange: (open: boolean) => void = () => {}, onAppointmentCancelled: () => void = () => {}) {
  return render(
    <CancelAppointmentDialog
      open
      onOpenChange={onOpenChange}
      appointmentId="appt-1"
      onAppointmentCancelled={onAppointmentCancelled}
    />
  );
}

beforeEach(() => {
  smsModeBody = {};
  toastPlain.mockClear();
  toastSuccess.mockClear();
  toastError.mockClear();
  toastInfo.mockClear();
  toastWarning.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe("CancelAppointmentDialog (RF3)", () => {
  it("zadatek online: tytuł, treść 1, przyciski; brak tekstów o utracie zadatku", async () => {
    mockFetch(cancelInfo({ amount: 50, paid: true, variant: "online" }));
    renderDialog();

    expect(await screen.findByText(cancelDialogBodyOnline(50))).toBeTruthy();
    expect(screen.getByText(CANCEL_DIALOG_TITLE)).toBeTruthy();
    expect(screen.getByText(CANCEL_DIALOG_CONFIRM)).toBeTruthy();
    expect(screen.getByText(CANCEL_DIALOG_BACK)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/utrat|bez kosztow|Anulacja/i);
  });

  it("zadatek wpłacony do salonu: treść 1b; bez zadatku: treść 2", async () => {
    mockFetch(cancelInfo({ amount: 30, paid: true, variant: "manual" }));
    const { unmount } = renderDialog();
    expect(await screen.findByText(cancelDialogBodyManual(30))).toBeTruthy();
    unmount();

    mockFetch(cancelInfo({ amount: 0, paid: false, variant: "none" }));
    renderDialog();
    expect(await screen.findByText(CANCEL_DIALOG_BODY_NO_DEPOSIT)).toBeTruthy();
  });

  it("po odwołaniu ze zwrotem: toast 3", async () => {
    mockFetch(cancelInfo({ amount: 50, paid: true, variant: "online" }), {
      success: true,
      cancellationDetails: { depositAmount: 50, depositRefunded: true, depositVariant: "online", refundFailed: false, refund: { amount: 50 } },
    });
    renderDialog();
    fireEvent.click(await screen.findByText(CANCEL_DIALOG_CONFIRM));

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(CANCELLED_TOAST_TITLE, { description: cancelledToastRefundDescription(50) })
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it("zwrot się nie udał: toast 4 bez auto-zamknięcia (duration Infinity)", async () => {
    mockFetch(cancelInfo({ amount: 50, paid: true, variant: "online" }), {
      success: true,
      cancellationDetails: { depositAmount: 50, depositRefunded: false, depositVariant: "online", refundFailed: true, refund: { amount: null } },
    });
    renderDialog();
    fireEvent.click(await screen.findByText(CANCEL_DIALOG_CONFIRM));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(REFUND_FAILED_TOAST_TITLE, {
        description: refundFailedToastDescription(50),
        duration: Infinity,
        closeButton: true,
      })
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });
});

const NO_DEPOSIT = { amount: 0, paid: false, variant: "none" as const };
const FAILED_TITLE = "Nie udało się odwołać wizyty";

async function confirmWith(deleteBody: unknown, deleteStatus: number) {
  const onOpenChange = vi.fn();
  const onAppointmentCancelled = vi.fn();
  mockFetch(cancelInfo(NO_DEPOSIT), deleteBody, deleteStatus);
  renderDialog(onOpenChange, onAppointmentCancelled);
  fireEvent.click(await screen.findByText(CANCEL_DIALOG_CONFIRM));
  return { onOpenChange, onAppointmentCancelled };
}

function deleteCalls() {
  const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls;
  return calls.filter((c) => (c[1] as RequestInit | undefined)?.method === "DELETE").length;
}

describe("CancelAppointmentDialog — odmowa serwera", () => {
  describe("404 APPOINTMENT_NOT_FOUND", () => {
    it("zamyka okno, odświeża kalendarz, toast.info z własnym tekstem zamiast data.error", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, code: "APPOINTMENT_NOT_FOUND", error: "Nie znaleziono wizyty. Odśwież kalendarz." },
        404
      );

      await waitFor(() =>
        expect(toastInfo).toHaveBeenCalledWith("Tej wizyty nie ma już w kalendarzu", {
          description: "Ktoś ją zmienił albo usunął w międzyczasie. Odświeżyliśmy kalendarz.",
        })
      );
      expect(toastInfo).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onAppointmentCancelled).toHaveBeenCalledTimes(1);
      expect(toastError).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
    });

    it("brzeg: body bez pola error — ten sam toast i zamknięcie", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, code: "APPOINTMENT_NOT_FOUND" },
        404
      );

      await waitFor(() => expect(onAppointmentCancelled).toHaveBeenCalledTimes(1));
      expect(toastInfo).toHaveBeenCalledWith("Tej wizyty nie ma już w kalendarzu", {
        description: "Ktoś ją zmienił albo usunął w międzyczasie. Odświeżyliśmy kalendarz.",
      });
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("brzeg: 404 bez pola code — jak dotąd (błąd z data.error, okno otwarte, bez odświeżenia)", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, error: "Not found" },
        404
      );

      await waitFor(() => expect(toastError).toHaveBeenCalledWith(FAILED_TITLE, { description: "Not found" }));
      expect(toastInfo).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(onAppointmentCancelled).not.toHaveBeenCalled();
    });
  });

  describe("400 APPOINTMENT_CANCELLED", () => {
    it("zamyka okno, odświeża kalendarz, toast.info zamiast błędu i bez sukcesu", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, code: "APPOINTMENT_CANCELLED", error: "Ta wizyta jest już odwołana." },
        400
      );

      await waitFor(() =>
        expect(toastInfo).toHaveBeenCalledWith("Ta wizyta jest już odwołana", {
          description: "Ktoś zrobił to wcześniej, nic więcej nie trzeba robić. Odświeżyliśmy kalendarz.",
        })
      );
      expect(toastInfo).toHaveBeenCalledTimes(1);
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onAppointmentCancelled).toHaveBeenCalledTimes(1);
      expect(toastError).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
    });

    it("brzeg: inny kod 400 (wizyta „Nie przyszedł”) — jak dotąd, data.error, okno otwarte", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, code: "NO_SHOW_DEDICATED_ROUTE", error: "Najpierw cofnij oznaczenie." },
        400
      );

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(FAILED_TITLE, { description: "Najpierw cofnij oznaczenie." })
      );
      expect(toastInfo).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(onAppointmentCancelled).not.toHaveBeenCalled();
    });
  });

  describe("500", () => {
    it("toast błędu z opisem bez powtórzenia tytułu, okno otwarte, bez odświeżenia", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, error: "Nie udało się odwołać wizyty. Spróbuj ponownie." },
        500
      );

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(FAILED_TITLE, { description: "Spróbuj ponownie za chwilę." })
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastInfo).not.toHaveBeenCalled();
      expect(toastSuccess).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(onAppointmentCancelled).not.toHaveBeenCalled();
    });

    it("brzeg: po 500 przycisk dalej działa — druga próba wysyła drugi DELETE", async () => {
      await confirmWith({ success: false }, 500);
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));

      const confirm = await screen.findByText(CANCEL_DIALOG_CONFIRM);
      await waitFor(() => expect((confirm.closest("button") as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(confirm);

      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2));
      expect(deleteCalls()).toBe(2);
      expect(toastError).toHaveBeenLastCalledWith(FAILED_TITLE, { description: "Spróbuj ponownie za chwilę." });
    });
  });

  describe("ścieżki bez zmian", () => {
    it("404 SALON_NOT_FOUND — błąd z data.error, okno otwarte, bez odświeżenia", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, code: "SALON_NOT_FOUND", error: "Nie znaleziono salonu." },
        404
      );

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(FAILED_TITLE, { description: "Nie znaleziono salonu." })
      );
      expect(toastInfo).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(onAppointmentCancelled).not.toHaveBeenCalled();
    });

    it("409 APPOINTMENT_COMPLETED — błąd z data.error, okno otwarte, bez odświeżenia", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: false, code: "APPOINTMENT_COMPLETED", error: "Wizyta jest zakończona." },
        409
      );

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(FAILED_TITLE, { description: "Wizyta jest zakończona." })
      );
      expect(toastInfo).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(onAppointmentCancelled).not.toHaveBeenCalled();
    });

    it("błąd sieci — „Błąd podczas odwoływania wizyty”, okno otwarte, bez odświeżenia", async () => {
      const onOpenChange = vi.fn();
      const onAppointmentCancelled = vi.fn();
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
          if (init?.method === "DELETE") throw new TypeError("Failed to fetch");
          return new Response(JSON.stringify(cancelInfo(NO_DEPOSIT)), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        })
      );
      renderDialog(onOpenChange, onAppointmentCancelled);
      fireEvent.click(await screen.findByText(CANCEL_DIALOG_CONFIRM));

      await waitFor(() => expect(toastError).toHaveBeenCalledWith("Błąd podczas odwoływania wizyty"));
      expect(toastInfo).not.toHaveBeenCalled();
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(onAppointmentCancelled).not.toHaveBeenCalled();
    });

    it("sukces — toast sukcesu, zamknięcie i odświeżenie, bez toast.info", async () => {
      const { onOpenChange, onAppointmentCancelled } = await confirmWith(
        { success: true, cancellationDetails: { depositAmount: 0, depositRefunded: false, depositVariant: "none" } },
        200
      );

      await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith("Wizyta odwołana", undefined));
      expect(onOpenChange).toHaveBeenCalledWith(false);
      expect(onAppointmentCancelled).toHaveBeenCalledTimes(1);
      expect(toastInfo).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    });
  });
});

describe("CancelAppointmentDialog — powiadomienie klienta o odwołaniu", () => {
  const PHONE = "+48 600 100 200";

  it("pole „Powiadom klienta o odwołaniu” z podpowiedzią, bez numeru telefonu i bez „SMS”", async () => {
    mockFetch(cancelInfo(NO_DEPOSIT, PHONE));
    renderDialog();

    expect(await screen.findByText(CANCEL_NOTIFY_LABEL)).toBeTruthy();
    expect(screen.getByTestId("cancel-notify-hint").textContent).toBe(CANCEL_NOTIFY_HINT);
    const section = screen.getByTestId("notify-client-section").textContent ?? "";
    expect(section).not.toContain(PHONE);
    expect(section).not.toMatch(/SMS/);
  });

  it("zaznaczone pole → DELETE z notifyClient=true; odznaczone → bez parametru", async () => {
    mockFetch(cancelInfo(NO_DEPOSIT), { success: true, cancellationDetails: { depositAmount: 0, depositVariant: "none" } });
    const { unmount } = renderDialog();
    fireEvent.click(await screen.findByText(CANCEL_DIALOG_CONFIRM));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    const deleteUrl = () =>
      String(
        (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.find(
          (c) => (c[1] as RequestInit | undefined)?.method === "DELETE"
        )![0]
      );
    expect(deleteUrl()).toContain("notifyClient=true");
    unmount();

    mockFetch(cancelInfo(NO_DEPOSIT), { success: true, cancellationDetails: { depositAmount: 0, depositVariant: "none" } });
    renderDialog();
    fireEvent.click(await screen.findByTestId("cancel-notify-checkbox"));
    fireEvent.click(screen.getByText(CANCEL_DIALOG_CONFIRM));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(2));
    expect(deleteUrl()).not.toContain("notifyClient");
  });

  it("powiadomienie nie dotarło → ostrzeżenie „zadzwoń” bez auto-zamknięcia, okno zamknięte", async () => {
    const { onOpenChange, onAppointmentCancelled } = await confirmWith(
      {
        success: true,
        cancellationDetails: {
          depositAmount: 0,
          depositVariant: "none",
          clientNotified: false,
          clientNotification: { notified: false, sms: "skipped", push: "skipped" },
        },
      },
      200
    );

    await waitFor(() =>
      expect(toastWarning).toHaveBeenCalledWith(CANCELLED_TOAST_TITLE, {
        description: CLIENT_NOT_NOTIFIED_TEXT,
        duration: Infinity,
        closeButton: true,
      })
    );
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onAppointmentCancelled).toHaveBeenCalledTimes(1);
  });

  it("powiadomienie dotarło → sukces z kanałem", async () => {
    await confirmWith(
      {
        success: true,
        cancellationDetails: {
          depositAmount: 0,
          depositVariant: "none",
          clientNotified: true,
          clientNotification: { notified: true, sms: "skipped", push: "sent" },
        },
      },
      200
    );

    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(CANCELLED_TOAST_TITLE, {
        description: "Klient otrzymał powiadomienie o odwołaniu (push).",
      })
    );
    expect(toastWarning).not.toHaveBeenCalled();
  });
});

describe("CancelAppointmentDialog — SMS z telefonu salonu po odwołaniu", () => {
  const PHONE = "+48 000 600 701";
  const SMS_PHONE_MODE = {
    success: true,
    data: { smsMode: "phone", salonName: "Salon Ewa", salonSlug: "salon-ewa", restrictToEmployeeId: null },
  };
  const OK_DELETE = { success: true, cancellationDetails: { depositAmount: 0, depositVariant: "none" } };

  async function cancelWith(info: unknown, deleteBody: unknown = OK_DELETE) {
    const onAppointmentCancelled = vi.fn();
    mockFetch(info, deleteBody);
    renderDialog(() => {}, onAppointmentCancelled);
    const confirm = await screen.findByText(CANCEL_DIALOG_CONFIRM);
    // Tryb SMS czytany równolegle z informacją o wizycie — czekamy na oba odczyty.
    await waitFor(() =>
      expect(
        (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.some((c) => String(c[0]) === "/api/salon/sms-mode")
      ).toBe(true)
    );
    await act(async () => {});
    fireEvent.click(confirm);
    await waitFor(() => expect(onAppointmentCancelled).toHaveBeenCalledTimes(1));
  }

  it("tryb phone → osobny komunikat z linkiem sms: i treścią o odwołaniu, wynik odwołania bez zmian", async () => {
    smsModeBody = SMS_PHONE_MODE;
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE));

    expect(toastSuccess).toHaveBeenCalledWith("Wizyta odwołana", undefined);
    expect(toastPlain).toHaveBeenCalledTimes(1);
    const [title, options] = toastPlain.mock.calls[0]!;
    expect(title).toBe(SMS_FROM_PHONE_TEXTS.cancelledToastTitle);

    render(<>{(options as { description: ReactNode }).description}</>);
    const href = screen.getByTestId("sms-from-phone-open").getAttribute("href")!;
    expect(href.startsWith("sms:+48000600701?")).toBe(true);
    const body = decodeURIComponent(href.split("&body=")[1]!);
    expect(body.startsWith("Odwołanie: Anna, wizyta")).toBe(true);
    expect(body).not.toContain("Test"); // bez nazwiska
  });

  it("ostrzeżenie o nieudanym zwrocie zostaje, a komunikat SMS dochodzi obok", async () => {
    smsModeBody = SMS_PHONE_MODE;
    await cancelWith(cancelInfo({ amount: 50, paid: true, variant: "online" }, PHONE), {
      success: true,
      cancellationDetails: { depositAmount: 50, depositRefunded: false, depositVariant: "online", refundFailed: true, refund: { amount: null } },
    });

    expect(toastError).toHaveBeenCalledWith(REFUND_FAILED_TOAST_TITLE, {
      description: refundFailedToastDescription(50),
      duration: Infinity,
      closeButton: true,
    });
    expect(toastPlain).toHaveBeenCalledTimes(1);
  });

  it("gość bez konta → numer gościa", async () => {
    smsModeBody = SMS_PHONE_MODE;
    await cancelWith(cancelInfo(NO_DEPOSIT, null, { client: null, guestName: "Ola", guestPhone: "+48000600702" }));

    render(<>{(toastPlain.mock.calls[0]![1] as { description: ReactNode }).description}</>);
    expect(screen.getByTestId("sms-from-phone-open").getAttribute("href")!.startsWith("sms:+48000600702?")).toBe(true);
  });

  it("tryb off → bez komunikatu SMS", async () => {
    smsModeBody = { success: true, data: { smsMode: "off" } };
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE));
    expect(toastSuccess).toHaveBeenCalledTimes(1);
    expect(toastPlain).not.toHaveBeenCalled();
  });

  const NOT_NOTIFIED_DELETE = {
    success: true,
    cancellationDetails: {
      depositAmount: 0,
      depositVariant: "none",
      clientNotified: false,
      clientNotification: { notified: false, sms: "skipped", push: "skipped" },
    },
  };

  it("tryb phone + powiadomienie nie dotarło → sukces z odesłaniem do okienka SMS, bez ostrzeżenia „zadzwoń”", async () => {
    smsModeBody = SMS_PHONE_MODE;
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE), NOT_NOTIFIED_DELETE);

    expect(toastSuccess).toHaveBeenCalledWith(CANCELLED_TOAST_TITLE, { description: CLIENT_SMS_FROM_PHONE_HINT });
    expect(toastWarning).not.toHaveBeenCalled();
    expect(toastPlain).toHaveBeenCalledTimes(1);
    expect(toastPlain.mock.calls[0]![0]).toBe(SMS_FROM_PHONE_TEXTS.cancelledToastTitle);
  });

  it("tryb off + powiadomienie nie dotarło → ostrzeżenie „zadzwoń” jak dotąd, bez komunikatu SMS", async () => {
    smsModeBody = { success: true, data: { smsMode: "off" } };
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE), NOT_NOTIFIED_DELETE);

    expect(toastWarning).toHaveBeenCalledWith(CANCELLED_TOAST_TITLE, {
      description: CLIENT_NOT_NOTIFIED_TEXT,
      duration: Infinity,
      closeButton: true,
    });
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastPlain).not.toHaveBeenCalled();
  });

  it("tryb phone, wizyta z minionym terminem (bez okienka SMS) + nie dotarło → ostrzeżenie „zadzwoń”", async () => {
    smsModeBody = SMS_PHONE_MODE;
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE, { startTime: "2020-01-07T09:00:00Z", isPast: true }), NOT_NOTIFIED_DELETE);

    expect(toastWarning).toHaveBeenCalledTimes(1);
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(toastPlain).not.toHaveBeenCalled();
  });

  it("pracownik przy cudzej wizycie → bez komunikatu SMS", async () => {
    smsModeBody = { ...SMS_PHONE_MODE, data: { ...SMS_PHONE_MODE.data, restrictToEmployeeId: "emp-2" } };
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE));
    expect(toastPlain).not.toHaveBeenCalled();
  });

  it("wizyta z minionym terminem → bez komunikatu SMS", async () => {
    smsModeBody = SMS_PHONE_MODE;
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE, { startTime: "2020-01-07T09:00:00Z", isPast: true }));
    expect(toastPlain).not.toHaveBeenCalled();
  });

  it("odmowa serwera (wizyta już odwołana) → bez komunikatu SMS", async () => {
    smsModeBody = SMS_PHONE_MODE;
    await cancelWith(cancelInfo(NO_DEPOSIT, PHONE), { success: false, code: "APPOINTMENT_CANCELLED", error: "x" });
    expect(toastInfo).toHaveBeenCalledTimes(1);
    expect(toastPlain).not.toHaveBeenCalled();
  });
});
