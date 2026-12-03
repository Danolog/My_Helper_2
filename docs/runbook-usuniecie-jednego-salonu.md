# Runbook: usunięcie jednego salonu na jego prośbę

Dla kogo: właściciel (Darek) przyjmuje prośbę, uruchamia odczyty i blok SQL w Cloud SQL Studio;
sesja główna przygotowuje kroki, prowadzi próbę na klonie z Darkiem i robi wpisy. Agenci nie mają
dostępu do bazy i niczego w niej nie uruchamiają.

Do czego: salon wypowiada umowę i prosi o usunięcie swoich danych (regulamin pkt 6.1, 6.4 i 6.6,
umowa powierzenia, strona kontaktu: prośba z adresu e-mail konta, realizacja do miesiąca).
Usuwamy dane **jednego** salonu i konta jego właściciela oraz personelu, jeśli nie są używane
gdzie indziej. Reszta bazy zostaje bez zmian, co blok sprawdza liczbą i skrótem treści.

## Terminy

- Prośba o usunięcie: realizacja **do miesiąca** od otrzymania (strona kontaktu).
- Kopia CSV (pkt 6.6): salon może o nią poprosić **przez 30 dni** od końca umowy; wysyłamy ją
  **w 14 dni**. Dane salonu usuwamy w ciągu 30 dni po tym terminie, a wcześniej, gdy salon
  sam prosi o usunięcie i kopii nie chce albo już ją dostał.
- Kopie zapasowe: usunięte dane znikają z kopii automatycznych po 7 dniach, a z kopii sprzed
  zmian po 30 dniach (polityka prywatności pkt 6). Tę informację dajemy w odpowiedzi (krok 8).

## Co blok usuwa, co zostaje, co anonimizuje

**Usuwa w całości** (wszystkie wiersze salonu, przez `salon_id` albo przez rodzica w tym salonie):
`salon_slug_history`, `clients`, `employees`, `service_categories`, `services`, `service_variants`, `appointments`, `deposit_status_events`, `deposit_payments`, `gallery_photos`, `albums`, `photo_albums`, `reviews`, `notifications`, `waiting_list`, `product_categories`, `products`, `promotions`, `promo_codes`, `loyalty_points`, `loyalty_transactions`, `ai_conversations`, `ai_generated_media`, `newsletters`, `marketing_consents`, `scheduled_posts`, `time_blocks`, `work_schedules`, `employee_services`, `employee_service_prices`, `employee_commissions`, `service_products`, `appointment_materials`, `treatment_history`, `product_usage`, `favorite_salons`.
Historia adresów strony (`salon_slug_history`) znika, więc stary adres salonu przestaje
przekierowywać i po czasie karencji może go zająć inny salon.

**Paragony fiskalne** (`fiscal_receipts`): żadna ścieżka aplikacji ich dziś nie zapisuje. Gdy salon
ma choć jeden, blok **odmawia** (`salon ma paragony fiskalne`), bo paragonu nie da się zachować bez
wizyty (klucz obcy z kaskadą). Decyzja: pytanie 3 niżej.

**Konta** (`user`, `session`, `account`, `push_subscriptions`, `temporary_access`, `verification`):
usuwane tylko konta wybrane regułą z następnej sekcji, z ich sesjami, danymi logowania,
subskrypcjami push, dostępami tymczasowymi (także nadanymi przez nie) i wierszami weryfikacji
e-maila i resetu hasła.

**Zostaje po anonimizacji:**

- `invoices` (faktury i paragony wystawione przez salon jego klientom): zostaje treść dokumentu,
  znikają powiązanie z wizytą, z kartą klienta i adres, na który wysłano dokument. Dane nabywcy
  w treści dokumentu zostają (pytanie 1 i 2).
- `salon_subscriptions`: subskrypcja z płatnościami zostaje jako anulowana (bez zaplanowanej
  zmiany planu); subskrypcja bez płatności znika.
- `salons`: gdy salon ma zachowane faktury albo płatności subskrypcji, wiersz salonu zostaje
  jako ich rodzic, z nazwą `Salon usunięty`, bez telefonu, e-maila, adresu, branży, ustawień,
  właściciela i adresu strony. Taki salon nie trafia do katalogu publicznego (katalog wymaga
  adresu, telefonu i branży) i nie ma strony. Bez takich dokumentów wiersz salonu znika.

**Zostaje bez zmian:**

- `subscription_payments`: płatności salonu za abonament (dowód rozliczenia MyHelper z salonem,
  bez danych osób). Pytanie 4.
- `legal_acceptances`: zapis akceptacji regulaminu i umowy powierzenia. MyHelper przechowuje go
  jako administrator przez czas umowy i 3 lata po jej końcu (umowa powierzenia § 13), a schemat
  celowo nie ma tu kluczy obcych.
- `subscription_plans` (katalog planów) i `auth_rate_limit` (klucze HMAC, wygasają same).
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
w odpowiedzi zdanie, że może je usunąć osobno (regulamin pkt 6.1).

## Pliki

| Plik | Do czego |
|---|---|
| `infra/db/cleanup/delete-one-salon.rehearsal.sql` | **PRÓBA** na klonie PITR. Kończy się `ROLLBACK` i niczego nie zmienia. |
| `infra/db/cleanup/delete-one-salon.production.sql` | **PRODUKCJA**. Kończy się `COMMIT`: dane salonu znikają na stałe. |
| `scripts/delete-one-salon-sql.ts` | Jedno źródło obu plików: decyzja na tabelę, reguła kont, kolejność. |
| `scripts/delete-one-salon-render.ts` | Generuje oba pliki (`pnpm exec tsx scripts/delete-one-salon-render.ts`). |

Oba pliki różnią się tylko nagłówkiem (`-- WARIANT: PRÓBA` albo `-- WARIANT: PRODUKCJA`),
stałymi `rehearsal` i `variant_label` oraz ostatnią instrukcją. Test jednostkowy
(`__tests__/lib/delete-one-salon.test.ts`) pilnuje, że pliki są wynikiem generatora, że każda
tabela schematu ma decyzję i że każda tabela z danymi salonu albo konta jest usuwana albo stoi
na liście zachowanych z uzasadnieniem. Test na Postgresie
(`__tests__/pg/delete-one-salon.pg.test.ts`, tylko CI) uruchamia oba pliki na bazie z salonem
demo, salonem do usunięcia i drugim salonem.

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
6. Salon nie ma paragonów fiskalnych.
7. Liczby i skróty przed; anonimizacja, potem usunięcie; kontrola, że usunięto i zanonimizowano
   dokładnie tyle, ile policzono, że nic do usunięcia nie zostało, że każdy zachowany wiersz jest
   w pełni zanonimizowany i że **wiersze innych salonów i kont mają tę samą liczbę i skrót**.
8. Odczyt po: zero wizyt, klientów, pracowników, adresów strony i usuwanych kont; salon demo
   na miejscu. W próbie dodatkowo dowód, że wycofanie przywróciło wiersze salonu.

Wynik: `delete_salon_summary` (jeden wiersz liczb) i `delete_salon_report` (liczby na tabelę:
`do_usuniecia`, `usuniete`, `do_anonimizacji`, `zanonimizowane`, `inne_przed`, `inne_po`).
Bez id, nazw i adresów.

## Kto co robi

| Krok | Kto |
|---|---|
| 1. Przyjęcie prośby, weryfikacja nadawcy | Darek (skrzynka kontaktowa) |
| 2. Odczyt weryfikacji w Studio produkcji | Darek |
| 3. Kopia CSV, jeśli salon prosi | Darek (eksport), sesja główna przygotowuje zapytania |
| 4. Próba na klonie PITR | Darek w terminalu i Studio klonu; sesja główna prowadzi |
| 5. Lista plików zasobnika | Darek w Studio produkcji |
| 6. Blok produkcyjny | **wyłącznie Darek**, Studio produkcji |
| 7. Usunięcie plików zasobnika | Darek albo sesja główna z uprawnieniem do obiektów |
| 8. Odpowiedź i wpis w rejestrze | Darek wysyła, sesja główna przygotowuje tekst i wpis |

Do sesji głównej trafiają tylko liczby z wyników (bez id, nazw i adresów) i daty.

## 1. Przyjęcie prośby i weryfikacja tożsamości

Prośba przychodzi e-mailem (strona kontaktu). Prawo do zlecenia usunięcia salonu ma
**właściciel salonu**, czyli osoba z konta, które jest `salons.owner_id`. Pracownik salonu nie
zleca usunięcia salonu (może poprosić o usunięcie własnego konta, regulamin pkt 6.1).

1. Nadawca prośby = adres e-mail konta właściciela (sprawdza odczyt w kroku 2). Prośba z innego
   adresu: odpowiadamy, żeby napisał z adresu konta, i nie robimy nic więcej.
2. Prośba musi jednoznacznie wskazywać salon (nazwa albo adres strony). Właściciel z kilkoma
   salonami wskazuje który; blok usuwa jeden salon na raz.
3. Wątpliwość co do nadawcy (np. adres konta przejęty, sprzeczne prośby): potwierdzenie
   odpowiedzią na adres konta przed krokiem 2 i pytanie do Ryana.
4. Data otrzymania prośby = początek terminu miesiąca. Wpis w rejestrze (krok 8) od razu,
   ze statusem „przyjęta”.

## 2. Odczyt weryfikacji (Darek, Studio produkcji, tylko odczyt)

W miejsce `<ADRES_NADAWCY>` wpisz w edytorze adres, z którego przyszła prośba. Zapytania tylko
czytają.

```sql
SELECT s.id AS id_salonu, u.id AS id_konta_wlasciciela, s.name AS nazwa_salonu, s.slug,
       (SELECT count(*) FROM public.salons x WHERE x.owner_id = u.id) AS salony_konta,
       (SELECT count(*) FROM public.invoices i WHERE i.salon_id = s.id) AS faktury,
       (SELECT count(*) FROM public.subscription_payments p WHERE p.salon_id = s.id) AS platnosci_subskrypcji,
       (SELECT count(*) FROM public.fiscal_receipts f WHERE f.salon_id = s.id) AS paragony_fiskalne,
       (SELECT count(*) FROM public.gallery_photos g WHERE g.salon_id = s.id) AS zdjecia_galerii
  FROM public."user" u
  JOIN public.salons s ON s.owner_id = u.id
 WHERE lower(u.email) = lower('<ADRES_NADAWCY>');
```

Oczekiwane: jeden wiersz z salonem z prośby. Zero wierszy = nadawca nie jest właścicielem
żadnego salonu: stop, odpowiedź z kroku 1.1. Kilka wierszy = wybierz wiersz salonu wskazanego
w prośbie. `paragony_fiskalne` > 0 = stop, pytanie 3.

`id_salonu` i `id_konta_wlasciciela` Darek trzyma u siebie do kroków 4 i 6 (np. w notatce
lokalnej, usuwanej po kroku 8). Do sesji głównej idą tylko liczby: `salony_konta`, `faktury`,
`platnosci_subskrypcji`, `paragony_fiskalne`, `zdjecia_galerii`.

## 3. Kopia CSV (pkt 6.6, tylko gdy salon o nią prosi)

Zakres z regulaminu: baza klientów, historia wizyt i historia powiadomień. Eksport robi Darek
w Studio produkcji (wynik zapytania → pobranie CSV), **przed** krokiem 6. Wpisz `<ID_SALONU>`
z kroku 2.

```sql
-- Klienci
SELECT * FROM public.clients WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
-- Wizyty
SELECT * FROM public.appointments WHERE salon_id = '<ID_SALONU>' ORDER BY start_time;
-- Powiadomienia
SELECT * FROM public.notifications WHERE salon_id = '<ID_SALONU>' ORDER BY created_at;
```

Pliki wysyłamy **tylko na adres konta właściciela**, jako archiwum zaszyfrowane hasłem; hasło
idzie osobnym kanałem (SMS na telefon salonu albo rozmowa). Po wysyłce pliki z dysku Darka
usuwamy. Termin: 14 dni od prośby o kopię. W rejestrze: data wysyłki i liczba wierszy w każdym
pliku, bez treści.

## 4. Próba na klonie PITR

Klon tworzy się i usuwa dokładnie jak w `docs/runbook-usuniecie-danych-testowych.md`, sekcja 0
(zmienne z `gh variable get … --env production-gcp`, strażnik, `gcloud sql instances clone` na
chwilę tuż po kroku 2, koszt klonu zatwierdza Darek, usunięcie klonu zaraz po próbie). Projekt
w poleceniach to `<PROJECT_ID>` z `gh variable get GCP_PROJECT_ID --env production-gcp`; nie
wpisujemy go do repo ani do kolejki.

1. W Studio **klonu** (nie produkcji) otwórz `infra/db/cleanup/delete-one-salon.rehearsal.sql`,
   wpisz `salon_input` i `owner_input` z kroku 2 i uruchom **cały** plik.
2. Zielony wynik: `delete_salon_summary.wariant = PRÓBA`, `po_wizyty = po_klienci =
   po_pracownicy = po_adresy = po_konta = 0`, `po_salon_demo = 1`, w `delete_salon_report`
   w każdym wierszu `usuniete = do_usuniecia`, `zanonimizowane = do_anonimizacji` i
   `inne_po = inne_przed`.
3. Błąd `[delete-salon] Odmowa …` albo `[delete-salon] Rozbieżność …`: stop, tekst błędu (bez id)
   do sesji głównej. Każdy inny błąd: też stop.
4. Do sesji głównej: wiersz `delete_salon_summary` i liczby z raportu. Te liczby są
   oczekiwanym wynikiem produkcji (różnica dopuszczalna tylko w wierszach, które salon dodał
   między chwilą klonu a krokiem 6, np. nowa wizyta).
5. Klon usuwany zaraz po próbie.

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

```sql
WITH u AS (
  SELECT unnest(ARRAY[before_photo_url, after_photo_url]) AS url, salon_id FROM public.gallery_photos
), mine AS (
  SELECT DISTINCT url FROM u WHERE salon_id = '<ID_SALONU>' AND url IS NOT NULL
)
SELECT regexp_replace(m.url, '^.*/(gallery/)', '\1') AS obiekt
  FROM mine m
 WHERE NOT EXISTS (SELECT 1 FROM u WHERE u.url = m.url AND u.salon_id <> '<ID_SALONU>')
   AND m.url ~ '/gallery/'
 ORDER BY 1;
```

Wynik pobierz jako CSV na dysk (`galeria.csv`), **bez wklejania do rozmowy**: nazwa obiektu może
pochodzić z nazwy pliku użytkownika. Do sesji głównej idzie tylko liczba wierszy.

## 6. Blok produkcyjny (wyłącznie Darek, Studio produkcji)

Warunki: krok 2 zielony, kopia CSV wysłana albo niepotrzebna, próba zielona dla tych samych id,
lista plików z kroku 5 zapisana.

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
w kroku 4. Listy nazw nie wypisujemy na ekran, polecenia kończą się liczbą.

```bash
set +x
B='<GCS_BUCKET>'
SID='<ID_SALONU>'
del_guard() { [[ -n "$B" && "$B" != '<GCS_BUCKET>' && "$SID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]]; }
if del_guard; then
  AI="$(gcloud --project=<PROJECT_ID> storage ls "gs://$B/**" 2>/dev/null | grep -F -- "-$SID-")"
  GAL="$(tail -n +2 galeria.csv | tr -d '"\r' | grep '^gallery/' | sed "s#^#gs://$B/#")"
  THUMBS="$(printf '%s\n' "$GAL" | grep . | sed 's#/gallery/#/gallery/thumbs/#')"
  ALL="$(printf '%s\n%s\n%s\n' "$AI" "$GAL" "$THUMBS" | grep '^gs://')"
  echo "ai=$(printf '%s' "$AI" | grep -c .) galeria=$(printf '%s' "$GAL" | grep -c .) do_usuniecia=$(printf '%s' "$ALL" | grep -c .)"
  if [[ -n "$ALL" ]]; then
    printf '%s\n' "$ALL" | gcloud --project=<PROJECT_ID> storage rm -I --continue-on-error >/dev/null 2>&1
    echo "rm_exit=$?"
  else
    echo "rm_exit=skip"
  fi
else
  echo "guard=no"
fi
unset B SID AI GAL THUMBS ALL
unset -f del_guard
rm -f galeria.csv
```

Oczekiwane: `galeria` = liczba z kroku 5, `rm_exit=0` albo `skip`. `rm_exit` inny niż 0 przy
miniaturach jest dopuszczalny (starsze zdjęcia mogą nie mieć miniatury); powtórka tego bloku
po minucie da wtedy `ai=0`. `guard=no` = niewpisany zasobnik albo id. Przy miękkim usuwaniu w
zasobniku obiekty znikają na stałe dopiero po jego czasie (domyślnie 7 dni); tę datę podajemy
w odpowiedzi.

## 8. Odpowiedź do salonu i wpis w rejestrze

**Odpowiedź** (Darek, na adres konta właściciela, w terminie miesiąca od prośby):

- dane salonu usunięte dnia `<data>`; kopie zapasowe nadpisują się w ciągu 7 dni, kopie sprzed
  zmian w ciągu 30 dni (polityka prywatności pkt 6);
- zostają: faktury wystawione przez salon jego klientom (bez powiązania z kartami klientów
  i adresów wysyłki) i rozliczenia abonamentu, bo wymagają tego przepisy o rachunkowości, oraz
  zapis akceptacji regulaminu i umowy powierzenia (przez czas umowy i 3 lata po jej końcu);
  treść tego punktu zależy od odpowiedzi na pytania 1, 2 i 4;
- gdy `konta_zachowane` > 0: konto, które ma powiązania z innym salonem, zostało; jego
  właściciel może poprosić o usunięcie konta osobno.

**Rejestr** (sesja główna, `memory/linear-kolejka.md`, sekcja usunięć salonów): numer kolejny
prośby, data otrzymania, data kopii CSV (albo „nie dotyczy”), data próby, data bloku, sha `main`
pliku, liczby z `delete_salon_summary`, liczby plików z kroku 7, data odpowiedzi. **Bez** nazwy
salonu, id, adresów i imion: rejestr ma pokazać, że prośba została wykonana w terminie, a nie
czyje dane dotyczyła. Notatkę Darka z id z kroku 2 usuwa się po wpisie.

## Pytania do Ethana i Ryana (przed pierwszym użyciem na produkcji)

Domyślnie blok zachowuje dokumenty rozliczeniowe i anonimizuje je tam, gdzie to możliwe. Do
decyzji:

1. **Faktury salonu (`invoices`).** MyHelper jest tu procesorem: faktury salonu wobec jego
   klientów przechowuje salon jako podatnik. Czy po końcu umowy mamy je zwrócić (CSV) i usunąć,
   zamiast zachowywać u siebie? Jeśli usuwamy, `invoices` przechodzi z anonimizacji do
   usunięcia, a wiersz salonu znika, gdy nie ma płatności subskrypcji.
2. **Dane nabywcy w zachowanej fakturze.** Blok usuwa powiązanie z kartą klienta i adres wysyłki,
   ale treść dokumentu (nabywca na fakturze) zostaje. Czy to wystarcza, czy dane nabywcy też
   mają zniknąć?
3. **Paragony fiskalne (`fiscal_receipts`).** Dziś żaden kod ich nie zapisuje, a blok odmawia,
   gdy salon je ma. Gdy funkcja wejdzie: zachować (zmiana schematu: klucz obcy do wizyty bez
   kaskady) czy usuwać?
4. **Płatności abonamentu i salon bez danych** (`subscription_payments`, `salon_subscriptions`,
   `salons`). Okres przechowywania (5 lat od końca roku podatkowego?) i kto po nim usuwa
   wiersze. Czy wiersz salonu z nazwą `Salon usunięty` jako rodzic dokumentów jest akceptowalny?
5. **Stripe.** Produkcja nigdy nie używała Stripe, więc anulowanie subskrypcji u dostawcy płatności
   nie dotyczy. Gdy Stripe wejdzie, runbook dostaje krok anulowania i usunięcia klienta Stripe
   przed blokiem.

## Zmiana bloku

Zmiana tylko w `scripts/delete-one-salon-sql.ts`, potem
`pnpm exec tsx scripts/delete-one-salon-render.ts` i oba testy. Nowa tabela w schemacie bez decyzji
zatrzymuje test jednostkowy, a na bazie blok odmawia (`tabele spoza listy bloku`). Zmiana
decyzji dla tabeli z danymi osób albo dokumentów idzie przez pełny proces (baza, rozdzielenie
salonów).
