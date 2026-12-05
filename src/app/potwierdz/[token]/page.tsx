import { headers } from "next/headers";
import { ConsentLinkAction } from "@/components/consents/consent-link-action";
import { CONSENT_LINK_RATE_LIMIT_TEXT, consentLinkRateLimit } from "@/lib/consents/link-routes";
import { checkConfirmToken } from "@/lib/consents/registry";
import {
  CONFIRM_BUTTON_TEXT,
  CONFIRM_EXPIRED_TEXT,
  CONFIRM_HEADING,
  CONFIRM_INVALID_TEXT,
  CONFIRM_WITHDRAWN_TEXT,
  confirmPromptText,
  confirmedText,
} from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { resolveClientIp } from "@/lib/trusted-proxies";
import type { Metadata } from "next";

/**
 * `/potwierdz/<token>` — potwierdzenie zgody na wiadomości o wolnych terminach
 * zaznaczonej przy rezerwacji online. Link idzie wyłącznie w SMS-ie
 * potwierdzającym rezerwację, czyli na numer, którego zgoda dotyczy: dopiero
 * kliknięcie właściciela numeru czyni zgodę aktywną (cudzy numer wpisany przy
 * rezerwacji nie daje zgody). Bez logowania.
 *
 * GET niczego nie zmienia (podgląd linku nie potwierdza); zapis robi
 * `POST /api/consents/confirm` z tokenem w treści. Stan końcowy (już aktywna,
 * wycofana, wygasła po 30 dniach) od razu jako tekst. Bez danych klienta,
 * tylko nazwa salonu; zły albo nieznany token: jeden tekst bez nazwy salonu.
 *
 * Nagłówki: `Referrer-Policy: no-referrer` i `X-Robots-Tag` z next.config.ts;
 * `force-dynamic` = `Cache-Control: no-store`. Metadane stałe, bez nazwy salonu.
 */
export const dynamic = "force-dynamic";

const TITLE = "Potwierdzenie — MyHelper";
const DESCRIPTION = "Potwierdzenie zgody na wiadomości o wolnych terminach.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  openGraph: { type: "website", locale: "pl_PL", siteName: "MyHelper", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

const ERROR_TEXT = "Nie udało się teraz otworzyć potwierdzenia. Spróbuj ponownie za chwilę.";
const SEND_ERROR_TEXT = "Nie udało się teraz potwierdzić. Spróbuj ponownie za chwilę.";

type PageProps = { params: Promise<{ token: string }> };

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold">{CONFIRM_HEADING}</h1>
      {children}
    </main>
  );
}

function Message({ text }: { text: string }) {
  return (
    <Shell>
      <p className="rounded-lg border p-4 text-base" data-testid="confirm-message">
        {text}
      </p>
    </Shell>
  );
}

export default async function ConfirmConsentPage({ params }: PageProps) {
  const { token } = await params;

  const ip = resolveClientIp(await headers()) ?? "unknown";
  const limit = await consentLinkRateLimit.checkAsync(ip);
  if (!limit.success) return <Message text={CONSENT_LINK_RATE_LIMIT_TEXT} />;

  const result = await checkConfirmToken(token).catch((error: unknown) => {
    logger.error("[Consents] confirm page failed", { ...toErrorIdentity(error) });
    return { status: "error" } as const;
  });
  switch (result.status) {
    case "error":
      return <Message text={ERROR_TEXT} />;
    case "invalid":
      return <Message text={CONFIRM_INVALID_TEXT} />;
    case "withdrawn":
      return <Message text={CONFIRM_WITHDRAWN_TEXT} />;
    case "expired":
      return <Message text={CONFIRM_EXPIRED_TEXT} />;
    case "confirmed":
      return <Message text={confirmedText(result.salonName)} />;
    default:
      return (
        <Shell>
          <ConsentLinkAction
            endpoint="/api/consents/confirm"
            token={token}
            prompt={confirmPromptText(result.salonName)}
            buttonText={CONFIRM_BUTTON_TEXT}
            errorText={SEND_ERROR_TEXT}
            testId="confirm-action"
          />
        </Shell>
      );
  }
}
