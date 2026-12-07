/**
 * Limit prób kodu bonu przy realizacji w panelu (Ethan, PR #736 warunek 1b pkt 3 i PR #738 pkt 3:
 * wyszukiwanie po kodzie z limitem prób). Kod ma 80 bitów losowości, więc zgadywanie i tak jest
 * beznadziejne; limit zamyka jednak drogę do masowego sprawdzania kodów z cudzego wydruku
 * i ogranicza obciążenie bazy.
 *
 * Liczone są tylko nieudane próby: kod w złym formacie albo kod nieznany w salonie wykonującym
 * (bon innego salonu wygląda tak samo). Sprawdzenie bonu, który salon ma, nie zużywa limitu, więc
 * recepcja przy normalnej pracy go nie odczuje. Dwa liczniki w oknie 15 minut: na konto w salonie
 * i na cały salon (kilka kont jednego salonu nie mnoży limitu bez końca). Przed próbą trasa tylko
 * podgląda liczniki (`peekAsync`), a liczy (`checkAsync`) dopiero porażkę. Backend Upstash
 * (wspólny dla instancji), awaryjnie pamięć procesu (`src/lib/rate-limit.ts`).
 *
 * Klucze to identyfikatory salonu i konta; kod ani jego skrót nie trafiają do klucza.
 */
import { createRateLimit } from "@/lib/rate-limit";

/** Okno limitu prób kodu. */
export const VOUCHER_CODE_ATTEMPT_WINDOW_MS = 15 * 60_000;
/** Nieudane próby w oknie na jedno konto w jednym salonie. */
export const VOUCHER_CODE_USER_FAILED_LIMIT = 10;
/** Nieudane próby w oknie na cały salon (wszystkie konta). */
export const VOUCHER_CODE_SALON_FAILED_LIMIT = 30;

const userLimiter = createRateLimit({
  interval: VOUCHER_CODE_ATTEMPT_WINDOW_MS,
  limit: VOUCHER_CODE_USER_FAILED_LIMIT,
  prefix: "voucher-code-user",
});

const salonLimiter = createRateLimit({
  interval: VOUCHER_CODE_ATTEMPT_WINDOW_MS,
  limit: VOUCHER_CODE_SALON_FAILED_LIMIT,
  prefix: "voucher-code-salon",
});

const userKey = (salonId: string, userId: string) => `${salonId}:${userId}`;

/**
 * Czy konto może teraz sprawdzić kod (żaden licznik nie jest wyczerpany). Nie liczy próby.
 * `retryAfterMs` — po ilu milisekundach najwcześniej warto spróbować ponownie.
 */
export async function voucherCodeAttemptAllowed(
  salonId: string,
  userId: string
): Promise<{ allowed: true } | { allowed: false; retryAfterMs: number }> {
  const [user, salon] = await Promise.all([userLimiter.peekAsync(userKey(salonId, userId)), salonLimiter.peekAsync(salonId)]);
  if (user.success && salon.success) return { allowed: true };
  const blocked = [user, salon].filter((r) => !r.success).map((r) => r.reset);
  return { allowed: false, retryAfterMs: Math.max(...blocked) };
}

/** Liczy nieudaną próbę kodu na koncie i w salonie. */
export async function recordFailedVoucherCodeAttempt(salonId: string, userId: string): Promise<void> {
  await Promise.all([userLimiter.checkAsync(userKey(salonId, userId)), salonLimiter.checkAsync(salonId)]);
}

// ─── Publiczny podgląd salda „mam bon” (strona rezerwacji, bez logowania) ──────

/**
 * Podgląd salda z kodu na stronie rezerwacji (Ethan i Ryan, warunki z #744 do „mam bon”):
 * w odróżnieniu od panelu liczy się KAŻDA próba, także udana, i liczy się atomowo PRZED
 * wyszukiwaniem (`checkAsync`: INCR w Upstash albo synchroniczny licznik w pamięci). Podgląd
 * i zapis rozdzielone (`peekAsync` + `checkAsync`) przepuściłyby serię równoległych żądań.
 * Dwa liczniki w tym samym oknie 15 minut: na adres IP (we wszystkich salonach naraz) i na salon.
 * Przed zgadywaniem chronią entropia kodu (80 bitów) i limit IP. Limit salonu to tylko bezpiecznik
 * obciążenia bazy przy ataku z wielu adresów (decyzja CTO w recenzji #749): zablokowanie podglądu
 * w salonie wymaga co najmniej 100 adresów lub podsieci IPv6 /64 w oknie. Żądanie zablokowane
 * limitem IP nie zużywa limitu salonu.
 * Klucze to adres IP i id salonu; kod ani jego skrót nie trafiają do klucza.
 */
export const VOUCHER_PUBLIC_CHECK_IP_LIMIT = 10;
/**
 * Próby podglądu w oknie na jeden salon (wszystkie adresy): bezpiecznik obciążenia, nie ochrona
 * przed zgadywaniem. Stała, bez zmiennej środowiskowej; zmiana wymaga decyzji CTO (test pilnuje równości).
 */
export const VOUCHER_PUBLIC_CHECK_SALON_LIMIT = 1000;

const publicIpLimiter = createRateLimit({
  interval: VOUCHER_CODE_ATTEMPT_WINDOW_MS,
  limit: VOUCHER_PUBLIC_CHECK_IP_LIMIT,
  prefix: "voucher-check-ip",
});

const publicSalonLimiters: Array<{ reset: () => void }> = [];

/**
 * Fabryka licznika salonu z progiem jako parametrem: produkcja używa stałej, a test pg sprawdza
 * atomowość na małym progu (3 × 1000 transakcji w CI byłoby wolne i niestabilne).
 */
export function createPublicVoucherCheckSalonLimiter(limit: number): (salonId: string) => Promise<VoucherAttemptDecision> {
  const limiter = createRateLimit({
    interval: VOUCHER_CODE_ATTEMPT_WINDOW_MS,
    limit,
    prefix: "voucher-check-salon",
  });
  publicSalonLimiters.push(limiter);
  return async (salonId) => decision(await limiter.checkAsync(salonId));
}

const consumeSalonAttempt = createPublicVoucherCheckSalonLimiter(VOUCHER_PUBLIC_CHECK_SALON_LIMIT);

export type VoucherAttemptDecision = { allowed: true } | { allowed: false; retryAfterMs: number };

function decision(result: { success: boolean; reset: number }): VoucherAttemptDecision {
  return result.success ? { allowed: true } : { allowed: false, retryAfterMs: result.reset };
}

/** Liczy próbę podglądu z adresu IP (przed czymkolwiek innym w trasie). */
export async function consumePublicVoucherCheckIpAttempt(ip: string): Promise<VoucherAttemptDecision> {
  return decision(await publicIpLimiter.checkAsync(ip));
}

/** Liczy próbę podglądu w salonie (tuż przed wyszukiwaniem kodu w bazie). */
export async function consumePublicVoucherCheckSalonAttempt(salonId: string): Promise<VoucherAttemptDecision> {
  return consumeSalonAttempt(salonId);
}

/** Tylko testy: wyczyszczenie liczników w pamięci. */
export function resetVoucherCodeAttemptsForTests(): void {
  userLimiter.reset();
  salonLimiter.reset();
  publicIpLimiter.reset();
  for (const limiter of publicSalonLimiters) limiter.reset();
}
