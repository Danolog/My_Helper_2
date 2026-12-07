-- Bony podarunkowe, część 1b-ii: wymuszenia bazy przed pierwszym zamówieniem publicznym.
-- Warunki twarde z recenzji PR #738 (Ethan pkt 1, Ryan pkt 2 dla 1b-ii) i potrzeba PDF-u bonu (zlecenie 1b-ii pkt 5).
-- Tabele bonów są na produkcji puste (1b-i nie ma wołających), więc zmiana funkcji i uprawnień nie
-- dotyka danych. Schemat tabel się nie zmienia (snapshot 0032 = 0031).
--
-- Zmiany (dopisane ręcznie, Drizzle nie wyraża funkcji ani uprawnień):
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). CREATE OR REPLACE FUNCTION i GRANT biorą
--    krótkie blokady katalogu; jeśli nie da się ich wziąć w 5 s, migracja kończy się błędem 55P03.
-- 2. vouchers_guard() — dotychczasowe reguły z 0031 bez zmian (MHV01–MHV05) i trzy nowe:
--    MHV08 — przejście na 'cancelled' tylko ze zdarzeniem 'cancelled' tego bonu z tej samej transakcji
--      (stary stan → 'cancelled', created_at = now()), zapisanym przed UPDATE (wzorem MHV05). Anulowanie
--      po odstąpieniu i wygaśnięcie nieopłaconego zamówienia po 72 h zawsze zostawiają ślad;
--    MHV09 — zmiana daty ważności, która już była ustawiona (przedłużenie, także przywrócenie
--      przeterminowanego bonu), tylko ze zdarzeniem 'validity_extended' tej samej transakcji z poprzednią
--      i nową datą równą OLD i NEW valid_until. Zdarzenie jest jedynym miejscem, gdzie zostaje data
--      z bonu wydanego kupującej (Ryan, warunek 1b-ii pkt 2). Daty w zdarzeniu są tekstem ISO 8601
--      z czasem UTC; porównanie po rzutowaniu na timestamptz, rzutowane są tylko zdarzenia tej transakcji;
--    MHV10 — skrót kodu (code_hash) zmienia się wyłącznie w tym samym UPDATE co oznaczenie wpłaty.
--      Kod jawny istnieje tylko w chwili wydania, a bon (PDF) trafia do kupującej dopiero po wpłacie:
--      oznaczenie wpłaty losuje nowy kod, zapisuje jego skrót i oddaje kod do PDF. Kod z chwili
--      zamówienia nikomu nie jest pokazywany i przestaje działać. Po oznaczeniu skrót jest niezmienny.
-- 3. GRANT UPDATE (code_hash) ON vouchers TO myhelper_app — tylko pod regułą MHV10.
-- 4. COMMENT ON TABLE vouchers z nowymi regułami; kontrola w bloku DO (uprawnienia kolumn jak w 0031
--    plus code_hash, wyzwalacz włączony, funkcja SECURITY INVOKER z przypiętym search_path).
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji: REVOKE UPDATE (code_hash) ON vouchers FROM myhelper_app;
--   odtworzenie vouchers_guard() z treści 0031 (CREATE OR REPLACE FUNCTION); COMMENT ON TABLE vouchers z 0031;
--   wpis 0032 w drizzle.__drizzle_migrations zostaje. Przed rollbackiem wyłączyć sprzedaż bonów (moduł).
SET LOCAL lock_timeout = '5s';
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

  -- Skrót kodu: nowy kod tylko razem z oznaczeniem wpłaty (kod do PDF powstaje po wpłacie).
  IF NEW.code_hash IS DISTINCT FROM OLD.code_hash
     AND NOT (OLD.payment_marked_at IS NULL AND NEW.payment_marked_at IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'MHV10',
      MESSAGE = 'vouchers: kod bonu zmienia się tylko razem z oznaczeniem wpłaty';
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
-- Nowy kod przy oznaczeniu wpłaty (punkt 2 nagłówka, MHV10).
GRANT UPDATE (code_hash) ON TABLE vouchers TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE vouchers IS 'Bony podarunkowe sprzedane przez salon (salon jest stroną umowy, MyHelper prowadzi rejestr). Kod tylko jako skrót SHA-256 (code_hash); kod do PDF losowany przy oznaczeniu wpłaty. Dane kupującej (imię, e-mail), imię obdarowanej i dedykacja: wyłącznie do wykonania umowy (PDF bonu). Kwoty w groszach brutto, saldo 0..wartość początkowa; vat_kind, vat_rate i validity_months z chwili sprzedaży. Rola aplikacji: SELECT, INSERT, UPDATE tylko status, balance_gr, payment_marked_at, payment_marked_by, valid_until, code_hash, buyer_name, buyer_email, recipient_name, dedication, vat_kind; bez DELETE. Wyzwalacz vouchers_guard: nowy bon tylko oczekujący, oznaczenie wpłaty raz, nowy kod tylko z oznaczeniem wpłaty, ważność tylko na później, dozwolone przejścia stanów; anulowanie, przedłużenie ważności i korekta vat_kind tylko ze zdarzeniem w voucher_events z tej samej transakcji. Okres przechowywania: dane kupującej i obdarowanej (buyer_name, buyer_email, recipient_name, dedication) anonimizowane po 5 latach od końca roku, w którym bon wygasł albo został wykorzystany (okres przechowywania dokumentów podatkowych salonu, Ordynacja podatkowa; do potwierdzenia z doradcą); kwoty, saldo i daty razem z salonem (ON DELETE CASCADE + procedura usuwania salonu).';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: uprawnienia kolumn vouchers dokładnie z listy (0031 + code_hash),
-- wyzwalacz włączony, funkcja SECURITY INVOKER z przypiętym search_path i bez EXECUTE dla PUBLIC.
DO $$
DECLARE
  bad text;
  r text;
  allowed_update text[] := ARRAY['status', 'balance_gr', 'payment_marked_at', 'payment_marked_by', 'valid_until', 'code_hash',
                                 'buyer_name', 'buyer_email', 'recipient_name', 'dedication', 'vat_kind'];
BEGIN
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(allowed_update) AS c
  WHERE NOT has_column_privilege('myhelper_app', 'public.vouchers', c, 'UPDATE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn vouchers: %', bad;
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
  ) THEN
    RAISE EXCEPTION 'vouchers_guard nie jest SECURITY INVOKER z przypiętym search_path';
  END IF;
  IF has_function_privilege('public', 'public.vouchers_guard()', 'EXECUTE') THEN
    RAISE EXCEPTION 'vouchers_guard wykonywalna przez PUBLIC';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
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
