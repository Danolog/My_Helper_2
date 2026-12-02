"use client";

import { useState } from "react";
import { Copy, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useSmsMode, type SmsFromPhoneInfo } from "@/hooks/use-sms-mode";
import {
  buildPhoneConfirmationSms,
  buildPhoneReminderSms,
  buildSmsHref,
  type PhoneSmsParams,
} from "@/lib/salon-phone-sms";
import type { AppointmentDetail } from "./detail/types";

/**
 * SMS do klienta wysyłany z telefonu salonu: aplikacja składa treść i link
 * `sms:`, a wiadomość wychodzi z telefonu osoby, która kliknie (jej numer,
 * jej operator). Serwer MyHelper nic tu nie wysyła, więc teksty nie mogą
 * mówić, że wysyła MyHelper.
 *
 * Zawsze dwa przyciski obok siebie: „Otwórz SMS” (link `sms:`) i „Kopiuj
 * treść” (schowek). Urządzenia nie wykrywamy — na komputerze `sms:` może nic
 * nie otworzyć, kopiowanie działa zawsze.
 */

export const SMS_FROM_PHONE_TEXTS = {
  cardTitle: "SMS do klienta",
  cardDescription: "Aplikacja przygotuje treść, a wiadomość wyślesz ze swojego telefonu.",
  openSms: "Otwórz SMS",
  copyBody: "Kopiuj treść",
  senderNotice: "SMS wyjdzie z numeru tego telefonu.",
  noPhone: "Brak poprawnego numeru telefonu klienta. Możesz skopiować treść.",
  copied: "Skopiowano treść SMS",
  copyFailed: "Nie udało się skopiować. Zaznacz treść i skopiuj ją ręcznie.",
  bodyLabel: "Treść",
  phoneLabel: "Numer",
} as const;

/** Statusy wizyty, przy których przypomnienie i potwierdzenie mają sens. */
const ACTIVE_STATUSES: readonly string[] = ["scheduled", "confirmed"];

type TemplateKind = "reminder" | "confirmation";

const TEMPLATES: Record<TemplateKind, { label: string; build: (p: PhoneSmsParams) => string }> = {
  reminder: { label: "Przypomnienie", build: buildPhoneReminderSms },
  confirmation: { label: "Potwierdzenie", build: buildPhoneConfirmationSms },
};

const TEMPLATE_ORDER: readonly TemplateKind[] = ["reminder", "confirmation"];

/** Dane wizyty potrzebne do adresata SMS. */
type SmsAppointment = Pick<AppointmentDetail, "employeeId" | "guestName" | "guestPhone"> & {
  client: Pick<NonNullable<AppointmentDetail["client"]>, "firstName" | "phone"> | null;
};

/**
 * Adresat SMS: klient z kartoteki (imię, telefon) albo gość bez konta
 * (`guestName`, `guestPhone`). Pusty telefon klienta → telefon gościa.
 */
export function smsRecipient(appointment: SmsAppointment): { name: string | null; phone: string | null } {
  return {
    name: appointment.client?.firstName || appointment.guestName || null,
    phone: appointment.client?.phone || appointment.guestPhone || null,
  };
}

/**
 * Czy wołający widzi przyciski SMS przy tej wizycie: właściciel i recepcja
 * przy każdej, pracownik tylko przy własnej (zawężenie liczy serwer).
 * To podpowiedź interfejsu — dostęp do samej wizyty sprawdza jej trasa.
 */
export function canSendSmsForAppointment(
  info: Pick<SmsFromPhoneInfo, "restrictToEmployeeId">,
  appointmentEmployeeId: string | null
): boolean {
  if (info.restrictToEmployeeId === null) return true;
  return info.restrictToEmployeeId !== "" && info.restrictToEmployeeId === appointmentEmployeeId;
}

interface SendSmsFromPhoneProps {
  /** Telefon klienta w dowolnym zapisie; zły albo brak → bez „Otwórz SMS”. */
  phone: string | null;
  /** Gotowa treść SMS. */
  body: string;
}

/**
 * Przyciski „Otwórz SMS” i „Kopiuj treść” z podglądem treści. Bez poprawnego
 * numeru PL nie ma linku `sms:` — zostaje kopiowanie.
 */
export function SendSmsFromPhone({ phone, body }: SendSmsFromPhoneProps) {
  const href = buildSmsHref(phone, body);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(body);
      toast.success(SMS_FROM_PHONE_TEXTS.copied);
    } catch {
      // Brak schowka (np. strona bez HTTPS) albo odmowa przeglądarki.
      toast.error(SMS_FROM_PHONE_TEXTS.copyFailed);
    }
  };

  return (
    <div className="space-y-3" data-testid="sms-from-phone">
      <div className="rounded-md border bg-muted/40 p-3 text-sm">
        <p className="text-xs font-medium text-muted-foreground uppercase mb-1">
          {SMS_FROM_PHONE_TEXTS.bodyLabel}
        </p>
        <p className="whitespace-pre-wrap break-words" data-testid="sms-from-phone-body">
          {body}
        </p>
        {href && phone && (
          <p className="text-xs text-muted-foreground mt-2">
            {SMS_FROM_PHONE_TEXTS.phoneLabel}: {phone}
          </p>
        )}
      </div>

      {!href && (
        <p className="text-sm text-muted-foreground" data-testid="sms-from-phone-no-phone">
          {SMS_FROM_PHONE_TEXTS.noPhone}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {href && (
          <Button asChild size="sm">
            <a href={href} data-testid="sms-from-phone-open">
              <MessageSquare aria-hidden="true" />
              {SMS_FROM_PHONE_TEXTS.openSms}
            </a>
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleCopy}
          data-testid="sms-from-phone-copy"
        >
          <Copy aria-hidden="true" />
          {SMS_FROM_PHONE_TEXTS.copyBody}
        </Button>
      </div>

      {href && (
        <p className="text-xs text-muted-foreground" data-testid="sms-from-phone-sender">
          {SMS_FROM_PHONE_TEXTS.senderNotice}
        </p>
      )}
    </div>
  );
}

interface SendSmsFromPhoneCardProps {
  appointment: SmsAppointment & Pick<AppointmentDetail, "status" | "startTime">;
}

/**
 * Karta w szczegółach wizyty: wybór szablonu (przypomnienie, potwierdzenie)
 * i przyciski wysyłki z telefonu. Nie renderuje się, gdy tryb SMS salonu jest
 * wyłączony (albo jeszcze się ładuje), wizyta nie jest zaplanowana ani
 * potwierdzona, albo pracownik ogląda cudzą wizytę.
 */
export function SendSmsFromPhoneCard({ appointment }: SendSmsFromPhoneCardProps) {
  const { info } = useSmsMode();
  const [template, setTemplate] = useState<TemplateKind>("reminder");

  if (!info) return null;
  if (!ACTIVE_STATUSES.includes(appointment.status)) return null;
  if (!canSendSmsForAppointment(info, appointment.employeeId)) return null;

  const recipient = smsRecipient(appointment);
  const body = TEMPLATES[template].build({
    clientName: recipient.name,
    salonName: info.salonName,
    salonSlug: info.salonSlug,
    startTime: new Date(appointment.startTime),
  });

  return (
    <Card className="mb-6" data-testid="sms-from-phone-card">
      <CardHeader>
        <CardTitle className="text-lg">{SMS_FROM_PHONE_TEXTS.cardTitle}</CardTitle>
        <CardDescription>{SMS_FROM_PHONE_TEXTS.cardDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Rodzaj wiadomości">
          {TEMPLATE_ORDER.map((kind) => (
            <Button
              key={kind}
              type="button"
              size="sm"
              variant={template === kind ? "default" : "outline"}
              aria-pressed={template === kind}
              onClick={() => setTemplate(kind)}
              data-testid={`sms-from-phone-template-${kind}`}
            >
              {TEMPLATES[kind].label}
            </Button>
          ))}
        </div>
        <SendSmsFromPhone phone={recipient.phone} body={body} />
      </CardContent>
    </Card>
  );
}
