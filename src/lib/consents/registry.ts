/**
 * Rejestr zgód klienta (tabela `client_consents`, migracja 0025): zapis,
 * wycofanie, sprawdzenie i lista zgód. Wyłącznie przez `forSalon` (rola bez
 * BYPASSRLS, kontekst salonu) z jawnym `eq(salonId)` w każdym zapytaniu.
 *
 * Zasady dowodu (wzór: zgoda na dane o zdrowiu, `src/lib/health-data-consent.ts`):
 * - czas udzielenia i wycofania nadaje baza (`now()`), konto zapisującego
 *   i wycofującego — sesja w trasie; nic z treści żądania;
 * - wiersz po zapisie się nie zmienia, poza jednorazowym wycofaniem
 *   (`UPDATE … WHERE withdrawn_at IS NULL`); ponowna zgoda = nowy wiersz;
 * - aktywna zgoda na (klient, cel, kanał) jest jedna: drugi zapis to brak
 *   zmiany (`ON CONFLICT DO NOTHING` na indeksie aktywnych).
 *
 * Log: tylko liczniki i id salonu, nigdy token, telefon ani e-mail.
 */
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { clientMatchEmailKey } from "@/lib/consents/contact";
import { logger } from "@/lib/logger";
import { cardEmailMatches, cardPhoneMatches } from "@/lib/online-booking-block";
import { clientConsents, clients, salons } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { resolveConsentUnsubscribeToken } from "@/lib/server/system";
import {
  CLIENT_CONSENT_PURPOSES_WITH_CHANNEL,
  CONSENT_UNSUBSCRIBE_TOKEN_PATTERN,
  type ClientConsentChannel,
  type ClientConsentPurpose,
  type ClientConsentSource,
  type ClientConsentWithdrawalSource,
} from "./constants";
import { SLOT_OFFERS_BOOKING_VERSION } from "./texts";

/** Długość tokenu wypisania w bajtach (base64url: 43 znaki). */
const UNSUBSCRIBE_TOKEN_BYTES = 32;

/** Nowy token wypisania: 256 losowych bitów z generatora kryptograficznego. */
export function generateUnsubscribeToken(): string {
  return randomBytes(UNSUBSCRIBE_TOKEN_BYTES).toString("base64url");
}

/** Czy cel ma kanał wysyłki (dla celu bez kanału `channel` = NULL). */
export function purposeHasChannel(purpose: ClientConsentPurpose): boolean {
  return CLIENT_CONSENT_PURPOSES_WITH_CHANNEL.includes(purpose);
}

export type GrantConsentInput = {
  clientId: string;
  purpose: ClientConsentPurpose;
  /** Kanały celu z kanałem (co najmniej jeden); dla celu bez kanału pusta lista. */
  channels: readonly ClientConsentChannel[];
  source: ClientConsentSource;
  /** Konto personelu z sesji; wymagane wtedy i tylko wtedy, gdy `source = personel`. */
  recordedBy: string | null;
  contentVersion: string;
};

export type GrantConsentResult = {
  /** Nowe wiersze (aktywna zgoda na ten kanał już była = brak wiersza). */
  created: number;
};

/**
 * Zapisuje zgodę w transakcji salonu (`tx` z `forSalon(salonId).raw`). Jeden
 * wiersz na kanał (cel bez kanału: jeden wiersz z `channel = NULL`).
 * Kartę klienta w `salonId` musi sprawdzić wołający.
 *
 * @throws Error przy sprzecznych danych (kanały a cel, konto a źródło) —
 *   to błąd programisty, nie wejście użytkownika; CHECK w bazie i tak odrzuci.
 */
export async function grantConsentsInTx(
  tx: DbTx,
  salonId: string,
  input: GrantConsentInput
): Promise<GrantConsentResult> {
  const withChannel = purposeHasChannel(input.purpose);
  if (withChannel && input.channels.length === 0) {
    throw new Error("grantConsentsInTx: cel z kanałem wymaga co najmniej jednego kanału");
  }
  if (!withChannel && input.channels.length > 0) {
    throw new Error("grantConsentsInTx: cel bez kanału nie przyjmuje kanałów");
  }
  if ((input.source === "personel") !== Boolean(input.recordedBy)) {
    throw new Error("grantConsentsInTx: konto zapisującego wtedy i tylko wtedy, gdy zapisuje personel");
  }

  const channels: (ClientConsentChannel | null)[] = withChannel ? [...new Set(input.channels)] : [null];
  const rows = await tx
    .insert(clientConsents)
    .values(
      channels.map((channel) => ({
        salonId,
        clientId: input.clientId,
        purpose: input.purpose,
        channel,
        source: input.source,
        recordedBy: input.recordedBy,
        contentVersion: input.contentVersion,
        unsubscribeToken: generateUnsubscribeToken(),
      }))
    )
    .onConflictDoNothing()
    .returning({ id: clientConsents.id });
  return { created: rows.length };
}

export type WithdrawConsentInput = {
  clientId: string;
  /** Cel do wycofania; brak = wszystkie cele klienta (usunięcie karty). */
  purpose?: ClientConsentPurpose;
  source: ClientConsentWithdrawalSource;
  /** Konto personelu z sesji; wymagane wtedy i tylko wtedy, gdy `source = personel`. */
  withdrawnBy: string | null;
};

/**
 * Wycofuje aktywne zgody klienta (wszystkie kanały celu albo wszystkie cele)
 * w transakcji salonu. Wycofanej zgody nie zmienia (idempotentne).
 *
 * @returns liczba wycofanych wierszy.
 */
export async function withdrawConsentsInTx(
  tx: DbTx,
  salonId: string,
  input: WithdrawConsentInput
): Promise<number> {
  if ((input.source === "personel") !== Boolean(input.withdrawnBy)) {
    throw new Error("withdrawConsentsInTx: konto wycofującego wtedy i tylko wtedy, gdy wycofuje personel");
  }
  const rows = await tx
    .update(clientConsents)
    .set({ withdrawnAt: sql`now()`, withdrawnSource: input.source, withdrawnBy: input.withdrawnBy })
    .where(
      and(
        eq(clientConsents.salonId, salonId),
        eq(clientConsents.clientId, input.clientId),
        input.purpose ? eq(clientConsents.purpose, input.purpose) : undefined,
        isNull(clientConsents.withdrawnAt)
      )
    )
    .returning({ id: clientConsents.id });
  return rows.length;
}

/** Czy klient ma aktywną zgodę na cel (i kanał, gdy cel go ma). */
export async function isConsentActive(
  salonId: string,
  clientId: string,
  purpose: ClientConsentPurpose,
  channel: ClientConsentChannel | null
): Promise<boolean> {
  const rows = await forSalon(salonId).raw((tx) =>
    tx
      .select({ id: clientConsents.id })
      .from(clientConsents)
      .where(
        and(
          eq(clientConsents.salonId, salonId),
          eq(clientConsents.clientId, clientId),
          eq(clientConsents.purpose, purpose),
          channel === null ? isNull(clientConsents.channel) : eq(clientConsents.channel, channel),
          isNull(clientConsents.withdrawnAt)
        )
      )
      .limit(1)
  );
  return rows.length > 0;
}

/** Wpis zgody w karcie klienta: bez tokenu i bez identyfikatorów kont. */
export type ClientConsentEntry = {
  id: string;
  purpose: string;
  channel: string | null;
  source: string;
  contentVersion: string;
  grantedAt: Date;
  withdrawnAt: Date | null;
  withdrawnSource: string | null;
};

/** Zgody klienta (aktywne i wycofane), najnowsze pierwsze. */
export async function listClientConsents(salonId: string, clientId: string): Promise<ClientConsentEntry[]> {
  return forSalon(salonId).raw((tx) =>
    tx
      .select({
        id: clientConsents.id,
        purpose: clientConsents.purpose,
        channel: clientConsents.channel,
        source: clientConsents.source,
        contentVersion: clientConsents.contentVersion,
        grantedAt: clientConsents.grantedAt,
        withdrawnAt: clientConsents.withdrawnAt,
        withdrawnSource: clientConsents.withdrawnSource,
      })
      .from(clientConsents)
      .where(and(eq(clientConsents.salonId, salonId), eq(clientConsents.clientId, clientId)))
      .orderBy(desc(clientConsents.grantedAt), asc(clientConsents.channel))
  );
}

export type UnsubscribeResult =
  | { status: "withdrawn"; purpose: string; salonName: string }
  | { status: "invalid" };

/**
 * Wypisanie linkiem: token → zgoda i salon (wyjście systemowe, tylko odczyt),
 * potem wycofanie wszystkich aktywnych kanałów tego celu u tego klienta przez
 * `forSalon(salonId)`. Idempotentne: zgoda już wycofana daje ten sam wynik.
 * Wynik nie niesie danych klienta, tylko cel i nazwę salonu.
 */
export async function withdrawByUnsubscribeToken(token: unknown): Promise<UnsubscribeResult> {
  if (typeof token !== "string" || !CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token)) {
    return { status: "invalid" };
  }
  const target = await resolveConsentUnsubscribeToken(token);
  if (!target) return { status: "invalid" };

  const { salonId, clientId } = target;
  const purpose = target.purpose as ClientConsentPurpose;
  const { withdrawn, salonName } = await forSalon(salonId).raw(async (tx) => {
    // Bez karty (usunięta) zgoda jest już wycofana — CHECK client_consents_active_has_client.
    const count = clientId
      ? await withdrawConsentsInTx(tx, salonId, { clientId, purpose, source: "link", withdrawnBy: null })
      : 0;
    const [salon] = await tx.select({ name: salons.name }).from(salons).where(eq(salons.id, salonId)).limit(1);
    return { withdrawn: count, salonName: salon?.name ?? "" };
  });
  logger.info("[Consents] unsubscribe", { salonId, purpose, withdrawn });
  return { status: "withdrawn", purpose, salonName };
}

/** Kontakt z formularza rezerwacji online. */
export type BookingConsentContact =
  | {
      kind: "guest";
      name: string;
      /** Telefon w E.164 (po walidacji schematu żądania). */
      phone: string;
      email: string | null;
    }
  | {
      kind: "account";
      name: string;
      /** Zweryfikowany e-mail konta (`verifiedClientMatchEmail`). */
      verifiedEmail: string;
    };

export type BookingConsentResult = {
  clientId: string;
  channels: ClientConsentChannel[];
  createdCard: boolean;
  created: number;
};

function splitName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] || "Klient", lastName: parts.slice(1).join(" ") };
}

/**
 * Zgoda na wiadomości o wolnych terminach zaznaczona przy rezerwacji online.
 *
 * Zgoda wymaga karty klienta (do niej należy i z niej wiadomość weźmie
 * numer albo adres). Karta w salonie:
 * - gość: najstarsza karta z tym samym numerem (te same postaci numeru co
 *   blokada rezerwacji online); kanał `sms`, a `email` tylko, gdy e-mail
 *   z formularza jest na karcie (albo karta powstała teraz) — inaczej zgoda
 *   dotyczyłaby adresu, którego klient nie podał;
 * - zalogowany klient: karta ze zweryfikowanym e-mailem konta; kanał `email`.
 * Brak karty = nowa karta z imieniem i kontaktem z formularza.
 *
 * Jedna transakcja salonu: karta i zgoda powstają razem albo wcale.
 */
export async function recordBookingSlotOffersConsent(
  salonId: string,
  contact: BookingConsentContact
): Promise<BookingConsentResult> {
  return forSalon(salonId).raw(async (tx) => {
    const match = contact.kind === "guest" ? cardPhoneMatches(contact.phone) : cardEmailMatches(contact.verifiedEmail);
    const [existing] = await tx
      .select({ id: clients.id, email: clients.email })
      .from(clients)
      .where(and(eq(clients.salonId, salonId), match))
      .orderBy(asc(clients.createdAt), asc(clients.id))
      .limit(1);

    let clientId: string;
    let cardEmail: string | null;
    let createdCard = false;
    if (existing) {
      clientId = existing.id;
      cardEmail = existing.email;
    } else {
      const { firstName, lastName } = splitName(contact.name);
      const email = contact.kind === "guest" ? contact.email : contact.verifiedEmail;
      const [card] = await tx
        .insert(clients)
        .values({
          salonId,
          firstName,
          lastName,
          phone: contact.kind === "guest" ? contact.phone : null,
          email,
        })
        .returning({ id: clients.id });
      if (!card) throw new Error("recordBookingSlotOffersConsent: brak karty po zapisie");
      clientId = card.id;
      cardEmail = email;
      createdCard = true;
    }

    const channels: ClientConsentChannel[] = [];
    if (contact.kind === "guest") {
      channels.push("sms");
      const formEmail = clientMatchEmailKey(contact.email);
      if (formEmail && formEmail === clientMatchEmailKey(cardEmail)) channels.push("email");
    } else {
      channels.push("email");
    }

    const { created } = await grantConsentsInTx(tx, salonId, {
      clientId,
      purpose: "okienka",
      channels,
      source: "rezerwacja",
      recordedBy: null,
      contentVersion: SLOT_OFFERS_BOOKING_VERSION,
    });
    return { clientId, channels, createdCard, created };
  });
}
