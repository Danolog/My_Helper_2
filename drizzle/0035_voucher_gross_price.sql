-- Bony podarunkowe: cena brutto wpisywana przez salon (decyzja Darka 07.12).
-- Cena dla konsumentki to cena brutto (ustawa o informowaniu o cenach). Do tej pory salon wpisywał
-- netto, a aplikacja liczyła brutto, więc części okrągłych kwot brutto (np. 500,00 zł przy 23%) nie
-- dało się ustawić. Od tej migracji definicja bonu trzyma cenę brutto, a netto i VAT liczy aplikacja
-- z brutto (src/lib/vouchers/money.ts, voucherPriceFromGross).
--
-- Zmiany:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015).
-- 2. voucher_definitions.net_amount_gr → gross_amount_gr (RENAME: uprawnienia roli aplikacji,
--    RLS i dane wiersza zostają bez zmian).
-- 3. Przeliczenie istniejących wierszy tak, by cena dla kupującej się nie zmieniła:
--    brutto = dawne netto + round(dawne netto × stawka / 100) — ten sam rachunek co dawna funkcja
--    voucherPrice (round w PostgreSQL dla liczb dodatnich też od połowy w górę). Rachunek odwrotny
--    z brutto daje to samo netto (test w __tests__/lib/vouchers.test.ts), więc netto nowych bonów
--    z tych definicji też się nie zmienia.
-- 4. CHECK voucher_definitions_net_amount_range → voucher_definitions_gross_amount_range,
--    BETWEEN 1 AND 10000000 (od 1 gr do 100 000 zł brutto, limit jak dotąd, teraz na brutto).
--    Netto liczone z brutto nie przekracza brutto, więc CHECK-i vouchers (net_value_gr
--    1..10 000 000, initial_value_gr >= net_value_gr, <= 20 000 000) zostają bez zmian. Definicja
--    z dawnym netto powyżej ok. 81 300 zł miałaby brutto ponad limit: wtedy ADD CONSTRAINT
--    przerywa migrację (cała transakcja wycofana, dane bez zmian), co wymaga osobnej decyzji.
-- 5. COMMENT ON TABLE voucher_definitions i COMMENT ON COLUMN gross_amount_gr; kontrola w bloku DO.
--
-- Bez nowych funkcji i wyzwalaczy: żadna funkcja w bazie nie czyta kolumny ceny definicji, więc
-- lista FUNCTION_EXCEPTIONS się nie zmienia. vouchers bez zmian (net_value_gr i initial_value_gr
-- sprzedanych bonów zostają, jak były w chwili sprzedaży).
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji. DROP CONSTRAINT voucher_definitions_gross_amount_range;
--   UPDATE voucher_definitions SET gross_amount_gr = gross_amount_gr - round(gross_amount_gr × stawka /
--   (100 + stawka)) (netto z brutto jak w money.ts); RENAME COLUMN gross_amount_gr TO net_amount_gr;
--   ADD CONSTRAINT voucher_definitions_net_amount_range CHECK (net_amount_gr BETWEEN 1 AND 10000000);
--   COMMENT ON TABLE z 0030. Wpis 0035 w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "voucher_definitions" DROP CONSTRAINT "voucher_definitions_net_amount_range";
--> statement-breakpoint
ALTER TABLE "voucher_definitions" RENAME COLUMN "net_amount_gr" TO "gross_amount_gr";
--> statement-breakpoint
UPDATE "voucher_definitions"
SET "gross_amount_gr" = "gross_amount_gr" + round(
  "gross_amount_gr" * (CASE "vat_rate" WHEN '23' THEN 23 WHEN '8' THEN 8 WHEN '5' THEN 5 ELSE 0 END) / 100.0
)::integer;
--> statement-breakpoint
ALTER TABLE "voucher_definitions" ADD CONSTRAINT "voucher_definitions_gross_amount_range" CHECK ("voucher_definitions"."gross_amount_gr" BETWEEN 1 AND 10000000);
--> statement-breakpoint
COMMENT ON TABLE voucher_definitions IS 'Oferta bonów podarunkowych salonu: bon na kwotę albo na usługę, cena brutto w groszach wpisywana przez salon (netto i VAT liczy aplikacja), stawka VAT, ważność w miesiącach (co najmniej 12), aktywna. Bez danych osób poza created_by (id konta, bez FK). Rola aplikacji: SELECT, INSERT, UPDATE, bez DELETE (wyłączenie = is_active false). Retencja: razem z salonem.';
--> statement-breakpoint
COMMENT ON COLUMN voucher_definitions.gross_amount_gr IS 'Cena bonu brutto w groszach (tyle płaci kupująca), 1..10 000 000; do migracji 0035 kolumna net_amount_gr z ceną netto.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: kolumna brutto jest, kolumny netto nie ma, CHECK zakresu jest,
-- rola aplikacji nadal ma SELECT, INSERT i UPDATE na voucher_definitions.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'voucher_definitions' AND column_name = 'gross_amount_gr'
  ) THEN
    RAISE EXCEPTION 'voucher_definitions bez kolumny gross_amount_gr';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'voucher_definitions' AND column_name = 'net_amount_gr'
  ) THEN
    RAISE EXCEPTION 'voucher_definitions nadal ma kolumnę net_amount_gr';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.voucher_definitions'::regclass AND conname = 'voucher_definitions_gross_amount_range'
  ) THEN
    RAISE EXCEPTION 'voucher_definitions bez CHECK voucher_definitions_gross_amount_range';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.voucher_definitions', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.voucher_definitions', 'INSERT')
     OR NOT has_table_privilege('myhelper_app', 'public.voucher_definitions', 'UPDATE') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT, INSERT albo UPDATE na voucher_definitions';
  END IF;
END $$;
