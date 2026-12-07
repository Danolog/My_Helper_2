/**
 * Limity wywołań narzędzia z AI bez konta (opis profilu, trasa w PR 5).
 *
 * Model bez salonu kosztuje bez przychodu i bez wiersza zużycia w bazie
 * (`ai_generated_media.salon_id` jest NOT NULL), więc koszt pilnują tylko te
 * liczniki w Upstash. Trasa woła `checkFreeToolAILimit()` po walidacji danych,
 * a przed `getChatModel()`; każda odmowa zapada przed wywołaniem modelu.
 *
 * Kolejność sprawdzeń:
 * 1. Adres IP klienta. `"unknown"` = odmowa (503): wszyscy bez rozpoznanego
 *    adresu dzieliliby jeden kubełek i blokowali się nawzajem.
 * 2. Warunek kosztu: limit narzędzia musi być mniejszy niż 10% globalnego
 *    sufitu AI (`AI_GLOBAL_DAILY_REQUEST_LIMIT`). Wywołanie narzędzia nadal
 *    liczy się do sufitu, więc większy limit mógłby wyłączyć AI salonom.
 *    Inaczej odmowa (503) dla każdego zapytania, bez zużycia liczników.
 * 3. Podgląd puli dziennej (bez liczenia): pula już wyczerpana = odmowa 429
 *    bez zużycia limitu adresu. Inaczej ktoś odrzucony tuż przed odnowieniem
 *    puli traciłby swoje próby na prawie dobę (okno adresu jest stałe).
 * 4. Limit na adres: 3 na 24 h (IPv6 przycięte do /64 w `getClientIp`).
 * 5. Limit dzienny narzędzia: `FREE_TOOL_AI_DAILY_LIMIT` (domyślnie 100) na
 *    24 h, jeden klucz dla wszystkich adresów. Rozstrzyga ten licznik, nie
 *    podgląd z kroku 3: równoległe zapytania między podglądem a zliczeniem
 *    mogą zużyć najwyżej kilka prób adresów, ale nie przekroczą puli.
 *
 * Liczniki są fail-closed: bez Upstash albo przy jego błędzie odmowa (503),
 * nigdy licznik w pamięci instancji (przy kilku instancjach limit mnożyłby się
 * przez ich liczbę). Limit zużywa każde zapytanie, które doszło do licznika,
 * także gdy model potem zawiedzie: prościej i bezpieczniej niż zliczanie po
 * odpowiedzi.
 *
 * W logach tylko powód odmowy i limit: bez adresu IP i bez treści zapytania.
 */

import { NextResponse } from "next/server";
import { getAIGlobalDailyRequestLimit } from "@/lib/ai/global-limit";
import { logger } from "@/lib/logger";
import {
  createRateLimit,
  getClientIp,
  RateLimitUnavailableError,
} from "@/lib/rate-limit";

/** Okno obu liczników: stałe 24 h od pierwszego zapytania w oknie. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Zapytania z jednego adresu IP (sieci /64 dla IPv6) w oknie — decyzja W18. */
export const FREE_TOOL_AI_PER_IP_LIMIT = 3;

/** Domyślny dzienny limit narzędzia, wszystkie adresy razem — decyzja W18. */
export const FREE_TOOL_AI_DAILY_LIMIT_DEFAULT = 100;

/**
 * Największa część globalnego sufitu AI, jaką może zająć narzędzie (ściśle
 * mniej niż 10%). Domyślnie 100 z 2000 = 5% na okno narzędzia; okna narzędzia
 * i sufitu są stałe 24 h i nie są wyrównane, więc na styku okien chwilowo do 10%.
 */
const MAX_SHARE_OF_GLOBAL_LIMIT_DIVISOR = 10;

/** Klucz adresu, którego nie udało się ustalić (`getClientIp`). */
const UNKNOWN_IP = "unknown";

/** Jeden stały klucz licznika dziennego, bez danych osobowych. */
const DAILY_KEY = "all";

/**
 * Licznik dzienny liczy bez własnego progu (jak `global-limit.ts`): próg
 * czytamy ze zmiennej przy każdym sprawdzeniu, a liczbę zapytań odtwarzamy
 * z `remaining`.
 */
const COUNTER_CEILING = Number.MAX_SAFE_INTEGER;

/** Tylko dodatnia liczba całkowita w zapisie dziesiętnym; reszta → domyślna. */
const POSITIVE_INTEGER = /^[0-9]+$/;

let ipLimiter: ReturnType<typeof createRateLimit> | null = null;
let dailyLimiter: ReturnType<typeof createRateLimit> | null = null;

/**
 * Limitery tworzone przy pierwszym sprawdzeniu, nie przy imporcie (import nie
 * startuje timera sprzątania). Oba fail-closed: bez licznika w pamięci.
 */
function getIpLimiter(): ReturnType<typeof createRateLimit> {
  ipLimiter ??= createRateLimit({
    interval: WINDOW_MS,
    limit: FREE_TOOL_AI_PER_IP_LIMIT,
    prefix: "free-ai-ip",
    failClosed: true,
  });
  return ipLimiter;
}

function getDailyLimiter(): ReturnType<typeof createRateLimit> {
  dailyLimiter ??= createRateLimit({
    interval: WINDOW_MS,
    limit: COUNTER_CEILING,
    prefix: "free-ai-day",
    failClosed: true,
  });
  return dailyLimiter;
}

/**
 * Dzienny limit narzędzia ze zmiennej `FREE_TOOL_AI_DAILY_LIMIT`. Brak, pusta
 * albo zła wartość (zero, ujemna, ułamek, zapis wykładniczy, poza zakresem
 * bezpiecznych liczb całkowitych) daje wartość domyślną.
 */
export function getFreeToolAIDailyLimit(): number {
  // Odczyt wprost, nie przez nazwę w stałej: strażnik manifestu zmiennych go widzi.
  const raw = process.env.FREE_TOOL_AI_DAILY_LIMIT?.trim();
  if (!raw || !POSITIVE_INTEGER.test(raw)) return FREE_TOOL_AI_DAILY_LIMIT_DEFAULT;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : FREE_TOOL_AI_DAILY_LIMIT_DEFAULT;
}

/**
 * Czy limit narzędzia jest ściśle mniejszy niż 10% globalnego sufitu AI.
 * Porównanie na liczbach całkowitych (`limit * 10 < sufit`), bez ułamków.
 */
export function isFreeToolAILimitWithinGlobalShare(
  toolLimit: number = getFreeToolAIDailyLimit(),
  globalLimit: number = getAIGlobalDailyRequestLimit(),
): boolean {
  return toolLimit * MAX_SHARE_OF_GLOBAL_LIMIT_DIVISOR < globalLimit;
}

/** Powody odmowy; w logu tylko ten kod i limit. */
export type FreeToolAILimitDenial =
  | { allowed: false; status: 429; reason: "ip_limit" | "daily_limit"; retryAfterMs: number }
  | {
      allowed: false;
      status: 503;
      reason: "unknown_ip" | "over_global_share" | "limiter_unavailable";
    };

export type FreeToolAILimitResult = { allowed: true } | FreeToolAILimitDenial;

function deny(denial: FreeToolAILimitDenial, limit?: number): FreeToolAILimitDenial {
  logger.warn("[AI FreeTool] limit refused", {
    feature: "free_profile_description",
    reason: denial.reason,
    ...(limit === undefined ? {} : { limit }),
  });
  return denial;
}

/**
 * Zalicza zapytanie do limitów i mówi, czy wolno wywołać model. Wołać raz na
 * zapytanie, po walidacji danych i tuż przed `getChatModel()`.
 * Przy odmowie limitu adresu licznik dzienny nie jest zużywany, a przy
 * wyczerpanej puli dziennej nie jest zużywany limit adresu.
 */
export async function checkFreeToolAILimit(request: Request): Promise<FreeToolAILimitResult> {
  const ip = getClientIp(request);
  if (ip === UNKNOWN_IP) {
    return deny({ allowed: false, status: 503, reason: "unknown_ip" });
  }

  const dailyLimit = getFreeToolAIDailyLimit();
  if (!isFreeToolAILimitWithinGlobalShare(dailyLimit)) {
    return deny({ allowed: false, status: 503, reason: "over_global_share" }, dailyLimit);
  }

  try {
    // Podgląd bez liczenia: przy wyczerpanej puli nie zjadamy limitu adresu.
    const dailyPeek = await getDailyLimiter().peekAsync(DAILY_KEY);
    if (COUNTER_CEILING - dailyPeek.remaining >= dailyLimit) {
      return deny(
        { allowed: false, status: 429, reason: "daily_limit", retryAfterMs: dailyPeek.reset },
        dailyLimit,
      );
    }

    const perIp = await getIpLimiter().checkAsync(ip);
    if (!perIp.success) {
      return deny(
        { allowed: false, status: 429, reason: "ip_limit", retryAfterMs: perIp.reset },
        FREE_TOOL_AI_PER_IP_LIMIT,
      );
    }

    const daily = await getDailyLimiter().checkAsync(DAILY_KEY);
    const count = COUNTER_CEILING - daily.remaining;
    if (count > dailyLimit) {
      return deny(
        { allowed: false, status: 429, reason: "daily_limit", retryAfterMs: daily.reset },
        dailyLimit,
      );
    }
  } catch (error) {
    if (error instanceof RateLimitUnavailableError) {
      return deny({ allowed: false, status: 503, reason: "limiter_unavailable" });
    }
    throw error;
  }

  return { allowed: true };
}

/** Teksty odmów dla osoby bez konta: co się stało i co może zrobić. */
export const FREE_TOOL_AI_LIMIT_MESSAGES = {
  ip_limit:
    "Z tego połączenia wykorzystano już 3 propozycje na dobę. Spróbuj ponownie później.",
  daily_limit:
    "Dzienna pula propozycji dla wszystkich już się wyczerpała. Spróbuj ponownie później.",
  unavailable:
    "Generator jest chwilowo niedostępny. Spróbuj ponownie za kilka minut.",
} as const;

const NO_STORE = { "Cache-Control": "no-store" } as const;

/**
 * Odpowiedź dla odmowy: 429 z `Retry-After` (sekundy, co najmniej 1) albo 503
 * z jednym tekstem dla każdej przyczyny po stronie serwera (bez szczegółów
 * konfiguracji dla osoby z zewnątrz).
 */
export function freeToolAILimitResponse(denial: FreeToolAILimitDenial): NextResponse {
  if (denial.status === 429) {
    return NextResponse.json(
      { success: false, code: "RATE_LIMITED", error: FREE_TOOL_AI_LIMIT_MESSAGES[denial.reason] },
      {
        status: 429,
        headers: {
          ...NO_STORE,
          "Retry-After": String(Math.max(1, Math.ceil(denial.retryAfterMs / 1000))),
        },
      },
    );
  }
  return NextResponse.json(
    { success: false, code: "AI_UNAVAILABLE", error: FREE_TOOL_AI_LIMIT_MESSAGES.unavailable },
    { status: 503, headers: NO_STORE },
  );
}

/** Zeruje limitery (testy). Nie dotyka Upstash. */
export function resetFreeToolAILimit(): void {
  ipLimiter = null;
  dailyLimiter = null;
}
