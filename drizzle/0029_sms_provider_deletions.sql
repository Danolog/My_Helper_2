-- Kolejka usunięć danych SMS u dostawcy (warunki recenzji #733: Ryan N3/N4, Ethan W3/N1).
-- JustSend (i SMSAPI) trzyma kopię numeru i treści wysłanego SMS-a i usuwa ją po
-- identyfikatorze wiadomości. Identyfikator żyje w notifications.provider_message_id (0028);
-- usunięcie salonu, klienta, danych testowych albo retencja 12 miesięcy zabrałyby go z bazy,
-- zanim poprosimy dostawcę o usunięcie. Ta tabela przechowuje go do potwierdzenia usunięcia.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0029):
--   sms_provider_deletions — jeden wiersz na wiadomość wysłaną do dostawcy:
--     salon_id — BEZ FK (kolejka przeżywa usunięcie salonu); potrzebny polityce RLS,
--       bo anonimizacja klienta (anonymizeClientData) biegnie rolą aplikacji w forSalon,
--     notification_id — BEZ FK, UNIQUE: klucz idempotencji (ON CONFLICT DO NOTHING),
--       ta sama wiadomość nie trafi do kolejki dwa razy (np. anonimizacja, potem usunięcie salonu),
--     provider — 'justsend' | 'smsapi' ('simulation' nic nie wysłał, nie trafia do kolejki),
--     provider_message_id — NULL albo identyfikator w tej samej postaci co CHECK 0028;
--       NULL = dostawca nie podał identyfikatora (np. przekroczony czas): wiersz zostaje
--       z datą wiadomości, a prośba do dostawcy obejmuje wtedy przedział dat, bez numerów,
--     message_created_at — notifications.created_at (ten sam typ, bez strefy),
--     source — która droga dodała wiersz: 'client_deleted' | 'salon_deleted' |
--       'test_data_deleted' | 'retention_12m',
--     queued_at — dodanie do kolejki; requested_at — złożenie prośby u dostawcy;
--     confirmed_at — potwierdzenie usunięcia (tylko po requested_at, CHECK),
--     sms_provider_deletions_pending_idx — częściowy indeks po queued_at WHERE requested_at IS NULL:
--       comiesięczne zestawienie i alarm „najstarszy wiersz bez prośby > 45 dni”.
--   Minimalizacja: bez numeru telefonu, treści SMS-a i client_id. Dostawca usuwa po
--   identyfikatorze; salon_id służy tylko RLS i rozliczeniu, z którego salonu pochodzi prośba.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). Tabela nowa, bez FK: nie bierze
--    blokad na istniejących tabelach. Błąd 55P03 = nic się nie zmienia; ponowienie = ponowne uruchomienie.
-- 2. RLS salonu (tenant_isolation, kształt jak 0025/0026) i uprawnienia roli aplikacji: SELECT, INSERT.
--    Bez UPDATE i DELETE: requested_at, confirmed_at i usunięcie po potwierdzeniu ustawia
--    rola migracji w procedurze miesięcznej (docs/runbook-krok-d.md). Wiersze dopisują:
--    src/lib/server/retention/sms-provider-deletions.ts (aplikacja, w transakcji anonimizacji)
--    i bloki SQL usuwania salonu i danych testowych (rola migracji, przed DELETE).
--    Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. COMMENT ON TABLE: zakres danych i retencja.
-- 4. Blok DO $$: kontrola RLS, polityki i uprawnień w tej samej transakcji.
--
-- Retencja: wiersz usuwamy po confirmed_at, najpóźniej 90 dni po potwierdzeniu
-- (dowód wykonania prośby); bez potwierdzenia wiersz zostaje i wraca w kolejnym miesiącu.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (traci się listę wiadomości do usunięcia u dostawcy):
--   DROP TABLE sms_provider_deletions;
--   (wpis 0029 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem cofnąć wstawienia
--   w scripts/delete-one-salon-sql.ts, scripts/cleanup-test-data-sql.ts, anonymizeClientData
--   i wpis w scripts/db-rls-guard.ts).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "sms_provider_deletions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"notification_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_message_id" text,
	"message_created_at" timestamp NOT NULL,
	"source" text NOT NULL,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"requested_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "sms_provider_deletions_provider_valid" CHECK ("sms_provider_deletions"."provider" IN ('justsend', 'smsapi')),
	CONSTRAINT "sms_provider_deletions_message_id_valid" CHECK ("sms_provider_deletions"."provider_message_id" IS NULL OR "sms_provider_deletions"."provider_message_id" ~ '^[A-Za-z0-9-]{1,64}$'),
	CONSTRAINT "sms_provider_deletions_source_valid" CHECK ("sms_provider_deletions"."source" IN ('client_deleted', 'salon_deleted', 'test_data_deleted', 'retention_12m')),
	CONSTRAINT "sms_provider_deletions_confirmed_after_request" CHECK ("sms_provider_deletions"."confirmed_at" IS NULL OR "sms_provider_deletions"."requested_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "sms_provider_deletions_notification_id_uidx" ON "sms_provider_deletions" USING btree ("notification_id");--> statement-breakpoint
CREATE INDEX "sms_provider_deletions_pending_idx" ON "sms_provider_deletions" USING btree ("queued_at") WHERE "sms_provider_deletions"."requested_at" IS NULL;

--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0025, z nullif). Drizzle nie wyraża polityk ani uprawnień.
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko to, czego używa aplikacja.
--> statement-breakpoint
ALTER TABLE sms_provider_deletions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON sms_provider_deletions
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
REVOKE ALL ON TABLE sms_provider_deletions FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE sms_provider_deletions FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE sms_provider_deletions TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE sms_provider_deletions IS 'Kolejka usunięć danych SMS u dostawcy (JustSend, SMSAPI): identyfikator wiadomości u dostawcy (NULL, gdy go nie podał), dostawca, data wiadomości, droga dodania, czas dodania, prośby i potwierdzenia. Bez numeru telefonu, treści i klienta; salon_id bez FK (tylko RLS). Wiersz dodawany w tej samej transakcji, która usuwa albo anonimizuje powiadomienie. Rola aplikacji: SELECT, INSERT. Prośba do dostawcy raz w miesiącu ręcznie (docs/runbook-krok-d.md). Retencja: do potwierdzenia usunięcia, potem najpóźniej 90 dni.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS włączone, polityka tenant_isolation, rola aplikacji ma
-- SELECT i INSERT; bez UPDATE (także kolumn), DELETE, TRUNCATE, REFERENCES i TRIGGER.
-- Zakazy sprawdzane też dla myhelper_app_login, jeśli istnieje.
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.sms_provider_deletions'::regclass) THEN
    RAISE EXCEPTION 'sms_provider_deletions bez RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'sms_provider_deletions' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'sms_provider_deletions bez polityki tenant_isolation';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.sms_provider_deletions', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.sms_provider_deletions', 'INSERT') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na sms_provider_deletions';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.sms_provider_deletions', p)
       OR (p IN ('UPDATE', 'REFERENCES') AND has_any_column_privilege(r, 'public.sms_provider_deletions', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do sms_provider_deletions: %', r, bad;
    END IF;
  END LOOP;
END
$$;
