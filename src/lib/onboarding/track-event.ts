/**
 * Wysyłka zdarzenia pomiaru kreatora z przeglądarki do
 * `POST /api/onboarding/events` (spec kreatora 1.1, 7.3).
 *
 * Bez czekania i bez skutków dla interfejsu: błąd sieci albo odpowiedź inna
 * niż 204 są pomijane — pomiar nie może zatrzymać kreatora. `keepalive`:
 * zdarzenie wysłane tuż przed nawigacją (np. „Przejdę do panelu”) dochodzi
 * mimo zamknięcia strony. Bez danych osobowych (schemat trasy je odrzuca).
 */
import { mutationFetch } from "@/lib/api-client";
import type { OnboardingClientEvent } from "@/lib/onboarding/events";

export const ONBOARDING_EVENTS_PATH = "/api/onboarding/events";

export function trackOnboardingEvent(event: OnboardingClientEvent): void {
  try {
    void mutationFetch(ONBOARDING_EVENTS_PATH, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Brak fetch w środowisku albo błąd synchroniczny — pomiar pomijamy.
  }
}
