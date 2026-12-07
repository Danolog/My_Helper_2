-- Miasto i dzielnica salonu: dane pod przyszły przewodnik po mieście (decyzja Darka 07.12,
-- „mały wariant”). Katalog salonów zostaje wyłączony; dziś kolumny wypełnia salon w ustawieniach
-- (miasto także w kreatorze), a wizytówka pokazuje je przy adresie.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0037):
--   salons.city — text, NULL dozwolony (salon nie musi podawać miasta; dotychczasowe salony
--          zostają z NULL, aplikacja nie zgaduje miasta z adresu),
--   salons.district — text, NULL dozwolony,
--   salons_city_format — CHECK: NULL albo 2–60 znaków bez białych znaków na brzegach,
--   salons_district_format — CHECK: NULL albo 2–80 znaków bez białych znaków na brzegach.
--   Limity jak SALON_CITY_* i SALON_DISTRICT_* w src/lib/salon-city.ts; normalizację (spacje,
--   myślniki, wielka pierwsza litera) i dozwolone znaki pilnuje aplikacja.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): ADD COLUMN i ADD CONSTRAINT biorą
--    ACCESS EXCLUSIVE na salons. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się błędem
--    55P03 i nic się nie zmienia. Ponowienie = ponowne uruchomienie migracji. Kolumny są puste,
--    więc sprawdzenie CHECK przy ADD CONSTRAINT nie ma czego czytać poza samym przejściem tabeli.
-- 2. COMMENT ON COLUMN i kontrola w bloku DO (kolumny, CHECK-i, uprawnienia roli aplikacji).
--
-- Bez indeksów: wyszukiwanie po mieście przyjdzie z katalogiem salonów, razem z indeksem
-- dopasowanym do zapytań katalogu. Bez zmian RLS i uprawnień: polityka tenant_self na salons
-- działa na wiersz, a rola aplikacji ma uprawnienia do całej tabeli (GRANT z 0005 na tabelę,
-- więc obejmuje nowe kolumny); kontrola niżej to sprawdza. Usuwanie salonu (kaskada wiersza)
-- i skrypty sprzątania danych testowych działają na całych wierszach salons, więc bez zmian.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji:
--   ALTER TABLE salons DROP CONSTRAINT salons_district_format;
--   ALTER TABLE salons DROP CONSTRAINT salons_city_format;
--   ALTER TABLE salons DROP COLUMN district; ALTER TABLE salons DROP COLUMN city;
--   (wpis 0037 w drizzle.__drizzle_migrations zostaje; ponowne włączenie = nowa migracja).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "city" text;--> statement-breakpoint
ALTER TABLE "salons" ADD COLUMN "district" text;--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_city_format" CHECK ("salons"."city" IS NULL OR (char_length("salons"."city") BETWEEN 2 AND 60 AND "salons"."city" !~ '(^[[:space:]]|[[:space:]]$)'));--> statement-breakpoint
ALTER TABLE "salons" ADD CONSTRAINT "salons_district_format" CHECK ("salons"."district" IS NULL OR (char_length("salons"."district") BETWEEN 2 AND 80 AND "salons"."district" !~ '(^[[:space:]]|[[:space:]]$)'));--> statement-breakpoint
COMMENT ON COLUMN salons.city IS 'Miasto salonu (publiczne, na wizytówce przy adresie), 2..60 znaków po normalizacji aplikacji; NULL = nie podano.';--> statement-breakpoint
COMMENT ON COLUMN salons.district IS 'Dzielnica salonu (publiczna, na wizytówce przy adresie), 2..80 znaków po normalizacji aplikacji; NULL = nie podano.';--> statement-breakpoint
-- Kontrola w tej samej transakcji: obie kolumny i oba CHECK-i są, rola aplikacji czyta
-- i zapisuje nowe kolumny (SELECT, INSERT, UPDATE).
DO $$
DECLARE
  col text;
BEGIN
  FOREACH col IN ARRAY ARRAY['city', 'district'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'salons' AND column_name = col
    ) THEN
      RAISE EXCEPTION 'salons bez kolumny %', col;
    END IF;
    IF NOT has_column_privilege('myhelper_app', 'public.salons', col, 'SELECT')
       OR NOT has_column_privilege('myhelper_app', 'public.salons', col, 'INSERT')
       OR NOT has_column_privilege('myhelper_app', 'public.salons', col, 'UPDATE') THEN
      RAISE EXCEPTION 'myhelper_app bez SELECT, INSERT albo UPDATE na salons.%', col;
    END IF;
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.salons'::regclass AND conname = 'salons_city_format'
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'public.salons'::regclass AND conname = 'salons_district_format'
  ) THEN
    RAISE EXCEPTION 'salons bez CHECK salons_city_format albo salons_district_format';
  END IF;
END $$;
