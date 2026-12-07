/**
 * Źródło rejestracji salonu w adresie (spec kreatora 1.1, 7.1): parametry
 * `ref`, `utm_source`, `utm_medium`, `utm_campaign` i `code` jadą
 * w adresie od strony wejścia przez `/register`, adres powrotu z e-maila
 * (`/dashboard?…`) aż do ekranu zakładania salonu, który wysyła je w polu
 * `source` do `POST /api/register-subscription`.
 *
 * Bez zapisu w urządzeniu: żadnego `localStorage`, `sessionStorage` ani
 * ciasteczek (polityka prywatności, pkt 8, opiera brak banera zgody na tym,
 * że niczego takiego nie zapisujemy). Ten sam filtr działa przed doklejeniem
 * do adresu i na serwerze (schemat trasy, CHECK w bazie).
 *
 * Moduł bez importów: używa go przeglądarka i serwer.
 */

/** Biała lista parametrów źródła, w kolejności doklejania do adresu. */
export const REGISTRATION_PARAM_KEYS = ["ref", "utm_source", "utm_medium", "utm_campaign", "code"] as const;

export type RegistrationParamKey = (typeof REGISTRATION_PARAM_KEYS)[number];

/** Parametry źródła po filtrze; brak klucza = brak wartości albo wartość odrzucona. */
export type RegistrationParams = { [K in RegistrationParamKey]?: string | undefined };

/** Największa długość wartości (ta sama w CHECK bazy). */
export const REGISTRATION_PARAM_MAX_LENGTH = 64;

/** 1–64 znaki: litery łacińskie, cyfry, kropka, podkreślenie, myślnik. */
const REGISTRATION_PARAM_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** Czy wartość przechodzi filtr źródła. */
export function isValidRegistrationParam(value: unknown): value is string {
  return typeof value === "string" && REGISTRATION_PARAM_PATTERN.test(value);
}

type SearchInput = string | URLSearchParams | Readonly<Record<string, string | string[] | undefined>> | null | undefined;

function readParam(input: SearchInput, key: string): string | undefined {
  if (input == null) return undefined;
  if (typeof input === "string") return new URLSearchParams(input).get(key) ?? undefined;
  if (input instanceof URLSearchParams) return input.get(key) ?? undefined;
  const value = input[key];
  // Parametr powtórzony w adresie: liczy się pierwsza wartość (jak URLSearchParams.get).
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Parametry źródła z adresu (`location.search`, `URLSearchParams` albo
 * `searchParams` strony serwerowej). Wartość spoza wzoru jest pomijana
 * po cichu; inne parametry adresu nie przechodzą.
 */
export function pickRegistrationParams(input: SearchInput): RegistrationParams {
  const params: RegistrationParams = {};
  for (const key of REGISTRATION_PARAM_KEYS) {
    const value = readParam(input, key);
    if (isValidRegistrationParam(value)) params[key] = value;
  }
  return params;
}

/** Czy są jakiekolwiek parametry źródła. */
export function hasRegistrationParams(params: RegistrationParams): boolean {
  return REGISTRATION_PARAM_KEYS.some((key) => params[key] !== undefined);
}

/** Baza do składania adresów względnych (nigdy nie wychodzi poza moduł). */
const RELATIVE_BASE = "https://myhelper.invalid";

/** Ścieżka względna w obrębie aplikacji: `/…`, bez `//` i bez ukośnika wstecznego. */
export function isSafeRelativePath(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return false;
  try {
    const url = new URL(path, RELATIVE_BASE);
    // Po normalizacji (`/a/..//host`) ścieżka nie może zaczynać się od `//`:
    // przeglądarka czytałaby ją jako adres innego hosta.
    return url.origin === RELATIVE_BASE && !url.pathname.startsWith("//");
  } catch {
    return false;
  }
}

/**
 * Dokleja przefiltrowane parametry źródła do ścieżki względnej. Parametr,
 * który ścieżka już ma (np. `returnTo` z `proxy`), zostaje nadpisany, nie
 * zdublowany; pozostałe parametry ścieżki zostają. Ścieżka niebezpieczna
 * (adres bezwzględny, `//host`) wraca bez zmian — wołający i tak jej nie
 * użyje (`isSafeReturnTo`, Better Auth `callbackURL`).
 */
export function withRegistrationParams(path: string, params: RegistrationParams): string {
  if (!hasRegistrationParams(params) || !isSafeRelativePath(path)) return path;
  const url = new URL(path, RELATIVE_BASE);
  for (const key of REGISTRATION_PARAM_KEYS) {
    const value = params[key];
    if (isValidRegistrationParam(value)) url.searchParams.set(key, value);
  }
  const result = `${url.pathname}${url.search}${url.hash}`;
  return isSafeRelativePath(result) ? result : path;
}

/**
 * Adres rejestracji z parametrami źródła: gdy adres bieżącej strony
 * (`search`) ma jakikolwiek parametr źródła, wygrywa w całości; inaczej
 * parametry domyślne strony (np. `ref` darmowego narzędzia). Kampania albo
 * kod partnera są ważniejsze od strony, przez którą ktoś przeszedł, a
 * mieszanie dałoby źródło, którego nie było.
 */
export function registrationHref(href: string, search: SearchInput, defaults?: RegistrationParams | null): string {
  const fromAddress = pickRegistrationParams(search);
  const params = hasRegistrationParams(fromAddress) ? fromAddress : pickRegistrationParams(defaults ?? null);
  return withRegistrationParams(href, params);
}

/** Parametry źródła z adresu bieżącej strony; poza przeglądarką pusty obiekt. */
export function currentRegistrationParams(): RegistrationParams {
  if (typeof window === "undefined") return {};
  return pickRegistrationParams(window.location.search);
}

/** Rodzaj źródła w zdarzeniu `salon_created` (bez wartości parametrów). */
export type RegistrationSourceKind = "ref" | "utm" | "code" | "brak";

/** Źródło wysyłane przez ekran zakładania salonu (pole `source`). */
export type RegistrationSource = RegistrationParams & { codeEnteredManually?: boolean | undefined };

/**
 * Rodzaj źródła: kod (wpisany albo z adresu) wygrywa z `ref`, `ref`
 * z `utm_*`; bez parametrów — „brak”.
 */
export function registrationSourceKind(source: RegistrationSource | null | undefined): RegistrationSourceKind {
  if (!source) return "brak";
  if (source.code) return "code";
  if (source.ref) return "ref";
  if (source.utm_source || source.utm_medium || source.utm_campaign) return "utm";
  return "brak";
}
