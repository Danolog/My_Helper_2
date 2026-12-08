# Runbook: włączenie darmowych narzędzi (FREE_TOOLS, FREE_TOOL_AI)

Kto: sesja główna albo Darek. Każda zmiana flagi → wpis w memory/linear-kolejka.md: data, godzina, wartość, rewizja Cloud Run.

## Warunek prawny

`FREE_TOOLS=on` i `FREE_TOOL_AI=on` dopiero po publikacji tych wersji dokumentów:
- regulamin 2026-12-08 (rozdział „Darmowe narzędzia bez konta” w pkt 3), obowiązuje od dnia wdrożenia;
- polityka prywatności 2026-12-08 (pkt 2 „Darmowe narzędzia bez konta”, pkt 3, 4, 6 i 8);
- wykaz podprocesorów, stan na 08.12.2026 (Vertex AI i Upstash: opis profilu).

Publikacja = wdrożona rewizja, w której `/terms` i `/privacy` pokazują te wersje w pierwszym wierszu.

**Sprawdzenie przed publikacją:** w bazie produkcyjnej nie ma salonu innego niż testowe salony Darka (wystarczy odczyt dzienny RR-003). Regulamin obowiązuje od dnia wdrożenia, bo zapowiedź (regulamin, pkt 19.2: co najmniej 15 dni) nie ma wtedy odbiorcy. Jeśli jest prawdziwy salon: nie publikuj. Wyślij mu zapowiedź e-mailem z treścią rozdziału „Darmowe narzędzia bez konta” (i zmianą polityki prywatności), a osobnym PR-em przesuń „obowiązuje od” regulaminu (`src/lib/legal/content/terms.ts`) o co najmniej 15 dni po dniu zapowiedzi.

## Kolejność

1. **`FREE_TOOLS=on`** po publikacji dokumentów (warunek wyżej). Zmienna repo, potem wdrożenie (`deploy-cloud-run.yml`), jak `AI_IN_PLAN` w `docs/runbook-ai-in-plan.md`. Wyłączenie tak samo: zmienna repo (pusta albo usunięta), potem wdrożenie.

Dlaczego zawsze przez wdrożenie: wdrożenie podaje `FREE_TOOLS` w dwa miejsca, do budowy obrazu i do usługi. Strony statyczne (`/terms`, `/privacy`, `/dpa`, `/contact`, strona „nie znaleziono”) mają link „Darmowe narzędzia” w nagłówku i stopce ze stanu z chwili budowy, a strony dynamiczne (`/`, `/pricing`, `/narzedzia`) i trasy narzędzi ze stanu usługi. Sama zmiana zmiennej usługi (`gcloud run services update --update-env-vars`) zmienia tylko strony dynamiczne i trasy, a strony statyczne zostają ze starym linkiem (albo bez niego) do następnego wdrożenia. Ścieżka gcloud tylko awaryjnie do szybkiego wyłączenia, potem i tak zmienna repo i wdrożenie.
2. **`FREE_TOOL_AI=on`** dopiero po kroku 1, przy skonfigurowanym Upstash, i po teście na żywo: 3 zapytania z jednego adresu przechodzą, 4. dostaje 429.

## Limit dzienny a sufit AI

`FREE_TOOL_AI_DAILY_LIMIT` × 10 musi być mniejsze niż `AI_GLOBAL_DAILY_REQUEST_LIMIT`. Wywołanie narzędzia liczy się do sufitu AI całej aplikacji, więc zbyt duży limit narzędzia mógłby wyłączyć AI salonom. Przykład: sufit 300 → limit najwyżej 29; na produkcji 25. Domyślnie 100 przy suficie 2000.

Przy złej parze narzędzie nie wywołuje modelu: każde zapytanie dostaje 503 (powód `over_global_share` w logu ostrzeżeń `[AI FreeTool] limit refused`, razem z limitem), bez zużycia liczników. Po każdej zmianie któregokolwiek z tych dwóch limitów sprawdź parę, zanim wdrożysz.

## Sprawdzenie

- `/terms` zaczyna się od „Wersja: 08.12.2026 · obowiązuje od: 08.12.2026” (data wdrożenia, jeśli inna, patrz niżej) i ma rozdział „Darmowe narzędzia bez konta”.
- `/privacy` zaczyna się od „Wersja: 08.12.2026” i wymienia `mh_price_list_import` w pkt 8.
- `/narzedzia` odpowiada 200 dopiero po kroku 1; `/narzedzia/opis-profilu` dopiero po kroku 2.
- Po kroku 1, jako gość (bez logowania): link „Darmowe narzędzia” jest w nagłówku (menu komputerowe i mobilne) i w stopce na stronie głównej `/` oraz na `/terms` (strona statyczna, sprawdza, że flaga trafiła do budowy obrazu). Brak linku na `/terms` przy linku na `/` = wdrożenie bez flagi w budowie: sprawdź, czy krok „Build runner image” dostał `FREE_TOOLS`.

Jeśli wdrożenie wypada w innym dniu niż 08.12, daty wersji i „obowiązuje od” zmieniamy razem z `LEGAL_DOCUMENTS.terms.version` i `LEGAL_DOCUMENTS.privacy.version` (`src/lib/legal/documents.ts`).
