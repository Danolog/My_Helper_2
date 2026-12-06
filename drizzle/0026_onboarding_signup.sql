-- Kreator zakładania salonu (PR-4): źródło rejestracji salonu, zgoda marketingowa właściciela
-- salonu na e-maile MyHelper i zdarzenia pomiaru kreatora. Trzy NOWE tabele, bez zmian w
-- istniejących — migracja jest bezpieczna przy działającej starej wersji aplikacji (stary kod
-- tych tabel nie zna; wdrożenie: migracja przed kodem).
--
-- Ze schematu (src/lib/schema.ts, snapshot 0026):
--   salon_signup_sources — jeden wiersz na salon, tylko dopisywanie:
--     salon_id — PRIMARY KEY, FK → salons ON DELETE cascade,
--     ref, utm_source, utm_medium, utm_campaign, code — każde NULL albo 1–64 znaki
--          [A-Za-z0-9._-] (ten sam filtr co src/lib/registration-params.ts),
--     CHECK salon_signup_sources_not_empty: co najmniej jedno pole źródła; brak źródła = brak wiersza,
--     code_entered_manually — kod wpisany ręcznie na ekranie zakładania salonu (wygrywa z adresem).
--   owner_marketing_consents — zgoda właściciela salonu na e-maile marketingowe MyHelper:
--     salon_id, user_id — BEZ FK (jak legal_acceptances): dowód zgody przetrwa salon i konto,
--     consent_text_version — wersja treści z rejestru w kodzie (src/lib/onboarding/owner-marketing-consent.ts),
--     source — 'create_salon'; revoked_at — wycofanie, nie wcześniej niż granted_at,
--     owner_marketing_consents_active_user_uq — jedna aktywna zgoda na konto (ON CONFLICT DO NOTHING),
--     bez kolumny IP.
--   onboarding_events — zdarzenia pomiaru kreatora, bez danych osobowych:
--     name — zamknięta lista 12 nazw (src/lib/onboarding/event-constants.ts),
--     step — NULL albo 'salon' | 'godziny' | 'uslugi',
--     props — obiekt JSON do 512 bajtów (pg_column_size); klucze zamyka Zod trasy,
--     onboarding_events_once_per_salon_uq — 'salon_created' i 'first_online_booking' raz na salon,
--     FK salon_id → salons ON DELETE cascade.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): dwa FK biorą SHARE ROW EXCLUSIVE na
--    salons (krótko, tabele nowe i puste). Jeśli blokady nie da się wziąć w 5 s, migracja kończy
--    się błędem 55P03 i nic się nie zmienia. Ponowienie = ponowne uruchomienie migracji.
-- 2. RLS salonu (tenant_isolation, kształt jak 0025) i uprawnienia roli aplikacji:
--    salon_signup_sources i onboarding_events — SELECT, INSERT;
--    owner_marketing_consents — SELECT, INSERT i UPDATE tylko kolumny revoked_at.
--    Bez DELETE: wiersze usuwa kaskada z salonu, procedura usuwania salonu
--    (scripts/delete-one-salon-sql.ts; zgodę usuwanego konta tylko wycofuje: revoked_at) albo przyszłe zadanie
--    retencji zdarzeń. Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. COMMENT ON TABLE: zakres danych i retencja.
-- 4. Blok DO $$: kontrola RLS, polityk i uprawnień w tej samej transakcji.
--
-- Retencja:
--   salon_signup_sources — razem z salonem;
--   owner_marketing_consents — do wycofania; potem 3 lata od końca roku z datą revoked_at
--     (usunięcie konta procedurą usuwania salonu ustawia revoked_at, nie kasuje wiersza);
--   onboarding_events — 24 miesiące od created_at (wcześniej razem z salonem); zadanie usuwania
--     w rejestrze długu z terminem 2028-10.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (traci się dowody zgód i pomiar):
--   DROP TABLE onboarding_events; DROP TABLE owner_marketing_consents; DROP TABLE salon_signup_sources;
--   (wpis 0026 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem cofnąć wpisy tych tabel
--   w scripts/delete-one-salon-sql.ts, scripts/cleanup-test-data-sql.ts i scripts/db-rls-guard.ts).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "onboarding_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"name" text NOT NULL,
	"step" text,
	"props" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_events_name_valid" CHECK ("onboarding_events"."name" IN ('salon_created', 'wizard_started', 'wizard_step_completed', 'wizard_step_skipped', 'wizard_exited', 'wizard_resumed', 'wizard_completed', 'link_copied', 'link_shared', 'qr_downloaded', 'help_requested', 'first_online_booking')),
	CONSTRAINT "onboarding_events_step_valid" CHECK ("onboarding_events"."step" IS NULL OR "onboarding_events"."step" IN ('salon', 'godziny', 'uslugi')),
	CONSTRAINT "onboarding_events_props_shape" CHECK (jsonb_typeof("onboarding_events"."props") = 'object' AND pg_column_size("onboarding_events"."props") <= 512)
);
--> statement-breakpoint
CREATE TABLE "owner_marketing_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"consent_text_version" text NOT NULL,
	"source" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "owner_marketing_consents_user_nonempty" CHECK (length("owner_marketing_consents"."user_id") > 0),
	CONSTRAINT "owner_marketing_consents_version_valid" CHECK (length("owner_marketing_consents"."consent_text_version") BETWEEN 1 AND 64),
	CONSTRAINT "owner_marketing_consents_source_valid" CHECK ("owner_marketing_consents"."source" IN ('create_salon')),
	CONSTRAINT "owner_marketing_consents_revoked_after_granted" CHECK ("owner_marketing_consents"."revoked_at" IS NULL OR "owner_marketing_consents"."revoked_at" >= "owner_marketing_consents"."granted_at")
);
--> statement-breakpoint
CREATE TABLE "salon_signup_sources" (
	"salon_id" uuid PRIMARY KEY NOT NULL,
	"ref" text,
	"utm_source" text,
	"utm_medium" text,
	"utm_campaign" text,
	"code" text,
	"code_entered_manually" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "salon_signup_sources_ref_valid" CHECK ("salon_signup_sources"."ref" IS NULL OR (length("salon_signup_sources"."ref") BETWEEN 1 AND 64 AND "salon_signup_sources"."ref" ~ '^[A-Za-z0-9._-]+$')),
	CONSTRAINT "salon_signup_sources_utm_source_valid" CHECK ("salon_signup_sources"."utm_source" IS NULL OR (length("salon_signup_sources"."utm_source") BETWEEN 1 AND 64 AND "salon_signup_sources"."utm_source" ~ '^[A-Za-z0-9._-]+$')),
	CONSTRAINT "salon_signup_sources_utm_medium_valid" CHECK ("salon_signup_sources"."utm_medium" IS NULL OR (length("salon_signup_sources"."utm_medium") BETWEEN 1 AND 64 AND "salon_signup_sources"."utm_medium" ~ '^[A-Za-z0-9._-]+$')),
	CONSTRAINT "salon_signup_sources_utm_campaign_valid" CHECK ("salon_signup_sources"."utm_campaign" IS NULL OR (length("salon_signup_sources"."utm_campaign") BETWEEN 1 AND 64 AND "salon_signup_sources"."utm_campaign" ~ '^[A-Za-z0-9._-]+$')),
	CONSTRAINT "salon_signup_sources_code_valid" CHECK ("salon_signup_sources"."code" IS NULL OR (length("salon_signup_sources"."code") BETWEEN 1 AND 64 AND "salon_signup_sources"."code" ~ '^[A-Za-z0-9._-]+$')),
	CONSTRAINT "salon_signup_sources_not_empty" CHECK ("salon_signup_sources"."ref" IS NOT NULL OR "salon_signup_sources"."utm_source" IS NOT NULL OR "salon_signup_sources"."utm_medium" IS NOT NULL OR "salon_signup_sources"."utm_campaign" IS NOT NULL OR "salon_signup_sources"."code" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "onboarding_events" ADD CONSTRAINT "onboarding_events_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salon_signup_sources" ADD CONSTRAINT "salon_signup_sources_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "onboarding_events_salon_created_idx" ON "onboarding_events" USING btree ("salon_id","created_at");--> statement-breakpoint
CREATE INDEX "onboarding_events_name_created_idx" ON "onboarding_events" USING btree ("name","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "onboarding_events_once_per_salon_uq" ON "onboarding_events" USING btree ("salon_id","name") WHERE "onboarding_events"."name" IN ('salon_created', 'first_online_booking');--> statement-breakpoint
CREATE UNIQUE INDEX "owner_marketing_consents_active_user_uq" ON "owner_marketing_consents" USING btree ("user_id") WHERE "owner_marketing_consents"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "owner_marketing_consents_salon_granted_idx" ON "owner_marketing_consents" USING btree ("salon_id","granted_at");
--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0025, z nullif). Drizzle nie wyraża polityk ani uprawnień.
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko to, czego używa aplikacja.
--> statement-breakpoint
ALTER TABLE salon_signup_sources ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON salon_signup_sources
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE salon_signup_sources FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE salon_signup_sources FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE salon_signup_sources TO myhelper_app;
--> statement-breakpoint
ALTER TABLE owner_marketing_consents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON owner_marketing_consents
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE owner_marketing_consents FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE owner_marketing_consents FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE owner_marketing_consents TO myhelper_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at) ON TABLE owner_marketing_consents TO myhelper_app;
--> statement-breakpoint
ALTER TABLE onboarding_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON onboarding_events
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE onboarding_events FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE onboarding_events FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE onboarding_events TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE salon_signup_sources IS 'Źródło rejestracji salonu: parametry ref, utm_source, utm_medium, utm_campaign i code z adresu wejścia albo kod wpisany ręcznie (code_entered_manually). Bez danych osobowych. Jeden wiersz na salon, tylko dopisywanie; brak źródła = brak wiersza. Podstawa: prawnie uzasadniony interes (pomiar, skąd trafiają nowe salony, rozliczenie partnerów). Rola aplikacji: SELECT, INSERT. Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu, scripts/delete-one-salon-sql.ts).';
--> statement-breakpoint
COMMENT ON TABLE owner_marketing_consents IS 'Zgoda właściciela salonu na e-maile marketingowe MyHelper (administrator: MyHelper): konto, salon (oba bez FK, dowód przetrwa salon i konto), wersja treści z rejestru w kodzie, źródło, czas udzielenia i wycofania. Bez adresu IP. Jedna aktywna zgoda na konto. Rola aplikacji: SELECT, INSERT i UPDATE tylko revoked_at, bez DELETE. Retencja: do wycofania; potem 3 lata od końca roku z datą revoked_at. Usunięcie konta (procedura usuwania salonu) ustawia revoked_at, nie kasuje wiersza.';
--> statement-breakpoint
COMMENT ON TABLE onboarding_events IS 'Zdarzenia pomiaru kreatora zakładania salonu: nazwa z zamkniętej listy, krok i props (obiekt do 512 bajtów, zamknięta lista kluczy w kodzie). Bez danych osobowych (bez e-maila, imienia, telefonu, IP, nazwy salonu, treści pól). salon_created i first_online_booking raz na salon. Rola aplikacji: SELECT, INSERT. Retencja: 24 miesiące od created_at (zadanie usuwania w rejestrze długu, termin 2028-10), wcześniej razem z salonem (ON DELETE CASCADE).';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS włączone i polityka tenant_isolation na trzech tabelach;
-- rola aplikacji ma SELECT i INSERT, a na owner_marketing_consents także UPDATE kolumny revoked_at;
-- bez UPDATE na całej tabeli i innych kolumn, bez DELETE, TRUNCATE, REFERENCES i TRIGGER.
-- Zakazy sprawdzane też dla myhelper_app_login, jeśli istnieje.
DO $$
DECLARE
  bad text;
  r text;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['salon_signup_sources', 'owner_marketing_consents', 'onboarding_events'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = ('public.' || t)::regclass) THEN
      RAISE EXCEPTION '% bez RLS', t;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'tenant_isolation') THEN
      RAISE EXCEPTION '% bez polityki tenant_isolation', t;
    END IF;
    IF NOT has_table_privilege('myhelper_app', 'public.' || t, 'SELECT')
       OR NOT has_table_privilege('myhelper_app', 'public.' || t, 'INSERT') THEN
      RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na %', t;
    END IF;
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
      SELECT string_agg(p, ', ') INTO bad
      FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
      WHERE has_table_privilege(r, 'public.' || t, p)
         OR (p = 'REFERENCES' AND has_any_column_privilege(r, 'public.' || t, p));
      IF bad IS NOT NULL THEN
        RAISE EXCEPTION '% ma zakazane uprawnienia do %: %', r, t, bad;
      END IF;
      SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
      FROM pg_attribute a
      WHERE a.attrelid = ('public.' || t)::regclass AND a.attnum > 0 AND NOT a.attisdropped
        AND NOT (t = 'owner_marketing_consents' AND a.attname = 'revoked_at')
        AND has_column_privilege(r, 'public.' || t, a.attname::text, 'UPDATE');
      IF bad IS NOT NULL THEN
        RAISE EXCEPTION '% ma UPDATE kolumn %: %', r, t, bad;
      END IF;
    END LOOP;
  END LOOP;
  IF NOT has_column_privilege('myhelper_app', 'public.owner_marketing_consents', 'revoked_at', 'UPDATE') THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE revoked_at na owner_marketing_consents';
  END IF;
END
$$;
