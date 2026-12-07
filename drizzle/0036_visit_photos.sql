-- Zdjęcia wizyt (publikacja zdjęć pracy): model danych zdjęcia pracy w prywatnym magazynie.
-- Plik zdjęcia leży w prywatnym zasobniku (src/lib/storage-private.ts) i nie ma publicznego
-- adresu; tabela trzyma nazwę obiektu, skrót bajtów i stan. Zapis zdjęć i zgody (0037)
-- przychodzą w kolejnych krokach; do tego czasu wszystko stoi za flagą VISIT_PHOTOS_ENABLED.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0036):
--   visit_photos — jeden wiersz = jedno zdjęcie pracy:
--     salon_id — FK → salons ON DELETE cascade,
--     appointment_id, client_id — co najmniej jedno wymagane (visit_photos_subject_present: zdjęcie
--          zawsze wskazuje osobę, której dotyczy; rola aplikacji nie ma UPDATE tych kolumn, więc
--          CHECK przy wstawieniu obowiązuje przez całe życie wiersza); FK ON DELETE NO ACTION: usunięcie wizyty albo karty, która ma
--          zdjęcie, kończy się błędem 23503, dopóki aplikacja nie usunie zdjęć (obiekt i wiersz).
--          Pominięta ścieżka usuwania daje błąd zamiast wizerunku bez wskazania osoby. NO ACTION,
--          a nie RESTRICT: sprawdzenie na końcu polecenia, więc DELETE salonu z kaskadą na karty,
--          wizyty i zdjęcia przechodzi w jednym poleceniu,
--     employee_id, service_id — FK ON DELETE SET NULL (kontekst, nie osoba na zdjęciu);
--          aplikacja sprawdza, że wszystkie powiązania należą do salonu zdjęcia
--          (src/lib/visit-photos/repository.ts, dochodzi w A2b),
--     object_name — `<salon_id>/<uuid>.<jpg|png|webp>`, CHECK formatu i prefiksu własnego salonu
--          (visit_photos_object_name_format), unikalna; bez danych osobowych i nazwy pliku od klienta,
--     content_hash — SHA-256 (hex) bajtów zapisanych po usunięciu metadanych (EXIF, GPS); zgoda
--          z 0037 wiąże dokładnie to zdjęcie (photo_id + hash),
--     adult_confirmed_by/at, health_confirmed_by/at — deklaracje personelu (osoba pełnoletnia,
--          zdjęcie bez danych o zdrowiu): konto (bez FK) i czas parami; status gotowy i udostepniony
--          wymaga obu (visit_photos_ready_confirmed),
--     status — czeka_na_zgode (domyślny) | gotowy | udostepniony | wycofany | wygasly,
--     caption + caption_source (szablon | ai) parami, podpis 1..2200 znaków,
--     shared_at — wymagane przy statusie udostepniony,
--     visit_photos_id_salon_uq — cel złożonego klucza obcego z gallery_photos.
--   gallery_photos.visit_photo_id — złożony FK (visit_photo_id, salon_id) → visit_photos(id, salon_id)
--     ON DELETE cascade (zdjęcie wizyty innego salonu → 23503; usunięcie zdjęcia wizyty usuwa wpis
--     galerii), indeks unikalny (jedno zdjęcie wizyty = najwyżej jeden wpis galerii). Galeria
--     publiczna pomija wpisy z powiązaniem (A2b), dopóki zgoda na galerię ich nie odsłoni.
--
-- Dopisane ręcznie:
-- 1. SET LOCAL lock_timeout (jak każda migracja od 0015): ADD COLUMN i FK biorą blokady na
--    gallery_photos, salons, appointments, clients, employees i services. Jeśli blokady nie da się
--    wziąć w 5 s, migracja kończy się błędem 55P03 i nic się nie zmienia. Ponowienie = ponowne
--    uruchomienie migracji. Kolumna gallery_photos.visit_photo_id jest pusta, indeks budowany na NULL.
-- 2. RLS salonu (tenant_isolation, kształt jak 0025) i uprawnienia roli aplikacji: SELECT, INSERT,
--    DELETE (usunięcie od razu po odmowie, wycofaniu zgody albo decyzji salonu, razem z obiektem
--    w zasobniku) i UPDATE tylko kolumn stanu: status, caption, caption_source, shared_at i czterech
--    kolumn deklaracji. Nazwy obiektu, skrótu, salonu i powiązań rola aplikacji nie zmieni.
--    Strażnik RLS czyta tę migrację z listy RLS_EXTRA_MIGRATION_FILES.
-- 3. COMMENT ON TABLE i COMMENT ON COLUMN gallery_photos.visit_photo_id; kontrola w bloku DO.
--
-- Retencja: oryginał w zasobniku prywatnym najdłużej 30 dni od zapisu (cykl życia zasobnika);
-- odmowa, wycofanie zgody, usunięcie wizyty, karty albo salonu usuwa wiersz i obiekt od razu
-- (wizyta i karta: najpierw repozytorium zdjęć usuwa obiekt i wiersz, inaczej NO ACTION odrzuca
-- DELETE; salon: kaskada albo procedura usuwania salonu, scripts/delete-one-salon-sql.ts; obiekty
-- salonu: docs/runbook-usuniecie-jednego-salonu.md, krok 7b).
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (przed włączeniem flagi tabela jest pusta):
--   ALTER TABLE gallery_photos DROP CONSTRAINT gallery_photos_visit_photo_salon_fk;
--   DROP INDEX gallery_photos_visit_photo_uq; ALTER TABLE gallery_photos DROP COLUMN visit_photo_id;
--   DROP TABLE visit_photos; wpis 0036 w drizzle.__drizzle_migrations zostaje; razem z rollbackiem
--   cofnąć wpisy visit_photos w scripts/delete-one-salon-sql.ts, scripts/cleanup-test-data-sql.ts
--   i scripts/db-rls-guard.ts.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "visit_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"salon_id" uuid NOT NULL,
	"appointment_id" uuid,
	"client_id" uuid,
	"employee_id" uuid,
	"service_id" uuid,
	"object_name" text NOT NULL,
	"content_hash" text NOT NULL,
	"adult_confirmed_by" text,
	"adult_confirmed_at" timestamp with time zone,
	"health_confirmed_by" text,
	"health_confirmed_at" timestamp with time zone,
	"status" text DEFAULT 'czeka_na_zgode' NOT NULL,
	"caption" text,
	"caption_source" text,
	"shared_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "visit_photos_id_salon_uq" UNIQUE("id","salon_id"),
	CONSTRAINT "visit_photos_object_name_format" CHECK ("visit_photos"."object_name" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|webp)$' AND starts_with("visit_photos"."object_name", "visit_photos"."salon_id"::text || '/')),
	CONSTRAINT "visit_photos_content_hash_format" CHECK ("visit_photos"."content_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "visit_photos_status_valid" CHECK ("visit_photos"."status" IN ('czeka_na_zgode', 'gotowy', 'udostepniony', 'wycofany', 'wygasly')),
	CONSTRAINT "visit_photos_adult_confirmation_pair" CHECK (("visit_photos"."adult_confirmed_by" IS NULL) = ("visit_photos"."adult_confirmed_at" IS NULL) AND ("visit_photos"."adult_confirmed_by" IS NULL OR length("visit_photos"."adult_confirmed_by") > 0)),
	CONSTRAINT "visit_photos_health_confirmation_pair" CHECK (("visit_photos"."health_confirmed_by" IS NULL) = ("visit_photos"."health_confirmed_at" IS NULL) AND ("visit_photos"."health_confirmed_by" IS NULL OR length("visit_photos"."health_confirmed_by") > 0)),
	CONSTRAINT "visit_photos_ready_confirmed" CHECK ("visit_photos"."status" IN ('czeka_na_zgode', 'wycofany', 'wygasly') OR ("visit_photos"."adult_confirmed_at" IS NOT NULL AND "visit_photos"."health_confirmed_at" IS NOT NULL)),
	CONSTRAINT "visit_photos_caption_source_valid" CHECK ("visit_photos"."caption_source" IS NULL OR "visit_photos"."caption_source" IN ('szablon', 'ai')),
	CONSTRAINT "visit_photos_caption_pair" CHECK (("visit_photos"."caption" IS NULL) = ("visit_photos"."caption_source" IS NULL) AND ("visit_photos"."caption" IS NULL OR length("visit_photos"."caption") BETWEEN 1 AND 2200)),
	CONSTRAINT "visit_photos_shared_status" CHECK ("visit_photos"."status" <> 'udostepniony' OR "visit_photos"."shared_at" IS NOT NULL),
	CONSTRAINT "visit_photos_subject_present" CHECK ("visit_photos"."appointment_id" IS NOT NULL OR "visit_photos"."client_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "gallery_photos" ADD COLUMN "visit_photo_id" uuid;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_salon_id_salons_id_fk" FOREIGN KEY ("salon_id") REFERENCES "public"."salons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_appointment_id_appointments_id_fk" FOREIGN KEY ("appointment_id") REFERENCES "public"."appointments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visit_photos" ADD CONSTRAINT "visit_photos_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "visit_photos_object_name_uq" ON "visit_photos" USING btree ("object_name");--> statement-breakpoint
CREATE INDEX "visit_photos_salon_status_idx" ON "visit_photos" USING btree ("salon_id","status");--> statement-breakpoint
CREATE INDEX "visit_photos_appointment_idx" ON "visit_photos" USING btree ("appointment_id") WHERE "visit_photos"."appointment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "visit_photos_client_idx" ON "visit_photos" USING btree ("client_id") WHERE "visit_photos"."client_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "visit_photos_employee_idx" ON "visit_photos" USING btree ("employee_id") WHERE "visit_photos"."employee_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "visit_photos_service_idx" ON "visit_photos" USING btree ("service_id") WHERE "visit_photos"."service_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "gallery_photos" ADD CONSTRAINT "gallery_photos_visit_photo_salon_fk" FOREIGN KEY ("visit_photo_id","salon_id") REFERENCES "public"."visit_photos"("id","salon_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "gallery_photos_visit_photo_uq" ON "gallery_photos" USING btree ("visit_photo_id");
--> statement-breakpoint
-- Dopisane ręcznie: RLS salonu (kształt jak 0010, z nullif). Drizzle nie wyraża polityk ani uprawnień.
ALTER TABLE visit_photos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON visit_photos
  USING (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid)
  WITH CHECK (salon_id = nullif(current_setting('app.current_salon_id', true), '')::uuid);
--> statement-breakpoint
-- REVOKE ALL odbiera też uprawnienia z uprawnień domyślnych schematu (0005) i kolumnowe; potem
-- odczyt, dopisywanie, usuwanie i UPDATE tylko kolumn stanu.
REVOKE ALL ON TABLE visit_photos FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON TABLE visit_photos FROM myhelper_app;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON TABLE visit_photos TO myhelper_app;
--> statement-breakpoint
GRANT UPDATE (status, caption, caption_source, shared_at, adult_confirmed_by, adult_confirmed_at, health_confirmed_by, health_confirmed_at) ON TABLE visit_photos TO myhelper_app;
--> statement-breakpoint
COMMENT ON TABLE visit_photos IS 'Zdjęcia pracy z wizyt salonu : nazwa obiektu w prywatnym zasobniku (bez adresu), skrót SHA-256 bajtów po usunięciu metadanych, powiązanie z wizytą i kartą (NO ACTION: najpierw usunięcie zdjęcia) oraz z pracownikiem i usługą (SET NULL), deklaracje personelu (konto bez FK i czas), stan, podpis. Wizerunek klientki: przed zgodą widzi go wyłącznie personel salonu przez trasę serwera. Rola aplikacji: SELECT, INSERT, DELETE i UPDATE tylko kolumn stanu. Retencja: oryginał do 30 dni (cykl życia zasobnika), odmowa, wycofanie zgody, usunięcie wizyty albo karty usuwa wiersz i obiekt od razu; razem z salonem (ON DELETE CASCADE + procedura usuwania salonu).';
--> statement-breakpoint
COMMENT ON COLUMN gallery_photos.visit_photo_id IS 'Zdjęcie wizyty, z którego powstał wpis (0036); złożony FK z salon_id, ON DELETE CASCADE. Wpis z powiązaniem nie jest pokazywany w galerii publicznej bez zgody na galerię (A2b).';
--> statement-breakpoint
-- Kontrola w tej samej transakcji: RLS i polityka są, rola aplikacji ma SELECT, INSERT, DELETE
-- i UPDATE tylko kolumn stanu; bez UPDATE całej tabeli, bez UPDATE pozostałych kolumn, bez
-- TRUNCATE, REFERENCES i TRIGGER (także dla myhelper_app_login, jeśli istnieje).
DO $$
DECLARE
  bad text;
  r text;
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.visit_photos'::regclass) THEN
    RAISE EXCEPTION 'visit_photos bez RLS';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'visit_photos' AND policyname = 'tenant_isolation') THEN
    RAISE EXCEPTION 'visit_photos bez polityki tenant_isolation';
  END IF;
  IF NOT has_table_privilege('myhelper_app', 'public.visit_photos', 'SELECT')
     OR NOT has_table_privilege('myhelper_app', 'public.visit_photos', 'INSERT')
     OR NOT has_table_privilege('myhelper_app', 'public.visit_photos', 'DELETE') THEN
    RAISE EXCEPTION 'myhelper_app bez SELECT, INSERT albo DELETE na visit_photos';
  END IF;
  SELECT string_agg(c, ', ') INTO bad
  FROM unnest(ARRAY['status','caption','caption_source','shared_at','adult_confirmed_by','adult_confirmed_at','health_confirmed_by','health_confirmed_at']) AS c
  WHERE NOT has_column_privilege('myhelper_app', 'public.visit_photos', c, 'UPDATE');
  IF bad IS NOT NULL THEN
    RAISE EXCEPTION 'myhelper_app bez UPDATE kolumn stanu visit_photos: %', bad;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.gallery_photos'::regclass AND conname = 'gallery_photos_visit_photo_salon_fk'
  ) THEN
    RAISE EXCEPTION 'gallery_photos bez klucza obcego gallery_photos_visit_photo_salon_fk';
  END IF;
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('myhelper_app', 'myhelper_app_login') LOOP
    SELECT string_agg(p, ', ') INTO bad
    FROM unnest(ARRAY['UPDATE','TRUNCATE','REFERENCES','TRIGGER']) AS p
    WHERE has_table_privilege(r, 'public.visit_photos', p)
       OR (p = 'REFERENCES' AND has_any_column_privilege(r, 'public.visit_photos', p));
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma zakazane uprawnienia do visit_photos: %', r, bad;
    END IF;
    SELECT string_agg(a.attname::text, ', ' ORDER BY a.attnum) INTO bad
    FROM pg_attribute a
    WHERE a.attrelid = 'public.visit_photos'::regclass AND a.attnum > 0 AND NOT a.attisdropped
      AND a.attname NOT IN ('status', 'caption', 'caption_source', 'shared_at', 'adult_confirmed_by', 'adult_confirmed_at', 'health_confirmed_by', 'health_confirmed_at')
      AND has_column_privilege(r, 'public.visit_photos', a.attname::text, 'UPDATE');
    IF bad IS NOT NULL THEN
      RAISE EXCEPTION '% ma UPDATE kolumn spoza stanu visit_photos: %', r, bad;
    END IF;
  END LOOP;
END
$$;
