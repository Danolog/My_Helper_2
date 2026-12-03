# Runbook: salon demo na produkcji

Salon demo (`DEMO_SALON_ID` w `src/lib/demo-salon.ts`) to zwykły salon w produkcyjnej bazie,
wypełniony danymi z `scripts/seed-demo-data.ts` (6 miesięcy wizyt, klientki, opinie, magazyn,
promocje, plan Pro bez Stripe). Służy do pokazów i zrzutów ekranu. Wysyłki, publiczne opinie
i publiczne zapisy są w nim wyłączone w kodzie (`isDemoSalon`).

Zapis robi Cloud Run Job `myhelper-seed-demo` uruchamiany przez job `seed-demo` w workflow
`.github/workflows/deploy-cloud-run.yml` (tylko ręcznie, wejście `seed_demo=true`; wtedy
aplikacja nie jest budowana ani wdrażana). Seed nie ma osobnego pliku workflow, bo warunek
Workload Identity wpuszcza do GCP tylko `deploy-cloud-run.yml` (przebieg 47066153704 z dawnym
`seed-demo.yml` padł na „rejected by the attribute condition”). Skrypt: `scripts/seed-demo-prod.ts`,
strażniki: `scripts/seed-demo-prod-guard.ts`, uruchomienie: `infra/gcp/run-seed-demo.sh`.

Identyfikatory projektu nie trafiają do repo: `<PROJECT_ID>` bierzesz z
`gh variable get GCP_PROJECT_ID --env production-gcp --repo Danolog/My_Helper_2`, region
z `GCP_REGION`, instancję bazy z `SQL_INSTANCE` (zmienne środowiska `production-gcp`).

## Co robi jedno uruchomienie

1. Job `inputs-check` odrzuca `seed_demo=true` razem z `run_migrations=true` (przed zatwierdzeniem
   środowiska). Job wdrożenia aplikacji i e2e się nie wykonują.
   Job `seed-demo` sprawdza zmienne środowiska `production-gcp`, buduje obraz `seed-demo` z commita na `main`,
   sprawdza go (`infra/gcp/verify-image.sh`) i wypycha do Artifact Registry.
2. `run-seed-demo.sh` robi kopię zapasową Cloud SQL na żądanie (opis `pre-seed-demo <sha>`).
3. Aktualizuje Job do nowego obrazu i uruchamia go z `--wait`.
4. Job w jednej transakcji (REPEATABLE READ):
   - odmawia, gdy cel nie jest jawną produkcją (`SEED_DEMO_TARGET=production`), połączenie
     nie idzie przez gniazdo `/cloudsql/…`, adres konta demo jest spoza dozwolonych domen
     albo hasło ma mniej niż 16 znaków;
   - odmawia, gdy baza ma tabelę spoza listy kontroli (dozwolone tylko tabele z
     `DEMO_ISOLATION_SCOPES` w `public` i `drizzle.__drizzle_migrations`), nie ma tabeli
     z tej listy albo ma wyzwalacz użytkownika (mógłby pisać obok odcisku);
   - odmawia, gdy rola połączenia nie jest właścicielem tabel (Job używa sekretu
     `postgres-url`, tej samej roli co migracje);
   - odmawia, gdy salon o id demo istnieje i nie należy do konta demo, albo konto demo
     ma inny salon lub miejsce w personelu innego salonu;
   - liczy odcisk (liczba + skrót treści) wierszy spoza demo w każdej tabeli bazy,
     zapisuje salon demo, liczy odcisk ponownie. Różnica = ROLLBACK całego zapisu.

Kod wyjścia 0 = COMMIT. Każdy inny = baza bez zmian (odmowa albo ROLLBACK).

## Przed pierwszym uruchomieniem (jednorazowo)

1. Sekret hasła konta demo w Secret Manager (hasło co najmniej 16 znaków, losowe;
   nie zapisuj go nigdzie poza Secret Manager i menedżerem haseł):

   ```zsh
   P=$(gh variable get GCP_PROJECT_ID --env production-gcp --repo Danolog/My_Helper_2)
   R=$(gh variable get GCP_REGION --env production-gcp --repo Danolog/My_Helper_2)
   SA=<RUNTIME_SA>
   read -rs "?Hasło konta demo (min. 16 znaków): " PW; echo
   if [ -z "$P" ] || [ -z "$R" ] || [ -z "$SA" ] || [ "${#PW}" -lt 16 ]; then
     echo "STOP: brak zmiennej production-gcp albo hasło krótsze niż 16 znaków"
   else
     printf '%s' "$PW" | gcloud secrets create demo-owner-password \
       --project="$P" --replication-policy=user-managed --locations="$R" --data-file=-
     gcloud secrets add-iam-policy-binding demo-owner-password --project="$P" \
       --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor
   fi
   unset PW
   ```

   Blok jest w zsh (`read -rs "?…"` to składnia zsh; w bash nie zadziała). Strażnik pustych zmiennych i długości hasła jest po to, żeby przy pustej zmiennej `gcloud` nie użył
   domyślnego projektu z konfiguracji i nie zapisał hasła w innym projekcie (bez `exit`,
   który zamknąłby terminal). Hasła nie wpisuje się w treść polecenia ani nie wysyła do
   sesji głównej. Rotacja = nowa wersja sekretu, a potem odświeżenie demo. Ten sam wzorzec `read -rs`
   i ten sam strażnik, a zapis to:

   ```zsh
   printf '%s' "$PW" | gcloud secrets versions add demo-owner-password --project="$P" --data-file=-
   ```

2. Zmienna środowiska `production-gcp` `DEMO_OWNER_EMAIL` — adres konta demo (zasada
   niżej, LOW-R9):

   ```bash
   gh variable set DEMO_OWNER_EMAIL --env production-gcp --repo Danolog/My_Helper_2 --body '<adres>'
   ```

   Dozwolone domeny: `example.com`, lista `COMPANY_EMAIL_DOMAINS` w kodzie i domena `EMAIL_FROM`
   (zmienna środowiska `production-gcp`); bez `EMAIL_FROM` zostają `example.com` i lista.

3. Pierwsze uruchomienie zapisuje dane na produkcji: wymaga zgody właściciela.

## Przed uruchomieniem

Przed każdym uruchomieniem, w tej kolejności:

**(a)** W grupie `deploy-cloud-run` nic nie czeka ani nie biegnie. Wynik musi być `0`:

```bash
gh run list --repo Danolog/My_Helper_2 --workflow=deploy-cloud-run.yml --json status -q '[.[] | select(.status != "completed")] | length'
```

**(b)** Ostatnie udane wdrożenie jest z HEAD `main` (z migracją, jeśli ją miał). Obraz
seeda powstaje z HEAD `main`, więc migracja jeszcze niezastosowana na prod skończyłaby
się błędem i ROLLBACK. Seed i wdrożenie to ten sam workflow, więc filtr pomija przebiegi
o nazwie „Seed demo salon”. Oba polecenia muszą dać ten sam skrót:

```bash
gh run list --repo Danolog/My_Helper_2 --workflow=deploy-cloud-run.yml --branch main --status success --limit 20 --json headSha,displayTitle -q '[.[] | select(.displayTitle != "Seed demo salon")][0].headSha'
git fetch origin main && git rev-parse origin/main
```

**(c)** Zatwierdź `production-gcp` od razu po starcie. Przebieg czekający na zatwierdzenie
trzyma grupę i blokuje wdrożenia. Następny przebieg w grupie anuluje ten oczekujący.

## Uruchomienie i odświeżanie

- **Co miesiąc** (wizyty demo przesuwają się względem dzisiejszej daty) oraz
- **przed każdym pokazem** (dzień wcześniej, żeby kalendarz pokazywał bieżący tydzień):

```bash
gh workflow run deploy-cloud-run.yml --repo Danolog/My_Helper_2 --ref main -f seed_demo=true -f run_migrations=false
gh run watch --repo Danolog/My_Helper_2 "$(gh run list --repo Danolog/My_Helper_2 --workflow=deploy-cloud-run.yml --limit 1 --json databaseId -q '.[0].databaseId')"
```

W Actions przebieg nazywa się „Seed demo salon” (workflow „Deploy to Cloud Run”, job „Build,
backup, seed demo salon”); job „Build, verify, deploy” jest pominięty (skipped).

Środowisko `production-gcp` wymaga zatwierdzenia przebiegu. Seed jest w tym samym workflow
i tej samej grupie współbieżności `deploy-cloud-run` co wdrożenie i migracja, a grupa trzyma tylko jeden
przebieg oczekujący: nowy przebieg anuluje poprzedni oczekujący (seed anuluje czekające
wdrożenie i odwrotnie). Dlatego uruchamiaj tylko po sprawdzeniach z sekcji „Przed
uruchomieniem”.

Odświeżenie jest bezpieczne do powtórzenia: katalog i klientki mają stałe id, wizyty,
opinie i promocje demo są zastępowane nowym zestawem. Zmiany zrobione w salonie demo
podczas pokazu (nowe wizyty, notatki) znikają przy następnym odświeżeniu.

## Kto co robi

| Krok | Kto | Zgoda |
|---|---|---|
| Sekret hasła, zmienna adresu (jednorazowo, rotacja) | Darek | — |
| Pierwsze uruchomienie | sesja główna uruchamia workflow | „tak” Darka przed uruchomieniem i zatwierdzenie `production-gcp` |
| Odświeżenie (co miesiąc, przed pokazem) | sesja główna | zatwierdzenie `production-gcp` (Darek) |
| Odczyt wyniku i przegląd awarii | sesja główna przez `logs:read` albo Darek | — |
| Przywrócenie kopii w miejscu | tylko Darek, ostatnia deska ratunku | decyzja Darka po incydencie P0 |
| Klon do porównania | Darek | koszt = decyzja Darka |
| Sprzątanie kopii `pre-seed-demo` starszych niż 30 dni | sesja główna | — |

Po każdym uruchomieniu wpis w `memory/linear-kolejka.md`: data, sha, id przebiegu GitHub,
nazwa wykonania Joba i przepisana linia `COMMIT …` (bez danych osobowych: liczby, N tabel,
ms). Logi Joba leżą w zasobniku `_Default` z domyślną retencją 30 dni, a logi Actions
90 dni, więc dowód „inne salony bez zmian” musi mieć własny ślad.

## Odczyt wyniku

Log Joba (bez treści zapytań; komunikaty nie zawierają adresu bazy, hasła ani e-maila):

```bash
gcloud run jobs executions list --job=myhelper-seed-demo --region=<REGION> --project=<PROJECT_ID> --limit=1
gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="myhelper-seed-demo"' \
  --project=<PROJECT_ID> --freshness=1h --format='value(textPayload)'
```

| Linia w logu | Znaczenie | Co robić |
|---|---|---|
| `[seed-demo-prod] COMMIT. Salon demo: … Inne salony i konta bez zmian (N tabel, odcisk X ms).` | Zapisane. N = tabele z inwentarza bazy, X = czas obu odcisków. | Nic. |
| `[seed-demo-prod] Odmowa: SEED_DEMO_TARGET …` / `POSTGRES_URL …` / `… EMAIL …` / `DEMO_OWNER_PASSWORD …` | Zła konfiguracja Joba, baza nietknięta. | Popraw zmienną albo sekret, uruchom ponownie. |
| `… Odmowa: tabele spoza kontroli odcisku: …`, `… brak tabel z listy kontroli: …` albo `… wyzwalacze użytkownika …` | Baza różni się od listy kontroli (dryf względem `schema.ts`, ręczna tabela, wyzwalacz); baza nietknięta. | STOP. Nie usuwać ani nie dopisywać niczego, żeby przejść; zgłosić z nazwami z logu. Odmowa na `pg_temp_N.*` (tabela tymczasowa innej sesji) = STOP, ponowić później. |
| `… ROLLBACK, baza bez zmian: [seed-demo-prod] Odmowa: rola połączenia nie jest właścicielem tabel …` | Sekret `postgres-url` wskazuje rolę aplikacji. | Nie obchodzić. Zgłosić: Job musi mieć rolę migracji. |
| `… Odmowa: salon o id salonu demo istnieje i nie należy do konta demo` albo `… konto o id konta demo ma inny salon …` | Kolizja stałych id z prawdziwymi danymi. | STOP. Nie usuwać niczego ręcznie; zgłosić jako incydent. |
| `… Zapis zmienił wiersze spoza salonu demo (tabele) — ROLLBACK` | Zapis dotknąłby cudzych danych; wycofany. | STOP. Zgłosić z nazwami tabel z logu. |
| `… należy do innego salonu/użytkownika — odmowa zapisu` | Stałe id z danych demo zajęte przez cudzy wiersz. | Jak wyżej. |
| `… ROLLBACK, baza bez zmian: Error (code: XXXXX)` | Błąd bazy (kod SQLSTATE). | Sprawdzić kod; ponowić po naprawie. |

Kopia sprzed uruchomienia: `gcloud sql backups list --instance=<SQL_INSTANCE> --project=<PROJECT_ID>`
(opis `pre-seed-demo <sha>`). Przy COMMIT nie jest potrzebna; zostaje na wypadek
zauważonej później pomyłki. Jak jej używać: sekcja „Awaria i odzyskanie”.

## Awaria i odzyskanie

| Sytuacja | Stan bazy | Co robić |
|---|---|---|
| Kopia na żądanie się nie udała | Bez zmian (`set -e`, Job nie rusza). | Ponowić później. |
| Job padł albo przekroczył 900 s w trakcie zapisu | Bez zmian: zerwane połączenie to ROLLBACK po stronie Postgresa, stanu pośredniego nie ma. | Przeczytać log, naprawić, uruchomić ponownie. |
| Workflow czerwony, ale nie wiadomo, czy wykonanie się skończyło (`--wait` zerwane po stronie klienta, anulowany przebieg GitHub) | Nieznany: wykonanie Cloud Run biegnie dalej niezależnie od GitHub. | **Przed** ponowieniem: `gcloud run jobs executions list --job=myhelper-seed-demo --region=<REGION> --project=<PROJECT_ID> --limit=3` i log (COMMIT albo ROLLBACK, polecenia w „Odczyt wyniku”). Ponowienie jest bezpieczne, bo zapis jest idempotentny, ale najpierw odczyt. |
| COMMIT, ale dane demo złe (błąd generatora) | Zmienione tylko demo (dowód: odcisk). | Naprawić kod i ponownie uruchomić seed (zastępuje zestaw demo). **Nie** przywracać kopii. |
| Podejrzenie, że zmieniło się coś poza demo, mimo odcisku | — | STOP, incydent P0 do Ethana i Darka. Kopia `pre-seed-demo <sha>` służy do **porównania na klonie**, a nie do przywrócenia w miejscu (polecenia niżej). |

Porównanie na klonie, droga domyślna: klon instancji prod z chwili sprzed seeda. Klon
zawsze tworzy nową instancję, a przy istniejącej nazwie kończy się błędem. Czas bierz z
`windowStartTime` kopii `pre-seed-demo <sha>`.

```bash
gcloud sql backups list --instance=<SQL_INSTANCE> --project=<PROJECT_ID> --filter='description~^pre-seed-demo'
gcloud sql instances clone <SQL_INSTANCE> <INSTANCJA_DO_PORÓWNANIA> --point-in-time='<czas RFC 3339>' --project=<PROJECT_ID>
```

`backups restore` tylko wtedy, gdy podejrzenie wyszło poza oknem PITR (logów
transakcji). Instancję docelową tworzy się wcześniej (`gcloud sql instances create`,
ta sama wersja i tier). Samo przywrócenie idzie ze strażnikiem: cel niepusty i różny od
instancji prod (parametr `--restore-instance` wskazujący prod nadpisałby całą bazę):

```bash
T=<INSTANCJA_DO_PORÓWNANIA>; SQL=<SQL_INSTANCE>
if [ -n "$T" ] && [ "$T" != "$SQL" ]; then
  gcloud sql backups restore <BACKUP_ID> --restore-instance="$T" --backup-instance="$SQL" --project=<PROJECT_ID>
else
  echo "STOP: cel pusty albo równy instancji prod"
fi
```

Klon albo nowa instancja to wydatek: koszt zatwierdza Darek. Po porównaniu instancję
usuń, a listę instancji (`gcloud sql instances list`) zachowaj jako dowód.

**Przywrócenie kopii na instancję prod nadpisuje całą bazę** do chwili kopii (wszystkie
salony, sesje, wizyty) i wymaga restartu. Dziś, przy zerze prawdziwych salonów, byłoby to
tylko niewygodne. Od pierwszego zaproszonego salonu oznacza utratę danych. Dlatego
przywrócenie w miejscu robi tylko Darek i tylko jako ostatnia deska ratunku; domyślną
drogą jest klon.

Sprzątanie: kopie `pre-seed-demo` starsze niż 30 dni usuwa sesja główna, żeby
comiesięczne odświeżenia ich nie mnożyły:

```bash
gcloud sql backups list --instance=<SQL_INSTANCE> --project=<PROJECT_ID> \
  --filter='description~^pre-seed-demo' --format='table(id,windowStartTime,description)'
gcloud sql backups delete <BACKUP_ID> --instance=<SQL_INSTANCE> --project=<PROJECT_ID>
```

## Zasady danych w demo (LOW-R6)

- Tylko dane zmyślone: imiona, nazwiska, opisy i opinie z `seed-demo-data.ts`. Żadnych
  danych prawdziwych klientek, także „na chwilę” do pokazu.
- Telefony wyłącznie z puli `+48 000 …` (numery nieistniejące; SMS na nie nie wychodzi).
  Nowy numer w danych demo spoza tej puli = błąd w recenzji.
- Klientki demo nie mają adresów e-mail.
- Wizyty, notatki czy klientki dopisane ręcznie w panelu demo podczas pokazu muszą
  spełniać te same zasady (nie wpisujemy danych osoby, której pokazujemy aplikację).

## Adres konta demo (LOW-R9)

Adres konta właścicielki demo to tylko:

- adres w `example.com` (domena zarezerwowana, poczta nie dochodzi), albo
- alias w domenie firmy: domena z jawnej listy `COMPANY_EMAIL_DOMAINS`
  (`scripts/seed-demo-prod-guard.ts`, dziś `nordsignal.cc`) albo dokładnie domena `EMAIL_FROM`,
  do skrzynki, którą kontroluje firma. Porównanie jest dokładne: poddomeny (poza domeną
  `EMAIL_FROM`) i domeny o podobnej nazwie są odrzucane.

Nigdy prywatny adres osoby ani adres w obcej domenie: reset hasła wysłany na taki adres
oddałby panel demo komuś spoza firmy. Job sam odrzuca inne domeny.

Zmiana `EMAIL_FROM` albo listy `COMPANY_EMAIL_DOMAINS` zmienia dozwoloną domenę konta demo.
Przed taką zmianą: lektura CRCO (Ryan), a do tego czasu bez odświeżeń demo.

## Zużycie AI przed pokazem

Salon demo ma plan Pro, więc funkcje AI liczą koszt w budżecie salonu. Przed pokazem
(po odświeżeniu) zaloguj się na konto demo i otwórz:

```
GET https://<adres aplikacji>/api/ai/usage
```

Sprawdź `costUSD`, `budgetUSD` i `limitReached`. Gdy `limitReached` jest `true` albo
do budżetu zostało mniej niż na planowany pokaz — pokaz AI się nie uda; zgłoś to przed
pokazem zamiast podnosić limit ręcznie w bazie.
