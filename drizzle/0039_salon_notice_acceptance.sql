-- Informacja salonu o danych klientów, hostowana przez MyHelpera: akceptacja i wycofanie
-- wzoru przez właściciela zapisywane w rejestrze legal_acceptances (tylko dopisywanie, 0015).
--
-- Ze schematu (src/lib/schema.ts, snapshot 0039): poszerzenie dwóch CHECK-ów.
--   legal_acceptances_document_valid: nowy dokument salon_notice (version = id wzoru,
--     np. klauzula-salonu.v1, albo withdrawn przy wycofaniu);
--   legal_acceptances_source_valid: nowe źródło settings (ustawienia salonu, trasa
--     /api/salon/hosted-notice).
-- Zmiana addytywna: istniejące wiersze spełniają nowe warunki, bez przepisywania danych.
-- RLS, uprawnienia roli aplikacji (SELECT, INSERT) i indeksy bez zmian.
--
-- Dopisane ręcznie: SET LOCAL lock_timeout (jak każda migracja od 0015). Blokada
-- ACCESS EXCLUSIVE na legal_acceptances tylko na czas sprawdzenia CHECK-ów (mała tabela);
-- bez blokady w 5 s błąd 55P03 i nic się nie zmienia (ponowienie = ponowne uruchomienie).
--
-- ROLLBACK: ręcznie, tylko gdy w legal_acceptances nie ma wierszy salon_notice ani settings:
--   ALTER TABLE legal_acceptances DROP CONSTRAINT legal_acceptances_document_valid,
--     DROP CONSTRAINT legal_acceptances_source_valid;
--   ALTER TABLE legal_acceptances ADD CONSTRAINT legal_acceptances_document_valid
--     CHECK (document IN ('terms', 'dpa')),
--     ADD CONSTRAINT legal_acceptances_source_valid
--     CHECK (source IN ('registration', 'create_salon', 'email_pilot'));
--   Wpis 0039 w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "legal_acceptances" DROP CONSTRAINT "legal_acceptances_document_valid";--> statement-breakpoint
ALTER TABLE "legal_acceptances" DROP CONSTRAINT "legal_acceptances_source_valid";--> statement-breakpoint
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_document_valid" CHECK ("legal_acceptances"."document" IN ('terms', 'dpa', 'salon_notice'));--> statement-breakpoint
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_source_valid" CHECK ("legal_acceptances"."source" IN ('registration', 'create_salon', 'email_pilot', 'settings'));
