# Runbook: włącznik i wyłącznik AI w cenie planu (AI_IN_PLAN)

Kto: wyłącznie sesja główna w delegacji z decyzji COO 3.4. Każda zmiana → wpis w memory/linear-kolejka.md: data, godzina, wartość, rewizja Cloud Run, powód.

Zasada: jedynym wyłącznikiem jest AI_IN_PLAN. AI_GLOBAL_DAILY_REQUEST_LIMIT=0 NIE wyłącza AI (zła wartość = 2000).

Dlaczego taka kolejność: wdrożenie ustawia pełny zestaw zmiennych z vars.* (--env-vars-file) i przełącza ruch na tag nowej rewizji (run-deploy.sh: --no-traffic --tag, potem update-traffic --to-tags). Zmiana samej usługi w konsoli (gcloud run services update) tworzy rewizję bez ruchu, a następne wdrożenie z main i tak przywraca wartość z vars.

`<PROJECT_ID>`: zmienna repo vars.GCP_PROJECT_ID (`gh variable get GCP_PROJECT_ID`).

## Wyłączenie (awaria, koszt)
1. GitHub: `gh variable set AI_IN_PLAN --body off --repo Danolog/My_Helper_2` (albo `gh variable delete AI_IN_PLAN`).
2. Wdrożenie: `gh workflow run deploy-cloud-run.yml -f run_migrations=false` → zatwierdzenie środowiska production-gcp. Workflow buduje rewizję z nową wartością i przełącza na nią 100% ruchu.
3. Weryfikacja na adresie produkcyjnym: konto Basic → trasa AI (np. POST czatu) = 403 PLAN_UPGRADE_REQUIRED; GET /api/subscriptions/current → aiAvailable=false. Sprawdź, że ruch jest na nowej rewizji: `gcloud run services describe myhelper --region europe-central2 --project <PROJECT_ID> --format='value(status.traffic)'`.
4. Wpis w linear-kolejka.md.

## Włączenie
Ta sama kolejność: najpierw `gh variable set AI_IN_PLAN --body on`, potem wdrożenie, potem weryfikacja (Basic w okresie próbnym → czat 200, wyszukiwanie 200, moduł zamrożony 404, podsumowanie wizyty odmawia przy wyłączonej opcji; aiAvailable=true), potem wpis.

## Gdy wdrożenie nie jest możliwe (pilne wyłączenie)
`gcloud run services update myhelper --region europe-central2 --project <PROJECT_ID> --update-env-vars AI_IN_PLAN=off` **i** `gcloud run services update-traffic myhelper --region europe-central2 --project <PROJECT_ID> --to-latest`, potem weryfikacja z pkt 3, a krok 1 (vars) najpóźniej przed następnym wdrożeniem — inaczej wdrożenie otworzy AI z powrotem.
