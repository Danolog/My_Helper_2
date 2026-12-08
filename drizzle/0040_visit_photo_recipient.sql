-- Adres odbiorcy linku decyzji o zdjęciu wizyty i konto personelu, które link wydało, w trwałym
-- zapisie (SEC-A4b-1, warunki przed włączeniem flagi VISIT_PHOTOS_ENABLED z recenzji PR #792).
-- Flaga zostaje wyłączona; wycofanie zgody działa jak dotąd.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0040):
--   visit_photos.client_email_hash — skrót SHA-256 (base64url, bez klucza; ta sama konwencja co
--     client_consents.contact_hash, src/lib/consents/contact.ts) adresu e-mail karty z chwili
--     wstawienia zdjęcia. Aplikacja liczy go w transakcji INSERT zdjęcia. Link decyzji powstaje
--     tylko, gdy bieżący adres karty daje ten sam skrót; inny adres albo brak skrótu (karta bez
--     adresu przy zdjęciu, zdjęcie sprzed 0040) → link nie powstaje (409). Zmiana adresu PO
--     zdjęciu nie przekieruje więc linku. Rola aplikacji nie ma UPDATE tej kolumny.
--     CHECK visit_photos_client_email_hash_format (kształt).
--   visit_photos.consent_link_issued_by + consent_link_attested_at — konto personelu, które wydało
--     bieżący link, i czas (z bazy) jego oświadczenia „adres e-mail na karcie podała klientka i link
--     trafi do niej”; parą (visit_photos_consent_link_issuer_pair). Ponowne wydanie nadpisuje oba
--     razem z tokenem: ważny jest zawsze tylko token z ostatniego wydania.
--   client_consents.link_issued_by + link_attested_at — kopia obu pól z wiersza zdjęcia w chwili
--     decyzji klientki; parą i tylko przy źródle link_zdjecia (client_consents_link_issuer_pair,
--     client_consents_link_issuer_scope). Bez FK (jak recorded_by): dowód zostaje po usunięciu konta
--     i po usunięciu zdjęcia (zdjęcie żyje najwyżej 32 dni, zgoda dłużej).
--   client_consents_channel_by_purpose — poluzowany WYŁĄCZNIE dla celów zdjęcia ze źródłem
--     link_zdjecia i kanałem email: decyzja z linku ma kanał email i contact_hash = skrót adresu,
--     na który poszedł link (art. 7 ust. 1 i art. 5 ust. 2 RODO: dowód przez cały czas trwania
--     zgody, a nie przez retencję logów; skrót bez klucza, więc rotacja BETTER_AUTH_SECRET go
--     nie unieważnia). Odmowa personelu i pozostałe cele bez zmian.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). Blokady ACCESS EXCLUSIVE na
--    client_consents i visit_photos na czas dodania kolumn i sprawdzenia CHECK-ów; bez blokady
--    w 5 s błąd 55P03 i nic się nie zmienia (ponowienie = ponowne uruchomienie). Nowe kolumny są
--    puste, istniejące wiersze spełniają nowe CHECK-i bez przepisywania danych.
-- 2. client_consents_guard_update() (CREATE OR REPLACE; treść z 0038 plus dwie zmiany):
--    a) INSERT decyzji z linku zdjęcia (cel zdjęcia, źródło link_zdjecia): kanał email,
--       contact_hash = visit_photos.client_email_hash (niepusty), link_issued_by
--       i link_attested_at = pola bieżącego wydania linku z wiersza zdjęcia (niepuste) → inaczej
--       MHC01. Wiersze sprzed 0040 nie są sprawdzane (wyzwalacz działa przy zapisie);
--    b) link_issued_by i link_attested_at należą do niezmiennej treści dowodu.
--    Funkcja nadal SECURITY INVOKER z search_path = pg_catalog, bez zapisu innych tabel.
-- 3. GRANT UPDATE (consent_link_issued_by, consent_link_attested_at) ON visit_photos dla roli
--    aplikacji (wydanie linku). client_email_hash bez UPDATE; nowe kolumny client_consents bez
--    UPDATE (INSERT i SELECT z 0025 wystarczą). Kontrola w bloku DO na końcu.
-- RLS bez zmian (obie tabele mają tenant_isolation z 0025 i 0036).
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (flaga wyłączona):
--   funkcja client_consents_guard_update() z 0038; REVOKE UPDATE (consent_link_issued_by,
--   consent_link_attested_at) ON visit_photos FROM myhelper_app; DROP CONSTRAINT nowych CHECK-ów;
--   client_consents_channel_by_purpose z 0025 (tylko gdy nie ma wierszy zdjęć z kanałem email,
--   czyli przed pierwszą decyzją z linku — potem ich usunięcie niszczy dowód zgody); DROP nowych
--   kolumn. Wpis 0040 w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "client_consents" DROP CONSTRAINT "client_consents_channel_by_purpose";--> statement-breakpoint
ALTER TABLE "client_consents" ADD COLUMN "link_issued_by" text;--> statement-breakpoint
ALTER TABLE "client_consents" ADD COLUMN "link_attested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD COLUMN "client_email_hash" text;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD COLUMN "consent_link_issued_by" text;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD COLUMN "consent_link_attested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_link_issuer_pair" CHECK (("client_consents"."link_issued_by" IS NULL) = ("client_consents"."link_attested_at" IS NULL) AND ("client_consents"."link_issued_by" IS NULL OR length("client_consents"."link_issued_by") > 0));--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_link_issuer_scope" CHECK ("client_consents"."link_issued_by" IS NULL OR "client_consents"."source" = 'link_zdjecia');--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_channel_by_purpose" CHECK ((("client_consents"."purpose" IN ('okienka')) = ("client_consents"."channel" IS NOT NULL)) OR ("client_consents"."purpose" IN ('zdjecie_karta', 'zdjecie_social', 'zdjecie_galeria') AND "client_consents"."source" = 'link_zdjecia' AND "client_consents"."channel" = 'email'));--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_client_email_hash_format" CHECK ("visit_photos"."client_email_hash" IS NULL OR "visit_photos"."client_email_hash" ~ '^[A-Za-z0-9_-]{43}$');--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_consent_link_issuer_pair" CHECK (("visit_photos"."consent_link_issued_by" IS NULL) = ("visit_photos"."consent_link_attested_at" IS NULL) AND ("visit_photos"."consent_link_issued_by" IS NULL OR length("visit_photos"."consent_link_issued_by") > 0));

--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 2): dowód odbiorcy i wydającego w decyzji z linku zdjęcia.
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
    -- Odmowa zapisana przez personel (source personel) nie ma tych pól (CHECK-i z 0040).
    IF NEW.visit_photo_id IS NOT NULL AND NEW.source = 'link_zdjecia' AND NOT EXISTS (
      SELECT 1 FROM public.visit_photos vp
      WHERE vp.id = NEW.visit_photo_id
        AND NEW.channel = 'email'
        AND vp.client_email_hash IS NOT NULL
        AND vp.client_email_hash = NEW.contact_hash
        AND vp.consent_link_issued_by IS NOT NULL
        AND vp.consent_link_issued_by = NEW.link_issued_by
        AND vp.consent_link_attested_at = NEW.link_attested_at
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHC01', MESSAGE = 'client_consents: decyzja z linku zdjęcia wymaga adresu odbiorcy i oświadczenia personelu z wydania linku';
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
     OR NEW.link_attested_at IS DISTINCT FROM OLD.link_attested_at THEN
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
-- Dopisane ręcznie (nagłówek, punkt 3): wydanie linku zapisuje konto i czas oświadczenia personelu.
GRANT UPDATE (consent_link_issued_by, consent_link_attested_at) ON TABLE visit_photos TO myhelper_app;
--> statement-breakpoint
COMMENT ON COLUMN visit_photos.client_email_hash IS 'Skrót SHA-256 (base64url, bez klucza) adresu e-mail karty z chwili wstawienia zdjęcia. Link decyzji powstaje tylko, gdy bieżący adres karty daje ten sam skrót. Rola aplikacji bez UPDATE.';
--> statement-breakpoint
COMMENT ON COLUMN visit_photos.consent_link_issued_by IS 'Konto personelu, które wydało bieżący link decyzji i oświadczyło, że adres e-mail na karcie podała klientka (bez FK). Parą z consent_link_attested_at.';
--> statement-breakpoint
COMMENT ON COLUMN visit_photos.consent_link_attested_at IS 'Czas (z bazy) oświadczenia personelu przy wydaniu bieżącego linku decyzji.';
--> statement-breakpoint
COMMENT ON COLUMN client_consents.link_issued_by IS 'Decyzja z linku zdjęcia: konto personelu, które wydało link i oświadczyło, że adres podała klientka (kopia z wiersza zdjęcia, bez FK). Niezmienne.';
--> statement-breakpoint
COMMENT ON COLUMN client_consents.link_attested_at IS 'Decyzja z linku zdjęcia: czas oświadczenia personelu przy wydaniu linku (kopia z wiersza zdjęcia). Niezmienne.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: kolumny, CHECK-i, wyzwalacz i uprawnienia roli aplikacji.
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(ARRAY['visit_photos.client_email_hash','visit_photos.consent_link_issued_by','visit_photos.consent_link_attested_at',
                    'client_consents.link_issued_by','client_consents.link_attested_at']) AS c
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = ('public.' || split_part(c, '.', 1))::regclass AND attname = split_part(c, '.', 2) AND NOT attisdropped
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'brak kolumn: %', bad;
  END IF;
  SELECT string_agg(n, ', ') INTO bad
  FROM unnest(ARRAY['client_consents_channel_by_purpose','client_consents_link_issuer_pair','client_consents_link_issuer_scope',
                    'visit_photos_client_email_hash_format','visit_photos_consent_link_issuer_pair']) AS n
  WHERE NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = n AND contype = 'c' AND convalidated);
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'brak sprawdzonych CHECK-ów: %', bad;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger tg
    WHERE tg.tgrelid = 'public.client_consents'::regclass AND tg.tgname = 'client_consents_guard_update' AND tg.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'client_consents bez włączonego wyzwalacza client_consents_guard_update';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname = 'client_consents_guard_update'
      AND (p.prosecdef OR NOT coalesce(p.proconfig @> ARRAY['search_path=pg_catalog'], false))
  ) THEN
    RAISE EXCEPTION 'client_consents_guard_update() nie jest SECURITY INVOKER z search_path = pg_catalog';
  END IF;
  IF NOT has_column_privilege('myhelper_app', 'public.visit_photos', 'consent_link_issued_by', 'UPDATE')
     OR NOT has_column_privilege('myhelper_app', 'public.visit_photos', 'consent_link_attested_at', 'UPDATE') THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn wydania linku visit_photos';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.visit_photos'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN ('status', 'caption', 'caption_source', 'shared_at', 'adult_confirmed_by', 'adult_confirmed_at',
                            'health_confirmed_by', 'health_confirmed_at', 'consent_token_hash', 'consent_token_expires_at',
                            'consent_link_issued_by', 'consent_link_attested_at')
      AND has_column_privilege(r, 'public.visit_photos', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza stanu visit_photos: %', r, bad;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.client_consents'::regclass AND a.attname IN ('link_issued_by', 'link_attested_at', 'channel', 'contact_hash')
      AND has_column_privilege(r, 'public.client_consents', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE niezmiennych kolumn client_consents: %', r, bad;
    END IF;
  END LOOP;
END
$$;
