-- Odtworzenie kopii bazy z bonami i zgodami (dług E798-K z recenzji #798, Ethan).
--
-- Dotąd wyzwalacze zapisu odrzucały wiersze, które w bazie źródłowej powstały poprawnie, ale nie
-- dają się wstawić jednym INSERT: bon opłacony (vouchers_guard, MHV01: nowy bon tylko oczekujący),
-- zdarzenie bonu z czasem źródła (voucher_events_guard, MHV06: czas zdarzenia = czas transakcji)
-- i zgoda po zmianie (client_consents_guard_update, MHC01: potwierdzenie linkiem tylko przez
-- UPDATE, zgoda z kanałem tylko ze skrótem kontaktu, decyzja o zdjęciu tylko dla istniejącego
-- zdjęcia z bieżącego wydania linku). Logiczne odtworzenie kopii (pg_restore --data-only, np.
-- wycofanie przełączenia: infra/db/cutover/copy-neon-to-cloudsql.sh) z takim wierszem kończyło się
-- błędem i wycofaniem całej transakcji. session_replication_role = replica i --disable-triggers
-- odrzucone: wyłączają też wyzwalacze kluczy obcych.
--
-- Zmiany (wzór z 0041, MHA01):
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015). CREATE OR REPLACE FUNCTION nie zmienia
--    tabel; blokady tylko na czas komentarzy.
-- 2. vouchers_guard() (treść z 0034): INSERT roli, która jest właścicielem tabeli albo członkiem
--    jego roli (pg_class.relowner, pg_has_role MEMBER), przechodzi bez MHV01. Reguły UPDATE
--    (MHV02–MHV12) bez zmian, dla każdej roli.
-- 3. voucher_events_guard() (treść z 0031): wpis z czasem innym niż czas transakcji tylko dla
--    właściciela tabeli albo jego członka; reszta ról MHV06. UPDATE i DELETE (MHV07) bez zmian.
-- 4. client_consents_guard_update() (treść z 0041): INSERT właściciela tabeli albo jego członka
--    przechodzi bez reguł zapisu (MHC01). Reguły UPDATE (niezmienność dowodu, wycofanie,
--    potwierdzenie, MHC01) bez zmian, dla każdej roli; client_consents_guard_delete (MHC02) bez zmian.
--    Granica ochrony jak w 0041: rola aplikacji (ścieżki salonu przez forSalon, myhelper_app) nadal
--    wstawia tylko bon oczekujący, zdarzenie z czasem transakcji i zgodę bez gotowego dowodu.
--    Wszystkie zapisy tych trzech tabel w aplikacji idą przez forSalon. Właściciel tabel (login
--    myhelper_svc, którym dziś łączy się także proces aplikacji, w tym pula systemowa i migracje)
--    i tak może wyłączyć wyzwalacz, więc wyjątek nie daje mu nic nowego. Sprawdzamy członkostwo w
--    roli właściciela, nie brak członkostwa w myhelper_app: myhelper_svc jest członkiem
--    myhelper_app, ale nie odwrotnie. Każde użycie wyjątku poza odtwarzaniem kopii to decyzja
--    Ethana albo Darka (do rozdzielenia loginu aplikacji od właściciela tabel, plan z PR #623).
-- 5. COMMENT ON TABLE vouchers, voucher_events, client_consents z wyjątkiem; kontrola w tej samej
--    transakcji (DO): wyzwalacze włączone, funkcje SECURITY INVOKER z przypiętym search_path,
--    reguła właściciela w każdej z trzech funkcji, myhelper_app i myhelper_app_login poza rolą
--    właściciela tabel.
--
-- Bez zmian schematu (snapshot 0042 = 0041) i bez nowych uprawnień.
--
-- ROLLBACK: CREATE OR REPLACE FUNCTION vouchers_guard() z 0034, voucher_events_guard() z 0031,
--   client_consents_guard_update() z 0041; COMMENT ON TABLE vouchers i voucher_events z 0034,
--   client_consents z 0025. Wpis 0042 w drizzle.__drizzle_migrations zostaje. Po rollbacku
--   odtworzenie kopii z bonem opłaconym albo zgodą po zmianie znów się nie uda.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 2): bon w stanie ze źródła tylko dla właściciela tabeli.
CREATE OR REPLACE FUNCTION vouchers_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- 0042: właściciel tabeli (albo jego członek) odtwarza kopię z bonem w stanie ze źródła
    -- (opłacony, wykorzystany, przeterminowany, anulowany); rola aplikacji wstawia tylko bon
    -- oczekujący (MHV01). SECURITY INVOKER: current_user to rola, która wstawia.
    IF pg_catalog.pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), 'MEMBER') THEN
      RETURN NEW;
    END IF;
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
-- Dopisane ręcznie (nagłówek, punkt 3): czas źródła zdarzenia tylko dla właściciela tabeli.
CREATE OR REPLACE FUNCTION voucher_events_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- 0042: właściciel tabeli (albo jego członek) odtwarza kopię z czasem źródła; reszta ról
    -- dostaje czas transakcji (MHV06). SECURITY INVOKER: current_user to rola, która wstawia.
    IF NEW.created_at IS DISTINCT FROM now()
       AND NOT pg_catalog.pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), 'MEMBER') THEN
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
REVOKE ALL ON FUNCTION voucher_events_guard() FROM PUBLIC;
--> statement-breakpoint
-- Dopisane ręcznie (nagłówek, punkt 4): wiersz zgody w stanie ze źródła tylko dla właściciela tabeli.
CREATE OR REPLACE FUNCTION client_consents_guard_update() RETURNS trigger
  LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $guard$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- 0042: właściciel tabeli (albo jego członek) odtwarza kopię: wiersz ze źródła przechodzi bez
    -- reguł zapisu (zgoda potwierdzona linkiem, karta usunięta, decyzja o zdjęciu już usuniętym
    -- albo z linku wydanym ponownie). Rola aplikacji przechodzi przez wszystkie reguły niżej (MHC01).
    -- SECURITY INVOKER: current_user to rola, która wstawia.
    IF pg_catalog.pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), 'MEMBER') THEN
      RETURN NEW;
    END IF;
    -- INSERT: dowód kliknięcia linku powstaje wyłącznie przez UPDATE potwierdzenia (niżej).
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
REVOKE ALL ON FUNCTION client_consents_guard_update() FROM PUBLIC;
--> statement-breakpoint
COMMENT ON TABLE vouchers IS 'Bony podarunkowe sprzedane przez salon (salon jest stroną umowy, MyHelper prowadzi rejestr). Kod tylko jako skrót SHA-256 (code_hash); kod do PDF losowany przy oznaczeniu wpłaty i przy ponownej wysyłce PDF (zdarzenie code_reissued, stary kod przestaje działać). Dane kupującej (imię, e-mail), imię obdarowanej i dedykacja: wyłącznie do wykonania umowy (PDF bonu). Kwoty w groszach brutto, saldo 0..wartość początkowa; vat_kind, vat_rate i validity_months z chwili sprzedaży. Rola aplikacji: SELECT, INSERT, UPDATE tylko status, balance_gr, payment_marked_at, payment_marked_by, valid_until, code_hash, buyer_name, buyer_email, recipient_name, dedication, vat_kind; bez DELETE. Wyzwalacz vouchers_guard: nowy bon tylko oczekujący, oznaczenie wpłaty raz, nowy kod tylko z oznaczeniem wpłaty albo ze zdarzeniem code_reissued na bonie aktywnym, ważność tylko na później, dozwolone przejścia stanów; anulowanie, przedłużenie ważności i korekta vat_kind tylko ze zdarzeniem w voucher_events z tej samej transakcji; saldo tylko w dół na bonie aktywnym i ważnym, ze zdarzeniem redeemed i równe wartości początkowej minus suma wykorzystań; stan used dokładnie przy saldzie 0. Okres przechowywania: dane kupującej i obdarowanej (buyer_name, buyer_email, recipient_name, dedication) anonimizowane po 5 latach od końca roku, w którym bon wygasł albo został wykorzystany (okres przechowywania dokumentów podatkowych salonu, Ordynacja podatkowa; do potwierdzenia z doradcą); kwoty, saldo i daty razem z salonem (ON DELETE CASCADE + procedura usuwania salonu). Wyjątek (0042): właściciel tabel albo członek jego roli (login myhelper_svc) przy odtwarzaniu kopii (pg_restore --data-only) wstawia bon w stanie ze źródła (opłacony, wykorzystany, przeterminowany, anulowany); rola aplikacji (ścieżki salonu, myhelper_app) nie ma tego wyjątku.';
--> statement-breakpoint
COMMENT ON TABLE voucher_events IS 'Ślad audytowy bonu podarunkowego: rodzaj zdarzenia (wydanie, oznaczenie wpłaty, przedłużenie ważności, korekta rodzaju pod VAT, anulowanie, nowy kod przy ponownej wysyłce PDF, wysłanie PDF, wykorzystanie), poprzednia i nowa wartość (stan, data, rodzaj albo saldo w groszach; bez danych kupującej i bez kodu), kto (personel z id konta, kupująca, system) i kiedy (czas transakcji). Tylko dopisywanie: rola aplikacji SELECT, INSERT; wyzwalacz voucher_events_guard odrzuca UPDATE i DELETE poza kaskadą i procedurami usuwania. Retencja: razem z bonem i salonem. Wyjątek (0042): właściciel tabel albo członek jego roli (login myhelper_svc) przy odtwarzaniu kopii (pg_restore --data-only) wstawia zdarzenie z czasem źródła; rola aplikacji (ścieżki salonu, myhelper_app) nie ma tego wyjątku.';
--> statement-breakpoint
COMMENT ON TABLE client_consents IS 'Rejestr zgód klienta salonu (okienka, publikacja zdjęcia): cel, kanał, źródło, konto zapisującego (recorded_by, bez FK), wersja treści, czas udzielenia, potwierdzenia i wycofania, token wypisania i skrót tokenu potwierdzenia, wizyta rezerwacji (bez FK). Bez danych kontaktowych: telefon i e-mail są na karcie klienta. Zgoda aktywna = potwierdzona i niewycofana. Rola aplikacji: SELECT, INSERT i UPDATE tylko kolumn wycofania, potwierdzenia i tokenu potwierdzenia, bez DELETE; wyzwalacze client_consents_guard_update i client_consents_guard_delete pilnują niezmienności dowodu. Usunięcie karty: zgody wycofane (usuniecie_klienta), client_id = NULL. Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania salonu, scripts/delete-one-salon-sql.ts). Wyjątek (0042): właściciel tabel albo członek jego roli (login myhelper_svc) przy odtwarzaniu kopii (pg_restore --data-only) wstawia wiersz w stanie ze źródła (potwierdzony, wycofany, bez karty, decyzja o zdjęciu już usuniętym) bez reguł zapisu wyzwalacza client_consents_guard_update; reguły zmiany wiersza (UPDATE) obowiązują każdą rolę; rola aplikacji (ścieżki salonu, myhelper_app) nie ma tego wyjątku.';
--> statement-breakpoint
-- Kontrola w tej samej transakcji (nagłówek, punkt 5).
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  SELECT string_agg(x.t, ', ') INTO bad
  FROM (VALUES ('public.vouchers', 'vouchers_guard'),
               ('public.voucher_events', 'voucher_events_guard'),
               ('public.client_consents', 'client_consents_guard_update')) AS x(rel, t)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_trigger tg WHERE tg.tgrelid = x.rel::regclass AND tg.tgname = x.t AND tg.tgenabled = 'O'
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'bez włączonego wyzwalacza: %', bad;
  END IF;
  SELECT string_agg(x.f, ', ') INTO bad
  FROM (VALUES ('vouchers_guard', 'search_path=pg_catalog, public', 'MHV01'),
               ('voucher_events_guard', 'search_path=pg_catalog, public', 'MHV06'),
               ('client_consents_guard_update', 'search_path=pg_catalog', 'MHC01')) AS x(f, sp, code)
  WHERE NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
    WHERE ns.nspname = 'public' AND p.proname = x.f AND NOT p.prosecdef
      AND coalesce(p.proconfig @> ARRAY[x.sp], false)
      AND p.prosrc LIKE '%' || x.code || '%'
      AND p.prosrc LIKE '%pg_has_role(current_user, (SELECT c.relowner FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID), ''MEMBER'')%'
  );
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'funkcje bez SECURITY INVOKER, search_path albo reguły właściciela tabeli: %', bad;
  END IF;
  SELECT string_agg(f, ', ') INTO bad
  FROM unnest(ARRAY['public.vouchers_guard()', 'public.voucher_events_guard()', 'public.client_consents_guard_update()']) AS f
  WHERE has_function_privilege('public', f, 'EXECUTE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'funkcje wykonywalne przez PUBLIC: %', bad;
  END IF;
  -- Wyjątek tylko dla właściciela tabeli: rola aplikacji i jej login poza rolą właściciela.
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(t, ', ') INTO bad
    FROM unnest(ARRAY['public.vouchers', 'public.voucher_events', 'public.client_consents']) AS t
    WHERE pg_has_role(r, (SELECT relowner FROM pg_class WHERE oid = t::regclass), 'MEMBER');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% jest członkiem roli właściciela tabel: %', r, bad;
    END IF;
  END LOOP;
END
$$;
