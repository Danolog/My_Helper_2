import { isDemoSalon } from "@/lib/demo-salon";
import { escapeHtml, safeHttpUrl } from "@/lib/escape-html";
import { hostingPlatform } from "@/lib/hosting";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { notifications } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/** Załącznik e-maila (np. PDF bonu). Treść nie trafia do logów ani do `notifications`. */
export interface EmailAttachment {
  filename: string;
  content: Uint8Array;
}

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text?: string | undefined;
  /** Załączniki; Resend przyjmuje treść w base64 (do 40 MB łącznie po zakodowaniu). */
  attachments?: EmailAttachment[] | undefined;
  /**
   * Salon, w imieniu którego idzie e-mail. Pole wymagane, żeby każde wywołanie
   * świadomie wybrało jedno z dwóch:
   * - id salonu: e-mail do klienta salonu. Salon demo (`isDemoSalon`) niczego
   *   nie wysyła, a wysyłka trafia do `notifications` (zob. `recordNotification`);
   * - `null`: tylko e-maile konta (weryfikacja adresu, reset hasła), które idą
   *   do właściciela konta, a nie do klienta żadnego salonu.
   */
  salonId: string | null;
  clientId?: string | undefined;
  /**
   * `false`: `sendEmail` nie zapisuje wysyłki w `notifications`, bo robi to
   * wywołujący (newsletter zapisuje całą partię w jednej transakcji). Blokada
   * salonu demo działa niezależnie od tego pola. Domyślnie zapis jest.
   */
  recordNotification?: boolean | undefined;
  /**
   * Dodatkowe nagłówki wiadomości przekazywane do Resend bez zmian (np.
   * `List-Unsubscribe`). Wywołujący odpowiada za bezpieczne wartości.
   * Bez tego pola żądanie do Resend jest takie jak dotąd.
   */
  headers?: Record<string, string> | undefined;
}

/**
 * Adres e-mail do logu: pierwszy znak lokalnej części + domena
 * („a***@example.com”). Pełny adres nie trafia do logów (hotfix P1).
 */
export function maskEmailAddress(address: string): string {
  const at = address.lastIndexOf("@");
  if (at <= 0) return "***";
  return `${address[0]}***${address.slice(at)}`;
}

export interface EmailResult {
  success: boolean;
  notificationId?: string | undefined;
  error?: string | undefined;
  /** Wysyłka świadomie pominięta (salon demonstracyjny) — nie błąd do ponawiania. */
  skipped?: "demo_salon" | undefined;
}

/** Kod wyniku dla salonu demonstracyjnego (`isDemoSalon`) — e-mail celowo nie wychodzi. */
export const EMAIL_DEMO_SALON_ERROR = "demo_salon";

const RESEND_URL = "https://api.resend.com/emails";
const DEFAULT_FROM = "MyHelper <onboarding@resend.dev>";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Kod wyniku, gdy na produkcji brakuje klucza dostawcy albo nadawcy (`EMAIL_FROM`). */
export const EMAIL_NOT_CONFIGURED_ERROR = "email_not_configured";

type EmailEnv = Readonly<Record<string, string | undefined>>;

/**
 * Produkcja = `NODE_ENV=production` na hostingu (Cloud Run albo Vercel,
 * @/lib/hosting). Lokalny `pnpm start`, serwer E2E w CI i testy nie mają
 * zmiennej hostingu, więc zostają w trybie symulacji jak dotąd.
 */
function isProductionHosting(env: EmailEnv): boolean {
  return env.NODE_ENV === "production" && hostingPlatform(env) !== null;
}

/**
 * Brakujące ustawienia poczty, które na produkcji blokują wysyłkę: nazwy
 * zmiennych (bez wartości). Poza produkcją zawsze [] — tam brak klucza
 * oznacza symulację, a brak nadawcy adres domyślny.
 */
export function missingProductionEmailConfig(env: EmailEnv = process.env): string[] {
  if (!isProductionHosting(env)) return [];
  const missing: string[] = [];
  if (!env.RESEND_API_KEY?.trim()) missing.push("RESEND_API_KEY");
  if (!env.EMAIL_FROM?.trim()) missing.push("EMAIL_FROM");
  return missing;
}

/**
 * True when a real email provider (Resend) is configured.
 * Without RESEND_API_KEY, emails are only logged (simulation mode) and
 * email verification is not enforced at sign-in. Na produkcji wymagany jest
 * też nadawca (`EMAIL_FROM`) — bez niego wysyłka kończy się błędem.
 */
export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY) && missingProductionEmailConfig().length === 0;
}

/** Shape of the (partial) Resend JSON response we care about. */
interface ResendResponse {
  id?: string;
  message?: string;
  name?: string;
}

/**
 * Typy błędów dostawcy dopuszczone do kodu błędu wysyłki. Przepisane dosłownie
 * ze strony https://resend.com/docs/api-reference/errors (odczyt 16.11.2026).
 * Zmiana listy wymaga przeglądu zgodności. Nazwa pola z typem w treści odpowiedzi
 * (`name`) jest założeniem — przy innym kształcie odpowiedzi wynik to "other".
 */
export const PROVIDER_ERROR_TYPES = [
  "application_error",
  "concurrent_idempotent_requests",
  "daily_quota_exceeded",
  "dns_lookup_failed",
  "email_above_quota",
  "forge_not_enabled",
  "forge_unavailable",
  "invalid_attachment",
  "invalid_idempotency_key",
  "invalid_idempotent_request",
  "invalid_parameter",
  "invalid_permission",
  "method_not_allowed",
  "missing_api_key",
  "missing_required_field",
  "missing_required_parameter",
  "monthly_quota_exceeded",
  "not_found",
  "rate_limit_exceeded",
  "resource_locked",
  "restricted_api_key",
  "return_path_unavailable",
  "service_unavailable",
  "suspended_api_key",
  "validation_error",
] as const;

export type ProviderErrorType = (typeof PROVIDER_ERROR_TYPES)[number] | "other";

/** Typ z listy przy dokładnej równości; każda inna wartość (także nie-string) → "other". */
function providerErrorType(name: unknown): ProviderErrorType {
  if (typeof name !== "string") return "other";
  for (const known of PROVIDER_ERROR_TYPES) {
    if (name === known) return known;
  }
  return "other";
}

/**
 * Odpowiedź dostawcy spoza 2xx. Komunikat to sam kod ze statusem HTTP i typem
 * z listy (albo "other") — tekst z odpowiedzi dostawcy nie trafia ani do
 * komunikatu, ani do logu.
 */
export class EmailProviderError extends Error {
  readonly status: number;
  readonly providerType: ProviderErrorType;

  constructor(status: number, providerType: ProviderErrorType) {
    super(`provider_http_${status}_${providerType}`);
    this.name = "EmailProviderError";
    this.status = status;
    this.providerType = providerType;
  }
}

/** Kod nieudanej wysyłki do logu i do `result.error`. */
function sendFailureReason(error: unknown): string {
  return error instanceof EmailProviderError ? error.message : "send_failed";
}

/**
 * Send a single email through the Resend REST API.
 * Throws on non-2xx HTTP statuses and network failures.
 */
async function sendViaResend(apiKey: string, from: string, msg: EmailMessage): Promise<void> {
  const response = await fetch(RESEND_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [msg.to],
      subject: msg.subject,
      html: msg.html,
      ...(msg.text ? { text: msg.text } : {}),
      ...(msg.attachments?.length
        ? {
            attachments: msg.attachments.map((a) => ({
              filename: a.filename,
              content: Buffer.from(a.content).toString("base64"),
            })),
          }
        : {}),
      ...(msg.headers && Object.keys(msg.headers).length > 0 ? { headers: msg.headers } : {}),
    }),
  });

  if (!response.ok) {
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      // Non-JSON response body → typ "other"
    }
    const name = body && typeof body === "object" ? (body as { name?: unknown }).name : undefined;
    throw new EmailProviderError(response.status, providerErrorType(name));
  }

  let data: ResendResponse | null = null;
  try {
    data = (await response.json()) as ResendResponse;
  } catch {
    // Non-JSON response body - the message id is optional
  }

  logger.info("Email sent via Resend", { to: maskEmailAddress(msg.to), messageId: data?.id });
}

/**
 * Save an email notification to the notifications table (audit trail).
 * Only called when the message carries a salon context.
 *
 * Zapis przez bramę salonu wiadomości (#193). Bez salonId (e-mail weryfikacji
 * konta i resetu hasła) albo przy `recordNotification: false` — żadnego
 * zapisu i żadnej puli.
 */
async function saveNotification(
  msg: EmailMessage,
  status: "sent" | "failed"
): Promise<string | undefined> {
  const salonId = msg.salonId;
  if (!salonId || msg.recordNotification === false) return undefined;

  const [notification] = await forSalon(salonId).raw((tx) =>
    tx
      .insert(notifications)
      .values({
        salonId,
        clientId: msg.clientId || null,
        type: "email",
        message: msg.subject,
        status,
        ...(status === "sent" ? { sentAt: new Date() } : {}),
      })
      .returning()
  );

  return notification?.id;
}

/**
 * Best-effort save of a "failed" notification - never throws.
 */
async function saveFailedNotification(msg: EmailMessage): Promise<void> {
  try {
    await saveNotification(msg, "failed");
  } catch {
    // Ignore save failure
  }
}

/**
 * Send an email message.
 *
 * When `RESEND_API_KEY` is configured, the message is sent through the
 * Resend REST API (sender taken from `EMAIL_FROM`).
 *
 * Without a key (e.g. local development), the message is only logged -
 * consistent with the SMS module's simulation mode.
 *
 * Na produkcji (`NODE_ENV=production` na hostingu) symulacji nie ma: brak
 * klucza albo nadawcy to wynik `success: false` z kodem
 * `EMAIL_NOT_CONFIGURED_ERROR`, a wywołujący nie może pokazać „wysłano”.
 *
 * When `salonId` is set (and `recordNotification` is not `false`), the send
 * is saved to the notifications table: status "sent" on success, "failed" on
 * any error.
 *
 * Salon demonstracyjny (`isDemoSalon(salonId)`): nic nie wychodzi i nic nie
 * jest zapisywane, tylko log. E-maile konta (weryfikacja, reset hasła) idą
 * z `salonId: null`, więc właścicielka demo dostaje je normalnie.
 */
export async function sendEmail(msg: EmailMessage): Promise<EmailResult> {
  if (isDemoSalon(msg.salonId)) {
    logger.info("Email skipped: demo salon", { salonId: msg.salonId });
    return { success: false, error: EMAIL_DEMO_SALON_ERROR, skipped: "demo_salon" };
  }

  if (!EMAIL_REGEX.test(msg.to)) {
    logger.warn("Invalid email address", { to: maskEmailAddress(msg.to), salonId: msg.salonId });
    await saveFailedNotification(msg);
    return {
      success: false,
      // Wynik trafia do logów wywołujących (newsletter, faktura) — sam kod.
      error: "invalid_address",
    };
  }

  const missingConfig = missingProductionEmailConfig();
  if (missingConfig.length > 0) {
    // Log bez adresu odbiorcy i bez wartości zmiennych: same nazwy brakujących.
    logger.warn("Email not sent: provider not configured in production", {
      reason: EMAIL_NOT_CONFIGURED_ERROR,
      missing: missingConfig,
      salonId: msg.salonId,
    });
    await saveFailedNotification(msg);
    return { success: false, error: EMAIL_NOT_CONFIGURED_ERROR };
  }

  const apiKey = process.env.RESEND_API_KEY;

  try {
    if (apiKey) {
      // Real delivery through Resend
      await sendViaResend(apiKey, process.env.EMAIL_FROM?.trim() || DEFAULT_FROM, msg);
    } else {
      // Simulation mode - log instead of sending (no email provider configured)
      logger.info("Email notification (simulated - no RESEND_API_KEY)", {
        to: maskEmailAddress(msg.to),
        subject: msg.subject,
      });
    }

    const notificationId = await saveNotification(msg, "sent");

    return {
      success: true,
      notificationId,
    };
  } catch (error) {
    // Log i wynik bez treści błędu: kod, nazwa klasy i kod błędu.
    const reason = sendFailureReason(error);
    logger.error("Failed to send email", {
      reason,
      ...toErrorIdentity(error),
      to: maskEmailAddress(msg.to),
    });

    await saveFailedNotification(msg);

    return {
      success: false,
      error: reason,
    };
  }
}

/**
 * Shared minimal HTML layout for transactional emails (Polish).
 *
 * `title` is plain text and is escaped here (a newsletter subject comes from
 * the salon). `bodyHtml` is trusted HTML: callers escape their own values.
 */
export function renderEmailLayout(title: string, bodyHtml: string): string {
  return `<!DOCTYPE html>
<html lang="pl">
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:8px;padding:32px;">
          <tr><td style="font-size:20px;font-weight:bold;color:#111;padding-bottom:16px;">${escapeHtml(title)}</td></tr>
          <tr><td style="font-size:14px;color:#333;line-height:1.6;">${bodyHtml}</td></tr>
          <tr><td style="font-size:12px;color:#999;padding-top:24px;">MyHelper — system rezerwacji dla salonów</td></tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Render a call-to-action button for transactional emails.
 *
 * Only absolute http(s) URLs are accepted: a `javascript:` or `data:` link
 * in an email from our domain is never legitimate, so it throws instead of
 * rendering. Both the URL and the label are escaped.
 */
export function renderEmailButton(url: string, label: string): string {
  const safeUrl = safeHttpUrl(url);
  if (safeUrl === null) {
    throw new Error("renderEmailButton: only absolute http(s) URLs are allowed");
  }
  const href = escapeHtml(safeUrl);
  return `<p style="margin:24px 0;">
    <a href="${href}" style="background:#111;color:#fff;text-decoration:none;padding:12px 24px;border-radius:6px;display:inline-block;font-size:14px;">${escapeHtml(label)}</a>
  </p>
  <p style="font-size:12px;color:#666;">Jeśli przycisk nie działa, skopiuj ten link do przeglądarki:<br/>${href}</p>`;
}

/**
 * Send the account email-verification message (Better Auth flow).
 */
export async function sendVerificationEmail(params: {
  to: string;
  url: string;
}): Promise<EmailResult> {
  const html = renderEmailLayout(
    "Potwierdź swój adres email",
    `<p>Dziękujemy za rejestrację w MyHelper.</p>
     <p>Kliknij poniższy przycisk, aby potwierdzić swój adres email i aktywować konto:</p>
     ${renderEmailButton(params.url, "Potwierdź adres email")}`
  );

  return sendEmail({
    to: params.to,
    // E-mail konta: idzie do właściciela konta, nie do klienta salonu.
    salonId: null,
    subject: "MyHelper — potwierdź swój adres email",
    html,
    text: `Potwierdź swój adres email w MyHelper: ${params.url}`,
  });
}

/**
 * Send the password-reset message (Better Auth flow).
 */
export async function sendPasswordResetEmail(params: {
  to: string;
  url: string;
}): Promise<EmailResult> {
  const html = renderEmailLayout(
    "Reset hasła",
    `<p>Otrzymaliśmy prośbę o zresetowanie hasła do Twojego konta w MyHelper.</p>
     <p>Kliknij poniższy przycisk, aby ustawić nowe hasło. Link jest ważny przez ograniczony czas.</p>
     ${renderEmailButton(params.url, "Ustaw nowe hasło")}
     <p style="font-size:12px;color:#666;">Jeśli to nie Ty prosiłeś o reset hasła, zignoruj tę wiadomość.</p>`
  );

  return sendEmail({
    to: params.to,
    // E-mail konta: idzie do właściciela konta, nie do klienta salonu.
    salonId: null,
    subject: "MyHelper — reset hasła",
    html,
    text: `Ustaw nowe hasło w MyHelper: ${params.url}`,
  });
}
