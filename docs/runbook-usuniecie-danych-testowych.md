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
- **Dopisuje:** SMS-y salonów testowych wysłane przez dostawcę trafiają do kolejki usunięć
  u dostawcy (`sms_provider_deletions`, identyfikator wiadomości bez numeru i treści) przed
  usunięciem; liczba w `cleanup_summary.kolejka_sms_dostawcy`. Prośba do dostawcy raz
  na 4 tygodnie: docs/runbook-krok-d.md, sekcja 10e. Blok z tym dopisaniem uruchamia wyłącznie
  Darek jako właściciel tabel (`myhelper_svc`, krok 4); sesja główna i agenci go nie uruchamiają.
- **Skutek uboczny:** znika też konto, którym właściciel logował się do panelu administratora
  (`/admin`). Uprawnienie administratora wynika z listy adresów `ADMIN_EMAILS`, a nie z konta,
  więc po usunięciu wystarczy założyć konto na ten sam adres. Lista `BETA_ALLOWED_OWNER_EMAILS`
  się nie zmienia. Po ponownej rejestracji **nie zakładaj salonu** i powtórz odczyt 1a (krok 5.4).
- **Poza blokiem:** pliki w zasobniku mediów. Seed demo nie tworzy plików. Po bloku zostają
  obiekty salonu demo rozpoznawalne po nazwie (pliki generatorów AI mają w nazwie id salonu),
  a reszta obiektów idzie do usunięcia (krok 6). Sam zasobnik zostaje: bez niego aplikacja
  nie wgra żadnego pliku.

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

0. Blok działa tylko w transakcji pliku. Zaraz po `BEGIN` plik ustawia znacznik
   `SET LOCAL mh.cleanup_tx = 'on'`, a blok `DO` bez tego znacznika odmawia, zanim cokolwiek
   zablokuje albo usunie: `[cleanup] Odmowa: blok uruchomiony poza transakcją pliku
   (zaznaczony fragment albo tryb autocommit)`. Tak kończy się zaznaczenie samego bloku
   („Run selected”) i wykonanie pliku instrukcja po instrukcji, każdej w osobnej transakcji
   (`SET LOCAL` poza transakcją niczego nie ustawia). Na produkcji ten tryb nie usunie więc
   danych bez raportu i bez limitów czasu.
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
  `po_konto_demo`, `tabele`, `kolejka_sms_dostawcy` (SMS-y dopisane do kolejki usunięć u dostawcy);
- `cleanup_report`: dla każdej tabeli `do_usuniecia`, `usuniete`, `zostaje_przed`, `zostaje_po`.

Wynik nie zawiera wierszy z bazy, tylko nazwy tabel i liczby, więc można go przepisać do
kolejki zadań.

## Kto co robi

| Krok | Kto | Zgoda |
|---|---|---|
| 0. Klon PITR, `rls-check`, usunięcie klonu | Darek (`gcloud` w zsh) | koszt klonu: Darek, po sprawdzeniu stawki przez sesję główną przed A5 |
| 1. Próba na klonie PITR | Darek w Cloud SQL Studio klonu | Ethan podpisuje wynik próby |
| 2. Kopia `pre-cleanup` i jej usunięcie w terminie | sesja główna (`gcloud`, bez połączenia z bazą); bez uprawnienia Darek | — |
| 3. Odczyt przed | Darek w Studio | — |
| 4. Blok produkcyjny | wyłącznie Darek (procedura 1a) | zielona próba (krok 1.3) i te same liczby w odczycie przed (krok 3) |
| 5. Odczyty po | Darek (SQL), sesja główna (`curl`) | — |
| 6. Zasobnik mediów | sesja główna, jeśli jej konto ma `storage.objects.delete`; inaczej Darek | — |
| 7. Wpis w kolejce i rejestr 9c | sesja główna (kolejka), Darek (rejestr 9c) | — |

Zasady z `docs/runbook-admin-cloud-sql-studio.md` obowiązują bez zmian: logowanie jako
`myhelper_svc`, hasło z sekretu `postgres-url` (każdy odczyt = wpis w rejestrze 9c,
`docs/runbook-krok-d.md`; pełna lista odczytów w kroku 7), profil przeglądarki bez rozszerzenia Claude, bez podglądu tabel
z danymi klientów w panelu bocznym, do rozmowy z sesją główną trafiają tylko liczby.

Identyfikatory chmury nie trafiają do repo. `<PROJECT_ID>` bierzesz z
`gh variable get GCP_PROJECT_ID --env production-gcp --repo Danolog/My_Helper_2`, instancję
produkcyjną `<SQL_INSTANCE>` z `gh variable get SQL_INSTANCE --env production-gcp --repo Danolog/My_Helper_2`,
nazwę klonu `<INSTANCJA_KLONU>` ze zmiennej `H6_CLONE` (sekcja 0.1).

## 0. Klon PITR (H-6, Darek w terminalu zsh z `gcloud`)

Klon to osobna instancja Cloud SQL z kopią bazy produkcyjnej z chwili T. Na nim idą
`rls-check` i próba z sekcji 1. Produkcja się przy tym nie zmienia.

**Termin okna PITR.** Cloud SQL trzyma logi transakcji przez
`transactionLogRetentionDays` dni (odczyt w 0.2; `infra/gcp/bootstrap.sh` ustawia 7). Klon
na chwilę T musi powstać **przed T + tyle dni**, w praktyce z dniem zapasu. Po terminie
klonu na T nie da się utworzyć: H-6 idzie wtedy na nowym T, z nowym `rls-check`. T i termin
sesja główna zapisuje w kolejce, zanim zleci ten krok.

**Koszt.** Klon dostaje tier i dysk produkcji i kosztuje za każdą godzinę istnienia. Przed
A5 sesja główna sprawdza tier (polecenie z 0.2) i stawkę w aktualnym cenniku Cloud SQL dla
regionu z `gh variable get GCP_REGION --env production-gcp --repo Danolog/My_Helper_2`
i podaje Darkowi koszt klonu na czas H-6 oraz koszt zapomnianego klonu za miesiąc. Wydatek
zatwierdza Darek. Klon usuwa się zaraz po próbie (0.6).

**Terminal.** Przed pierwszym blokiem wpisz ręcznie (nie wklejaj) `unset zle_bracketed_paste`.
Bloki wklejaj po kolei, następny dopiero po końcu poprzedniego. Zasady wklejania i pytań
`gcloud`: `docs/runbook-przelaczenie-bazy.md`, sekcja 0. Do sesji głównej przepisujesz
tylko wiersze z oczekiwanym wynikiem (`…=yes`, stan, tier), bez nazw instancji i projektu.

### 0.1 Zmienne i strażnik

`<T>` to chwila T w UTC, w formacie RFC 3339 (`RRRR-MM-DDTGG:MM:SSZ`), z wpisu w kolejce.

```bash
set +x
H6_PROJECT="$(gh variable get GCP_PROJECT_ID --env production-gcp --repo Danolog/My_Helper_2)"
H6_PROD="$(gh variable get SQL_INSTANCE --env production-gcp --repo Danolog/My_Helper_2)"
H6_CLONE="myhelper-pg-h6-$(date -u +%Y%m%d%H%M)"
H6_T='<T>'
h6_guard() { [[ -n "$H6_PROJECT" && -n "$H6_PROD" && -n "$H6_T" && "$H6_T" != '<T>' && "$H6_CLONE" == myhelper-pg-h6-* && "$H6_CLONE" != "$H6_PROD" ]]; }
h6_guard && echo h6_vars_ok=yes || echo h6_vars_ok=no
echo "clone=$H6_CLONE t=$H6_T"
```

Oczekiwane: `h6_vars_ok=yes` i `clone=myhelper-pg-h6-<data i godzina>` z Twoim T. `no` = stop:
pusta zmienna (`gh` nie odczytał wartości), niewpisane T albo nazwa klonu równa produkcji.
Każde polecenie `gcloud` niżej zaczyna się od `h6_guard &&` w tym samym wierszu: przy
pustej zmiennej albo nazwie klonu równej produkcji wiersz się nie wykona. W nowym terminalu
funkcji nie ma, więc wiersz też się nie wykona; wtedy najpierw ten blok. Nazwa klonu ma datę,
bo nazwy usuniętej instancji Cloud SQL nie można od razu użyć ponownie.

### 0.2 Produkcja: tier, edycja, PITR (tylko odczyt)

```bash
set +x
h6_guard && gcloud --project="$H6_PROJECT" sql instances describe "$H6_PROD" --format='value(settings.tier,settings.edition,settings.backupConfiguration.pointInTimeRecoveryEnabled,settings.backupConfiguration.transactionLogRetentionDays)'
```

Oczekiwane: `<tier> <edycja> True <dni>`. PITR inny niż `True` = stop. T + `<dni>` musi być
później niż teraz (z dniem zapasu), inaczej stop i nowe T. Tier inny niż w
`infra/gcp/bootstrap.sh`: sesja główna przelicza koszt, zanim pójdzie 0.3.

### 0.3 Utworzenie klonu na chwilę T

```bash
set +x
h6_guard && gcloud --project="$H6_PROJECT" sql instances clone "$H6_PROD" "$H6_CLONE" --point-in-time="$H6_T"
```

Kolejność argumentów: najpierw źródło (produkcja), potem nowa instancja (klon). Klon trwa
długo (w próbie przełączenia ok. 22 min). Oczekiwane: polecenie kończy się bez błędu.

Komunikat, że operacja trwa dłużej niż oczekiwano, zakończony `failed`, albo zerwany
terminal: **klonu nie powtarzaj**, operacja w Cloud SQL trwa dalej. Operacja `CLONE` jest
na instancji **źródłowej**:

```bash
set +x
h6_guard && gcloud --project="$H6_PROJECT" sql operations list --instance="$H6_PROD" --filter='status!=DONE' --format='value(name,operationType,status)'
```

Wiersz `<ID> CLONE …` = czekasz na tę operację (`<ID operacji>` z komunikatu albo z listy):

```bash
set +x
h6_guard && gcloud --project="$H6_PROJECT" sql operations wait '<ID operacji>' --timeout=unlimited
```

Pusta lista = operacja już się skończyła. W obu przypadkach dalej sam odczyt klonu:

```bash
set +x
h6_guard && gcloud --project="$H6_PROJECT" sql instances describe "$H6_CLONE" --format='value(state,databaseVersion,settings.tier,settings.deletionProtectionEnabled)'
```

Oczekiwane: `RUNNABLE POSTGRES_18 <tier z 0.2> <True albo False>`. Ostatnie pole mówi, czy
klon odziedziczył ochronę przed usunięciem (potrzebne w 0.6). Błąd `not found` po pustej
liście operacji = stop i pytanie do sesji głównej, bez ponownego klonu.

**Wpis „usunąć dziś” (sesja główna, zaraz po 0.3).** Klon kosztuje za każdą godzinę i jest
kopią danych osobowych z produkcji, a H-6 może się przerwać przed 0.6 (czerwona próba,
czekanie na Ethana, koniec dnia). Dlatego sesja główna zapisuje w kolejce datę i godzinę UTC
utworzenia klonu z terminem „usunąć dziś”, zanim Darek przejdzie do 0.4. Na koniec dnia H-6
i przy każdym cotygodniowym odczycie kosztów sesja główna sprawdza **liczbę** instancji (do
rozmowy trafia tylko liczba, bez nazw):

```bash
set +x
gcloud --project=<PROJECT_ID> sql instances list --format='value(name)' | wc -l | tr -d ' '
```

Oczekiwane: `1` (tylko produkcja). Więcej niż 1 = przypomnienie dla Darka o klonie do
usunięcia (0.6 i 0.7) tego samego dnia. Wpis „usunąć dziś” zamyka dopiero `only_prod=yes`
z 0.7 i wynik kontroli kopii klonu z 0.7.

### 0.4 `rls-check` na klonie

Kontrola izolacji salonów z drillu. **Wariant Studio** (domyślny, bez `psql` na maszynie
Darka; zaakceptowany przez Ethana w `docs/drills/2026-12-03-h6-proba-usuniecia-danych-testowych.md`,
tak samo jak w A4/H-5): Cloud SQL Studio **klonu**, login `myhelper_svc`, hasło z sekretu
`postgres-url`. To jest to samo logowanie co w 0.5 i próbie z sekcji 1: jedno logowanie
na 0.4 i 0.5, jeden odczyt sekretu, jeden wpis w rejestrze 9c (lista w kroku 7). Sekretu
`postgres-admin-password` w tym wariancie nie czytasz.

SQL jest równoważny zapytaniu ze skryptu `infra/db/cutover/rls-check.sh` (wiersze 111–125);
jedyna różnica to `ROLLBACK` zamiast `COMMIT` (transakcja i tak tylko czyta). Wklej całość
i kliknij **Run**:

```sql
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT 'salon_context_empty=' || CASE WHEN coalesce(current_setting('app.current_salon_id', true), '') = '' THEN 'yes' ELSE 'no' END;
SET ROLE myhelper_app;
SET LOCAL row_security = on;
SELECT 'app_role_active=' || CASE WHEN current_user = 'myhelper_app' THEN 'yes' ELSE 'no' END;
SELECT 'app_visible_clients=' || count(*) FROM public.clients;
SELECT 'app_visible_appointments=' || count(*) FROM public.appointments;
SELECT 'app_visible_salons=' || count(*) FROM public.salons;
RESET ROLE;
SELECT 'app_role_reset=' || CASE WHEN current_user = session_user THEN 'yes' ELSE 'no' END;
SELECT 'app_rolcanlogin=' || CASE WHEN rolcanlogin THEN 'yes' ELSE 'no' END
  || E'\n' || 'app_rolbypassrls=' || CASE WHEN rolbypassrls THEN 'yes' ELSE 'no' END
  || E'\n' || 'app_rolsuper=' || CASE WHEN rolsuper THEN 'yes' ELSE 'no' END
  FROM pg_roles WHERE rolname = 'myhelper_app';
ROLLBACK;
```

Oczekiwane (jak `EXPECTED` w skrypcie): `salon_context_empty=yes`, `app_role_active=yes`,
`app_visible_clients=0`, `app_visible_appointments=0`, `app_visible_salons=0`,
`app_role_reset=yes`, `app_rolcanlogin=no`, `app_rolbypassrls=no`, `app_rolsuper=no`.
Każda inna wartość albo błąd = stop przed próbą i pytanie do Ethana. Wynik (same klucze
i wartości) trafia do zapisu drillu w `docs/drills/`. To kontrola na klonie z chwili T,
nie na żywej produkcji.

**Wariant tunel** (gdy na maszynie jest `psql`): polecenie w
`docs/runbook-przelaczenie-bazy.md`, sekcja 2.8 (tunel do klonu, nie do produkcji). Ten
wariant czyta **dwa** sekrety, `postgres-admin-password` i `postgres-url`: dwa osobne wpisy
w rejestrze 9c, a logowanie do Studio w 0.5 to trzeci odczyt i trzeci wpis.

### 0.5 Próba

Sekcja 1 na klonie `$H6_CLONE`. Cloud SQL Studio klonu: login `myhelper_svc`, hasło to samo
co na produkcji (klon kopiuje użytkowników i hasła), z sekretu `postgres-url`. W wariancie
Studio z 0.4 to ta sama karta i to samo logowanie (bez nowego wpisu). Po wygaśnięciu sesji
Studio albo w wariancie tunel to nowy odczyt sekretu i osobny wpis w rejestrze 9c (lista
w kroku 7).

### 0.6 Usunięcie klonu

Po zapisaniu wyniku próby (zielonej albo czerwonej). Nowa próba po poprawce bloku = nowy klon
(od 0.1), w terminie okna PITR.

Gdy w 0.3 ostatnie pole było `True`, najpierw zdjęcie ochrony, tylko na klonie:

```bash
set +x
h6_guard && gcloud --project="$H6_PROJECT" sql instances patch "$H6_CLONE" --no-deletion-protection
```

**Kopie klonu przed usunięciem.** Klon, który przeżył okno kopii automatycznej (01:00 UTC),
ma własną kopię z danymi z produkcji. Według dokumentacji Cloud SQL `instances delete` bez
flagi `--enable-final-backup` nie robi kopii końcowej (tej flagi tu nie dodajemy), a kopie
z czasu życia instancji zostają po jej usunięciu tylko wtedy, gdy instancja ma włączone
zachowanie kopii po usunięciu. `infra/gcp/bootstrap.sh` go nie włącza, ale klon może
odziedziczyć ustawienia produkcji, więc sprawdzamy:

```bash
set +x
h6_guard && gcloud --project="$H6_PROJECT" sql instances describe "$H6_CLONE" --format='value(settings.retainBackupsOnDelete)'
h6_guard && echo "clone_backups=$(gcloud --project="$H6_PROJECT" sql backups list --instance="$H6_CLONE" --format='value(id)' | wc -l | tr -d ' ')"
```

Oczekiwane: pusta linia albo `False`, potem `clone_backups=<liczba>` (0, jeśli klon nie
przeżył 01:00 UTC). Obie wartości przepisujesz do sesji głównej. `True` = kopie klonu
zostaną po usunięciu: usuwasz klon dalej, a kontrola po usunięciu w 0.7 pokaże, co zostało do
usunięcia.

Usunięcie: `echo` przed poleceniem, polecenie z pytaniem jako ostatni wiersz bloku (wiersz
wklejony za nim zostałby odczytany jako odpowiedź):

```bash
set +x
echo "instance=$H6_CLONE"
h6_guard && gcloud --project="$H6_PROJECT" sql instances delete "$H6_CLONE"
```

Oczekiwane: `instance=myhelper-pg-h6-…`. Inna nazwa = odpowiedź `n`, stop. Na pytanie
`gcloud` wpisujesz ręcznie tylko `Y` albo `n`.

### 0.7 Lista instancji (dowód)

```bash
set +x
h6_guard && [[ "$(gcloud --project="$H6_PROJECT" sql instances list --format='value(name)')" == "$H6_PROD" ]] && echo only_prod=yes || echo only_prod=no
```

Oczekiwane: `only_prod=yes` (na liście jest tylko instancja produkcyjna). `only_prod=no` =
powtórz sam ten blok po minucie; drugi raz `no` = pytanie do sesji głównej (klon może
nadal istnieć i kosztować). Po `yes` kontrola, że po klonie nie została kopia:

```bash
set +x
h6_guard && echo "clone_backups_after=$(gcloud --project="$H6_PROJECT" sql backups list --filter="instance=$H6_CLONE" --format='value(name)' | wc -l | tr -d ' ')"
```

Oczekiwane: `clone_backups_after=0`. Więcej niż 0 = po klonie zostały kopie z danymi
z produkcji: sesja główna usuwa je tego samego dnia (`gcloud --project=<PROJECT_ID> sql backups
delete <BACKUP_NAME>`, nazwy z tej samej listy, bez przepisywania do rozmowy) i zapisuje
w kolejce samą liczbę. Pole filtra `instance` sesja główna potwierdza przed A5 w
`gcloud sql backups list --help`; jeśli nazwa pola jest inna, poprawia ten blok w repo przed
H-6. Potem:

```bash
set +x
unset H6_PROJECT H6_PROD H6_CLONE H6_T
unset -f h6_guard
```

**Wpis w kolejce** (sesja główna, z wierszy przepisanych przez Darka): T i termin okna PITR,
data i godzina UTC utworzenia i usunięcia klonu, tier i edycja z 0.2, wynik `rls-check`
(odsyłacz do zapisu drillu), wynik próby (krok 7) i `only_prod=yes`. Bez nazw instancji
i identyfikatora projektu.

## 1. Próba na klonie PITR

Na klonie z sekcji 0 (po `rls-check` z 0.4), zanim klon zostanie usunięty (0.6).

1. Konsola GCP, projekt `<PROJECT_ID>`, SQL, **instancja `<INSTANCJA_KLONU>`** (sprawdź nazwę
   w nagłówku strony: to ma być klon, nie `<SQL_INSTANCE>`), Cloud SQL Studio, login `myhelper_svc`
   (hasło to samo co na produkcji, odczyt sekretu = wpis w rejestrze 9c).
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
   (liczba kont poza demo). Te liczby porównujemy w kroku 3. Liczby `session`, `verification`,
   `account` i `notifications` z próby nie służą do porównania: między T a blokiem zmieniają
   się same (każde logowanie, reset hasła, powiadomienie) i różnica jest oczekiwana.
5. Kontrola, że próba niczego nie usunęła: odczyt 1a (krok 3 niżej) na klonie daje
   `salony` = 2, czyli to samo co przed próbą.

Błąd `[cleanup] Odmowa: blok uruchomiony poza transakcją pliku …`: nic się nie zmieniło, ale
Studio nie trzyma transakcji pliku (albo poszedł zaznaczony fragment). Stop przed produkcją
i pytanie do Ethana; na produkcji ten sam tryb skończy się tą samą odmową.

Inny błąd `[cleanup] Odmowa: …` albo `[cleanup] Rozbieżność: …`: nic się nie zmieniło. Przepisz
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

**Jak długo żyje kopia.** `pre-cleanup` zawiera wszystko, co blok usuwa: konta testowe
z hashami haseł, klientów testowych, rezerwacje gości (gość mógł wpisać prawdziwe dane) i konto
administratora. To kopia na żądanie, więc obowiązuje zasada z `docs/runbook-krok-d.md`, sekcja
3.6a: żyje najwyżej 30 dni. Tutaj termin jest krótszy: kopię usuwa **sesja główna najpóźniej
w dniu wysłania pierwszego zaproszenia albo 30 dni po utworzeniu, zależnie od tego, co nastąpi
wcześniej**:

```bash
gcloud --project=<PROJECT_ID> sql backups delete <ID> --instance=<SQL_INSTANCE>
```

Termin usunięcia (data) sesja główna zapisuje w kolejce razem z `<ID>` od razu po utworzeniu
kopii. Usunięcie dopisuje do tego samego wpisu (data UTC, wynik). Cotygodniowy przegląd kopii
na żądanie z 3.6a wyłapuje kopię po terminie.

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
  (SELECT count(*) FROM "user"            WHERE id <> 'demo-owner-user-id-00001')   AS konta_poza_demo,
  (SELECT count(*) FROM gallery_photos     WHERE salon_id  = (SELECT id FROM demo))
  + (SELECT count(*) FROM employees        WHERE salon_id  = (SELECT id FROM demo) AND photo_url IS NOT NULL)
  + (SELECT count(*) FROM "user"           WHERE id = 'demo-owner-user-id-00001' AND image IS NOT NULL) AS demo_pliki;
ROLLBACK;
```

Pięć pierwszych kolumn to dokładnie zapytanie z procedury 1a. Kolumny `demo_*` i
`konto_demo` to liczby demo do porównania po bloku. `konta_poza_demo` to konta, które blok
usunie: rejestracja konta jest otwarta, więc obca osoba może dopisać konto bez salonu, a pięć
kolumn z procedury 1a tego nie pokaże. `demo_pliki` to wiersze demo, które wskazują plik
w zasobniku, a nazwa tego pliku **nie** zawiera id salonu: zdjęcia galerii
(`gallery/<uuid>.<rozszerzenie>`, `src/lib/upload-url.ts`), zdjęcia pracowników i awatar konta
demo. Seed demo ich nie tworzy, więc oczekiwane jest 0 (krok 6).

Tabeli `ai_generated_media` w `demo_pliki` nie ma: jej wiersz to rejestr użycia AI, nie
odnośnik do pliku. Zapisuje go tylko `trackAIUsage` (`src/lib/ai/helpers.ts`), a kolumny
`source_url` i `result_url` nigdy nie są wypełniane. Pliki generatorów AI rozpoznaje się po
nazwie obiektu (krok 6).

Warunek przejścia do kroku 4: `salony`, `wizyty`, `klienci`, `akceptacje` równe liczbom
`do_usuniecia` z próby (krok 1.4) dla `salons`, `appointments`, `clients`,
`legal_acceptances`, `konta_poza_demo` równe `do_usuniecia` dla `user` z próby (krok 1.4),
`salon_demo` = 1, `konto_demo` = 1. Rozbieżność w którejkolwiek kolumnie (ktoś coś dopisał
od chwili T, np. nowe konto) = stop i pytanie do Ethana: nowa próba albo świadoma zgoda na
nowe liczby. Tabel `session`, `verification`, `account` i `notifications` się tu nie
porównuje: zmieniają się same od chwili T, a różnica względem próby jest oczekiwana.
Blok produkcyjny kończy się `COMMIT`, więc to porównanie jest ostatnią chwilą na decyzję.

## 4. Blok produkcyjny (wyłącznie Darek)

1. Ta sama karta Studio na **`<SQL_INSTANCE>`**, login `myhelper_svc`.
2. Wklej **cały** plik `infra/db/cleanup/delete-test-data.production.sql` z `main` (pierwsza
   linia: `-- WARIANT: PRODUKCJA`) i kliknij **Run**. Nie zaznaczaj fragmentu.
3. Oczekiwane w `cleanup_summary`: `wariant` = `PRODUKCJA`, `salony_poza_demo_przed` = 2,
   `konta_poza_demo_przed` równe `konta_poza_demo` z kroku 3, cztery zera `po_*`,
   `po_salon_demo` = 1, `po_konto_demo` = 1. W `cleanup_report`: w każdym wierszu
   `usuniete` = `do_usuniecia` i `zostaje_po` = `zostaje_przed`, a `do_usuniecia` dla
   pięciu tabel równe krokowi 3: `salons` = `salony`, `appointments` = `wizyty`,
   `clients` = `klienci`, `legal_acceptances` = `akceptacje`, `user` = `konta_poza_demo`.
   `usuniete_razem` i liczby pozostałych tabel **nie** muszą być równe próbie: `session`,
   `verification`, `account` i `notifications` zmieniają się same od chwili T (logowania,
   reset hasła, powiadomienia), więc różnica względem próby jest oczekiwana i nie jest
   incydentem.
4. Przepisz `cleanup_summary` i liczby z `cleanup_report` (tabele z `usuniete` > 0) do sesji
   głównej.

Błąd `[cleanup] Odmowa: blok uruchomiony poza transakcją pliku …`: nic się nie zmieniło.
Plik nie poszedł w jednej transakcji (zaznaczony fragment albo inny tryb Studio niż w próbie);
bez ponawiania, pytanie do Ethana.
Inny błąd `[cleanup] …`: nic się nie zmieniło, przepisz komunikat do sesji głównej, bez ponawiania.
Błąd przekroczenia czasu blokady (`lock timeout`): aplikacja trzymała zapis dłużej niż 5 s;
nic się nie zmieniło, można uruchomić plik ponownie po minucie.

**Każdy inny błąd** (np. `relation "cleanup_summary" does not exist`, zerwane połączenie,
brak wyniku): nie wiadomo, czy usunięcie zostało zatwierdzone. **Nie uruchamiaj pliku
ponownie.** Najpierw odczyt z kroku 5.1, wynik i komunikat do sesji głównej:

- odczyt równy krokowi 3: nic się nie zmieniło; ponowienie dopiero po decyzji Ethana;
- `salony`, `wizyty`, `klienci`, `akceptacje`, `konta_poza_demo` = 0, a liczby demo
  równe krokowi 3: usunięcie zostało zatwierdzone bez raportu; bez ponawiania, dalej krok 5.
  Po kontroli znacznika transakcji (sekcja „Co sprawdza blok”, pkt 0) ta gałąź zostaje tylko
  na zerwane połączenie po `COMMIT`, przed wyświetleniem wyniku;
- cokolwiek innego: incydent P0 do Ethana i Darka (jak niżej, po `COMMIT`).

## 5. Odczyty po bloku

1. **Procedura 1a** (Darek, Studio): ten sam blok co w kroku 3. Oczekiwane: `salony`, `wizyty`,
   `klienci`, `akceptacje`, `konta_poza_demo` = 0, `salon_demo` = 1, a `demo_klienci`, `demo_wizyty`,
   `demo_pracownicy`, `konto_demo`, `demo_pliki` **równe** wartościom z kroku 3. To jest niezależny odczyt
   kontrolny, którego wymaga procedura 1a.
2. **Procedura 1b** (sesja główna, co najmniej 60 s po bloku):

   ```bash
   curl -s "https://<adres aplikacji>/api/salons" | grep -oE '"count":[0-9]+|"code":"MODULE_DISABLED"'
   ```

   Oczekiwane: `"count":0` albo `"code":"MODULE_DISABLED"`. To drugie znaczy, że publiczna
   lista salonów jest wyłączona flagą (moduł `salonCatalog` w `src/lib/features.ts`, odpowiedź
   404): katalogu nie ma, więc 1b nie dotyczy, a dowodem pustej bazy jest odczyt 1a (krok 5.1
   i 5.4). Do kolejki trafia wtedy „1b nie dotyczy: `MODULE_DISABLED`”. Pusta odpowiedź albo
   inna liczba = stop (`docs/procedura-zaproszenia-salonu.md`, 1b).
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
w miejscu nadpisuje całą bazę, więc decyduje o nim wyłącznie Darek i tylko **przed wysłaniem
pierwszego zaproszenia**. Po pierwszym zaproszeniu przywrócenie `pre-cleanup` w miejscu jest
niedozwolone: skasowałoby dane prawdziwego salonu i przywróciło dane testowe. Zostaje wtedy
tylko porównanie na klonie.

## 6. Zasobnik mediów

Seed demo nie tworzy plików (w `scripts/seed-demo-*.ts` nie ma zdjęć ani adresów plików), a po
bloku w bazie zostaje tylko demo. Usuwamy obiekty, **nie zasobnik**: bez zasobnika aplikacja
przestanie wgrywać pliki. To obejmuje osierocone pliki z L-015, a także zdjęcia i media AI
salonów testowych. Lista przed blokiem nie jest potrzebna.

**Co zostaje.** Pliki generatorów AI mają w nazwie id salonu: `banners/banner-<salonId>-…`,
`ai-images/ai-image-<salonId>-…`, `enhanced/enhanced-<salonId>-…`,
`service-illustrations/service-illustration-<salonId>-…` (trasy w `src/app/api/ai/image/`).
Zostają obiekty, których nazwa zawiera `-00000000-0000-4000-8000-d00000000001-` (`DEMO_SALON_ID` z
`src/lib/demo-salon.ts` z myślnikami z obu stron), czyli pliki AI wygenerowane w panelu demo.
**Reszta jest usuwana.** Wiersze `ai_generated_media` (także ten jeden w salonie demo) nie
wskazują plików, więc o niczym tu nie decydują (krok 3).

Pliki galerii, zdjęcia pracowników i awatar nie mają id salonu w nazwie, więc ich przynależności
do demo nie da się poznać po nazwie. Pokazuje ją kolumna `demo_pliki` z kroku 5.1 (odczyt
Darka, sesja główna bazy nie czyta). `demo_pliki` = 0: usuwa się wszystko poza obiektami
z id demo w nazwie. Więcej niż 0: stop, bez usuwania; pytanie do Ethana, które pliki zostają.

Kto usuwa: sesja główna, jeśli jej konto ma uprawnienie `storage.objects.delete` w zasobniku
(sprawdza je przed krokiem, tą samą drogą co odczyt dzienny RR-003); inaczej Darek. Blok SQL
nie usuwa plików.

**Tylko liczby.** Nazwa obiektu powstaje z nazwy pliku od użytkownika (`src/lib/storage.ts`,
`sanitizedFilename`), więc może zawierać imię i nazwisko. Listy nazw nie wypisujemy do
rozmowy ani do kolejki: każde polecenie niżej kończy się liczbą, a lista żyje tylko w zmiennej
powłoki. `<GCS_BUCKET>` bierzesz z
`gh variable get GCS_BUCKET --env production-gcp --repo Danolog/My_Helper_2`.

**Pusty zasobnik to nie błąd.** `gcloud storage ls` przy braku obiektów kończy się błędem
„One or more URLs matched no objects”, a `… 2>/dev/null | wc -l` daje wtedy 0 także przy
braku uprawnień albo sieci (i 1, gdy komunikat idzie na wyjście). Dlatego funkcja `gcs_list`
niżej odróżnia trzy przypadki: obiekty (same wiersze `gs://…`), pusty zasobnik (pusty wynik,
kod 0) i każdy inny błąd (kod 1, polecenie wypisuje `list_error=yes` i jest **stopem**).

```bash
set +x
B='<GCS_BUCKET>'
DEMO_MARK='-00000000-0000-4000-8000-d00000000001-'
gcs_guard() { [[ -n "$B" && "$B" != '<GCS_BUCKET>' && "$DEMO_MARK" == -*-*-*-*-*- ]]; }
gcs_list() {
  local out rc
  out="$(gcloud --project=<PROJECT_ID> storage ls "gs://$B/**" 2>&1)"; rc=$?
  if [[ $rc -eq 0 ]]; then printf '%s\n' "$out" | grep '^gs://'; return 0; fi
  [[ "$out" == *"matched no objects"* ]] && return 0
  return 1
}
if gcs_guard && L="$(gcs_list)"; then
  echo "objects_before=$(printf '%s' "$L" | grep -c .) demo_objects=$(printf '%s' "$L" | grep -cF -- "$DEMO_MARK")"
else
  echo "list_error=yes"
fi
gcs_guard && gcloud --project=<PROJECT_ID> storage buckets describe "gs://$B" --format='value(soft_delete_policy.retentionDurationSeconds)'
```

Oczekiwane: `objects_before=<liczba> demo_objects=<liczba>` i czas miękkiego usuwania
w sekundach (`604800` = 7 dni, domyślne w GCS; pusta linia albo `0` = miękkie usuwanie
wyłączone). `list_error=yes` albo brak wiersza `objects_before` = stop: brak uprawnień,
sieć albo zła nazwa zasobnika; bez usuwania.

Usunięcie obiektów spoza demo, nie zasobnika (nazwy idą do `storage rm` przez standardowe
wejście, `-I`; wyjście `rm` z nazwami nie trafia na ekran):

```bash
set +x
if gcs_guard && L="$(gcs_list)"; then
  D="$(printf '%s\n' "$L" | grep '^gs://' | grep -vF -- "$DEMO_MARK")"
  echo "to_delete=$(printf '%s' "$D" | grep -c .)"
  if [[ -n "$D" ]]; then
    printf '%s\n' "$D" | gcloud --project=<PROJECT_ID> storage rm -I >/dev/null 2>&1
    echo "rm_exit=$?"
  else
    echo "rm_exit=skip"
  fi
else
  echo "list_error=yes"
fi
```

Oczekiwane: `to_delete` = `objects_before` − `demo_objects` i `rm_exit=0` (albo `skip`, gdy
nie było czego usuwać). `rm_exit` inny niż 0: część obiektów mogła zostać; przejdź do odczytu
po, a różnicę zgłoś sesji głównej. `list_error=yes` = stop, bez usuwania. Odczyt po:

```bash
set +x
if gcs_guard && L="$(gcs_list)"; then
  echo "objects_after=$(printf '%s' "$L" | grep -c .) demo_after=$(printf '%s' "$L" | grep -cF -- "$DEMO_MARK")"
else
  echo "list_error=yes"
fi
unset B L D DEMO_MARK
unset -f gcs_guard gcs_list
```

Oczekiwane: `objects_after` = `demo_after` = `demo_objects` sprzed usunięcia (zostały tylko
pliki AI salonu demo; przy braku takich plików `objects_after=0 demo_after=0`).
`list_error=yes` = stop: wynik nieznany, powtórz sam ten blok po minucie, drugi raz błąd =
pytanie do sesji głównej. Przy miękkim usuwaniu obiekty da się przywrócić jeszcze przez czas
z `describe`, więc znikają na stałe dopiero po nim. Do kolejki trafiają: `objects_before`,
`demo_objects`, `to_delete`, `objects_after`, czas miękkiego usuwania i data, po której
obiekty znikają na stałe (data usunięcia + ten czas).

## 7. Wpisy

- **Kolejka** (`memory/linear-kolejka.md`, sesja główna): data i czas UTC, sha `main`, z którego
  wzięty był plik, wariant (`PRÓBA` na klonie, `PRODUKCJA`), `cleanup_summary` w całości,
  liczby `usuniete` z `cleanup_report` dla tabel z liczbą większą od 0, `<ID>` kopii
  `pre-cleanup` z terminem jej usunięcia (krok 2), wynik odczytów 1a (krok 5.1 i 5.4) i 1b,
  liczby obiektów z kroku 6. Bez nazw salonów, adresów, id kont, nazw plików.
  - **Ślad treści zmiany.** Studio nie zapisuje treści SQL w logach
    (`docs/runbook-admin-cloud-sql-studio.md`, sekcja 6), więc wpis jest jedynym dowodem tego,
    co poszło. Jedna linijka w tym formacie: „zdecydował: Ethan (podpis pod próbą z `<data>`)
    i Darek (zgoda na A6); wykonał: Darek, Cloud SQL Studio, login `myhelper_svc`; plik:
    `infra/db/cleanup/delete-test-data.production.sql` z `main` `<sha>`”. Dla próby tak samo,
    z plikiem `delete-test-data.rehearsal.sql`.
  - **Kiedy dane testowe znikają ze wszystkich kopii.** Jedno zdanie z datą: logi PITR i kopie
    automatyczne produkcji trzymają dane sprzed bloku jeszcze ok. 7 dni
    (`retained-transaction-log-days=7`, `retained-backups-count=7` w `infra/gcp/bootstrap.sh`),
    `pre-cleanup` do dnia jej usunięcia (krok 2), pliki do końca miękkiego usuwania (krok 6),
    kopie po klonie do wyniku `clone_backups_after=0` (0.7). Najpóźniejsza z tych dat to dzień,
    od którego dane testowe są usunięte w całości. Sesja główna dopisuje go do wpisu i
    potwierdza po jego upływie.
- **Rejestr 9c** (`docs/runbook-krok-d.md`, sekcja 9c, Darek): **każdy odczyt sekretu ma
  osobny wpis**, przed zamknięciem sesji, w której nastąpił. Schowek czyścisz po każdym
  logowaniu i hasła nie przenosisz między krokami ani między dniami, więc każde logowanie to
  nowy odczyt. Odczyty w tym runbooku:

  | Krok | Sekret | Do czego | Wpisy |
  |---|---|---|---|
  | 0.4 i 0.5 (wariant Studio) i 1 | `postgres-url` | `rls-check` i próba w Studio klonu | jeden na logowanie (0.4 i 0.5 w jednym logowaniu = jeden wpis) |
  | 0.4 (wariant tunel) | `postgres-admin-password` i `postgres-url` | `rls-check` przez tunel | dwa (po jednym na sekret); logowanie do Studio w 0.5 to kolejny wpis |
  | 3, 4 i 5.1 | `postgres-url` | logowanie do Studio produkcji | jeden na logowanie; każde ponowne logowanie (np. po wygaśnięciu sesji Studio) = nowy wpis |
  | 5.4 | `postgres-url` | ponowny odczyt 1a po rejestracji konta administratora | jeden na logowanie |

  Sekcja runbooka we wpisie: „runbook-usuniecie-danych-testowych, krok <numer z tabeli>”.
  Odczyt bez wpisu = incydent P0.
- **Procedura zaproszenia**: dowód do 1a (wynik bloku i odczyt kontrolny) w prywatnym systemie
  zadań, jak opisuje procedura. Odczyt w Studio zapisujemy jako „Studio, jedna warstwa”
  (`docs/procedura-zaproszenia-salonu.md`, 1a).

## Zmiana bloku

Zmiany tylko w `scripts/cleanup-test-data-sql.ts`, potem
`pnpm exec tsx scripts/cleanup-test-data-render.ts` i commit obu plików SQL razem ze źródłem.
Ręczna edycja pliku SQL = czerwony test jednostkowy. Nowa tabela w `src/lib/schema.ts` wymaga
decyzji w `CLEANUP_SCOPES` (usunąć z warunkiem albo zostawić z uzasadnieniem), inaczej test
jest czerwony, a blok na bazie z nową tabelą odmówi. Podniesienie `MAX_NON_DEMO_SALONS` albo
`MAX_USERS_OUTSIDE_DEMO` to zmiana z pełną recenzją (baza). Id demo w SQL tego runbooka
pilnuje test jednostkowy (muszą być równe stałym z kodu).
