-- Bony podarunkowe, część 1b-i: gwarancje bazy przed pierwszym bonem (bez sprzedaży publicznej).
-- Warunki twarde z recenzji PR #736 (Ethan pkt 1 i część 2 „Przejścia stanów”, Ryan pkt 1–4).
-- Tabele bonów są na produkcji puste (1a nie zapisuje do vouchers ani voucher_redemptions), więc
-- zmiana kluczy i nowa kolumna NOT NULL nie przepisują danych.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0031):
--   voucher_definitions — UNIQUE (id, salon_id) jako cel złożonego klucza z vouchers;
--   vouchers — klucz (definition_id, salon_id) → voucher_definitions (id, salon_id) zamiast
--          zwykłego klucza po definition_id: definicja innego salonu → 23503. Akcja ON DELETE
--          SET NULL (definition_id) z listą kolumn (PG 15+, dopisane ręcznie: Drizzle generuje SET
--          NULL obu kolumn, co przy salon_id NOT NULL kończyłoby usunięcie definicji błędem);
--          nowa kolumna validity_months 12..60: ważność z definicji z chwili sprzedaży, liczona od
--          oznaczenia wpłaty (późniejsza edycja albo usunięcie definicji jej nie zmienia);
--   voucher_redemptions — klucz (appointment_id, salon_id) → appointments (id, salon_id)
--          (indeks appointments_id_salon_id_uidx jest od 0014) zamiast zwykłego klucza po
--          appointment_id: wizyta innego salonu → 23503; ON DELETE SET NULL (appointment_id),
--          dopisane ręcznie jak wyżej: wykorzystanie zostaje w historii bonu bez wizyty;
--   voucher_events — ślad audytowy bonu: rodzaj zdarzenia ('issued' | 'payment_marked' |
--          'validity_extended' | 'vat_kind_corrected' | 'cancelled'), poprzednia i nowa wartość
--          (stan, data ważności albo rodzaj pod VAT; nigdy dane kupującej), kto (actor_kind
--          'staff' z actor_user_id, 'buyer' albo 'system'), kiedy (created_at); CHECK kształtu
--          wartości dla każdego rodzaju; klucz (voucher_id, salon_id) → vouchers (id, salon_id)
--          ON DELETE CASCADE; FK salon_id → salons ON DELETE cascade.
--   service_id bonu i definicji zostaje zwykłym kluczem: services nie ma UNIQUE (id, salon_id),
--   a dodanie go zablokowałoby tabelę z danymi. Usługę sprawdza aplikacja (isActiveSalonService
--   w tej samej transakcji forSalon co INSERT, src/lib/server/vouchers.ts; test pg).
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): klucze biorą SHARE ROW EXCLUSIVE na
--    appointments, salons, vouchers i voucher_definitions. Jeśli blokady nie da się wziąć w 5 s,
--    migracja kończy się błędem 55P03 i nic się nie zmienia. Ponowienie = ponowne uruchomienie.
-- 2. RLS salonu na voucher_events (tenant_isolation, kształt jak 0030) i uprawnienia roli
--    aplikacji: voucher_events SELECT, INSERT (tylko dopisywanie); vouchers dodatkowo UPDATE
--    kolumn buyer_name, buyer_email, recipient_name, dedication (poprawka danych i anonimizacja,
--    art. 16 i 17 RODO) oraz vat_kind (korekta rodzaju, tylko ze zdarzeniem: punkt 3).
--    Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. Wyzwalacze (dla każdej roli, także właściciela tabeli; funkcje SECURITY INVOKER, tylko
--    RAISE, bez zapisu do innych tabel; lista w scripts/db-guard-triggers.ts):
--    vouchers_guard (BEFORE INSERT OR UPDATE ON vouchers):
--      INSERT — tylko bon oczekujący na wpłatę: status 'pending_payment', bez oznaczenia wpłaty
--        i bez daty ważności, saldo = wartość początkowa (MHV01). Opłacony bon powstaje wyłącznie
--        przez oznaczenie wpłaty, więc zawsze ze zdarzeniem;
--      oznaczenie wpłaty raz: ustawione nie zmienia się (MHV02); ustawiane tylko na bonie
--        'pending_payment' razem z przejściem na 'active', z czasem transakcji (now()) i datą
--        ważności co najmniej oznaczenie + validity_months (MHV02);
--      valid_until tylko na później; pierwszy raz wyłącznie z oznaczeniem wpłaty (MHV03);
--      przejścia stanów (MHV04): pending_payment → active (z oznaczeniem wpłaty) | cancelled;
--        active → used | cancelled | expired (gdy valid_until <= now()); expired → active (tylko
--        z przedłużeniem ważności poza now()); used i cancelled są końcowe;
--      korekta vat_kind tylko ze zdarzeniem 'vat_kind_corrected' tej samej transakcji
--        (ten sam bon, stara i nowa wartość, created_at = now()), zapisanym przed UPDATE (MHV05).
--    voucher_events_guard (BEFORE INSERT OR UPDATE OR DELETE ON voucher_events):
--      INSERT — created_at = czas transakcji (MHV06): zdarzenia nie da się antydatować;
--      UPDATE — zawsze odmowa (MHV07); DELETE — tylko kaskadą (pg_trigger_depth() > 1) albo
--        w transakcji procedury usuwania salonu lub danych testowych (mh.delete_salon_tx /
--        mh.cleanup_tx = 'on'), jak client_consents_guard_delete (MHV07).
-- 4. COMMENT ON TABLE vouchers z okresem przechowywania danych kupującej i obdarowanej (Ryan
--    pkt 1; ocena prawna 3.2) i COMMENT ON TABLE voucher_events.
--
-- Retencja: wiersze bonu i zdarzeń razem z salonem (ON DELETE CASCADE + procedura usuwania
-- salonu). Dane kupującej i obdarowanej: anonimizacja po 5 latach od końca roku, w którym bon
-- wygasł albo został wykorzystany (do potwierdzenia z doradcą); mechanizm w części 2.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (traci się ślad audytowy bonów):
--   DROP TRIGGER vouchers_guard ON vouchers; DROP FUNCTION vouchers_guard();
--   DROP TABLE voucher_events; DROP FUNCTION voucher_events_guard();
--   REVOKE UPDATE (buyer_name, buyer_email, recipient_name, dedication, vat_kind) ON vouchers FROM myhelper_app;
--   klucze: DROP CONSTRAINT vouchers_definition_salon_fk, voucher_redemptions_appointment_salon_fk,
--   voucher_definitions_id_salon_uq i odtworzenie kluczy z 0030; DROP COLUMN vouchers.validity_months.
--   (wpis 0031 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem cofnąć wpisy voucher_events
--   w scripts/delete-one-salon-sql.ts, scripts/cleanup-test-data-sql.ts, scripts/db-guard-triggers.ts
--   i wygenerować pliki SQL).
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "voucher_definitions" ADD CONSTRAINT "voucher_definitions_id_salon_uq" UNIQUE("id","salon_id");--> statement-breakpoint
ALTER TABLE "vouchers" DROP CONSTRAINT "vouchers_definition_id_voucher_definitions_id_fk";--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_definition_salon_fk" FOREIGN KEY ("definition_id","salon_id") REFERENCES "public"."voucher_definitions"("id","salon_id") ON DELETE SET NULL ("definition_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_redemptions" DROP CONSTRAINT "voucher_redemptions_appointment_id_appointments_id_fk";--> statement-breakpoint
ALTER TABLE "voucher_redemptions" ADD CONSTRAINT "voucher_redemptions_appointment_salon_fk" FOREIGN KEY ("appointment_id","salon_id") REFERENCES "public"."appointments"("id","salon_id") ON DELETE SET NULL ("appointment_id") ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vouchers" ADD COLUMN "validity_months" integer NOT NULL;--> statement-breakpoint
ALTER TABLE "vouchers" ADD CONSTRAINT "vouchers_validity_range" CHECK ("vouchers"."validity_months" BETWEEN 12 AND 60);--> statement-breakpoint
CREATE TABLE "voucher_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"voucher_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"previous_value" text,
	"new_value" text,
	"actor_kind" text NOT NULL,
	"actor_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_events_kind_valid" CHECK ("voucher_events"."kind" IN ('issued', 'payment_marked', 'validity_extended', 'vat_kind_corrected', 'cancelled')),
	CONSTRAINT "voucher_events_actor_kind_valid" CHECK ("voucher_events"."actor_kind" IN ('staff', 'buyer', 'system')),
	CONSTRAINT "voucher_events_actor_user" CHECK (("voucher_events"."actor_kind" = 'staff') = ("voucher_events"."actor_user_id" IS NOT NULL AND length("voucher_events"."actor_user_id") > 0)),
	CONSTRAINT "voucher_events_values_length" CHECK (("voucher_events"."previous_value" IS NULL OR length("voucher_events"."previous_value") BETWEEN 1 AND 64) AND ("voucher_events"."new_value" IS NULL OR length("voucher_events"."new_value") BETWEEN 1 AND 64)),
	CONSTRAINT "voucher_events_shape" CHECK (("voucher_events"."kind" = 'issued' AND "voucher_events"."previous_value" IS NULL AND "voucher_events"."new_value" = 'pending_payment')
        OR ("voucher_events"."kind" = 'payment_marked' AND "voucher_events"."actor_kind" = 'staff' AND "voucher_events"."previous_value" = 'pending_payment' AND "voucher_events"."new_value" IS NOT NULL)
        OR ("voucher_events"."kind" = 'validity_extended' AND "voucher_events"."actor_kind" = 'staff' AND "voucher_events"."previous_value" IS NOT NULL AND "voucher_events"."new_value" IS NOT NULL)
        OR ("voucher_events"."kind" = 'vat_kind_corrected' AND "voucher_events"."actor_kind" = 'staff' AND "voucher_events"."previous_value" IN ('single_purpose', 'multi_purpose') AND "voucher_events"."new_value" IN ('single_purpose', 'multi_purpose') AND "voucher_events"."previous_value" <> "voucher_events"."new_value")
        OR ("voucher_events"."kind" = 'cancelled' AND "voucher_events"."previous_value" IN ('pending_payment', 'active') AND "voucher_events"."new_value" = 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "voucher_events" ADD CONSTRAINT "voucher_events_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_events" ADD CONSTRAINT "voucher_events_voucher_salon_fk" FOREIGN KEY ("voucher_id","salon_id") REFERENCES "public"."vouchers"("id","salon_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "voucher_events_voucher_created_idx" ON "voucher_events" USING btree ("voucher_id","created_at");--> statement-breakpoint
CREATE INDEX "voucher_events_salon_created_idx" ON "voucher_events" USING btree ("salon_id","created_at");
--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0010, z nullif). Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE voucher_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON voucher_events
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko odczyt i dopisywanie.
REVOKE ALL ON TABLE voucher_events FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE voucher_events FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT ON TABLE voucher_events TO myhelper_app;
--> statement-breakpoint
-- Poprawka i anonimizacja danych kupującej i obdarowanej; korekta rodzaju pod VAT (punkt 2 nagłówka).
GRANT UPDATE (buyer_name, buyer_email, recipient_name, dedication, vat_kind) ON TABLE vouchers TO myhelper_app;
--> statement-breakpoint
-- Wymuszenia na bonie (opis w nagłówku, punkt 3).
CREATE FUNCTION vouchers_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'pending_payment'
       OR NEW.payment_marked_at IS NOT NULL
       OR NEW.payment_marked_by IS NOT NULL
       OR NEW.valid_until IS NOT NULL
       OR NEW.balance_gr <> NEW.initial_value_gr THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV01',
        MESSAGE = 'vouchers: nowy bon tylko jako oczekujący na wpłatę, bez oznaczenia wpłaty i daty ważności, z pełnym saldem';
    END IF;
    RETURN NEW;
  END IF;

  -- Oznaczenie wpłaty: raz, na bonie oczekującym, z czasem transakcji i pełną ważnością.
  IF OLD.payment_marked_at IS NOT NULL THEN
    IF NEW.payment_marked_at IS DISTINCT FROM OLD.payment_marked_at
       OR NEW.payment_marked_by IS DISTINCT FROM OLD.payment_marked_by THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV02', MESSAGE = 'vouchers: wpłata jest już oznaczona';
    END IF;
  ELSIF NEW.payment_marked_at IS NOT NULL THEN
    IF OLD.status <> 'pending_payment'
       OR NEW.status <> 'active'
       OR NEW.payment_marked_at <> now()
       OR NEW.valid_until IS NULL
       OR NEW.valid_until < NEW.payment_marked_at + make_interval(months => NEW.validity_months) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV02',
        MESSAGE = 'vouchers: oznaczenie wpłaty tylko na bonie oczekującym, z czasem transakcji i ważnością co najmniej z definicji';
    END IF;
  END IF;

  -- Ważność: tylko na później; pierwszy raz wyłącznie razem z oznaczeniem wpłaty.
  IF OLD.valid_until IS NOT NULL THEN
    IF NEW.valid_until IS NULL OR NEW.valid_until < OLD.valid_until THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV03', MESSAGE = 'vouchers: ważności bonu nie skraca się';
    END IF;
  ELSIF NEW.valid_until IS NOT NULL AND NEW.payment_marked_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV03', MESSAGE = 'vouchers: ważność ustala oznaczenie wpłaty';
  END IF;

  -- Dozwolone przejścia stanów.
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
         (OLD.status = 'pending_payment' AND NEW.status = 'active'
            AND OLD.payment_marked_at IS NULL AND NEW.payment_marked_at IS NOT NULL)
      OR (OLD.status = 'pending_payment' AND NEW.status = 'cancelled')
      OR (OLD.status = 'active' AND NEW.status IN ('used', 'cancelled'))
      OR (OLD.status = 'active' AND NEW.status = 'expired' AND NEW.valid_until <= now())
      OR (OLD.status = 'expired' AND NEW.status = 'active'
            AND NEW.valid_until > OLD.valid_until AND NEW.valid_until > now())
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV04',
        MESSAGE = format('vouchers: niedozwolone przejście stanu %s → %s', OLD.status, NEW.status);
    END IF;
  END IF;

  -- Korekta rodzaju pod VAT tylko ze zdarzeniem tej samej transakcji.
  IF NEW.vat_kind IS DISTINCT FROM OLD.vat_kind AND NOT EXISTS (
    SELECT 1 FROM voucher_events e
    WHERE e.voucher_id = NEW.id AND e.salon_id = NEW.salon_id AND e.kind = 'vat_kind_corrected'
      AND e.previous_value = OLD.vat_kind AND e.new_value = NEW.vat_kind AND e.created_at = now()
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV05',
      MESSAGE = 'vouchers: korekta rodzaju bonu pod VAT wymaga zdarzenia vat_kind_corrected w tej samej transakcji';
  END IF;

  RETURN NEW;
END
$guard$;
--> statement-breakpoint
-- Zdarzenia tylko do dopisywania, z czasem transakcji (opis w nagłówku, punkt 3).
CREATE FUNCTION voucher_events_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.created_at IS DISTINCT FROM now() THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV06', MESSAGE = 'voucher_events: czas zdarzenia to czas transakcji';
    END IF;
    RETURN NEW;
  END IF;
  -- Kaskada z bonu albo salonu (wyzwalacz klucza obcego) albo transakcja procedury usuwania
  -- salonu lub danych testowych; poza nimi zdarzenia nie usuwa żadna rola.
  IF TG_OP = 'DELETE' AND (
       pg_trigger_depth() > 1
       OR current_setting('mh.delete_salon_tx', true) = 'on'
       OR current_setting('mh.cleanup_tx', true) = 'on') THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'MHV07', MESSAGE = 'voucher_events: zdarzeń bonu nie zmienia się ani nie usuwa';
END
$guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION vouchers_guard() FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION voucher_events_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER vouchers_guard BEFORE INSERT OR UPDATE ON vouchers
  FOR EACH ROW EXECUTE FUNCTION vouchers_guard();
--> statement-breakpoint
CREATE TRIGGER voucher_events_guard BEFORE INSERT OR UPDATE OR DELETE ON voucher_events
  FOR EACH ROW EXECUTE FUNCTION voucher_events_guard();
--> statement-breakpoint
COMMENT ON TABLE vouchers IS 'Bony podarunkowe sprzedane przez salon (salon jest stroną umowy, MyHelper prowadzi rejestr). Kod tylko jako skrót SHA-256 (code_hash). Dane kupującej (imię, e-mail), imię obdarowanej i dedykacja: wyłącznie do wykonania umowy (PDF bonu). Kwoty w groszach brutto, saldo 0..wartość początkowa; vat_kind, vat_rate i validity_months z chwili sprzedaży. Rola aplikacji: SELECT, INSERT, UPDATE tylko status, balance_gr, payment_marked_at, payment_marked_by, valid_until, buyer_name, buyer_email, recipient_name, dedication, vat_kind; bez DELETE. Wyzwalacz vouchers_guard: nowy bon tylko oczekujący, oznaczenie wpłaty raz, ważność tylko na później, dozwolone przejścia stanów, korekta vat_kind tylko ze zdarzeniem w voucher_events. Okres przechowywania: dane kupującej i obdarowanej (buyer_name, buyer_email, recipient_name, dedication) anonimizowane po 5 latach od końca roku, w którym bon wygasł albo został wykorzystany (okres przechowywania dokumentów podatkowych salonu, Ordynacja podatkowa; do potwierdzenia z doradcą); kwoty, saldo i daty razem z salonem (ON DELETE CASCADE + procedura usuwania salonu).';
--> statement-breakpoint
COMMENT ON TABLE voucher_events IS 'Ślad audytowy bonu podarunkowego: rodzaj zdarzenia (wydanie, oznaczenie wpłaty, przedłużenie ważności, korekta rodzaju pod VAT, anulowanie), poprzednia i nowa wartość (stan, data albo rodzaj; bez danych kupującej), kto (personel z id konta, kupująca, system) i kiedy (czas transakcji). Tylko dopisywanie: rola aplikacji SELECT, INSERT; wyzwalacz voucher_events_guard odrzuca UPDATE i DELETE poza kaskadą i procedurami usuwania. Retencja: razem z bonem i salonem.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS i polityka na voucher_events; uprawnienia roli aplikacji
-- dokładnie z punktu 2 nagłówka; oba wyzwalacze istnieją i są włączone; klucze złożone mają
-- akcję SET NULL tylko na kolumnie wskazania. Zakazy sprawdzane też dla myhelper_app_login.
DO $$
DECLARE
  bad text;
  r text;
  allowed_update text[] := ARRAY['status', 'balance_gr', 'payment_marked_at', 'payment_marked_by', 'valid_until',
                                 'buyer_name', 'buyer_email', 'recipient_name', 'dedication', 'vat_kind'];
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.voucher_events'::regclass) THEN
    RAISE EXCEPTION 'voucher_events bez RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'voucher_events' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'voucher_events bez polityki tenant_isolation';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.voucher_events', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.voucher_events', 'INSERT') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT albo INSERT na voucher_events';
  END IF;
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(allowed_update) AS c
  WHERE NOT has_column_privilege('myhelper_app', 'public.vouchers', c, 'UPDATE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn vouchers: %', bad;
  END IF;
  SELECT string_agg(t, ', ') INTO bad
  FROM (VALUES ('public.vouchers', 'vouchers_guard'), ('public.voucher_events', 'voucher_events_guard')) AS x(rel, t)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger tg WHERE tg.tgrelid = x.rel::regclass AND tg.tgname = x.t AND tg.tgenabled = 'O'
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'bez włączonego wyzwalacza: %', bad;
  END IF;
  -- SET NULL tylko na kolumnie wskazania (confdelsetcols), nie na salon_id.
  SELECT string_agg(x.con, ', ') INTO bad
  FROM (VALUES ('vouchers_definition_salon_fk', 'definition_id'), ('voucher_redemptions_appointment_salon_fk', 'appointment_id')) AS x(con, col)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conname = x.con AND c.confdeltype = 'n'
      AND (SELECT array_agg(a.attname::text) FROM unnest(c.confdelsetcols) AS k(attnum)
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) = ARRAY[x.col]
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'klucz bez SET NULL tylko na kolumnie wskazania: %', bad;
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.voucher_events', p)
       OR (p IN ('UPDATE', 'REFERENCES') AND has_any_column_privilege(r, 'public.voucher_events', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do voucher_events: %', r, bad;
    END IF;
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.vouchers', p)
       OR (p = 'REFERENCES' AND has_any_column_privilege(r, 'public.vouchers', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do vouchers: %', r, bad;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.vouchers'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname <> ALL (allowed_update)
      AND has_column_privilege(r, 'public.vouchers', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn vouchers spoza listy: %', r, bad;
    END IF;
  END LOOP;
END
$$;
