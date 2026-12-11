-- WARIANT: PRODUKCJA. Kończy się COMMIT: dane salonu znikają NA STAŁE.
-- Warunki przed uruchomieniem: potwierdzenie z adresu konta, kopia faktur i danych wysłana (albo pisemna rezygnacja)
-- i zielona próba na klonie z tymi samymi id. Bez nich nie uruchamiaj.
--
-- Usunięcie jednego salonu na jego prośbę (regulamin pkt 6.4 i 6.6).
-- Runbook: docs/runbook-usuniecie-jednego-salonu.md. Plik wygenerowany przez
-- scripts/delete-one-salon-render.ts ze scripts/delete-one-salon-sql.ts; nie edytuj w repo.
--
-- PRZED URUCHOMIENIEM wpisz w edytorze Studio dwie stałe w bloku niżej: salon_input (id salonu)
-- i owner_input (id konta właściciela), obie z odczytu weryfikacji z runbooka. Pliku
-- z wpisanymi id nie zapisuj w repo. Bez podmiany znaczników blok odmawia.
--
-- Uruchamiaj CAŁY plik naraz (w Cloud SQL Studio „Run”, bez zaznaczania fragmentu),
-- jako właściciel tabel (myhelper_svc). Wynik: dwie tabele z liczbami
-- (delete_salon_summary i delete_salon_report), bez wierszy z bazy. Każda rozbieżność
-- kończy blok błędem „[delete-salon] …” i niczego nie zmienia.
-- Id salonu demo i konta demo to stałe z repo (src/lib/demo-salon.ts,
-- scripts/seed-demo-constants.ts): blok odmawia ich usunięcia.

BEGIN;
SET LOCAL mh.delete_salon_tx = 'on';
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
SET LOCAL row_security = off;

DO $delete_salon$
DECLARE
  rehearsal constant boolean := false;
  -- Czas bloku do rejestru usunięć (próg przeglądu skali w runbooku).
  started constant timestamptz := clock_timestamp();
  variant_label constant text := 'PRODUKCJA';
  -- Wpisz id z odczytu weryfikacji (runbook, krok 2). Tylko te dwie linie się zmieniają.
  salon_input constant text := '<ID_SALONU>';
  owner_input constant text := '<ID_KONTA_WLASCICIELA>';
  demo_salon constant uuid := '00000000-0000-4000-8000-d00000000001';
  demo_user constant text := 'demo-owner-user-id-00001';
  -- Kolejność: tabela podrzędna przed tabelą, na którą wskazuje. Kolumny: tabela, warunek
  -- usunięcia, warunek anonimizacji, przypisania SET, warunek po anonimizacji (alias t,
  -- $1 = id salonu). false = brak tej akcji; wiersze poza obiema akcjami muszą zostać bez zmian.
  plan constant text[][] := ARRAY[
    ['photo_albums', $w$EXISTS (SELECT 1 FROM public.gallery_photos p WHERE p.id = t.photo_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.albums p WHERE p.id = t.album_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['loyalty_transactions', $w$EXISTS (SELECT 1 FROM public.loyalty_points p WHERE p.id = t.loyalty_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['employee_commissions', $w$EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['employee_service_prices', $w$EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.service_variants v JOIN public.services p ON p.id = v.service_id WHERE v.id = t.variant_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['employee_services', $w$EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['service_products', $w$EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.products p WHERE p.id = t.product_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['appointment_materials', $w$EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.products p WHERE p.id = t.product_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['product_usage', $w$EXISTS (SELECT 1 FROM public.products p WHERE p.id = t.product_id AND p.salon_id = $1) OR EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['treatment_history', $w$EXISTS (SELECT 1 FROM public.appointments p WHERE p.id = t.appointment_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['voucher_redemptions', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['voucher_events', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['vouchers', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['voucher_definitions', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['appointment_access_tokens', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['deposit_status_events', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['deposit_payments', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['fiscal_receipts', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['invoices', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['reviews', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['waiting_list', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['time_blocks', $w$EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['work_schedules', $w$EXISTS (SELECT 1 FROM public.employees p WHERE p.id = t.employee_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['salon_subscriptions', $w$t.salon_id = $1 AND NOT EXISTS (SELECT 1 FROM public.subscription_payments d WHERE d.subscription_id = t.id)$w$, $w$t.salon_id = $1 AND EXISTS (SELECT 1 FROM public.subscription_payments d WHERE d.subscription_id = t.id)$w$, $w$status = 'canceled', canceled_at = coalesce(t.canceled_at, now()), scheduled_plan_id = NULL, scheduled_change_at = NULL, pilot_set_by = NULL$w$, $w$t.status = 'canceled' AND t.canceled_at IS NOT NULL AND t.scheduled_plan_id IS NULL AND t.scheduled_change_at IS NULL AND t.pilot_set_by IS NULL$w$],
    ['marketing_consents', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['slot_offer_sends', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['client_consents', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['salon_signup_sources', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['onboarding_events', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['loyalty_points', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['notifications', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['ai_conversations', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['promo_codes', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['promotions', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['gallery_photos', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['visit_photos', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['appointments', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['albums', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['service_variants', $w$EXISTS (SELECT 1 FROM public.services p WHERE p.id = t.service_id AND p.salon_id = $1)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['services', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['service_categories', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['products', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['product_categories', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['clients', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['client_imports', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['employees', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['ai_generated_media', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['newsletters', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['scheduled_posts', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['salon_slug_history', $w$t.salon_id = $1$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['favorite_salons', $w$t.salon_id = $1 OR t.client_user_id IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['salons', $w$t.id = $1 AND NOT EXISTS (SELECT 1 FROM public.subscription_payments d WHERE d.salon_id = t.id)$w$, $w$t.id = $1 AND EXISTS (SELECT 1 FROM public.subscription_payments d WHERE d.salon_id = t.id)$w$, $w$name = 'Salon usunięty', phone = NULL, email = NULL, address = NULL, industry_type = NULL, settings_json = '{}'::jsonb, owner_id = NULL, slug = NULL, updated_at = now()$w$, $w$t.name = 'Salon usunięty' AND t.phone IS NULL AND t.email IS NULL AND t.address IS NULL AND t.industry_type IS NULL AND t.settings_json = '{}'::jsonb AND t.owner_id IS NULL AND t.slug IS NULL$w$],
    ['owner_marketing_consents', $w$false$w$, $w$t.user_id IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$revoked_at = coalesce(t.revoked_at, now())$w$, $w$t.revoked_at IS NOT NULL$w$],
    ['session', $w$t.user_id IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['account', $w$t.user_id IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['temporary_access', $w$t.user_id IN (SELECT id FROM pg_temp.delete_salon_users) OR t.granted_by IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['push_subscriptions', $w$t.user_id IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['verification', $w$lower(t.identifier) IN (SELECT lower(email) FROM pg_temp.delete_salon_users) OR t.value IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['user', $w$t.id IN (SELECT id FROM pg_temp.delete_salon_users)$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['subscription_payments', $w$false$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['legal_acceptances', $w$false$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['sms_provider_deletions', $w$false$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['visit_photo_audit_events', $w$false$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['subscription_plans', $w$false$w$, $w$false$w$, $w$$w$, $w$true$w$],
    ['auth_rate_limit', $w$false$w$, $w$false$w$, $w$$w$, $w$true$w$]
  ];
  n_tables constant int := array_length(plan, 1);
  tables text[] := ARRAY[]::text[];
  target_salon uuid;
  bad text;
  i int;
  n bigint;
  h text;
  to_delete bigint[] := ARRAY[]::bigint[];
  to_anonymize bigint[] := ARRAY[]::bigint[];
  target_h_before text[] := ARRAY[]::text[];
  other_n_before bigint[] := ARRAY[]::bigint[];
  other_h_before text[] := ARRAY[]::text[];
  deleted bigint[] := ARRAY[]::bigint[];
  anonymized bigint[] := ARRAY[]::bigint[];
  other_n_after bigint[] := ARRAY[]::bigint[];
  candidates bigint;
  users_to_delete bigint;
  c_salon_rows bigint;
  c_salon_with_data bigint;
  c_appointments bigint;
  c_clients bigint;
  c_employees bigint;
  c_slugs bigint;
  c_users bigint;
  c_demo_salon bigint;
  c_invoices bigint;
  c_subscription_payments bigint;
  sms_queued bigint;
BEGIN
  -- 0. Tylko w transakcji pliku (BEGIN i SET LOCAL wyżej); inaczej odmowa przed czymkolwiek.
  IF current_setting('mh.delete_salon_tx', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: blok uruchomiony poza transakcją pliku (zaznaczony fragment albo tryb autocommit)';
  END IF;

  -- 1. Wpisane id: format i zakaz salonu demo (przed jakimkolwiek odczytem danych).
  IF salon_input !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon_input to nie id salonu (wpisz uuid z odczytu weryfikacji)';
  END IF;
  IF owner_input = '' OR owner_input ~ '[<>[:space:]]' THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: owner_input to nie id konta (wpisz id właściciela z odczytu weryfikacji)';
  END IF;
  target_salon := salon_input::uuid;
  IF target_salon = demo_salon OR owner_input = demo_user THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon demo i konto demo nie są usuwane tym blokiem';
  END IF;

  FOR i IN 1..n_tables LOOP
    tables := tables || plan[i][1];
  END LOOP;

  -- 2. Rola, inwentarz, wyzwalacze.
  SELECT string_agg(c.relname, ', ' ORDER BY c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE ns.nspname = 'public' AND c.relname = ANY (tables)
     AND pg_get_userbyid(c.relowner) <> current_user;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: rola połączenia nie jest właścicielem tabel: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname, ', ' ORDER BY ns.nspname, c.relname) INTO bad
    FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p')
     AND ns.nspname NOT IN ('pg_catalog', 'information_schema')
     -- pg_toast% obejmuje też pg_toast_temp_N; tabele tymczasowe sesji (pg_temp_N) to nie inwentarz.
     AND ns.nspname NOT LIKE 'pg_toast%'
     AND ns.nspname NOT LIKE 'pg\_temp\_%'
     AND ns.nspname || '.' || c.relname <> 'drizzle.__drizzle_migrations'
     AND NOT (ns.nspname = 'public' AND c.relname = ANY (tables));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: tabele spoza listy bloku: %', bad;
  END IF;

  SELECT string_agg(t, ', ' ORDER BY t) INTO bad
    FROM unnest(tables) AS t
   WHERE to_regclass(format('public.%I', t)) IS NULL;
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: brak tabel z listy bloku: %', bad;
  END IF;

  SELECT string_agg(ns.nspname || '.' || c.relname || '.' || tg.tgname, ', ' ORDER BY ns.nspname, c.relname, tg.tgname) INTO bad
    FROM pg_trigger tg
    JOIN pg_class c ON c.oid = tg.tgrelid
    JOIN pg_namespace ns ON ns.oid = c.relnamespace
   WHERE NOT tg.tgisinternal
     AND (ns.nspname || '.' || c.relname || '.' || tg.tgname) NOT IN ('public.client_consents.client_consents_guard_delete', 'public.client_consents.client_consents_guard_update', 'public.gallery_photos.gallery_photos_consent_guard', 'public.visit_photo_audit_events.visit_photo_audit_events_guard', 'public.visit_photos.visit_photos_consent_guard', 'public.voucher_events.voucher_events_guard', 'public.vouchers.vouchers_guard');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: wyzwalacze użytkownika: %', bad;
  END IF;

  -- 3. Blokada zapisu wszystkich tabel z listy do końca transakcji (odczyty aplikacji działają).
  EXECUTE (SELECT 'LOCK TABLE ' || string_agg(format('public.%I', t), ', ') || ' IN SHARE MODE' FROM unnest(tables) AS t);

  -- 4. Salon: dokładnie jeden wiersz o tym id i z tym właścicielem; brak paragonów fiskalnych
  --    i subskrypcji u dostawcy płatności.
  SELECT count(*) INTO n FROM public.salons WHERE id = target_salon AND owner_id = owner_input;
  IF n <> 1 THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon o tym id nie istnieje albo nie należy do tego konta (wierszy: %)', n;
  END IF;
  SELECT count(*) INTO n FROM public.fiscal_receipts WHERE salon_id = target_salon;
  IF n <> 0 THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon ma paragony fiskalne (%); ich eksport i usunięcie wprowadzi dopiero funkcja paragonów', n;
  END IF;
  -- Subskrypcja Stripe: dostawca dalej pobierałby opłaty, a identyfikator klienta prowadzi
  -- do danych osobowych u dostawcy. Najpierw anulowanie i usunięcie klienta w Stripe.
  SELECT count(*) INTO n FROM public.salon_subscriptions
   WHERE salon_id = target_salon AND (stripe_subscription_id IS NOT NULL OR stripe_customer_id IS NOT NULL);
  IF n <> 0 THEN
    RAISE EXCEPTION '[delete-salon] Odmowa: salon ma subskrypcję Stripe; najpierw anulowanie i usunięcie klienta u dostawcy';
  END IF;

  -- 5. Konta do usunięcia (reguła z runbooka), liczone raz, przed jakąkolwiek zmianą.
  CREATE TEMP TABLE delete_salon_users (id text PRIMARY KEY, email text NOT NULL) ON COMMIT DROP;
  EXECUTE $rule$
    INSERT INTO pg_temp.delete_salon_users (id, email)
    SELECT u.id, u.email FROM public."user" u
     WHERE u.id IS DISTINCT FROM $3
       AND (u.id = $2 OR u.id IN (SELECT e.user_id FROM public.employees e WHERE e.salon_id = $1))
       AND NOT EXISTS (SELECT 1 FROM public.salons s WHERE s.owner_id = u.id AND s.id <> $1)
       AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = u.id AND e.salon_id <> $1)
       AND NOT EXISTS (SELECT 1 FROM public.appointments a WHERE a.booked_by_user_id = u.id AND a.salon_id <> $1)
       AND NOT EXISTS (SELECT 1 FROM public.waiting_list w WHERE w.created_by_user_id = u.id AND w.salon_id <> $1)
       AND NOT EXISTS (SELECT 1 FROM public.favorite_salons f WHERE f.client_user_id = u.id AND f.salon_id <> $1)
       AND NOT EXISTS (SELECT 1 FROM public.legal_acceptances l WHERE l.user_id = u.id AND l.salon_id <> $1)
       AND NOT EXISTS (SELECT 1 FROM public.salon_subscriptions ps WHERE ps.pilot_set_by = u.id AND ps.salon_id <> $1)
  $rule$ USING target_salon, owner_input, demo_user;
  GET DIAGNOSTICS users_to_delete = ROW_COUNT;
  SELECT count(*) INTO candidates FROM public."user" u
   WHERE u.id = owner_input OR u.id IN (SELECT e.user_id FROM public.employees e WHERE e.salon_id = target_salon);

  -- 5a. Kolejka usunięć u dostawcy SMS: identyfikatory SMS-ów salonu, zanim znikną
  --     z notifications (przed stanem „przed”, więc kolejka liczy się jak tabela bez zmian).
  EXECUTE $sms$
    INSERT INTO public.sms_provider_deletions (salon_id, notification_id, provider, provider_message_id, message_created_at, source)
    SELECT n.salon_id, n.id, n.provider, n.provider_message_id, n.created_at, 'salon_deleted'
    FROM public.notifications n
    WHERE n.provider IN ('justsend', 'smsapi')
      AND (n.salon_id = $1)
    ON CONFLICT (notification_id) DO NOTHING
  $sms$ USING target_salon;
  GET DIAGNOSTICS sms_queued = ROW_COUNT;

  -- 6. Stan przed: liczby do usunięcia i do anonimizacji, skrót wierszy salonu, liczba i skrót
  --    wszystkich pozostałych wierszy (inne salony, inne konta, tabele wspólne).
  FOR i IN 1..n_tables LOOP
    EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n USING target_salon;
    to_delete := to_delete || n;
    EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][3]) INTO n USING target_salon;
    to_anonymize := to_anonymize || n;
    EXECUTE format(
      'SELECT coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE (%s) OR (%s)',
      ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO h USING target_salon;
    target_h_before := target_h_before || h;
    EXECUTE format(
      'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE ((%s) OR (%s)) IS NOT TRUE',
      ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO n, h USING target_salon;
    other_n_before := other_n_before || n;
    other_h_before := other_h_before || h;
  END LOOP;

  -- 7. Anonimizacja, usunięcie i kontrole. W próbie podtransakcja kończy się
  --    wyjątkiem-wartownikiem, który wycofuje zmiany; liczby zostają w zmiennych.
  BEGIN
    FOR i IN 1..n_tables LOOP
      IF plan[i][3] = 'false' THEN
        anonymized := anonymized || 0::bigint;
        CONTINUE;
      END IF;
      EXECUTE format('UPDATE public.%I AS t SET %s WHERE %s', plan[i][1], plan[i][4], plan[i][3]) USING target_salon;
      GET DIAGNOSTICS n = ROW_COUNT;
      anonymized := anonymized || n;
    END LOOP;

    FOR i IN 1..n_tables LOOP
      IF plan[i][2] = 'false' THEN
        deleted := deleted || 0::bigint;
        CONTINUE;
      END IF;
      EXECUTE format('DELETE FROM public.%I AS t WHERE %s', plan[i][1], plan[i][2]) USING target_salon;
      GET DIAGNOSTICS n = ROW_COUNT;
      deleted := deleted || n;
    END LOOP;

    FOR i IN 1..n_tables LOOP
      IF deleted[i] <> to_delete[i] OR anonymized[i] <> to_anonymize[i] THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: usunięto % z %, zanonimizowano % z % (kaskada albo zmiana w trakcie)',
          plan[i][1], deleted[i], to_delete[i], anonymized[i], to_anonymize[i];
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n USING target_salon;
      IF n <> 0 THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: po usunięciu zostało % wierszy do usunięcia', plan[i][1], n;
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][3]) INTO n USING target_salon;
      IF n <> to_anonymize[i] THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: zostało % zanonimizowanych wierszy, oczekiwano %', plan[i][1], n, to_anonymize[i];
      END IF;
      EXECUTE format('SELECT count(*) FROM public.%I t WHERE (%s) AND (%s) IS NOT TRUE', plan[i][1], plan[i][3], plan[i][5])
        INTO n USING target_salon;
      IF n <> 0 THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: % wierszy bez pełnej anonimizacji', plan[i][1], n;
      END IF;
      EXECUTE format(
        'SELECT count(*), coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE ((%s) OR (%s)) IS NOT TRUE',
        ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO n, h USING target_salon;
      IF n <> other_n_before[i] OR h <> other_h_before[i] THEN
        RAISE EXCEPTION '[delete-salon] Rozbieżność: %: wiersze innych salonów i kont zmieniły się (przed %, po %)',
          plan[i][1], other_n_before[i], n;
      END IF;
      other_n_after := other_n_after || n;
    END LOOP;

    -- Odczyt kontrolny w tej samej transakcji: po salonie zostają tylko płatności abonamentu.
    SELECT count(*) INTO c_salon_rows FROM public.salons WHERE id = target_salon;
    SELECT count(*) INTO c_salon_with_data FROM public.salons
     WHERE id = target_salon AND (owner_id IS NOT NULL OR slug IS NOT NULL OR name <> 'Salon usunięty');
    SELECT count(*) INTO c_appointments FROM public.appointments WHERE salon_id = target_salon;
    SELECT count(*) INTO c_clients FROM public.clients WHERE salon_id = target_salon;
    SELECT count(*) INTO c_employees FROM public.employees WHERE salon_id = target_salon;
    SELECT count(*) INTO c_slugs FROM public.salon_slug_history WHERE salon_id = target_salon;
    SELECT count(*) INTO c_users FROM public."user" WHERE id IN (SELECT id FROM pg_temp.delete_salon_users);
    SELECT count(*) INTO c_demo_salon FROM public.salons WHERE id = demo_salon AND owner_id = demo_user;
    SELECT count(*) INTO c_invoices FROM public.invoices WHERE salon_id = target_salon;
    SELECT count(*) INTO c_subscription_payments FROM public.subscription_payments WHERE salon_id = target_salon;
    IF c_salon_with_data <> 0 OR c_appointments <> 0 OR c_clients <> 0 OR c_employees <> 0 OR c_slugs <> 0
       OR c_users <> 0 OR c_invoices <> 0
       OR c_salon_rows <> (CASE WHEN c_subscription_payments > 0 THEN 1 ELSE 0 END) THEN
      RAISE EXCEPTION '[delete-salon] Rozbieżność: odczyt po salon=% salon_z_danymi=% wizyty=% klienci=% pracownicy=% adresy=% konta=% faktury=%',
        c_salon_rows, c_salon_with_data, c_appointments, c_clients, c_employees, c_slugs, c_users, c_invoices;
    END IF;

    IF rehearsal THEN
      RAISE EXCEPTION USING ERRCODE = 'MHP02', MESSAGE = '[delete-salon] próba: wycofanie zmian';
    END IF;
  EXCEPTION WHEN SQLSTATE 'MHP02' THEN
    -- Tylko wartownik próby; każdy inny błąd przerywa cały blok.
    NULL;
  END;

  -- 8. Próba: dowód, że wycofanie zadziałało (wiersze salonu i kont jak przed blokiem).
  IF rehearsal THEN
    FOR i IN 1..n_tables LOOP
      EXECUTE format(
        'SELECT coalesce(md5(string_agg(md5(t::text), %L ORDER BY md5(t::text))), %L) FROM public.%I t WHERE (%s) OR (%s)',
        ',', '', plan[i][1], plan[i][2], plan[i][3]) INTO h USING target_salon;
      IF h <> target_h_before[i] THEN
        RAISE EXCEPTION '[delete-salon] Próba nie wycofała zmian: %', plan[i][1];
      END IF;
    END LOOP;
  END IF;

  -- 9. Wynik: tylko liczby i nazwy tabel (bez id, nazw i adresów).
  CREATE TEMP TABLE delete_salon_summary (
    wariant text, konta_kandydaci bigint, konta_do_usuniecia bigint, konta_zachowane bigint,
    usuniete_razem bigint, zanonimizowane_razem bigint, salon_zachowany_bez_danych bigint,
    zachowane_platnosci_subskrypcji bigint,
    po_wizyty bigint, po_klienci bigint, po_pracownicy bigint, po_adresy bigint, po_konta bigint, po_faktury bigint,
    po_salon_demo bigint, tabele bigint, czas_bloku_s numeric, kolejka_sms_dostawcy bigint
  ) ON COMMIT DROP;
  CREATE TEMP TABLE delete_salon_report (
    lp int, tabela text, do_usuniecia bigint, usuniete bigint, do_anonimizacji bigint, zanonimizowane bigint,
    inne_przed bigint, inne_po bigint
  ) ON COMMIT DROP;
  FOR i IN 1..n_tables LOOP
    INSERT INTO delete_salon_report VALUES (
      i, plan[i][1], to_delete[i], deleted[i], to_anonymize[i], anonymized[i], other_n_before[i], other_n_after[i]);
  END LOOP;
  INSERT INTO delete_salon_summary VALUES (
    variant_label, candidates, users_to_delete, candidates - users_to_delete,
    (SELECT sum(x) FROM unnest(deleted) AS x), (SELECT sum(x) FROM unnest(anonymized) AS x), c_salon_rows,
    c_subscription_payments,
    c_appointments, c_clients, c_employees, c_slugs, c_users, c_invoices, c_demo_salon, n_tables,
    round(extract(epoch FROM clock_timestamp() - started)::numeric, 1), sms_queued
  );
END
$delete_salon$;

SELECT * FROM delete_salon_summary;
SELECT * FROM delete_salon_report ORDER BY lp;

COMMIT;
