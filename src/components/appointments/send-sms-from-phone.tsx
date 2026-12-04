"use client";

import { useEffect, useRef, useState } from "react";
import { Copy, Link2, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useSmsMode, type SmsFromPhoneInfo } from "@/hooks/use-sms-mode";
import { mutationFetch } from "@/lib/api-client";
import {
  buildPhoneCancelledSms,
  buildPhoneConfirmationSms,
  buildPhoneReminderSms,
  buildPhoneRescheduledSms,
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
 * nie otworzyć (albo otworzyć Wiadomości połączone z telefonem), kopiowanie
 * działa zawsze.
 *
 * Po odwołaniu i przeniesieniu wizyty przez salon te same przyciski pokazuje
 * komunikat (`showSmsFromPhoneToast`) z treścią o odwołaniu albo nowym terminie.
 */

export const SMS_FROM_PHONE_TEXTS = {
  cardTitle: "SMS do klienta",
  cardDescription: "Aplikacja przygotuje treść, a wiadomość wyślesz ze swojego telefonu.",
  openSms: "Otwórz SMS",
  copyBody: "Kopiuj treść",
  senderNotice: "SMS wyjdzie z Twojego telefonu lub połączonego z nim urządzenia.",
  noPhone: "Brak poprawnego numeru telefonu klienta. Możesz skopiować treść.",
  copied: "Skopiowano treść SMS",
  copyFailed: "Nie udało się skopiować. Zaznacz treść i skopiuj ją ręcznie.",
  bodyLabel: "Treść",
  phoneLabel: "Numer",
  cancelledToastTitle: "Wyślij klientowi SMS o odwołaniu",
  rescheduledToastTitle: "Wyślij klientowi SMS o nowym terminie",
  addVisitLink: "Dodaj link do wizyty",
  visitLinkFailed: "Nie udało się dodać linku do wizyty. Spróbuj ponownie.",
  visitLinkUnavailable: "Link do wizyty jest teraz niedostępny — treść ma link do strony salonu.",
} as const;

/** Jeden komunikat SMS naraz: kolejny (np. następne przeniesienie) zastępuje poprzedni. */
const SMS_TOAST_ID = "sms-from-phone";

/**
 * Komunikat z przyciskami SMS znika po minucie, a nie po kilku sekundach jak
 * zwykły toast: personel musi zdążyć sięgnąć po telefon albo skopiować treść.
 */
const SMS_TOAST_DURATION_MS = 60_000;

/** Statusy wizyty, przy których przypomnienie i potwierdzenie mają sens. */
const ACTIVE_STATUSES: readonly string[] = ["scheduled", "confirmed"];

type TemplateKind = "reminder" | "confirmation";

const TEMPLATES: Record<TemplateKind, { label: string; build: (p: PhoneSmsParams) => string }> = {
  reminder: { label: "Przypomnienie", build: buildPhoneReminderSms },
  confirmation: { label: "Potwierdzenie", build: buildPhoneConfirmationSms },
};

const TEMPLATE_ORDER: readonly TemplateKind[] = ["reminder", "confirmation"];

/**
 * Szablony przy wizycie, której termin minął: przypomnienie o przeszłym
 * terminie wprowadzałoby klienta w błąd, potwierdzenie zostaje.
 */
const PAST_TEMPLATE_ORDER: readonly TemplateKind[] = ["confirmation"];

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
  /**
   * Bez zdania o numerze nadawcy — gdy rodzic pokazuje je raz nad listą
   * (karta „SMS do wysłania”), zamiast przy każdym wierszu.
   */
  hideSenderNotice?: boolean;
}

/**
 * Przyciski „Otwórz SMS” i „Kopiuj treść” z podglądem treści. Bez poprawnego
 * numeru PL nie ma linku `sms:` — zostaje kopiowanie.
 */
export function SendSmsFromPhone({ phone, body, hideSenderNotice = false }: SendSmsFromPhoneProps) {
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

      {/* Także przy samym kopiowaniu: skopiowana treść też wyjdzie z numeru personelu. */}
      {!hideSenderNotice && (
        <p className="text-xs text-muted-foreground" data-testid="sms-from-phone-sender">
          {SMS_FROM_PHONE_TEXTS.senderNotice}
        </p>
      )}
    </div>
  );
}

interface SendSmsFromPhoneCardProps {
  appointment: SmsAppointment & Pick<AppointmentDetail, "id" | "status" | "startTime">;
}

/** Stan linku „Twoja wizyta” w karcie SMS. */
type VisitLinkState = "idle" | "loading" | "ready" | "unavailable";

/**
 * Link „Twoja wizyta” do treści SMS (sposób A): token wydaje serwer
 * (POST /api/appointments/<id>/visit-links) WYŁĄCZNIE po kliknięciu „Dodaj
 * link do wizyty” — samo otwarcie karty (wejście w szczegóły wizyty) nie
 * wydaje niczego. Jeden token na kartę: po udanym wydaniu przycisk znika,
 * a zmiana szablonu używa tego samego linku. Do kliknięcia, przy błędzie albo
 * odmowie (np. tryb tylko do odczytu) treść ma link do strony salonu —
 * wydanie nigdy nie blokuje wysyłki.
 */
function useVisitLinkForSms(appointmentId: string): {
  visitLink: string | null;
  state: VisitLinkState;
  request: () => Promise<void>;
} {
  const [visitLink, setVisitLink] = useState<string | null>(null);
  const [state, setState] = useState<VisitLinkState>("idle");
  // Synchronicznie, przed pierwszym renderem po kliknięciu: podwójny klik
  // nie wydaje drugiego tokenu.
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const request = async () => {
    if (inFlight.current || visitLink) return;
    inFlight.current = true;
    setState("loading");
    try {
      const res = await mutationFetch(`/api/appointments/${appointmentId}/visit-links`, { method: "POST" });
      const body = res.ok
        ? ((await res.json().catch(() => null)) as { data?: { visitLink?: unknown } } | null)
        : null;
      if (!mounted.current) return;
      if (!res.ok) {
        setState("idle");
        toast.error(SMS_FROM_PHONE_TEXTS.visitLinkFailed);
        return;
      }
      const link = body?.data?.visitLink;
      if (typeof link === "string") {
        setVisitLink(link);
        setState("ready");
      } else {
        // Serwer nie wydał linku (flaga, stan wizyty, tryb tylko do odczytu).
        setState("unavailable");
        toast(SMS_FROM_PHONE_TEXTS.visitLinkUnavailable);
      }
    } catch {
      if (!mounted.current) return;
      setState("idle");
      toast.error(SMS_FROM_PHONE_TEXTS.visitLinkFailed);
    } finally {
      inFlight.current = false;
    }
  };

  return { visitLink, state, request };
}

/**
 * Karta w szczegółach wizyty: wybór szablonu (przypomnienie, potwierdzenie)
 * i przyciski wysyłki z telefonu. Nie renderuje się, gdy tryb SMS salonu jest
 * wyłączony (albo jeszcze się ładuje), wizyta nie jest zaplanowana ani
 * potwierdzona, albo pracownik ogląda cudzą wizytę. Przy minionym terminie
 * zostaje samo potwierdzenie.
 */
export function SendSmsFromPhoneCard({ appointment }: SendSmsFromPhoneCardProps) {
  const { info } = useSmsMode();
  const [template, setTemplate] = useState<TemplateKind>("reminder");
  // Chwila otwarcia karty: czy termin minął, liczymy względem niej (stabilnie między renderami).
  const [openedAt] = useState(() => Date.now());
  const { visitLink, state: visitLinkState, request: requestVisitLink } = useVisitLinkForSms(appointment.id);

  if (!info) return null;
  if (!ACTIVE_STATUSES.includes(appointment.status)) return null;
  if (!canSendSmsForAppointment(info, appointment.employeeId)) return null;

  const startTime = new Date(appointment.startTime);
  const templateOrder = startTime.getTime() <= openedAt ? PAST_TEMPLATE_ORDER : TEMPLATE_ORDER;
  const activeTemplate = templateOrder.includes(template) ? template : templateOrder[0]!;

  const recipient = smsRecipient(appointment);
  const body = TEMPLATES[activeTemplate].build({
    clientName: recipient.name,
    salonName: info.salonName,
    salonSlug: info.salonSlug,
    startTime,
    ...(info.visitLinkEnabled === true && visitLink ? { visitLink } : {}),
  });
  const showAddVisitLink = info.visitLinkEnabled === true && (visitLinkState === "idle" || visitLinkState === "loading");

  return (
    <Card className="mb-6" data-testid="sms-from-phone-card">
      <CardHeader>
        <CardTitle className="text-lg">{SMS_FROM_PHONE_TEXTS.cardTitle}</CardTitle>
        <CardDescription>{SMS_FROM_PHONE_TEXTS.cardDescription}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Rodzaj wiadomości">
          {templateOrder.map((kind) => (
            <Button
              key={kind}
              type="button"
              size="sm"
              variant={activeTemplate === kind ? "default" : "outline"}
              aria-pressed={activeTemplate === kind}
              onClick={() => setTemplate(kind)}
              data-testid={`sms-from-phone-template-${kind}`}
            >
              {TEMPLATES[kind].label}
            </Button>
          ))}
        </div>
        {showAddVisitLink && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void requestVisitLink()}
            disabled={visitLinkState === "loading"}
            data-testid="sms-from-phone-add-visit-link"
          >
            <Link2 aria-hidden="true" />
            {SMS_FROM_PHONE_TEXTS.addVisitLink}
          </Button>
        )}
        <SendSmsFromPhone phone={recipient.phone} body={body} />
      </CardContent>
    </Card>
  );
}

/** Zdarzenie, po którym salon może chcieć napisać do klienta. */
export type FollowUpSmsKind = "cancelled" | "rescheduled";

const FOLLOW_UP_TEMPLATES: Record<FollowUpSmsKind, { title: string; build: (p: PhoneSmsParams) => string }> = {
  cancelled: { title: SMS_FROM_PHONE_TEXTS.cancelledToastTitle, build: buildPhoneCancelledSms },
  rescheduled: { title: SMS_FROM_PHONE_TEXTS.rescheduledToastTitle, build: buildPhoneRescheduledSms },
};

/** Wizyta w chwili odwołania albo przeniesienia (stan sprzed zmiany). */
export type FollowUpSmsAppointment = SmsAppointment & { status: string };

/** Numer i treść SMS do komunikatu po odwołaniu albo przeniesieniu. */
export interface FollowUpSms {
  kind: FollowUpSmsKind;
  phone: string | null;
  body: string;
}

/**
 * SMS do klienta po odwołaniu albo przeniesieniu wizyty przez salon albo null,
 * gdy komunikatu nie pokazujemy:
 * - tryb SMS salonu wyłączony, w trakcie ładowania albo nieodczytany (`info` null),
 * - wizyta nie była zaplanowana ani potwierdzona,
 * - pracownik przy cudzej wizycie (przy przeniesieniu liczy się pracownik
 *   po zmianie — `employeeId` przekazuje wołający),
 * - termin (przy przeniesieniu: nowy) już minął — informacja o przeszłej
 *   wizycie nic klientowi nie daje,
 * - wizyta bez klienta i bez gościa (nie ma do kogo pisać).
 */
export function followUpSms(
  info: SmsFromPhoneInfo | null,
  kind: FollowUpSmsKind,
  appointment: FollowUpSmsAppointment,
  startTime: Date,
  now: Date = new Date()
): FollowUpSms | null {
  if (!info) return null;
  if (!ACTIVE_STATUSES.includes(appointment.status)) return null;
  if (!canSendSmsForAppointment(info, appointment.employeeId)) return null;
  if (startTime.getTime() <= now.getTime()) return null;

  const recipient = smsRecipient(appointment);
  if (!recipient.name && !recipient.phone) return null;

  const body = FOLLOW_UP_TEMPLATES[kind].build({
    clientName: recipient.name,
    salonName: info.salonName,
    salonSlug: info.salonSlug,
    startTime,
  });
  return { kind, phone: recipient.phone, body };
}

/**
 * Wizyta w kształcie potrzebnym do SMS. Lista wizyt (kalendarz) nie ma
 * telefonów — numer daje dopiero `fetchRescheduledSms` ze szczegółów wizyty.
 */
interface CalendarSmsAppointment {
  status: string;
  client?: { firstName: string; phone?: string | null } | null;
  guestName?: string | null;
  guestPhone?: string | null;
}

/**
 * SMS po przeniesieniu wizyty w kalendarzu: nowy termin i pracownik po
 * zmianie (pracownik, który oddał wizytę komuś innemu, przycisków nie dostaje).
 */
export function rescheduledSms(
  info: SmsFromPhoneInfo | null,
  appointment: CalendarSmsAppointment,
  newEmployeeId: string,
  newStartTime: Date
): FollowUpSms | null {
  return followUpSms(
    info,
    "rescheduled",
    {
      status: appointment.status,
      employeeId: newEmployeeId,
      client: appointment.client
        ? { firstName: appointment.client.firstName, phone: appointment.client.phone ?? null }
        : null,
      guestName: appointment.guestName ?? null,
      guestPhone: appointment.guestPhone ?? null,
    },
    newStartTime
  );
}

/** Odpowiedź GET /api/appointments/[id] — tylko pola adresata SMS. */
interface AppointmentContactResponse {
  success?: boolean;
  data?: {
    guestName?: string | null;
    guestPhone?: string | null;
    client?: { firstName?: string | null; phone?: string | null } | null;
  } | null;
}

/** Limit czasu odczytu szczegółów wizyty dla komunikatu SMS po przeniesieniu. */
export const RESCHEDULED_SMS_DETAIL_TIMEOUT_MS = 5000;

/**
 * SMS po przeniesieniu wizyty z kalendarza. Lista wizyt nie wysyła telefonów
 * (minimalizacja danych), więc numer adresata bierzemy ze szczegółów wizyty —
 * tylko wtedy, gdy komunikat w ogóle się pokaże (tryb SMS, status, pracownik
 * po zmianie, przyszły termin, jest adresat). Błąd odczytu szczegółów nie
 * gubi komunikatu: zostaje treść bez numeru (samo „Kopiuj treść”). Odczyt ma
 * limit czasu (`RESCHEDULED_SMS_DETAIL_TIMEOUT_MS`): przerwanie trafia do catch.
 */
export async function fetchRescheduledSms(
  info: SmsFromPhoneInfo | null,
  appointmentId: string,
  appointment: CalendarSmsAppointment,
  newEmployeeId: string,
  newStartTime: Date
): Promise<FollowUpSms | null> {
  const withoutPhone = rescheduledSms(
    info,
    { status: appointment.status, client: appointment.client ?? null, guestName: appointment.guestName ?? null },
    newEmployeeId,
    newStartTime
  );
  if (!withoutPhone) return null;
  try {
    const res = await fetch(`/api/appointments/${encodeURIComponent(appointmentId)}`, {
      signal: AbortSignal.timeout(RESCHEDULED_SMS_DETAIL_TIMEOUT_MS),
    });
    if (!res.ok) return withoutPhone;
    const body = (await res.json()) as AppointmentContactResponse | null;
    const detail = body?.success === true ? body.data : null;
    if (!detail) return withoutPhone;
    const client = detail.client
      ? { firstName: detail.client.firstName ?? "", phone: detail.client.phone ?? null }
      : null;
    return (
      rescheduledSms(
        info,
        {
          status: appointment.status,
          client,
          guestName: detail.guestName ?? null,
          guestPhone: detail.guestPhone ?? null,
        },
        newEmployeeId,
        newStartTime
      ) ?? withoutPhone
    );
  } catch {
    return withoutPhone;
  }
}

/**
 * Komunikat z przyciskami „Otwórz SMS” / „Kopiuj treść” po odwołaniu albo
 * przeniesieniu. Osobny od komunikatu o wyniku operacji, żeby jego treść
 * i czas wyświetlania (np. ostrzeżenie o zwrocie bez auto-zamknięcia) zostały
 * bez zmian.
 */
export function showSmsFromPhoneToast(sms: FollowUpSms): void {
  toast(FOLLOW_UP_TEMPLATES[sms.kind].title, {
    id: SMS_TOAST_ID,
    description: <SendSmsFromPhone phone={sms.phone} body={sms.body} />,
    duration: SMS_TOAST_DURATION_MS,
    closeButton: true,
  });
}
