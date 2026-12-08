-- Odtworzenie kopii bazy ze zdjęciami wizyt (dług po #802, Ethan).
--
-- Wyzwalacze visit_photos_consent_guard i gallery_photos_consent_guard (wspólna funkcja
-- visit_photo_consent_guard, kod MHC03, migracja 0038) przy INSERT czytają client_consents
-- i visit_photos: zdjęcie gotowe albo udostępnione wymaga aktywnej zgody zdjecie_social, wpis
-- galerii ze zdjęcia wizyty aktywnej zgody zdjecie_galeria i wiersza zdjęcia. Przy logicznym
-- odtworzeniu kopii (pg_restore --data-only, np. wycofanie przełączenia:
-- infra/db/cutover/copy-neon-to-cloudsql.sh) wynik zależy więc od kolejności tabel w strumieniu:
-- zdjęcie wstawione przed swoją zgodą kończy się MHC03 i wycofaniem całej transakcji.
-- session_replication_role = replica i --disable-triggers odrzucone: wyłączają też wyzwalacze
-- kluczy obcych.
--
-- Pozostałe wyzwalacze na tabelach zdjęć wizyt sprawdzone: 0036 i 0040 nie dodają wyzwalaczy
-- (0040 zmienia tylko client_consents_guard_update, wyjątek z 0042), visit_photo_audit_events_guard
-- ma wyjątek od 0041 (MHA01).
--
-- Zmiany (wzór z 0041 i 0042):
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). CREATE OR REPLACE FUNCTION nie zmienia
--    tabel; blokady tylko na czas komentarzy.
-- 2. visit_photo_consent_guard() (treść z 0038): INSERT roli, która jest właścicielem tabeli
--    wyzwalacza albo członkiem jego roli (pg_class.relowner, pg_has_role MEMBER), przechodzi bez
--    reguł zapisu (MHC03). Reguły UPDATE (stan gotowy i udostępniony tylko ze zgodą, powiązanie
--    wpisu galerii i adres kopii niezmienne) bez zmian, dla każdej roli.
--    Granica egzekwowana przez bazę to rola aplikacji (ścieżki salonu przez forSalon, myhelper_app):
--    nadal wstawia zdjęcie gotowe albo udostępnione i wpis galerii ze zdjęcia wizyty tylko z
--    aktywną zgodą (MHC03). Wszystkie zapisy visit_photos i gallery_photos w aplikacji idą dziś
--    przez forSalon. Proces aplikacji łączy się jednak jako właściciel tabel (login myhelper_svc,
--    w tym pula systemowa i migracje), więc zapis tym połączeniem bez SET ROLE ominąłby regułę
--    przy INSERT; ten login i tak może wyłączyć wyzwalacz, więc wyjątek nie daje mu nic nowego.
--    Sprawdzamy członkostwo w roli właściciela, nie brak członkostwa w myhelper_app: myhelper_svc
--    jest członkiem myhelper_app, ale nie odwrotnie. Każde użycie wyjątku poza odtwarzaniem kopii
--    to decyzja Ethana albo Darka (do rozdzielenia loginu aplikacji od właściciela tabel, plan z PR #623).
-- 3. COMMENT ON TABLE visit_photos (treść z 0036) i gallery_photos z wyjątkiem; kontrola w tej
--    samej transakcji (DO): oba wyzwalacze włączone, funkcja SECURITY INVOKER z search_path
--    pg_catalog, z kodem MHC03 i regułą właściciela, bez EXECUTE dla PUBLIC, myhelper_app
--    i myhelper_app_login poza rolą właściciela obu tabel.
--
-- Bez zmian schematu (snapshot 0045 = 0044) i bez nowych uprawnień.
--
-- ROLLBACK: CREATE OR REPLACE FUNCTION visit_photo_consent_guard() z 0038; COMMENT ON TABLE
--   visit_photos z 0036, COMMENT ON TABLE gallery_photos IS NULL. Wpis 0045 w
--   drizzle.__drizzle_migrations zostaje. Po rollbacku odtworzenie kopii ze zdjęciem
--   udostępnionym albo wpisem galerii ze zdjęcia wizyty znów zależy od kolejności tabel.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 2): zdjęcie i wpis galerii w stanie ze źródła tylko dla właściciela tabeli.
CREATE OR REPLACE FUNCTION visit_photo_consent_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $guard$
DECLARE
  current_hash text;
BEGIN
  -- 0045: właściciel tabeli (albo jego członek) odtwarza kopię: zdjęcie gotowe albo udostępnione
  -- i wpis galerii ze zdjęcia wizyty wchodzą w stanie ze źródła, niezależnie od kolejności tabel
  -- w strumieniu pg_restore. Rola aplikacji przechodzi przez wszystkie reguły niżej (MHC03).
  -- Reguły UPDATE obowiązują każdą rolę. SECURITY INVOKER: current_user to rola, która wstawia;
  -- TG_RELID to tabela wyzwalacza (visit_photos albo gallery_photos), każda z własnym właścicielem.
  IF TG_OP = 'INSERT'
     AND pg_catalog.pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), 'MEMBER') THEN
    RETURN NEW;
  END IF;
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
COMMENT ON TABLE visit_photos IS 'Zdjęcia pracy z wizyt salonu : nazwa obiektu w prywatnym zasobniku (bez adresu), skrót SHA-256 bajtów po usunięciu metadanych, powiązanie z wizytą i kartą (NO ACTION: najpierw usunięcie zdjęcia) oraz z pracownikiem i usługą (SET NULL), deklaracje personelu (konto bez FK i czas), stan, podpis. Wizerunek klientki: przed zgodą widzi go wyłącznie personel salonu przez trasę serwera. Rola aplikacji: SELECT, INSERT, DELETE i UPDATE tylko kolumn stanu. Retencja: oryginał do 30 dni (cykl życia zasobnika), odmowa, wycofanie zgody, usunięcie wizyty albo karty usuwa wiersz i obiekt od razu; razem z salonem (ON DELETE CASCADE + procedura usuwania salonu). Od 0038 stan gotowy i udostepniony tylko z aktywną zgodą zdjecie_social na to zdjęcie i ten skrót bajtów (wyzwalacz visit_photos_consent_guard, MHC03). Wyjątek (0045): właściciel tabel albo członek jego roli (login myhelper_svc) przy odtwarzaniu kopii (pg_restore --data-only) wstawia zdjęcie w stanie ze źródła bez reguł zapisu wyzwalacza (MHC03); reguły zmiany wiersza (UPDATE) obowiązują każdą rolę; rola aplikacji (ścieżki salonu, myhelper_app) nie ma tego wyjątku.';
--> statement-breakpoint
COMMENT ON TABLE gallery_photos IS 'Galeria prac salonu (zdjęcia przed i po, opis, pracownik, usługa). Wpis ze zdjęcia wizyty (visit_photo_id, 0038) tylko z aktywną zgodą zdjecie_galeria na to zdjęcie, bez zdjęcia przed i z kopią publiczną z folderu zdjecia-wizyt salonu; powiązanie i adres kopii we wpisie powiązanym niezmienne (wyzwalacz gallery_photos_consent_guard, MHC03). Wyjątek (0045): właściciel tabel albo członek jego roli (login myhelper_svc) przy odtwarzaniu kopii (pg_restore --data-only) wstawia wpis ze zdjęcia wizyty w stanie ze źródła bez reguł zapisu wyzwalacza (MHC03); reguły zmiany wiersza (UPDATE) obowiązują każdą rolę; rola aplikacji (ścieżki salonu, myhelper_app) nie ma tego wyjątku.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji (nagłówek, punkt 3).
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  SELECT string_agg(x.t, ', ') INTO bad
  FROM (VALUES ('public.visit_photos', 'visit_photos_consent_guard'),
               ('public.gallery_photos', 'gallery_photos_consent_guard')) AS x(rel, t)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger tg WHERE tg.tgrelid = x.rel::regclass AND tg.tgname = x.t AND tg.tgenabled = 'O'
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'bez włączonego wyzwalacza: %', bad;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname = 'visit_photo_consent_guard' AND NOT p.prosecdef
      AND coalesce(p.proconfig @> ARRAY['search_path=pg_catalog'], false)
      AND p.prosrc LIKE '%MHC03%'
      AND p.prosrc LIKE '%IF TG_OP = ''INSERT''%pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), ''MEMBER'')%'
  ) THEN
    RAISE EXCEPTION 'visit_photo_consent_guard() bez SECURITY INVOKER, search_path, MHC03 albo reguły właściciela tabeli przy INSERT';
  END IF;
  IF has_function_privilege('public', 'public.visit_photo_consent_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION 'visit_photo_consent_guard() wykonywalna przez PUBLIC';
  END IF;
  -- Wyjątek tylko dla właściciela tabeli: rola aplikacji i jej login poza rolą właściciela.
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(t, ', ') INTO bad
    FROM unnest(ARRAY['public.visit_photos', 'public.gallery_photos']) AS t
    WHERE pg_has_role(r, (SELECT relowner FROM pg_class WHERE oid = t::regclass), 'MEMBER');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% jest członkiem roli właściciela tabel: %', r, bad;
    END IF;
  END LOOP;
END
$$;
