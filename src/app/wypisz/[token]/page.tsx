import { headers } from "next/headers";
import { ConsentLinkAction } from "@/components/consents/consent-link-action";
import { CONSENT_LINK_RATE_LIMIT_TEXT, consentLinkRateLimit } from "@/lib/consents/link-routes";
import { checkUnsubscribeToken } from "@/lib/consents/registry";
import {
  UNSUBSCRIBE_BUTTON_TEXT,
  UNSUBSCRIBE_INVALID_TEXT,
  UNSUBSCRIBED_HEADING,
  unsubscribePromptText,
  unsubscribedText,
} from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { resolveClientIp } from "@/lib/trusted-proxies";
import type { Metadata } from "next";

/**
 * `/wypisz/<token>` — wypisanie z wiadomości o wolnych terminach linkiem
 * z wiadomości (treść okienka.wypisanie.v1). Bez logowania.
 *
 * GET niczego nie zmienia: podgląd linku w komunikatorze, skaner poczty albo
 * prefetch nie mogą wypisać klienta bez jego wiedzy (fałszywy dowód
 * wycofania). Strona pokazuje nazwę salonu i jeden przycisk „Wypisz mnie”;
 * zapis robi `POST /api/consents/unsubscribe` z tokenem w treści. Zgoda już
 * wycofana: od razu tekst po wypisaniu. Działa niezależnie od flagi rejestru.
 *
 * Strona pokazuje tylko nazwę salonu, nigdy danych klienta. Zły albo nieznany
 * token: jeden tekst bez nazwy salonu.
 *
 * Nagłówki: `Referrer-Policy: no-referrer` i `X-Robots-Tag` z next.config.ts;
 * `force-dynamic` = `Cache-Control: no-store`. Metadane stałe, bez nazwy salonu.
 */
export const dynamic = "force-dynamic";

const TITLE = "Wypisanie — MyHelper";
const DESCRIPTION = "Wypisanie z wiadomości o wolnych terminach.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  openGraph: { type: "website", locale: "pl_PL", siteName: "MyHelper", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

const ERROR_TEXT = "Nie udało się teraz otworzyć wypisania. Spróbuj ponownie za chwilę.";
const SEND_ERROR_TEXT = "Nie udało się teraz wypisać. Spróbuj ponownie za chwilę.";

type PageProps = { params: Promise<{ token: string }> };

function Shell({ heading, children }: { heading?: string | undefined; children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold">{heading ?? "Wypisanie"}</h1>
      {children}
    </main>
  );
}

function Message({ heading, text }: { heading?: string | undefined; text: string }) {
  return (
    <Shell heading={heading}>
      <p className="rounded-lg border p-4 text-base" data-testid="unsubscribe-message">
        {text}
      </p>
    </Shell>
  );
}

export default async function UnsubscribePage({ params }: PageProps) {
  const { token } = await params;

  const ip = resolveClientIp(await headers()) ?? "unknown";
  const limit = await consentLinkRateLimit.checkAsync(ip);
  if (!limit.success) return <Message text={CONSENT_LINK_RATE_LIMIT_TEXT} />;

  // JSX poza try/catch (reguła React Compiler): błąd odczytu zamienia się na wynik "error".
  const result = await checkUnsubscribeToken(token).catch((error: unknown) => {
    // Bez tokenu w logu; strona nie pokazuje nic poza prośbą o ponowienie.
    logger.error("[Consents] unsubscribe page failed", { ...toErrorIdentity(error) });
    return { status: "error" } as const;
  });
  if (result.status === "error") return <Message text={ERROR_TEXT} />;
  if (result.status === "invalid") return <Message text={UNSUBSCRIBE_INVALID_TEXT} />;
  if (result.status === "withdrawn") {
    return <Message heading={UNSUBSCRIBED_HEADING} text={unsubscribedText(result.salonName)} />;
  }
  return (
    <Shell>
      <ConsentLinkAction
        endpoint="/api/consents/unsubscribe"
        token={token}
        prompt={unsubscribePromptText(result.salonName)}
        buttonText={UNSUBSCRIBE_BUTTON_TEXT}
        errorText={SEND_ERROR_TEXT}
        testId="unsubscribe-action"
      />
    </Shell>
  );
}
