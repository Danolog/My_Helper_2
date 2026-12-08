-- Zgoda na warunki płatne przy zakupie planu (regulamin pkt 12.3): nowe źródło akceptacji
-- checkout w rejestrze legal_acceptances (tylko dopisywanie, 0015). Wpis zapisze trasa zakupu
-- planu (/api/subscriptions/checkout) przed utworzeniem sesji płatności; ta migracja tylko
-- poszerza CHECK, trasa korzysta z niego w osobnym PR.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0043): poszerzenie jednego CHECK-u.
--   legal_acceptances_source_valid: nowe źródło checkout (nazwa constraintu bez zmian).
-- Zmiana addytywna: istniejące wiersze (registration, create_salon, email_pilot, settings)
-- spełniają nowy warunek, bez przepisywania danych. DROP i ADD w tej samej transakcji
-- migratora, więc nie ma chwili bez CHECK-u. RLS, uprawnienia roli aplikacji (SELECT, INSERT),
-- legal_acceptances_document_valid i indeksy bez zmian.
--
-- Dopisane ręcznie: SET LOCAL lock_timeout (jak każda migracja od 0015). Blokada
-- ACCESS EXCLUSIVE na legal_acceptances tylko na czas sprawdzenia CHECK-u (mała tabela);
-- bez blokady w 5 s błąd 55P03 i nic się nie zmienia (ponowienie = ponowne uruchomienie).
--
-- ROLLBACK: ręcznie, tylko gdy w legal_acceptances nie ma wierszy z source = 'checkout'
-- (inaczej ADD CONSTRAINT się nie powiedzie, a dowodów zgody nie usuwamy):
--   ALTER TABLE legal_acceptances DROP CONSTRAINT legal_acceptances_source_valid;
--   ALTER TABLE legal_acceptances ADD CONSTRAINT legal_acceptances_source_valid
--     CHECK (source IN ('registration', 'create_salon', 'email_pilot', 'settings'));
--   Wpis 0043 w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "legal_acceptances" DROP CONSTRAINT "legal_acceptances_source_valid";--> statement-breakpoint
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_source_valid" CHECK ("legal_acceptances"."source" IN ('registration', 'create_salon', 'email_pilot', 'settings', 'checkout'));
