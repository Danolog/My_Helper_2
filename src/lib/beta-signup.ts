import { z } from "zod";
import { escapeHtml } from "@/lib/escape-html";

/**
 * Zapis salonu do bezpłatnych testów (beta) ze strony `/beta`, do której
 * prowadzi kod QR z ulotki i listu. Zgłoszenie nie trafia do bazy: trasa
 * `POST /api/beta-signup` wysyła jedną wiadomość na adres obsługi, a ta
 * wiadomość jest zapisem zgody (wersja, pełny tekst, data i godzina).
 */

/** Wersja tekstu zgody. Zmiana tekstu = nowa wersja (Z2, Z3…), żeby zapis w poczcie wskazywał, na co ktoś się zgodził. */
export const BETA_CONSENT_VERSION = "Z1";

/** Pełny tekst zgody, pokazywany przy polu wyboru i kopiowany do wiadomości. */
export const BETA_CONSENT_TEXT =
  "Zgadzam się, żeby AMD Dariusz Gradzik (MyHelper) wysłał na podany adres e-mail zaproszenie do bezpłatnych testów MyHelper i wiadomości o tych testach; zgodę mogę w każdej chwili wycofać, odpisując NIE.";

/** Link do informacji o danych pod formularzem. */
export const BETA_PRIVACY_HREF = "/privacy#kontakt-z-salonami";

/** Długości pól (znaki). E-mail: 254 to górna granica adresu według RFC 5321. */
export const BETA_SIGNUP_LIMITS = {
  salonName: 120,
  city: 80,
  email: 254,
  message: 500,
} as const;

/**
 * Pole pułapka: ukryte przed człowiekiem, wypełniają je boty. Ta sama nazwa
 * co w darmowym narzędziu opisu profilu.
 */
export const BETA_SIGNUP_HONEYPOT_FIELD = "website";

const HONEYPOT_MAX_CHARS = 200;

/** Górna granica rozmiaru ciała żądania: pola z limitami mieszczą się z zapasem (polskie znaki to 2 bajty). */
export const BETA_SIGNUP_MAX_BODY_BYTES = 4096;

/** Pole jednowierszowe: przycięte, niepuste, bez znaków nowej linii. */
function singleLine(max: number) {
  return z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n]/.test(value));
}

/**
 * Treść żądania. `consent` musi być dokładnie `true`: bez zaznaczonej zgody
 * nic nie wychodzi. `strictObject` odrzuca nieznane pola.
 */
export const betaSignupRequestSchema = z.strictObject({
  salonName: singleLine(BETA_SIGNUP_LIMITS.salonName),
  city: singleLine(BETA_SIGNUP_LIMITS.city),
  email: z.string().trim().max(BETA_SIGNUP_LIMITS.email).pipe(z.email()),
  message: z.string().trim().max(BETA_SIGNUP_LIMITS.message).optional().default(""),
  consent: z.literal(true),
  [BETA_SIGNUP_HONEYPOT_FIELD]: z.string().max(HONEYPOT_MAX_CHARS).optional().default(""),
});

export type BetaSignupRequest = z.infer<typeof betaSignupRequestSchema>;

export function isBetaHoneypotFilled(request: BetaSignupRequest): boolean {
  return request[BETA_SIGNUP_HONEYPOT_FIELD].trim() !== "";
}

const WARSAW_TIME_ZONE = "Europe/Warsaw";

/**
 * Chwila jako ISO 8601 w czasie Warszawy z przesunięciem, np.
 * `2026-12-10T12:51:59+01:00` (zimą +01:00, latem +02:00). Przesunięcie
 * podaje `Intl` (`longOffset`), więc zmiana czasu nie wymaga własnej tabeli.
 */
export function formatWarsawIsoTimestamp(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: WARSAW_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  // "GMT+01:00"; dla przesunięcia zero Intl zwraca samo "GMT".
  const offset = part("timeZoneName").replace("GMT", "") || "+00:00";
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}${offset}`;
}

/** Stały temat: nie niesie danych zgłoszenia, bo temat trafia do logu wysyłki. */
export const BETA_SIGNUP_EMAIL_SUBJECT = "Zgłoszenie salonu do bety MyHelper";

/**
 * Wiadomość do obsługi: dane zgłoszenia oraz zapis zgody (wersja i pełny
 * tekst). Wartości wpisane przez osobę są escapowane w HTML.
 */
export function buildBetaSignupEmail(
  request: BetaSignupRequest,
  submittedAt: Date
): { subject: string; html: string; text: string } {
  const rows: Array<[label: string, value: string]> = [
    ["Nazwa salonu", request.salonName],
    ["Miejscowość", request.city],
    ["Adres e-mail", request.email],
    ["Wiadomość", request.message || "(brak)"],
    ["Data i godzina (Europe/Warsaw)", formatWarsawIsoTimestamp(submittedAt)],
    ["Wersja zgody", BETA_CONSENT_VERSION],
    ["Tekst zgody", BETA_CONSENT_TEXT],
  ];

  const html = `<h1 style="font-size:18px;margin:0 0 16px">${escapeHtml(BETA_SIGNUP_EMAIL_SUBJECT)}</h1>
<table style="border-collapse:collapse">${rows
    .map(
      ([label, value]) =>
        `<tr><th style="text-align:left;vertical-align:top;padding:4px 12px 4px 0">${escapeHtml(label)}</th><td style="padding:4px 0;white-space:pre-wrap">${escapeHtml(value)}</td></tr>`
    )
    .join("")}</table>`;
  const text = rows.map(([label, value]) => `${label}: ${value}`).join("\n");

  return { subject: BETA_SIGNUP_EMAIL_SUBJECT, html, text };
}
