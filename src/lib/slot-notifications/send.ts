/**
 * Powiadomienie klientek o okienku (wolnym terminie ogłoszonym przez salon):
 * dobór odbiorców, zgoda, limit częstotliwości, ślad i wysyłka e-maila.
 *
 * Zasady (ocena prawna okienek, warunki 1–6; warunki CRCO z recenzji #728):
 * - o odbiorcy decyduje WYŁĄCZNIE zgoda „okienka” na kanał e-mail, sprawdzana
 *   tą samą regułą co `isConsentSendableToCard` (`findSendableConsentInTx`)
 *   tuż przed każdą wiadomością. Lista oczekujących i ulubione wskazują tylko,
 *   do kogo w ogóle zajrzeć; same nie dają podstawy do wysyłki;
 * - każda wiadomość ma link wypisania tej zgody, na podstawie której idzie,
 *   oraz nagłówki `List-Unsubscribe` i `List-Unsubscribe-Post` (wypisanie jednym
 *   kliknięciem w programie pocztowym, ta sama zgoda; w adresie osobny podpisany
 *   token, nigdy stały token wypisania — `src/lib/consents/one-click-token.ts`);
 * - limit: najwyżej 1 wiadomość na dobę salonu i 2 w tygodniu kalendarzowym
 *   do jednej karty. Dobowy pilnuje indeks unikalny (dwa równoległe żądania
 *   tej samej doby — drugie czeka na indeks, dostaje konflikt, nie zapisze
 *   śladu i nie wyśle). Tygodniowy liczy ślad w tej samej transakcji
 *   (READ COMMITTED), więc sam nie jest odporny na wyścig. Wyścigu nie ma,
 *   bo: doba salonu liczy się RAZ, na starcie żądania (`now` z trasy), i każdy
 *   wiersz śladu jednego żądania ma tę dobę; start jest zablokowany od 21:00
 *   do 8:00, a pętla przerywa wysyłkę z chwilą wejścia w ciszę, więc dwa
 *   żądania z różnych dób nie biegną naraz; równoległe żądania tej samej doby
 *   rozstrzyga indeks dobowy. Próg zmiany (wtedy `pg_advisory_xact_lock` na
 *   (salon, karta) przed odczytem licznika): zmiana godzin ciszy, wysyłka
 *   z harmonogramu albo kolejki, `SLOT_OFFER_MAX_RECIPIENTS` > 200 albo
 *   odmrożenie ulubionych;
 * - godziny ciszy (21:00–8:00) sprawdza trasa na starcie i ta pętla przed
 *   każdą wiadomością: żądanie zaczęte o 20:59 kończy wysyłkę o 21:00,
 *   pozostałe karty liczą się jako pominięte (bez śladu, limit nie przepada);
 * - ślad (`slot_offer_sends`) powstaje PRZED wysyłką: nieudana wysyłka też
 *   zużywa limit (raczej mniej wiadomości niż więcej);
 * - salon demo odcina trasa; `sendEmail` dodatkowo pomija salon demo.
 *
 * Kanał: tylko e-mail. SMS (koszt salonu, dostawca) i push (zgoda nie ma
 * kanału push) to osobne kroki.
 *
 * Log: tylko liczniki i id salonu — nigdy adres, token ani id klientki.
 */
import { and, eq, gte, isNull, lte, not, or, sql } from "drizzle-orm";
import { linkOrigin, consentUnsubscribeUrl } from "@/lib/consents/links";
import { consentListUnsubscribeHeaders } from "@/lib/consents/one-click-token";
import { findSendableConsentInTx } from "@/lib/consents/registry";
import { sendEmail } from "@/lib/email";
import { isModuleFrozen } from "@/lib/features";
import { logger } from "@/lib/logger";
import { sameCustomerOnlineBookingBlocked } from "@/lib/online-booking-block";
import { dayKeyInSalonZone, mondayOfDayKey, salonWallClockToInstant } from "@/lib/salon-clock";
import { clients, favoriteSalons, slotOfferSends, user, waitingList } from "@/lib/schema";
import { getSalonModules } from "@/lib/server/modules";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { slotAnnouncementUrl, type SlotRequest } from "@/lib/slot-announcements/slot-link";
import { isWaitingListSmsQuietTime } from "@/lib/waiting-list";
import {
  SLOT_OFFER_EMAIL_TEMPLATE_VERSION,
  SLOT_OFFER_MAX_RECIPIENTS,
  SLOT_OFFER_WEEKLY_LIMIT,
} from "./constants";
import { renderSlotOfferEmail } from "./email";

/** Cel i kanał zgody, na podstawie której idzie wiadomość o okienku. */
const PURPOSE = "okienka" as const;
const CHANNEL = "email" as const;

/** Brak adresu aplikacji do linków (NEXT_PUBLIC_APP_URL poza https): wysyłka niemożliwa. */
export class SlotOfferLinkError extends Error {
  constructor() {
    super("Brak adresu aplikacji do linków w wiadomości");
    this.name = "SlotOfferLinkError";
  }
}

export interface SlotOfferSalon {
  id: string;
  name: string;
  slug: string | null;
}

export interface NotifySlotOfferInput {
  salon: SlotOfferSalon;
  slot: SlotRequest;
  /** Nazwa usługi z ogłoszenia albo null (dowolna usługa, która się zmieści). */
  serviceName: string | null;
  /** Konto personelu, które wysyła (ślad: kto). */
  sentBy: string;
  /** Chwila startu żądania: z niej doba salonu i tydzień limitu (stałe dla całego żądania). */
  now?: Date;
  /**
   * Zegar do sprawdzania ciszy przed każdą wiadomością (domyślnie bieżący czas).
   * Osobno od `now`, bo wysyłka do 200 kart trwa: `now` jest chwilą startu.
   */
  clock?: () => Date;
}

/** Wynik jednego ogłoszenia: same liczby, bez danych klientek. */
export interface NotifySlotOfferResult {
  /** Karty z listy oczekujących i ulubionych przed sprawdzeniem zgody. */
  candidates: number;
  sent: number;
  /** Bez aktywnej zgody na e-mail albo z adresem zmienionym po zgodzie. */
  skippedNoConsent: number;
  /** Limit dobowy albo tygodniowy tego salonu już wykorzystany. */
  skippedLimit: number;
  /** Ślad zapisany, wysyłka nie wyszła (limit zużyty). */
  failed: number;
  /** Karty nieobsłużone, bo w trakcie wysyłki zaczęła się cisza 21:00–8:00 (bez śladu). */
  skippedQuietHours: number;
}

/**
 * Karty, do których warto zajrzeć: otwarte wpisy listy oczekujących pasujące
 * do usługi (wpis bez usługi pasuje do każdej) oraz — gdy moduł ulubionych
 * działa — karty z adresem e-mail zweryfikowanego konta, które ma salon
 * w ulubionych. Bez kart z blokadą rezerwacji online. Kolejność stała (id),
 * najwyżej `SLOT_OFFER_MAX_RECIPIENTS`.
 */
export async function listSlotOfferCandidates(salonId: string, serviceId: string | null): Promise<string[]> {
  const modules = await getSalonModules(salonId);
  const gate = forSalon(salonId);
  const ids = new Set<string>();

  if (modules.waitingList) {
    const rows = await gate.raw((tx) =>
      tx
        .selectDistinct({ clientId: waitingList.clientId })
        .from(waitingList)
        .innerJoin(clients, and(eq(clients.id, waitingList.clientId), eq(clients.salonId, salonId)))
        .where(
          and(
            eq(waitingList.salonId, salonId),
            isNull(waitingList.accepted),
            serviceId === null ? undefined : or(eq(waitingList.serviceId, serviceId), isNull(waitingList.serviceId)),
            not(sameCustomerOnlineBookingBlocked(salonId))
          )
        )
        .orderBy(waitingList.clientId)
        .limit(SLOT_OFFER_MAX_RECIPIENTS)
    );
    for (const row of rows) ids.add(row.clientId);
  }

  // Ulubione są dziś zamrożone (features.ts, hardOff): gałąź czeka na odmrożenie.
  if (modules.favoriteSalons && !isModuleFrozen("favoriteSalons")) {
    const rows = await gate.raw((tx) =>
      tx
        .selectDistinct({ clientId: clients.id })
        .from(favoriteSalons)
        .innerJoin(user, and(eq(user.id, favoriteSalons.clientUserId), eq(user.emailVerified, true)))
        .innerJoin(
          clients,
          and(eq(clients.salonId, salonId), sql`lower(trim(${clients.email})) = lower(trim(${user.email}))`)
        )
        .where(and(eq(favoriteSalons.salonId, salonId), not(sameCustomerOnlineBookingBlocked(salonId))))
        .orderBy(clients.id)
        .limit(SLOT_OFFER_MAX_RECIPIENTS)
    );
    for (const row of rows) ids.add(row.clientId);
  }

  return [...ids].sort().slice(0, SLOT_OFFER_MAX_RECIPIENTS);
}

type Reservation =
  | { kind: "ok"; contact: string; unsubscribeUrl: string; unsubscribeHeaders: Record<string, string> | null }
  | { kind: "no_consent" }
  | { kind: "limit" };

interface ReserveParams {
  salonId: string;
  clientId: string;
  slotStart: Date;
  serviceId: string | null;
  salonDay: string;
  weekStart: string;
  sentBy: string;
}

/**
 * Jedna transakcja salonu tuż przed wiadomością: zgoda na kontakt z karty,
 * licznik tygodnia i zapis śladu. Zapis odrzucony przez indeks dobowy = limit.
 */
async function reserveSend(tx: DbTx, p: ReserveParams): Promise<Reservation> {
  const consent = await findSendableConsentInTx(tx, p.salonId, p.clientId, PURPOSE, CHANNEL);
  if (!consent) return { kind: "no_consent" };
  const unsubscribeUrl = consentUnsubscribeUrl(consent.unsubscribeToken);
  if (!unsubscribeUrl) throw new SlotOfferLinkError();
  // Bez sekretu do podpisu nagłówków nie ma; link wypisania w treści wystarcza.
  const unsubscribeHeaders = consentListUnsubscribeHeaders(p.salonId, consent.consentId);

  const [week] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(slotOfferSends)
    .where(
      and(
        eq(slotOfferSends.salonId, p.salonId),
        eq(slotOfferSends.clientId, p.clientId),
        gte(slotOfferSends.salonDay, p.weekStart),
        lte(slotOfferSends.salonDay, p.salonDay)
      )
    );
  if ((week?.count ?? 0) >= SLOT_OFFER_WEEKLY_LIMIT) return { kind: "limit" };

  const inserted = await tx
    .insert(slotOfferSends)
    .values({
      salonId: p.salonId,
      clientId: p.clientId,
      consentId: consent.consentId,
      channel: CHANNEL,
      slotStart: p.slotStart,
      serviceId: p.serviceId,
      salonDay: p.salonDay,
      sentBy: p.sentBy,
      templateVersion: SLOT_OFFER_EMAIL_TEMPLATE_VERSION,
    })
    .onConflictDoNothing()
    .returning({ id: slotOfferSends.id });
  if (inserted.length === 0) return { kind: "limit" };
  return { kind: "ok", contact: consent.contact, unsubscribeUrl, unsubscribeHeaders };
}

/** Minuty od północy z `HH:MM` (format sprawdza trasa). */
function minutesOf(time: string): number {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

/**
 * Wysyła e-mail o okienku do każdej karty z puli, która ma zgodę i wolny limit.
 * Po kolei: zgoda i limit sprawdzane tuż przed każdą wiadomością.
 *
 * @throws SlotOfferLinkError — brak adresu aplikacji do linków (nic nie wysłano).
 */
export async function notifySlotOffer(input: NotifySlotOfferInput): Promise<NotifySlotOfferResult> {
  const now = input.now ?? new Date();
  const salonId = input.salon.id;
  const origin = linkOrigin();
  if (!origin) throw new SlotOfferLinkError();

  const bookingUrl = slotAnnouncementUrl(origin, input.salon, input.slot);
  const slotStart = salonWallClockToInstant(input.slot.date, minutesOf(input.slot.time));
  const salonDay = dayKeyInSalonZone(now);
  const weekStart = mondayOfDayKey(salonDay);

  const candidates = await listSlotOfferCandidates(salonId, input.slot.serviceId);
  const result: NotifySlotOfferResult = {
    candidates: candidates.length,
    sent: 0,
    skippedNoConsent: 0,
    skippedLimit: 0,
    failed: 0,
    skippedQuietHours: 0,
  };

  const clock = input.clock ?? (() => new Date());
  const gate = forSalon(salonId);
  for (const [index, clientId] of candidates.entries()) {
    // Cisza przed ŚLADEM, nie tylko przed e-mailem: karta pominięta przez ciszę nie traci limitu.
    if (isWaitingListSmsQuietTime(clock())) {
      result.skippedQuietHours = candidates.length - index;
      break;
    }
    const reservation = await gate.raw((tx) =>
      reserveSend(tx, {
        salonId,
        clientId,
        slotStart,
        serviceId: input.slot.serviceId,
        salonDay,
        weekStart,
        sentBy: input.sentBy,
      })
    );
    if (reservation.kind === "no_consent") {
      result.skippedNoConsent += 1;
      continue;
    }
    if (reservation.kind === "limit") {
      result.skippedLimit += 1;
      continue;
    }

    const email = renderSlotOfferEmail({
      salonName: input.salon.name,
      date: input.slot.date,
      time: input.slot.time,
      serviceName: input.serviceName,
      bookingUrl,
      unsubscribeUrl: reservation.unsubscribeUrl,
    });
    const sent = await sendEmail({
      to: reservation.contact,
      subject: email.subject,
      html: email.html,
      text: email.text,
      salonId,
      clientId,
      headers: reservation.unsubscribeHeaders ?? undefined,
    });
    if (sent.success) result.sent += 1;
    else result.failed += 1;
  }

  logger.info("[Slot Notifications] Slot offer sent", { salonId, ...result });
  return result;
}
