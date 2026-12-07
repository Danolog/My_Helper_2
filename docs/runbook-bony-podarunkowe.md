# Runbook: bony podarunkowe

Krótka ściągawka operacyjna dla bonów sprzedawanych online (PR bony B2). Bon sprzedaje salon;
MyHelper prowadzi rejestr, wysyła e-maile i pilnuje terminów.

## Wygasanie zamówień bez wpłaty

Zadanie `mh-voucher-orders-expiry` (infra/gcp/scheduler.sh) co godzinę anuluje zamówienia,
których wpłaty salon nie potwierdził w ciągu 72 godzin, i wysyła kupującej e-mail o wygaśnięciu.
Salon tylko do odczytu (bez opłaconego planu) jest pomijany; jego zamówienia wygasają w pierwszym
przebiegu po odzyskaniu pełnego dostępu. Kod 500 z trasy oznacza, że część zamówień nie wygasła
(liczby w odpowiedzi i w logu `[Vouchers]`); następny przebieg spróbuje ponownie.

## Usunięcie salonu

Przed blokiem produkcyjnym eksport bonów otwartych do salonu: docs/runbook-usuniecie-jednego-salonu.md,
krok 3.

## Panel dostawcy e-mail

Dostęp do panelu dostawcy e-mail (Resend, gdzie widać treść wysłanych wiadomości z bonem w PDF)
mają tylko osoby z listy dostępu prowadzonej przez Darka, każda z MFA; przy podejrzeniu wycieku
z panelu Darek prosi salony o ponowne wysłanie bonów, których wiadomości mogły
wyciec, działaniem „Wyślij ponownie” (`resend`), które unieważnia stary kod i wysyła nowy.
