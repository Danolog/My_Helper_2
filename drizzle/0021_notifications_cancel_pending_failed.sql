-- Stare powiadomienia o odwołaniu wizyty przez salon: 'pending' → 'failed'.
--
-- Migracja wyłącznie danych, bez zmian schematu (snapshot 0021 = snapshot 0020).
--
-- Skąd te wiersze: DELETE /api/appointments/[id] do PR #608 nie wysyłał SMS-a,
-- tylko wstawiał do notifications wiersz type = 'sms', status = 'pending'
-- (salon_id wizyty, client_id klienta, sent_at puste). Nic nigdy nie czytało
-- wierszy 'pending' (żaden cron ani kolejka), więc żaden z nich nie wyszedł.
-- Oznaczamy je jako nieudane zamiast usuwać: zostaje ślad, że salon chciał powiadomić klienta i że to nie poszło.
--
-- Powód („nie wysłano — stary kod anulowania, naprawione w #608”) zostaje tylko
-- w tym komentarzu: tabela notifications nie ma kolumny na opis błędu, a treści
-- message nie zmieniamy (to treść, którą salon chciał wysłać).
--
-- Warunek jest wąski: typ, status, puste sent_at i treść pasująca w całości
-- (^…$) do jednego z dwóch szablonów starego kodu:
--   1. 08.02–15.11.2026 (Feature #62, 1a53a205):
--      Szanowny/a {klient}, Twoja wizyta "{usługa}" zaplanowana na {data}
--      zostala anulowana.[ Zadatek w kwocie {kwota} PLN zostanie zwrocony.
--      | Zadatek w kwocie {kwota} PLN nie podlega zwrotowi (anulacja mniej niz
--      24h przed wizyta).]
--   2. 15.11–01.12.2026 (#98, buildSalonCancellationSms, tekst bez polskich liter):
--      {salon}: Twoja wizyta {usługa} {d miesiąca rrrr} zostala odwolana przez
--      salon. + jedno z: Zadatek {kwota} PLN wroci w calosci w ciagu 5-10 dni
--      roboczych. | W sprawie zwrotu zadatku {kwota} PLN skontaktuj sie z
--      salonem[: {telefon}]. | W sprawie nowego terminu skontaktuj sie z
--      salonem[: {telefon}].
--
-- Czego NIE dotyka (też bywały 'pending' typu 'sms', kod usunięty 15.11.2026):
--   - SMS o zwrocie zadatku z src/lib/refund.ts („…informujemy o zwrocie zadatku…”),
--   - odwołanie przez asystenta głosowego („…zostala anulowana przez asystenta
--     glosowego.”) — szablon 1 wymaga kropki zaraz po „zostala anulowana”.
-- Ani żadnych wierszy push/email/system, ani 'sent'/'failed'. Obecny kod nie
-- zapisuje do notifications statusu 'pending' (sendSms/sendPush/sendEmail
-- zapisują 'sent' albo 'failed').
--
-- SET LOCAL lock_timeout (jak każda migracja od 0015): UPDATE bierze blokady
-- wierszy notifications; jeśli w 5 s nie dostanie którejś z nich, migracja
-- kończy się błędem 55P03 i nic się nie zmienia. Ponowienie = ponowne
-- uruchomienie migracji.
--
-- Idempotentna: po pierwszym przebiegu wiersze mają status 'failed', więc
-- ponowne uruchomienie nic nie zmienia.
--
-- RLS: notifications ma politykę tenant_isolation (0005, 0010) bez FORCE ROW
-- LEVEL SECURITY. Migrator (Job myhelper-migrate / drizzle-kit migrate) działa
-- jako właściciel tabel (inaczej nie przeszłyby ALTER TABLE i CREATE POLICY
-- z wcześniejszych migracji), więc widzi wiersze wszystkich salonów — tak jak
-- UPDATE w 0017. Pod rolą objętą RLS UPDATE nie zmieniłby nic (bez błędu).
--
-- Zapytanie kontrolne (tylko odczyt) przed migracją i po niej:
--   SELECT status, count(*) FROM notifications
--   WHERE type = 'sms' AND status IN ('pending', 'failed') GROUP BY status;
--
-- ROLLBACK: nie przewidujemy (status 'pending' i tak nic by nie wysłał). Gdyby
-- był potrzebny: ten sam UPDATE z SET "status" = 'pending' i warunkiem
-- "status" = 'failed' zamiast "status" = 'pending'. Ręcznie i po sprawdzeniu
-- created_at, bo cofnąłby też późniejsze wiersze 'failed' o tej samej treści.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
UPDATE "notifications"
SET "status" = 'failed'
WHERE "type" = 'sms'
  AND "status" = 'pending'
  AND "sent_at" IS NULL
  AND (
    "message" ~ '^Szanowny/a .+, Twoja wizyta ".*" zaplanowana na .+ zostala anulowana\.( Zadatek w kwocie [0-9]+\.[0-9]{2} PLN (zostanie zwrocony|nie podlega zwrotowi \(anulacja mniej niz 24h przed wizyta\))\.)?$'
    OR "message" ~ '^.+: Twoja wizyta .* [0-9]{1,2} (stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|wrzesnia|pazdziernika|listopada|grudnia) [0-9]{4} zostala odwolana przez salon\. (Zadatek [0-9]+\.[0-9]{2} PLN wroci w calosci w ciagu 5-10 dni roboczych|W sprawie zwrotu zadatku [0-9]+\.[0-9]{2} PLN skontaktuj sie z salonem(: .+)?|W sprawie nowego terminu skontaktuj sie z salonem(: .+)?)\.$'
  );
