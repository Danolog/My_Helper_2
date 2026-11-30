# Runbook: włącznik i wyłącznik AI w cenie planu (AI_IN_PLAN)

Kto: wyłącznie sesja główna w delegacji z decyzji COO 3.4. Każda zmiana → wpis w memory/linear-kolejka.md: data, godzina, wartość, rewizja Cloud Run, powód.

Zasada: jedynym wyłącznikiem jest AI_IN_PLAN (otwarte tylko przy dokładnym „on”). AI_GLOBAL_DAILY_REQUEST_LIMIT=0 NIE wyłącza AI (zła wartość = 2000).

Wartości:
- `<PROJECT_ID>`: `gh variable get GCP_PROJECT_ID --repo Danolog/My_Helper_2`
- `<SERVICE>`: `gh variable get CLOUD_RUN_SERVICE --repo Danolog/My_Helper_2`
- `<REGION>`: `gh variable get GCP_REGION --repo Danolog/My_Helper_2`

Konto: ścieżka przez wdrożenie idzie kontem workflow (WIF). Ścieżka awaryjna idzie lokalnym kontem gcloud właściciela projektu (to samo, z którego działa infra/gcp/bootstrap.sh); wymaga run.services.update i iam.serviceAccounts.actAs na koncie uruchomieniowym usługi. Uprawnienia sprawdza próba ścieżki awaryjnej w teście wyłącznika po włączeniu (pkt 10 sygnału COO), nie dopiero przy awarii. Brak uprawnień = zmiana IAM na produkcji = decyzja Darka.

Dlaczego taka kolejność: wdrożenie ustawia pełny zestaw zmiennych z vars.* (--env-vars-file) i przełącza ruch na tag nowej rewizji (run-deploy.sh: --no-traffic --tag, potem update-traffic --to-tags). Zmiana samej usługi tworzy rewizję bez ruchu, a następne wdrożenie z main przywraca wartość z vars. Dlatego vars zmieniamy ZAWSZE pierwsze.

## Wyłączenie pilne (koszt, wyciek, awaria modelu) — ścieżka awaryjna, od razu
1. `gh variable set AI_IN_PLAN --body off --repo Danolog/My_Helper_2` (zalecane „off” zamiast usunięcia: jawna wartość w env rewizji i w Admin Activity).
2. `gcloud run services update <SERVICE> --region <REGION> --project <PROJECT_ID> --update-env-vars AI_IN_PLAN=off --tag off-<rrrrmmddhhmm>`
3. `gcloud run services update-traffic <SERVICE> --region <REGION> --project <PROJECT_ID> --to-tags off-<rrrrmmddhhmm>=100`
4. Weryfikacja (niżej).

## Wyłączenie bez pośpiechu — przez wdrożenie
Najpierw sprawdź, że main = wdrożona rewizja (tag sha-<7> z ruchem ↔ `git rev-parse --short=7 origin/main`). Jeśli nie — ścieżka awaryjna, bo wyłączenie nie może być wydaniem nowego kodu.
1. `gh variable set AI_IN_PLAN --body off --repo Danolog/My_Helper_2`
2. `gh workflow run deploy-cloud-run.yml --repo Danolog/My_Helper_2 --ref main -f run_migrations=false` → zatwierdzenie środowiska production-gcp. Przebieg trwa kilkanaście minut (budowa, testy, promote).
3. Jeśli przebieg skończy się błędem przed krokiem promote, ruch jest nadal na starej rewizji z AI → ścieżka awaryjna.
4. Weryfikacja.

## Włączenie
Ta sama kolejność: `gh variable set AI_IN_PLAN --body on --repo Danolog/My_Helper_2`, potem wdrożenie jak wyżej (pkt 2), potem weryfikacja: konto Basic w okresie próbnym → czat 200, wyszukiwanie 200, moduł zamrożony 404, podsumowanie wizyty odmawia przy wyłączonej opcji; GET /api/subscriptions/current → aiAvailable=true. Wpis w linear-kolejka.md.

## Weryfikacja (po każdej zmianie)
- Rozstrzyga zachowanie: konto Basic → trasa AI = 403 PLAN_UPGRADE_REQUIRED i aiAvailable=false (wyłączenie) albo 200 i aiAvailable=true (włączenie).
- Potwierdza ruch: `gcloud run services describe <SERVICE> --region <REGION> --project <PROJECT_ID> --format='yaml(status.latestReadyRevisionName,status.traffic)'` — 100% na rewizji z tego przebiegu (tag sha-<7> albo off-<…>).
- Wartość na rewizji: `gcloud run revisions describe <REWIZJA> --region <REGION> --project <PROJECT_ID> --format='yaml(spec.containers[0].env)'`.
- Rewizję i wynik zapisz w linear-kolejka.md.
