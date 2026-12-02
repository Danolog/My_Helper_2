# Runbook: salon demo na produkcji

Salon demo (`DEMO_SALON_ID` w `src/lib/demo-salon.ts`) to zwykły salon w produkcyjnej bazie,
wypełniony danymi z `scripts/seed-demo-data.ts` (6 miesięcy wizyt, klientki, opinie, magazyn,
promocje, plan Pro bez Stripe). Służy do pokazów i zrzutów ekranu. Wysyłki, publiczne opinie
i publiczne zapisy są w nim wyłączone w kodzie (`isDemoSalon`).

Zapis robi Cloud Run Job `myhelper-seed-demo` uruchamiany z workflow
`.github/workflows/seed-demo.yml` (tylko ręcznie). Skrypt: `scripts/seed-demo-prod.ts`,
strażniki: `scripts/seed-demo-prod-guard.ts`, uruchomienie: `infra/gcp/run-seed-demo.sh`.

Identyfikatory projektu nie trafiają do repo: `<PROJECT_ID>` bierzesz z
`gh variable get GCP_PROJECT_ID --repo Danolog/My_Helper_2`, region z `GCP_REGION`,
instancję bazy z `SQL_INSTANCE`.

## Co robi jedno uruchomienie

1. Workflow sprawdza zmienne repo, buduje obraz `seed-demo` z commita na `main`,
   sprawdza go (`infra/gcp/verify-image.sh`) i wypycha do Artifact Registry.
2. `run-seed-demo.sh` robi kopię zapasową Cloud SQL na żądanie (opis `pre-seed-demo <sha>`).
3. Aktualizuje Job do nowego obrazu i uruchamia go z `--wait`.
4. Job w jednej transakcji (REPEATABLE READ):
   - odmawia, gdy cel nie jest jawną produkcją (`SEED_DEMO_TARGET=production`), połączenie
     nie idzie przez gniazdo `/cloudsql/…`, adres konta demo jest spoza dozwolonych domen
     albo hasło ma mniej niż 16 znaków;
   - odmawia, gdy rola połączenia nie jest właścicielem tabel (Job używa sekretu
     `postgres-url`, tej samej roli co migracje);
   - odmawia, gdy salon o id demo istnieje i nie należy do konta demo, albo konto demo
     ma inny salon lub miejsce w personelu innego salonu;
   - liczy odcisk (liczba + skrót treści) wierszy spoza demo w każdej tabeli schematu,
     zapisuje salon demo, liczy odcisk ponownie. Różnica = ROLLBACK całego zapisu.

Kod wyjścia 0 = COMMIT. Każdy inny = baza bez zmian (odmowa albo ROLLBACK).

## Przed pierwszym uruchomieniem (jednorazowo)

1. Sekret hasła konta demo w Secret Manager (hasło co najmniej 16 znaków, losowe;
   nie zapisuj go nigdzie poza Secret Manager i menedżerem haseł):

   ```bash
   printf '%s' '<HASŁO>' | gcloud secrets create demo-owner-password \
     --project=<PROJECT_ID> --replication-policy=user-managed --locations=<REGION> --data-file=-
   gcloud secrets add-iam-policy-binding demo-owner-password --project=<PROJECT_ID> \
     --member="serviceAccount:<RUNTIME_SA>" --role=roles/secretmanager.secretAccessor
   ```

2. Zmienna repo `DEMO_OWNER_EMAIL` — adres konta demo (zasada niżej, LOW-R9):

   ```bash
   gh variable set DEMO_OWNER_EMAIL --repo Danolog/My_Helper_2 --body '<adres>'
   ```

   `EMAIL_FROM` (zmienna repo) wyznacza domenę firmy; bez niej dozwolone jest tylko
   `example.com`.

3. Pierwsze uruchomienie zapisuje dane na produkcji: wymaga zgody właściciela.

## Uruchomienie i odświeżanie

- **Co miesiąc** (wizyty demo przesuwają się względem dzisiejszej daty) oraz
- **przed każdym pokazem** (dzień wcześniej, żeby kalendarz pokazywał bieżący tydzień):

```bash
gh workflow run seed-demo.yml --repo Danolog/My_Helper_2 --ref main
gh run watch --repo Danolog/My_Helper_2 "$(gh run list --repo Danolog/My_Helper_2 --workflow=seed-demo.yml --limit 1 --json databaseId -q '.[0].databaseId')"
```

Środowisko `production-gcp` wymaga zatwierdzenia przebiegu. Workflow współdzieli grupę
`deploy-cloud-run`, więc czeka na trwające wdrożenie albo migrację, zamiast biec obok.

Odświeżenie jest bezpieczne do powtórzenia: katalog i klientki mają stałe id, wizyty,
opinie i promocje demo są zastępowane nowym zestawem. Zmiany zrobione w salonie demo
podczas pokazu (nowe wizyty, notatki) znikają przy następnym odświeżeniu.

## Odczyt wyniku

Log Joba (bez treści zapytań; komunikaty nie zawierają adresu bazy, hasła ani e-maila):

```bash
gcloud run jobs executions list --job=myhelper-seed-demo --region=<REGION> --project=<PROJECT_ID> --limit=1
gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="myhelper-seed-demo"' \
  --project=<PROJECT_ID> --freshness=1h --format='value(textPayload)'
```

| Linia w logu | Znaczenie | Co robić |
|---|---|---|
| `[seed-demo-prod] COMMIT. Salon demo: … Inne salony i konta bez zmian (N tabel).` | Zapisane. | Nic. |
| `[seed-demo-prod] Odmowa: SEED_DEMO_TARGET …` / `POSTGRES_URL …` / `… EMAIL …` / `DEMO_OWNER_PASSWORD …` | Zła konfiguracja Joba, baza nietknięta. | Popraw zmienną albo sekret, uruchom ponownie. |
| `… ROLLBACK, baza bez zmian: [seed-demo-prod] Odmowa: rola połączenia nie jest właścicielem tabel …` | Sekret `postgres-url` wskazuje rolę aplikacji. | Nie obchodzić. Zgłosić: Job musi mieć rolę migracji. |
| `… Odmowa: salon o id salonu demo istnieje i nie należy do konta demo` albo `… konto o id konta demo ma inny salon …` | Kolizja stałych id z prawdziwymi danymi. | STOP. Nie usuwać niczego ręcznie; zgłosić jako incydent. |
| `… Zapis zmienił wiersze spoza salonu demo (tabele) — ROLLBACK` | Zapis dotknąłby cudzych danych; wycofany. | STOP. Zgłosić z nazwami tabel z logu. |
| `… należy do innego salonu/użytkownika — odmowa zapisu` | Stałe id z danych demo zajęte przez cudzy wiersz. | Jak wyżej. |
| `… ROLLBACK, baza bez zmian: Error (code: XXXXX)` | Błąd bazy (kod SQLSTATE). | Sprawdzić kod; ponowić po naprawie. |

Kopia sprzed uruchomienia: `gcloud sql backups list --instance=<SQL_INSTANCE> --project=<PROJECT_ID>`
(opis `pre-seed-demo <sha>`). Przy COMMIT nie jest potrzebna; zostaje na wypadek
zauważonej później pomyłki.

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
- alias w domenie firmy (domena `EMAIL_FROM`), do skrzynki, którą kontroluje firma.

Nigdy prywatny adres osoby ani adres w obcej domenie: reset hasła wysłany na taki adres
oddałby panel demo komuś spoza firmy. Job sam odrzuca inne domeny.

## Zużycie AI przed pokazem

Salon demo ma plan Pro, więc funkcje AI liczą koszt w budżecie salonu. Przed pokazem
(po odświeżeniu) zaloguj się na konto demo i otwórz:

```
GET https://<adres aplikacji>/api/ai/usage
```

Sprawdź `costUSD`, `budgetUSD` i `limitReached`. Gdy `limitReached` jest `true` albo
do budżetu zostało mniej niż na planowany pokaz — pokaz AI się nie uda; zgłoś to przed
pokazem zamiast podnosić limit ręcznie w bazie.
