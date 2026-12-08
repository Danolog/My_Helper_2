-- WARIANT: PRÓBA. Kończy się ROLLBACK i niczego nie usuwa (także uruchomiony bez BEGIN).
-- Miejsce: klon PITR. Na produkcji uruchamiamy plik delete-test-data.production.sql.
--
-- Usunięcie danych testowych: wszystko poza salonem demo i kontem demo.
-- Runbook: docs/runbook-usuniecie-danych-testowych.md. Plik wygenerowany przez
-- scripts/cleanup-test-data-render.ts ze scripts/cleanup-test-data-sql.ts; nie edytuj ręcznie.
--
-- Uruchamiaj CAŁY plik naraz (w Cloud SQL Studio „Run”, bez zaznaczania fragmentu),
-- jako właściciel tabel (myhelper_svc). Wynik: dwie tabele z liczbami
-- (cleanup_summary i cleanup_report), bez wierszy z bazy. Każda rozbieżność kontroli
-- kończy blok błędem „[cleanup] …” i niczego nie zmienia. Sam blok DO bez BEGIN i SET LOCAL
-- z tego pliku odmawia („[cleanup] Odmowa: blok uruchomiony poza transakcją pliku …”).
-- Id salonu demo i konta demo to stałe z repo (src/lib/demo-salon.ts,
-- scripts/seed-demo-constants.ts), nie dane klienta.

BEGIN;
SET LOCAL mh.cleanup_tx = 'on';
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL row_security = off;

DO $cleanup$
DECLARE
  rehearsal constant boolean := true;
  variant_label constant text := 'PRÓBA';
  demo_salon constant uuid := '00000000-0000-4000-8000-d00000000001';
  demo_user constant text := 'demo-owner-user-id-00001';
  max_non_demo_salons constant int := 2;
  max_users_outside_demo constant int := 10;
  -- Kolejność: tabela podrzędna przed tabelą, na którą wskazuje. Warunek: wiersz do usunięcia
  -- (alias t). Warunek false = tabela wyłączona, blok sprawdza tylko, że się nie zmieniła.
  plan constant text[][] := ARRAY[
    ['photo_albums', $w$NOT ((t.photo_id IS NOT NULL OR t.album_id IS NOT NULL) AND (t.photo_id IS NULL OR EXISTS (SELECT 1 FROM public.gallery_photos p WHERE p.id = t.photo_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.album_id IS NULL OR EXISTS (SELECT 1 FROM public.albums p WHERE p.id = t.album_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['loyalty_transactions', $w$NOT ((t.loyalty_id IS NOT NULL OR t.appointment_id IS NOT NULL) AND (t.loyalty_id IS NULL OR EXISTS (SELECT 1 FROM public.loyalty_points p WHERE p.id = t.loyalty_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.appointment_id IS NULL OR EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['employee_commissions', $w$NOT ((t.employee_id IS NOT NULL OR t.appointment_id IS NOT NULL) AND (t.employee_id IS NULL OR EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.appointment_id IS NULL OR EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['employee_service_prices', $w$NOT ((t.employee_id IS NOT NULL OR t.service_id IS NOT NULL) AND (t.employee_id IS NULL OR EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.service_id IS NULL OR EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['employee_services', $w$NOT ((t.employee_id IS NOT NULL OR t.service_id IS NOT NULL) AND (t.employee_id IS NULL OR EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.service_id IS NULL OR EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['service_products', $w$NOT ((t.service_id IS NOT NULL OR t.product_id IS NOT NULL) AND (t.service_id IS NULL OR EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.product_id IS NULL OR EXISTS (SELECT 1 FROM public.products p WHERE p.id = t.product_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['appointment_materials', $w$NOT ((t.appointment_id IS NOT NULL OR t.product_id IS NOT NULL) AND (t.appointment_id IS NULL OR EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.product_id IS NULL OR EXISTS (SELECT 1 FROM public.products p WHERE p.id = t.product_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['product_usage', $w$NOT ((t.product_id IS NOT NULL OR t.appointment_id IS NOT NULL) AND (t.product_id IS NULL OR EXISTS (SELECT 1 FROM public.products p WHERE p.id = t.product_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)) AND (t.appointment_id IS NULL OR EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['treatment_history', $w$NOT ((t.appointment_id IS NOT NULL) AND (t.appointment_id IS NULL OR EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['voucher_redemptions', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['voucher_events', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['vouchers', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['voucher_definitions', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['appointment_access_tokens', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['deposit_status_events', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['deposit_payments', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['fiscal_receipts', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['invoices', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['reviews', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['waiting_list', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['time_blocks', $w$NOT ((t.employee_id IS NOT NULL) AND (t.employee_id IS NULL OR EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['work_schedules', $w$NOT ((t.employee_id IS NOT NULL) AND (t.employee_id IS NULL OR EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['subscription_payments', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['salon_subscriptions', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['marketing_consents', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['slot_offer_sends', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['client_consents', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['salon_signup_sources', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['onboarding_events', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['loyalty_points', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['notifications', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['ai_conversations', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['promo_codes', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['promotions', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['gallery_photos', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['visit_photos', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['appointments', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['albums', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['service_variants', $w$NOT ((t.service_id IS NOT NULL) AND (t.service_id IS NULL OR EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = '00000000-0000-4000-8000-d00000000001'::uuid)))$w$],
    ['services', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['service_categories', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['products', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['product_categories', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['clients', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['client_imports', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['employees', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['ai_generated_media', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['newsletters', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['scheduled_posts', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['salon_slug_history', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['legal_acceptances', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid OR t.user_id IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['owner_marketing_consents', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid OR t.user_id IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['favorite_salons', $w$t.salon_id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid OR t.client_user_id IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['salons', $w$t.id IS DISTINCT FROM '00000000-0000-4000-8000-d00000000001'::uuid$w$],
    ['session', $w$t.user_id IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['account', $w$t.user_id IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['temporary_access', $w$t.user_id IS DISTINCT FROM 'demo-owner-user-id-00001'::text OR t.granted_by IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['push_subscriptions', $w$t.user_id IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['verification', $w$t.id IS DISTINCT FROM 'demo-owner-email-verify-001'::text$w$],
    ['user', $w$t.id IS DISTINCT FROM 'demo-owner-user-id-00001'::text$w$],
    ['sms_provider_deletions', $w$false$w$],
    ['visit_photo_audit_events', $w$false$w$],
    ['subscription_plans', $w$false$w$],
    ['auth_rate_limit', $w$false$w$]
  ];
  n_tables constant int := array_length(plan, 1);
  tables text[] := ARRAY[]::text[];
  bad text;
  i int;
  n bigint;
  h text;
  to_delete bigint[] := ARRAY[]::bigint[];
  keep_n_before bigint[] := ARRAY[]::bigint[];
  keep_h_before text[] := ARRAY[]::text[];
  deleted bigint[] := ARRAY[]::bigint[];
  keep_n_after bigint[] := ARRAY[]::bigint[];
  non_demo_salons bigint;
  users_outside_demo bigint;
  c_salons bigint;
  c_appointments bigint;
  c_clients bigint;
  c_acceptances bigint;
  c_demo_salon bigint;
  c_demo_user bigint;
  sms_queued bigint;
BEGIN
  -- 0. Tylko w transakcji pliku (BEGIN i SET LOCAL wyżej); inaczej odmowa przed czymkolwiek.
  IF current_setting('mh.cleanup_tx', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '[cleanup] Odmowa: blok uruchomiony poza transakcją pliku (zaznaczony fragment albo tryb autocommit)';
  END IF;

  FOR i IN 1..n_tables LOOP
    tables := tables || plan[i][1];
  END LOOP;

  -- 1. Rola, inwentarz, wyzwalacze (przed jakimkolwiek odczytem danych).
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public' AND c.relname = ANY (tables)
     AND pg_get_userbyid(c.relowner) <> current_user;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: rola połączenia nie jest właścicielem tabel: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname, ', ' ORDER BY ns.nspname, c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p')
     AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
     -- pg_toast% obejmuje też pg_toast_temp_N; tabele tymczasowe innych sesji (pg_temp_N) to nie inwentarz.
     AND ns.nspname NOT LIKE 'pg_toast%'
     AND ns.nspname NOT LIKE 'pg\_temp\_%'
     AND ns.nspname || '.' || c.relname <> 'drizzle.__drizzle_migrations'
     AND NOT (ns.nspname = 'public' AND c.relname = ANY (tables));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: tabele spoza listy bloku: %', bad;
  END IF;

  SELECT string_agg(t, ', ' ORDER BY t) INTO bad
    FROM unnest(tables) AS t
   WHERE to_regclass(format('public.%I', t)) IS NULL;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: brak tabel z listy bloku: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname || '.' || tg.tgname, ', ' ORDER BY ns.nspname, c.relname, tg.tgname) INTO bad
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE NOT tg.tgisinternal
     AND (ns.nspname || '.' || c.relname || '.' || tg.tgname) NOT IN ('public.client_consents.client_consents_guard_delete', 'public.client_consents.client_consents_guard_update', 'public.gallery_photos.gallery_photos_consent_guard', 'public.visit_photo_audit_events.visit_photo_audit_events_guard', 'public.visit_photos.visit_photos_consent_guard', 'public.voucher_events.voucher_events_guard', 'public.vouchers.vouchers_guard');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[cleanup] Odmowa: wyzwalacze użytkownika: %', bad;
  END IF;

  -- 2. Blokada zapisu wszystkich tabel z listy do końca transakcji (odczyty aplikacji działają).
  EXECUTE (SELECT 'LOCK TABLE ' || string_agg(format('public.%I', t), ', ') || ' IN SHARE MODE' FROM unnest(tables) AS t);

  -- 3. Stan przed: salon demo, konto demo, limity salonów i kont, liczby i skróty.
  SELECT count(*) INTO n FROM public.salons WHERE id = demo_salon AND owner_id = demo_user;
  IF n <> 1 THEN
    RAISE EXCEPTION '[cleanup] Odmowa: salon demo nie istnieje albo nie należy do konta demo (wierszy: %)', n;
  END IF;
  SELECT count(*) INTO n FROM public."user" WHERE id = demo_user;
  IF n <> 1 THEN
    RAISE EXCEPTION '[cleanup] Odmowa: brak konta demo (wierszy: %)', n;
  END IF;
  SELECT count(*) INTO non_demo_salons FROM public.salons WHERE id IS DISTINCT FROM demo_salon;
  IF non_demo_salons > max_non_demo_salons THEN
    RAISE EXCEPTION '[cleanup] Odmowa: salonów poza demo jest %, limit bloku to % (możliwe prawdziwe salony)',
      non_demo_salons, max_non_demo_salons;
  END IF;
  SELECT count(*) INTO users_outside_demo FROM public."user" WHERE id IS DISTINCT FROM demo_user;
  IF users_outside_demo > max_users_outside_demo THEN
    RAISE EXCEPTION '[cleanup] Odmowa: kont poza demo jest %, limit bloku to % (możliwe prawdziwe konta)',
      users_outside_demo, max_users_outside_demo;
  END IF;

  -- Kolejka usunięć u dostawcy SMS: identyfikatory SMS-ów salonów testowych, zanim znikną
  -- z notifications (przed stanem „przed”, więc kolejka liczy się jak tabela bez zmian).
  EXECUTE $sms$
    INSERT INTO public.sms_provider_deletions (salon_id, notification_id, provider, provider_message_id, message_created_at, source)
    SELECT n.salon_id, n.id, n.provider, n.provider_message_id, n.created_at, 'test_data_deleted'
    FROM public.notifications n
    WHERE n.provider IN ('justsend', 'smsapi')
      AND (n.salon_id IS DISTINCT FROM $1)
    ON CONFLICT (notification_id) DO NOTHING
  $sms$ USING demo_salon;
  GET DIAGNOSTICS sms_queued = ROW_COUNT;

  FOR i IN 1..n_tables LOOP
    EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n;
    to_delete := to_delete || n;
    EXECUTE format(
      'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE NOT (%s)',
      ',', '', plan[i][1], plan[i][2]) INTO n, h;
    keep_n_before := keep_n_before || n;
    keep_h_before := keep_h_before || h;
  END LOOP;

  -- 4. Usunięcie i kontrole. W próbie podtransakcja kończy się wyjątkiem-wartownikiem,
  --    który wycofuje usunięcie; liczby zostają w zmiennych.
  BEGIN
    FOR i IN 1..n_tables LOOP
      IF plan[i][2] = 'false' THEN
        deleted := deleted || 0::bigint;
        CONTINUE;
      END IF;
      EXECUTE format('DELETE FROM public.%I AS t WHERE %s', plan[i][1], plan[i][2]);
      GET DIAGNOSTICS n = ROW_COUNT;
      deleted := deleted || n;
    END LOOP;

    FOR i IN 1..n_tables LOOP
      IF deleted[i] <> to_delete[i] THEN
        RAISE EXCEPTION '[cleanup] Rozbieżność: %: usunięto %, do usunięcia było % (kaskada albo zmiana w trakcie)',
          plan[i][1], deleted[i], to_delete[i];
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n;
      IF n <> 0 THEN
        RAISE EXCEPTION '[cleanup] Rozbieżność: %: po usunięciu zostało % wierszy do usunięcia', plan[i][1], n;
      END IF;
      EXECUTE format(
        'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE NOT (%s)',
        ',', '', plan[i][1], plan[i][2]) INTO n, h;
      IF n <> keep_n_before[i] OR h <> keep_h_before[i] THEN
        RAISE EXCEPTION '[cleanup] Rozbieżność: %: wiersze, które zostają (demo albo tabela wyłączona), zmieniły się (przed %, po %)',
          plan[i][1], keep_n_before[i], n;
      END IF;
      keep_n_after := keep_n_after || n;
    END LOOP;

    -- Odczyt kontrolny z procedury 1a, w tej samej transakcji.
    SELECT count(*) INTO c_salons FROM public.salons WHERE id <> demo_salon;
    SELECT count(*) INTO c_appointments FROM public.appointments WHERE salon_id <> demo_salon;
    SELECT count(*) INTO c_clients FROM public.clients WHERE salon_id <> demo_salon;
    SELECT count(*) INTO c_acceptances FROM public.legal_acceptances WHERE salon_id <> demo_salon;
    SELECT count(*) INTO c_demo_salon FROM public.salons WHERE id = demo_salon AND owner_id = demo_user;
    SELECT count(*) INTO c_demo_user FROM public."user" WHERE id = demo_user;
    IF c_salons <> 0 OR c_appointments <> 0 OR c_clients <> 0 OR c_acceptances <> 0
       OR c_demo_salon <> 1 OR c_demo_user <> 1 THEN
      RAISE EXCEPTION '[cleanup] Rozbieżność: odczyt 1a salony=% wizyty=% klienci=% akceptacje=% salon_demo=% konto_demo=%',
        c_salons, c_appointments, c_clients, c_acceptances, c_demo_salon, c_demo_user;
    END IF;

    IF rehearsal THEN
      RAISE EXCEPTION USING ERRCODE = 'MHP01', MESSAGE = '[cleanup] próba: wycofanie usunięcia';
    END IF;
  EXCEPTION WHEN SQLSTATE 'MHP01' THEN
    -- Tylko wartownik próby; każdy inny błąd przerywa cały blok.
    NULL;
  END;

  -- 5. Próba: dowód, że wycofanie zadziałało (liczby jak przed blokiem).
  IF rehearsal THEN
    FOR i IN 1..n_tables LOOP
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n;
      IF n <> to_delete[i] THEN
        RAISE EXCEPTION '[cleanup] Próba nie wycofała usunięcia: % (przed %, teraz %)', plan[i][1], to_delete[i], n;
      END IF;
    END LOOP;
  END IF;

  -- 6. Wynik: tylko liczby i nazwy tabel.
  CREATE TEMP TABLE cleanup_summary (
    wariant text, salony_poza_demo_przed bigint, konta_poza_demo_przed bigint, usuniete_razem bigint,
    po_salony bigint, po_wizyty bigint, po_klienci bigint, po_akceptacje bigint,
    po_salon_demo bigint, po_konto_demo bigint, tabele bigint, kolejka_sms_dostawcy bigint
  ) ON COMMIT DROP;
  CREATE TEMP TABLE cleanup_report (
    lp int, tabela text, do_usuniecia bigint, usuniete bigint, zostaje_przed bigint, zostaje_po bigint
  ) ON COMMIT DROP;
  FOR i IN 1..n_tables LOOP
    INSERT INTO cleanup_report VALUES (i, plan[i][1], to_delete[i], deleted[i], keep_n_before[i], keep_n_after[i]);
  END LOOP;
  INSERT INTO cleanup_summary VALUES (
    variant_label, non_demo_salons, users_outside_demo, (SELECT sum(x) FROM unnest(deleted) AS x),
    c_salons, c_appointments, c_clients, c_acceptances, c_demo_salon, c_demo_user, n_tables, sms_queued
  );
END
$cleanup$;

SELECT * FROM cleanup_summary;
SELECT * FROM cleanup_report ORDER BY lp;

ROLLBACK;  -- PRÓBA: zawsze ROLLBACK. Nie zmieniaj na COMMIT, na produkcję jest osobny plik.
