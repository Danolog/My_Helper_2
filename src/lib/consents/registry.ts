/**
 * Rejestr zgód klienta (tabela `client_consents`, migracja 0025): zapis,
 * wycofanie, sprawdzenie i lista zgód. Wyłącznie przez `forSalon` (rola bez
 * BYPASSRLS, kontekst salonu) z jawnym `eq(salonId)` w każdym zapytaniu.
 *
 * Zasady dowodu (wzór: zgoda na dane o zdrowiu, `src/lib/health-data-consent.ts`):
 * - czas udzielenia i wycofania nadaje baza (`now()`), konto zapisującego
 *   i wycofującego — sesja w trasie; nic z treści żądania;
 * - wiersz po zapisie się nie zmienia, poza jednorazowym wycofaniem
 *   (`UPDATE … WHERE withdrawn_at IS NULL`) i jednorazowym potwierdzeniem
 *   (`UPDATE … WHERE confirmed_at IS NULL`); ponowna zgoda = nowy wiersz.
 *   Jedyna dodatkowa zmiana to unieważnienie tokenu potwierdzenia (na NULL).
 *   Wyzwalacz w bazie odrzuca każdą inną zmianę (migracja 0025);
 * - zgoda aktywna = potwierdzona i niewycofana. Zgoda gościa z rezerwacji
 *   czeka na potwierdzenie właściciela numeru (podrobienie zgody na cudzy
 *   numer). Jedyna droga: jednorazowy link `/potwierdz/<token>` z SMS-a
 *   wysłanego systemowo na ten numer. Aplikacja nigdy nie pokazuje go
 *   personelowi: w bazie jest tylko skrót tokenu, w historii SMS-ów treść bez
 *   linku, a gdy SMS nie wyszedł, token jest unieważniany. Najwyżej 30 dni;
 *   bez potwierdzenia zgoda wygasa. Klient, który chce wiadomości, prosi salon
 *   i personel zapisuje zgodę sam, ze swoim kontem jako autorem;
 * - aktywna potwierdzona zgoda na (klient, cel, kanał) jest jedna: drugi zapis
 *   to brak zmiany (`ON CONFLICT DO NOTHING` na indeksie aktywnych).
 *
 * Log: tylko liczniki i id salonu, nigdy token, telefon ani e-mail.
 */
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { logger } from "@/lib/logger";
import { cardEmailMatches, cardPhoneMatches } from "@/lib/online-booking-block";
import { clientConsents, clients, salons } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { resolveConsentConfirmToken, resolveConsentUnsubscribeToken } from "@/lib/server/system";
import {
  CLIENT_CONSENT_PURPOSES,
  CLIENT_CONSENT_PURPOSES_WITH_CHANNEL,
  isPhotoConsentPurpose,
  PHOTO_CONSENT_PURPOSES,
  CONSENT_CONFIRMATION_TTL_MS,
  CONSENT_UNSUBSCRIBE_TOKEN_PATTERN,
  type ChannelConsentPurpose,
  type ChannellessConsentPurpose,
  type ClientConsentChannel,
  type ClientConsentPurpose,
  type ClientConsentSource,
  type ClientConsentWithdrawalSource,
} from "./constants";
import { generateConfirmToken, hashConfirmToken, isConfirmTokenShape } from "./confirm-token";
import { cardContactFor, consentContactHash, consentContactMatchesCard, type ConsentCardContact } from "./contact";
import { verifyOneClickToken } from "./one-click-token";
import { SLOT_OFFERS_BOOKING_VERSION } from "./texts";

export { generateConfirmToken } from "./confirm-token";

/** Długość tokenu wypisania w bajtach (base64url: 43 znaki). */
const UNSUBSCRIBE_TOKEN_BYTES = 32;

/** Nowy token wypisania: 256 losowych bitów z generatora kryptograficznego. */
export function generateUnsubscribeToken(): string {
  return randomBytes(UNSUBSCRIBE_TOKEN_BYTES).toString("base64url");
}

/** Najwcześniejszy `granted_at`, przy którym zgodę da się jeszcze potwierdzić. */
function confirmableSince(now: Date): Date {
  return new Date(now.getTime() - CONSENT_CONFIRMATION_TTL_MS);
}

/** Kod błędu Postgresa z błędu Drizzle (kod bywa w `cause`). */
function pgErrorCode(error: unknown): string | undefined {
  let current = error as { code?: unknown; cause?: unknown } | null;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current.code === "string") return current.code;
    current = current.cause as { code?: unknown; cause?: unknown } | null;
  }
  return undefined;
}

/** Czy cel ma kanał wysyłki (dla celu bez kanału `channel` = NULL). */
export function purposeHasChannel(purpose: ClientConsentPurpose): boolean {
  return (CLIENT_CONSENT_PURPOSES_WITH_CHANNEL as readonly ClientConsentPurpose[]).includes(purpose);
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
  /**
   * Potwierdzona przy zapisie (personel, konto ze zweryfikowanym e-mailem
   * na kanale e-mail). `false` = wiersz niepotwierdzony z tokenem potwierdzenia.
   */
  confirmed: boolean;
  /** Wizyta, przy której rezerwacji zapisano zgodę (kontekst dowodu). */
  appointmentId?: string | null;
  /**
   * Kontakt, którego dotyczy zgoda, w chwili zgody: numer dla SMS, adres dla
   * e-maila (personel: kontakt karty; rezerwacja: numer gościa albo
   * zweryfikowany e-mail konta). Do bazy idzie tylko skrót znormalizowanego
   * kontaktu kanału (`contact_hash`, `./contact.ts`). Wołający sprawdza, że
   * kontakt każdego kanału jest poprawny.
   */
  contact: ConsentCardContact;
};

export type GrantedConsentRow = {
  id: string;
  channel: ClientConsentChannel | null;
  /**
   * SUROWY token potwierdzenia nowego wiersza niepotwierdzonego (w bazie jest
   * tylko jego skrót); null dla potwierdzonego. Wyłącznie dla wołającego,
   * do SMS-a w tym samym żądaniu — nie do odpowiedzi, logu ani bazy.
   */
  confirmToken: string | null;
};

export type GrantConsentResult = {
  /** Nowe wiersze (aktywna potwierdzona zgoda na ten kanał już była = brak wiersza). */
  created: number;
  rows: GrantedConsentRow[];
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
  if (input.source === "personel" && !input.confirmed) {
    throw new Error("grantConsentsInTx: zgoda zapisana przez personel jest potwierdzona przy zapisie");
  }

  const channels: (ClientConsentChannel | null)[] = withChannel ? [...new Set(input.channels)] : [null];
  // Surowe tokeny zostają w pamięci (wynik dla wołającego); do bazy idzie skrót.
  const prepared = channels.map((channel) => {
    // Zgoda z kanałem zawsze wiąże kontakt z chwili zgody (wyzwalacz w bazie i tak odrzuci wiersz bez skrótu).
    const contactHash = channel === null ? null : consentContactHash(channel, channel === "sms" ? input.contact.phone : input.contact.email);
    if (channel !== null && contactHash === null) {
      throw new Error(`grantConsentsInTx: brak poprawnego kontaktu dla kanału ${channel}`);
    }
    return { channel, contactHash, rawConfirmToken: input.confirmed ? null : generateConfirmToken() };
  });
  const rows = await tx
    .insert(clientConsents)
    .values(
      prepared.map(({ channel, contactHash, rawConfirmToken }) => ({
        salonId,
        clientId: input.clientId,
        purpose: input.purpose,
        channel,
        source: input.source,
        recordedBy: input.recordedBy,
        contentVersion: input.contentVersion,
        unsubscribeToken: generateUnsubscribeToken(),
        // Ten sam `now()` transakcji: potwierdzona przy zapisie ma confirmed_at = granted_at (CHECK).
        grantedAt: sql`now()`,
        confirmedAt: input.confirmed ? sql`now()` : null,
        confirmToken: rawConfirmToken ? hashConfirmToken(rawConfirmToken) : null,
        appointmentId: input.appointmentId ?? null,
        contactHash,
      }))
    )
    .onConflictDoNothing()
    .returning({ id: clientConsents.id, channel: clientConsents.channel });
  return {
    created: rows.length,
    rows: rows.map((row) => ({
      id: row.id,
      channel: row.channel as ClientConsentChannel | null,
      confirmToken: prepared.find((item) => item.channel === row.channel)?.rawConfirmToken ?? null,
    })),
  };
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
 * Wycofuje niewycofane zgody klienta (wszystkie kanały celu albo wszystkie
 * cele, także niepotwierdzone) w transakcji salonu. Wycofanej zgody nie
 * zmienia (idempotentne). Zgód na zdjęcie nie dotyka: ich wycofanie usuwa
 * zdjęcie i idzie wyłącznie przez `src/lib/visit-photos/consents.ts`
 * (wyzwalacz odrzuca wycofanie zgody na zdjęcie, które jeszcze istnieje).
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
        // Cel z typu `ClientConsentPurpose` nigdy nie jest celem zdjęcia; bez celu wykluczamy je jawnie.
        input.purpose
          ? eq(clientConsents.purpose, input.purpose)
          : notInArray(clientConsents.purpose, [...PHOTO_CONSENT_PURPOSES]),
        isNull(clientConsents.withdrawnAt)
      )
    )
    .returning({ id: clientConsents.id });
  return rows.length;
}

/**
 * Unieważnia tokeny potwierdzenia wskazanych wierszy (`confirm_token = NULL`),
 * gdy link nie dotarł na numer zgody (SMS nie wyszedł). Bez tokenu wiersz nie
 * da się potwierdzić i wygasa po 30 dniach. Jedyna zmiana tokenu, na jaką
 * pozwala wyzwalacz. Idempotentne.
 *
 * @returns liczba unieważnionych tokenów.
 */
export async function revokeConsentConfirmTokens(salonId: string, consentIds: readonly string[]): Promise<number> {
  if (consentIds.length === 0) return 0;
  const rows = await forSalon(salonId).raw((tx) =>
    tx
      .update(clientConsents)
      .set({ confirmToken: null })
      .where(
        and(
          eq(clientConsents.salonId, salonId),
          inArray(clientConsents.id, [...consentIds]),
          isNotNull(clientConsents.confirmToken)
        )
      )
      .returning({ id: clientConsents.id })
  );
  return rows.length;
}

/**
 * Czy klient ma aktywną (potwierdzoną i niewycofaną) zgodę na cel BEZ kanału.
 * Cele z kanałem (`okienka`) typ odrzuca: o wysyłce marketingowej decyduje
 * wyłącznie `isConsentSendableToCard` (zgoda na kontakt, który karta ma teraz).
 */
export async function isConsentActive(
  salonId: string,
  clientId: string,
  purpose: ChannellessConsentPurpose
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
          isNull(clientConsents.channel),
          isNotNull(clientConsents.confirmedAt),
          isNull(clientConsents.withdrawnAt)
        )
      )
      .limit(1)
  );
  return rows.length > 0;
}

/** Zgoda, na podstawie której wolno wysłać jedną wiadomość (wynik `findSendableConsent`). */
export type SendableConsent = {
  consentId: string;
  /** Token linku `/wypisz#<token>` tej zgody: wiadomość musi go mieć. */
  unsubscribeToken: string;
  /** Kontakt z karty (numer albo adres), na który idzie wiadomość: zgodny ze skrótem zgody. */
  contact: string;
};

/**
 * Zgoda pozwalająca wysłać klientowi wiadomość celu `purpose` kanałem
 * `channel` na kontakt, który karta ma TERAZ: aktywna (potwierdzona,
 * niewycofana), na ten cel i kanał, ze skrótem kontaktu zgodnym z numerem albo
 * adresem karty. Zmiana numeru na karcie po zgodzie = brak zgody (zgoda dotyczy
 * starego numeru), wiersz bez skrótu (sprzed migracji 0027) = brak zgody.
 * Przy kilku pasujących wierszach — najnowszy.
 *
 * JEDYNA reguła wysyłki marketingowej: `isConsentSendableToCard` jest jej
 * odpowiedzią tak/nie, wysyłka okienek bierze z wyniku id zgody (ślad), token
 * wypisania (link w wiadomości) i kontakt (adresat). Wersja `InTx` czyta w
 * transakcji wołającego (`forSalon(salonId)`), żeby zgoda, limit i zapis
 * śladu były jednym odczytem tuż przed wysyłką.
 */
export async function findSendableConsentInTx(
  tx: DbTx,
  salonId: string,
  clientId: string,
  purpose: ChannelConsentPurpose,
  channel: ClientConsentChannel
): Promise<SendableConsent | null> {
  const [card] = await tx
    .select({ phone: clients.phone, email: clients.email })
    .from(clients)
    .where(and(eq(clients.salonId, salonId), eq(clients.id, clientId)))
    .limit(1);
  if (!card) return null;
  const contact = cardContactFor(channel, card);
  if (contact === null) return null;
  const rows = await tx
    .select({
      id: clientConsents.id,
      channel: clientConsents.channel,
      contactHash: clientConsents.contactHash,
      unsubscribeToken: clientConsents.unsubscribeToken,
    })
    .from(clientConsents)
    .where(
      and(
        eq(clientConsents.salonId, salonId),
        eq(clientConsents.clientId, clientId),
        eq(clientConsents.purpose, purpose),
        eq(clientConsents.channel, channel),
        isNotNull(clientConsents.confirmedAt),
        isNull(clientConsents.withdrawnAt)
      )
    )
    .orderBy(desc(clientConsents.grantedAt));
  const match = rows.find((row) => consentContactMatchesCard(row, card));
  if (!match) return null;
  return { consentId: match.id, unsubscribeToken: match.unsubscribeToken, contact: contact.trim() };
}

/** `findSendableConsentInTx` we własnej transakcji salonu. */
export async function findSendableConsent(
  salonId: string,
  clientId: string,
  purpose: ChannelConsentPurpose,
  channel: ClientConsentChannel
): Promise<SendableConsent | null> {
  return forSalon(salonId).raw((tx) => findSendableConsentInTx(tx, salonId, clientId, purpose, channel));
}

/**
 * Czy wolno wysłać klientowi wiadomość celu `purpose` kanałem `channel`
 * (reguła: `findSendableConsentInTx`). Bramka każdej wysyłki marketingowej;
 * `isConsentActive` obsługuje wyłącznie cele bez kanału.
 */
export async function isConsentSendableToCard(
  salonId: string,
  clientId: string,
  purpose: ChannelConsentPurpose,
  channel: ClientConsentChannel
): Promise<boolean> {
  return (await findSendableConsent(salonId, clientId, purpose, channel)) !== null;
}

/** Wpis zgody w karcie klienta: bez tokenu i bez identyfikatorów kont. */
export type ClientConsentEntry = {
  id: string;
  purpose: string;
  channel: string | null;
  source: string;
  contentVersion: string;
  grantedAt: Date;
  confirmedAt: Date | null;
  confirmedVia: string | null;
  withdrawnAt: Date | null;
  withdrawnSource: string | null;
  /**
   * Zgoda z kanałem: czy jej kontakt (skrót z chwili zgody) to wciąż numer albo
   * adres z karty. `false` = numer na karcie zmieniony po zgodzie (wiadomości
   * na ten kanał nie wyjdą). `null` = cel bez kanału.
   */
  contactMatchesCard: boolean | null;
};

/**
 * Zgody klienta (aktywne i wycofane) w celach karty, najnowsze pierwsze.
 * Zgody na pojedyncze zdjęcie pokazuje widok zdjęcia (A4), nie lista karty.
 */
export async function listClientConsents(salonId: string, clientId: string): Promise<ClientConsentEntry[]> {
  return forSalon(salonId).raw(async (tx) => {
    const [card] = await tx
      .select({ phone: clients.phone, email: clients.email })
      .from(clients)
      .where(and(eq(clients.salonId, salonId), eq(clients.id, clientId)))
      .limit(1);
    const rows = await tx
      .select({
        id: clientConsents.id,
        purpose: clientConsents.purpose,
        channel: clientConsents.channel,
        contactHash: clientConsents.contactHash,
        source: clientConsents.source,
        contentVersion: clientConsents.contentVersion,
        grantedAt: clientConsents.grantedAt,
        confirmedAt: clientConsents.confirmedAt,
        confirmedVia: clientConsents.confirmedVia,
        withdrawnAt: clientConsents.withdrawnAt,
        withdrawnSource: clientConsents.withdrawnSource,
      })
      .from(clientConsents)
      .where(
        and(
          eq(clientConsents.salonId, salonId),
          eq(clientConsents.clientId, clientId),
          inArray(clientConsents.purpose, [...CLIENT_CONSENT_PURPOSES])
        )
      )
      .orderBy(desc(clientConsents.grantedAt), asc(clientConsents.channel));
    // Skrót kontaktu zostaje w module: do karty idzie tylko wynik porównania.
    return rows.map(({ contactHash, ...entry }) => ({
      ...entry,
      contactMatchesCard:
        entry.channel === null ? null : card ? consentContactMatchesCard({ channel: entry.channel, contactHash }, card) : false,
    }));
  });
}

export type UnsubscribeResult =
  | { status: "withdrawn"; purpose: string; salonName: string }
  | { status: "invalid" };

export type UnsubscribeCheck =
  | { status: "active"; purpose: string; salonName: string }
  | { status: "withdrawn"; purpose: string; salonName: string }
  | { status: "invalid" };

async function salonNameInTx(tx: DbTx, salonId: string): Promise<string> {
  const [salon] = await tx.select({ name: salons.name }).from(salons).where(eq(salons.id, salonId)).limit(1);
  return salon?.name ?? "";
}

/**
 * Strona `/wypisz#<token>` (GET): sam odczyt, bez zapisu. Podgląd linku
 * w komunikatorze, skaner poczty ani prefetch niczego nie wycofują. Zgoda już
 * wycofana daje od razu stan po wypisaniu. Bez danych klienta.
 */
export async function checkUnsubscribeToken(token: unknown): Promise<UnsubscribeCheck> {
  if (typeof token !== "string" || !CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token)) {
    return { status: "invalid" };
  }
  const target = await resolveConsentUnsubscribeToken(token);
  // Zgody na zdjęcie nie mają linku wypisania (wycofanie usuwa zdjęcie, strona zdjęcia w A4).
  if (!target || isPhotoConsentPurpose(target.purpose)) return { status: "invalid" };
  const salonName = await forSalon(target.salonId).raw((tx) => salonNameInTx(tx, target.salonId));
  return { status: target.withdrawnAt ? "withdrawn" : "active", purpose: target.purpose, salonName };
}

/**
 * Wypisanie linkiem (wyłącznie `POST /api/consents/unsubscribe`): token → zgoda
 * i salon (wyjście systemowe, tylko odczyt), potem wycofanie wszystkich
 * niewycofanych kanałów tego celu u tego klienta przez `forSalon(salonId)`:
 * jeden link wypisuje z całego celu („jednym linkiem”), nie tylko z kanału
 * wiadomości. Idempotentne: zgoda już wycofana daje ten sam wynik.
 * Wynik nie niesie danych klienta, tylko cel i nazwę salonu.
 */
export async function withdrawByUnsubscribeToken(token: unknown): Promise<UnsubscribeResult> {
  if (typeof token !== "string" || !CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token)) {
    return { status: "invalid" };
  }
  const target = await resolveConsentUnsubscribeToken(token);
  if (!target || isPhotoConsentPurpose(target.purpose)) return { status: "invalid" };

  const { salonId, clientId } = target;
  const purpose = target.purpose as ClientConsentPurpose;
  const { withdrawn, salonName } = await forSalon(salonId).raw(async (tx) => {
    // Bez karty (usunięta) zgoda jest już wycofana — CHECK client_consents_active_has_client.
    const count = clientId
      ? await withdrawConsentsInTx(tx, salonId, { clientId, purpose, source: "link", withdrawnBy: null })
      : 0;
    return { withdrawn: count, salonName: await salonNameInTx(tx, salonId) };
  });
  logger.info("[Consents] unsubscribe", { salonId, purpose, withdrawn });
  return { status: "withdrawn", purpose, salonName };
}

/**
 * Wypisanie jednym kliknięciem z programu pocztowego (wyłącznie
 * `POST /api/consents/unsubscribe/one-click`): podpisany token wskazuje salon
 * i zgodę, więc bez wyjścia systemowego — odczyt wiersza i wycofanie idą przez
 * `forSalon(salonId)` z tokenu. Skutek jak `withdrawByUnsubscribeToken`:
 * wycofanie wszystkich kanałów celu u tego klienta, idempotentne. Zły podpis,
 * nieznana zgoda albo zgoda na zdjęcie → invalid.
 */
export async function withdrawByOneClickToken(token: unknown): Promise<UnsubscribeResult> {
  const target = verifyOneClickToken(token);
  if (!target) return { status: "invalid" };
  const { salonId, consentId } = target;

  const outcome = await forSalon(salonId).raw(async (tx) => {
    const [row] = await tx
      .select({ clientId: clientConsents.clientId, purpose: clientConsents.purpose })
      .from(clientConsents)
      .where(and(eq(clientConsents.salonId, salonId), eq(clientConsents.id, consentId)))
      .limit(1);
    if (!row || isPhotoConsentPurpose(row.purpose)) return null;
    const purpose = row.purpose as ClientConsentPurpose;
    // Bez karty (usunięta) zgoda jest już wycofana — CHECK client_consents_active_has_client.
    const withdrawn = row.clientId
      ? await withdrawConsentsInTx(tx, salonId, { clientId: row.clientId, purpose, source: "link", withdrawnBy: null })
      : 0;
    return { purpose, withdrawn, salonName: await salonNameInTx(tx, salonId) };
  });
  if (!outcome) return { status: "invalid" };
  logger.info("[Consents] one-click unsubscribe", { salonId, purpose: outcome.purpose, withdrawn: outcome.withdrawn });
  return { status: "withdrawn", purpose: outcome.purpose, salonName: outcome.salonName };
}

/**
 * Stan potwierdzenia jednego wiersza:
 * - `pending`: można potwierdzić,
 * - `confirmed`: już aktywna (ten wiersz albo inna potwierdzona zgoda na ten sam kanał),
 * - `withdrawn`: wycofana — potwierdzenie nic nie zmieni,
 * - `expired`: minęło 30 dni od udzielenia,
 * - `invalid`: zły albo nieznany token.
 */
export type ConfirmTokenState = "pending" | "confirmed" | "withdrawn" | "expired";
export type ConfirmCheck = { status: ConfirmTokenState; salonName: string } | { status: "invalid" };

type ConfirmableRow = {
  id: string;
  clientId: string | null;
  purpose: string;
  channel: string | null;
  grantedAt: Date;
  confirmedAt: Date | null;
  withdrawnAt: Date | null;
  contactHash?: string | null;
};

function confirmState(row: ConfirmableRow, now: Date): ConfirmTokenState {
  if (row.withdrawnAt) return "withdrawn";
  if (row.confirmedAt) return "confirmed";
  if (row.grantedAt.getTime() < confirmableSince(now).getTime()) return "expired";
  return "pending";
}

/** Czy klient ma już aktywną potwierdzoną zgodę na ten sam cel, kanał i kontakt (indeks aktywnych). */
async function hasConfirmedTwin(tx: DbTx, salonId: string, row: ConfirmableRow): Promise<boolean> {
  if (!row.clientId) return false;
  const [twin] = await tx
    .select({ id: clientConsents.id })
    .from(clientConsents)
    .where(
      and(
        eq(clientConsents.salonId, salonId),
        eq(clientConsents.clientId, row.clientId),
        eq(clientConsents.purpose, row.purpose),
        row.channel === null ? isNull(clientConsents.channel) : eq(clientConsents.channel, row.channel),
        row.contactHash ? eq(clientConsents.contactHash, row.contactHash) : isNull(clientConsents.contactHash),
        isNotNull(clientConsents.confirmedAt),
        isNull(clientConsents.withdrawnAt)
      )
    )
    .limit(1);
  return Boolean(twin);
}

/**
 * Potwierdza jeden niepotwierdzony wiersz w transakcji salonu. Gdy klient ma już
 * aktywną zgodę na ten kanał, wiersz zostaje niepotwierdzony (indeks aktywnych
 * pozwala na jedną), a wynik to `confirmed` — dla osoby klikającej skutek ten sam.
 * Wyścig dwóch potwierdzeń: drugi UPDATE trafia w indeks (23505) w SAVEPOINT
 * i też daje `confirmed`.
 */
async function confirmRowInTx(
  tx: DbTx,
  salonId: string,
  row: ConfirmableRow,
  now: Date
): Promise<ConfirmTokenState> {
  const state = confirmState(row, now);
  if (state !== "pending") return state;
  if (await hasConfirmedTwin(tx, salonId, row)) return "confirmed";
  try {
    const updated = await tx.transaction((sp) =>
      sp
        .update(clientConsents)
        .set({ confirmedAt: sql`now()`, confirmedVia: "link" })
        .where(
          and(
            eq(clientConsents.id, row.id),
            eq(clientConsents.salonId, salonId),
            isNull(clientConsents.confirmedAt),
            isNull(clientConsents.withdrawnAt),
            gt(clientConsents.grantedAt, confirmableSince(now))
          )
        )
        .returning({ id: clientConsents.id })
    );
    return updated.length > 0 ? "confirmed" : "expired";
  } catch (error) {
    if (pgErrorCode(error) === "23505") return "confirmed";
    throw error;
  }
}

const CONFIRMABLE_COLUMNS = {
  id: clientConsents.id,
  clientId: clientConsents.clientId,
  purpose: clientConsents.purpose,
  channel: clientConsents.channel,
  grantedAt: clientConsents.grantedAt,
  confirmedAt: clientConsents.confirmedAt,
  withdrawnAt: clientConsents.withdrawnAt,
  contactHash: clientConsents.contactHash,
};

/**
 * Strona `/potwierdz/<token>` (GET): sam odczyt stanu, bez zapisu (podgląd
 * linku niczego nie potwierdza). Bez danych klienta, tylko nazwa salonu.
 */
export async function checkConfirmToken(token: unknown, now: Date = new Date()): Promise<ConfirmCheck> {
  if (!isConfirmTokenShape(token)) return { status: "invalid" };
  const target = await resolveConsentConfirmToken(token);
  if (!target) return { status: "invalid" };
  return forSalon(target.salonId).raw(async (tx) => {
    const [row] = await tx
      .select(CONFIRMABLE_COLUMNS)
      .from(clientConsents)
      .where(and(eq(clientConsents.id, target.consentId), eq(clientConsents.salonId, target.salonId)))
      .limit(1);
    if (!row) return { status: "invalid" } as const;
    let status = confirmState(row, now);
    if (status === "pending" && (await hasConfirmedTwin(tx, target.salonId, row))) status = "confirmed";
    return { status, salonName: await salonNameInTx(tx, target.salonId) };
  });
}

/**
 * Potwierdzenie linkiem z SMS-a (wyłącznie `POST /api/consents/confirm`).
 * Idempotentne: drugi raz `confirmed` bez zmian w bazie.
 */
export async function confirmByToken(token: unknown, now: Date = new Date()): Promise<ConfirmCheck> {
  if (!isConfirmTokenShape(token)) return { status: "invalid" };
  const target = await resolveConsentConfirmToken(token);
  if (!target) return { status: "invalid" };
  const { salonId } = target;
  const result = await forSalon(salonId).raw(async (tx) => {
    const [row] = await tx
      .select(CONFIRMABLE_COLUMNS)
      .from(clientConsents)
      .where(and(eq(clientConsents.id, target.consentId), eq(clientConsents.salonId, salonId)))
      .limit(1)
      .for("update");
    if (!row) return { status: "invalid" } as const;
    const status = await confirmRowInTx(tx, salonId, row, now);
    return { status, salonName: await salonNameInTx(tx, salonId) };
  });
  logger.info("[Consents] confirm", { salonId, status: result.status });
  return result;
}

/** Kontakt z formularza rezerwacji online. */
export type BookingConsentContact =
  | {
      kind: "guest";
      name: string;
      /** Telefon w E.164 (po walidacji schematu żądania). */
      phone: string;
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
  /** Zgoda czeka na potwierdzenie właściciela numeru (gość). */
  pendingConfirmation: boolean;
  /**
   * Wiersz czekający na potwierdzenie i SUROWY token do SMS-a potwierdzającego
   * rezerwację (wyłącznie do treści tego SMS-a); null, gdy nic nie czeka.
   * Gdy SMS nie wyjdzie, wołający unieważnia token (`revokeConsentConfirmTokens`).
   */
  smsConfirm: { consentId: string; token: string } | null;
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
 *   blokada rezerwacji online); kanał wyłącznie `sms`. Zgoda NIEPOTWIERDZONA:
 *   każdy może wpisać cudzy numer, więc aktywna staje się dopiero po
 *   potwierdzeniu przez właściciela numeru. E-maila gościa nie bierzemy:
 *   żadna wiadomość z linkiem nie idzie dziś na adres gościa, więc nie miałby
 *   jak go potwierdzić. Gość nie dostaje z karty niczego: odpowiedź rezerwacji
 *   i strony potwierdzenia nie niosą danych karty, tylko nazwę salonu;
 * - zalogowany klient: karta ze zweryfikowanym e-mailem konta; kanał `email`,
 *   potwierdzona od razu (adres sprawdzony przy zakładaniu konta).
 * Brak karty = nowa karta z imieniem i kontaktem z formularza.
 *
 * Jedna transakcja salonu: karta i zgoda powstają razem albo wcale.
 */
export async function recordBookingSlotOffersConsent(
  salonId: string,
  contact: BookingConsentContact,
  appointmentId: string
): Promise<BookingConsentResult> {
  return forSalon(salonId).raw(async (tx) => {
    const match = contact.kind === "guest" ? cardPhoneMatches(contact.phone) : cardEmailMatches(contact.verifiedEmail);
    const [existing] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.salonId, salonId), match))
      .orderBy(asc(clients.createdAt), asc(clients.id))
      .limit(1);

    let clientId: string;
    let createdCard = false;
    if (existing) {
      clientId = existing.id;
    } else {
      const { firstName, lastName } = splitName(contact.name);
      const [card] = await tx
        .insert(clients)
        .values({
          salonId,
          firstName,
          lastName,
          phone: contact.kind === "guest" ? contact.phone : null,
          email: contact.kind === "account" ? contact.verifiedEmail : null,
        })
        .returning({ id: clients.id });
      if (!card) throw new Error("recordBookingSlotOffersConsent: brak karty po zapisie");
      clientId = card.id;
      createdCard = true;
    }

    const guest = contact.kind === "guest";
    const channels: ClientConsentChannel[] = guest ? ["sms"] : ["email"];
    const { created, rows } = await grantConsentsInTx(tx, salonId, {
      clientId,
      purpose: "okienka",
      channels,
      source: "rezerwacja",
      recordedBy: null,
      contentVersion: SLOT_OFFERS_BOOKING_VERSION,
      confirmed: !guest,
      appointmentId,
      // Kontakt z formularza, nie z karty: zgodził się ten numer (adres), który podano przy rezerwacji.
      contact: guest ? { phone: contact.phone, email: null } : { phone: null, email: contact.verifiedEmail },
    });
    const pendingSms = rows.find((row) => row.channel === "sms" && row.confirmToken);
    const smsConfirm = pendingSms?.confirmToken ? { consentId: pendingSms.id, token: pendingSms.confirmToken } : null;
    return { clientId, channels, createdCard, created, pendingConfirmation: guest && created > 0, smsConfirm };
  });
}
