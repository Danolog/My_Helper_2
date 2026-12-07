# Runbook: włączenie darmowych narzędzi (FREE_TOOLS, FREE_TOOL_AI)

Kto: sesja główna albo Darek. Każda zmiana flagi → wpis w memory/linear-kolejka.md: data, godzina, wartość, rewizja Cloud Run.

## Warunek prawny

`FREE_TOOLS=on` i `FREE_TOOL_AI=on` dopiero po publikacji tych wersji dokumentów:
- regulamin 2026-12-09 (rozdział „Darmowe narzędzia bez konta” w pkt 3), obowiązuje od 24.12.2026;
- polityka prywatności 2026-12-09 (pkt 2 „Darmowe narzędzia bez konta”, pkt 3, 4, 6 i 8);
- wykaz podprocesorów, stan na 09.12.2026 (Vertex AI i Upstash: opis profilu).

Publikacja = wdrożona rewizja, w której `/terms` i `/privacy` pokazują te wersje w pierwszym wierszu.

## Kolejność

1. **Zapowiedź zmiany regulaminu** (regulamin, pkt 19.2): e-mail do właścicieli salonów i informacja w aplikacji, z treścią rozdziału „Darmowe narzędzia bez konta”, najpóźniej 09.12.2026. W tym samym e-mailu zmiana polityki prywatności (polityka, pkt 10). Jeśli zapowiedź wyjdzie później, przed włączeniem flag osobny PR przesuwa datę „obowiązuje od” regulaminu (`src/lib/legal/content/terms.ts`) na co najmniej 15 dni po dniu zapowiedzi.
2. **`FREE_TOOLS=on`** nie wcześniej niż w dniu „obowiązuje od” regulaminu (24.12.2026). Zmienna repo, potem wdrożenie (`deploy-cloud-run.yml`), jak `AI_IN_PLAN` w `docs/runbook-ai-in-plan.md`.
3. **`FREE_TOOL_AI=on`** dopiero po kroku 2, przy skonfigurowanym Upstash, i po teście na żywo: 3 zapytania z jednego adresu przechodzą, 4. dostaje 429.

## Sprawdzenie

- `/terms` zaczyna się od „Wersja: 09.12.2026 · obowiązuje od: 24.12.2026” i ma rozdział „Darmowe narzędzia bez konta”.
- `/privacy` zaczyna się od „Wersja: 09.12.2026” i wymienia `mh_price_list_import` w pkt 8.
- `/narzedzia` odpowiada 200 dopiero po kroku 2; `/narzedzia/opis-profilu` dopiero po kroku 3.
