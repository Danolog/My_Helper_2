import { UnsubscribeLinkPage } from "@/components/consents/unsubscribe-link-page";
import type { Metadata } from "next";

/**
 * `/wypisz#<token>` — wypisanie z wiadomości o wolnych terminach linkiem z wiadomości
 * (treść okienka.wypisanie.v1). Bez logowania.
 *
 * Token jest we FRAGMENCIE adresu (wzór `/zdjecie`): przeglądarka
 * go nie wysyła, więc serwer i log żądań platformy widzą tylko `/wypisz`. Strona
 * (komponent kliencki) czyta fragment, od razu czyści go z paska adresu i historii
 * i wysyła token wyłącznie w treści POST. Otwarcie niczego nie zmienia: stan czyta
 * `POST /api/consents/unsubscribe` z akcją `open`, wypisuje dopiero przycisk. Podgląd
 * linku w komunikatorze, skaner poczty ani prefetch nie wypiszą klientki bez jej wiedzy.
 *
 * Stare linki `/wypisz/<token>` przekierowuje `./[token]/route.ts`.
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

export default function UnsubscribePage() {
  return <UnsubscribeLinkPage />;
}
