import { describe, it, expect } from "vitest";
import {
  getUserFriendlyMessage,
  sanitizeAuthError,
  sanitizeApiError,
} from "@/lib/error-messages";

describe("getUserFriendlyMessage", () => {
  // --- Auth errors ---
  it("should map 'user already exists' to Polish message", () => {
    const msg = getUserFriendlyMessage(new Error("User already exists"));
    expect(msg).toBe(
      "Konto z tym adresem email już istnieje. Użyj innego adresu lub zaloguj się."
    );
  });

  it("should map 'invalid credentials' to Polish message", () => {
    const msg = getUserFriendlyMessage("Invalid credentials");
    expect(msg).toBe(
      "Nieprawidłowy email lub hasło. Sprawdź dane i spróbuj ponownie."
    );
  });

  it("should map 'invalid email' to Polish message", () => {
    expect(getUserFriendlyMessage("invalid email provided")).toBe(
      "Nieprawidłowy email lub hasło. Sprawdź dane i spróbuj ponownie."
    );
  });

  it("should map 'email not found' to Polish message", () => {
    expect(getUserFriendlyMessage("email does not exist")).toBe(
      "Nie znaleziono konta z tym adresem email."
    );
  });

  it("should map 'password too short' to Polish message", () => {
    expect(getUserFriendlyMessage("password too short")).toBe(
      "Hasło jest za krótkie. Wpisz co najmniej 8 znaków."
    );
  });

  it("should map 'token expired' to Polish message", () => {
    expect(getUserFriendlyMessage("token expired")).toBe(
      "Link wygasł lub jest nieprawidłowy. Spróbuj ponownie."
    );
  });

  it("should map 'email not verified' to Polish message", () => {
    expect(getUserFriendlyMessage("email not verified")).toBe(
      "Adres email nie został zweryfikowany. Sprawdź skrzynkę pocztową."
    );
  });

  it("should map 'too many requests' to Polish message", () => {
    expect(getUserFriendlyMessage("Too many requests")).toBe(
      "Zbyt wiele prób. Odczekaj chwilę i spróbuj ponownie."
    );
  });

  it("should map 'session expired' to Polish message", () => {
    expect(getUserFriendlyMessage("session expired")).toBe(
      "Sesja wygasła. Zaloguj się ponownie."
    );
  });

  // --- Network errors ---
  it("should map 'failed to fetch' to network error message", () => {
    expect(getUserFriendlyMessage("Failed to fetch")).toBe(
      "Brak połączenia z serwerem. Sprawdź połączenie internetowe i spróbuj ponownie."
    );
  });

  it("should map 'ECONNREFUSED' to network error message", () => {
    expect(getUserFriendlyMessage("ECONNREFUSED")).toBe(
      "Brak połączenia z serwerem. Sprawdź połączenie internetowe i spróbuj ponownie."
    );
  });

  it("should map 'timeout' to timeout message", () => {
    expect(getUserFriendlyMessage("Request timeout")).toBe(
      "Serwer nie odpowiedział w wymaganym czasie. Spróbuj ponownie później."
    );
  });

  // --- Stripe errors ---
  it("should map stripe-related errors to payment config message", () => {
    expect(getUserFriendlyMessage("Stripe API error")).toBe(
      "Problem z konfiguracja platnosci. Skontaktuj sie z administratorem."
    );
  });

  // --- AI/LLM errors ---
  it("should map AI-related errors to AI unavailable message", () => {
    expect(getUserFriendlyMessage("Vertex rate limit exceeded")).toBe(
      "Usługa AI jest chwilowo niedostępna. Spróbuj ponownie za chwilę."
    );
  });

  it.each([
    "Vertex request failed",
    "Gemini returned no candidates",
    "RESOURCE_EXHAUSTED",
    "Resource exhausted: quota",
    "aiplatform.googleapis.com unreachable",
    "AI Platform error",
  ])("maps Vertex AI provider error %j to AI unavailable message", (raw) => {
    expect(getUserFriendlyMessage(raw)).toBe(
      "Usługa AI jest chwilowo niedostępna. Spróbuj ponownie za chwilę."
    );
  });

  // --- Database errors ---
  it("should map database errors to data save message", () => {
    expect(getUserFriendlyMessage("unique constraint violation on database")).toBe(
      "Wystąpił problem z zapisem danych. Spróbuj ponownie."
    );
  });

  // --- CRUD pattern matching ---
  it("should map 'failed to load client' to Polish client fetch message", () => {
    // Note: "Failed to fetch client" would match the network error pattern first
    // because /failed to fetch/ appears before the CRUD patterns. Use "load" instead.
    expect(getUserFriendlyMessage("Failed to load client data")).toBe(
      "Nie udało się pobrać danych klienta. Spróbuj ponownie."
    );
  });

  it("should map 'failed to create client' to Polish client create message", () => {
    expect(getUserFriendlyMessage("Failed to create client")).toBe(
      "Nie udało się dodać klienta. Spróbuj ponownie."
    );
  });

  it("should map 'failed to update employee' to Polish employee update message", () => {
    expect(getUserFriendlyMessage("Failed to update employee")).toBe(
      "Nie udało się zaktualizować danych pracownika. Spróbuj ponownie."
    );
  });

  it("should map generic 'failed to update' to Polish update message", () => {
    expect(getUserFriendlyMessage("Failed to update records")).toBe(
      "Nie udało się zapisać zmian. Spróbuj ponownie."
    );
  });

  it("should map generic 'failed to delete' to Polish delete message", () => {
    expect(getUserFriendlyMessage("Failed to delete item")).toBe(
      "Nie udało się usunąć. Spróbuj ponownie."
    );
  });

  it("should map generic 'failed to create' to Polish create message", () => {
    expect(getUserFriendlyMessage("Failed to create something")).toBe(
      "Nie udało się utworzyć. Spróbuj ponownie."
    );
  });

  it("should map 'unknown error' to Polish message", () => {
    expect(getUserFriendlyMessage("Unknown error")).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
  });

  it("should map 'internal server error' to Polish message", () => {
    expect(getUserFriendlyMessage("Internal server error")).toBe(
      "Wystąpił błąd serwera. Spróbuj ponownie później."
    );
  });

  // --- Edge cases ---
  it("should return fallback for empty string", () => {
    expect(getUserFriendlyMessage("")).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
  });

  it("should return fallback for null/undefined/non-string/non-Error input", () => {
    expect(getUserFriendlyMessage(null)).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
    expect(getUserFriendlyMessage(undefined)).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
    expect(getUserFriendlyMessage(42)).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
    expect(getUserFriendlyMessage({})).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
  });

  it("should return custom fallback when provided", () => {
    expect(getUserFriendlyMessage(null, "Custom fallback")).toBe(
      "Custom fallback"
    );
  });

  it("should pass through short non-technical messages", () => {
    expect(getUserFriendlyMessage("Cos poszlo nie tak")).toBe(
      "Cos poszlo nie tak"
    );
  });

  it("should filter out technical-looking messages", () => {
    const msg = getUserFriendlyMessage(
      "TypeError: cannot read property 'name' of undefined at Object.handler (/app/src/api/route.ts:15)"
    );
    expect(msg).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
  });

  it("should filter out messages with stack traces", () => {
    const msg = getUserFriendlyMessage("Error: at Object.handler (/some/path.ts:10)");
    expect(msg).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
  });

  it("should filter out long messages (100+ chars) even if not obviously technical", () => {
    const longMsg = "A".repeat(101);
    expect(getUserFriendlyMessage(longMsg)).toBe(
      "Wystąpił nieoczekiwany błąd. Spróbuj ponownie później."
    );
  });

  it("should accept Error objects and extract message", () => {
    const error = new Error("session expired please login again");
    const msg = getUserFriendlyMessage(error);
    expect(msg).toBe("Sesja wygasła. Zaloguj się ponownie.");
  });
});

describe("sanitizeAuthError", () => {
  it("should return fallback for undefined message", () => {
    expect(sanitizeAuthError(undefined)).toBe(
      "Wystąpił błąd. Spróbuj ponownie."
    );
  });

  it("should return custom fallback for undefined message", () => {
    expect(sanitizeAuthError(undefined, "Custom")).toBe("Custom");
  });

  it("should sanitize known auth error patterns", () => {
    expect(sanitizeAuthError("user already exists")).toBe(
      "Konto z tym adresem email już istnieje. Użyj innego adresu lub zaloguj się."
    );
  });

  it("should pass through short, non-technical messages", () => {
    expect(sanitizeAuthError("Hasło zmienione")).toBe("Hasło zmienione");
  });
});

describe("sanitizeApiError", () => {
  it("should return fallback for null", () => {
    expect(sanitizeApiError(null, "Fallback")).toBe("Fallback");
  });

  it("should return fallback for undefined", () => {
    expect(sanitizeApiError(undefined, "Fallback")).toBe("Fallback");
  });

  it("should return fallback for empty string", () => {
    expect(sanitizeApiError("", "Fallback")).toBe("Fallback");
  });

  it("should sanitize known error patterns", () => {
    // Note: "Failed to fetch client" matches /failed to fetch/ (network error) first.
    // Use "Failed to load client" to test the CRUD pattern.
    expect(sanitizeApiError("Failed to load client", "Fallback")).toBe(
      "Nie udało się pobrać danych klienta. Spróbuj ponownie."
    );
  });

  it("should pass through short user-friendly messages", () => {
    expect(sanitizeApiError("Brak uprawnien", "Fallback")).toBe(
      "Brak uprawnien"
    );
  });
});
