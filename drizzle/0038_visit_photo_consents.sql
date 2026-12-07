-- Zgody klienta na zdjęcie wizyty (autopilot A3): rejestr zgód na jedno, wskazane zdjęcie,
-- jednorazowy link do decyzji i wymuszenia w bazie. Wszystko nadal za flagą VISIT_PHOTOS_ENABLED
-- (wyłączona): strona `/zdjecie/<token>` przychodzi w A4, kolejka publikacji w A5.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0038):
--   client_consents — zgoda na zdjęcie to zwykły wiersz rejestru (ta sama niezmienność, RLS
--     i uprawnienia co od 0025):
--     purpose — nowe cele zdjecie_karta (zdjęcie zostaje w karcie, widzi je tylko personel),
--          zdjecie_social (profile salonu w mediach społecznościowych), zdjecie_galeria (publiczna
--          galeria salonu); publikacja_zdjecia zostaje dla wierszy sprzed A3 (nic jej nie zapisuje),
--     visit_photo_id + photo_hash — zdjęcie i SHA-256 (hex) jego bajtów z chwili decyzji; bez FK,
--          bo dowód ma przetrwać usunięcie zdjęcia (client_consents_photo_shape: cel zdjęcia wtedy
--          i tylko wtedy, gdy oba są),
--     decision — udzielona (domyślna, także dla wierszy sprzed 0038) | odmowa; odmowa tylko dla
--          celów zdjęcia i nigdy nie jest aktywną zgodą (client_consents_refusal_photo_only),
--     source link_zdjecia — strona zdjęcia z jednorazowym linkiem; jedyna droga udzielenia zgody
--          na zdjęcie; personel zapisuje przy zdjęciu wyłącznie odmowę (client_consents_photo_source),
--     withdrawn_source link_zdjecia — wycofanie przez klienta na stronie zdjęcia (tylko cele zdjęcia),
--     client_consents_photo_confirmed — decyzja o zdjęciu zapada przy zapisie (confirmed_at NOT NULL i = granted_at;
--          samo porównanie z NULL dałoby NULL, a CHECK przepuszcza NULL),
--     client_consents_active_uq — dalej jedna aktywna zgoda na klienta, cel, kanał i kontakt, ale bez
--          wierszy zdjęć (każde zdjęcie ma własną zgodę),
--     client_consents_photo_decision_uq — jedna niewycofana decyzja na zdjęcie i zakres.
--   visit_photos.consent_token_hash + consent_token_expires_at — skrót SHA-256 (base64url) surowego
--     tokenu linku decyzji i termin ważności, parami (visit_photos_consent_token_pair), unikalny skrót.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). Blokady na client_consents i visit_photos;
--    przy braku blokady w 5 s błąd 55P03 i nic się nie zmienia (ponowienie = ponowne uruchomienie).
-- 2. client_consents_guard_update() (CREATE OR REPLACE; treść z 0027 plus trzy zmiany):
--    a) visit_photo_id, photo_hash i decision należą do niezmiennej treści dowodu,
--    b) INSERT wiersza zdjęcia: zdjęcie istnieje w tym salonie, należy do tej samej karty i ma ten
--       sam skrót bajtów (zgoda nie obejmie innego ani podmienionego zdjęcia),
--    c) wycofanie udzielonej zgody na zdjęcie, które wciąż istnieje → błąd. Wycofanie usuwa
--       najpierw wszystkie kopie (wpis galerii z kopią publiczną, obiekt prywatny, wiersz zdjęcia),
--       dopiero potem zapisuje ślad w rejestrze (src/lib/visit-photos/consents.ts).
--    Kod błędu jak dotąd MHC01; funkcja nadal czyta tylko tabele (bez zapisu innych tabel).
-- 3. Nowa funkcja visit_photo_consent_guard() (SECURITY INVOKER, search_path pg_catalog, bez EXECUTE
--    dla PUBLIC, kod MHC03) i dwa wyzwalacze BEFORE INSERT OR UPDATE:
--    - visit_photos: status gotowy albo udostepniony tylko z aktywną zgodą zdjecie_social na to
--      zdjęcie i ten skrót bajtów;
--    - gallery_photos: wpis ze zdjęciem wizyty tylko z aktywną zgodą zdjecie_galeria na to zdjęcie
--      i ten skrót, bez zdjęcia „przed” i z kopią publiczną z folderu `zdjecia-wizyt/<salon_id>/`
--      pod dokładnym, zakotwiczonym prefiksem (dysk `/uploads/`, GCS `https://storage.googleapis.com/<bucket>/`,
--      Blob `https://<store>.public.blob.vercel-storage.com/`; wzorzec wspólny z aplikacją:
--      src/lib/visit-photos/public-copy-url.ts);
--      powiązania visit_photo_id nie da się zmienić UPDATE (także na NULL: kopia publiczna
--      zostałaby bez zdjęcia, którego usunięcie ją sprząta), a we wpisie powiązanym nie da się zmienić
--      adresu kopii (after_photo_url, before_photo_url): stara kopia zostałaby publiczna bez wpisu,
--      przez który ją znajdują wycofanie zgody i usunięcie karty. Ten wyzwalacz zastępuje uprawnienie
--      kolumnowe z listy kontrolnej A3: działa także dla roli właściciela, a wpisy bez powiązania
--      (dzisiejsza galeria) edytuje się jak dotąd.
--    Nazwy wyzwalaczy dopisane do scripts/db-guard-triggers.ts (bloki usuwania danych),
--    funkcja do listy wyjątków __tests__/pg/functions-guard.pg.test.ts.
-- 4. GRANT UPDATE (consent_token_hash, consent_token_expires_at) ON visit_photos dla roli aplikacji
--    (wydanie i unieważnienie linku); kontrola w bloku DO.
--
-- Retencja bez zmian: wiersz zdjęcia najdłużej 32 dni (src/lib/server/system/visit-photos-retention.ts),
-- obiekt prywatny 30 dni (cykl życia zasobnika); wiersze zgód zostają jako ślad (jak 0025).
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (flaga wyłączona, wierszy zdjęć brak):
--   DROP TRIGGER visit_photos_consent_guard ON visit_photos; DROP TRIGGER gallery_photos_consent_guard
--   ON gallery_photos; DROP FUNCTION visit_photo_consent_guard(); funkcja client_consents_guard_update()
--   z 0027; DROP INDEX client_consents_photo_decision_uq, visit_photos_consent_token_uq; indeks
--   client_consents_active_uq z 0027; CHECK-i celu, źródła i źródła wycofania z 0025; DROP nowych
--   CHECK-ów i kolumn (tylko gdy nie ma wierszy zdjęć w rejestrze); cofnąć wpisy w
--   scripts/db-guard-triggers.ts. Wpis 0038 w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "client_consents" DROP CONSTRAINT "client_consents_purpose_valid";--> statement-breakpoint
ALTER TABLE "client_consents" DROP CONSTRAINT "client_consents_source_valid";--> statement-breakpoint
ALTER TABLE "client_consents" DROP CONSTRAINT "client_consents_withdrawn_source_valid";--> statement-breakpoint
DROP INDEX "client_consents_active_uq";--> statement-breakpoint
ALTER TABLE "client_consents" ADD COLUMN "visit_photo_id" uuid;--> statement-breakpoint
ALTER TABLE "client_consents" ADD COLUMN "photo_hash" text;--> statement-breakpoint
ALTER TABLE "client_consents" ADD COLUMN "decision" text DEFAULT 'udzielona' NOT NULL;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD COLUMN "consent_token_hash" text;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD COLUMN "consent_token_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_photo_decision_uq" ON "client_consents" USING btree ("visit_photo_id","purpose") WHERE "client_consents"."withdrawn_at" IS NULL AND "client_consents"."visit_photo_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "visit_photos_consent_token_uq" ON "visit_photos" USING btree ("consent_token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_active_uq" ON "client_consents" USING btree ("salon_id","client_id","purpose",coalesce("channel", ''),coalesce("contact_hash", '')) WHERE "client_consents"."withdrawn_at" IS NULL AND "client_consents"."confirmed_at" IS NOT NULL AND "client_consents"."visit_photo_id" IS NULL;--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_decision_valid" CHECK ("client_consents"."decision" IN ('udzielona', 'odmowa'));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_photo_shape" CHECK (("client_consents"."purpose" IN ('zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria')) = ("client_consents"."visit_photo_id" IS NOT NULL) AND ("client_consents"."visit_photo_id" IS NULL) = ("client_consents"."photo_hash" IS NULL) AND ("client_consents"."photo_hash" IS NULL OR "client_consents"."photo_hash" ~ '^[0-9a-f]{64}$'));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_refusal_photo_only" CHECK ("client_consents"."decision" = 'udzielona' OR "client_consents"."purpose" IN ('zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria'));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_photo_source" CHECK (("client_consents"."purpose" NOT IN ('zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria') AND "client_consents"."source" <> 'link_zdjecia') OR ("client_consents"."purpose" IN ('zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria') AND ("client_consents"."source" = 'link_zdjecia' OR ("client_consents"."source" = 'personel' AND "client_consents"."decision" = 'odmowa'))));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_photo_withdrawal_source" CHECK ("client_consents"."withdrawn_source" IS DISTINCT FROM 'link_zdjecia' OR "client_consents"."purpose" IN ('zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria'));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_photo_confirmed" CHECK ("client_consents"."purpose" NOT IN ('zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria') OR ("client_consents"."confirmed_at" IS NOT NULL AND "client_consents"."confirmed_at" = "client_consents"."granted_at"));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_purpose_valid" CHECK ("client_consents"."purpose" IN ('okienka', 'publikacja_zdjecia', 'zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria'));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_source_valid" CHECK ("client_consents"."source" IN ('rezerwacja', 'twoja_wizyta', 'personel', 'link_zdjecia'));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_withdrawn_source_valid" CHECK ("client_consents"."withdrawn_source" IS NULL OR "client_consents"."withdrawn_source" IN ('link', 'personel', 'usuniecie_klienta', 'link_zdjecia'));--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_consent_token_pair" CHECK (("visit_photos"."consent_token_hash" IS NULL) = ("visit_photos"."consent_token_expires_at" IS NULL) AND ("visit_photos"."consent_token_hash" IS NULL OR "visit_photos"."consent_token_hash" ~ '^[A-Za-z0-9_-]{43}$'));
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 2): wyzwalacz niezmienności dowodu z wierszami zdjęć.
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
     OR NEW.decision IS DISTINCT FROM OLD.decision THEN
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
-- Dopisane ręcznie (nagłówek, punkt 3): publikacja i galeria tylko z aktywną zgodą na to zdjęcie.
CREATE FUNCTION visit_photo_consent_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $guard$
DECLARE
  current_hash text;
BEGIN
  IF TG_TABLE_NAME = 'visit_photos' THEN
    IF NEW.status IN ('gotowy', 'udostepniony') AND NOT EXISTS (
      SELECT 1 FROM public.client_consents cc
      WHERE cc.salon_id = NEW.salon_id
        AND cc.visit_photo_id = NEW.id
        AND cc.photo_hash = NEW.content_hash
        AND cc.purpose = 'zdjecie_social'
        AND cc.decision = 'udzielona'
        AND cc.confirmed_at IS NOT NULL
        AND cc.withdrawn_at IS NULL
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC03', MESSAGE = 'visit_photos: publikacja wymaga aktywnej zgody klienta na to zdjęcie';
    END IF;
    RETURN NEW;
  END IF;

  -- gallery_photos
  IF TG_OP = 'UPDATE' AND NEW.visit_photo_id IS DISTINCT FROM OLD.visit_photo_id THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC03', MESSAGE = 'gallery_photos: powiązania ze zdjęciem wizyty nie można zmienić';
  END IF;
  -- Adres kopii we wpisie powiązanym niezmienny: zmiana zostawiłaby starą kopię publiczną bez wpisu,
  -- przez który wycofanie zgody i usunięcie karty ją znajdują (ciche pominięcie).
  IF TG_OP = 'UPDATE' AND OLD.visit_photo_id IS NOT NULL
     AND (NEW.after_photo_url IS DISTINCT FROM OLD.after_photo_url OR NEW.before_photo_url IS DISTINCT FROM OLD.before_photo_url) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC03', MESSAGE = 'gallery_photos: adresu kopii zdjęcia wizyty nie można zmienić';
  END IF;
  IF NEW.visit_photo_id IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT vp.content_hash INTO current_hash
  FROM public.visit_photos vp
  WHERE vp.id = NEW.visit_photo_id AND vp.salon_id = NEW.salon_id;
  IF current_hash IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.client_consents cc
    WHERE cc.salon_id = NEW.salon_id
      AND cc.visit_photo_id = NEW.visit_photo_id
      AND cc.photo_hash = current_hash
      AND cc.purpose = 'zdjecie_galeria'
      AND cc.decision = 'udzielona'
      AND cc.confirmed_at IS NOT NULL
      AND cc.withdrawn_at IS NULL
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC03', MESSAGE = 'gallery_photos: wpis ze zdjęcia wizyty wymaga aktywnej zgody klienta na galerię';
  END IF;
  -- Kopia publiczna tylko z folderu salonu (usuwa ją ścieżka zgód razem ze zdjęciem); bez zdjęcia „przed”.
  IF NEW.before_photo_url IS NOT NULL
     OR NEW.after_photo_url IS NULL
     -- Wzorzec zakotwiczony (^…$) z dokładnym prefiksem adresu, który buduje aplikacja; to samo wyrażenie
     -- generuje visitPhotoCopyUrlSqlExpression() w src/lib/visit-photos/public-copy-url.ts (test pilnuje zgodności).
     OR NEW.after_photo_url !~ ('^(/uploads/zdjecia-wizyt/' || NEW.salon_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|webp)|https://storage[.]googleapis[.]com/[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]/zdjecia-wizyt/' || NEW.salon_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|webp)|https://[a-z0-9]+[.]public[.]blob[.]vercel-storage[.]com/zdjecia-wizyt/' || NEW.salon_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-[A-Za-z0-9]{1,64})?[.](jpg|png|webp))$') THEN
    RAISE EXCEPTION USING ERRCODE = 'MHC03', MESSAGE = 'gallery_photos: wpis ze zdjęcia wizyty ma tylko kopię publiczną z folderu salonu';
  END IF;
  RETURN NEW;
END
$guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION visit_photo_consent_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER visit_photos_consent_guard BEFORE INSERT OR UPDATE ON visit_photos
  FOR EACH ROW EXECUTE FUNCTION visit_photo_consent_guard();
--> statement-breakpoint
CREATE TRIGGER gallery_photos_consent_guard BEFORE INSERT OR UPDATE ON gallery_photos
  FOR EACH ROW EXECUTE FUNCTION visit_photo_consent_guard();
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 4): wydanie i unieważnienie linku decyzji.
GRANT UPDATE (consent_token_hash, consent_token_expires_at) ON TABLE visit_photos TO myhelper_app;
--> statement-breakpoint
COMMENT ON COLUMN client_consents.visit_photo_id IS 'Zdjęcie wizyty, którego dotyczy decyzja (cele zdjecie_*); bez FK, dowód zostaje po usunięciu zdjęcia. Niezmienne.';
--> statement-breakpoint
COMMENT ON COLUMN client_consents.photo_hash IS 'SHA-256 (hex) bajtów zdjęcia z chwili decyzji; zgoda nie obejmuje innego ani podmienionego zdjęcia. Niezmienne.';
--> statement-breakpoint
COMMENT ON COLUMN client_consents.decision IS 'udzielona albo odmowa (odmowa tylko dla zgód na zdjęcie, nigdy nie jest aktywną zgodą). Niezmienne.';
--> statement-breakpoint
COMMENT ON COLUMN visit_photos.consent_token_hash IS 'Skrót SHA-256 (base64url) jednorazowego tokenu linku decyzji klienta; surowy token tylko w wiadomości do klienta. Decyzja albo unieważnienie zeruje.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: kolumny, funkcje, wyzwalacze i uprawnienia roli aplikacji.
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(ARRAY['visit_photo_id','photo_hash','decision']) AS c
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.client_consents'::regclass AND attname = c AND NOT attisdropped
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'client_consents bez kolumn: %', bad;
  END IF;
  SELECT string_agg(t, ', ') INTO bad
  FROM unnest(ARRAY['visit_photos.visit_photos_consent_guard','gallery_photos.gallery_photos_consent_guard']) AS t
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
    WHERE ns.nspname = 'public' AND c.relname || '.' || tg.tgname = t AND NOT tg.tgisinternal AND tg.tgenabled = 'O'
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'brak włączonych wyzwalaczy: %', bad;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname IN ('visit_photo_consent_guard', 'client_consents_guard_update')
      AND (p.prosecdef OR NOT coalesce(p.proconfig @> ARRAY['search_path=pg_catalog'], false))
  ) THEN
    RAISE EXCEPTION 'funkcja wyzwalacza zgód na zdjęcie nie jest SECURITY INVOKER z search_path = pg_catalog';
  END IF;
  IF has_function_privilege('public', 'public.visit_photo_consent_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION 'visit_photo_consent_guard() wykonywalna przez PUBLIC';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.visit_photos'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN ('status', 'caption', 'caption_source', 'shared_at', 'adult_confirmed_by', 'adult_confirmed_at',
                            'health_confirmed_by', 'health_confirmed_at', 'consent_token_hash', 'consent_token_expires_at')
      AND has_column_privilege(r, 'public.visit_photos', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza stanu visit_photos: %', r, bad;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.client_consents'::regclass AND a.attname IN ('visit_photo_id', 'photo_hash', 'decision')
      AND has_column_privilege(r, 'public.client_consents', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE niezmiennych kolumn client_consents: %', r, bad;
    END IF;
  END LOOP;
  IF NOT has_column_privilege('myhelper_app', 'public.visit_photos', 'consent_token_hash', 'UPDATE')
     OR NOT has_column_privilege('myhelper_app', 'public.visit_photos', 'consent_token_expires_at', 'UPDATE') THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn linku decyzji visit_photos';
  END IF;
END
$$;
