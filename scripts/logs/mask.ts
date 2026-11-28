/**
 * Maskowanie wpisów logów Cloud Run (wyjście `gcloud logging read --format=json`).
 *
 * Czyste funkcje, bez I/O. Zasada: biała lista pól wyjścia. Z wpisu bierzemy
 * tylko pola z SafeLogEntry, każde zwalidowane albo zamaskowane. Wszystko inne
 * (IP, user agent, referer, trace, labels, insertId, pełny jsonPayload czy
 * protoPayload) nigdy nie trafia na wyjście, bo nie jest nigdzie kopiowane.
 *
 * Pole `message` jest domyślnie wyłączone: pojawia się tylko z opcją
 * `message: true` (flaga `--message` w read.ts). To wolny tekst i maskowanie
 * nie wyłapie w nim imion, nazwisk ani adresów.
 *
 * Pola błędu wywołania modelu AI (AI_FIELDS) pojawiają się tylko z opcją
 * `ai: true` (flaga `--ai`) i są wypełniane tylko dla wpisu „[AI] Model call
 * failed”; każde przechodzi wzorzec albo listę wartości, bez identyfikatora salonu.
 *
 * Wpis, którego nie da się bezpiecznie odczytać, daje SKIPPED_LINE, nigdy
 * surowy tekst.
 */
import { isIPv6 } from 'node:net';

export const SKIPPED_LINE = '[pominięty wpis]';
export const MAX_MESSAGE_LENGTH = 300;
const MAX_PATH_LENGTH = 200;
const MAX_REQUEST_URL_LENGTH = 8192;
// Górna granica długości tekstu przed maskowaniem — ogranicza koszt wyrażeń regularnych.
const MAX_RAW_LENGTH = 4000;
const EMPTY_FIELD = '-';

export interface SafeLogEntry {
  timestamp: string;
  severity: string | null;
  revision: string | null;
  status: number | null;
  method: string | null;
  path: string | null;
  latencyMs: number | null;
  /** Pola błędu wywołania modelu AI — obecne tylko przy opcji `ai: true`. */
  feature?: string | null;
  code?: string | null;
  errorName?: string | null;
  providerStatus?: number | null;
  providerErrorStatus?: string | null;
  reason?: string | null;
  /** Obecne tylko przy opcji `message: true`. */
  message?: string | null;
}

export interface OutputOptions {
  /** Dołącz zamaskowane pole `message`. Domyślnie false. */
  message?: boolean;
  /** Dołącz pola błędu wywołania modelu AI (AI_FIELDS). Domyślnie false. */
  ai?: boolean;
}

/** Kolejność pól na wyjściu bez `message` (tryb domyślny). */
export const BASE_FIELDS = [
  'timestamp',
  'severity',
  'revision',
  'status',
  'method',
  'path',
  'latencyMs',
] as const satisfies readonly (keyof SafeLogEntry)[];

/** Kolejność pól na wyjściu z `message` (opcja `message: true`). */
export const OUTPUT_FIELDS = [...BASE_FIELDS, 'message'] as const satisfies readonly (keyof SafeLogEntry)[];

/**
 * Pola błędu wywołania modelu AI (opcja `ai: true`, flaga `--ai`). Bez
 * identyfikatora salonu — ten nigdy nie trafia na wyjście.
 */
export const AI_FIELDS = [
  'feature',
  'code',
  'errorName',
  'providerStatus',
  'providerErrorStatus',
  'reason',
] as const satisfies readonly (keyof SafeLogEntry)[];

export type AiErrorFields = Pick<SafeLogEntry, (typeof AI_FIELDS)[number]>;

/**
 * Kolejność pól na wyjściu. Pola AI stoją przed `message`, żeby wolny tekst
 * komunikatu był zawsze ostatnią kolumną.
 */
export function outputFields(options: OutputOptions = {}): readonly (keyof SafeLogEntry)[] {
  if (options.ai !== true) return options.message === true ? OUTPUT_FIELDS : BASE_FIELDS;
  return options.message === true
    ? [...BASE_FIELDS, ...AI_FIELDS, 'message']
    : [...BASE_FIELDS, ...AI_FIELDS];
}

const SEVERITIES = new Set([
  'DEFAULT',
  'DEBUG',
  'INFO',
  'NOTICE',
  'WARNING',
  'ERROR',
  'CRITICAL',
  'ALERT',
  'EMERGENCY',
]);

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const REVISION_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._~-]+$/;

// --- Maskowanie treści komunikatu -------------------------------------------

// Kolejność w maskText. Zasada: krok, który może wytworzyć separator
// (`/ ? # & , ;` spacja), czyli NFKC, spłaszczenie znaków sterujących i
// dekodowanie %XX, wykonuje się dopiero po zamaskowaniu sekretów w poprzedniej
// postaci tekstu. Inaczej separator rozciąłby hasło i reguła złapałaby tylko
// jego część.
// 1. Usunięcie niewidocznych znaków formatu (\p{Cf}, np. U+200B, U+00AD), potem
//    reguły sekretów na surowym tekście: dane logowania w URI, query, cookie,
//    Bearer/Basic, JWT, klucze z prefiksem, pary klucz=wartość.
// 2. NFKC (pełna szerokość → ASCII) i spłaszczenie znaków sterujących, potem
//    znów reguły sekretów.
// 3. Pojedynczy przebieg dekodowania %XX, a po nim kroki 1 i 2. Powtarzane do
//    stabilizacji, najwyżej MAX_DECODE_PASSES razy; bez stabilizacji cały
//    komunikat jest pomijany.
// 4. Na końcu e-mail i identyfikatory, potem IP, telefony i liczby. Dzięki temu
//    reguła IP nie zostawi hasła z URI, a reguła liczb nie zostawi prefiksu klucza.

/** Zastępuje cały komunikat, gdy nie da się go bezpiecznie zdekodować. */
export const OMITTED_MESSAGE = '[pominięty komunikat]';
const MAX_DECODE_PASSES = 8;

const PERCENT_RUN_RE = /(?:%[0-9A-Fa-f]{2})+/g;
// Niewidoczne znaki formatu (spacja zerowej szerokości, łącznik miękki, ZWJ, BOM…).
const FORMAT_CHAR_RE = /\p{Cf}/gu;
// Pojedyncze poprawne sekwencje UTF-8 (ASCII, 2, 3 i 4 bajty) — do dekodowania
// fragmentów ciągu, który jako całość jest błędnym UTF-8.
const UTF8_SEQ_RE =
  /%[0-7][0-9A-Fa-f]|%[CDcd][0-9A-Fa-f]%[89ABab][0-9A-Fa-f]|%[Ee][0-9A-Fa-f](?:%[89ABab][0-9A-Fa-f]){2}|%[Ff][0-7](?:%[89ABab][0-9A-Fa-f]){3}/g;
// schemat://user:hasło@ → schemat://[dane]@ (do ostatniego @ przed /, ? lub #).
const URI_CREDENTIALS_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/?#]+@/gi;
const URL_WITH_QUERY_RE = /\bhttps?:\/\/[^\s"'<>`]*\?[^\s"'<>`]*/gi;
const BARE_QUERY_RE = /\?[^\s"'<>`=&?]+=[^\s"'<>`]*/g;
const COOKIE_HEADER_RE = /\b((?:set-)?cookie)(\s*[:=]\s*)[^\s;]+(?:;\s*[^\s;]+)*/gi;
// Token może zawierać zakodowane znaki (%20), więc % też należy do tokenu.
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=%-]+/gi;
const AUTHORIZATION_BASIC_RE = /\b(authorization\s*[:=]\s*)Basic\s+\S+/gi;
// Samo „Basic <base64>” — tylko gdy wartość ma cyfrę, +, / lub =, żeby nie
// maskować zwykłych zdań w rodzaju „Basic plan”.
const BASIC_RE = /\bBasic\s+(?=[A-Za-z0-9+/]*[0-9+/=])[A-Za-z0-9+/]{4,}=*/g;
const JWT_RE = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
// Klucze dostawców: znany prefiks plus ciąg znaków klucza.
const PROVIDER_KEY_RE =
  /(?<![A-Za-z0-9])(?:(?:sk|rk|pk|whsec|gh[pousr]|github_pat|glpat|xox[abprs])[_-][A-Za-z0-9_-]+|re_(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[0-9A-Za-z_-]+|AKIA[0-9A-Z]{16})/g;
// klucz=wartość / klucz: wartość; wartość maskowana, gdy nazwa klucza wskazuje na sekret.
// Wartość to kolejno: tekst w cudzysłowie (z \" w środku), tekst z cudzysłowem
// otwierającym bez zamykającego, <wartość>, albo ciąg bez separatorów (cudzysłów
// w środku dozwolony). Pomijamy tylko dokładne znaczniki maskowania ([token],
// [cookie] itd., także „Bearer [token]” i „Basic [token]”), żeby drugi przebieg
// nie zmienił już zamaskowanego tekstu. Wartość zaczynająca się od „Bearer-”
// czy „Basic.” jest maskowana jak każda inna.
const KEY_VALUE_RE =
  /(?<![\w.-])([\w.-]+)("?\s*[=:]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|["'][^\s,;&<>]*|<[^\s>]*>?|(?!(?:(?:Bearer|Basic) )?\[(?:token|cookie|dane|url|query|email|uuid|id|ip|telefon|liczba)\](?![^\s,;&<>]))[^\s,;&"'<>][^\s,;&<>]*)/g;
// „code” tylko jako cały klucz albo po _ . - (otp_code, auth_code; także
// status_code i exit_code — świadomie, wolimy zamaskować za dużo).
const SECRET_KEY_NAME_RE =
  /session|token(?!s)|passw(?:or)?d|passphrase|pwd|secret|api[_-]?key|private[_-]?key|signature|authorization|cookie|credential|(?:^|[_.-])(?:sid|pass|pin|otp|code)$/i;
const EMAIL_RE =
  /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}_.%+-]+(?:@|%40)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:\p{L}{2,}|xn--[\p{L}\p{N}-]+)/giu;
const UUID_IN_TEXT_RE =
  /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi;
const UUID_COMPACT_RE = /(?<![0-9a-z])[0-9a-f]{32}(?![0-9a-z])/gi;
// Ciąg alfanumeryczny ≥ 20 znaków; maskowany, gdy ma i cyfry, i litery.
const LONG_ALNUM_RE = /(?<![A-Za-z0-9])[A-Za-z0-9]{20,}(?![A-Za-z0-9])/g;
// Ciąg znaków, z których składa się IPv6; dalej sprawdza go isIPv6.
const IPV6_RUN_RE = /(?<![0-9a-f.:])[0-9a-f.:]+/gi;
const IPV4_RE = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?!\d|\.\d)/g;
// Telefon: 9-15 cyfr przedzielanych tylko spacją, myślnikiem (także półpauzą),
// kropką, ukośnikiem, podkreślnikiem lub nawiasem. Nie zaczyna się na dacie
// (2026-11-27, 27.11.2026, 2026/11/27), żeby „data godzina” nie była telefonem.
const PHONE_RE =
  /(?<![\d+])(?!\d{4}[./-]\d{2}[./-]\d{2}(?!\d)|\d{2}[./-]\d{2}[./-]\d{4}(?!\d))(?:\+|\(\+?)?\d(?:[\s()./_‐-―−-]{0,3}\d){8,14}(?!\d)/g;
const PHONE_SEPARATOR_RE = /[\s()./_‐-―−-]/;
const LONG_DIGITS_RE = /\d{9,}/g;

/** Przycina bardzo długi tekst przed maskowaniem, bez niepełnego ostatniego słowa. */
function capRawLength(text: string): string {
  if (text.length <= MAX_RAW_LENGTH) return text;
  let end = MAX_RAW_LENGTH;
  while (end > 0 && !/\s/.test(text[end - 1] ?? ' ')) end--;
  return text.slice(0, end) + '…';
}

function decodeSequence(seq: string): string {
  try {
    return decodeURIComponent(seq);
  } catch {
    return seq;
  }
}

/** Jeden przebieg dekodowania %XX, bez wyjątku przy błędnym kodowaniu. */
function decodeOnce(text: string): string {
  return text.replace(PERCENT_RUN_RE, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      // Ciąg jako całość jest błędnym UTF-8 — dekodujemy jego poprawne fragmenty
      // (np. %40 w „%E2%40”), a błędne bajty zostają bez zmian.
      return run.replace(UTF8_SEQ_RE, decodeSequence);
    }
  });
}

function isControlChar(code: number): boolean {
  return (
    code < 0x20 ||
    (code >= 0x7f && code <= 0x9f) || // DEL i cały zakres C1 (w tym U+0085)
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) || // znaki kierunku tekstu
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** Zamienia znaki sterujące (C0, DEL, C1, separatory linii) na spację — jedna linia na wpis. */
function flattenControlChars(text: string): string {
  let out = '';
  for (const ch of text) {
    out += isControlChar(ch.codePointAt(0) ?? 0) ? ' ' : ch;
  }
  return out;
}

/**
 * Usuwa niewidoczne znaki formatu (\p{Cf}). Znaki kierunku tekstu też należą do
 * Cf, ale zostają dla flattenControlChars, który zamienia je na spację.
 * Usunięcie tylko skleja tekst, więc nie tworzy separatora.
 */
function stripInvisible(text: string): string {
  return text.replace(FORMAT_CHAR_RE, (ch) => (isControlChar(ch.codePointAt(0) ?? 0) ? ch : ''));
}

/**
 * Maskuje wartości par klucz=wartość, gdy nazwa klucza wskazuje na sekret.
 * Iteracyjnie, bez rekurencji: przy zwykłym kluczu szukanie wznawia się od
 * początku wartości, bo może ona zawierać kolejną parę (a=token=x). Długi ciąg
 * „a=a=a=…” nie przepełni więc stosu.
 */
function maskKeyValues(text: string): string {
  const re = new RegExp(KEY_VALUE_RE.source, KEY_VALUE_RE.flags);
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const key = match[1] ?? '';
    const sep = match[2] ?? '';
    if (SECRET_KEY_NAME_RE.test(key)) {
      out += text.slice(last, match.index) + key + sep + '[token]';
      last = match.index + match[0].length;
      re.lastIndex = last;
    } else {
      // Klucz jest niepusty, więc lastIndex zawsze rośnie — pętla się kończy.
      re.lastIndex = match.index + key.length + sep.length;
    }
  }
  return out + text.slice(last);
}

function maskLongAlnum(match: string): string {
  return /\d/.test(match) && /[A-Za-z]/.test(match) ? '[id]' : match;
}

function maskIpv6Run(run: string, offset: number, whole: string): string {
  if (!run.includes(':')) return run;
  const next = whole[offset + run.length];
  const prev = offset > 0 ? whole[offset - 1] : undefined;
  const gluedAfter = next !== undefined && /[\p{L}\p{N}_]/u.test(next);
  const gluedBefore = prev !== undefined && /[\p{L}\p{N}]/u.test(prev);
  let end = run.length;
  while (end > 0 && run[end - 1] === '.') end--;
  const core = run.slice(0, end);
  const tail = run.slice(end);
  for (let start = 0; start < core.length; start++) {
    if (start > 0 && core[start - 1] !== ':') continue;
    let candidate = core.slice(start);
    if (candidate.endsWith(':') && !candidate.endsWith('::')) candidate = candidate.slice(0, -1);
    if (!isIPv6(candidate) || candidate.split(':').filter(Boolean).length < 2) continue;
    // Ciąg przyklejony do słowa (np. „Cache::add”, „std::cout”) jest adresem tylko
    // wtedy, gdy ma cyfrę (np. „ip2001:db8::1”, „2001:db8::1ms”).
    const glued = gluedAfter || (start === 0 && gluedBefore && core[0] !== ':');
    if (glued && !/\d/.test(candidate)) continue;
    return core.slice(0, start) + '[ip]' + core.slice(start + candidate.length) + tail;
  }
  return run;
}

function maskPhone(match: string): string {
  const separated = PHONE_SEPARATOR_RE.test(match) || match.startsWith('+');
  const digits = match.replace(/\D/g, '');
  // Ciągły ciąg cyfr, który nie wygląda na numer PL, zostaje dla reguły [liczba].
  if (!separated && digits.length !== 9 && !/^(?:00)?48\d{9}$/.test(digits)) return match;
  return '[telefon]';
}

/**
 * NFKC (pełna szerokość → ASCII), spłaszczenie znaków sterujących, usunięcie
 * znaków formatu i ponowne przycięcie, bo NFKC może wydłużyć tekst.
 */
function normalizeText(text: string): string {
  return capRawLength(stripInvisible(flattenControlChars(text.normalize('NFKC'))));
}

/** Reguły sekretów: dane logowania w URI, query, cookie, Bearer/Basic, JWT, klucze, klucz=wartość. */
function maskSecrets(text: string): string {
  return maskKeyValues(
    text
      .replace(URI_CREDENTIALS_RE, '$1[dane]@')
      .replace(URL_WITH_QUERY_RE, '[url]')
      .replace(BARE_QUERY_RE, '?[query]')
      .replace(COOKIE_HEADER_RE, '$1$2[cookie]')
      .replace(BEARER_RE, 'Bearer [token]')
      .replace(AUTHORIZATION_BASIC_RE, '$1Basic [token]')
      .replace(BASIC_RE, 'Basic [token]')
      .replace(JWT_RE, '[token]')
      .replace(PROVIDER_KEY_RE, '[token]'),
  );
}

/**
 * Sekrety w bieżącej postaci tekstu, potem NFKC i spłaszczenie, potem znów
 * sekrety. Normalizacja może wytworzyć separator (np. ／ → /), więc działa
 * dopiero na tekście z zamaskowanymi sekretami.
 */
function maskSecretsAroundNormalize(text: string): string {
  return maskSecrets(normalizeText(maskSecrets(stripInvisible(text))));
}

/** Reguły końcowe: e-mail, identyfikatory, IP, telefony, liczby. */
function maskIdentifiers(text: string): string {
  return text
    .replace(EMAIL_RE, '[email]')
    .replace(UUID_IN_TEXT_RE, '[uuid]')
    .replace(UUID_COMPACT_RE, '[uuid]')
    .replace(LONG_ALNUM_RE, maskLongAlnum)
    .replace(IPV6_RUN_RE, maskIpv6Run)
    .replace(IPV4_RE, '[ip]')
    .replace(PHONE_RE, maskPhone)
    .replace(LONG_DIGITS_RE, '[liczba]');
}

/** Maskuje dane wrażliwe w tekście, bez obcinania do limitu wyjścia. */
export function maskText(text: string): string {
  let current = maskSecretsAroundNormalize(capRawLength(text));
  // Dekodowanie %XX po jednym przebiegu: każdy przebieg może odsłonić separator
  // zakodowany o poziom głębiej, więc po każdym znów maskujemy sekrety.
  for (let pass = 0; pass < MAX_DECODE_PASSES; pass++) {
    const next = decodeOnce(current);
    if (next === current) return maskIdentifiers(current);
    current = maskSecretsAroundNormalize(next);
  }
  // Po limicie przebiegów tekst wciąż się dekoduje (wielokrotne kodowanie).
  return decodeOnce(current) === current ? maskIdentifiers(current) : OMITTED_MESSAGE;
}

/** Obcina do `max` znaków (łącznie ze znakiem „…”). */
export function truncate(text: string, max: number = MAX_MESSAGE_LENGTH): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return chars.slice(0, max - 1).join('') + '…';
}

/** Maskowanie i obcięcie komunikatu. Maskujemy przed obcięciem, żeby nie zostawić połówki sekretu. */
export function maskMessage(text: string): string {
  return truncate(maskText(text).trim());
}

// --- Ścieżka -----------------------------------------------------------------

function safeDecode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function maskSegment(segment: string): string {
  if (segment === '') return segment;
  const decoded = safeDecode(segment);
  if (decoded === null) return ':id';
  if (UUID_RE.test(decoded) || /^\d+$/.test(decoded)) return ':id';
  // Znaki spoza zwykłego sluga (np. @, spacje) albo długi ciąg z cyframi
  // wyglądający na token — też :id, żeby e-mail czy token w ścieżce nie wyciekł.
  if (!SAFE_SEGMENT_RE.test(decoded)) return ':id';
  if (decoded.length >= 20 && /\d/.test(decoded)) return ':id';
  // Telefon, IP albo inny numer: co najmniej 6 cyfr, cyfry rozdzielone myślnikami
  // lub kropkami, albo cokolwiek, co zmieniłoby maskowanie tekstu.
  if ((decoded.match(/\d/g)?.length ?? 0) >= 6) return ':id';
  if (/\d+(?:[.-]\d+){2,}/.test(decoded)) return ':id';
  if (maskText(decoded) !== decoded) return ':id';
  return decoded;
}

/** Ścieżka z requestUrl: bez schematu, hosta, query i fragmentu; UUID i liczby → :id. */
export function sanitizePath(requestUrl: string): string | null {
  // Bardzo długi adres pomijamy w całości: przycięcie przez środek segmentu
  // mogłoby zostawić fragment identyfikatora, a pełne maskowanie trwałoby długo.
  if (requestUrl.length > MAX_REQUEST_URL_LENGTH) return null;
  // Wiodące „//” (adres bez schematu) też oznacza host — usuwamy go razem z hostem.
  // Dodatkowe ukośniki („///host/x”) nie zostawiają hosta jako segmentu.
  const withoutHost = requestUrl.replace(/^(?:[a-z][a-z0-9+.-]*:)?\/\/+[^/?#]*/i, '');
  const pathOnly = withoutHost.split(/[?#]/, 1)[0] ?? '';
  if (!pathOnly.startsWith('/')) return pathOnly === '' ? '/' : null;
  const masked = pathOnly.split('/').map(maskSegment).join('/');
  return truncate(masked, MAX_PATH_LENGTH);
}

// --- Wpis ------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseLatencyMs(latency: unknown): number | null {
  if (typeof latency === 'string') {
    const m = /^(\d+(?:\.\d+)?)s$/.exec(latency);
    return m?.[1] ? Math.round(Number(m[1]) * 1000) : null;
  }
  if (isRecord(latency)) {
    const seconds = Number(latency.seconds ?? 0);
    const nanos = Number(latency.nanos ?? 0);
    if (Number.isFinite(seconds) && Number.isFinite(nanos)) {
      return Math.round(seconds * 1000 + nanos / 1e6);
    }
  }
  return null;
}

function pickMessage(raw: Record<string, unknown>): string | null {
  if (typeof raw.textPayload === 'string') return maskMessage(raw.textPayload);
  if (isRecord(raw.jsonPayload) && typeof raw.jsonPayload.message === 'string') {
    return maskMessage(raw.jsonPayload.message);
  }
  return null;
}

// --- Pola błędu wywołania modelu AI -----------------------------------------

/** Komunikat logu z src/lib/ai/model.ts; tylko taki wpis daje pola AI. */
export const AI_FAILURE_MESSAGE = '[AI] Model call failed';

// Dokładne listy wartości z src/lib/ai/model.ts (AIErrorCode, AIUnavailableReason).
const AI_ERROR_CODES = new Set([
  'AI_UNAVAILABLE',
  'AI_PROVIDER_BUSY',
  'AI_PROVIDER_ERROR',
  'AI_RESPONSE_BLOCKED',
]);
const AI_UNAVAILABLE_REASONS = new Set(['missing_project', 'invalid_project', 'key_file_credentials']);

// Dokładna lista nazw funkcji AI przekazywanych do aiErrorMessage/aiErrorResponse
// (src/lib/ai/business/chat.ts, src/app/api/ai/business/chat/route.ts). Wzorzec
// snake_case przepuściłby np. imię i nazwisko, więc nowa funkcja AI trafia tu ręcznie.
const AI_FEATURES = new Set(['business_chat']);
// Nazwa klasy błędu (np. AI_APICallError) albo wynik typeof — identyfikator JS.
const AI_ERROR_NAME_RE = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
// Kod stanu Google (np. RESOURCE_EXHAUSTED): wielkie litery i podkreślnik.
const AI_PROVIDER_ERROR_STATUS_RE = /^[A-Z]{1,32}(?:_[A-Z]{1,32}){0,4}$/;

function matchString(value: unknown, re: RegExp): string | null {
  return typeof value === 'string' && re.test(value) ? value : null;
}

function matchListed(value: unknown, allowed: ReadonlySet<string>): string | null {
  return typeof value === 'string' && allowed.has(value) ? value : null;
}

/** Nazwa błędu, która przeszła wzorzec, ale wygląda na token (cyfry i litery ≥ 20), odpada. */
function matchErrorName(value: unknown): string | null {
  const name = matchString(value, AI_ERROR_NAME_RE);
  return name !== null && maskText(name) === name ? name : null;
}

function matchHttpStatus(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : null;
}

/**
 * Pola błędu wywołania modelu AI z `jsonPayload`. Tylko dla wpisu z
 * `jsonPayload.message` równym AI_FAILURE_MESSAGE; inny wpis daje same null.
 * Każde pole sprawdzane wzorcem albo listą — wartość spoza wzorca to null,
 * nigdy surowy tekst. Identyfikator salonu nie jest czytany.
 */
export function pickAiErrorFields(raw: Record<string, unknown>): AiErrorFields {
  const payload = isRecord(raw.jsonPayload) ? raw.jsonPayload : null;
  if (payload === null || payload.message !== AI_FAILURE_MESSAGE) {
    return {
      feature: null,
      code: null,
      errorName: null,
      providerStatus: null,
      providerErrorStatus: null,
      reason: null,
    };
  }
  return {
    feature: matchListed(payload.feature, AI_FEATURES),
    code: matchListed(payload.code, AI_ERROR_CODES),
    errorName: matchErrorName(payload.errorName),
    providerStatus: matchHttpStatus(payload.providerStatus),
    providerErrorStatus: matchString(payload.providerErrorStatus, AI_PROVIDER_ERROR_STATUS_RE),
    reason: matchListed(payload.reason, AI_UNAVAILABLE_REASONS),
  };
}

/**
 * Buduje bezpieczny wpis z surowego wpisu gcloud. Zwraca null, gdy wpis nie
 * jest obiektem albo nie ma poprawnego znacznika czasu. Pole `message` jest
 * dodawane tylko przy `options.message === true`.
 */
export function toSafeEntry(raw: unknown, options: OutputOptions = {}): SafeLogEntry | null {
  try {
    if (!isRecord(raw)) return null;
    if (typeof raw.timestamp !== 'string' || !TIMESTAMP_RE.test(raw.timestamp)) return null;

    const http = isRecord(raw.httpRequest) ? raw.httpRequest : {};
    const resource = isRecord(raw.resource) ? raw.resource : {};
    const resourceLabels = isRecord(resource.labels) ? resource.labels : {};

    const severity =
      typeof raw.severity === 'string' && SEVERITIES.has(raw.severity) ? raw.severity : null;
    const revision =
      typeof resourceLabels.revision_name === 'string' &&
      REVISION_RE.test(resourceLabels.revision_name)
        ? resourceLabels.revision_name
        : null;
    const statusNum = Number(http.status);
    const status =
      http.status !== undefined && Number.isInteger(statusNum) && statusNum >= 100 && statusNum <= 599
        ? statusNum
        : null;
    const method =
      typeof http.requestMethod === 'string' && METHODS.has(http.requestMethod)
        ? http.requestMethod
        : null;
    const path = typeof http.requestUrl === 'string' ? sanitizePath(http.requestUrl) : null;

    const entry: SafeLogEntry = {
      timestamp: raw.timestamp,
      severity,
      revision,
      status,
      method,
      path,
      latencyMs: parseLatencyMs(http.latency),
    };
    if (options.ai === true) Object.assign(entry, pickAiErrorFields(raw));
    if (options.message === true) entry.message = pickMessage(raw);
    return entry;
  } catch {
    return null;
  }
}

// --- Formatowanie --------------------------------------------------------------

export function formatText(entry: SafeLogEntry | null, options: OutputOptions = {}): string {
  if (entry === null) return SKIPPED_LINE;
  return outputFields(options)
    .map((field) => {
      const value = entry[field];
      return value === null || value === undefined || value === '' ? EMPTY_FIELD : String(value);
    })
    .join('\t');
}

export function formatJson(entry: SafeLogEntry | null, options: OutputOptions = {}): string {
  if (entry === null) return JSON.stringify({ skipped: true, message: SKIPPED_LINE });
  const ordered: Record<string, unknown> = {};
  for (const field of outputFields(options)) ordered[field] = entry[field] ?? null;
  return JSON.stringify(ordered);
}

export class LogInputError extends Error {}

/**
 * Całe wejście (tekst JSON z gcloud) → linie wyjścia. Puste wejście albo
 * pusta tablica → brak linii. Wejście, które nie jest tablicą JSON, rzuca
 * LogInputError z ogólnym komunikatem (bez fragmentu surowego tekstu).
 */
export function processLogInput(
  input: string,
  options: { json: boolean; message?: boolean; ai?: boolean },
): string[] {
  if (input.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw new LogInputError('Wejście nie jest poprawnym JSON-em (oczekiwano --format=json).');
  }
  if (!Array.isArray(parsed)) {
    throw new LogInputError('Wejście nie jest tablicą JSON (oczekiwano --format=json).');
  }
  const outputOptions: OutputOptions = {
    message: options.message === true,
    ai: options.ai === true,
  };
  const format = options.json ? formatJson : formatText;
  return parsed.map((raw) => format(toSafeEntry(raw, outputOptions), outputOptions));
}
