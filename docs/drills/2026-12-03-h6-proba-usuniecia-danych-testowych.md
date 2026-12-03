# Drill H-6: próba usunięcia danych testowych na klonie PITR (2026-12-03)

**Werdykt: ZIELONA.** Kryteria z sekcji 1 (pkt 3–5) i sekcji 0 runbooka spełnione. H-7 (produkcja) może ruszyć, pod warunkami z części „Warunki dla H-7".

Podpisuje: Ethan (CTO). Zgoda na koszt klonu (D-H2, poniżej 1 zł, tier db-f1-micro): Darek. Wykonał: Darek, Cloud SQL Studio klonu, login `myhelper_svc`.

## Zakres i dane wejściowe

- Plik próby: `infra/db/cleanup/delete-test-data.rehearsal.sql` z `main` w commicie 75499cac (#663).
- Klon PITR na chwilę T = 2026-12-03T12:51:04Z (to samo T co odczyty H-5). Klon utworzony 15:38 UTC, gotowy 16:01 UTC (operacja CLONE trwała 23 min, nie powtarzana), baza POSTGRES_18, tier db-f1-micro.
- Próba uruchomiona ok. 16:16 UTC, jednym wciśnięciem **Run** na całym pliku.
- Klon usunięty 16:21 UTC. Do okna PITR (T + 7 dni, czyli do 2026-12-10 12:51 UTC) nie wracamy: H-7 nie wymaga nowego klonu.

## Sekcja 1, pkt 3: wynik próby

`cleanup_summary` (obie tabele wyniku widoczne, `wariant` = PRÓBA):

| Pole | Wartość | Oczekiwane | Ocena |
|---|---|---|---|
| wariant | PRÓBA | PRÓBA | zgodne |
| salony_poza_demo_przed | 2 | 2 | zgodne |
| konta_poza_demo_przed | 3 | = do_usuniecia dla `user` (3) | zgodne |
| usuniete_razem | 100 | = suma wierszy raportu | zgodne (suma sprawdzona: 100) |
| po_salony / po_wizyty / po_klienci / po_akceptacje | 0 / 0 / 0 / 0 | 0 | zgodne |
| po_salon_demo | 1 | 1 | zgodne |
| po_konto_demo | 1 | 1 | zgodne |
| tabele | 50 | pełna lista tabel bloku | zgodne |

`cleanup_report`, wiersze z `do_usuniecia` większym od 0 (w nawiasie `zostaje`):

| Tabela | do_usuniecia | zostaje |
|---|---|---|
| employee_services | 1 | 26 |
| work_schedules | 6 | 24 |
| salon_subscriptions | 2 | 1 |
| notifications | 4 | 0 |
| appointments | 5 | 1711 |
| services | 2 | 15 |
| clients | 2 | 150 |
| employees | 2 | 4 |
| ai_generated_media | 63 | 1 |
| salon_slug_history | 2 | 0 |
| legal_acceptances | 2 | 0 |
| salons | 2 | 1 |
| session | 1 | 2 |
| account | 3 | 1 |
| user | 3 | 1 |
| **Razem** | **100** | |

W każdym wierszu `usuniete` = `do_usuniecia` i `zostaje_po` = `zostaje_przed`. Dla `salons` 2, `clients` 2 i `appointments` 5, czyli tyle, ile dał odczyt po seedzie demo (klienci poza demo 2, wizyty poza demo 5).

## Sekcja 1, pkt 5: próba niczego nie usunęła

Odczyt 1a na klonie przed próbą i po niej jest identyczny: `true, true, 3, 1, 3, 3, 2, 5` (salony 3, demo 1, z klientami 3, z wizytami 3, klienci poza demo 2, wizyty poza demo 5). To także stan z A4/H-5. Blok skończył się `ROLLBACK`, jak zakładał runbook.

## Sekcja 0: kontrole klonu

- **0.3 klon:** operacja CLONE zakończona, stan RUNNABLE, POSTGRES_18, db-f1-micro, ochrona przed usunięciem włączona (zdjęta w 0.6).
- **0.4 `rls-check`:** cztery wartości `true`, widoczność cudzych danych 0/0/0, `canlogin`/`bypassrls`/`super` = `false` × 3, czyli `rls_fail_closed=yes`. Klon odzwierciedla izolację salonów z chwili T.
- **0.6 przed usunięciem:** `retainBackupsOnDelete` puste, jedna kopia klonu; ochrona zdjęta, klon usunięty.
- **0.7 dowody:** `only_prod=yes` (na liście jedna instancja), `clone_backups_after=0` (filtr `instance=` działa). Wpis „usunąć dziś” zamknięty. Dane z produkcji nie zostały po klonie w żadnej kopii.

## Odstępstwa od runbooka: ocena CTO

1. **`rls-check` w Cloud SQL Studio zamiast skryptu przez tunel (0.4): akceptuję.** SQL jest równoważny `rls-check.sh` (wiersze 111–125) i ten sam co zaakceptowany w A4/H-5; skrypt nie działa bez `psql` na maszynie Darka. Wynik jest taki sam co do pól. Ograniczenie: to kontrola na klonie z chwili T, nie na żywej produkcji. Izolację produkcji potwierdza H-5 (ten sam T), a blok produkcyjny i tak nie dotyka RLS ani ról.
2. **0.4 i 0.5 w jednym logowaniu, jeden wpis 9c, `postgres-admin-password` nieczytany: akceptuję.** Runbook wymagał dwóch wpisów, bo zakładał dwa sekrety (admin-password do tunelu i `postgres-url`). Bez tunelu czytany jest jeden sekret, jedno logowanie, więc jeden wpis jest zgodny z zasadą „jeden odczyt = jeden wpis” (zapis: 17:06 CET, tylko hasło z `postgres-url`, schowek czyszczony po zalogowaniu). To nie osłabia kontroli, ogranicza ekspozycję sekretów. Warunek: wpis 9c jest w kolejce (jest, wiersz z 03.12), weryfikacja w `myhelper-audit` przy przeglądzie tygodnia. Runbook do poprawki po H-7 (opis 0.4 w wariancie Studio).
3. **Kontrole 0.6/0.7 odczytem przez sesję główną: akceptuję.** Są to odczyty metadanych (liczby, `yes/no`), bez połączenia z bazą i bez nazw instancji. Dowód `only_prod=yes` i `clone_backups_after=0` jest w kolejce.

## Uwagi do H-7 (nie blokują)

- **Liczba `ai_generated_media`: zostaje 1 wiersz w salonie demo**, a seed demo plików nie tworzy (runbook, sekcja 6). Kolumna `demo_pliki` w odczycie 1a na produkcji będzie więc najpewniej większa od 0 (co najmniej 1). Wg kroku 6 to **stop przed usuwaniem obiektów w zasobniku i pytanie do mnie**. To nie dotyka kroków 3–5: usuwanie plików (krok 6) wstrzymane do mojej decyzji, jakie obiekty zostają (te powiązane z wierszem demo). Do tego czasu zasobnika nie czyścimy.
- 63 wiersze `ai_generated_media` salonów testowych mają pliki w zasobniku, krok 6 je obejmuje (po decyzji powyżej).
- Wynik próby nie testuje samego `COMMIT` w Studio. Mitigacja jest w runbooku: znacznik transakcji pliku, odmowa przy innym trybie i procedura na nieznany błąd (krok 4). Na próbie tryb Studio (cały plik, jedna transakcja) zadziałał.

## Czy H-7 może ruszyć: TAK

Warunki (wszystkie z runbooka, nic nowego):

1. Krok 2: kopia `pre-cleanup-<RRRRMMDD>` (status SUCCESSFUL, ID i termin usunięcia w kolejce) **przed** blokiem.
2. Plik produkcyjny z `main` (nagłówek `-- WARIANT: PRODUKCJA`), ten sam commit lub nowszy z identycznym blokiem; zmiana w `scripts/cleanup-test-data-sql.ts` unieważnia ten podpis.
3. Zgoda Darka na A6 (wykonuje wyłącznie Darek, **Run** na całym pliku).
4. Krok 3 (odczyt przed) musi dać liczby z tej próby. Rozbieżność = stop i pytanie do mnie (nowa próba albo świadoma zgoda).
5. Krok 6 (zasobnik) dopiero po mojej decyzji w sprawie `demo_pliki` (uwaga wyżej).
6. Wpis 9c dla każdego logowania do Studio produkcji; wpis w kolejce z formatem „zdecydował/wykonał/plik z sha” (krok 7).

## Liczby, które porównuje krok 3 (odczyt przed na produkcji)

Z tej próby, według sekcji 3 runbooka (warunek przejścia do kroku 4):

| Kolumna odczytu 1a | Wartość z próby |
|---|---|
| salony (poza demo) | **2** (`salons`) |
| wizyty (poza demo) | **5** (`appointments`) |
| klienci (poza demo) | **2** (`clients`) |
| akceptacje (poza demo) | **2** (`legal_acceptances`) |
| konta_poza_demo | **3** (`user`) |
| salon_demo | 1 |
| konto_demo | 1 |

Dodatkowo kontrolnie (liczby demo, muszą być równe po bloku): klienci demo 150, wizyty demo 1711, pracownicy demo 4. `demo_pliki`: oczekiwane z runbooka 0, ale zob. uwagę o `ai_generated_media` (prawdopodobnie ≥ 1; nie blokuje kroków 3–5).

**Nie porównujemy** `session`, `verification`, `account`, `notifications` ani `usuniete_razem`: zmieniają się same od chwili T. W kroku 4 `usuniete_razem` na produkcji może więc różnić się od 100, a `salons`, `appointments`, `clients`, `legal_acceptances` i `user` muszą się zgadzać z krokiem 3.

Limity bezpieczeństwa bloku (zgodne z próbą): salonów poza demo najwyżej 2 (jest dokładnie 2, bez zapasu: nowy salon na produkcji do H-7 = odmowa bloku i stop), kont poza demo najwyżej 10 (jest 3).
