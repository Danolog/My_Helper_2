/**
 * refund-fix RF3 — teksty okna odwołania i toastów (dosłownie)
 * oraz wybór wariantu. Wariant zadatku: `depositVariantFor` (wspólny dla
 * DELETE i cancel-info).
 */
import { describe, it, expect } from "vitest";
import {
  CANCEL_DIALOG_BACK,
  CANCEL_DIALOG_BODY_NO_DEPOSIT,
  CANCEL_DIALOG_CONFIRM,
  CANCEL_DIALOG_TITLE,
  CANCELLED_TOAST_TITLE,
  CANCEL_NOTIFY_HINT,
  CANCEL_NOTIFY_LABEL,
  CLIENT_NOT_NOTIFIED_STARTED_TEXT,
  CLIENT_SMS_FROM_PHONE_HINT,
  CLIENT_NOT_NOTIFIED_TEXT,
  REFUND_FAILED_TOAST_TITLE,
  SUPPORT_CONTACT,
  cancelDialogBody,
  cancelDialogBodyManual,
  cancelDialogBodyOnline,
  cancellationNotificationDescription,
  cancelledToastRefundDescription,
  refundFailedToastDescription,
  salonCancelToast,
} from "@/components/appointments/cancel-appointment-texts";
import { depositVariantFor } from "@/lib/salon-cancellation";

describe("RF3 — teksty (dosłownie)", () => {
  it("okno: tytuł i przyciski", () => {
    expect(CANCEL_DIALOG_TITLE).toBe("Odwołać wizytę?");
    expect(CANCEL_DIALOG_CONFIRM).toBe("Odwołaj wizytę");
    expect(CANCEL_DIALOG_BACK).toBe("Wróć");
  });

  it("1: zadatek online", () => {
    expect(cancelDialogBodyOnline(50)).toBe(
      "Klient dostanie zwrot całego zadatku: 50.00 PLN. Pieniądze wrócą na kartę lub konto, z którego płacił, zwykle w ciągu 5–10 dni roboczych. Odwołania nie można cofnąć."
    );
  });

  it("1b: zadatek wpłacony bezpośrednio do salonu — bez obietnicy zwrotu na kartę", () => {
    const text = cancelDialogBodyManual(30);
    expect(text).toBe(
      "Klient wpłacił zadatek 30.00 PLN bezpośrednio do salonu, więc zwróć mu go w całości samodzielnie. Odwołania nie można cofnąć."
    );
    expect(text).not.toContain("wrócą na kartę lub konto");
  });

  it("2: brak opłaconego zadatku", () => {
    expect(CANCEL_DIALOG_BODY_NO_DEPOSIT).toBe(
      "Ta wizyta nie ma opłaconego zadatku, więc nie ma czego zwracać. Odwołania nie można cofnąć."
    );
  });

  it("3: toast po odwołaniu ze zwrotem", () => {
    expect(CANCELLED_TOAST_TITLE).toBe("Wizyta odwołana");
    expect(cancelledToastRefundDescription(50)).toBe(
      "Zlecony zwrot zadatku: 50.00 PLN. Klient dostanie pieniądze zwykle w ciągu 5–10 dni roboczych."
    );
  });

  it("4: toast nieudanego zwrotu z kontaktem do wsparcia (jedna stała)", () => {
    expect(REFUND_FAILED_TOAST_TITLE).toBe("Wizyta odwołana, ale zwrot zadatku się nie udał");
    expect(refundFailedToastDescription(50)).toBe(
      `Zadatek 50.00 PLN nie wrócił do klienta automatycznie. Napisz do nas: ${SUPPORT_CONTACT}, a zwrócimy go ręcznie. Nie oddawaj zadatku z kasy salonu, bo te pieniądze są na naszym koncie.`
    );
    expect(SUPPORT_CONTACT).toBe("kontakt@nordsignal.cc");
    expect(refundFailedToastDescription(50)).toContain("Napisz do nas: kontakt@nordsignal.cc, a zwrócimy");
  });

  it("żaden tekst salonu nie mówi o SMS ani o utracie zadatku", () => {
    const all = [
      cancelDialogBodyOnline(1), cancelDialogBodyManual(1), CANCEL_DIALOG_BODY_NO_DEPOSIT,
      cancelledToastRefundDescription(1), refundFailedToastDescription(1),
      CANCEL_NOTIFY_LABEL, CANCEL_NOTIFY_HINT,
    ].join(" ");
    expect(all).not.toMatch(/SMS|utrat/i);
  });

  it("pole powiadomienia: etykieta i podpowiedź bez numeru telefonu i bez obietnicy kanału", () => {
    expect(CANCEL_NOTIFY_LABEL).toBe("Powiadom klienta o odwołaniu");
    expect(CANCEL_NOTIFY_HINT).toBe("Po odwołaniu zobaczysz, czy powiadomienie dotarło do klienta.");
    expect(CANCEL_NOTIFY_HINT).not.toMatch(/\d/);
  });
});

describe("wynik powiadomienia klienta o odwołaniu", () => {
  it("bez wyniku (wysyłki nie podjęto) → brak opisu", () => {
    expect(cancellationNotificationDescription(null)).toBeUndefined();
    expect(cancellationNotificationDescription(undefined)).toBeUndefined();
  });

  it("wysłane → kanały, które faktycznie wyszły", () => {
    expect(cancellationNotificationDescription({ notified: true, sms: "sent", push: "sent" })).toBe(
      "Klient otrzymał powiadomienie o odwołaniu (SMS i push)."
    );
    expect(cancellationNotificationDescription({ notified: true, sms: "skipped", push: "sent" })).toBe(
      "Klient otrzymał powiadomienie o odwołaniu (push)."
    );
    expect(cancellationNotificationDescription({ notified: true, sms: "sent", push: "failed" })).toBe(
      "Klient otrzymał powiadomienie o odwołaniu (SMS)."
    );
  });

  it("nic nie wyszło → „zadzwoń”", () => {
    expect(CLIENT_NOT_NOTIFIED_TEXT).toBe("Klient nie otrzymał powiadomienia o odwołaniu — zadzwoń do niego.");
    expect(cancellationNotificationDescription({ notified: false, sms: "skipped", push: "skipped" })).toBe(
      CLIENT_NOT_NOTIFIED_TEXT
    );
    expect(cancellationNotificationDescription({ notified: false, sms: "failed", push: "failed" })).toBe(
      CLIENT_NOT_NOTIFIED_TEXT
    );
  });

  it("toast: powiadomienie nie dotarło → ostrzeżenie bez auto-zamknięcia, z opisem zwrotu, jeśli był", () => {
    const failed = { notified: false, sms: "skipped", push: "failed" } as const;
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none", clientNotification: failed })).toEqual({
      kind: "warning",
      title: CANCELLED_TOAST_TITLE,
      description: CLIENT_NOT_NOTIFIED_TEXT,
      duration: Infinity,
      closeButton: true,
    });
    expect(
      salonCancelToast({
        depositAmount: 50,
        depositRefunded: true,
        depositVariant: "online",
        refund: { amount: 50 },
        clientNotification: failed,
      })
    ).toEqual({
      kind: "warning",
      title: CANCELLED_TOAST_TITLE,
      description: `${cancelledToastRefundDescription(50)} ${CLIENT_NOT_NOTIFIED_TEXT}`,
      duration: Infinity,
      closeButton: true,
    });
  });

  it("toast: powiadomienie dotarło → sukces z kanałem (i opisem zwrotu)", () => {
    const sent = { notified: true, sms: "skipped", push: "sent" } as const;
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none", clientNotification: sent })).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
      description: "Klient otrzymał powiadomienie o odwołaniu (push).",
    });
    expect(
      salonCancelToast({ depositAmount: 50, depositRefunded: true, depositVariant: "online", refund: { amount: 50 }, clientNotification: sent })
    ).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
      description: `${cancelledToastRefundDescription(50)} Klient otrzymał powiadomienie o odwołaniu (push).`,
    });
  });

  it("toast: zwrot nieudany i powiadomienie nie dotarło → błąd zwrotu z dopiskiem „zadzwoń”", () => {
    expect(
      salonCancelToast({
        depositAmount: 50,
        refundFailed: true,
        depositVariant: "online",
        clientNotification: { notified: false, sms: "failed", push: "skipped" },
      })
    ).toEqual({
      kind: "error",
      title: REFUND_FAILED_TOAST_TITLE,
      description: `${refundFailedToastDescription(50)} ${CLIENT_NOT_NOTIFIED_TEXT}`,
      duration: Infinity,
      closeButton: true,
    });
  });

  it("„Powiadom” zaznaczone, wizyta już się zaczęła → zdanie o powodzie, toast sukcesu (nie „zadzwoń”)", () => {
    const started = { notified: false, sms: "skipped", push: "skipped", reason: "appointment_started" } as const;
    expect(CLIENT_NOT_NOTIFIED_STARTED_TEXT).toBe("Wizyta już się zaczęła — powiadomienia nie wysłano.");
    expect(cancellationNotificationDescription(started)).toBe(CLIENT_NOT_NOTIFIED_STARTED_TEXT);
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none", clientNotification: started })).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
      description: CLIENT_NOT_NOTIFIED_STARTED_TEXT,
    });
    expect(
      salonCancelToast({ depositAmount: 50, refundFailed: true, depositVariant: "online", clientNotification: started })
    ).toEqual({
      kind: "error",
      title: REFUND_FAILED_TOAST_TITLE,
      description: `${refundFailedToastDescription(50)} ${CLIENT_NOT_NOTIFIED_STARTED_TEXT}`,
      duration: Infinity,
      closeButton: true,
    });
  });

  it("toast: wysyłki nie podjęto (null) → jak dotąd, bez zdania o powiadomieniu", () => {
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none", clientNotification: null })).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
    });
  });
});

describe("toast po odwołaniu — tryb „SMS z telefonu salonu” (okienko SMS obok)", () => {
  const PHONE = { smsFromPhone: true } as const;
  const skipped = { notified: false, sms: "skipped", push: "skipped" } as const;

  it("tekst odesłania do okienka (dosłownie)", () => {
    expect(CLIENT_SMS_FROM_PHONE_HINT).toBe("Klient nie otrzymał powiadomienia o odwołaniu — wyślij mu SMS ze swojego telefonu.");
  });

  it("okienko SMS + nic nie dotarło (SMS pominięty) → sukces z auto-zamknięciem, bez „zadzwoń”", () => {
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none", clientNotification: skipped }, PHONE)).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
      description: CLIENT_SMS_FROM_PHONE_HINT,
    });
    // push nieudany, SMS aplikacji pominięty — ten sam przypadek
    expect(
      salonCancelToast(
        { depositAmount: 0, depositVariant: "none", clientNotification: { notified: false, sms: "skipped", push: "failed" } },
        PHONE
      )
    ).toEqual({ kind: "success", title: CANCELLED_TOAST_TITLE, description: CLIENT_SMS_FROM_PHONE_HINT });
  });

  it("okienko SMS + zwrot online udany + nic nie dotarło → opis zwrotu i odesłanie do okienka", () => {
    expect(
      salonCancelToast(
        { depositAmount: 50, depositRefunded: true, depositVariant: "online", refund: { amount: 50 }, clientNotification: skipped },
        PHONE
      )
    ).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
      description: `${cancelledToastRefundDescription(50)} ${CLIENT_SMS_FROM_PHONE_HINT}`,
    });
  });

  it("okienko SMS, ale SMS aplikacji nieudany (failed) → ostrzeżenie „zadzwoń” jak dotąd", () => {
    expect(
      salonCancelToast(
        { depositAmount: 0, depositVariant: "none", clientNotification: { notified: false, sms: "failed", push: "skipped" } },
        PHONE
      )
    ).toEqual({
      kind: "warning",
      title: CANCELLED_TOAST_TITLE,
      description: CLIENT_NOT_NOTIFIED_TEXT,
      duration: Infinity,
      closeButton: true,
    });
  });

  it("bez okienka SMS (smsFromPhone false / brak opcji) → ostrzeżenie „zadzwoń” jak dotąd", () => {
    const warning = {
      kind: "warning",
      title: CANCELLED_TOAST_TITLE,
      description: CLIENT_NOT_NOTIFIED_TEXT,
      duration: Infinity,
      closeButton: true,
    };
    const details = { depositAmount: 0, depositVariant: "none" as const, clientNotification: skipped };
    expect(salonCancelToast(details, { smsFromPhone: false })).toEqual(warning);
    expect(salonCancelToast(details, {})).toEqual(warning);
    expect(salonCancelToast(details)).toEqual(warning);
  });

  it("okienko SMS + powiadomienie dotarło → sukces z kanałem, bez odesłania", () => {
    expect(
      salonCancelToast(
        { depositAmount: 0, depositVariant: "none", clientNotification: { notified: true, sms: "skipped", push: "sent" } },
        PHONE
      )
    ).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
      description: "Klient otrzymał powiadomienie o odwołaniu (push).",
    });
  });

  it("okienko SMS + wizyta już się zaczęła → zdanie o powodzie jak dotąd", () => {
    const started = { ...skipped, reason: "appointment_started" } as const;
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none", clientNotification: started }, PHONE)).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
      description: CLIENT_NOT_NOTIFIED_STARTED_TEXT,
    });
  });

  it("okienko SMS + wysyłki nie podjęto (null) → sam tytuł jak dotąd", () => {
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none", clientNotification: null }, PHONE)).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
    });
  });

  it("okienko SMS + nieudany zwrot → błąd z krzyżykiem bez zmian (z dopiskiem „zadzwoń”)", () => {
    expect(
      salonCancelToast({ depositAmount: 50, refundFailed: true, depositVariant: "online", clientNotification: skipped }, PHONE)
    ).toEqual({
      kind: "error",
      title: REFUND_FAILED_TOAST_TITLE,
      description: `${refundFailedToastDescription(50)} ${CLIENT_NOT_NOTIFIED_TEXT}`,
      duration: Infinity,
      closeButton: true,
    });
  });
});

describe("RF3 — wybór wariantu", () => {
  it("cancelDialogBody wg wariantu", () => {
    expect(cancelDialogBody("online", 50)).toBe(cancelDialogBodyOnline(50));
    expect(cancelDialogBody("manual", 50)).toBe(cancelDialogBodyManual(50));
    expect(cancelDialogBody("none", 0)).toBe(CANCEL_DIALOG_BODY_NO_DEPOSIT);
  });

  it("toast: refundFailed → błąd bez auto-zamknięcia; zwrot online → opis; inaczej sam tytuł", () => {
    expect(salonCancelToast({ depositAmount: 50, refundFailed: true, depositVariant: "online" })).toEqual({
      kind: "error",
      title: REFUND_FAILED_TOAST_TITLE,
      description: refundFailedToastDescription(50),
      duration: Infinity,
      closeButton: true,
    });
    expect(
      salonCancelToast({ depositAmount: 50, depositRefunded: true, depositVariant: "online", refund: { amount: 50 } })
    ).toEqual({ kind: "success", title: CANCELLED_TOAST_TITLE, description: cancelledToastRefundDescription(50) });
    // zadatek ręczny „zwrócony” (oznaczenie do obsługi) — bez obietnicy przelewu
    expect(salonCancelToast({ depositAmount: 30, depositRefunded: true, depositVariant: "manual" })).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
    });
    expect(salonCancelToast({ depositAmount: 0, depositVariant: "none" })).toEqual({
      kind: "success",
      title: CANCELLED_TOAST_TITLE,
    });
  });

  it("depositVariantFor: online / manual / none", () => {
    expect(depositVariantFor("50.00", true, [{ paymentMethod: "stripe" }])).toBe("online");
    expect(depositVariantFor("50.00", true, [])).toBe("manual");
    expect(depositVariantFor("50.00", true, [{ paymentMethod: "blik" }])).toBe("manual");
    expect(depositVariantFor("50.00", false, [{ paymentMethod: "stripe" }])).toBe("none");
    expect(depositVariantFor(null, true, [])).toBe("none");
    expect(depositVariantFor("0.00", true, [])).toBe("none");
  });
});
