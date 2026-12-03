# Rejestr usunięć salonów

Dowód wykonania próśb salonów o usunięcie danych (regulamin pkt 6.4 i 6.6, umowa powierzenia
§ 12, RODO art. 5 ust. 2: rozliczalność). Procedura: `docs/runbook-usuniecie-jednego-salonu.md`.

## Zasady

- **Tylko dopisywanie.** Każde zdarzenie to nowy wiersz na końcu tabeli, dodany przez PR.
  Wierszy nie poprawiamy ani nie usuwamy; pomyłkę prostuje nowy wiersz ze zdarzeniem
  `korekta`, który wskazuje numer prośby i poprawioną wartość. Historia gita jest dowodem,
  że wpisy nie były zmieniane.
- **Bez danych osobowych.** Bez nazwy salonu, id salonu i kont, adresów e-mail, telefonów,
  imion i treści wiadomości. Salon wskazuje tylko `skrót`: pierwsze 12 znaków
  szesnastkowych SHA-256 z id salonu, liczone w odczycie z kroku 2 runbooka
  (`skrot_rejestru`). Uzasadnienie skrótu: runbook, krok 2.
- **Bez identyfikatorów chmury.** Bez nazw projektu, instancji, zasobnika i id kopii.
- Prośba jest zamknięta dopiero zdarzeniem `zamknięta`, po usunięciu ostatniej kopii na
  żądanie sprzed bloku (najpóźniej blok + 30 dni). Pole „usunąć po” (płatności abonamentu,
  31.12.R+6) przegląda co roku w styczniu właściciel zadania (Ethan).

## Zdarzenia i wartości

| Zdarzenie | Wartości w kolumnie „Wartości” |
|---|---|
| `przyjęta` | data otrzymania prośby, SPF i DKIM prośby (pass albo inny wynik) |
| `potwierdzona` | data odpowiedzi z adresu konta, „personel poinformowany: tak” |
| `faktury` | liczba faktur; data wysyłki kopii albo data pisemnej rezygnacji |
| `kopia danych` | data wysyłki albo „nie dotyczy”; liczba wierszy na plik; data usunięcia plików z dysku |
| `próba` | data, `czas_bloku_s`, największa tabela (liczba wierszy), wynik zielony |
| `klon usunięty` | data, `only_prod`, `clone_backups_after` |
| `blok` | data, sha `main` pliku, liczby z `delete_salon_summary`, „usunąć po” (31.12.R+6 albo „nie dotyczy”) |
| `pliki` | wersjonowanie zasobnika, `ls_exit`, `ai`, `galeria`, `spoza_gcs`, `rm_exit`, data trwałego usunięcia |
| `kopie na żądanie` | liczba kopii sprzed bloku, termin usunięcia (blok + 30 dni) |
| `odpowiedź` | data wysyłki odpowiedzi do salonu |
| `kopie usunięte` | data, potwierdzenie listą kopii |
| `zamknięta` | data |
| `korekta` | numer prośby, poprawiana wartość |

## Wpisy

| Nr prośby | Skrót | Zdarzenie | Data | Wartości |
|---|---|---|---|---|
