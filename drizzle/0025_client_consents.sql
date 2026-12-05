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
--     confirmed_at + confirmed_via — podwójne potwierdzenie. Zgoda z rezerwacji gościa jest
--          „niepotwierdzona” (confirmed_at NULL) i nie uprawnia do wysyłki, dopóki właściciel
--          numeru nie potwierdzi jej jednorazowym linkiem z SMS-a wysłanego systemowo ('link').
--          Innej drogi nie ma: link strony „Twoja wizyta” z panelu ma w rękach personel,
--          więc nie dowodzi kliknięcia właściciela numeru. Zgoda personelu i konta ze
--          zweryfikowanym e-mailem jest potwierdzona przy zapisie: confirmed_at = granted_at,
--          confirmed_via NULL (CHECK client_consents_confirmation_shape),
--     confirm_token — SKRÓT SHA-256 (base64url, 43 znaki) tokenu z 32 losowych bajtów, tylko
--          w wierszu niepotwierdzonym. Surowy token istnieje tylko w SMS-ie na numer zgody;
--          odczyt tabeli nie daje linku potwierdzenia. Gdy SMS nie wyszedł, aplikacja
--          unieważnia token (confirm_token = NULL). Daje wyłącznie potwierdzenie własnego
--          wiersza, przez 30 dni,
--     appointment_id — wizyta, przy której rezerwacji zapisano zgodę (bez FK, jak recorded_by:
--          dowód nie znika z wizytą); tylko kontekst dowodu,
--     client_consents_active_uq — jedna aktywna POTWIERDZONA zgoda na (salon, klient, cel, kanał);
--          niepotwierdzonych może być kilka (każda rezerwacja ma własny link), ponowna zgoda po
--          wycofaniu to nowy wiersz,
--     FK salon_id → salons ON DELETE cascade.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): FK bierze SHARE ROW EXCLUSIVE na salons
--    i clients. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się błędem 55P03 i nic się
--    nie zmienia. Ponowienie = ponowne uruchomienie migracji. Tabela jest nowa, indeksy puste.
-- 2. RLS salonu (tenant_isolation, kształt jak 0023) i uprawnienia roli aplikacji: SELECT, INSERT
--    i UPDATE tylko kolumn wycofania, potwierdzenia i tokenu potwierdzenia (withdrawn_at,
--    withdrawn_source, withdrawn_by, confirmed_at, confirmed_via, confirm_token). Bez DELETE: wiersze usuwa kaskada z salonu albo procedura
--    usuwania salonu (scripts/delete-one-salon-sql.ts). client_id zeruje akcja klucza obcego
--    (wykonywana jako właściciel tabeli), nie rola aplikacji.
--    Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. Wyzwalacze niezmienności dowodu (dla każdej roli, także właściciela tabeli):
--    client_consents_guard_update (BEFORE INSERT OR UPDATE) — przy INSERT: confirmed_via NULL
--    (potwierdzenie linkiem to wyłącznie późniejszy UPDATE, nie da się wstawić gotowego dowodu
--    kliknięcia). Przy UPDATE: treść dowodu nie do zmiany; wycofanie i potwierdzenie ustawiane
--    jeden raz z NULL na wartość, z czasem transakcji (withdrawn_at = now(), confirmed_at = now())
--    i z confirmed_via; potwierdzenie tylko na niewycofanym wierszu i najpóźniej 30 dni po
--    udzieleniu; confirm_token wolno tylko wyzerować (unieważnienie); client_id wolno tylko
--    wyzerować (akcja FK po usunięciu karty, a CHECK active_has_client wymaga wtedy wycofania).
--    Błąd: SQLSTATE MHC01.
--    client_consents_guard_delete (BEFORE DELETE) — usunięcie tylko kaskadą z salonu
--    (pg_trigger_depth() > 1) albo w transakcji procedury usuwania salonu lub danych testowych
--    (SET LOCAL mh.delete_salon_tx / mh.cleanup_tx = 'on'; obie procedury znają te wyzwalacze
--    z nazwy). Błąd: SQLSTATE MHC02. Funkcje SECURITY INVOKER, właściciel = rola migracji.
-- 4. COMMENT ON TABLE: zakres danych i retencja.
--
-- Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu,
-- scripts/delete-one-salon-sql.ts). Po usunięciu karty klienta zostaje wiersz bez client_id.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji o architekturze (traci się dowody zgód):
--   DROP TABLE client_consents;
--   DROP FUNCTION client_consents_guard_update(); DROP FUNCTION client_consents_guard_delete();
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
	"confirmed_at" timestamp with time zone,
	"confirmed_via" text,
	"confirm_token" text,
	"appointment_id" uuid,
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
	CONSTRAINT "client_consents_active_has_client" CHECK ("client_consents"."client_id" IS NOT NULL OR "client_consents"."withdrawn_at" IS NOT NULL),
	CONSTRAINT "client_consents_confirmed_via_valid" CHECK ("client_consents"."confirmed_via" IS NULL OR "client_consents"."confirmed_via" IN ('link')),
	CONSTRAINT "client_consents_confirmation_shape" CHECK (("client_consents"."confirmed_at" IS NULL AND "client_consents"."confirmed_via" IS NULL) OR ("client_consents"."confirmed_via" IS NULL AND "client_consents"."confirmed_at" = "client_consents"."granted_at") OR ("client_consents"."confirmed_via" IS NOT NULL AND "client_consents"."confirmed_at" >= "client_consents"."granted_at")),
	CONSTRAINT "client_consents_staff_confirmed" CHECK ("client_consents"."source" <> 'personel' OR "client_consents"."confirmed_at" = "client_consents"."granted_at"),
	CONSTRAINT "client_consents_confirm_token_format" CHECK ("client_consents"."confirm_token" IS NULL OR "client_consents"."confirm_token" ~ '^[A-Za-z0-9_-]{43}$')
);
--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_unsubscribe_token_uq" ON "client_consents" USING btree ("unsubscribe_token");--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_active_uq" ON "client_consents" USING btree ("salon_id","client_id","purpose",coalesce("channel", '')) WHERE "client_consents"."withdrawn_at" IS NULL AND "client_consents"."confirmed_at" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_confirm_token_uq" ON "client_consents" USING btree ("confirm_token");--> statement-breakpoint
CREATE INDEX "client_consents_client_idx" ON "client_consents" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "client_consents_appointment_idx" ON "client_consents" USING btree ("appointment_id") WHERE "client_consents"."appointment_id" IS NOT NULL;

--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0010, z nullif). Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE client_consents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON client_consents
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko odczyt, dopisywanie i UPDATE tylko kolumn wycofania,
-- potwierdzenia i tokenu potwierdzenia (co i kiedy wolno w nich zmienić, rozstrzyga wyzwalacz niżej).
REVOKE ALL ON TABLE client_consents FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE client_consents FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE client_consents TO myhelper_app;
--> statement-breakpoint
GRANT UPDATE (withdrawn_at, withdrawn_source, withdrawn_by, confirmed_at, confirmed_via, confirm_token) ON TABLE client_consents TO myhelper_app;
--> statement-breakpoint
-- Niezmienność dowodu w bazie, niezależnie od uprawnień roli (opis w nagłówku, punkt 3).
CREATE FUNCTION client_consents_guard_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $guard$
BEGIN
  -- INSERT: dowód kliknięcia linku powstaje wyłącznie przez UPDATE potwierdzenia (niżej).
  IF TG_OP = 'INSERT' THEN
    IF NEW.confirmed_via IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: potwierdzenie linkiem nie powstaje przy zapisie zgody';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.salon_id IS DISTINCT FROM OLD.salon_id
     OR NEW.purpose IS DISTINCT FROM OLD.purpose
     OR NEW.channel IS DISTINCT FROM OLD.channel
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by
     OR NEW.content_version IS DISTINCT FROM OLD.content_version
     OR NEW.granted_at IS DISTINCT FROM OLD.granted_at
     OR NEW.unsubscribe_token IS DISTINCT FROM OLD.unsubscribe_token
     OR NEW.appointment_id IS DISTINCT FROM OLD.appointment_id THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: treść dowodu zgody jest niezmienna';
  END IF;
  -- Token potwierdzenia: tylko unieważnienie (na NULL), nigdy nowa wartość.
  IF NEW.confirm_token IS DISTINCT FROM OLD.confirm_token AND NEW.confirm_token IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: token potwierdzenia można tylko unieważnić';
  END IF;
  -- Karta: tylko wyzerowanie (akcja klucza obcego po usunięciu karty).
  IF NEW.client_id IS DISTINCT FROM OLD.client_id AND NEW.client_id IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: zgody nie można przenieść na inną kartę';
  END IF;
  -- Wycofanie: jeden raz, z NULL na wartość; wycofanego wiersza nie da się zmienić ani przywrócić.
  IF OLD.withdrawn_at IS NOT NULL AND (
       NEW.withdrawn_at IS DISTINCT FROM OLD.withdrawn_at
       OR NEW.withdrawn_source IS DISTINCT FROM OLD.withdrawn_source
       OR NEW.withdrawn_by IS DISTINCT FROM OLD.withdrawn_by) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: wycofanie jest ostateczne';
  END IF;
  -- Wycofanie z czasem transakcji: bez wpisywania daty z przeszłości ani przyszłości.
  IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL AND NEW.withdrawn_at <> now() THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: czas wycofania nadaje baza';
  END IF;
  -- Potwierdzenie: jeden raz, z NULL na wartość, tylko na niewycofanym wierszu, najpóźniej 30 dni po udzieleniu.
  IF OLD.confirmed_at IS NOT NULL AND (
       NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at
       OR NEW.confirmed_via IS DISTINCT FROM OLD.confirmed_via) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: potwierdzenie jest ostateczne';
  END IF;
  IF OLD.confirmed_at IS NULL AND (NEW.confirmed_at IS NOT NULL OR NEW.confirmed_via IS NOT NULL) THEN
    IF OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: wycofanej zgody nie można potwierdzić';
    END IF;
    IF now() > OLD.granted_at + interval '30 days' THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: czas na potwierdzenie zgody minął';
    END IF;
    -- Potwierdzenie po zapisie zawsze ma sposób i czas transakcji: bez udawania zgody
    -- „potwierdzonej przy zapisie” (confirmed_at = granted_at, via NULL) i bez daty z przyszłości.
    IF NEW.confirmed_via IS NULL OR NEW.confirmed_at IS NULL OR NEW.confirmed_at <> now() THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: potwierdzenie wymaga sposobu i czasu nadanego przez bazę';
    END IF;
  END IF;
  RETURN NEW;
END
$guard$;
--> statement-breakpoint
CREATE FUNCTION client_consents_guard_delete() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $guard$
BEGIN
  -- Kaskada z salonu (wyzwalacz klucza obcego) albo transakcja procedury usuwania salonu
  -- lub danych testowych; poza nimi dowodu zgody nie usuwa żadna rola.
  IF pg_trigger_depth() > 1
     OR current_setting('mh.delete_salon_tx', true) = 'on'
     OR current_setting('mh.cleanup_tx', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'MHC02', MESSAGE = 'client_consents: dowodu zgody nie usuwa się';
END
$guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION client_consents_guard_update() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION client_consents_guard_delete() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER client_consents_guard_update BEFORE INSERT OR UPDATE ON client_consents
  FOR EACH ROW EXECUTE FUNCTION client_consents_guard_update();
--> statement-breakpoint
CREATE TRIGGER client_consents_guard_delete BEFORE DELETE ON client_consents
  FOR EACH ROW EXECUTE FUNCTION client_consents_guard_delete();
--> statement-breakpoint
COMMENT ON TABLE client_consents IS 'Rejestr zgód klienta salonu (okienka, publikacja zdjęcia): cel, kanał, źródło, konto zapisującego (recorded_by, bez FK), wersja treści, czas udzielenia, potwierdzenia i wycofania, token wypisania i skrót tokenu potwierdzenia, wizyta rezerwacji (bez FK). Bez danych kontaktowych: telefon i e-mail są na karcie klienta. Zgoda aktywna = potwierdzona i niewycofana. Rola aplikacji: SELECT, INSERT i UPDATE tylko kolumn wycofania, potwierdzenia i tokenu potwierdzenia, bez DELETE; wyzwalacze client_consents_guard_update i client_consents_guard_delete pilnują niezmienności dowodu. Usunięcie karty: zgody wycofane (usuniecie_klienta), client_id = NULL. Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu, scripts/delete-one-salon-sql.ts).';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS włączone, polityka tenant_isolation jest, rola aplikacji ma
-- SELECT i INSERT na tabeli, UPDATE tylko kolumnowo na kolumnach wycofania, potwierdzenia
-- i tokenu potwierdzenia;
-- bez UPDATE na całej tabeli, bez UPDATE pozostałych kolumn, bez DELETE, TRUNCATE, REFERENCES
-- i TRIGGER (także kolumnowych). Zakazy sprawdzane też dla myhelper_app_login, jeśli istnieje.
-- Oba wyzwalacze niezmienności istnieją i są włączone.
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
  FROM unnest(ARRAY['withdrawn_at','withdrawn_source','withdrawn_by','confirmed_at','confirmed_via','confirm_token']) AS c
  WHERE NOT has_column_privilege('myhelper_app', 'public.client_consents', c, 'UPDATE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn wycofania i potwierdzenia client_consents: %', bad;
  END IF;
  SELECT string_agg(t, ', ') INTO bad
  FROM unnest(ARRAY['client_consents_guard_update','client_consents_guard_delete']) AS t
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger tg
    WHERE tg.tgrelid = 'public.client_consents'::regclass AND tg.tgname = t AND tg.tgenabled = 'O'
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'client_consents bez włączonego wyzwalacza: %', bad;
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
      AND a.attname NOT IN ('withdrawn_at', 'withdrawn_source', 'withdrawn_by', 'confirmed_at', 'confirmed_via', 'confirm_token')
      AND has_column_privilege(r, 'public.client_consents', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza wycofania i potwierdzenia client_consents: %', r, bad;
    END IF;
  END LOOP;
END
$$;
