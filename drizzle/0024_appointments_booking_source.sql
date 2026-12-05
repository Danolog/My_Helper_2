-- Źródło rezerwacji online: skąd klientka przyszła do formularza rezerwacji
-- (parametr `?zrodlo=` w adresie), do raportu salonu „Skąd przyszły rezerwacje”.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0024):
--   appointments.booking_source — text, NULL = wizyta z panelu salonu, sprzed tej
--                                 zmiany albo rezerwacja online bez znacznika,
--   appointments_booking_source_valid — CHECK: wartość z zamkniętej listy
--                                 (src/lib/booking-source.ts); nigdy dowolny tekst.
--
-- Dopisane ręcznie (jak w 0020):
-- 1. SET LOCAL lock_timeout: ADD COLUMN i ADD CONSTRAINT biorą ACCESS EXCLUSIVE na
--    appointments. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się
--    błędem 55P03 i nic się nie zmienia. Ponowienie = ponowne uruchomienie migracji.
-- 2. CHECK najpierw jako NOT VALID, potem VALIDATE CONSTRAINT. Kolumna jest nowa
--    i pusta we wszystkich istniejących wierszach (NULL przechodzi CHECK), więc
--    walidacja przechodzi; zapytanie kontrolne przed migracją nie jest potrzebne.
-- 3. Bez DEFAULT: dodanie kolumny NULL bez wartości domyślnej nie przepisuje tabeli.
--
-- Dopisanie wartości do listy = nowa migracja (DROP + ADD tego CHECK);
-- `pnpm db:generate` wygeneruje ją z listy w src/lib/booking-source.ts.
--
-- RLS i uprawnienia: bez zmian. Nowa kolumna jest w tabeli appointments, która
-- ma już politykę tenant_isolation (0005, 0010); uprawnienia roli aplikacji
-- obejmują całą tabelę (bez grantów na poziomie kolumn).
--
-- ROLLBACK: ręcznie:
--   ALTER TABLE appointments DROP CONSTRAINT appointments_booking_source_valid;
--   ALTER TABLE appointments DROP COLUMN booking_source;
--   (wpis 0024 w drizzle.__drizzle_migrations zostaje; ponowne włączenie = nowa migracja).
--   Usunięcie kolumny kasuje zapisane źródła — przed wycofaniem zrzut:
--     SELECT id, salon_id, booking_source FROM appointments
--     WHERE booking_source IS NOT NULL;
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "booking_source" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_booking_source_valid" CHECK ("appointments"."booking_source" IN ('link', 'qr', 'google', 'instagram', 'facebook', 'okienko', 'post', 'krag', 'miasto', 'bon')) NOT VALID;--> statement-breakpoint
ALTER TABLE "appointments" VALIDATE CONSTRAINT "appointments_booking_source_valid";
