import { headers } from "next/headers";
import { withdrawByUnsubscribeToken } from "@/lib/consents/registry";
import { UNSUBSCRIBE_INVALID_TEXT, UNSUBSCRIBED_HEADING, unsubscribedText } from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { createRateLimit } from "@/lib/rate-limit";
import { toErrorIdentity } from "@/lib/safe-error";
import { resolveClientIp } from "@/lib/trusted-proxies";
import type { Metadata } from "next";

/**
 * `/wypisz/<token>` — wypisanie z wiadomości o wolnych terminach linkiem
 * z wiadomości (treść okienka.wypisanie.v1). Bez logowania, od razu przy
 * otwarciu: bez przycisku i bez pytania, bo wycofanie zgody ma być tak samo
 * łatwe jak jej udzielenie. Idempotentne: ponowne otwarcie daje ten sam tekst.
 * Działa niezależnie od flagi rejestru zgód.
 *
 * Strona pokazuje tylko nazwę salonu z tekstu po wypisaniu, nigdy danych klienta.
 * Zły albo nieznany token: jeden tekst bez nazwy salonu.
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

/** 30 otwarć na minutę na IP: token ma 256 losowych bitów, limit chroni bazę, nie token. */
const unsubscribeRateLimit = createRateLimit({ interval: 60_000, limit: 30, prefix: "consent-unsubscribe" });
const RATE_LIMIT_TEXT = "Za dużo prób w krótkim czasie. Spróbuj ponownie za minutę.";
const ERROR_TEXT = "Nie udało się teraz wypisać. Spróbuj ponownie za chwilę.";

type PageProps = { params: Promise<{ token: string }> };

function Message({ heading, text }: { heading?: string; text: string }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col gap-4 px-4 py-10">
      <h1 className="text-2xl font-semibold">{heading ?? "Wypisanie"}</h1>
      <p className="rounded-lg border p-4 text-base" data-testid="unsubscribe-message">
        {text}
      </p>
    </main>
  );
}

export default async function UnsubscribePage({ params }: PageProps) {
  const { token } = await params;

  const ip = resolveClientIp(await headers()) ?? "unknown";
  const limit = await unsubscribeRateLimit.checkAsync(ip);
  if (!limit.success) return <Message text={RATE_LIMIT_TEXT} />;

  // JSX poza try/catch (reguła React Compiler): błąd zapisu zamienia się na wynik "error".
  const result = await withdrawByUnsubscribeToken(token).catch((error: unknown) => {
    // Bez tokenu w logu; strona nie pokazuje nic poza prośbą o ponowienie.
    logger.error("[Consents] unsubscribe failed", { ...toErrorIdentity(error) });
    return { status: "error" } as const;
  });
  if (result.status === "error") return <Message text={ERROR_TEXT} />;
  if (result.status === "invalid") return <Message text={UNSUBSCRIBE_INVALID_TEXT} />;
  return <Message heading={UNSUBSCRIBED_HEADING} text={unsubscribedText(result.salonName)} />;
}
