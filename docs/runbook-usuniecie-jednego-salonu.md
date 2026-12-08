# Runbook: usunięcie jednego salonu na jego prośbę

Dla kogo: właściciel (Darek) przyjmuje prośbę, uruchamia odczyty i blok SQL w Cloud SQL Studio;
sesja główna przygotowuje kroki, prowadzi próbę na klonie z Darkiem i robi wpisy w rejestrze.
Agenci nie mają dostępu do bazy i niczego w niej nie uruchamiają.

Do czego: salon wypowiada umowę i prosi o usunięcie swoich danych (regulamin pkt 6.1, 6.4 i 6.6,
umowa powierzenia, strona kontaktu: prośba z adresu e-mail konta, realizacja do miesiąca).
Usuwamy dane **jednego** salonu i konta jego właściciela oraz personelu, jeśli nie są używane
gdzie indziej. Reszta bazy zostaje bez zmian, co blok sprawdza liczbą i skrótem treści.

Rejestr wykonania: `docs/compliance/rejestr-usuniec-salonow.md` (w repo, tylko dopisywanie
przez PR, bez danych osobowych).

## Terminy

- Prośba o usunięcie: realizacja **do miesiąca** od otrzymania (strona kontaktu).
- Kopia danych (pkt 6.6): salon może o nią poprosić **przez 30 dni** od końca umowy; wysyłamy ją
  **w 14 dni**. Faktury salonu wysyłamy **zawsze**, gdy salon je ma (krok 3), także bez prośby.
  Dane salonu usuwamy w ciągu 30 dni po tym terminie, a wcześniej, gdy salon sam prosi
  o usunięcie i kopię dostał albo pisemnie z niej zrezygnował.
- Kopie zapasowe: kopie automatyczne i PITR rotują po 7 dniach. Kopie na żądanie sprzed bloku
  usuwamy najpóźniej w dniu **blok + 30 dni** (krok 7a, termin w rejestrze). Obiekty usunięte
  z zasobnika znikają na stałe po czasie miękkiego usuwania (domyślnie 7 dni, krok 7).
- Płatności abonamentu, które zostają: do **31 grudnia roku R+6** (R = rok ostatniej płatności),
  pole „usunąć po” w rejestrze.

## Co blok usuwa, co zostaje, co anonimizuje

**Usuwa w całości** (wszystkie wiersze salonu, przez `salon_id` albo przez rodzica w tym salonie):
`salon_slug_history`, `clients`, `client_imports`, `employees`, `service_categories`, `services`, `service_variants`, `appointments`, `appointment_access_tokens`, `deposit_status_events`, `deposit_payments`, `invoices`, `gallery_photos`, `visit_photos`, `albums`, `photo_albums`, `reviews`, `notifications`, `waiting_list`, `product_categories`, `products`, `promotions`, `promo_codes`, `loyalty_points`, `loyalty_transactions`, `ai_conversations`, `ai_generated_media`, `newsletters`, `marketing_consents`, `client_consents`, `slot_offer_sends`, `scheduled_posts`, `time_blocks`, `work_schedules`, `employee_services`, `employee_service_prices`, `employee_commissions`, `service_products`, `appointment_materials`, `treatment_history`, `product_usage`, `favorite_salons`, `salon_signup_sources`, `onboarding_events`, `voucher_definitions`, `vouchers`, `voucher_redemptions`, `voucher_events`.
Historia adresów strony (`salon_slug_history`) znika, więc stary adres salonu przestaje
przekierowywać i po czasie karencji może go zająć inny salon.

**Faktury salonu** (`invoices`): faktury wystawia salon swoim klientkom i to salon jako podatnik
je przechowuje. MyHelper jest dla tych danych podmiotem przetwarzającym, więc po końcu umowy
oddaje je salonowi i usuwa (art. 28 ust. 3 lit. g RODO, umowa powierzenia § 12). Blok
uruchamiamy dopiero po wysyłce kopii faktur albo po pisemnej rezygnacji salonu z kopii (krok 3).

**Paragony fiskalne** (`fiscal_receipts`): żadna ścieżka aplikacji ich dziś nie zapisuje. Gdy salon
ma choć jeden, blok **odmawia** (`salon ma paragony fiskalne`). Odmowę zdejmuje dopiero PR, który
wprowadza paragony; ten sam PR dopisuje paragony do eksportu w kroku 3 (oddać i usunąć jak
faktury, bez zmiany klucza obcego do wizyty).

**Stripe:** blok **odmawia**, gdy którakolwiek subskrypcja salonu ma `stripe_subscription_id`
albo `stripe_customer_id` (`salon ma subskrypcję Stripe`). Najpierw anulowanie subskrypcji
i usunięcie klienta u dostawcy płatności. Gdy Stripe wejdzie, PR ze Stripe dopisze ten krok tutaj.

**Konta** (`user`, `session`, `account`, `push_subscriptions`, `temporary_access`, `verification`):
usuwane tylko konta wybrane regułą z następnej sekcji, z ich sesjami, danymi logowania,
subskrypcjami push, dostępami tymczasowymi (także nadanymi przez nie) i wierszami weryfikacji
e-maila (adres porównany bez względu na wielkość liter) i resetu hasła.

**Zostaje po anonimizacji** (tylko gdy salon ma płatności abonamentu):

- `salon_subscriptions`: subskrypcja z płatnościami zostaje jako anulowana (bez zaplanowanej
  zmiany planu); subskrypcja bez płatności znika.
- `salons`: gdy salon ma płatności abonamentu, wiersz salonu zostaje jako ich rodzic, z nazwą
  `Salon usunięty`, bez telefonu, e-maila, adresu, branży, ustawień, właściciela i adresu strony.
  Taki salon nie trafia do katalogu publicznego (katalog wymaga adresu, telefonu i branży) i nie
  ma strony. Bez płatności abonamentu wiersz salonu znika (także gdy salon miał faktury).

**Zostaje jako wycofana zgoda** (zawsze, gdy usuwane konto ją miało):

- `owner_marketing_consents`: zgoda właścicielki na e-maile od MyHelper (dowód zgody). Blok
  wycofuje zgody usuwanych kont: ustawia `revoked_at` na chwilę usunięcia (zgoda wycofana
  wcześniej zachowuje swoją datę) i nie kasuje wiersza. Konto znika, więc nie ma już adresu do
  wysyłki. Wpis zostaje 3 lata od końca roku z datą `revoked_at`, potem usuwa go to samo osobne
  zadanie. Zgody kont, które zostają (ślad poza tym salonem), blok nie zmienia.

**Zostaje bez zmian:**

- `subscription_payments`: płatności salonu za abonament. To rozliczenie MyHelper z salonem
  (MyHelper jest tu administratorem i podatnikiem), bez danych osób. Przechowujemy je do
  31 grudnia roku R+6, gdzie R to rok ostatniej płatności: 5 lat od końca roku, w którym minął
  termin zapłaty podatku za rok R (Ordynacja podatkowa art. 70 i 86). Po tym dniu wiersze
  płatności, subskrypcję i wiersz `Salon usunięty` usuwa osobna procedura (ten blok już nie
  zadziała, bo salon nie ma właściciela). Właściciel zadania: Ethan; przegląd pola „usunąć po”
  w rejestrze co roku w styczniu.
- `legal_acceptances`: zapis akceptacji regulaminu i umowy powierzenia. MyHelper przechowuje go
  jako administrator przez czas umowy i 3 lata po jej końcu (umowa powierzenia § 13), a schemat
  celowo nie ma tu kluczy obcych. Usunięcie po 3 latach to osobne zadanie, razem z płatnościami.
- `subscription_plans` (katalog planów) i `auth_rate_limit` (klucze HMAC, wygasają same).
- `sms_provider_deletions`: kolejka usunięć u dostawcy SMS. Blok **dopisuje** do niej SMS-y
  salonu wysłane przez dostawcę (identyfikator wiadomości albo pusty, gdy dostawca go nie podał;
  bez numeru i treści), po blokadzie tabel i przed liczeniem stanu „przed”, a potem jej nie
  zmienia. Liczba dopisanych wierszy: `delete_salon_summary.kolejka_sms_dostawcy`. Prośba
  do dostawcy co 4 tygodnie: docs/runbook-krok-d.md, sekcja 10e. Blok z tym dopisaniem uruchamia
  wyłącznie Darek jako właściciel tabel (`myhelper_svc`, krok 6); sesja główna i agenci go nie
  uruchamiają.
- `visit_photo_audit_events`: ślad zdjęć wizyt i zgód na zdjęcia (kto dodał, udostępnił,
  pobrał, usunął zdjęcie, kto wydał link i którą wersję oświadczeń potwierdził). Przechowujemy
  go 365 dni od wpisu, także po usunięciu salonu, bo to dowód rozliczalności salonu i MyHelper.
  Blok usuwania salonu go nie rusza. Rola aplikacji (ścieżki salonu) tylko dopisuje: nie zmienia, nie usuwa i nie skraca śladu. UPDATE odrzucony dla każdej roli. DELETE wpisu młodszego niż 365 dni odrzucony dla każdej roli. Czas wpisu dla roli aplikacji = czas transakcji. Właściciel tabel (login myhelper_svc, którym dziś łączy się także proces aplikacji, w tym pula systemowa i migracje) może wstawić wpis z czasem źródła, wyłączyć wyzwalacz, wyczyścić albo usunąć tabelę. Ścieżki salonu (rola myhelper_app) nie mogą tego zrobić. Ta możliwość zostaje do rozdzielenia loginu aplikacji od właściciela tabel (plan z PR #623). Każde jej użycie poza odtwarzaniem kopii to decyzja Ethana albo Darka. Starsze wpisy usuwa codzienny cron
  (`/api/cron/cleanup-expired-auth`).
- Zgody klientek portalu i konta klientek portalu: znikają tylko ich dane **w tym salonie**
  (wizyty, karta klienta, zgoda marketingowa tego salonu, ulubiony salon).

## Reguła kont

Kandydaci do usunięcia to konto właściciela (wpisane w bloku) i konta personelu salonu
(`employees.user_id`). Konto kandydata znika tylko wtedy, gdy **nie ma śladu poza tym salonem**:

1. nie jest właścicielem innego salonu,
2. nie jest pracownikiem innego salonu,
3. nie rezerwowało wizyt w innym salonie,
4. nie dodało wpisu na listę oczekujących innego salonu,
5. nie ma innego salonu w ulubionych,
6. nie akceptowało dokumentów dla innego salonu.

Konto, które spełnia choć jeden z tych warunków, zostaje (np. pracownica, która jest też klientką
innego salonu). Znikają jego wiersze w tym salonie; samo konto i logowanie zostają. Konta
klientek portalu nie są kandydatami. Konto demo nigdy nie jest kandydatem. Wynik pokazuje
`konta_kandydaci`, `konta_do_usuniecia` i `konta_zachowane`. Konto zachowane po regule dostaje
w odpowiedzi zdanie, że może je usunąć osobno (regulamin pkt 6.1). Konta personelu służą tylko
pracy w salonie, więc usuwamy je na prośbę właściciela, a właściciel w potwierdzeniu (krok 2a)
oświadcza, że poinformował o tym personel.

## Pliki

| Plik | Do czego |
|---|---|
| `infra/db/cleanup/delete-one-salon.rehearsal.sql` | **PRÓBA** na klonie PITR. Kończy się `ROLLBACK` i niczego nie zmienia. |
| `infra/db/cleanup/delete-one-salon.production.sql` | **PRODUKCJA**. Kończy się `COMMIT`: dane salonu znikają na stałe. |
| `scripts/delete-one-salon-sql.ts` | Jedno źródło obu plików: decyzja na tabelę, reguła kont, kolejność. |
| `scripts/delete-one-salon-render.ts` | Generuje oba pliki (`pnpm exec tsx scripts/delete-one-salon-render.ts`). |
| `docs/compliance/rejestr-usuniec-salonow.md` | Rejestr wykonania (tylko dopisywanie przez PR). |

Oba pliki różnią się tylko nagłówkiem (`-- WARIANT: PRÓBA` albo `-- WARIANT: PRODUKCJA`),
stałymi `rehearsal` i `variant_label` oraz ostatnią instrukcją. Test jednostkowy
(`__tests__/lib/delete-one-salon.test.ts`) pilnuje, że pliki są wynikiem generatora, że każda
tabela schematu ma decyzję i że każda tabela z danymi salonu albo konta jest usuwana albo stoi
na liście zachowanych z uzasadnieniem. Test na Postgresie
(`__tests__/pg/delete-one-salon.pg.test.ts`, tylko CI) uruchamia oba pliki na bazie z salonem
demo, salonami do usunięcia i drugim salonem.

**Parametry.** W repo plik ma dwa znaczniki: `<ID_SALONU>` i `<ID_KONTA_WLASCICIELA>`. Przed
uruchomieniem Darek wpisuje w edytorze Studio dwie linie bloku:

```sql
  salon_input constant text := '<ID_SALONU>';
  owner_input constant text := '<ID_KONTA_WLASCICIELA>';
```

Wartości bierze z odczytu weryfikacji (krok 2). Pliku z wpisanymi id nie zapisuje w repo ani
w rozmowie z agentem.

## Co sprawdza blok

Wszystko w jednej transakcji pliku; każda rozbieżność kończy blok błędem `[delete-salon] …`
i niczego nie zmienia.

1. Znacznik transakcji pliku (`SET LOCAL mh.delete_salon_tx = 'on'` zaraz po `BEGIN`); bez
   niego odmowa przed czymkolwiek (zaznaczony fragment albo autocommit).
2. Wpisane id: `salon_input` to uuid, `owner_input` to niepuste id bez znaczników; żadne nie
   wskazuje salonu demo ani konta demo.
3. Rola połączenia jest właścicielem tabel, w bazie nie ma tabel spoza listy bloku ani
   wyzwalaczy użytkownika.
4. Blokada zapisu wszystkich tabel do końca transakcji (`SHARE MODE`, czekanie najwyżej 5 s).
5. Salon o tym id istnieje **i** należy do tego konta (dokładnie jeden wiersz). Drugie
   uruchomienie po udanym bloku też odmawia, bo salon nie ma już właściciela.
6. Salon nie ma paragonów fiskalnych ani subskrypcji z identyfikatorem Stripe.
7. Liczby i skróty przed; anonimizacja, potem usunięcie; kontrola, że usunięto i zanonimizowano
   dokładnie tyle, ile policzono, że nic do usunięcia nie zostało, że każdy zachowany wiersz jest
   w pełni zanonimizowany i że **wiersze innych salonów i kont mają tę samą liczbę i skrót**.
8. Odczyt po: zero wizyt, klientów, pracowników, faktur, adresów strony i usuwanych kont; wiersz
   salonu tylko przy płatnościach abonamentu; salon demo na miejscu. W próbie dodatkowo dowód,
   że wycofanie przywróciło wiersze salonu.

Wynik: `delete_salon_summary` (jeden wiersz liczb, w tym `czas_bloku_s` i `kolejka_sms_dostawcy`) i `delete_salon_report`
(liczby na tabelę: `do_usuniecia`, `usuniete`, `do_anonimizacji`, `zanonimizowane`,
`inne_przed`, `inne_po`). Bez id, nazw i adresów.

## Kto co robi

| Krok | Kto |
|---|---|
| 1. Przyjęcie prośby, nagłówki SPF i DKIM | Darek (skrzynka kontaktowa) |
| 2. Odczyt weryfikacji w Studio produkcji | Darek |
| 2a. Potwierdzenie z adresu konta | Darek wysyła, sesja główna przygotowuje tekst |
| 3. Kopia faktur (zawsze, gdy są) i kopia danych | Darek (eksport), sesja główna przygotowuje zapytania |
| 4. Próba na klonie PITR | Darek w terminalu i Studio klonu; sesja główna prowadzi |
| 5. Lista plików zasobnika | Darek w Studio produkcji |
| 6. Blok produkcyjny | **wyłącznie Darek**, Studio produkcji |
| 7. Usunięcie plików zasobnika (7b: zasobnik prywatny zdjęć wizyt) | Darek albo sesja główna z uprawnieniem do obiektów |
| 7a. Kopie zapasowe na żądanie | sesja główna (lista i usunięcie, wyjście bez danych) |
| 8. Odpowiedź i wpis w rejestrze | Darek wysyła, sesja główna przygotowuje tekst i wpis |

Do sesji głównej trafiają tylko liczby z wyników, skrót salonu do rejestru (krok 2) i daty.
Uprawnienie do obiektów zasobnika (krok 7 i 7b) sesja główna dostaje tylko na te zasobniki
i tylko na czas zadania; nie nadajemy go na stałe.

## 1. Przyjęcie prośby

Prośba przychodzi e-mailem (strona kontaktu). Prawo do zlecenia usunięcia salonu ma
**właściciel salonu**, czyli osoba z konta, które jest `salons.owner_id`. Pracownik salonu nie
zleca usunięcia salonu (może poprosić o usunięcie własnego konta, regulamin pkt 6.1).

1. Nadawca prośby = adres e-mail konta właściciela (sprawdza odczyt w kroku 2). Prośba z innego
   adresu: odpowiadamy, żeby napisał z adresu konta, i nie robimy nic więcej.
2. Nagłówki prośby (w Gmailu „Pokaż oryginał”): `SPF: PASS` i `DKIM: PASS` dla domeny nadawcy.
   Inny wynik nie zatrzymuje sprawy, ale wpisujemy go w rejestrze, a potwierdzenie z kroku 2a
   jest wtedy jedynym dowodem tożsamości. Samo pole „Od” łatwo podrobić, dlatego krok 2a robimy
   zawsze.
3. Prośba musi jednoznacznie wskazywać salon (nazwa albo adres strony). Właściciel z kilkoma
   salonami wskazuje który; blok usuwa jeden salon na raz.
4. Sprzeczne prośby albo podejrzenie przejęcia konta: stop i pytanie do Ryana.
5. Data otrzymania prośby = początek terminu miesiąca. Wpis w rejestrze (zdarzenie
   `przyjęta`) od razu po kroku 2, gdy jest już skrót salonu.

## 2. Odczyt weryfikacji (Darek, Studio produkcji, tylko odczyt)

W miejsce `<ADRES_NADAWCY>` wpisz w edytorze adres, z którego przyszła prośba. Zapytanie tylko
czyta.

```sql
SELECT s.id AS id_salonu, u.id AS id_konta_wlasciciela, u.email AS adres_konta,
       s.name AS nazwa_salonu, s.slug,
       left(encode(sha256(convert_to(s.id::text, 'UTF8')), 'hex'), 12) AS skrot_rejestru,
       (SELECT count(*) FROM public.salons x WHERE x.owner_id = u.id) AS salony_konta,
       (SELECT count(*) FROM public.invoices i WHERE i.salon_id = s.id) AS faktury,
       (SELECT count(*) FROM public.subscription_payments p WHERE p.salon_id = s.id) AS platnosci_subskrypcji,
       (SELECT max(extract(year FROM coalesce(p.paid_at, p.created_at))) FROM public.subscription_payments p WHERE p.salon_id = s.id) AS rok_ostatniej_platnosci,
       (SELECT count(*) FROM public.fiscal_receipts f WHERE f.salon_id = s.id) AS paragony_fiskalne,
       (SELECT count(*) FROM public.salon_subscriptions b
         WHERE b.salon_id = s.id AND (b.stripe_subscription_id IS NOT NULL OR b.stripe_customer_id IS NOT NULL)) AS subskrypcje_stripe,
       (SELECT count(*) FROM public.gallery_photos g WHERE g.salon_id = s.id) AS zdjecia_galerii
  FROM public."user" u
  JOIN public.salons s ON s.owner_id = u.id
 WHERE lower(u.email) = lower('<ADRES_NADAWCY>');
```

Oczekiwane: jeden wiersz z salonem z prośby. Zero wierszy = nadawca nie jest właścicielem
żadnego salonu: stop, odpowiedź z kroku 1.1. Kilka wierszy = wybierz wiersz salonu wskazanego
w prośbie. `paragony_fiskalne` > 0 = stop (odmowa do czasu PR paragonów).
`subskrypcje_stripe` > 0 = stop (najpierw anulowanie i usunięcie klienta u dostawcy).

`id_salonu`, `id_konta_wlasciciela` i `adres_konta` Darek trzyma u siebie do kroków 2a, 3, 4
i 6 (np. w notatce lokalnej, usuwanej po kroku 8). Do sesji głównej idą tylko liczby
(`salony_konta`, `faktury`, `platnosci_subskrypcji`, `rok_ostatniej_platnosci`,
`paragony_fiskalne`, `subskrypcje_stripe`, `zdjecia_galerii`) i `skrot_rejestru`.

**Skrót salonu w rejestrze.** Rejestr nie zawiera id salonu, tylko `skrot_rejestru`: pierwsze
12 znaków szesnastkowych SHA-256 z id salonu. Pełne id w repo byłoby bezpośrednim wskaźnikiem
na wiersze salonu w kopiach, logach i w zachowanym wierszu `Salon usunięty`, a rejestr ma
pokazać wykonanie prośby, nie czyje dane dotyczyła. Skrót pozwala osobie z dostępem do bazy
dopasować wpis do zachowanego wiersza salonu (procedura „usunąć po”) albo do ponownej prośby,
bez ujawniania id. Soli nie ma, bo id to losowy uuid (122 bity), którego nie da się odgadnąć
ze skrótu, a sól byłaby kolejnym sekretem do przechowania. 48 bitów wystarcza: przy 1000
salonów szansa kolizji jest rzędu jednej na miliard.

## 2a. Potwierdzenie z adresu konta (zawsze, przed krokiem 3 i 4)

Darek wysyła **nową wiadomość** (nie „Odpowiedz” na prośbę) na `adres_konta` z kroku 2, czyli
adres z bazy, a nie adres nadawcy prośby. Treść (sesja główna przygotowuje): otrzymaliśmy prośbę
o usunięcie salonu `<nazwa>`; usunięcie jest nieodwracalne; prosimy o odpowiedź z tego adresu,
która (1) potwierdza prośbę, (2) potwierdza, że właściciel poinformował personel o usunięciu
ich kont w MyHelper, (3) mówi, czy salon chce kopię danych (krok 3), i przypomina, że faktury
wysyłamy zawsze, chyba że salon pisemnie z nich zrezygnuje.

Dalej idziemy dopiero po odpowiedzi **z tego adresu** z potwierdzeniem obu punktów. Brak
odpowiedzi: przypomnienie po 7 dniach; termin miesiąca biegnie, więc w razie braku odpowiedzi
w 21 dni pytanie do Ryana. Do rejestru: data potwierdzenia, wynik SPF i DKIM prośby, „personel
poinformowany: tak”.

## 3. Kopia faktur i danych (przed krokiem 6)

**Faktury: zawsze, gdy `faktury` > 0 w kroku 2**, także gdy salon nie prosi o kopię danych,
bo salon musi je mieć u siebie (sam je przechowuje). Blok produkcyjny (krok 6) uruchamiamy
dopiero po wysyłce kopii faktur albo po **pisemnej** rezygnacji salonu z tej kopii (odpowiedź
z adresu konta). W rejestrze: data wysyłki albo data rezygnacji, bez treści.

**Bony podarunkowe: zawsze, gdy salon ma bony oczekujące na wpłatę albo aktywne**, także gdy
salon nie prosi o kopię danych. Salon jest stroną umowy z kupującymi: po usunięciu nie
sprawdzi już kodu, salda ani terminu ważności, a zamówień bez wpłaty nie odwoła. Eksport idzie
do salonu przed krokiem 6 jak faktury (albo pisemna rezygnacja z adresu konta), żeby mógł
zrealizować bony, zwrócić wpłaty albo zawiadomić kupujące. Bez `code_hash`: kod zna tylko
kupująca. W rejestrze: data wysyłki albo rezygnacji i liczba bonów w każdym stanie, bez treści.

**Kopia danych** (pkt 6.6, gdy salon o nią prosi): klienci (z polami zgody na informacje
o zdrowiu), historia wizyt, powiadomienia, zgody marketingowe z datami, lista oczekujących,
opinie i historia zabiegów. Kopia zawiera dane szczególnej kategorii (alergie).

Eksport robi Darek w Studio produkcji (wynik zapytania → pobranie CSV). Wpisz `<ID_SALONU>`
z kroku 2.

```sql
-- Faktury (zawsze, gdy są)
SELECT * FROM public.invoices WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
-- Bony otwarte (zawsze, gdy są): oczekujące na wpłatę i aktywne, bez code_hash
SELECT id, title, kind, status, initial_value_gr, balance_gr, vat_kind, vat_rate,
       buyer_name, buyer_email, recipient_name, ordered_at, payment_marked_at, valid_until
  FROM public.vouchers
 WHERE salon_id = '<ID_SALONU>' AND status IN ('pending_payment', 'active')
 ORDER BY ordered_at;
-- Klienci (z health_data_consent_at i health_data_consent_by)
SELECT * FROM public.clients WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
-- Wizyty
SELECT * FROM public.appointments WHERE salon_id = '<ID_SALONU>' ORDER BY start_time;
-- Powiadomienia
SELECT * FROM public.notifications WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
-- Zgody marketingowe
SELECT * FROM public.marketing_consents WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
-- Lista oczekujących
SELECT * FROM public.waiting_list WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
-- Opinie
SELECT * FROM public.reviews WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
-- Historia zabiegów
SELECT t.* FROM public.treatment_history t
  JOIN public.appointments a ON a.id = t.appointment_id
 WHERE a.salon_id = '<ID_SALONU>' ORDER BY t.created_at;
```

Pliki wysyłamy **tylko na adres konta właściciela**, jako archiwum zaszyfrowane hasłem; hasło
idzie osobnym kanałem (SMS na telefon salonu albo rozmowa). Po wysyłce pliki z dysku Darka
usuwamy. Termin: 14 dni od prośby o kopię. W rejestrze: data wysyłki, liczba wierszy w każdym
pliku i data usunięcia plików z dysku, bez treści.

## 4. Próba na klonie PITR

Klon tworzy się i usuwa dokładnie jak w `docs/runbook-usuniecie-danych-testowych.md`, sekcja 0
(zmienne z `gh variable get … --env production-gcp`, strażnik, `gcloud sql instances clone` na
chwilę tuż po kroku 2, koszt klonu zatwierdza Darek). Projekt w poleceniach to `<PROJECT_ID>`
z `gh variable get GCP_PROJECT_ID --env production-gcp`; nie wpisujemy go do repo ani do
rejestru.

1. W Studio **klonu** (nie produkcji) otwórz `infra/db/cleanup/delete-one-salon.rehearsal.sql`,
   wpisz `salon_input` i `owner_input` z kroku 2 i uruchom **cały** plik.
2. Zielony wynik: `delete_salon_summary.wariant = PRÓBA`, `po_wizyty = po_klienci =
   po_pracownicy = po_adresy = po_konta = po_faktury = 0`, `po_salon_demo = 1`,
   `salon_zachowany_bez_danych = 1` tylko przy `platnosci_subskrypcji` > 0 (inaczej 0),
   w `delete_salon_report` w każdym wierszu `usuniete = do_usuniecia`,
   `zanonimizowane = do_anonimizacji` i `inne_po = inne_przed`.
3. Błąd `[delete-salon] Odmowa …` albo `[delete-salon] Rozbieżność …`: stop, tekst błędu (bez id)
   do sesji głównej. Każdy inny błąd: też stop.
4. Do sesji głównej: wiersz `delete_salon_summary` (z `czas_bloku_s`) i liczby z raportu.
   Te liczby są oczekiwanym wynikiem produkcji (różnica dopuszczalna tylko w wierszach, które
   salon dodał między chwilą klonu a krokiem 6, np. nowa wizyta).
5. **Próg skali.** `czas_bloku_s` > 30 albo największa tabela > 1 mln wierszy
   (`do_usuniecia + inne_przed` w raporcie): stop przed krokiem 6 i przegląd bloku (Ethan, Leo).
   Blok liczy skrót treści każdej tabeli pod blokadą zapisu całej bazy, więc przy takiej skali
   blokada zatrzymałaby aplikację zbyt długo. Czas próby trafia do rejestru zawsze.
6. Klon usuwany zaraz po próbie, **bez kopii końcowej**: polecenie z sekcji 0.6 runbooka danych
   testowych, bez flagi `--enable-final-backup`. Potem dowód z sekcji 0.7: `only_prod=yes`
   (lista instancji) i `clone_backups_after=0`. Oba wyniki do rejestru.

## 5. Lista plików zasobnika (Darek, Studio produkcji, przed blokiem)

Blok SQL nie usuwa plików. Pliki salonu w zasobniku mediów to:

- **Pliki AI** z id salonu w nazwie (trasy w `src/app/api/ai/image/`):
  `banners/banner-<ID_SALONU>-…`, `ai-images/ai-image-<ID_SALONU>-…`,
  `enhanced/enhanced-<ID_SALONU>-…`, `service-illustrations/service-illustration-<ID_SALONU>-…`.
  Znajduje je sama nazwa, także po bloku.
- **Zdjęcia galerii** bez id salonu w nazwie (`gallery/<nazwa>` i miniatura
  `gallery/thumbs/<nazwa>`, `src/lib/storage.ts`). Ich listę daje tylko baza, więc trzeba ją
  odczytać **przed** blokiem. Pliku używanego też przez inny salon nie usuwamy.

Zdjęć pracowników ani awatarów aplikacja nie wgrywa do zasobnika. Wiersze
`ai_generated_media` nie wskazują plików.

**Zdjęcia wizyt** (`visit_photos`, migracja 0036) leżą w osobnym, prywatnym zasobniku
`<GCS_VISIT_PHOTOS_BUCKET>` (`src/lib/storage-private.ts`), wyłącznie pod prefiksem
`<ID_SALONU>/`. Listy nie trzeba odczytywać z bazy: prefiks znajduje je także po bloku (krok 7b).
Liczbę do rejestru daje to zapytanie (przed blokiem):

```sql
SELECT count(*) AS zdjecia_wizyt FROM public.visit_photos WHERE salon_id = '<ID_SALONU>';
```

`<PREFIKS_GCS>` to publiczny adres zasobnika bez ukośnika na końcu: wartość
`gh variable get GCS_PUBLIC_BASE_URL --env production-gcp`, a gdy jest pusta,
`https://storage.googleapis.com/<GCS_BUCKET>` (`src/lib/gcs-config.ts`). Do kroku 7 trafiają
tylko adresy z tym prefiksem.

```sql
WITH u AS (
  SELECT unnest(ARRAY[before_photo_url, after_photo_url]) AS url, salon_id FROM public.gallery_photos
), mine AS (
  SELECT DISTINCT url FROM u WHERE salon_id = '<ID_SALONU>' AND url IS NOT NULL
)
SELECT substr(m.url, length('<PREFIKS_GCS>/') + 1) AS obiekt
  FROM mine m
 WHERE NOT EXISTS (SELECT 1 FROM u WHERE u.url = m.url AND u.salon_id <> '<ID_SALONU>')
   AND starts_with(m.url, '<PREFIKS_GCS>/gallery/')
 ORDER BY 1;
```

Wynik pobierz jako CSV na dysk (`galeria.csv`), **bez wklejania do rozmowy**: nazwa obiektu może
pochodzić z nazwy pliku użytkownika. Do sesji głównej idzie tylko liczba wierszy. Osobno liczba
adresów spoza zasobnika GCS (np. Vercel Blob, ścieżki względne):

```sql
WITH u AS (
  SELECT unnest(ARRAY[before_photo_url, after_photo_url]) AS url, salon_id FROM public.gallery_photos
)
SELECT count(DISTINCT url) AS spoza_gcs
  FROM u
 WHERE salon_id = '<ID_SALONU>' AND url IS NOT NULL
   AND NOT starts_with(url, '<PREFIKS_GCS>/');
```

Oczekiwane: `spoza_gcs = 0` (liczba do rejestru). Więcej niż 0 = stop przed krokiem 6: tych
plików krok 7 nie usunie, a po bloku nie będzie już ich adresów. Sesja główna przygotowuje
osobne usunięcie.

## 6. Blok produkcyjny (wyłącznie Darek, Studio produkcji)

Warunki: krok 2 zielony, potwierdzenie z kroku 2a otrzymane, kopia faktur wysłana albo pisemna
rezygnacja (gdy `faktury` > 0), kopia danych wysłana albo niepotrzebna, próba zielona dla tych
samych id i poniżej progu skali, lista plików z kroku 5 zapisana, `spoza_gcs = 0`.

1. Otwórz `infra/db/cleanup/delete-one-salon.production.sql` z `main`, wpisz `salon_input`
   i `owner_input` z kroku 2.
2. Połączenie jako właściciel tabel (`myhelper_svc`), uruchom **cały** plik („Run”, bez
   zaznaczania).
3. Zielony wynik: `wariant = PRODUKCJA` i te same kryteria co w kroku 4.2; liczby zgodne z próbą
   (poza wierszami dodanymi po chwili klonu).
4. Błąd `[delete-salon] …`: blok niczego nie zmienił. Stop, tekst błędu (bez id) do sesji
   głównej. Nie poprawiaj pliku w edytorze, nie uruchamiaj fragmentów.
5. Do sesji głównej: wiersz `delete_salon_summary` i liczby z raportu.

## 7. Pliki zasobnika

`<GCS_BUCKET>` z `gh variable get GCS_BUCKET --env production-gcp`, projekt `<PROJECT_ID>` jak
w kroku 4.

**Najpierw ustawienia zasobnika (tylko odczyt, raz na wykonanie):**

```bash
set +x
gcloud --project=<PROJECT_ID> storage buckets describe "gs://<GCS_BUCKET>" --format="default(versioning_enabled,soft_delete_policy)"
```

Oczekiwane: `versioning_enabled` puste albo `False` i `soft_delete_policy` z
`retentionDurationSeconds` nie większym niż 2592000 (30 dni; domyślnie 604800, czyli 7 dni).
`versioning_enabled: True` = stop i pytanie do Ryana: starsze wersje obiektów zostałyby bez
końca, więc obietnica usunięcia w 30 dni byłaby nieprawdziwa. Wynik do rejestru.

**Usunięcie.** Listy nazw nie wypisujemy na ekran, polecenia kończą się liczbą. Listowanie
zasobnika ma osobny kod wyjścia: `ls_exit` inny niż 0 (logowanie, uprawnienia, zły projekt)
zatrzymuje blok przed usunięciem, bo pusta lista wyglądałaby jak sukces.

```bash
set +x
B='<GCS_BUCKET>'
SID='<ID_SALONU>'
del_guard() { [[ -n "$B" && "$B" != '<GCS_BUCKET>' && "$SID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; }
if del_guard; then
  LS="$(gcloud --project=<PROJECT_ID> storage ls --recursive "gs://$B")"
  LS_EXIT=$?
  echo "ls_exit=$LS_EXIT"
  if [[ $LS_EXIT -ne 0 ]]; then
    echo "stop=ls"
  else
    AI="$(printf '%s\n' "$LS" | grep '^gs://' | grep -F -- "-$SID-")"
    GAL="$(tail -n +2 galeria.csv | tr -d '"\r' | grep '^gallery/' | sed "s#^#gs://$B/#")"
    THUMBS="$(printf '%s\n' "$GAL" | grep . | sed 's#/gallery/#/gallery/thumbs/#')"
    ALL="$(printf '%s\n%s\n%s\n' "$AI" "$GAL" "$THUMBS" | grep '^gs://')"
    echo "ai=$(printf '%s' "$AI" | grep -c .) galeria=$(printf '%s' "$GAL" | grep -c .) do_usuniecia=$(printf '%s' "$ALL" | grep -c .)"
    if [[ -n "$ALL" ]]; then
      printf '%s\n' "$ALL" | gcloud --project=<PROJECT_ID> storage rm -I --continue-on-error >/dev/null 2>&1
      RM_EXIT=$?
      echo "rm_exit=$RM_EXIT"
    else
      RM_EXIT=0
      echo "rm_exit=skip"
    fi
    if [[ $RM_EXIT -eq 0 ]]; then rm -f galeria.csv; fi
  fi
else
  echo "guard=no"
fi
unset B SID LS LS_EXIT AI GAL THUMBS ALL RM_EXIT
unset -f del_guard
```

Oczekiwane: `ls_exit=0`, `galeria` = liczba z kroku 5, `rm_exit=0` albo `skip`.
`ls_exit` inny niż 0 albo `stop=ls` = nic nie usunięto: sprawdź logowanie `gcloud` i projekt,
powtórz blok; `galeria.csv` zostaje na dysku do powtórki. `rm_exit` inny niż 0 przy miniaturach
jest dopuszczalny (starsze zdjęcia mogą nie mieć miniatury); powtórka tego bloku po minucie da
wtedy `ls_exit=0` i `ai=0`, a `galeria.csv` usuwasz ręcznie po powtórce. `guard=no` =
niewpisany zasobnik albo id. Przy miękkim usuwaniu obiekty znikają na stałe dopiero po jego
czasie (odczyt wyżej); tę datę podajemy w odpowiedzi.

### 7b. Zasobnik prywatny zdjęć wizyt

`<GCS_VISIT_PHOTOS_BUCKET>` z `gh variable get GCS_VISIT_PHOTOS_BUCKET --env production-gcp`
(pusta wartość = zdjęcia wizyt nigdy nie były włączone, krok pomijamy i wpisujemy `skip` do
rejestru). Zasobnik zakłada `infra/gcp/storage-private.sh` bez wersjonowania i bez miękkiego
usuwania, więc usunięte obiekty znikają od razu; odczyt ustawień jak wyżej, z tą nazwą zasobnika:
`versioning_enabled: True` albo `soft_delete_policy` z czasem większym od 0 = stop i pytanie do Ryana.

Usuwamy cały prefiks salonu. Nazw nie wypisujemy na ekran, polecenia kończą się liczbą.
Listujemy cały zasobnik (jak wyżej): listowanie pustego prefiksu kończy się błędem, a osobny
`ls_exit` ma zatrzymywać blok tylko przy prawdziwym błędzie (logowanie, uprawnienia, projekt).

```bash
set +x
P='<GCS_VISIT_PHOTOS_BUCKET>'
SID='<ID_SALONU>'
priv_guard() { [[ -n "$P" && "$P" != '<GCS_VISIT_PHOTOS_BUCKET>' && "$SID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; }
if priv_guard; then
  LS="$(gcloud --project=<PROJECT_ID> storage ls --recursive "gs://$P" 2>&1)"
  LS_EXIT=$?
  echo "ls_exit=$LS_EXIT"
  if [[ $LS_EXIT -ne 0 ]] && printf '%s\n' "$LS" | grep -q 'matched no objects'; then
    # Pusty zasobnik: nie ma czego usuwać, to nie jest błąd logowania.
    echo "zdjecia_wizyt=0"
    echo "rm_exit=skip"
  elif [[ $LS_EXIT -ne 0 ]]; then
    echo "stop=ls"
  else
    # Tylko nazwy obiektów w formacie z CHECK-a visit_photos_object_name_format; wiersz nagłówka
    # katalogu (`gs://<zasobnik>/<ID_SALONU>/:`) i inne wpisy odpadają. Kropki w nazwie
    # zasobnika jako znak dosłowny.
    PRE="gs://${P//./[.]}/$SID/"
    PRIV="$(printf '%s\n' "$LS" | grep -E -- "^${PRE}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|webp)$")"
    echo "zdjecia_wizyt=$(printf '%s' "$PRIV" | grep -c .)"
    if [[ -n "$PRIV" ]]; then
      printf '%s\n' "$PRIV" | gcloud --project=<PROJECT_ID> storage rm -I --continue-on-error >/dev/null 2>&1
      echo "rm_exit=$?"
    else
      echo "rm_exit=skip"
    fi
  fi
else
  echo "guard=no"
fi
unset P SID LS LS_EXIT PRE PRIV
unset -f priv_guard
```

Oczekiwane: `ls_exit=0`, `rm_exit=0` albo `skip`, a powtórka bloku daje `zdjecia_wizyt=0`.
`zdjecia_wizyt` liczy tylko obiekty w formacie `<ID_SALONU>/<uuid>.<jpg|png|webp>` (bez wierszy
nagłówków katalogów), a `storage rm -I --continue-on-error` usuwa resztę także wtedy, gdy jeden
obiekt zwróci błąd; `rm_exit` inny niż 0 = powtórz blok i wpisz do rejestru liczbę z powtórki.
Jeśli `gcloud` zgłasza pusty zasobnik kodem innym niż 0 z komunikatem „matched no objects”, blok
traktuje to jak `zdjecia_wizyt=0` i `rm_exit=skip`. W próbie (krok 4) sprawdź na pustym zasobniku, że blok kończy się
`rm_exit=skip`, a nie `stop=ls`. `stop=ls` = nic nie usunięto: sprawdź logowanie `gcloud`, projekt
i nazwę zasobnika, powtórz blok. Obiekty, których nie usunięto, i tak znikają po 30 dniach od
zapisu (cykl życia zasobnika); w rejestrze zostaje wynik powtórki.

## 7a. Kopie zapasowe na żądanie (termin: blok + 30 dni)

Kopie automatyczne i PITR rotują po 7 dniach. Kopie na żądanie (`pre-migrate`, `pre-seed-demo`
i inne, `docs/runbook-krok-d.md` 3.6a) nie rotują same i zawierają dane salonu sprzed bloku.
W dniu bloku sesja główna listuje je (tylko odczyt, wyjście bez danych):

```bash
set +x
gcloud --project=<PROJECT_ID> sql backups list --instance=<SQL_INSTANCE> --filter="type=ON_DEMAND" --format='value(id,windowStartTime,description)'
```

`<SQL_INSTANCE>` z `gh variable get SQL_INSTANCE --env production-gcp`. Każda kopia z datą
sprzed bloku dostaje termin usunięcia: **data bloku + 30 dni** (albo wcześniejszy termin z 3.6a).
Termin i liczbę kopii wpisujemy do rejestru. Usuwa je sesja główna
(`gcloud --project=<PROJECT_ID> sql backups delete <ID> --instance=<SQL_INSTANCE>`), a usunięcie
potwierdza ponowna lista bez tych id. Wyjątek `pre-import` z 3.6a: termin 30 dni też obowiązuje;
dłuższy okres wycofania wymaga decyzji Darka i pytania do Ryana. Wpis w rejestrze zamykamy
(zdarzenie `zamknięta`) dopiero po potwierdzeniu usunięcia ostatniej kopii.

## 8. Odpowiedź do salonu i wpis w rejestrze

**Odpowiedź** (Darek, na adres konta właściciela, w terminie miesiąca od prośby):

- dane salonu usunięte dnia `<data>`; pliki w zasobniku znikają na stałe do `<data + czas
  miękkiego usuwania>`, kopie automatyczne nadpisują się w ciągu 7 dni, a kopie sprzed zmian
  usuwamy najpóźniej `<data bloku + 30 dni>` (polityka prywatności pkt 6);
- gdy `faktury` > 0: faktury, które salon wystawił swoim klientom, przekazaliśmy salonowi
  w kopii dnia `<data>` (albo: salon pisemnie zrezygnował z kopii dnia `<data>`) i usunęliśmy
  z MyHelper; przechowuje je salon jako ich wystawca;
- gdy `platnosci_subskrypcji` > 0: rozliczenia abonamentu salonu z MyHelper zostają do
  31 grudnia `<R+6>`, bo MyHelper jako podatnik musi je przechowywać, a potem je usuwamy;
- zostaje zapis akceptacji regulaminu i umowy powierzenia (przez czas umowy i 3 lata po jej
  końcu);
- gdy `konta_zachowane` > 0: konto, które ma powiązania z innym salonem, zostało; jego
  właściciel może poprosić o usunięcie konta osobno.

**Rejestr** (sesja główna, `docs/compliance/rejestr-usuniec-salonow.md`, nowy wiersz przez PR
przy każdym zdarzeniu): skrót salonu z kroku 2, data prośby, data potwierdzenia z kroku 2a
(z wynikiem SPF i DKIM i „personel poinformowany”), data kopii faktur albo rezygnacji, data
kopii danych (albo „nie dotyczy”) i usunięcia plików z dysku, data i `czas_bloku_s` próby,
usunięcie klonu (`only_prod`, `clone_backups_after`), data bloku i sha `main` pliku, liczby
z `delete_salon_summary`, liczby plików z kroków 5 i 7 (z `spoza_gcs`, `ls_exit`, `rm_exit`
i wersjonowaniem), termin i data usunięcia kopii na żądanie, data odpowiedzi i „usunąć po”
(31.12.R+6 albo „nie dotyczy”). **Bez** nazwy salonu, id, adresów i imion: rejestr ma pokazać,
że prośba została wykonana w terminie, a nie czyje dane dotyczyła. Notatkę Darka z id z kroku 2
usuwa się po wpisie odpowiedzi.

## Decyzje Ethana i Ryana

1. **Faktury salonu (`invoices`): oddać i usunąć.** Obowiązek przechowywania (ustawa o VAT
   art. 112, Ordynacja podatkowa art. 86, ustawa o rachunkowości art. 74) ma salon jako podatnik.
   MyHelper jako procesor może zatrzymać dane tylko z przepisu, który obowiązuje jego, a takiego
   nie ma. Zachowanie faktur bez polecenia salonu zrobiłoby z MyHelper administratora bez
   podstawy prawnej. Eksport w kroku 3 jest obowiązkowy, usunięcie po wysyłce albo pisemnej
   rezygnacji. Pytanie o dane nabywcy w zachowanej fakturze przestało dotyczyć.
2. **Paragony fiskalne (`fiscal_receipts`): oddać i usunąć, odmowa do PR paragonów.** Dowodem
   jest pamięć drukarki fiskalnej salonu; nasz wiersz to kopia robocza. Klucz obcy do wizyty
   zostaje z kaskadą. Do wejścia funkcji blok odmawia, a PR paragonów zdejmuje odmowę i dopisuje
   paragony do eksportu w kroku 3.
3. **Płatności abonamentu i salon bez danych: do 31 grudnia R+6.** `subscription_payments`,
   anulowana `salon_subscriptions` z płatnościami i wiersz `Salon usunięty` zostają; wiersz
   salonu nie pojawia się publicznie i nie daje dostępu. Pole „usunąć po” w rejestrze; usunięcie
   robi osobna procedura (właściciel: Ethan, przegląd w styczniu).
4. **Stripe: odmowa w bloku.** Subskrypcja z `stripe_subscription_id` albo `stripe_customer_id`
   zatrzymuje blok: dostawca dalej pobierałby opłaty, a identyfikator klienta prowadzi do danych
   osobowych u dostawcy. PR ze Stripe dopisze krok anulowania i ewentualnie zdejmie odmowę.

## Zmiana bloku

Zmiana tylko w `scripts/delete-one-salon-sql.ts`, potem
`pnpm exec tsx scripts/delete-one-salon-render.ts` i oba testy. Nowa tabela w schemacie bez decyzji
zatrzymuje test jednostkowy, a na bazie blok odmawia (`tabele spoza listy bloku`). Zmiana
decyzji dla tabeli z danymi osób albo dokumentów idzie przez pełny proces (baza, rozdzielenie
salonów).
