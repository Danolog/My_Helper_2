import { CONSENT_UNSUBSCRIBE_TOKEN_PATTERN } from "@/lib/consents/constants";

/**
 * GET `/wypisz/<token>` — stara postać linku wypisania, z tokenem w ŚCIEŻCE. Tak wyglądają
 * linki w wiadomościach wysłanych przed przeniesieniem tokenu do fragmentu,
 * a link wypisania musi działać zawsze (art. 7 ust. 3 RODO).
 *
 * Przekierowanie na `/wypisz#<token>` zamiast drugiej strony: jedna strona i jedna
 * ścieżka odczytu zamiast dwóch do utrzymania, a nowe wiadomości tokenu w ścieżce już
 * nie mają. Samo żądanie starego linku nadal niesie token w ścieżce; jego wpis w logu
 * żądań wycina reguła z `infra/gcp/logging.sh` (zostaje, dopóki krążą stare linki),
 * a ta trasa niczego nie loguje. Przekierowanie nie czyta bazy i niczego nie zmienia,
 * więc skaner poczty, który za nim pójdzie, nie wypisze klientki.
 *
 * Token o złym kształcie: przekierowanie na `/wypisz` bez fragmentu (strona pokazuje
 * „link nie działa”), żeby obcy tekst ze ścieżki nie trafiał do adresu strony.
 * Adres względny w `Location` (RFC 9110): bez zależności od nagłówków hosta za proxy.
 */
export const dynamic = "force-dynamic";

const PAGE_PATH = "/wypisz";

type RouteContext = { params: Promise<{ token: string }> };

export async function GET(_request: Request, { params }: RouteContext) {
  const { token } = await params;
  const location = CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token) ? `${PAGE_PATH}#${token}` : PAGE_PATH;
  return new Response(null, {
    status: 307,
    headers: { Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
