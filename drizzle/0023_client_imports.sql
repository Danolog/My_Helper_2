-- Import listy klientów salonu: historia importów (cofnięcie paczki, idempotencja, limit dobowy)
-- i znacznik paczki na karcie klienta (przeprowadzka salonu, PR-3; spec migracji Sophii v2,
-- E-5 i E-8 Ethana, warunek Ryana R-4: statement_version i notes_statement).
--
-- Ze schematu (src/lib/schema.ts, snapshot 0023):
--   client_imports — jedna paczka importu, bez danych klientów (bez imion, numerów, e-maili,
--          notatek i nazwy pliku):
--     client_request_id — klucz żądania z ekranu potwierdzenia, UNIQUE (salon_id, client_request_id):
--          powtórzone żądanie dostaje wynik pierwszego zamiast nowej paczki,
--     created_by, reverted_by — id kont (ślad rozliczalności, bez FK, jak przy zgodach),
--     source — 'csv' | 'xlsx' | 'vcf' | 'paste',
--     statement_version, notes_statement — ślad oświadczeń właściciela z kroku 5 importu,
--     rows_total 0..2000, added/duplicate/rejected_count >= 0, suma <= rows_total,
--     reverted_at + reverted_by + reverted_count — wszystkie trzy puste albo wszystkie ustawione,
--          reverted_count <= added_count,
--     FK salon_id → salons ON DELETE cascade, indeks (salon_id, created_at) pod limit dobowy i historię;
--   clients.import_id — FK → client_imports ON DELETE SET NULL (usunięcie wpisu historii zostawia
--          kartę), indeks częściowy WHERE import_id IS NOT NULL. Obecne karty mają NULL.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): ADD COLUMN bez wartości domyślnej to
--    zmiana tylko w katalogu, ale bierze ACCESS EXCLUSIVE na clients; FK bierze SHARE ROW EXCLUSIVE
--    na clients i salons. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się błędem 55P03
--    i nic się nie zmienia. Ponowienie = ponowne uruchomienie migracji. Indeks częściowy na pustej
--    kolumnie buduje się od razu.
-- 2. RLS salonu (tenant_isolation, kształt jak 0022) i uprawnienia roli aplikacji: SELECT, INSERT
--    (zapis paczki) i UPDATE tylko kolumn cofnięcia (reverted_at, reverted_by, reverted_count);
--    ślad oświadczeń, konto, czas i liczby paczki są po zapisie nie do zmiany przez aplikację. Bez DELETE — wiersze usuwa kaskada z salonu albo procedura
--    usuwania salonu (#670). Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. COMMENT ON TABLE: zakres danych i retencja.
--
-- Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu #670,
-- scripts/delete-one-salon-sql.ts: client_imports zaraz po clients).
--
-- ROLLBACK: ręcznie, tylko po decyzji Ethana (traci się wyłącznie historia importów):
--   DROP INDEX clients_import_id_idx;
--   ALTER TABLE clients DROP COLUMN import_id;   -- usuwa też FK clients_import_id_client_imports_id_fk
--   DROP TABLE client_imports;
--   (wpis 0023 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem cofnąć wpisy client_imports
--   w scripts/delete-one-salon-sql.ts i scripts/cleanup-test-data-sql.ts i wygenerować pliki SQL).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "client_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"client_request_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"statement_version" text NOT NULL,
	"notes_statement" boolean NOT NULL,
	"rows_total" integer NOT NULL,
	"added_count" integer NOT NULL,
	"duplicate_count" integer NOT NULL,
	"rejected_count" integer NOT NULL,
	"reverted_at" timestamp with time zone,
	"reverted_by" text,
	"reverted_count" integer,
	CONSTRAINT "client_imports_request_uq" UNIQUE("salon_id","client_request_id"),
	CONSTRAINT "client_imports_created_by_nonempty" CHECK (length("client_imports"."created_by") > 0),
	CONSTRAINT "client_imports_source_valid" CHECK ("client_imports"."source" IN ('csv', 'xlsx', 'vcf', 'paste')),
	CONSTRAINT "client_imports_statement_version_nonempty" CHECK (length("client_imports"."statement_version") > 0),
	CONSTRAINT "client_imports_rows_total_range" CHECK ("client_imports"."rows_total" BETWEEN 0 AND 2000),
	CONSTRAINT "client_imports_counts_nonnegative" CHECK ("client_imports"."added_count" >= 0 AND "client_imports"."duplicate_count" >= 0 AND "client_imports"."rejected_count" >= 0),
	CONSTRAINT "client_imports_counts" CHECK ("client_imports"."added_count" + "client_imports"."duplicate_count" + "client_imports"."rejected_count" <= "client_imports"."rows_total"),
	CONSTRAINT "client_imports_revert_triple" CHECK (("client_imports"."reverted_at" IS NULL) = ("client_imports"."reverted_by" IS NULL) AND ("client_imports"."reverted_at" IS NULL) = ("client_imports"."reverted_count" IS NULL)),
	CONSTRAINT "client_imports_reverted_by_nonempty" CHECK ("client_imports"."reverted_by" IS NULL OR length("client_imports"."reverted_by") > 0),
	CONSTRAINT "client_imports_reverted_count_range" CHECK ("client_imports"."reverted_count" IS NULL OR ("client_imports"."reverted_count" >= 0 AND "client_imports"."reverted_count" <= "client_imports"."added_count"))
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "import_id" uuid;--> statement-breakpoint
ALTER TABLE "client_imports" ADD CONSTRAINT "client_imports_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_imports_salon_created_idx" ON "client_imports" USING btree ("salon_id","created_at");--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_import_id_client_imports_id_fk" FOREIGN KEY ("import_id") REFERENCES "public"."client_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clients_import_id_idx" ON "clients" USING btree ("import_id") WHERE "clients"."import_id" IS NOT NULL;
--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0010, z nullif). Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE client_imports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON client_imports
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko odczyt, dopisywanie i UPDATE tylko kolumn cofnięcia
-- (ślad oświadczeń statement_version, notes_statement i reszta paczki bez zmian po zapisie).
REVOKE ALL ON TABLE client_imports FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE client_imports FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE client_imports TO myhelper_app;
--> statement-breakpoint
GRANT UPDATE (reverted_at, reverted_by, reverted_count) ON TABLE client_imports TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE client_imports IS 'Historia importów listy klientów salonu. Bez danych klientów (bez imion, numerów, e-maili, notatek i nazwy pliku). created_by i reverted_by to identyfikatory kont (ślad rozliczalności, bez FK, jak przy zgodach). statement_version i notes_statement: ślad oświadczeń właściciela z kroku 5 importu. Rola aplikacji: SELECT, INSERT i UPDATE tylko kolumn cofnięcia (reverted_at, reverted_by, reverted_count), bez DELETE. Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu #670).';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS włączone, polityka tenant_isolation jest, rola aplikacji ma
-- SELECT i INSERT na tabeli, UPDATE tylko kolumnowo na reverted_at, reverted_by, reverted_count;
-- bez UPDATE na całej tabeli, bez UPDATE pozostałych kolumn, bez DELETE, TRUNCATE, REFERENCES
-- i TRIGGER (także kolumnowych). Zakazy sprawdzane też dla myhelper_app_login, jeśli istnieje.
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.client_imports'::regclass) THEN
    RAISE EXCEPTION 'client_imports bez RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'client_imports' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'client_imports bez polityki tenant_isolation';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.client_imports', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.client_imports', 'INSERT') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na client_imports';
  END IF;
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(ARRAY['reverted_at','reverted_by','reverted_count']) AS c
  WHERE NOT has_column_privilege('myhelper_app', 'public.client_imports', c, 'UPDATE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn cofnięcia client_imports: %', bad;
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.client_imports', p)
       OR (p = 'REFERENCES' AND has_any_column_privilege(r, 'public.client_imports', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do client_imports: %', r, bad;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.client_imports'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN ('reverted_at', 'reverted_by', 'reverted_count')
      AND has_column_privilege(r, 'public.client_imports', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza cofnięcia client_imports: %', r, bad;
    END IF;
  END LOOP;
END
$$;
