/**
 * Znaczniki przypomnień SMS o wizycie, które trzeba wyzerować, gdy wizyta
 * dostaje nowy termin albo wraca z odwołanych.
 *
 * - `reminder_sent_at` — „przypomnienie dzień przed obsłużone” (lista „SMS do
 *   wysłania” w trybie z telefonu salonu, trasa przypomnień 24 h);
 * - `reminder_1h_sent_at` — przypomnienie godzinę przed (cron SMS).
 *
 * Znacznik dotyczy terminu, o którym klient już wie. Po przeniesieniu klient
 * powinien dostać przypomnienie o NOWYM terminie, więc wizyta wraca na listę
 * i do okien cronów. Znaczniki przypomnień push (`reminder_push_*`) nie są
 * tu objęte — osobna decyzja.
 *
 * Moduł bez zależności od bazy: używają go trasa edycji wizyty i lista
 * oczekujących, a ich testy mockują warstwę zapytań.
 */
export const REMINDER_MARKS_RESET = {
  reminderSentAt: null,
  reminder1hSentAt: null,
} as const;
