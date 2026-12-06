# Zrzuty ekranu na stronę sprzedażową

Strona `/` pokazuje prawdziwe ekrany aplikacji z `public/marketing/`. Dane
pochodzą z salonu demonstracyjnego `scripts/seed-demo.ts` („Pracownia Urody
Lena”, adres fikcyjny; same dane generuje `scripts/seed-demo-data.ts`). Przy
zrzutach nie ma dopisku o salonie demonstracyjnym (decyzja właściciela).
Fikcyjny adres salonu demo pilnuje test „seed salonu demo ma jawnie fikcyjny
adres” w `__tests__/lib/marketing-truth.test.ts`. Przy zrzutach nie dodajemy
podpisów sugerujących, że to klient MyHelper (np. „nasz klient”, „korzysta z
nas”), ani opinii przypisanych salonowi demo.

## Gdzie powstają

Zrzuty robi workflow **Marketing Screenshots** z gałęzi `feat/zrzuty-ci`.
Uruchamia go push na gałąź `feat/zrzuty-*`. Workflow jest celowo poza `main`:
jest jobem z bazą, a strażnik jobów z bazą (#190/#194) nie dopuszcza takiego
joba w workflow na `main`.

Kolejność w jobie: baza CI → `pnpm db:seed:test` → `pnpm exec tsx scripts/seed-demo.ts`
→ `SCREENSHOTS=1 pnpm exec playwright test --project=marketing --grep @screenshots`
→ artefakt `marketing-screenshots` (katalog `screenshots/marketing/`).

Bez `SCREENSHOTS=1` `playwright.config.ts` wyklucza tag `@screenshots`
(`grepInvert`), więc zwykłe `pnpm test:e2e` zrzutów nie uruchamia.

## Jak odświeżyć

1. Zaktualizuj `feat/zrzuty-ci` do bieżącego `main` (seed, spec i UI muszą być aktualne).
2. Wypchnij ją na gałąź `feat/zrzuty-<cokolwiek>` i poczekaj na zielony przebieg
   workflow Marketing Screenshots.
3. Pobierz artefakt:
   ```bash
   gh run download <RUN_ID> -n marketing-screenshots -D screenshots/marketing
   ```
4. Skopiuj do `public/marketing/` dokładnie te pliki (używa ich strona):
   - `dzis-desktop-light.png`, `dzis-desktop-dark.png` (hero)
   - `kalendarz-telefon-light.png` (hero)
   - `kalendarz-desktop-light.png`
   - `wizytowka-telefon-light.png`, `rezerwacja-telefon-light.png`
   - `klienci-desktop-light.png`
5. **Obejrzyj każdy plik przed commitem.** Numery telefonów mogą pochodzić
   wyłącznie z puli testowej (`+48 000 600 700–899`, `TEST_PHONE_NUMBERS`), adres
   salonu musi być fikcyjny, żadnych danych wyglądających na prawdziwe osoby.
   Sprawdź też, czy nie ma szkieletów ładowania ani toastów.
6. Commit z PNG ma być późniejszy niż ostatnia zmiana `scripts/seed-demo.ts`
   i `scripts/seed-demo-data.ts`.
   Rozmiar pliku do ok. 150 KB.
