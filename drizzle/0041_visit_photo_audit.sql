-- Trwały ślad zdjęć wizyt i zgód oraz numer wersji oświadczeń personelu (warunki przed włączeniem
-- flagi VISIT_PHOTOS_ENABLED). Flaga zostaje wyłączona.
--
-- Dotąd ślad zdjęć (dodanie, odczyt, usunięcie, wydanie linku, decyzja, wycofanie) był tylko
-- w logach aplikacji (30 dni), a oświadczenia personelu zapisywały się bez treści, którą personel
-- potwierdził. Po zmianie tekstu nie było wiadomo, którą wersję potwierdzono.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0041):
--   visit_photo_audit_events — zdarzenie (8 rodzajów, CHECK), salon, id zdjęcia, konto personelu
--     (NULL = klientka z linku albo system), powód, numer wersji oświadczenia personelu (dokładnie
--     przy dodaniu zdjęcia i wydaniu linku, CHECK visit_photo_audit_events_statement_version),
--     skrót HMAC adresu odbiorcy (tylko przy wydaniu linku), czas transakcji. Bez danych wprost identyfikujących klientkę;
--     skrót HMAC adresu odbiorcy to dane pseudonimizowane.
--     Bez kluczy obcych (jak sms_provider_deletions): ślad przeżywa zdjęcie, kartę i salon.
--   visit_photos.consent_link_statement_version — numer wersji oświadczenia przy wydaniu bieżącego
--     linku; tylko obok konta wydającego (CHECK). Ponowne wydanie nadpisuje go razem z kontem.
--   client_consents.link_statement_version — kopia z wiersza zdjęcia przy decyzji klientki, tylko
--     obok konta wydającego (CHECK); niezmienna. Zostaje przez okres rejestru zgód.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). Blokady ACCESS EXCLUSIVE na
--    client_consents i visit_photos na czas dodania kolumn i sprawdzenia CHECK-ów; bez blokady
--    w 5 s błąd 55P03 i nic się nie zmienia. Nowe kolumny są puste, istniejące wiersze spełniają
--    nowe CHECK-i bez przepisywania danych.
-- 2. RLS salonu na visit_photo_audit_events (tenant_isolation z nullif, jak 0031) i uprawnienia
--    roli aplikacji: SELECT, INSERT (tylko dopisywanie). visit_photos: UPDATE kolumny
--    consent_link_statement_version (wydanie linku). Strażnik RLS czyta tę migrację z listy
--    RLS_EXTRA_MIGRATION_FILES.
-- 3. visit_photo_audit_events_guard (BEFORE INSERT OR UPDATE OR DELETE; SECURITY INVOKER, tylko
--    RAISE; lista w scripts/db-guard-triggers.ts):
--      INSERT — dla roli spoza właściciela tabeli (rola aplikacji, ścieżki salonu przez forSalon)
--        created_at = czas transakcji (MHA01): wpisu nie da się antydatować. Właściciel tabeli albo
--        jego członek wstawia wpis z czasem źródła (odtworzenie kopii: pg_restore, psql); i tak może
--        wyłączyć wyzwalacz, więc wyjątek nie daje mu nic nowego. Sprawdzamy członkostwo w roli
--        właściciela (pg_class.relowner), nie brak członkostwa w myhelper_app: myhelper_svc jest
--        członkiem myhelper_app, ale nie odwrotnie;
--      UPDATE — zawsze odmowa (MHA02), dla każdej roli;
--      DELETE — tylko wiersz starszy niż 365 dni (MHA02), dla każdej roli. Starsze wiersze usuwa
--        cron retencji (src/lib/server/system/visit-photos-retention.ts), który najpierw sprawdza,
--        że ten wyzwalacz istnieje i jest włączony.
--    Granica ochrony: rola aplikacji (ścieżki salonu) tylko dopisuje: nie zmienia, nie usuwa i nie
--    skraca śladu. Właściciel tabel (login myhelper_svc, którym dziś łączy się także proces
--    aplikacji, w tym pula systemowa i migracje) może wstawić wpis z czasem źródła, wyłączyć
--    wyzwalacz, wyczyścić albo usunąć tabelę. Ścieżki salonu (rola myhelper_app) nie mogą tego
--    zrobić. Ta możliwość zostaje do rozdzielenia loginu aplikacji od właściciela tabel (plan z
--    PR #623). Każde jej użycie poza odtwarzaniem kopii to decyzja Ethana albo Darka.
--    Procedury usuwania salonu i danych testowych śladu nie ruszają (tabela poza ich zakresem,
--    jak sms_provider_deletions).
-- 4. client_consents_guard_update() (CREATE OR REPLACE; treść z 0040 plus dwie zmiany):
--    a) INSERT decyzji z linku zdjęcia: link_statement_version = niepusty numer wersji z wiersza
--       zdjęcia (bieżące wydanie) → inaczej MHC01. Link wydany przed 0041 nie ma numeru: decyzja
--       z niego nie powstaje (flaga wyłączona, brak takich linków na produkcji);
--    b) link_statement_version na liście kolumn niezmiennych (MHC01).
-- 5. COMMENT ON i kontrola w tej samej transakcji (DO), także dla myhelper_app_login.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (traci się ślad zdjęć i numer wersji oświadczeń):
--   CREATE OR REPLACE FUNCTION client_consents_guard_update() z 0040;
--   DROP TABLE visit_photo_audit_events; DROP FUNCTION visit_photo_audit_events_guard();
--   REVOKE UPDATE (consent_link_statement_version) ON visit_photos FROM myhelper_app;
--   DROP COLUMN visit_photos.consent_link_statement_version, client_consents.link_statement_version.
--   (wpis 0041 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem cofnąć wpisy tabeli
--   w scripts/delete-one-salon-sql.ts, scripts/cleanup-test-data-sql.ts, scripts/db-guard-triggers.ts,
--   scripts/seed-demo-prod-guard.ts i wygenerować pliki SQL).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "visit_photo_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"photo_id" uuid NOT NULL,
	"event" text NOT NULL,
	"actor_user_id" text,
	"reason" text,
	"statement_version" text,
	"recipient_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visit_photo_audit_events_event_valid" CHECK ("visit_photo_audit_events"."event" IN ('visit_photo.created', 'visit_photo.read', 'visit_photo.deleted', 'visit_photo.public_copy_deleted', 'visit_photo.public_copy_orphaned', 'visit_photo.consent_link_issued', 'visit_photo.consent_decided', 'visit_photo.consent_withdrawn')),
	CONSTRAINT "visit_photo_audit_events_actor_nonempty" CHECK ("visit_photo_audit_events"."actor_user_id" IS NULL OR length("visit_photo_audit_events"."actor_user_id") BETWEEN 1 AND 255),
	CONSTRAINT "visit_photo_audit_events_reason_length" CHECK ("visit_photo_audit_events"."reason" IS NULL OR length("visit_photo_audit_events"."reason") BETWEEN 1 AND 200),
	CONSTRAINT "visit_photo_audit_events_statement_version" CHECK (("visit_photo_audit_events"."event" IN ('visit_photo.created', 'visit_photo.consent_link_issued')) = ("visit_photo_audit_events"."statement_version" IS NOT NULL) AND ("visit_photo_audit_events"."statement_version" IS NULL OR "visit_photo_audit_events"."statement_version" ~ '^[a-z0-9_.]{1,64}$')),
	CONSTRAINT "visit_photo_audit_events_recipient_hash_format" CHECK ("visit_photo_audit_events"."recipient_hash" IS NULL OR ("visit_photo_audit_events"."event" = 'visit_photo.consent_link_issued' AND "visit_photo_audit_events"."recipient_hash" ~ '^[A-Za-z0-9_-]{43}$'))
);
--> statement-breakpoint
ALTER TABLE "client_consents" ADD COLUMN "link_statement_version" text;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD COLUMN "consent_link_statement_version" text;--> statement-breakpoint
CREATE INDEX "visit_photo_audit_events_salon_photo_idx" ON "visit_photo_audit_events" USING btree ("salon_id","photo_id");--> statement-breakpoint
CREATE INDEX "visit_photo_audit_events_created_idx" ON "visit_photo_audit_events" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_link_statement_version" CHECK ("client_consents"."link_statement_version" IS NULL OR ("client_consents"."link_issued_by" IS NOT NULL AND "client_consents"."link_statement_version" ~ '^[a-z0-9_.]{1,64}$'));--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_consent_link_statement_version" CHECK ("visit_photos"."consent_link_statement_version" IS NULL OR ("visit_photos"."consent_link_issued_by" IS NOT NULL AND "visit_photos"."consent_link_statement_version" ~ '^[a-z0-9_.]{1,64}$'));
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 2): RLS salonu. Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE visit_photo_audit_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON visit_photo_audit_events
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko odczyt i dopisywanie.
REVOKE ALL ON TABLE visit_photo_audit_events FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE visit_photo_audit_events FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE visit_photo_audit_events TO myhelper_app;
--> statement-breakpoint
-- Wydanie linku zapisuje numer wersji oświadczenia razem z kontem i czasem (0040).
GRANT UPDATE (consent_link_statement_version) ON TABLE visit_photos TO myhelper_app;
--> statement-breakpoint
-- Ślad tylko do dopisywania, z czasem transakcji (poza właścicielem tabeli przy odtwarzaniu kopii);
-- usunięcie dopiero po 365 dniach (nagłówek, punkt 3).
CREATE FUNCTION visit_photo_audit_events_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- Właściciel tabeli (albo jego członek) odtwarza kopię z czasem źródła; reszta ról dostaje
    -- czas transakcji. SECURITY INVOKER: current_user to rola, która wstawia.
    IF NEW.created_at IS DISTINCT FROM now()
       AND NOT pg_catalog.pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), 'MEMBER') THEN
      RAISE EXCEPTION USING ERRCODE = 'MHA01', MESSAGE = 'visit_photo_audit_events: czas wpisu to czas transakcji';
    END IF;
    RETURN NEW;
  END IF;
  -- Okres przechowywania śladu: 365 dni dla każdej roli i każdej procedury (bez wyjątku dla
  -- usuwania salonu ani dla właściciela tabeli): młodszego wpisu nie usuwa żaden DELETE.
  IF TG_OP = 'DELETE' AND OLD.created_at < now() - interval '365 days' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'MHA02', MESSAGE = 'visit_photo_audit_events: ślad zmienia się tylko przez usunięcie po 365 dniach';
END
$guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION visit_photo_audit_events_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER visit_photo_audit_events_guard BEFORE INSERT OR UPDATE OR DELETE ON visit_photo_audit_events
  FOR EACH ROW EXECUTE FUNCTION visit_photo_audit_events_guard();
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 4): decyzja z linku zdjęcia niesie numer wersji oświadczenia.
CREATE OR REPLACE FUNCTION client_consents_guard_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $guard$
BEGIN
  -- INSERT: dowód kliknięcia linku powstaje wyłącznie przez UPDATE potwierdzenia (niżej).
  IF TG_OP = 'INSERT' THEN
    IF NEW.confirmed_via IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: potwierdzenie linkiem nie powstaje przy zapisie zgody';
    END IF;
    -- 0027: zgoda z kanałem zawsze wskazuje kontakt, na który ją dano (skrót z chwili zgody).
    IF NEW.channel IS NOT NULL AND NEW.contact_hash IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: zgoda z kanałem wymaga skrótu kontaktu';
    END IF;
    -- 0038: decyzja o zdjęciu dotyczy istniejącego zdjęcia tego salonu i tej karty, o tych bajtach.
    IF NEW.visit_photo_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.visit_photos vp
      WHERE vp.id = NEW.visit_photo_id
        AND vp.salon_id = NEW.salon_id
        AND vp.client_id = NEW.client_id
        AND vp.content_hash = NEW.photo_hash
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: zgoda na zdjęcie wymaga tego zdjęcia w karcie klienta';
    END IF;
    -- 0040: decyzja klientki z linku zdjęcia niesie dowód odbiorcy i wydającego: kanał e-mail ze
    -- skrótem adresu, który zdjęcie zapisało przy wstawieniu (link powstaje tylko na ten adres),
    -- oraz konto personelu i czas jego oświadczenia z bieżącego wydania linku.
    -- 0041: także numer wersji treści tego oświadczenia (link wydany przed 0041 nie ma numeru,
    -- więc decyzja z niego nie powstaje).
    -- Odmowa zapisana przez personel (source personel) nie ma tych pól (CHECK-i z 0040 i 0041).
    IF NEW.visit_photo_id IS NOT NULL AND NEW.source = 'link_zdjecia' AND NOT EXISTS (
      SELECT 1 FROM public.visit_photos vp
      WHERE vp.id = NEW.visit_photo_id
        AND NEW.channel = 'email'
        AND vp.client_email_hash IS NOT NULL
        AND vp.client_email_hash = NEW.contact_hash
        AND vp.consent_link_issued_by IS NOT NULL
        AND vp.consent_link_issued_by = NEW.link_issued_by
        AND vp.consent_link_attested_at = NEW.link_attested_at
        AND vp.consent_link_statement_version IS NOT NULL
        AND vp.consent_link_statement_version = NEW.link_statement_version
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: decyzja z linku zdjęcia wymaga adresu odbiorcy i oświadczenia personelu (z wersją treści) z wydania linku';
    END IF;
    RETURN NEW;
  END IF;
  -- 0027: usunięcie karty (akcja klucza obcego SET NULL) zeruje też skrót kontaktu: wiersz bez
  -- karty nie wskazuje osoby (skrót numeru da się odwrócić, przestrzeń numerów jest mała).
  IF OLD.client_id IS NOT NULL AND NEW.client_id IS NULL THEN
    NEW.contact_hash := NULL;
  END IF;
  -- 0027: poza tym skrót kontaktu jest częścią dowodu i się nie zmienia.
  IF NEW.contact_hash IS DISTINCT FROM OLD.contact_hash
     AND NOT (OLD.client_id IS NOT NULL AND NEW.client_id IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: skrót kontaktu zgody jest niezmienny';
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
     OR NEW.appointment_id IS DISTINCT FROM OLD.appointment_id
     OR NEW.visit_photo_id IS DISTINCT FROM OLD.visit_photo_id
     OR NEW.photo_hash IS DISTINCT FROM OLD.photo_hash
     OR NEW.decision IS DISTINCT FROM OLD.decision
     OR NEW.link_issued_by IS DISTINCT FROM OLD.link_issued_by
     OR NEW.link_attested_at IS DISTINCT FROM OLD.link_attested_at
     OR NEW.link_statement_version IS DISTINCT FROM OLD.link_statement_version THEN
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
  -- 0038: wycofanie udzielonej zgody na zdjęcie dopiero po usunięciu zdjęcia (wszystkich kopii):
  -- wiersz „wycofana” obok istniejącego zdjęcia oznaczałby wizerunek bez podstawy.
  IF OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL
     AND OLD.visit_photo_id IS NOT NULL AND OLD.decision = 'udzielona'
     AND EXISTS (SELECT 1 FROM public.visit_photos vp WHERE vp.id = OLD.visit_photo_id) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: wycofanie zgody na zdjęcie wymaga wcześniejszego usunięcia zdjęcia';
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
COMMENT ON TABLE visit_photo_audit_events IS 'Ślad zdjęć wizyt i zgód: zdarzenie (dodanie, odczyt, usunięcie, kopie publiczne, wydanie linku, decyzja, wycofanie), salon, id zdjęcia, konto personelu (NULL = klientka z linku albo system), powód, numer wersji oświadczenia personelu (dodanie zdjęcia, wydanie linku), skrót HMAC adresu odbiorcy linku, czas transakcji. Bez danych wprost identyfikujących klientkę (skrót HMAC adresu odbiorcy to dane pseudonimizowane) i bez kluczy obcych (przeżywa zdjęcie, kartę i salon). Rola aplikacji (ścieżki salonu) tylko dopisuje: nie zmienia, nie usuwa i nie skraca śladu. UPDATE odrzucony dla każdej roli. DELETE wpisu młodszego niż 365 dni odrzucony dla każdej roli. Czas wpisu dla roli aplikacji = czas transakcji. Właściciel tabel (login myhelper_svc, którym dziś łączy się także proces aplikacji, w tym pula systemowa i migracje) może wstawić wpis z czasem źródła, wyłączyć wyzwalacz, wyczyścić albo usunąć tabelę. Ścieżki salonu (rola myhelper_app) nie mogą tego zrobić. Ta możliwość zostaje do rozdzielenia loginu aplikacji od właściciela tabel (plan z PR #623). Każde jej użycie poza odtwarzaniem kopii to decyzja Ethana albo Darka. Wyzwalacz visit_photo_audit_events_guard; retencja: 365 dni, potem usuwa cron (system/visit-photos-retention.ts), który sprawdza, że wyzwalacz jest włączony.';
--> statement-breakpoint
COMMENT ON COLUMN visit_photo_audit_events.statement_version IS 'Numer wersji treści oświadczenia personelu (src/lib/visit-photos/staff-statements.ts) potwierdzonego przy dodaniu zdjęcia albo wydaniu linku; przy innych zdarzeniach NULL.';
--> statement-breakpoint
COMMENT ON COLUMN visit_photos.consent_link_statement_version IS 'Numer wersji treści oświadczenia personelu przy wydaniu bieżącego linku decyzji (src/lib/visit-photos/staff-statements.ts). Obok consent_link_issued_by.';
--> statement-breakpoint
COMMENT ON COLUMN client_consents.link_statement_version IS 'Decyzja z linku zdjęcia: numer wersji treści oświadczenia personelu przy wydaniu linku (kopia z wiersza zdjęcia). Niezmienne.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS i polityka, uprawnienia roli aplikacji z punktu 2,
-- wyzwalacze włączone i SECURITY INVOKER, CHECK-i. Zakazy także dla myhelper_app_login.
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.visit_photo_audit_events'::regclass) THEN
    RAISE EXCEPTION 'visit_photo_audit_events bez RLS';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'visit_photo_audit_events' AND policyname = 'tenant_isolation'
  ) THEN
    RAISE EXCEPTION 'visit_photo_audit_events bez polityki tenant_isolation';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.visit_photo_audit_events', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.visit_photo_audit_events', 'INSERT') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na visit_photo_audit_events';
  END IF;
  IF NOT has_column_privilege('myhelper_app', 'public.visit_photos', 'consent_link_statement_version', 'UPDATE') THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE consent_link_statement_version na visit_photos';
  END IF;
  SELECT string_agg(n, ', ') INTO bad
  FROM unnest(ARRAY['visit_photo_audit_events_event_valid','visit_photo_audit_events_actor_nonempty',
                    'visit_photo_audit_events_reason_length','visit_photo_audit_events_statement_version',
                    'visit_photo_audit_events_recipient_hash_format','visit_photos_consent_link_statement_version',
                    'client_consents_link_statement_version']) AS n
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = n AND contype = 'c' AND convalidated);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'brak sprawdzonych CHECK-ów: %', bad;
  END IF;
  SELECT string_agg(t, ', ') INTO bad
  FROM (VALUES ('public.visit_photo_audit_events', 'visit_photo_audit_events_guard'),
               ('public.client_consents', 'client_consents_guard_update')) AS x(rel, t)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger tg WHERE tg.tgrelid = x.rel::regclass AND tg.tgname = x.t AND tg.tgenabled = 'O'
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'bez włączonego wyzwalacza: %', bad;
  END IF;
  SELECT string_agg(p.proname::text, ', ') INTO bad
  FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
  WHERE ns.nspname = 'public' AND p.proname IN ('visit_photo_audit_events_guard', 'client_consents_guard_update')
    AND (p.prosecdef OR NOT coalesce(p.proconfig @> ARRAY['search_path=pg_catalog'], false));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'funkcje nie są SECURITY INVOKER z search_path = pg_catalog: %', bad;
  END IF;
  -- Wyjątek MHA01 tylko dla członków roli właściciela tabeli (nagłówek, punkt 3).
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname = 'visit_photo_audit_events_guard'
      AND p.prosrc LIKE '%pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), ''MEMBER'')%'
  ) THEN
    RAISE EXCEPTION 'visit_photo_audit_events_guard bez reguły właściciela tabeli dla MHA01';
  END IF;
  IF pg_has_role('myhelper_app', (SELECT relowner FROM pg_class WHERE oid = 'public.visit_photo_audit_events'::regclass), 'MEMBER') THEN
    RAISE EXCEPTION 'myhelper_app jest członkiem roli właściciela visit_photo_audit_events (antydatowanie śladu)';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.visit_photo_audit_events', p)
       OR (p IN ('UPDATE', 'REFERENCES') AND has_any_column_privilege(r, 'public.visit_photo_audit_events', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do visit_photo_audit_events: %', r, bad;
    END IF;
    IF has_column_privilege(r, 'public.client_consents', 'link_statement_version', 'UPDATE') THEN
      RAISE EXCEPTION '% ma UPDATE niezmiennej kolumny client_consents.link_statement_version', r;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.visit_photos'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN ('status', 'caption', 'caption_source', 'shared_at', 'adult_confirmed_by', 'adult_confirmed_at',
                            'health_confirmed_by', 'health_confirmed_at', 'consent_token_hash', 'consent_token_expires_at',
                            'consent_link_issued_by', 'consent_link_attested_at', 'consent_link_statement_version')
      AND has_column_privilege(r, 'public.visit_photos', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza stanu visit_photos: %', r, bad;
    END IF;
  END LOOP;
END
$$;
