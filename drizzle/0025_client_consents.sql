-- Rejestr zgód klienta z pochodzeniem: cele „okienka” (wiadomości o wolnych terminach)
-- i „publikacja_zdjecia”. Dowód zgody: cel, kanał, źródło, konto zapisującego, wersja treści,
-- czas udzielenia i wycofania; token wypisania jednym linkiem bez logowania.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0025):
--   client_consents — jeden wiersz = jedna zgoda na jeden kanał:
--     client_id — FK → clients ON DELETE SET NULL: usunięcie karty zostawia dowód bez wskazania
--          osoby; CHECK client_consents_active_has_client: aktywna zgoda zawsze ma kartę, więc
--          anonimizacja klienta wycofuje zgody przed usunięciem karty,
--     purpose — 'okienka' | 'publikacja_zdjecia'; channel — 'sms' | 'email' tylko dla okienek
--          (dla zdjęcia NULL, CHECK client_consents_channel_by_purpose),
--     source — 'rezerwacja' | 'twoja_wizyta' | 'personel'; recorded_by (id konta, bez FK, jak przy
--          zgodzie na dane o zdrowiu) wtedy i tylko wtedy, gdy zapisał personel,
--     content_version — numer wersji treści '<cel>.<miejsce>.v<N>', do 64 znaków,
--     withdrawn_at + withdrawn_source ('link' | 'personel' | 'usuniecie_klienta') oba puste albo oba
--          ustawione; withdrawn_by (konto, bez FK) wtedy i tylko wtedy, gdy wycofał personel,
--     unsubscribe_token — 32 losowe bajty base64url (43 znaki), indeks unikalny. Jawnie, nie skrót:
--          wiadomość wysłana później musi nieść ten sam link; token daje wyłącznie wycofanie,
--     client_consents_active_uq — jedna aktywna zgoda na (salon, klient, cel, kanał); ponowna zgoda
--          po wycofaniu to nowy wiersz,
--     FK salon_id → salons ON DELETE cascade.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): FK bierze SHARE ROW EXCLUSIVE na salons
--    i clients. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się błędem 55P03 i nic się
--    nie zmienia. Ponowienie = ponowne uruchomienie migracji. Tabela jest nowa, indeksy puste.
-- 2. RLS salonu (tenant_isolation, kształt jak 0023) i uprawnienia roli aplikacji: SELECT, INSERT
--    i UPDATE tylko kolumn wycofania (withdrawn_at, withdrawn_source, withdrawn_by). Treść dowodu
--    (cel, kanał, źródło, konto, wersja, czas udzielenia, token) jest po zapisie nie do zmiany przez
--    aplikację. Bez DELETE: wiersze usuwa kaskada z salonu albo procedura usuwania salonu (#670).
--    client_id zeruje akcja klucza obcego (wykonywana jako właściciel tabeli), nie rola aplikacji.
--    Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. COMMENT ON TABLE: zakres danych i retencja.
--
-- Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu,
-- scripts/delete-one-salon-sql.ts). Po usunięciu karty klienta zostaje wiersz bez client_id.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji o architekturze (traci się dowody zgód):
--   DROP TABLE client_consents;
--   (wpis 0025 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem cofnąć wpisy client_consents
--   w scripts/delete-one-salon-sql.ts i scripts/cleanup-test-data-sql.ts).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "client_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"client_id" uuid,
	"purpose" text NOT NULL,
	"channel" text,
	"source" text NOT NULL,
	"recorded_by" text,
	"content_version" text NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"withdrawn_source" text,
	"withdrawn_by" text,
	"unsubscribe_token" text NOT NULL,
	CONSTRAINT "client_consents_purpose_valid" CHECK ("client_consents"."purpose" IN ('okienka', 'publikacja_zdjecia')),
	CONSTRAINT "client_consents_channel_valid" CHECK ("client_consents"."channel" IS NULL OR "client_consents"."channel" IN ('sms', 'email')),
	CONSTRAINT "client_consents_channel_by_purpose" CHECK (("client_consents"."purpose" IN ('okienka')) = ("client_consents"."channel" IS NOT NULL)),
	CONSTRAINT "client_consents_source_valid" CHECK ("client_consents"."source" IN ('rezerwacja', 'twoja_wizyta', 'personel')),
	CONSTRAINT "client_consents_recorded_by_staff" CHECK (("client_consents"."source" = 'personel') = ("client_consents"."recorded_by" IS NOT NULL AND length("client_consents"."recorded_by") > 0)),
	CONSTRAINT "client_consents_content_version_format" CHECK (length("client_consents"."content_version") <= 64 AND "client_consents"."content_version" ~ '^[a-z0-9_-]+\.[a-z0-9_-]+\.v[0-9]+$'),
	CONSTRAINT "client_consents_token_format" CHECK ("client_consents"."unsubscribe_token" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "client_consents_withdrawal_pair" CHECK (("client_consents"."withdrawn_at" IS NULL) = ("client_consents"."withdrawn_source" IS NULL)),
	CONSTRAINT "client_consents_withdrawn_source_valid" CHECK ("client_consents"."withdrawn_source" IS NULL OR "client_consents"."withdrawn_source" IN ('link', 'personel', 'usuniecie_klienta')),
	CONSTRAINT "client_consents_withdrawn_by_staff" CHECK (("client_consents"."withdrawn_by" IS NULL AND "client_consents"."withdrawn_source" IS DISTINCT FROM 'personel') OR ("client_consents"."withdrawn_source" = 'personel' AND "client_consents"."withdrawn_by" IS NOT NULL AND length("client_consents"."withdrawn_by") > 0)),
	CONSTRAINT "client_consents_withdrawn_after_granted" CHECK ("client_consents"."withdrawn_at" IS NULL OR "client_consents"."withdrawn_at" >= "client_consents"."granted_at"),
	CONSTRAINT "client_consents_active_has_client" CHECK ("client_consents"."client_id" IS NOT NULL OR "client_consents"."withdrawn_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_unsubscribe_token_uq" ON "client_consents" USING btree ("unsubscribe_token");--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_active_uq" ON "client_consents" USING btree ("salon_id","client_id","purpose",coalesce("channel", '')) WHERE "client_consents"."withdrawn_at" IS NULL;--> statement-breakpoint
CREATE INDEX "client_consents_client_idx" ON "client_consents" USING btree ("client_id");

--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0010, z nullif). Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE client_consents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON client_consents
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko odczyt, dopisywanie i UPDATE tylko kolumn wycofania.
REVOKE ALL ON TABLE client_consents FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE client_consents FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE client_consents TO myhelper_app;
--> statement-breakpoint
GRANT UPDATE (withdrawn_at, withdrawn_source, withdrawn_by) ON TABLE client_consents TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE client_consents IS 'Rejestr zgód klienta salonu (okienka, publikacja zdjęcia): cel, kanał, źródło, konto zapisującego (recorded_by, bez FK), wersja treści, czas udzielenia i wycofania, token wypisania. Bez danych kontaktowych: telefon i e-mail są na karcie klienta. Rola aplikacji: SELECT, INSERT i UPDATE tylko kolumn wycofania (withdrawn_at, withdrawn_source, withdrawn_by), bez DELETE. Usunięcie karty: zgody wycofane (usuniecie_klienta), client_id = NULL. Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu #670).';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS włączone, polityka tenant_isolation jest, rola aplikacji ma
-- SELECT i INSERT na tabeli, UPDATE tylko kolumnowo na withdrawn_at, withdrawn_source, withdrawn_by;
-- bez UPDATE na całej tabeli, bez UPDATE pozostałych kolumn, bez DELETE, TRUNCATE, REFERENCES
-- i TRIGGER (także kolumnowych). Zakazy sprawdzane też dla myhelper_app_login, jeśli istnieje.
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.client_consents'::regclass) THEN
    RAISE EXCEPTION 'client_consents bez RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'client_consents' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'client_consents bez polityki tenant_isolation';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.client_consents', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.client_consents', 'INSERT') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na client_consents';
  END IF;
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(ARRAY['withdrawn_at','withdrawn_source','withdrawn_by']) AS c
  WHERE NOT has_column_privilege('myhelper_app', 'public.client_consents', c, 'UPDATE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn wycofania client_consents: %', bad;
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.client_consents', p)
       OR (p = 'REFERENCES' AND has_any_column_privilege(r, 'public.client_consents', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do client_consents: %', r, bad;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.client_consents'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN ('withdrawn_at', 'withdrawn_source', 'withdrawn_by')
      AND has_column_privilege(r, 'public.client_consents', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza wycofania client_consents: %', r, bad;
    END IF;
  END LOOP;
END
$$;
