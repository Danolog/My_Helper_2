# Runbook: bony podarunkowe

Krótka ściągawka operacyjna dla bonów sprzedawanych online (PR bony B2). Bon sprzedaje salon;
MyHelper prowadzi rejestr, wysyła e-maile i pilnuje terminów.

## Wygasanie zamówień bez wpłaty

Zadanie `mh-voucher-orders-expiry` (infra/gcp/scheduler.sh) co godzinę anuluje zamówienia,
których wpłaty salon nie potwierdził w ciągu 72 godzin, i wysyła kupującej e-mail o wygaśnięciu.
Salon tylko do odczytu (bez opłaconego planu) jest pomijany; jego zamówienia wygasają w pierwszym
przebiegu po odzyskaniu pełnego dostępu. Pominięte salony nie zajmują limitu 200 zamówień na
przebieg (najpierw lista salonów i ich dostęp, potem zamówienia salonów z pełnym dostępem); każde
pominięcie to ostrzeżenie `[Vouchers] Expiry skipped, salon read-only` z id salonu i liczbą
zamówień. Kod 500 z trasy oznacza, że część zamówień nie wygasła (liczby w odpowiedzi i w logu
`[Vouchers]`); następny przebieg spróbuje ponownie.

## Zadanie harmonogramu (przed otwarciem sprzedaży)

Zadanie `mh-voucher-orders-expiry` tworzy **Darek, jednorazowo, lokalnie** skryptem
`infra/gcp/scheduler.sh`, tak jak 8 pozostałych zadań (docs/runbook-krok-d.md, sekcja 8).
Workflow `deploy-cloud-run.yml` zadań harmonogramu nie tworzy. Wartości `PROJECT_ID`, `REGION`
i `BASE_URL` są takie same jak w bloku sekcji 8 runbooka kroku D.

**Kolejność obowiązkowa:**

1. Zadanie harmonogramu: przebieg próbny, utworzenie, wznowienie, sprawdzenie.

   ```bash
   set +x
   # wartości zmiennych: runbook kroku D, sekcja 8
   PROJECT_ID=<PROJECT_ID> REGION=<REGION> BASE_URL=<BASE_URL> infra/gcp/scheduler.sh --check                              # przebieg próbny, tylko odczyt: oczekiwane „DRIFT mh-voucher-orders-expiry: missing”
   PROJECT_ID=<PROJECT_ID> REGION=<REGION> BASE_URL=<BASE_URL> infra/gcp/scheduler.sh                                      # tryb domyślny: tworzy zadanie wstrzymane (PAUSED)
   PROJECT_ID=<PROJECT_ID> REGION=<REGION> BASE_URL=<BASE_URL> infra/gcp/scheduler.sh --check                              # oczekiwany dryf ENABLED→PAUSED dla nowego zadania
   PROJECT_ID=<PROJECT_ID> REGION=<REGION> BASE_URL=<BASE_URL> infra/gcp/scheduler.sh --resume mh-voucher-orders-expiry
   PROJECT_ID=<PROJECT_ID> REGION=<REGION> BASE_URL=<BASE_URL> infra/gcp/scheduler.sh --check                              # „OK    mh-voucher-orders-expiry”
   gcloud --project=<PROJECT_ID> scheduler jobs list --location=<REGION> --format='value(name,state)'
   ```

   Oczekiwane: `mh-voucher-orders-expiry` w stanie `ENABLED`. Tryb domyślny nie zmienia stanu
   istniejących zadań poza tymi, które w tabeli są PAUSED.
   Po pierwszym przebiegu (minuta 47 każdej godziny) odpowiedź trasy ma kod 200.
2. **Dopiero potem** ustawienie `BLIK_PRIVACY_POLICY_HREF` (`src/lib/blik-consent.ts`). Ta stała
   faktycznie otwiera sprzedaż bonów online (bez niej salon nie zapisze numeru BLIK bonów), mimo że
   `VOUCHER_ONLINE_SALE_OPEN` jest już `true`. Przed jej zmianą `scheduler.sh --check` i lista
   zadań muszą pokazywać `mh-voucher-orders-expiry` jako `ENABLED`; inaczej bony sprzedają się bez
   wygasania po 72 h, które obiecuje informacja przed zamówieniem.

   Stan na 07.12.2026: oba kroki wykonane — zadanie `ENABLED`, stała ustawiona na `/privacy` po zgodzie
   właściciela na treść polityki prywatności, więc zapis numeru BLIK (bonów i zadatków) jest otwarty.

   **Awaryjne wyłączenie sprzedaży bonów.** Kolejność:

   1. Globalnie, wszystkie salony naraz: w `src/lib/vouchers/sale-texts.ts` ustawić stałą
      `VOUCHER_ONLINE_SALE_OPEN` na `false`. Sprawdza ją `voucherSaleState` przy każdym żądaniu, więc
      każde zamówienie online dostaje odmowę `online_sale_closed`. To zmiana w kodzie, więc działa dopiero po
      wdrożeniu (jeden commit).
   2. Opcjonalnie cofnąć stałą `BLIK_PRIVACY_POLICY_HREF` na `null`, żeby nikt nie zapisał nowego numeru BLIK
      w trakcie awarii. Samo to zamyka tylko nowe zapisy numeru: salony z już zapisanym numerem sprzedają dalej,
      bo sprzedaż sprawdza numer zapisany w salonie, a nie tę stałą.
   3. Tylko jeden salon: wyłączyć w nim moduł bonów (odmowa `module_disabled`) albo usunąć numer BLIK bonów
      (odmowa `payment_not_configured`; usunięcie działa zawsze).

   Zamówienia już utworzone (`pending_payment`) nie znikają od razu: wygasają po 72 h przez zadanie
   `mh-voucher-orders-expiry`.

## Usunięcie salonu

Przed blokiem produkcyjnym eksport bonów otwartych do salonu: docs/runbook-usuniecie-jednego-salonu.md,
krok 3.

## Panel dostawcy e-mail

Dostęp do panelu dostawcy e-mail (Resend, gdzie widać treść wysłanych wiadomości z bonem w PDF)
mają tylko osoby z listy dostępu prowadzonej przez Darka, każda z MFA; przy podejrzeniu wycieku
z panelu Darek prosi salony o ponowne wysłanie bonów, których wiadomości mogły
wyciec, działaniem „Wyślij ponownie” (`resend`), które unieważnia stary kod i wysyła nowy.
