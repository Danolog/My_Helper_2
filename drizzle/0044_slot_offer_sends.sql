-- Ślad wysyłek powiadomień o okienkach (wolny termin ogłoszony przez salon, wiadomość do klientek
-- ze zgodą „okienka”). Bez tej tabeli serwer nie ma czym policzyć limitu częstotliwości (ocena
-- prawna okienek: najwyżej 1 wiadomość na dobę i 2 w tygodniu od jednego salonu do jednej klientki)
-- ani wskazać, kto, kiedy, co i na podstawie której zgody wysłał.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0044):
--   slot_offer_sends — salon (FK z kaskadą), karta klienta (FK SET NULL: usunięcie karty odcina
--     wiersz od osoby), id zgody (bez FK, jak client_consents.appointment_id: dowód zostaje), kanał
--     (sms/email, CHECK), początek terminu, usługa (bez FK), doba salonu chwili wysyłki (YYYY-MM-DD,
--     CHECK), konto personelu, numer wersji treści (CHECK), czas zapisu.
--   slot_offer_sends_client_day_uq — (salon_id, client_id, salon_day) unikalne: druga wiadomość tej
--     samej doby do tej samej karty odpada w bazie, także przy dwóch równoległych żądaniach.
--     Karta usunięta (client_id NULL) nie blokuje nikogo (NULL-e są różne).
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). Nowa tabela, bez zmian w istniejących.
-- 2. RLS salonu (tenant_isolation z nullif, jak 0041) i uprawnienia roli aplikacji: SELECT, INSERT
--    (tylko dopisywanie). Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. COMMENT ON i kontrola w tej samej transakcji (DO), zakazy także dla myhelper_app_login.
--
-- ROLLBACK: DROP TABLE slot_offer_sends; (wpis 0044 w drizzle.__drizzle_migrations zostaje; razem
--   z rollbackiem cofnąć wpisy tabeli w scripts/delete-one-salon-sql.ts,
--   scripts/cleanup-test-data-sql.ts, scripts/seed-demo-prod-guard.ts, scripts/db-rls-guard.ts,
--   scripts/rls-policies.snapshot.json i wygenerować pliki SQL). Traci się ślad wysyłek; limit
--   częstotliwości przestaje działać, więc najpierw wyłączyć flagę SLOT_NOTIFICATIONS.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "slot_offer_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"client_id" uuid,
	"consent_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"slot_start" timestamp with time zone NOT NULL,
	"service_id" uuid,
	"salon_day" text NOT NULL,
	"sent_by" text NOT NULL,
	"template_version" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "slot_offer_sends_channel_valid" CHECK ("slot_offer_sends"."channel" IN ('sms', 'email')),
	CONSTRAINT "slot_offer_sends_salon_day_format" CHECK ("slot_offer_sends"."salon_day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "slot_offer_sends_sent_by_nonempty" CHECK (length("slot_offer_sends"."sent_by") BETWEEN 1 AND 255),
	CONSTRAINT "slot_offer_sends_template_version_format" CHECK (length("slot_offer_sends"."template_version") <= 64 AND "slot_offer_sends"."template_version" ~ '^[a-z0-9_-]+\.[a-z0-9_-]+\.v[0-9]+$')
);
--> statement-breakpoint
ALTER TABLE "slot_offer_sends" ADD CONSTRAINT "slot_offer_sends_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slot_offer_sends" ADD CONSTRAINT "slot_offer_sends_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "slot_offer_sends_client_day_uq" ON "slot_offer_sends" USING btree ("salon_id","client_id","salon_day");--> statement-breakpoint
CREATE INDEX "slot_offer_sends_client_idx" ON "slot_offer_sends" USING btree ("client_id");
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 2): RLS salonu. Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE slot_offer_sends ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON slot_offer_sends
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko odczyt i dopisywanie.
REVOKE ALL ON TABLE slot_offer_sends FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE slot_offer_sends FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE slot_offer_sends TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE slot_offer_sends IS 'Ślad wysyłek powiadomień o okienkach: kto (konto personelu), kiedy, jaka treść (numer wersji szablonu, termin, usługa), do której karty i na podstawie której zgody (consent_id). Liczy limit częstotliwości: 1 na dobę salonu (indeks unikalny) i 2 w tygodniu kalendarzowym (aplikacja, src/lib/slot-notifications). Wiersz powstaje przed wysyłką; wynik wysyłki jest w notifications. Rola aplikacji tylko dopisuje. Usunięcie karty zeruje client_id.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS i polityka, uprawnienia roli aplikacji, CHECK-i.
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.slot_offer_sends'::regclass) THEN
    RAISE EXCEPTION 'slot_offer_sends bez RLS';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'slot_offer_sends' AND policyname = 'tenant_isolation'
  ) THEN
    RAISE EXCEPTION 'slot_offer_sends bez polityki tenant_isolation';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.slot_offer_sends', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.slot_offer_sends', 'INSERT') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na slot_offer_sends';
  END IF;
  SELECT string_agg(n, ', ') INTO bad
  FROM unnest(ARRAY['slot_offer_sends_channel_valid','slot_offer_sends_salon_day_format',
                    'slot_offer_sends_sent_by_nonempty','slot_offer_sends_template_version_format']) AS n
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = n AND contype = 'c' AND convalidated);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'brak sprawdzonych CHECK-ów: %', bad;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'slot_offer_sends_client_day_uq') THEN
    RAISE EXCEPTION 'slot_offer_sends bez indeksu unikalnego limitu dobowego';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.slot_offer_sends', p)
       OR (p IN ('UPDATE', 'REFERENCES') AND has_any_column_privilege(r, 'public.slot_offer_sends', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do slot_offer_sends: %', r, bad;
    END IF;
  END LOOP;
END
$$;
