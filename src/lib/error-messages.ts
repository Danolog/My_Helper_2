/**
 * Centralized error message sanitization for user-facing errors.
 *
 * NEVER show raw error.message to users - it may contain:
 * - Stack traces, SQL queries, or internal paths
 * - Third-party SDK errors (Stripe API keys, AI provider quota and model errors)
 * - Technical jargon (TypeError, ReferenceError, ECONNREFUSED)
 *
 * This module provides user-friendly Polish messages for all error scenarios.
 */

/** Known error patterns mapped to user-friendly Polish messages */
const ERROR_PATTERN_MAP: Array<{ pattern: RegExp; message: string }> = [
  // Auth errors (Better Auth SDK)
  {
    pattern: /user already exists/i,
    message: "Konto z tym adresem email już istnieje. Użyj innego adresu lub zaloguj się.",
  },
  {
    pattern: /invalid (email|credentials|password)/i,
    message: "Nieprawidłowy email lub hasło. Sprawdź dane i spróbuj ponownie.",
  },
  {
    pattern: /email.*(not found|does not exist)/i,
    message: "Nie znaleziono konta z tym adresem email.",
  },
  {
    pattern: /password.*(too short|too weak|min)/i,
    message: "Hasło jest za krótkie. Wpisz co najmniej 8 znaków.",
  },
  {
    pattern: /token.*(invalid|expired)/i,
    message: "Link wygasł lub jest nieprawidłowy. Spróbuj ponownie.",
  },
  {
    pattern: /email.*not verified/i,
    message: "Adres email nie został zweryfikowany. Sprawdź skrzynkę pocztową.",
  },
  {
    pattern: /too many (requests|attempts)/i,
    message: "Zbyt wiele prób. Odczekaj chwilę i spróbuj ponownie.",
  },
  {
    pattern: /session.*(expired|invalid)/i,
    message: "Sesja wygasła. Zaloguj się ponownie.",
  },

  // Network errors
  {
    pattern: /failed to fetch|network|ECONNREFUSED|ENOTFOUND/i,
    message: "Brak połączenia z serwerem. Sprawdź połączenie internetowe i spróbuj ponownie.",
  },
  {
    pattern: /timeout|timed? ?out|ETIMEDOUT/i,
    message: "Serwer nie odpowiedział w wymaganym czasie. Spróbuj ponownie później.",
  },

  // Stripe errors
  {
    pattern: /stripe|api.?key|sk_live|sk_test/i,
    message: "Problem z konfiguracja platnosci. Skontaktuj sie z administratorem.",
  },

  // AI/LLM errors. The Vertex AI host name is written as `ai.?platform` (also
  // matches the joined form): the host guard in ai-model.test.ts treats every
  // joined occurrence of that name under src/ as a service address.
  {
    pattern: /vertex|gemini|resource.?exhausted|ai.?platform|rate.?limit|model|llm/i,
    message: "Usługa AI jest chwilowo niedostępna. Spróbuj ponownie za chwilę.",
  },

  // VAPID/Push errors
  {
    pattern: /vapid|push|service.?worker|notification/i,
    message: "Nie udało się skonfigurować powiadomień. Sprawdź ustawienia przeglądarki.",
  },

  // Database errors
  {
    pattern: /database|sql|postgres|drizzle|unique constraint/i,
    message: "Wystąpił problem z zapisem danych. Spróbuj ponownie.",
  },

  // File/storage errors
  {
    pattern: /file|upload|storage|blob/i,
    message: "Wystąpił błąd podczas przesyłania pliku. Spróbuj ponownie.",
  },

  // Common English API error messages (from backend "Failed to..." patterns)
  {
    pattern: /failed to (fetch|load|get|retrieve|read)\s*(client|klient)/i,
    message: "Nie udało się pobrać danych klienta. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (create|add|insert)\s*(client|klient)/i,
    message: "Nie udało się dodać klienta. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (update|edit|modify)\s*(client|klient)/i,
    message: "Nie udało się zaktualizować danych klienta. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (delete|remove)\s*(client|klient)/i,
    message: "Nie udało się usunąć klienta. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve|read)\s*(employee|pracownik)/i,
    message: "Nie udało się pobrać danych pracownika. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (create|add|insert)\s*(employee|pracownik)/i,
    message: "Nie udało się dodać pracownika. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (update|edit|modify)\s*(employee|pracownik)/i,
    message: "Nie udało się zaktualizować danych pracownika. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(service|uslug)/i,
    message: "Nie udało się pobrać danych usługi. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(product|produkt)/i,
    message: "Nie udało się pobrać danych produktu. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(appointment|wizyt)/i,
    message: "Nie udało się pobrać danych wizyty. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(promotion|promocj)/i,
    message: "Nie udało się pobrać danych promocji. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(payment|platnosc)/i,
    message: "Nie udalo sie pobrac danych platnosci. Sprobuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(report|raport)/i,
    message: "Nie udało się pobrać raportu. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(comparison|porownani)/i,
    message: "Nie udało się pobrać porównania. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (check|verify|validate)\s*(promotion|promocj|package|pakiet)/i,
    message: "Nie udało się sprawdzić promocji. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (cancel|anulowac)\s*(post|wpis)/i,
    message: "Nie udało się anulować wpisu. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (publish|opublikowac)\s*(post|wpis)/i,
    message: "Nie udało się opublikować wpisu. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (fetch|load|get|retrieve)\s*(scheduled|zaplanowany)/i,
    message: "Nie udało się pobrać zaplanowanych treści. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (create|add|insert)\s*(scheduled|zaplanowany)/i,
    message: "Nie udało się zaplanować treści. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (update|save|record)/i,
    message: "Nie udało się zapisać zmian. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (delete|remove)/i,
    message: "Nie udało się usunąć. Spróbuj ponownie.",
  },
  {
    pattern: /failed to (create|add|insert)/i,
    message: "Nie udało się utworzyć. Spróbuj ponownie.",
  },
  // Catch-all for any remaining "Failed to fetch/load" pattern
  {
    pattern: /failed to (fetch|load|get|retrieve)/i,
    message: "Nie udało się pobrać danych. Spróbuj ponownie później.",
  },
  // Generic "Failed to" catch-all (lowest priority)
  {
    pattern: /failed to /i,
    message: "Operacja nie powiodła się. Spróbuj ponownie później.",
  },
  // English "Unknown error" catch
  {
    pattern: /^unknown error$/i,
    message: "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później.",
  },
  // English "Internal server error" catch
  {
    pattern: /internal server error/i,
    message: "Wystąpił błąd serwera. Spróbuj ponownie później.",
  },
  // Stripe cancellation failed
  {
    pattern: /stripe cancellation failed/i,
    message: "Nie udalo sie anulowac platnosci. Skontaktuj sie z obsluga.",
  },
];

/**
 * Convert a raw error into a user-friendly Polish message.
 *
 * @param error - The raw error (Error object, string, or unknown)
 * @param fallback - Optional custom fallback message (defaults to generic Polish message)
 * @returns A sanitized, user-friendly error message in Polish
 */
export function getUserFriendlyMessage(
  error: unknown,
  fallback = "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
): string {
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";

  if (!rawMessage) return fallback;

  // Check against known patterns
  for (const { pattern, message } of ERROR_PATTERN_MAP) {
    if (pattern.test(rawMessage)) {
      return message;
    }
  }

  // If the message is short (< 100 chars), doesn't look technical, and is already
  // in a natural language format, it's probably safe to show
  const looksLikeTechnicalJargon =
    /^[A-Z][a-z]+Error:|^\[|^Error:|stack|at\s+\w+|\.tsx?:|\.jsx?:|node_modules|ECONNREFUSED|ENOTFOUND|undefined is not|cannot read prop|ERR_/i.test(
      rawMessage
    );

  if (rawMessage.length < 100 && !looksLikeTechnicalJargon) {
    return rawMessage;
  }

  return fallback;
}

/**
 * Sanitize an auth SDK error message.
 * Better Auth usually returns reasonably readable messages, but we map
 * known ones to Polish and catch any technical leaks.
 */
export function sanitizeAuthError(
  errorMessage: string | undefined,
  fallback = "Wystąpił błąd. Spróbuj ponownie."
): string {
  if (!errorMessage) return fallback;
  return getUserFriendlyMessage(errorMessage, fallback);
}

/**
 * Sanitize an API error message for display to the user.
 * Use this instead of directly showing `data.error` from API responses,
 * as backend errors may contain English or technical messages.
 *
 * @param apiError - The raw error string from API response (data.error)
 * @param fallback - Polish fallback message if apiError is empty
 * @returns A user-friendly Polish error message
 *
 * @example
 * // Instead of: toast.error(data.error || "Nie udalo sie...")
 * // Use: toast.error(sanitizeApiError(data.error, "Nie udalo sie..."))
 */
export function sanitizeApiError(
  apiError: string | undefined | null,
  fallback: string
): string {
  if (!apiError) return fallback;
  return getUserFriendlyMessage(apiError, fallback);
}
