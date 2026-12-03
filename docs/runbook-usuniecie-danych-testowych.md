# Runbook: usunięcie danych testowych z produkcji

Dla kogo: właściciel (Darek) uruchamia bloki SQL, sesja główna robi kopię zapasową i wpisy.
Do czego: przed pierwszym zaproszeniem prawdziwego salonu usuwamy z bazy produkcyjnej wszystko,
co powstało w testach. Warunek twardy z procedury zaproszenia, sekcja 1a
(`docs/procedura-zaproszenia-salonu.md`).

## Co usuwa, a co zostaje

Na produkcji nie było prawdziwego salonu, więc kryterium jest jedno: **usuwamy wszystko poza
salonem demo i kontem demo**. Blok nie wybiera kont po adresach e-mail ani po nazwach, więc
w repo nie ma żadnego adresu konta testowego.

- **Usuwa:** salony testowe ze wszystkimi danymi (klienci, wizyty, także rezerwacje gości,
  pracownicy, grafiki, usługi, magazyn, promocje, faktury, zadatki, powiadomienia, rozmowy AI,
  lista oczekujących, akceptacje dokumentów, subskrypcje i ich płatności), wszystkie konta poza
  kontem demo (właściciele, personel, klienci portalu) z sesjami, danymi logowania,
  subskrypcjami push, dostępami tymczasowymi i wierszami weryfikacji, a także ulubiony salon
  demo zapisany przez konto testowe.
- **Zostaje:** salon demo (`DEMO_SALON_ID` z `src/lib/demo-salon.ts`) z całą zawartością,
  konto demo (`DEMO_OWNER_USER_ID` z `scripts/seed-demo-constants.ts`) z sesjami i danymi
  logowania, katalog planów (`subscription_plans`) i liczniki prób logowania
  (`auth_rate_limit`, same klucze HMAC, wygasają same).
- **Skutek uboczny:** znika też konto, którym właściciel logował się do panelu administratora
  (`/admin`). Uprawnienie administratora wynika z listy adresów `ADMIN_EMAILS`, a nie z konta,
  więc po usunięciu wystarczy założyć konto na ten sam adres. Lista `BETA_ALLOWED_OWNER_EMAILS`
  się nie zmienia. Po ponownej rejestracji **nie zakładaj salonu** i powtórz odczyt 1a (krok 5.4).
- **Poza blokiem:** pliki w zasobniku mediów. Po bloku do usunięcia jest każdy plik, do którego
  nie odwołuje się demo; robi to sesja główna osobno (krok 6).

## Pliki

| Plik | Do czego |
|---|---|
| `infra/db/cleanup/delete-test-data.rehearsal.sql` | **PRÓBA** na klonie PITR. Kończy się `ROLLBACK` i niczego nie usuwa, nawet uruchomiona częściowo. |
| `infra/db/cleanup/delete-test-data.production.sql` | **PRODUKCJA**. Kończy się `COMMIT`: dane testowe znikają na stałe. |
| `scripts/cleanup-test-data-sql.ts` | Jedno źródło obu plików: lista tabel, warunki, kolejność, limit salonów. |
| `scripts/cleanup-test-data-render.ts` | Generuje oba pliki (`pnpm exec tsx scripts/cleanup-test-data-render.ts`). |

Oba pliki powstają z tego samego tekstu. Różnią się tylko nagłówkiem (pierwsza linia:
`-- WARIANT: PRÓBA` albo `-- WARIANT: PRODUKCJA`), stałą `rehearsal` w bloku i ostatnią
instrukcją. Wynik każdego uruchomienia ma kolumnę `wariant` z napisem `PRÓBA` albo
`PRODUKCJA`, więc z wyniku widać, który plik poszedł. Test jednostkowy
(`__tests__/lib/cleanup-test-data.test.ts`) pilnuje, że pliki w repo są dokładnie wynikiem
generatora i że każda tabela schematu ma decyzję. Test na Postgresie
(`__tests__/pg/cleanup-test-data.pg.test.ts`, tylko w CI) uruchamia oba pliki na bazie z
salonem demo i dwoma salonami testowymi.

## Co sprawdza blok, zanim cokolwiek usunie

Wszystko dzieje się w jednej transakcji. Każda rozbieżność kończy blok błędem zaczynającym się
od `[cleanup]`. Blok `DO` jest jedną instrukcją: błąd w nim wycofuje wszystko, co ten blok
zrobił, więc **nic się nie zmienia**. Jak Cloud SQL Studio dzieli plik na instrukcje, nie jest
sprawdzone; dlatego próba ma kryterium zielonego wyniku (krok 1.3), a produkcja procedurę na
nieznany błąd (krok 4).

1. Login, którym jesteś zalogowany, jest właścicielem tabel (`myhelper_svc`). Inny login
   mógłby widzieć okrojoną bazę przez RLS i blok policzyłby fałszywe zera.
2. W bazie są dokładnie tabele, które blok zna (plus tabela migracji), i nie ma wyzwalaczy.
   Tabela spoza listy albo wyzwalacz = odmowa z nazwą.
3. Blok blokuje zapis do wszystkich tych tabel do końca transakcji (odczyty aplikacji działają,
   zapisy czekają kilka sekund).
4. Salon demo istnieje dokładnie raz i należy do konta demo, konto demo istnieje.
5. Salonów poza demo jest **najwyżej 2** (stan z odczytu po seedzie demo). Więcej = odmowa:
   po pierwszym zaproszeniu salonów przybywa, a blok nie może usunąć prawdziwego salonu.
   Kont poza kontem demo jest **najwyżej 10** (`MAX_USERS_OUTSIDE_DEMO`, szacunek kont
   testowych z zapasem). Rejestracja konta jest otwarta, a bramka bety blokuje tylko założenie
   salonu, więc limit salonów nie zatrzyma obcego konta. Więcej kont = odmowa.
6. Po usunięciu, w tej samej transakcji: w każdej tabeli zero wierszy do usunięcia, liczba
   usuniętych równa liczbie sprzed bloku, a wiersze, które zostają (demo, plany, liczniki),
   mają tę samą liczbę i ten sam skrót treści co przed. Na koniec odczyt z procedury 1a:
   cztery zera i salon demo = 1.

Wynik to dwie tabele z liczbami (w Studio: lista „All results”):

- `cleanup_summary`: `wariant`, `salony_poza_demo_przed`, `konta_poza_demo_przed`,
  `usuniete_razem`, odczyt 1a po
  usunięciu (`po_salony`, `po_wizyty`, `po_klienci`, `po_akceptacje`, `po_salon_demo`),
  `po_konto_demo`, `tabele`;
- `cleanup_report`: dla każdej tabeli `do_usuniecia`, `usuniete`, `zostaje_przed`, `zostaje_po`.

Wynik nie zawiera wierszy z bazy, tylko nazwy tabel i liczby, więc można go przepisać do
kolejki zadań.

## Kto co robi

| Krok | Kto | Zgoda |
|---|---|---|
| 1. Próba na klonie PITR | Darek w Cloud SQL Studio klonu | Ethan podpisuje wynik próby |
| 2. Kopia `pre-cleanup` | sesja główna (`gcloud`, bez połączenia z bazą); bez uprawnienia Darek | — |
| 3. Odczyt przed | Darek w Studio | — |
| 4. Blok produkcyjny | wyłącznie Darek (procedura 1a) | zielona próba (krok 1.3) i te same liczby w odczycie przed (krok 3) |
| 5. Odczyty po | Darek (SQL), sesja główna (`curl`) | — |
| 6. Zasobnik mediów | sesja główna | — |
| 7. Wpis w kolejce i rejestr 9c | sesja główna (kolejka), Darek (rejestr 9c) | — |

Zasady z `docs/runbook-admin-cloud-sql-studio.md` obowiązują bez zmian: logowanie jako
`myhelper_svc`, hasło z sekretu `postgres-url` (każdy odczyt = wpis w rejestrze 9c,
`docs/runbook-krok-d.md`), profil przeglądarki bez rozszerzenia Claude, bez podglądu tabel
z danymi klientów w panelu bocznym, do rozmowy z sesją główną trafiają tylko liczby.

Identyfikatory chmury nie trafiają do repo. `<PROJECT_ID>` bierzesz z
`gh variable get GCP_PROJECT_ID --env production-gcp --repo Danolog/My_Helper_2`, instancję
produkcyjną `<SQL_INSTANCE>` z `gh variable get SQL_INSTANCE --env production-gcp --repo Danolog/My_Helper_2`,
nazwę klonu `<INSTANCJA_KLONU>` z utworzenia klonu (`gcloud sql instances clone`).

## 1. Próba na klonie PITR

Na klonie z chwili T (po `rls-check`), zanim klon zostanie usunięty.

1. Konsola GCP, projekt `<PROJECT_ID>`, SQL, **instancja `<INSTANCJA_KLONU>`** (sprawdź nazwę
   w nagłówku strony: to ma być klon, nie `<SQL_INSTANCE>`), Cloud SQL Studio, login `myhelper_svc`.
2. Wklej **cały** plik `infra/db/cleanup/delete-test-data.rehearsal.sql` z `main` i kliknij
   **Run** (nie „Run selected”).
3. **Próba jest zielona tylko wtedy, gdy w wyniku widać obie tabele**, `cleanup_summary`
   i `cleanup_report`, a `wariant` = `PRÓBA`. Oczekiwane w `cleanup_summary`:
   `salony_poza_demo_przed` = 2, `konta_poza_demo_przed` równe `do_usuniecia` dla `user`
   w `cleanup_report`, `po_salony`, `po_wizyty`, `po_klienci`, `po_akceptacje` = 0, `po_salon_demo` = 1,
   `po_konto_demo` = 1. W `cleanup_report` w każdym wierszu `usuniete` = `do_usuniecia`
   i `zostaje_po` = `zostaje_przed`; `do_usuniecia` dla `salons` = 2, dla `clients` i
   `appointments` takie jak w odczycie po seedzie demo (poza demo: 2 klientów, 5 wizyt).
4. Przepisz do notatki z próby: `cleanup_summary` w całości i kolumny `tabela`, `do_usuniecia`
   z `cleanup_report` (tylko tabele z liczbą większą od 0), w tym `do_usuniecia` dla `user`
   (liczba kont poza demo). Te liczby porównujemy w kroku 3.
5. Kontrola, że próba niczego nie usunęła: odczyt 1a (krok 3 niżej) na klonie daje
   `salony` = 2, czyli to samo co przed próbą.

Błąd `[cleanup] Odmowa: …` albo `[cleanup] Rozbieżność: …`: nic się nie zmieniło. Przepisz
sam komunikat (zawiera tylko nazwy tabel i liczby) do sesji głównej. Blok produkcyjny nie rusza do czasu
poprawki bloku i nowej próby.

**Każdy inny błąd albo brak którejkolwiek z dwóch tabel wyniku** (w szczególności
`relation "cleanup_summary" does not exist`) to też stop przed produkcją i pytanie do Ethana.
Taki wynik może znaczyć, że Studio wykonało instrukcje pliku osobno, każdą w swojej transakcji.
W próbie nic się wtedy nie dzieje, ale na produkcji ten sam tryb zatwierdziłby usunięcie bez
raportu.

## 2. Kopia na żądanie `pre-cleanup` (tuż przed blokiem)

Sesja główna, bez połączenia z bazą (jak kopia przed migracją). Data w nazwie: dzień uruchomienia.

```bash
gcloud --project=<PROJECT_ID> sql backups create --instance=<SQL_INSTANCE> --description='pre-cleanup-<RRRRMMDD>'
gcloud --project=<PROJECT_ID> sql backups list --instance=<SQL_INSTANCE> --filter="description='pre-cleanup-<RRRRMMDD>'" --format='value(id,status,description)'
```

Oczekiwane: jeden wiersz `<ID> SUCCESSFUL pre-cleanup-<RRRRMMDD>`. Inny wynik = stop, bez bloku.
`<ID>` kopii trafia do wpisu w kolejce (krok 7).

## 3. Odczyt przed (Darek, Studio produkcji)

Konsola GCP, instancja **`<SQL_INSTANCE>`**, Cloud SQL Studio, login `myhelper_svc`. Najpierw
zapytanie kontrolne z `docs/runbook-admin-cloud-sql-studio.md` (sekcja 1, krok 3), potem:

```sql
BEGIN READ ONLY;
-- Id salonu demo i konta demo: stałe z repo (src/lib/demo-salon.ts, scripts/seed-demo-constants.ts).
WITH demo AS (SELECT '00000000-0000-4000-8000-d00000000001'::uuid AS id)
SELECT
  (SELECT count(*) FROM salons            WHERE id       <> (SELECT id FROM demo)) AS salony,
  (SELECT count(*) FROM appointments      WHERE salon_id <> (SELECT id FROM demo)) AS wizyty,
  (SELECT count(*) FROM clients           WHERE salon_id <> (SELECT id FROM demo)) AS klienci,
  (SELECT count(*) FROM legal_acceptances WHERE salon_id <> (SELECT id FROM demo)) AS akceptacje,
  (SELECT count(*) FROM salons            WHERE id        = (SELECT id FROM demo)) AS salon_demo,
  (SELECT count(*) FROM clients           WHERE salon_id  = (SELECT id FROM demo)) AS demo_klienci,
  (SELECT count(*) FROM appointments      WHERE salon_id  = (SELECT id FROM demo)) AS demo_wizyty,
  (SELECT count(*) FROM employees         WHERE salon_id  = (SELECT id FROM demo)) AS demo_pracownicy,
  (SELECT count(*) FROM "user"            WHERE id = 'demo-owner-user-id-00001')    AS konto_demo,
  (SELECT count(*) FROM "user"            WHERE id <> 'demo-owner-user-id-00001')   AS konta_poza_demo;
ROLLBACK;
```

Pięć pierwszych kolumn to dokładnie zapytanie z procedury 1a. Kolumny `demo_*` i
`konto_demo` to liczby demo do porównania po bloku. `konta_poza_demo` to konta, które blok
usunie: rejestracja konta jest otwarta, więc obca osoba może dopisać konto bez salonu, a pięć
kolumn z procedury 1a tego nie pokaże.

Warunek przejścia do kroku 4: `salony`, `wizyty`, `klienci`, `akceptacje` równe liczbom
`do_usuniecia` z próby (krok 1.4) dla `salons`, `appointments`, `clients`,
`legal_acceptances`, `konta_poza_demo` równe `do_usuniecia` dla `user` z próby (krok 1.4),
`salon_demo` = 1, `konto_demo` = 1. Rozbieżność w którejkolwiek kolumnie (ktoś coś dopisał
od chwili T, np. nowe konto) = stop i pytanie do Ethana: nowa próba albo świadoma zgoda na
nowe liczby.
Blok produkcyjny kończy się `COMMIT`, więc to porównanie jest ostatnią chwilą na decyzję.

## 4. Blok produkcyjny (wyłącznie Darek)

1. Ta sama karta Studio na **`<SQL_INSTANCE>`**, login `myhelper_svc`.
2. Wklej **cały** plik `infra/db/cleanup/delete-test-data.production.sql` z `main` (pierwsza
   linia: `-- WARIANT: PRODUKCJA`) i kliknij **Run**. Nie zaznaczaj fragmentu.
3. Oczekiwane w `cleanup_summary`: `wariant` = `PRODUKCJA`, `salony_poza_demo_przed` = 2,
   `konta_poza_demo_przed` równe `konta_poza_demo` z kroku 3, cztery zera `po_*`, `po_salon_demo` = 1, `po_konto_demo` = 1, `usuniete_razem` równe sumie
   z próby, o ile odczyt przed był równy próbie.
4. Przepisz `cleanup_summary` i liczby z `cleanup_report` (tabele z `usuniete` > 0) do sesji
   głównej.

Błąd `[cleanup] …`: nic się nie zmieniło, przepisz komunikat do sesji głównej, bez ponawiania.
Błąd przekroczenia czasu blokady (`lock timeout`): aplikacja trzymała zapis dłużej niż 5 s;
nic się nie zmieniło, można uruchomić plik ponownie po minucie.

**Każdy inny błąd** (np. `relation "cleanup_summary" does not exist`, zerwane połączenie,
brak wyniku): nie wiadomo, czy usunięcie zostało zatwierdzone. **Nie uruchamiaj pliku
ponownie.** Najpierw odczyt z kroku 5.1, wynik i komunikat do sesji głównej:

- odczyt równy krokowi 3: nic się nie zmieniło; ponowienie dopiero po decyzji Ethana;
- `salony`, `wizyty`, `klienci`, `akceptacje`, `konta_poza_demo` = 0, a liczby demo
  równe krokowi 3: usunięcie zostało zatwierdzone bez raportu; bez ponawiania, dalej krok 5;
- cokolwiek innego: incydent P0 do Ethana i Darka (jak niżej, po `COMMIT`).

## 5. Odczyty po bloku

1. **Procedura 1a** (Darek, Studio): ten sam blok co w kroku 3. Oczekiwane: `salony`, `wizyty`,
   `klienci`, `akceptacje`, `konta_poza_demo` = 0, `salon_demo` = 1, a `demo_klienci`, `demo_wizyty`,
   `demo_pracownicy`, `konto_demo` **równe** wartościom z kroku 3. To jest niezależny odczyt
   kontrolny, którego wymaga procedura 1a.
2. **Procedura 1b** (sesja główna, co najmniej 60 s po bloku):

   ```bash
   curl -s "https://<adres aplikacji>/api/salons" | grep -o '"count":[0-9]*'
   ```

   Oczekiwane: `"count":0`.
3. Logowanie na konto demo działa, pulpit demo się ładuje (sesja główna albo Darek, bez zmian
   w danych).
4. **Ponowna rejestracja konta administratora** (Darek, jeśli potrzebny jest `/admin`): konto
   na ten sam adres co wcześniej. **Nie zakładaj salonu**: nie klikaj zachęty do utworzenia
   salonu w panelu. Adres może być na liście `BETA_ALLOWED_OWNER_EMAILS`, więc salon by
   powstał, a odczyt 1a przestałby dawać zera. Potem ponownie odczyt z kroku 5.1. Oczekiwane:
   `salony`, `wizyty`, `klienci`, `akceptacje` = 0, `salon_demo` = 1, `konta_poza_demo` = 1
   (konto administratora). Ten odczyt jest dowodem do procedury 1a.

Wynik różny od oczekiwanego po `COMMIT` = incydent P0 do Ethana i Darka. Kopia
`pre-cleanup-<RRRRMMDD>` służy najpierw do porównania na klonie (`gcloud sql instances clone`
z czasu kopii, jak w `docs/runbook-salon-demo.md`, „Awaria i odzyskanie”). Przywrócenie kopii
w miejscu nadpisuje całą bazę, więc decyduje o nim wyłącznie Darek.

## 6. Zasobnik mediów

Po bloku w bazie zostaje tylko demo, więc kryterium jest proste: do usunięcia jest **każdy plik
w zasobniku, do którego nie odwołuje się demo** (żaden wiersz salonu demo ani konta demo). To
obejmuje osierocone pliki z L-015, a także logo, zdjęcia pracowników i media AI salonów
testowych. Sesja główna sprawdza zasobnik tą samą drogą co odczyt dzienny RR-003; lista przed
blokiem nie jest potrzebna. Blok SQL nie usuwa plików.

## 7. Wpisy

- **Kolejka** (`memory/linear-kolejka.md`, sesja główna): data i czas UTC, sha `main`, z którego
  wzięty był plik, wariant (`PRÓBA` na klonie, `PRODUKCJA`), `cleanup_summary` w całości,
  liczby `usuniete` z `cleanup_report` dla tabel z liczbą większą od 0, `<ID>` kopii
  `pre-cleanup`, wynik odczytów 1a (krok 5.1 i 5.4) i 1b. Bez nazw salonów, adresów, id kont.
- **Rejestr 9c** (`docs/runbook-krok-d.md`, sekcja 9c, Darek): każdy odczyt sekretu
  `postgres-url` do logowania w Studio (klon i produkcja to osobne odczyty, jeśli hasło było
  kopiowane dwa razy). Sekcja runbooka: „runbook-usuniecie-danych-testowych, krok 1/3/4/5”.
  Odczyt bez wpisu = incydent P0.
- **Procedura zaproszenia**: dowód do 1a (wynik bloku i odczyt kontrolny) w prywatnym systemie
  zadań, jak opisuje procedura.

## Zmiana bloku

Zmiany tylko w `scripts/cleanup-test-data-sql.ts`, potem
`pnpm exec tsx scripts/cleanup-test-data-render.ts` i commit obu plików SQL razem ze źródłem.
Ręczna edycja pliku SQL = czerwony test jednostkowy. Nowa tabela w `src/lib/schema.ts` wymaga
decyzji w `CLEANUP_SCOPES` (usunąć z warunkiem albo zostawić z uzasadnieniem), inaczej test
jest czerwony, a blok na bazie z nową tabelą odmówi. Podniesienie `MAX_NON_DEMO_SALONS` albo
`MAX_USERS_OUTSIDE_DEMO` to zmiana z pełną recenzją (baza). Id demo w SQL tego runbooka
pilnuje test jednostkowy (muszą być równe stałym z kodu).
