import { PhotoConsentLinkPage } from "@/components/visit-photos/photo-consent-link-page";
import type { Metadata } from "next";

/**
 * `/zdjecie#<token>` — decyzja klientki o zdjęciu z wizyty i trwały link wycofania zgody
 * (autopilot A4b). Bez logowania.
 *
 * Token jest we FRAGMENCIE adresu (Ethan A4-T1, wariant a): przeglądarka go nie wysyła, więc
 * serwer i log żądań widzą tylko `/zdjecie`. Strona (komponent kliencki) czyta fragment,
 * od razu czyści go z paska adresu i historii (`history.replaceState`, uwaga Ryana do trwałego
 * linku) i wysyła token wyłącznie w treści POST. GET tej strony niczego nie zmienia (A4-T2):
 * stan czyta `POST /api/visit-photos/link` z akcją `open`, decyzję i wycofanie zapisuje
 * dopiero kliknięcie.
 *
 * Nagłówki: `Referrer-Policy: no-referrer` i `X-Robots-Tag` z next.config.ts;
 * `force-dynamic` = `Cache-Control: no-store`. Strona renderuje się także przy wyłączonej
 * fladze `VISIT_PHOTOS_ENABLED`: trwały link wycofania musi działać zawsze (art. 7 ust. 3 RODO);
 * o tym, co strona pokaże (tylko wycofanie, bez miniatury), decyduje trasa `open`.
 * Metadane stałe, bez nazwy salonu.
 */
export const dynamic = "force-dynamic";

const TITLE = "Zdjęcie z wizyty — MyHelper";
const DESCRIPTION = "Decyzja o zdjęciu z wizyty w salonie.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  openGraph: { type: "website", locale: "pl_PL", siteName: "MyHelper", title: TITLE, description: DESCRIPTION },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

export default function PhotoConsentPage() {
  return <PhotoConsentLinkPage />;
}
