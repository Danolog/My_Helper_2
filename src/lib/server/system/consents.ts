/**
 * Wyjście systemowe: link wypisania ze zgody klienta (`/wypisz/<token>`)
 * i link potwierdzenia zgody gościa (`/potwierdz/<token>`).
 *
 * `resolveConsentUnsubscribeToken`: osoba klikająca link nie ma sesji, więc
 * salon zgody trzeba ustalić przed wejściem w `forSalon` (wzór
 * `resolveVisitToken`). Kontrakt: tylko odczyt, dopasowanie równościowe po
 * tokenie o sprawdzonym kształcie, zwraca wyłącznie id wiersza, salon, kartę,
 * cel i stan wycofania. Wycofanie i odczyt nazwy salonu idą przez
 * `forSalon(salonId)` z wyniku (`src/lib/consents/registry.ts`).
 *
 * `resolveConsentConfirmToken`: ten sam kontrakt dla tokenu potwierdzenia —
 * tylko odczyt, równość po SKRÓCIE tokenu o sprawdzonym kształcie (w bazie
 * leży tylko skrót, `src/lib/consents/confirm-token.ts`), zwraca id wiersza
 * i salon. Stan i potwierdzenie czyta i zapisuje `forSalon(salonId)`.
 *
 * Każda nowa funkcja tutaj zmienia migawkę rejestru `system/`
 * (`__tests__/lib/system-registry.test.ts`) i migawkę importerów
 * (`__tests__/lint/system-importers.test.ts`).
 */
import { eq } from "drizzle-orm";
import { hashConfirmToken, isConfirmTokenShape } from "@/lib/consents/confirm-token";
import { CONSENT_UNSUBSCRIBE_TOKEN_PATTERN } from "@/lib/consents/constants";
import { clientConsents } from "@/lib/schema";
import { dbSystem } from "./db-system";

export type ConsentUnsubscribeTarget = {
  consentId: string;
  salonId: string;
  clientId: string | null;
  purpose: string;
  withdrawnAt: Date | null;
};

/** Wiersz zgody dla tokenu; null, gdy token ma zły kształt albo jest nieznany. */
export async function resolveConsentUnsubscribeToken(token: string): Promise<ConsentUnsubscribeTarget | null> {
  if (!CONSENT_UNSUBSCRIBE_TOKEN_PATTERN.test(token)) return null;

  const [row] = await dbSystem
    .select({
      consentId: clientConsents.id,
      salonId: clientConsents.salonId,
      clientId: clientConsents.clientId,
      purpose: clientConsents.purpose,
      withdrawnAt: clientConsents.withdrawnAt,
    })
    .from(clientConsents)
    .where(eq(clientConsents.unsubscribeToken, token))
    .limit(1);

  return row ?? null;
}

export type ConsentConfirmTarget = {
  consentId: string;
  salonId: string;
};

/** Wiersz zgody dla tokenu potwierdzenia; null, gdy token ma zły kształt albo jest nieznany. */
export async function resolveConsentConfirmToken(token: string): Promise<ConsentConfirmTarget | null> {
  if (!isConfirmTokenShape(token)) return null;

  // Unieważniony token (NULL) nie pasuje do żadnego skrótu.
  const [row] = await dbSystem
    .select({ consentId: clientConsents.id, salonId: clientConsents.salonId })
    .from(clientConsents)
    .where(eq(clientConsents.confirmToken, hashConfirmToken(token)))
    .limit(1);

  return row ?? null;
}
