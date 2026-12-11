-- Pilotaż salonu: oznaczenie na wierszu subskrypcji (salon_subscriptions), nie na salons.
-- Dostęp salonu liczy się z wierszy subskrypcji (resolveSalonAccess) we wszystkich miejscach
-- (bramka zapisu, transakcja, /api/subscriptions/current), więc kolumna na wierszu przechodzi
-- tą samą drogą do SalonAccess.pilot, bez dodatkowego odczytu tabeli salons.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0046): cztery kolumny, wszystkie NULL, bez wartości
-- domyślnej, jeden klucz obcy i jeden CHECK.
--   pilot_ends_at      koniec pilotażu; NULL = wiersz bez pilotażu (działa tylko przy trialing).
--   pilot_set_at       kiedy administrator ostatnio włączył pilotaż.
--   pilot_set_by       kto (id konta administratora, bez e-maila); FK do "user"(id) ON DELETE SET NULL.
--   pilot_accepted_on  dzień akceptacji warunków pilotażu przez salon (odpowiedź e-mailem);
--                      administrator włącza pilotaż dopiero po akceptacji.
--   salon_subscriptions_pilot_audit: pilotaż tylko z datą włączenia i datą akceptacji.
--     pilot_set_by celowo poza CHECK-iem: SET NULL po usunięciu konta administratora
--     nie może blokować usunięcia konta.
-- Zmiana addytywna: istniejące wiersze mają NULL we wszystkich nowych kolumnach i spełniają
-- CHECK. Uprawnienia roli aplikacji są tabelowe (0005: GRANT ... ON ALL TABLES), więc obejmują
-- nowe kolumny bez osobnego GRANT; polityki RLS salon_subscriptions (0005, 0010) bez zmian.
--
-- Dopisane ręcznie: SET LOCAL lock_timeout (jak każda migracja od 0015). ADD COLUMN bez wartości
-- domyślnej nie przepisuje tabeli; ADD CONSTRAINT CHECK sprawdza istniejące wiersze (mała tabela),
-- FK bierze krótką blokadę na "user". Bez blokady w 5 s błąd 55P03 i nic się nie zmienia.
--
-- ROLLBACK (ręcznie; usuwa oznaczenia pilotażu, więc tylko przed ich użyciem albo po spisaniu):
--   ALTER TABLE "salon_subscriptions" DROP CONSTRAINT "salon_subscriptions_pilot_audit";
--   ALTER TABLE "salon_subscriptions" DROP CONSTRAINT "salon_subscriptions_pilot_set_by_user_id_fk";
--   ALTER TABLE "salon_subscriptions" DROP COLUMN "pilot_accepted_on", DROP COLUMN "pilot_set_by",
--     DROP COLUMN "pilot_set_at", DROP COLUMN "pilot_ends_at";
--   Wpis 0046 w drizzle.__drizzle_migrations zostaje.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "salon_subscriptions" ADD COLUMN "pilot_ends_at" timestamp;--> statement-breakpoint
ALTER TABLE "salon_subscriptions" ADD COLUMN "pilot_set_at" timestamp;--> statement-breakpoint
ALTER TABLE "salon_subscriptions" ADD COLUMN "pilot_set_by" text;--> statement-breakpoint
ALTER TABLE "salon_subscriptions" ADD COLUMN "pilot_accepted_on" date;--> statement-breakpoint
ALTER TABLE "salon_subscriptions" ADD CONSTRAINT "salon_subscriptions_pilot_set_by_user_id_fk" FOREIGN KEY ("pilot_set_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "salon_subscriptions" ADD CONSTRAINT "salon_subscriptions_pilot_audit" CHECK ("salon_subscriptions"."pilot_ends_at" IS NULL OR ("salon_subscriptions"."pilot_set_at" IS NOT NULL AND "salon_subscriptions"."pilot_accepted_on" IS NOT NULL));
