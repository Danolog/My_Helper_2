-- Bony podarunkowe, część 2: wykorzystanie bonu w salonie i saldo.
-- Warunki z recenzji PR #736 (Ethan, „Warunki dla części 2”) i PR #738 (Ethan, zalecenie do części 2):
-- saldo zgodne z wykorzystaniami (wartość początkowa minus suma wykorzystań = saldo), zmiana salda
-- tylko na bonie aktywnym i tylko razem z wierszem w voucher_redemptions, przejście active → used
-- tylko przy saldzie 0. Schemat tabel bez nowych kolumn; zmieniają się CHECK-i zdarzeń i funkcja
-- wyzwalacza vouchers_guard().
--
-- Zmiany:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015).
-- 2. voucher_events: nowy rodzaj zdarzenia redeemed (CHECK voucher_events_kind_valid i
--    voucher_events_shape, wygenerowane przez Drizzle): wykorzystanie bonu przez personel; poprzednia
--    i nowa wartość = saldo w groszach przed i po (liczby całkowite, nowe mniejsze od starego).
--    Kwota, konto i wizyta są w wierszu voucher_redemptions tej samej transakcji.
-- 3. vouchers_guard() — reguły z 0033 bez zmian, dochodzą:
--    MHV11: balance_gr zmienia się tylko w dół, tylko na bonie active z valid_until > now(), tylko ze
--      zdarzeniem redeemed tej samej transakcji (stare i nowe saldo, created_at = now()) zapisanym
--      przed UPDATE (wzorem MHV05, MHV08), a nowe saldo = initial_value_gr - suma amount_gr
--      wykorzystań bonu (wiersz wykorzystania wstawiany przed UPDATE). Funkcja czyta voucher_redemptions
--      jako rola wołająca (pod RLS salonu); nadal niczego nie zapisuje.
--    MHV12: stan used tylko przy saldzie 0 i saldo 0 tylko w stanie used (wykorzystanie całego salda
--      przechodzi na used w tym samym UPDATE).
--    Równoczesne wykorzystania: aplikacja blokuje wiersz bonu (FOR UPDATE) przed wstawieniem
--    wykorzystania, a UPDATE salda jest warunkowy (status, ważność, saldo >= kwota) z RETURNING; brak
--    wiersza = odmowa i wycofanie transakcji (src/lib/server/voucher-redemption.ts).
-- 4. COMMENT ON TABLE vouchers i voucher_events; kontrola w bloku DO (CHECK-i z nowym rodzajem,
--    wyzwalacz włączony, funkcja SECURITY INVOKER z przypiętym search_path i regułami MHV11, MHV12,
--    bez EXECUTE dla PUBLIC).
--
-- Bez nowych uprawnień: UPDATE balance_gr i status ma rola aplikacji od 0030, INSERT do
-- voucher_redemptions też (tylko dopisywanie).
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji. Odtworzenie vouchers_guard() z treści 0033
--   (CREATE OR REPLACE FUNCTION); CHECK-i voucher_events z 0033 (DROP CONSTRAINT i ADD CONSTRAINT;
--   wymaga braku zdarzeń redeemed, a tych nie wolno usuwać poza procedurą usuwania salonu, więc po
--   pierwszym wykorzystaniu rollback CHECK-ów nie jest możliwy bez decyzji CRCO); COMMENT ON TABLE
--   z 0033. Wpis 0034 w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "voucher_events" DROP CONSTRAINT "voucher_events_kind_valid";
--> statement-breakpoint
ALTER TABLE "voucher_events" DROP CONSTRAINT "voucher_events_shape";
--> statement-breakpoint
ALTER TABLE "voucher_events" ADD CONSTRAINT "voucher_events_kind_valid" CHECK ("voucher_events"."kind" IN ('issued', 'payment_marked', 'validity_extended', 'vat_kind_corrected', 'cancelled', 'code_reissued', 'code_sent', 'redeemed'));
--> statement-breakpoint
ALTER TABLE "voucher_events" ADD CONSTRAINT "voucher_events_shape" CHECK (("voucher_events"."kind" = 'issued' AND "voucher_events"."previous_value" IS NULL AND "voucher_events"."new_value" = 'pending_payment')
        OR ("voucher_events"."kind" = 'payment_marked' AND "voucher_events"."actor_kind" = 'staff' AND "voucher_events"."previous_value" = 'pending_payment' AND "voucher_events"."new_value" IS NOT NULL)
        OR ("voucher_events"."kind" = 'validity_extended' AND "voucher_events"."actor_kind" = 'staff' AND "voucher_events"."previous_value" IS NOT NULL AND "voucher_events"."new_value" IS NOT NULL)
        OR ("voucher_events"."kind" = 'vat_kind_corrected' AND "voucher_events"."actor_kind" = 'staff' AND "voucher_events"."previous_value" IN ('single_purpose', 'multi_purpose') AND "voucher_events"."new_value" IN ('single_purpose', 'multi_purpose') AND "voucher_events"."previous_value" <> "voucher_events"."new_value")
        OR ("voucher_events"."kind" = 'cancelled' AND "voucher_events"."previous_value" IN ('pending_payment', 'active') AND "voucher_events"."new_value" = 'cancelled')
        OR ("voucher_events"."kind" = 'code_reissued' AND "voucher_events"."actor_kind" = 'staff' AND "voucher_events"."previous_value" IS NULL AND "voucher_events"."new_value" IS NULL)
        OR ("voucher_events"."kind" = 'code_sent' AND "voucher_events"."previous_value" IS NULL AND "voucher_events"."new_value" IS NULL)
        OR ("voucher_events"."kind" = 'redeemed' AND "voucher_events"."actor_kind" = 'staff' AND CASE WHEN "voucher_events"."previous_value" ~ '^[0-9]{1,9}$' AND "voucher_events"."new_value" ~ '^[0-9]{1,9}$' THEN "voucher_events"."new_value"::integer < "voucher_events"."previous_value"::integer ELSE false END));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION vouchers_guard() RETURNS trigger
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

  -- Skrót kodu: nowy kod razem z oznaczeniem wpłaty (kod do PDF powstaje po wpłacie) albo
  -- na bonie aktywnym ze zdarzeniem code_reissued tej samej transakcji (ponowna wysyłka PDF).
  IF NEW.code_hash IS DISTINCT FROM OLD.code_hash
     AND NOT (OLD.payment_marked_at IS NULL AND NEW.payment_marked_at IS NOT NULL)
     AND NOT (OLD.status = 'active' AND NEW.status = 'active' AND OLD.payment_marked_at IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM voucher_events e
                WHERE e.voucher_id = NEW.id AND e.salon_id = NEW.salon_id AND e.kind = 'code_reissued'
                  AND e.created_at = now()
              )) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV10',
      MESSAGE = 'vouchers: kod bonu zmienia się tylko razem z oznaczeniem wpłaty albo ze zdarzeniem code_reissued na bonie aktywnym';
  END IF;

  -- Ważność: tylko na później; pierwszy raz wyłącznie razem z oznaczeniem wpłaty.
  IF OLD.valid_until IS NOT NULL THEN
    IF NEW.valid_until IS NULL OR NEW.valid_until < OLD.valid_until THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV03', MESSAGE = 'vouchers: ważności bonu nie skraca się';
    END IF;
  ELSIF NEW.valid_until IS NOT NULL AND NEW.payment_marked_at IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV03', MESSAGE = 'vouchers: ważność ustala oznaczenie wpłaty';
  END IF;

  -- Przedłużenie ważności tylko ze zdarzeniem tej samej transakcji (stara i nowa data).
  -- CASE: rzutowanie dat tylko dla zdarzeń przedłużenia z tej transakcji.
  IF OLD.valid_until IS NOT NULL AND NEW.valid_until IS DISTINCT FROM OLD.valid_until AND NOT EXISTS (
    SELECT 1 FROM voucher_events e
    WHERE e.voucher_id = NEW.id AND e.salon_id = NEW.salon_id
      AND CASE WHEN e.kind = 'validity_extended' AND e.created_at = now()
               THEN e.previous_value::timestamptz = OLD.valid_until AND e.new_value::timestamptz = NEW.valid_until
               ELSE false END
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV09',
      MESSAGE = 'vouchers: przedłużenie ważności wymaga zdarzenia validity_extended w tej samej transakcji';
  END IF;

  -- Saldo (0034): zmienia je wyłącznie wykorzystanie. Tylko w dół, tylko na bonie aktywnym
  -- i ważnym, tylko ze zdarzeniem redeemed tej samej transakcji (stare i nowe saldo), zapisanym
  -- przed UPDATE; nowe saldo = wartość początkowa minus suma wykorzystań bonu (MHV11).
  IF NEW.balance_gr IS DISTINCT FROM OLD.balance_gr THEN
    IF OLD.status <> 'active'
       OR NEW.balance_gr > OLD.balance_gr
       OR OLD.valid_until IS NULL
       OR OLD.valid_until <= now() THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV11',
        MESSAGE = 'vouchers: saldo zmniejsza tylko wykorzystanie bonu aktywnego i ważnego';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM voucher_events e
      WHERE e.voucher_id = NEW.id AND e.salon_id = NEW.salon_id AND e.kind = 'redeemed'
        AND e.previous_value = OLD.balance_gr::text AND e.new_value = NEW.balance_gr::text
        AND e.created_at = now()
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV11',
        MESSAGE = 'vouchers: zmiana salda wymaga zdarzenia redeemed w tej samej transakcji';
    END IF;
    IF NEW.balance_gr <> NEW.initial_value_gr - (
      SELECT coalesce(sum(r.amount_gr), 0) FROM voucher_redemptions r
      WHERE r.voucher_id = NEW.id AND r.salon_id = NEW.salon_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE = 'MHV11',
        MESSAGE = 'vouchers: saldo musi być równe wartości początkowej minus suma wykorzystań';
    END IF;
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

  -- Stan wykorzystany dokładnie przy saldzie 0 (0034): bon aktywny z saldem 0 przechodzi na used
  -- w tym samym UPDATE, a used z saldem powyżej 0 nie powstaje (MHV12). Po regule przejść: niedozwolone przejście zostaje MHV04.
  IF (NEW.status = 'used' AND OLD.status IS DISTINCT FROM 'used' AND NEW.balance_gr <> 0)
     OR (NEW.status = 'active' AND NEW.balance_gr = 0) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV12',
      MESSAGE = 'vouchers: stan used tylko przy saldzie 0, a saldo 0 tylko w stanie used';
  END IF;

  -- Anulowanie tylko ze zdarzeniem tej samej transakcji.
  IF NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled' AND NOT EXISTS (
    SELECT 1 FROM voucher_events e
    WHERE e.voucher_id = NEW.id AND e.salon_id = NEW.salon_id AND e.kind = 'cancelled'
      AND e.previous_value = OLD.status AND e.new_value = 'cancelled' AND e.created_at = now()
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV08',
      MESSAGE = 'vouchers: anulowanie bonu wymaga zdarzenia cancelled w tej samej transakcji';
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
REVOKE ALL ON FUNCTION vouchers_guard() FROM PUBLIC;
--> statement-breakpoint
COMMENT ON TABLE vouchers IS 'Bony podarunkowe sprzedane przez salon (salon jest stroną umowy, MyHelper prowadzi rejestr). Kod tylko jako skrót SHA-256 (code_hash); kod do PDF losowany przy oznaczeniu wpłaty i przy ponownej wysyłce PDF (zdarzenie code_reissued, stary kod przestaje działać). Dane kupującej (imię, e-mail), imię obdarowanej i dedykacja: wyłącznie do wykonania umowy (PDF bonu). Kwoty w groszach brutto, saldo 0..wartość początkowa; vat_kind, vat_rate i validity_months z chwili sprzedaży. Rola aplikacji: SELECT, INSERT, UPDATE tylko status, balance_gr, payment_marked_at, payment_marked_by, valid_until, code_hash, buyer_name, buyer_email, recipient_name, dedication, vat_kind; bez DELETE. Wyzwalacz vouchers_guard: nowy bon tylko oczekujący, oznaczenie wpłaty raz, nowy kod tylko z oznaczeniem wpłaty albo ze zdarzeniem code_reissued na bonie aktywnym, ważność tylko na później, dozwolone przejścia stanów; anulowanie, przedłużenie ważności i korekta vat_kind tylko ze zdarzeniem w voucher_events z tej samej transakcji; saldo tylko w dół na bonie aktywnym i ważnym, ze zdarzeniem redeemed i równe wartości początkowej minus suma wykorzystań; stan used dokładnie przy saldzie 0. Okres przechowywania: dane kupującej i obdarowanej (buyer_name, buyer_email, recipient_name, dedication) anonimizowane po 5 latach od końca roku, w którym bon wygasł albo został wykorzystany (okres przechowywania dokumentów podatkowych salonu, Ordynacja podatkowa; do potwierdzenia z doradcą); kwoty, saldo i daty razem z salonem (ON DELETE CASCADE + procedura usuwania salonu).';
--> statement-breakpoint
COMMENT ON TABLE voucher_events IS 'Ślad audytowy bonu podarunkowego: rodzaj zdarzenia (wydanie, oznaczenie wpłaty, przedłużenie ważności, korekta rodzaju pod VAT, anulowanie, nowy kod przy ponownej wysyłce PDF, wysłanie PDF, wykorzystanie), poprzednia i nowa wartość (stan, data, rodzaj albo saldo w groszach; bez danych kupującej i bez kodu), kto (personel z id konta, kupująca, system) i kiedy (czas transakcji). Tylko dopisywanie: rola aplikacji SELECT, INSERT; wyzwalacz voucher_events_guard odrzuca UPDATE i DELETE poza kaskadą i procedurami usuwania. Retencja: razem z bonem i salonem.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: CHECK-i zdarzeń z nowym rodzajem, wyzwalacz włączony, funkcja
-- SECURITY INVOKER z przypiętym search_path, z regułami MHV11 i MHV12, bez EXECUTE dla PUBLIC.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid = 'public.voucher_events'::regclass AND c.conname = 'voucher_events_kind_valid'
      AND pg_get_constraintdef(c.oid) LIKE '%redeemed%' AND pg_get_constraintdef(c.oid) LIKE '%code_sent%'
  ) THEN
    RAISE EXCEPTION 'voucher_events_kind_valid bez redeemed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
    WHERE c.conrelid = 'public.voucher_events'::regclass AND c.conname = 'voucher_events_shape'
      AND pg_get_constraintdef(c.oid) LIKE '%redeemed%' AND pg_get_constraintdef(c.oid) LIKE '%code_sent%'
  ) THEN
    RAISE EXCEPTION 'voucher_events_shape bez redeemed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger tg
    WHERE tg.tgrelid = 'public.vouchers'::regclass AND tg.tgname = 'vouchers_guard' AND tg.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'bez włączonego wyzwalacza vouchers_guard';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    WHERE p.oid = 'public.vouchers_guard()'::regprocedure AND NOT p.prosecdef
      AND p.proconfig @> ARRAY['search_path=pg_catalog, public']
      AND p.prosrc LIKE '%MHV11%' AND p.prosrc LIKE '%MHV12%' AND p.prosrc LIKE '%code_reissued%'
  ) THEN
    RAISE EXCEPTION 'vouchers_guard nie jest SECURITY INVOKER z przypiętym search_path albo bez reguł MHV11, MHV12';
  END IF;
  IF has_function_privilege('public', 'public.vouchers_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION 'vouchers_guard wykonywalna przez PUBLIC';
  END IF;
END
$$;
