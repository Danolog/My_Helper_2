import { eq } from "drizzle-orm";
import { parseSalonPrivacyNoticeUrl, SALON_PRIVACY_NOTICE_KEY } from "@/lib/consents/salon-notice";
import { isDemoSalon } from "@/lib/demo-salon";
import { isConsentRegistryOn, isVisitPhotosEnabled, resolveModules } from "@/lib/features";
import {
  buildSalonNotice,
  checkSalonNoticeData,
  CURRENT_SALON_NOTICE_TEMPLATE,
  type SalonNotice,
  type SalonNoticeData,
  type SalonNoticeMissing,
  type SalonNoticeModules,
} from "@/lib/legal/salon-notice";
import { readHostedNoticeAcceptance } from "@/lib/legal/salon-notice/hosted";
import { readSalonNip } from "@/lib/salon-nip";
import { isSmsLinkOrigin } from "@/lib/salon-phone-sms";
import { readSalonSellerLegalName } from "@/lib/salon-seller-legal-name";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { forSalon, type DbTx } from "@/lib/server/repository";
import { readSalonAccessInTx } from "@/lib/server/salon-access-tx";

/**
 * Informacja salonu o przetwarzaniu danych (klauzula RODO salonu): jedno źródło adresu
 * dla rezerwacji, pola zgody, bonów i e-maili. Tylko serwer.
 *
 * Kolejność: własny adres salonu (`settingsJson.privacyNoticeUrl`, https) najpierw, potem
 * informacja hostowana przez MyHelpera (`/salons/<id>/klauzula`), gdy salon ją zaakceptował,
 * nie jest salonem demo, a `buildSalonNotice` składa z jego danych pełną treść. Inaczej null.
 * Adres hostowany jest zawsze pełny (`NEXT_PUBLIC_APP_URL`), bo trafia do e-maili.
 *
 * Moduł tylko czyta: adres hostowany nigdy nie trafia do `privacyNoticeUrl` (wycofanie
 * akceptacji musi go zdjąć). Stan akceptacji czyta wyłącznie `readHostedNoticeAcceptance`.
 * Odczyt bazy przez forSalon (salons: filtr jawny po id). Błąd bazy wychodzi wyjątkiem.
 */

export type SalonPrivacyNoticeSource = "own" | "hosted";
export type SalonPrivacyNotice = { url: string; source: SalonPrivacyNoticeSource };

/** Wiersz salonu potrzebny do wyboru adresu i złożenia treści. */
export interface SalonNoticeRow {
  name: string;
  email: string | null;
  address: string | null;
  phone: string | null;
  settingsJson: unknown;
}

/** Ścieżka strony informacji hostowanej salonu. */
export function hostedSalonNoticePath(salonId: string): string {
  return `/salons/${encodeURIComponent(salonId)}/klauzula`;
}

/** Pełny adres strony informacji hostowanej albo null, gdy adres aplikacji się nie nadaje. */
export function hostedSalonNoticeUrl(salonId: string): string | null {
  const origin = (process.env.NEXT_PUBLIC_APP_URL || process.env.BETTER_AUTH_URL || "http://localhost:3000").replace(
    /\/+$/,
    ""
  );
  if (!isSmsLinkOrigin(origin)) return null;
  return `${origin}${hostedSalonNoticePath(salonId)}`;
}

/**
 * Sekcje warunkowe informacji, liczone przy każdym wywołaniu: wolne terminy (rejestr zgód
 * włączony), bony (moduł salonu), zdjęcia z wizyt (funkcja włączona).
 */
export function salonNoticeModules(settingsJson: unknown): SalonNoticeModules {
  return {
    freeSlots: isConsentRegistryOn(),
    vouchers: resolveModules(settingsJson ?? null).giftVouchers,
    visitPhotos: isVisitPhotosEnabled(),
  };
}

/** Własny adres salonu (pole edycji w panelu) albo null. Nigdy adres hostowany. */
export function ownSalonNoticeUrl(settingsJson: unknown): string | null {
  if (!settingsJson || typeof settingsJson !== "object" || Array.isArray(settingsJson)) return null;
  return parseSalonPrivacyNoticeUrl((settingsJson as Record<string, unknown>)[SALON_PRIVACY_NOTICE_KEY]);
}

/**
 * Treść informacji hostowanej z wiersza salonu albo null (salon demo, brak akceptacji,
 * nieznana wersja wzoru, brak danych wymaganych). Data akceptacji przychodzi jako napis
 * ISO i przed złożeniem zamienia się w Date.
 */
export function buildHostedSalonNotice(salonId: string, row: SalonNoticeRow): SalonNotice | null {
  if (isDemoSalon(salonId)) return null;
  const acceptance = readHostedNoticeAcceptance(row.settingsJson);
  if (!acceptance) return null;
  return buildSalonNotice(
    acceptance.templateId,
    salonNoticeData(row, new Date(acceptance.acceptedAt)),
    salonNoticeModules(row.settingsJson)
  );
}

/** Dane salonu do wzoru z wiersza; data wersji z akceptacji albo (podgląd) z chwili odczytu. */
function salonNoticeData(row: SalonNoticeRow, acceptedAt: Date): SalonNoticeData {
  return {
    legalName: readSalonSellerLegalName(row.settingsJson),
    salonName: row.name,
    email: row.email,
    address: row.address,
    nip: readSalonNip(row.settingsJson),
    phone: row.phone,
    acceptedAt,
  };
}

/**
 * Stan informacji hostowanej dla panelu właściciela (GET /api/salon/privacy-notice).
 * `accepted`, `templateId`, `acceptedAt` z `readHostedNoticeAcceptance`; `publishable` =
 * `buildHostedSalonNotice` ≠ null (akceptacja i komplet danych, bez trybu dostępu, który
 * trasa podaje osobno); `missing` z `checkSalonNoticeData`, także po akceptacji (dane mogły
 * zniknąć). `preview`: treść zaakceptowanej wersji, a bez akceptacji treść bieżącej wersji
 * z dzisiejszą datą (to, co salon przyjmie przyciskiem); null przy brakach albo w salonie demo.
 */
export type HostedSalonNoticeState = {
  accepted: boolean;
  templateId: string | null;
  acceptedAt: string | null;
  publishable: boolean;
  missing: SalonNoticeMissing[];
  currentTemplateId: string;
  preview: SalonNotice | null;
};

export function hostedSalonNoticeState(
  salonId: string,
  row: SalonNoticeRow,
  now: Date = new Date()
): HostedSalonNoticeState {
  const acceptance = readHostedNoticeAcceptance(row.settingsJson);
  const hostedPublished = buildHostedSalonNotice(salonId, row);
  const { missing } = checkSalonNoticeData({
    legalName: readSalonSellerLegalName(row.settingsJson),
    salonName: row.name,
    email: row.email,
  });
  let preview: SalonNotice | null = hostedPublished;
  if (!acceptance && !isDemoSalon(salonId)) {
    preview = buildSalonNotice(CURRENT_SALON_NOTICE_TEMPLATE, salonNoticeData(row, now), salonNoticeModules(row.settingsJson));
  }
  return {
    accepted: acceptance !== null,
    templateId: acceptance?.templateId ?? null,
    acceptedAt: acceptance?.acceptedAt ?? null,
    publishable: hostedPublished !== null,
    missing,
    currentTemplateId: CURRENT_SALON_NOTICE_TEMPLATE,
    preview,
  };
}

/**
 * Wybór adresu na już pobranym wierszu (bez zapytania, w transakcji wołającego).
 * Nie sprawdza trybu tylko do odczytu: to robi `resolveSalonPrivacyNotice` i strona.
 */
export function resolveNoticeFromRow(salonId: string, row: SalonNoticeRow): SalonPrivacyNotice | null {
  const own = ownSalonNoticeUrl(row.settingsJson);
  if (own) return { url: own, source: "own" };
  if (!buildHostedSalonNotice(salonId, row)) return null;
  const url = hostedSalonNoticeUrl(salonId);
  return url ? { url, source: "hosted" } : null;
}

/** Jeden wiersz salonu przez forSalon albo null. */
export async function readSalonNoticeRow(
  salonId: string
): Promise<(SalonNoticeRow & { updatedAt: Date }) | null> {
  const [row] = await forSalon(salonId).raw((tx) =>
    tx
      .select({
        name: salons.name,
        email: salons.email,
        address: salons.address,
        phone: salons.phone,
        settingsJson: salons.settingsJson,
        updatedAt: salons.updatedAt,
      })
      .from(salons)
      .where(eq(salons.id, salonId))
      .limit(1)
  );
  return row ?? null;
}

/**
 * Adres informacji salonu: własny, potem hostowany, inaczej null. Adres hostowany tylko
 * przy pełnym dostępie salonu (salon tylko do odczytu: strona odpowiada 404, więc linku
 * też nie dajemy).
 */
export async function resolveSalonPrivacyNotice(salonId: string): Promise<SalonPrivacyNotice | null> {
  const row = await readSalonNoticeRow(salonId);
  if (!row) return null;
  return hostedOnlyWithFullAccess(salonId, resolveNoticeFromRow(salonId, row));
}

/**
 * Adres hostowany tylko przy pełnym dostępie salonu: w trybie tylko do odczytu strona
 * odpowiada 404, więc linku nie dajemy (null). Własny adres salonu przechodzi bez zmian,
 * a stan dostępu czytamy tylko przy adresie hostowanym. Błąd odczytu dostępu = brak
 * pełnego dostępu (`readSalonWriteAccess`), czyli null.
 */
export async function hostedOnlyWithFullAccess(
  salonId: string,
  notice: SalonPrivacyNotice | null
): Promise<SalonPrivacyNotice | null> {
  if (notice?.source !== "hosted") return notice;
  return (await readSalonWriteAccess(salonId)).mode === "full" ? notice : null;
}

/**
 * `hostedOnlyWithFullAccess` w transakcji wołającego (`forSalon(salonId)`): dostęp salonu czyta
 * `readSalonAccessInTx` na tym samym połączeniu, bez drugiej transakcji z puli (recenzja Leo #791).
 * Te same reguły: własny adres bez odczytu dostępu, hostowany tylko przy `mode === "full"`,
 * błąd odczytu = `unavailable`, czyli null.
 */
export async function hostedOnlyWithFullAccessInTx(
  tx: DbTx,
  salonId: string,
  notice: SalonPrivacyNotice | null
): Promise<SalonPrivacyNotice | null> {
  if (notice?.source !== "hosted") return notice;
  return (await readSalonAccessInTx(tx, salonId)).mode === "full" ? notice : null;
}

/** Sam adres z `resolveSalonPrivacyNotice` (dotychczasowi wołający). */
export async function readSalonPrivacyNoticeUrl(salonId: string): Promise<string | null> {
  return (await resolveSalonPrivacyNotice(salonId))?.url ?? null;
}

/** Własny adres salonu do edycji w panelu (bez adresu hostowanego). */
export async function readSalonOwnPrivacyNoticeUrl(salonId: string): Promise<string | null> {
  const row = await readSalonNoticeRow(salonId);
  return row ? ownSalonNoticeUrl(row.settingsJson) : null;
}
