-- Rejestr zgód: zgoda związana z kontaktem, na który ją dano (warunek W2 przed włączeniem
-- CONSENT_REGISTRY). Wiersz zgody wskazywał tylko kartę, a numer brał się z karty w chwili
-- wysyłki: zmiana numeru na karcie „przenosiła” aktywną zgodę na numer, którego właściciel się
-- nie zgadzał (art. 398 PKE). Teraz wiersz niesie skrót kontaktu z chwili zgody, a wysyłka
-- sprawdza zgodność z kartą (src/lib/consents/contact.ts, isConsentSendableToCard w registry.ts).
--
-- Ze schematu (src/lib/schema.ts, snapshot 0027 w drizzle/meta):
--   contact_hash — SHA-256 (base64url, 43 znaki) znormalizowanego kontaktu: E.164 dla SMS,
--          e-mail małymi literami. CHECK client_consents_contact_hash_format (kształt) i
--          client_consents_contact_hash_scope (tylko przy zgodzie z kanałem i przy karcie),
--   client_consents_active_uq — jedna aktywna potwierdzona zgoda na (salon, klient, cel, kanał,
--          kontakt): zgoda na nowy numer po zmianie numeru na karcie to nowy wiersz obok starej.
--
-- Istniejące wiersze: kolumna NULL, bez uzupełniania z karty. Uzupełnienie z karty wpisałoby
-- do dowodu numer, który karta ma dziś, a nie ten, na który dano zgodę — czyli dokładnie to, czego
-- nie wiemy. Wiersz bez skrótu nie uprawnia do wysyłki (consentContactMatchesCard = false), więc
-- taki klient musi dać zgodę ponownie. Na produkcji tabela jest pusta (flaga wyłączona), więc
-- w praktyce nic nie traci ważności. Nowe wiersze z kanałem bez skrótu odrzuca wyzwalacz.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): DROP INDEX, ADD COLUMN i ADD CONSTRAINT
--    biorą ACCESS EXCLUSIVE na client_consents. Jeśli blokady nie da się wziąć w 5 s, migracja
--    kończy się błędem 55P03 i nic się nie zmienia. Ponowienie = ponowne uruchomienie migracji.
--    ADD CONSTRAINT sprawdza istniejące wiersze: same NULL-e, więc przechodzi.
-- 2. client_consents_guard_update (CREATE OR REPLACE: właściciel, REVOKE i wyzwalacz zostają):
--    - INSERT: zgoda z kanałem bez contact_hash → MHC01;
--    - UPDATE: contact_hash niezmienny (MHC01), z jednym wyjątkiem: gdy client_id zmienia się na
--      NULL (akcja klucza obcego po usunięciu karty), wyzwalacz sam zeruje contact_hash. Wiersz
--      bez karty nie wskazuje osoby (skrót numeru da się odwrócić). Rola aplikacji nie dostaje
--      UPDATE tej kolumny;
--    - search_path = pg_catalog (uwaga CTO do 0025: funkcje nie używają niczego z public).
--    client_consents_guard_delete: tylko węższy search_path, treść bez zmian.
-- 3. Kontrola w tej samej transakcji: kolumna istnieje, rola aplikacji nie ma UPDATE na
--    contact_hash, wyzwalacze włączone.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (traci się powiązanie dowodów z kontaktem):
--   przywrócić client_consents_guard_update z 0025 (CREATE OR REPLACE), DROP INDEX
--   client_consents_active_uq i utworzyć go jak w 0025, ALTER TABLE client_consents DROP COLUMN
--   contact_hash (CHECK-i znikną z kolumną); wpis w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
DROP INDEX "client_consents_active_uq";--> statement-breakpoint
ALTER TABLE "client_consents" ADD COLUMN "contact_hash" text;--> statement-breakpoint
CREATE UNIQUE INDEX "client_consents_active_uq" ON "client_consents" USING btree ("salon_id","client_id","purpose",coalesce("channel", ''),coalesce("contact_hash", '')) WHERE "client_consents"."withdrawn_at" IS NULL AND "client_consents"."confirmed_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_contact_hash_format" CHECK ("client_consents"."contact_hash" IS NULL OR "client_consents"."contact_hash" ~ '^[A-Za-z0-9_-]{43}$');--> statement-breakpoint
ALTER TABLE "client_consents" ADD CONSTRAINT "client_consents_contact_hash_scope" CHECK ("client_consents"."contact_hash" IS NULL OR ("client_consents"."channel" IS NOT NULL AND "client_consents"."client_id" IS NOT NULL));
--> statement-breakpoint
-- Dopisane ręcznie: wyzwalacz niezmienności z obsługą skrótu kontaktu (opis w nagłówku, punkt 2).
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
ALTER FUNCTION client_consents_guard_delete() SET search_path = pg_catalog;
--> statement-breakpoint
COMMENT ON COLUMN client_consents.contact_hash IS 'Skrót SHA-256 (base64url) znormalizowanego kontaktu z chwili zgody: E.164 dla SMS, e-mail małymi literami. Niezmienny; NULL dla celu bez kanału, dla wierszy sprzed 0027 (nie uprawniają do wysyłki) i po usunięciu karty (zeruje wyzwalacz). Wysyłka porównuje go ze skrótem obecnego kontaktu karty.';
--> statement-breakpoint
DO $$
DECLARE
  r text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = 'public.client_consents'::regclass AND attname = 'contact_hash' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'client_consents bez kolumny contact_hash';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    IF has_column_privilege(r, 'public.client_consents', 'contact_hash', 'UPDATE') THEN
      RAISE EXCEPTION '% ma UPDATE kolumny contact_hash client_consents', r;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger tg
      WHERE tg.tgrelid = 'public.client_consents'::regclass AND tg.tgenabled = 'O'
        AND tg.tgname IN ('client_consents_guard_update', 'client_consents_guard_delete')) <> 2 THEN
    RAISE EXCEPTION 'client_consents bez włączonych wyzwalaczy niezmienności';
  END IF;
END
$$;
