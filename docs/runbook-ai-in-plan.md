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

> **Przy otwartej sprzedaży planów (decyzja Ethana z 9 grudnia, obowiązuje do PR, w którym zakup Pro sam odmawia przy `AI_IN_PLAN` innym niż „on”):** zakup Pro nie sprawdza tej zmiennej, a osobnego wyłącznika samego Pro nie ma. Dlatego przy wyłączeniu bez pośpiechu najpierw zamykamy zakup (PR ustawiający `PLAN_PURCHASE_SWITCH` i `PAID_TERMS_PUBLISHED` na false, według `docs/operations/otwarcie-sprzedazy-pr5.md`, krok 7), dopiero potem wyłączamy AI. Przy wyłączeniu pilnym wyłączamy AI od razu, a zakup zamykamy zaraz potem. Każde wyłączenie przy otwartej sprzedaży zgłaszamy Ethanowi tego samego dnia, razem z listą salonów, które mają Pro.

## Wyłączenie bez pośpiechu — przez wdrożenie
Najpierw sprawdź, że main = wdrożona rewizja (tag sha-<7> z ruchem ↔ `git rev-parse --short=7 origin/main`). Jeśli nie — ścieżka awaryjna, bo wyłączenie nie może być wydaniem nowego kodu.
1. `gh variable set AI_IN_PLAN --body off --repo Danolog/My_Helper_2`
2. `gh workflow run deploy-cloud-run.yml --repo Danolog/My_Helper_2 --ref main -f run_migrations=false` → zatwierdzenie środowiska production-gcp. Przebieg trwa kilkanaście minut (budowa, testy, promote).
3. Jeśli przebieg skończy się błędem przed krokiem promote, ruch jest nadal na starej rewizji z AI → ścieżka awaryjna.
4. Weryfikacja.

## Przed pierwszym włączeniem przy cenniku Basic/Pro

Sześć warunków przed pierwszym `AI_IN_PLAN=on` po wejściu cennika Basic 49 / Pro 79. Każdy punkt ma właściciela decyzji; bez wszystkich sześciu nie włączamy. Wynik każdego punktu (liczba, decyzja, data) → wpis w memory/linear-kolejka.md.

Jak działa limit (stan kodu): `requireProAI()` (`src/lib/ai/gate.ts`) woła `checkAIBudget()` (`src/lib/ai/usage-limits.ts`) zawsze z planem salonu. Limity planu są w `PLAN_AI_LIMITS` (`src/lib/ai/plan-ai-limits.ts`): Basic — 100 wywołań tanich funkcji w miesiącu i sufit 3 USD, Pro — 8 USD. Koszt to szacunek, nie faktura: każde wywołanie liczone płasko wg `COST_MAP` (tekst 0,03 USD). Okno to miesiąc kalendarzowy czasu salonu (Europe/Warsaw), osobno dla każdego salonu.

1. **Koszt okresów próbnych Pro — zgoda Darka na kwotę.** Każdy salon w okresie próbnym na planie Pro może zużyć do 8 USD miesięcznie (limit planu; mniej, gdy `AI_MONTHLY_BUDGET_USD` jest niższa — pkt 2). Najgorszy przypadek = liczba takich salonów × 8 USD/mies. Liczbę odczytuje właściciel w Cloud SQL Studio (wejście: `docs/runbook-admin-cloud-sql-studio.md`, sekcja 1), zapytaniem tylko do odczytu:

   ```sql
   BEGIN READ ONLY;
   SELECT count(*) AS salony_pro_w_okresie_probnym
   FROM salon_subscriptions s
   JOIN subscription_plans p ON p.id = s.plan_id
   WHERE p.slug = 'pro'
     AND s.status = 'trialing'
     AND s.trial_ends_at > (now() AT TIME ZONE 'UTC')
     -- Bez salonu demo: DEMO_SALON_ID z src/lib/demo-salon.ts (stała, nie dane klienta).
     AND s.salon_id <> '00000000-0000-4000-8000-d00000000001'::uuid;
   ROLLBACK;
   ```

   Salon demonstracyjny jest wykluczony jawnie: ma plan Pro i zużywa AI na pokazach, ale to koszt pokazów, liczony osobno (jeden salon, do 8 USD/mies.), a nie koszt okresów próbnych. Do sesji głównej trafia tylko liczba. Darek zatwierdza kwotę miesięczną (liczba × 8 USD) przed włączeniem; nowe okresy próbne Pro po włączeniu powiększają ją bez kolejnej zgody, więc kwotę sprawdzamy ponownie przy każdym przeglądzie kosztów. Po otwarciu zakupu (`isPlanPurchaseOpen() = true`) do kosztu dolicza się też płacące salony Pro (status poza okresem próbnym z pełnym dostępem), więc wzór „liczba triali × 8 USD” przestaje wystarczać.

2. **`AI_MONTHLY_BUDGET_USD` — świadomie ustawić albo świadomie zostawić pustą.** Zmienna repo (`vars.AI_MONTHLY_BUDGET_USD`), przekazywana do usługi przez `deploy-cloud-run.yml`. Działanie w kodzie (`getPlanAIBudgetLimits()`): jest **sufitem awaryjnym** budżetu USD każdego salonu, limit = min(budżet planu, zmienna). Pusta, nieliczbowa albo ujemna = brak sufitu, działa sam limit planu (Basic 3 USD, Pro 8 USD). Nie podnosi limitu planu (np. 20 nie da Pro 20 USD) i nie zmienia limitu 100 wywołań Basic. Wartość `0` blokuje AI wszystkim salonom (429) mimo `AI_IN_PLAN=on`; to nie jest „brak sufitu”. Wartość domyślna 20 USD z `getAIBudgetLimits()` dotyczy tylko wywołań bez planu — dziś żadna trasa tak nie woła. Sprawdzenie: `gh variable get AI_MONTHLY_BUDGET_USD --repo Danolog/My_Helper_2`. Zmiana idzie tą samą drogą co `AI_IN_PLAN` (najpierw vars, potem wdrożenie).

3. **Liczba salonów z włączonym podsumowaniem wizyty.** Podsumowanie wizyty jest opcją salonu, domyślnie wyłączoną (`src/lib/ai/visit-summary-option.ts`); zapis w `salons.settings_json -> 'aiVisitSummary'`. Opcja działa tylko przy `enabled = true` i wersji ostrzeżenia równej `AI_VISIT_SUMMARY_NOTICE_VERSION` z tego pliku (przed odczytem podstaw jej bieżącą wartość z main w miejsce `<AI_VISIT_SUMMARY_NOTICE_VERSION>`). Odczyt jak w pkt 1 (Cloud SQL Studio, projekt `<PROJECT_ID>`, tylko liczby):

   ```sql
   BEGIN READ ONLY;
   SELECT
     count(*) FILTER (
       WHERE settings_json -> 'aiVisitSummary' ->> 'enabled' = 'true'
         AND settings_json -> 'aiVisitSummary' ->> 'noticeVersion' = '<AI_VISIT_SUMMARY_NOTICE_VERSION>'
     ) AS podsumowanie_dziala,
     count(*) FILTER (
       WHERE settings_json -> 'aiVisitSummary' ->> 'enabled' = 'true'
     ) AS wlaczone_dowolna_wersja
   FROM salons
   -- Bez salonu demo: DEMO_SALON_ID z src/lib/demo-salon.ts (stała, nie dane klienta).
   WHERE id <> '00000000-0000-4000-8000-d00000000001'::uuid;
   ROLLBACK;
   ```

   `podsumowanie_dziala` to salony, których notatki po włączeniu trafią do Google. Różnica między kolumnami = salony z opcją zapisaną przy starszym ostrzeżeniu (działa jak wyłączona).

4. **Wiersze AI na publicznych kartach Pro — recenzja CRCO (Ryan).** `/pricing` (`PricingPlans.tsx`) i sekcja cennika strony głównej (`DlaSalonowPricing.tsx`) pokazują pełne listy z `featuresFor()` (`src/lib/plan-features.ts`), z wierszami AI obu planów, niezależnie od `AI_IN_PLAN`; przy zamkniętym AI każda karta z wierszem z `PLAN_AI_FEATURE_ROWS` (dziś Basic i Pro) ma zastrzeżenie o wyłączonym AI. Przywrócenie wierszy AI na stronach publicznych to obietnica marketingowa — PR, który to robi, przechodzi recenzję Ryana.

5. **Zakup Pro nie zależy od `AI_IN_PLAN` — decyzja Ethana.** `POST /api/subscriptions/checkout` przyjmuje każdy plan z `PLANS_ON_SALE`; z flag sprawdza `isPlanPurchaseOpen()` (`src/lib/features.ts`), `AI_IN_PLAN` nie czyta. Po `isPlanPurchaseOpen() = true` salon może kupić Pro także przy `AI_IN_PLAN` innym niż „on”, czyli zapłacić za plan, którego dodatki (AI) są wyłączone. Decyzja Ethana (9 grudnia): na otwarcie sprzedaży zostawiamy bez zmian w kodzie, pod warunkiem `AI_IN_PLAN = on` przed wdrożeniem PR5 (`docs/operations/otwarcie-sprzedazy-pr5.md`, krok 4). Po otwarciu osobny PR: zakup Pro odmawia przy `AI_IN_PLAN` innym niż „on”. Do tego czasu obowiązuje uwaga w części o wyłączeniu.

6. **Dolny przycisk `/pricing` prowadzi do planu Basic — poprawka przed otwarciem zakupu (Ethan).** Przycisk pod sekcją „Gotowy, żeby zacząć?” w `PricingPlans.tsx` woła zakup (zalogowany) albo rejestrację (niezalogowany) zawsze dla `SOLD_PLAN_SLUG` (pierwszy element `PLANS_ON_SALE`, dziś `basic`). Przy zamkniętym zakupie zalogowany go nie widzi; po otwarciu „Wykup subskrypcję” na dole kupi Basic bez wyboru planu. Do poprawy przed `isPlanPurchaseOpen() = true`.

## Włączenie
Ta sama kolejność: `gh variable set AI_IN_PLAN --body on --repo Danolog/My_Helper_2`, potem wdrożenie jak wyżej (pkt 2), potem weryfikacja: konto Basic w okresie próbnym → czat 200, wyszukiwanie 200, moduł zamrożony 404, podsumowanie wizyty odmawia przy wyłączonej opcji; GET /api/subscriptions/current → aiAvailable=true. Wpis w linear-kolejka.md.

## Weryfikacja (po każdej zmianie)
- Rozstrzyga zachowanie: konto Basic → trasa AI = 403 PLAN_UPGRADE_REQUIRED i aiAvailable=false (wyłączenie) albo 200 i aiAvailable=true (włączenie).
- Potwierdza ruch: `gcloud run services describe <SERVICE> --region <REGION> --project <PROJECT_ID> --format='yaml(status.latestReadyRevisionName,status.traffic)'` — 100% na rewizji z tego przebiegu (tag sha-<7> albo off-<…>).
- Wartość na rewizji: `gcloud run revisions describe <REWIZJA> --region <REGION> --project <PROJECT_ID> --format='yaml(spec.containers[0].env)'`.
- Rewizję i wynik zapisz w linear-kolejka.md.
