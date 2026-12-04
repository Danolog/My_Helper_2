-- Linki „Twoja wizyta” (/w/<token>): tabela tokenów dostępu do wizyty bez logowania.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0022):
--   token_hash — skrót SHA-256 tokenu (64 znaki hex), indeks unikalny; samego tokenu nie zapisujemy,
--   source — 'panel' (wydany przez personel przy SMS-ie) | 'booking' (ekran po rezerwacji online),
--   expires_at — wydanie + 90 dni; ważność efektywna liczona przy odczycie
--          (min(expires_at, koniec wizyty + 24 h), tylko status scheduled/confirmed),
--   revoked_at + revoked_reason — oba puste albo oba ustawione, powód z zamkniętej listy,
--   FK (appointment_id, salon_id) → appointments(id, salon_id) ON DELETE cascade (wzór 0014;
--          indeks appointments_id_salon_id_uidx istnieje od 0014).
-- Bez zmian w istniejących tabelach.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): FK bierze blokadę SHARE ROW EXCLUSIVE
--    na appointments. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się błędem 55P03
--    zamiast wstrzymywać ruch.
-- 2. RLS salonu (tenant_isolation, kształt jak 0014) i uprawnienia roli aplikacji: SELECT, INSERT,
--    UPDATE (wydanie i unieważnienie). Bez DELETE — wiersze usuwa kaskada albo cron retencji na puli
--    systemowej. Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "appointment_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"appointment_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	CONSTRAINT "appointment_access_tokens_hash_format" CHECK ("appointment_access_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "appointment_access_tokens_source_valid" CHECK ("appointment_access_tokens"."source" IN ('panel', 'booking')),
	CONSTRAINT "appointment_access_tokens_revoked_reason_valid" CHECK (("appointment_access_tokens"."revoked_at" IS NULL AND "appointment_access_tokens"."revoked_reason" IS NULL) OR ("appointment_access_tokens"."revoked_at" IS NOT NULL AND "appointment_access_tokens"."revoked_reason" IS NOT NULL AND "appointment_access_tokens"."revoked_reason" IN ('cancelled', 'completed', 'no_show', 'manual', 'superseded')))
);
--> statement-breakpoint
ALTER TABLE "appointment_access_tokens" ADD CONSTRAINT "appointment_access_tokens_appointment_salon_fk" FOREIGN KEY ("appointment_id","salon_id") REFERENCES "public"."appointments"("id","salon_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "appointment_access_tokens_token_hash_uq" ON "appointment_access_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "appointment_access_tokens_appointment_idx" ON "appointment_access_tokens" USING btree ("appointment_id","created_at");--> statement-breakpoint
CREATE INDEX "appointment_access_tokens_salon_idx" ON "appointment_access_tokens" USING btree ("salon_id");--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0010, z nullif). Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE appointment_access_tokens ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON appointment_access_tokens
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia nadane przez uprawnienia domyślne schematu (0005)
-- i uprawnienia kolumnowe; potem tylko odczyt, dopisywanie i zmiana (unieważnienie).
REVOKE ALL ON TABLE appointment_access_tokens FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE appointment_access_tokens FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE appointment_access_tokens TO myhelper_app;
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS włączone, rola aplikacji ma dokładnie SELECT, INSERT,
-- UPDATE, bez DELETE, TRUNCATE, REFERENCES i TRIGGER (także kolumnowych).
DO $$
DECLARE
  bad text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.appointment_access_tokens'::regclass) THEN
    RAISE EXCEPTION 'appointment_access_tokens bez RLS';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.appointment_access_tokens', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.appointment_access_tokens', 'INSERT')
     OR NOT has_table_privilege('myhelper_app', 'public.appointment_access_tokens', 'UPDATE') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT, INSERT albo UPDATE na appointment_access_tokens';
  END IF;
  SELECT string_agg(p, ', ') INTO bad
  FROM unnest(ARRAY['DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
  WHERE has_table_privilege('myhelper_app', 'public.appointment_access_tokens', p)
     OR (p = 'REFERENCES' AND has_any_column_privilege('myhelper_app', 'public.appointment_access_tokens', p));
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app ma zakazane uprawnienia do appointment_access_tokens: %', bad;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'myhelper_app_login') THEN
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege('myhelper_app_login', 'public.appointment_access_tokens', p);
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION 'myhelper_app_login ma zakazane uprawnienia do appointment_access_tokens: %', bad;
    END IF;
  END IF;
END
$$;

-- ROLLBACK: ręcznie, tylko baza lokalna/test — DROP TABLE appointment_access_tokens; (wpis 0022 w drizzle.__drizzle_migrations zostaje).
