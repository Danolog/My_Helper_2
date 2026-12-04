# Drill: próba usunięcia jednego salonu na klonie PITR (2026-12-04)

**Werdykt: ZIELONA.** Próba na klonie dała wynik zgodny z oczekiwaniem, klon został usunięty bez śladu w kopiach, a blok produkcyjny, uruchomiony po próbie, dał te same liczby.

Dotyczy salonu testowego właściciela aplikacji. To nie była prośba klienta: prośbę i potwierdzenie właściciel złożył osobiście 2026-12-04. Procedura: `docs/runbook-usuniecie-jednego-salonu.md`. Wpisy w rejestrze: `docs/compliance/rejestr-usuniec-salonow.md` (salon wskazuje tylko skrót 232d21d5c691).

## Zakres i dane wejściowe

- Klon PITR na chwilę T = 2026-12-04T07:15:00Z. Klon tworzony od 07:18 UTC, usunięty o 07:41 UTC.
- Klon: tier db-f1-micro, edycja ENTERPRISE. Okno PITR: 7 dni.
- Próba uruchomiona w Cloud SQL Studio klonu (wariant Studio), jednym wciśnięciem Run na całym pliku.
- Dokument celowo nie zawiera identyfikatorów salonu, nazw, adresów e-mail, nazw instancji, projektu ani zasobnika.

## Kontrola izolacji klonu (rls-check, wariant Studio)

Wszystkie dziewięć wartości zgodne z oczekiwaniem:

| Wartość | Wynik |
|---|---|
| salon_context_empty | yes |
| app_role_active | yes |
| app_visible_clients | 0 |
| app_visible_appointments | 0 |
| app_visible_salons | 0 |
| app_role_reset | yes |
| app_rolcanlogin | no |
| app_rolbypassrls | no |
| app_rolsuper | no |

Czyli rola aplikacji nie widzi cudzych danych, nie loguje się i nie omija izolacji salonów. Klon odzwierciedla izolację z chwili T.

## Wynik próby

- Czas bloku: 0,5 s.
- Usunięte 21 wierszy.
- Wynik: zielony.
- Największa tabela: appointments, do_usuniecia 3 + inne_przed 1711 = 1714 wierszy (próg 1 mln: spełniony).

## Usunięcie klonu

- Klon usunięty, ochrona przed usunięciem zdjęta przed usunięciem.
- only_prod = yes: na liście instancji została wyłącznie instancja produkcyjna.
- clone_backups_after = 0: po klonie nie została żadna kopia zapasowa.

## Blok produkcyjny

- Uruchomiony 2026-12-04 około 08:12 UTC, wynik zielony.
- Czas 0,4 s, usunięte 21 wierszy.
- Raport zgodny z próbą w 50 tabelach.
- Podsumowanie bloku: konta_kandydaci 1, konta_do_usuniecia 1, konta_zachowane 0, usuniete_razem 21, zanonimizowane 0, salon_zachowany_bez_danych 0, zachowane_platnosci_subskrypcji 0, po_* 0, po_salon_demo 1, 50 tabel.
- Płatności abonamentu: 0, więc usunąć po: nie dotyczy.

### Pierwsze uruchomienie: odmowa bloku

Pierwsze uruchomienie bloku produkcyjnego zakończyło się odmową z komunikatem, że wpisana wartość nie jest identyfikatorem salonu. Przyczyna: identyfikator został wpisany błędnie. Blok zadziałał zgodnie z założeniem (zabezpieczenie odmówiło przed jakąkolwiek zmianą), nic nie zostało zmienione. Tekst błędu trafił do sesji głównej przed drugim uruchomieniem. Poprawiona została tylko linia z identyfikatorem, logika pliku bez zmian. Drugie uruchomienie przeszło.

## Wniosek do runbooka

Miejsce, w którym wpisuje się identyfikator salonu, jest łatwe do pomylenia. W pliku produkcyjnym to linie 33 i 34, w pliku próby linie 32 i 33. Runbook powinien wskazać te linie wprost w kroku z blokiem produkcyjnym i w kroku próby, razem z ostrzeżeniem, że identyfikator trzeba wkleić z odczytu, a nie przepisywać.

## Pozostałe punkty

- Zasobnik: pliki AI 0, galeria 0, spoza_gcs 0, wersjonowanie wyłączone, miękkie usuwanie 7 dni.
- Kopie na żądanie (krok 7a, lista sesji głównej 04.12 ok. 08:28 UTC): 11, najnowsza z 2026-12-03 16:25 UTC (pre-cleanup), pozostałe z okresu 2026-11-20 do 2026-12-03 10:44. Wszystkie powstały przed czyszczeniem H-7 (03.12), a konto i salon testowy założono dopiero w H-8, który według planu H następuje po H-7. Kopie nie zawierają więc danych tego salonu (godziny utworzenia salonu nie odczytano, wiersz usunięty). Nie wymagają usunięcia z tytułu tej prośby; pre-cleanup-20261203 ma własny termin usunięcia 2027-01-02.
- Kopie automatyczne i PITR rotują po 7 dniach. Kontrola do 2027-01-03.
- Faktury: 0, kopia niepotrzebna. Kopia danych niepotrzebna.
