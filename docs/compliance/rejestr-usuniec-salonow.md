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
| 1 | 232d21d5c691 | przyjęta | 2026-12-04 | Salon testowy właściciela aplikacji, nie prośba klienta. Prośba i potwierdzenie złożone osobiście 2026-12-04. SPF i DKIM: nie dotyczy (właściciel osobiście). |
| 1 | 232d21d5c691 | potwierdzona | 2026-12-04 | Potwierdzenie osobiste właściciela aplikacji. Personel poinformowany: nie dotyczy (salon testowy). |
| 1 | 232d21d5c691 | faktury | 2026-12-04 | Liczba faktur: 0. Kopia niepotrzebna. |
| 1 | 232d21d5c691 | kopia danych | 2026-12-04 | Nie dotyczy (kopia danych niepotrzebna). Brak plików na dysku do usunięcia. |
| 1 | 232d21d5c691 | próba | 2026-12-04 | czas_bloku_s: 0,5. Usunięte 21 wierszy. Największa tabela: appointments, do_usuniecia 3 + inne_przed 1711 = 1714 wierszy (próg 1 mln: spełniony). Wynik: zielony. Próba na klonie PITR z chwili 2026-12-04T07:15:00Z. Zapis: docs/drills/2026-12-04-proba-usuniecia-jednego-salonu.md. |
| 1 | 232d21d5c691 | klon usunięty | 2026-12-04 | only_prod=yes, clone_backups_after=0 |
| 1 | 232d21d5c691 | blok | 2026-12-04 | Uruchomiony ok. 08:12 UTC, wynik zielony. Plik z main w commicie d0ff08c0 (#670). Czas 0,4 s, usunięte 21 wierszy, raport zgodny z próbą w 50 tabelach. Podsumowanie: konta_kandydaci 1, konta_do_usuniecia 1, konta_zachowane 0, usuniete_razem 21, zanonimizowane 0, salon_zachowany_bez_danych 0, zachowane_platnosci_subskrypcji 0, po_* 0, po_salon_demo 1. Płatności abonamentu: 0, usunąć po: nie dotyczy. Pierwsze uruchomienie: odmowa (błędnie wpisany id), nic nie zmieniono. |
| 1 | 232d21d5c691 | pliki | 2026-12-04 | Wersjonowanie zasobnika: wyłączone. Pliki AI: 0. galeria: 0. spoza_gcs: 0. Miękkie usuwanie: 7 dni. ls_exit=0, ai=0, rm_exit=pominięte (brak plików). Data trwałego usunięcia: nie dotyczy (0 plików). |
| 1 | 232d21d5c691 | kopie na żądanie | 2026-12-04 | Kopie na żądanie sprzed bloku: 11; danych salonu nie zawierają (wszystkie sprzed założenia salonu w H-8); nie wymagają usunięcia z tytułu tej prośby; pre-cleanup-20261203 ma własny termin usunięcia 2027-01-02. Kopie automatyczne i PITR rotują po 7 dniach. Kontrola do 2027-01-03 (blok + 30 dni). |
