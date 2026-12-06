-- Bony podarunkowe salonu, część 1a: model danych (bez sprzedaży, bez wysyłki, bez logiki wykorzystania).
-- Źródła: dokument produktu „Społeczność” sekcja 2.2, ocena prawna sekcja 3.2, finanse rozdział 3.
-- Ceny bonów netto + stawka VAT (decyzja Darka); brutto liczy aplikacja (src/lib/vouchers/money.ts).
--
-- Ze schematu (src/lib/schema.ts, snapshot 0030):
--   voucher_definitions — oferta bonów salonu: kind 'amount' | 'service' (service_id tylko przy
--          bonie na usługę, FK → services ON DELETE SET NULL), name 1..80 znaków, net_amount_gr
--          1..10 000 000 (grosze netto), vat_rate '23' | '8' | '5' | '0' | 'zw', validity_months
--          12..60 (co najmniej 12 miesięcy: warunek prawny), is_active, created_by (id konta, bez FK);
--   vouchers — sprzedany bon: code_hash (SHA-256 kodu w base64url, 43 znaki, UNIQUE; kodu jawnie
--          nie ma w bazie), vat_kind 'single_purpose' | 'multi_purpose' i vat_rate z chwili
--          sprzedaży, net_value_gr, initial_value_gr i balance_gr w groszach brutto
--          (CHECK 0 <= saldo <= wartość początkowa), dane kupującej (imię, e-mail), imię obdarowanej
--          (do 60 znaków), dedykacja (do 300), status 'pending_payment' | 'active' | 'used' |
--          'expired' | 'cancelled', ordered_at, payment_marked_at + payment_marked_by (wyłącznie
--          razem), valid_until; stany po wpłacie mają oznaczenie wpłaty i ważność;
--          FK definition_id → voucher_definitions i service_id → services ON DELETE SET NULL
--          (bon zostaje, gdy salon usunie usługę), UNIQUE (id, salon_id) pod klucz wykorzystań;
--   voucher_redemptions — wykorzystania: FK (voucher_id, salon_id) → vouchers (id, salon_id)
--          ON DELETE CASCADE (wykorzystanie zawsze w salonie bonu), appointment_id → appointments
--          ON DELETE SET NULL, amount_gr 1..20 000 000, redeemed_by (id konta, bez FK), redeemed_at.
--   Każda tabela: FK salon_id → salons ON DELETE cascade, indeks po salonie.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): FK biorą SHARE ROW EXCLUSIVE na salons,
--    services i appointments. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się błędem
--    55P03 i nic się nie zmienia. Ponowienie = ponowne uruchomienie migracji. Tabele są nowe.
-- 2. RLS salonu (tenant_isolation, kształt jak 0023 i 0025) i uprawnienia roli aplikacji:
--    voucher_definitions — SELECT, INSERT, UPDATE (edycja i wyłączenie), bez DELETE;
--    vouchers — SELECT, INSERT, UPDATE tylko kolumn stanu, salda, oznaczenia wpłaty i ważności
--          (status, balance_gr, payment_marked_at, payment_marked_by, valid_until), bez DELETE:
--          kwoty, kod, VAT i dane zamówienia są po zapisie nie do zmiany przez aplikację;
--    voucher_redemptions — SELECT, INSERT (tylko dopisywanie), bez UPDATE i DELETE.
--    Wiersze usuwa kaskada z salonu albo procedura usuwania salonu (scripts/delete-one-salon-sql.ts).
--    Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. COMMENT ON TABLE: zakres danych i retencja.
--
-- Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu). Okres przechowywania
-- danych kupującej po rozliczeniach podatkowych salonu ustali część 2 (do potwierdzenia z doradcą).
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (traci się rejestr bonów):
--   DROP TABLE voucher_redemptions; DROP TABLE vouchers; DROP TABLE voucher_definitions;
--   (wpis 0030 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem cofnąć wpisy bonów
--   w scripts/delete-one-salon-sql.ts i scripts/cleanup-test-data-sql.ts i wygenerować pliki SQL).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "voucher_definitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"service_id" uuid,
	"name" text NOT NULL,
	"net_amount_gr" integer NOT NULL,
	"vat_rate" text NOT NULL,
	"validity_months" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_definitions_kind_valid" CHECK ("voucher_definitions"."kind" IN ('amount', 'service')),
	CONSTRAINT "voucher_definitions_service_by_kind" CHECK ("voucher_definitions"."kind" = 'service' OR "voucher_definitions"."service_id" IS NULL),
	CONSTRAINT "voucher_definitions_name_length" CHECK (length("voucher_definitions"."name") BETWEEN 1 AND 80),
	CONSTRAINT "voucher_definitions_net_amount_range" CHECK ("voucher_definitions"."net_amount_gr" BETWEEN 1 AND 10000000),
	CONSTRAINT "voucher_definitions_vat_rate_valid" CHECK ("voucher_definitions"."vat_rate" IN ('23', '8', '5', '0', 'zw')),
	CONSTRAINT "voucher_definitions_validity_range" CHECK ("voucher_definitions"."validity_months" BETWEEN 12 AND 60),
	CONSTRAINT "voucher_definitions_created_by_nonempty" CHECK (length("voucher_definitions"."created_by") > 0)
);
--> statement-breakpoint
CREATE TABLE "voucher_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"appointment_id" uuid,
	"amount_gr" integer NOT NULL,
	"redeemed_by" text NOT NULL,
	"redeemed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_redemptions_amount_range" CHECK ("voucher_redemptions"."amount_gr" BETWEEN 1 AND 20000000),
	CONSTRAINT "voucher_redemptions_redeemed_by_nonempty" CHECK (length("voucher_redemptions"."redeemed_by") > 0)
);
--> statement-breakpoint
CREATE TABLE "vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"definition_id" uuid,
	"kind" text NOT NULL,
	"service_id" uuid,
	"title" text NOT NULL,
	"code_hash" text NOT NULL,
	"vat_kind" text NOT NULL,
	"vat_rate" text NOT NULL,
	"net_value_gr" integer NOT NULL,
	"initial_value_gr" integer NOT NULL,
	"balance_gr" integer NOT NULL,
	"buyer_name" text NOT NULL,
	"buyer_email" text NOT NULL,
	"recipient_name" text,
	"dedication" text,
	"status" text DEFAULT 'pending_payment' NOT NULL,
	"ordered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"payment_marked_at" timestamp with time zone,
	"payment_marked_by" text,
	"valid_until" timestamp with time zone,
	CONSTRAINT "vouchers_id_salon_uq" UNIQUE("id","salon_id"),
	CONSTRAINT "vouchers_kind_valid" CHECK ("vouchers"."kind" IN ('amount', 'service')),
	CONSTRAINT "vouchers_service_by_kind" CHECK ("vouchers"."kind" = 'service' OR "vouchers"."service_id" IS NULL),
	CONSTRAINT "vouchers_title_length" CHECK (length("vouchers"."title") BETWEEN 1 AND 80),
	CONSTRAINT "vouchers_code_hash_format" CHECK ("vouchers"."code_hash" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "vouchers_vat_kind_valid" CHECK ("vouchers"."vat_kind" IN ('single_purpose', 'multi_purpose')),
	CONSTRAINT "vouchers_vat_rate_valid" CHECK ("vouchers"."vat_rate" IN ('23', '8', '5', '0', 'zw')),
	CONSTRAINT "vouchers_net_value_range" CHECK ("vouchers"."net_value_gr" BETWEEN 1 AND 10000000),
	CONSTRAINT "vouchers_initial_value_range" CHECK ("vouchers"."initial_value_gr" >= "vouchers"."net_value_gr" AND "vouchers"."initial_value_gr" <= 20000000),
	CONSTRAINT "vouchers_balance_range" CHECK ("vouchers"."balance_gr" >= 0 AND "vouchers"."balance_gr" <= "vouchers"."initial_value_gr"),
	CONSTRAINT "vouchers_buyer_name_length" CHECK (length("vouchers"."buyer_name") BETWEEN 1 AND 120),
	CONSTRAINT "vouchers_buyer_email_length" CHECK (length("vouchers"."buyer_email") BETWEEN 3 AND 254),
	CONSTRAINT "vouchers_recipient_name_length" CHECK ("vouchers"."recipient_name" IS NULL OR length("vouchers"."recipient_name") BETWEEN 1 AND 60),
	CONSTRAINT "vouchers_dedication_length" CHECK ("vouchers"."dedication" IS NULL OR length("vouchers"."dedication") BETWEEN 1 AND 300),
	CONSTRAINT "vouchers_status_valid" CHECK ("vouchers"."status" IN ('pending_payment', 'active', 'used', 'expired', 'cancelled')),
	CONSTRAINT "vouchers_payment_mark_pair" CHECK (("vouchers"."payment_marked_at" IS NULL) = ("vouchers"."payment_marked_by" IS NULL) AND ("vouchers"."payment_marked_by" IS NULL OR length("vouchers"."payment_marked_by") > 0)),
	CONSTRAINT "vouchers_paid_states" CHECK ("vouchers"."status" NOT IN ('active', 'used', 'expired') OR ("vouchers"."payment_marked_at" IS NOT NULL AND "vouchers"."valid_until" IS NOT NULL)),
	CONSTRAINT "vouchers_valid_until_after_payment" CHECK ("vouchers"."valid_until" IS NULL OR "vouchers"."payment_marked_at" IS NULL OR "vouchers"."valid_until" > "vouchers"."payment_marked_at")
);
--> statement-breakpoint
ALTER TABLE "voucher_definitions" ADD CONSTRAINT "voucher_definitions_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_definitions" ADD CONSTRAINT "voucher_definitions_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_voucher_salon_fk" FOREIGN KEY ("voucher_id","salon_id") REFERENCES "public"."vouchers"("id","salon_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_definition_id_voucher_definitions_id_fk" FOREIGN KEY ("definition_id") REFERENCES "public"."voucher_definitions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voucher_definitions_salon_idx" ON "voucher_definitions" USING btree ("salon_id");--> statement-breakpoint
CREATE INDEX "voucher_definitions_service_idx" ON "voucher_definitions" USING btree ("service_id") WHERE "voucher_definitions"."service_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "voucher_redemptions_voucher_idx" ON "voucher_redemptions" USING btree ("voucher_id");--> statement-breakpoint
CREATE INDEX "voucher_redemptions_salon_redeemed_idx" ON "voucher_redemptions" USING btree ("salon_id","redeemed_at");--> statement-breakpoint
CREATE INDEX "voucher_redemptions_appointment_idx" ON "voucher_redemptions" USING btree ("appointment_id") WHERE "voucher_redemptions"."appointment_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "vouchers_code_hash_uq" ON "vouchers" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "vouchers_salon_status_idx" ON "vouchers" USING btree ("salon_id","status");--> statement-breakpoint
CREATE INDEX "vouchers_salon_ordered_idx" ON "vouchers" USING btree ("salon_id","ordered_at");--> statement-breakpoint
CREATE INDEX "vouchers_definition_idx" ON "vouchers" USING btree ("definition_id") WHERE "vouchers"."definition_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "vouchers_service_idx" ON "vouchers" USING btree ("service_id") WHERE "vouchers"."service_id" IS NOT NULL;
--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0010, z nullif). Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE voucher_definitions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON voucher_definitions
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE vouchers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON vouchers
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE voucher_redemptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON voucher_redemptions
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko to, czego aplikacja potrzebuje (punkt 2 w nagłówku).
REVOKE ALL ON TABLE voucher_definitions FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE voucher_definitions FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE voucher_definitions TO myhelper_app;
--> statement-breakpoint
REVOKE ALL ON TABLE vouchers FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE vouchers FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE vouchers TO myhelper_app;
--> statement-breakpoint
GRANT UPDATE (status, balance_gr, payment_marked_at, payment_marked_by, valid_until) ON TABLE vouchers TO myhelper_app;
--> statement-breakpoint
REVOKE ALL ON TABLE voucher_redemptions FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE voucher_redemptions FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE voucher_redemptions TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE voucher_definitions IS 'Oferta bonów podarunkowych salonu: bon na kwotę albo na usługę, kwota netto w groszach, stawka VAT, ważność w miesiącach (co najmniej 12), aktywna. Bez danych osób poza created_by (id konta, bez FK). Rola aplikacji: SELECT, INSERT, UPDATE, bez DELETE (wyłączenie = is_active false). Retencja: razem z salonem.';
--> statement-breakpoint
COMMENT ON TABLE vouchers IS 'Bony podarunkowe sprzedane przez salon (salon jest stroną umowy, MyHelper prowadzi rejestr). Kod tylko jako skrót SHA-256 (code_hash). Dane kupującej (imię, e-mail), imię obdarowanej i dedykacja: wyłącznie do wykonania umowy (PDF bonu). Kwoty w groszach brutto, saldo 0..wartość początkowa; vat_kind i vat_rate z chwili sprzedaży. Rola aplikacji: SELECT, INSERT, UPDATE tylko status, balance_gr, payment_marked_at, payment_marked_by, valid_until; bez DELETE. Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu).';
--> statement-breakpoint
COMMENT ON TABLE voucher_redemptions IS 'Wykorzystania bonów podarunkowych: bon, wizyta (opcjonalnie), kwota w groszach, konto (redeemed_by, bez FK) i czas. Tylko dopisywanie: rola aplikacji SELECT, INSERT. Retencja: razem z bonem i salonem.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS i polityka tenant_isolation na trzech tabelach; rola
-- aplikacji ma dokładnie uprawnienia z punktu 2 nagłówka. Zakazy sprawdzane też dla
-- myhelper_app_login, jeśli istnieje.
DO $$
DECLARE
  bad text;
  r text;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['voucher_definitions', 'vouchers', 'voucher_redemptions'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = format('public.%I', t)::regclass) THEN
      RAISE EXCEPTION '% bez RLS', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION '% bez polityki tenant_isolation', t;
    END IF;
    IF NOT has_table_privilege('myhelper_app', format('public.%I', t), 'SELECT')
       OR NOT has_table_privilege('myhelper_app', format('public.%I', t), 'INSERT') THEN
      RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na %', t;
    END IF;
  END LOOP;
  IF NOT has_table_privilege('myhelper_app', 'public.voucher_definitions', 'UPDATE') THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE na voucher_definitions';
  END IF;
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(ARRAY['status','balance_gr','payment_marked_at','payment_marked_by','valid_until']) AS c
  WHERE NOT has_column_privilege('myhelper_app', 'public.vouchers', c, 'UPDATE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn stanu vouchers: %', bad;
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.voucher_definitions', p)
       OR (p = 'REFERENCES' AND has_any_column_privilege(r, 'public.voucher_definitions', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do voucher_definitions: %', r, bad;
    END IF;
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.vouchers', p)
       OR (p = 'REFERENCES' AND has_any_column_privilege(r, 'public.vouchers', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do vouchers: %', r, bad;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.vouchers'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN ('status', 'balance_gr', 'payment_marked_at', 'payment_marked_by', 'valid_until')
      AND has_column_privilege(r, 'public.vouchers', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza stanu vouchers: %', r, bad;
    END IF;
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.voucher_redemptions', p)
       OR (p IN ('UPDATE', 'REFERENCES') AND has_any_column_privilege(r, 'public.voucher_redemptions', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do voucher_redemptions: %', r, bad;
    END IF;
  END LOOP;
END
$$;
