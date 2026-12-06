-- Dostawca SMS i identyfikator wiadomości u dostawcy w historii powiadomień
-- (warunki recenzji #726: Ryan N3, Ethan N1). Bez tego nie da się wskazać dostawcy,
-- które wiadomości ma usunąć (JustSend usuwa po identyfikatorze wiadomości), ani
-- odpowiedzieć na żądanie z art. 15 RODO, komu przekazano numer i treść SMS-a.
--
-- Ze schematu (src/lib/schema.ts, snapshot 0028):
--   notifications.provider — text, NULL albo 'justsend' | 'smsapi' | 'simulation'
--     ('simulation' = brak klucza dostawcy poza hostingiem, nic nie wyszło);
--     NULL: wiersze sprzed 0028, powiadomienia inne niż SMS i SMS, który nie dotarł
--     do dostawcy (np. niepoprawny numer),
--   notifications.provider_message_id — text, NULL albo identyfikator zwrócony przez
--     dostawcę (litery, cyfry, myślniki, do 64 znaków; ten sam filtr co w src/lib/sms.ts),
--   notifications_provider_valid — CHECK: dostawca z zamkniętej listy,
--   notifications_provider_message_id_valid — CHECK: identyfikator tylko przy
--     prawdziwym dostawcy i tylko w bezpiecznej postaci (nie zapisze echa numeru
--     ani treści z odpowiedzi dostawcy).
--
-- Dopisane ręcznie (jak w 0024):
-- 1. SET LOCAL lock_timeout: ADD COLUMN i ADD CONSTRAINT biorą ACCESS EXCLUSIVE na
--    notifications. Jeśli blokady nie da się wziąć w 5 s, migracja kończy się
--    błędem 55P03 i nic się nie zmienia. Ponowienie = ponowne uruchomienie migracji.
-- 2. CHECK najpierw jako NOT VALID, potem VALIDATE CONSTRAINT. Kolumny są nowe
--    i puste we wszystkich istniejących wierszach (NULL przechodzi oba CHECK), więc
--    walidacja przechodzi; zapytanie kontrolne przed migracją nie jest potrzebne.
-- 3. Bez DEFAULT i bez przepisywania danych: kolumna NULL bez wartości domyślnej nie
--    przepisuje tabeli; starych wierszy nie uzupełniamy (dostawcy nie da się odtworzyć).
-- 4. Bez indeksu. Kolejka usunięć u dostawcy (osobny PR) będzie raz w miesiącu
--    wybierać wiersze po dacie i dostawcy; dziś tabela jest mała, a indeks dojdzie
--    razem z tym zapytaniem, gdy będzie znany jego kształt (np. częściowy po
--    created_at WHERE provider_message_id IS NOT NULL). Wyszukiwania po samym
--    identyfikatorze (raporty doręczeń) nie ma.
-- 5. COMMENT ON COLUMN: zakres i retencja.
--
-- Dopisanie dostawcy do listy = nowa migracja (DROP + ADD obu CHECK).
--
-- RLS i uprawnienia: bez zmian. notifications ma politykę tenant_isolation (0005,
-- 0010); uprawnienia roli aplikacji obejmują całą tabelę (bez grantów na poziomie
-- kolumn), więc obejmują też nowe kolumny.
--
-- ROLLBACK: ręcznie, tylko po osobnej decyzji (traci się wskazanie wiadomości
-- do usunięcia u dostawcy):
--   ALTER TABLE notifications DROP CONSTRAINT notifications_provider_message_id_valid;
--   ALTER TABLE notifications DROP CONSTRAINT notifications_provider_valid;
--   ALTER TABLE notifications DROP COLUMN provider_message_id;
--   ALTER TABLE notifications DROP COLUMN provider;
--   (wpis 0028 w drizzle.__drizzle_migrations zostaje). Przed wycofaniem zrzut:
--     SELECT id, salon_id, created_at, provider, provider_message_id FROM notifications
--     WHERE provider IS NOT NULL;
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "provider_message_id" text;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_provider_valid" CHECK ("notifications"."provider" IS NULL OR "notifications"."provider" IN ('justsend', 'smsapi', 'simulation')) NOT VALID;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_provider_message_id_valid" CHECK ("notifications"."provider_message_id" IS NULL OR ("notifications"."provider" IN ('justsend', 'smsapi') AND "notifications"."provider_message_id" ~ '^[A-Za-z0-9-]{1,64}$')) NOT VALID;--> statement-breakpoint
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_provider_valid";--> statement-breakpoint
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_provider_message_id_valid";--> statement-breakpoint
COMMENT ON COLUMN notifications.provider IS 'Dostawca, któremu wysłaliśmy SMS albo próbowaliśmy go wysłać: justsend, smsapi albo simulation (brak klucza poza hostingiem, nic nie wyszło). Przy statusie failed dane mogły do dostawcy nie dotrzeć (np. błąd sieci), ale mogły (przekroczony czas). NULL: wiersze sprzed 0028, powiadomienia inne niż SMS i SMS, którego nie próbowaliśmy wysłać (np. niepoprawny numer). Wskazuje, komu mógł trafić numer i treść (art. 15 RODO). Retencja jak wiersz.';
--> statement-breakpoint
COMMENT ON COLUMN notifications.provider_message_id IS 'Identyfikator wiadomości zwrócony przez dostawcę (litery, cyfry, myślniki, do 64 znaków); NULL, gdy odpowiedź go nie podała. Służy do wniosku o usunięcie numeru i treści u dostawcy (kolejka usunięć). Retencja jak wiersz; kolejka usunięć (osobna zmiana) ma go przejąć przed zerowaniem albo usunięciem wiersza.';
