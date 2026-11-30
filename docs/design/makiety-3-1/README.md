# Makiety 3.1 — „Dziś” i wizytówka salonu

Zadanie 3.1 z `docs/PLAN_WEJSCIA_NA_RYNEK_2026-11.md` (Etap 3 — Wygląd). Trzy kierunki wyglądu do wyboru przed 3.3.

Otwórz `index.html` w przeglądarce: porównanie, tokeny, kontrast i podgląd każdego wariantu na telefonie (390 px) i komputerze (1280 px). Pliki są samodzielne, z zewnątrz ładują tylko fonty Google.

| Plik | Co pokazuje |
|---|---|
| `dzis-a.html`, `dzis-b.html`, `dzis-c.html` | Ekran „Dziś” w panelu właścicielki; `?stan=nowy` pokazuje nowy salon z listą 3 kroków |
| `wizytowka-a.html`, `wizytowka-b.html`, `wizytowka-c.html` | Publiczna strona salonu; `?motyw=szalwia` (terakota, szalwia, sliwka, granat, grafit) |

Żółty pasek u góry pliku to przełącznik makiety, nie część projektu (`?bez-paska=1` go ukrywa).

## Rekomendacja: A „Pracownia”

Wybieram A jako kierunek dla 3.3–3.7, z dwoma zapożyczeniami.

**Dlaczego A:**

1. **Realizuje zasadę 6.1 wprost.** Białe powierzchnie na ciepłym tle, terakota tylko dla głównej akcji, linii „teraz” i aktywnego menu, szeryf tylko w dużych liczbach i na wizytówce. B i C trzeba by naginać do tej zasady.
2. **Najtańszy w 3.3.** Terakota i ciepła paleta już są w `src/app/globals.css`. Zmienia się rola kolorów i kilka wartości, a nie cały system. B wymaga nowego akcentu i fontu, C — ciemnego motywu jako głównego i drugiego zestawu kolorów statusów.
3. **Spokojny na cały dzień pracy.** Właścicielka patrzy na „Dziś” kilkadziesiąt razy dziennie, często w jasnym salonie, na telefonie. Ciemny C męczy w jasnym świetle. Chłodny B wygląda jak program księgowy, a nie jak narzędzie salonu.
4. **Wizytówka wygląda jak salon, nie jak MyHelper.** Neutralna, ciepła baza przyjmuje każdy z 5 motywów. W C ciemne tło dominuje nad motywem, więc każdy salon wygląda podobnie.

**Zapożyczenia:**

- **Z B — panel „Twoja wizyta” z krokami 1–3 na wizytówce** (komputer) i tabela wizyt na komputerze w „Dziś”. To zgodne z 3.6 („tabele na komputerze, karty na telefonie”) i skraca drogę klientki do rezerwacji.
- **Z C — karta „Następna wizyta” z przyciskiem „Zadzwoń”** na górze „Dziś” na telefonie. To najczęstsze pytanie właścicielki między wizytami.

**Koszt tej decyzji:** A jest najmniej wyrazisty z trzech — na stronie sprzedażowej (3.8) nie wyróżni się sam wyglądem, musi to zrobić treść i prawdziwe zrzuty. Fraunces to drugi font do załadowania (tylko wizytówka i duże liczby).

## Tokeny (do 3.3)

| Token | A „Pracownia” | B „Rejestr” | C „Wieczór” |
|---|---|---|---|
| tło (`bg`) | `#F8F4EE` | `#F2F4F6` | `#17131A` |
| powierzchnia (`surface`) | `#FFFFFF` | `#FFFFFF` | `#231D27` |
| tekst (`text`) | `#2A211B` | `#141A21` | `#F5EFF3` |
| tekst drugorzędny (`muted`) | `#6B5D52` | `#55606D` | `#B9ADB6` |
| akcent (`accent`) | `#A9492A` | `#0D6B63` | `#F0B7A0` |
| tekst na akcencie | `#FFFFFF` | `#FFFFFF` | `#2A1810` |
| obramowanie (`border`) | `#E6DCD0` | `#D6DCE3` | `#3D3343` |
| akcent miękki | `#F7E8DF` | `#E0F0EE` | `#3A2A2C` |
| akcent na miękkim | `#8E3B20` | `#0A5A53` | `#F6C7B4` |

Terakota w A (`#A9492A`) jest ciemniejsza niż obecna `#C4704B`: biały tekst na `#C4704B` ma 3,64:1 i nie spełnia AA, na `#A9492A` ma 5,72:1.

**Kontrast (WCAG AA, tekst ≥ 4,5:1)** — wszystkie pary tekstowe przechodzą: tekst/tło od 14,39:1, tekst drugorzędny/tło od 5,79:1, tekst na akcencie od 5,72:1. Statusy (Potwierdzona, Czeka na zadatek, Nie przyszła, Zakończona) od 5,52:1, motywy salonu od 4,96:1. Pełna tabela w `index.html`. Obramowania (ok. 1,4:1) są dekoracyjne — nic nie jest rozpoznawalne tylko po ramce.

## Otwarte pytania (przed 3.4 i 3.7)

- **Salon bez zdjęć.** Makiety zakładają okładkę. Bez zdjęcia proponuję okładkę w kolorze motywu z monogramem, nie zdjęcie stockowe.
- **Definicja „wolnego okna”.** W makiecie: przerwa ≥ 1 h w grafiku osoby, liczona od teraz. Do ustalenia przy 3.4.
- **Asystent proponuje, właścicielka decyduje.** Karta asystenta zawsze ma dwa przyciski („Tak” / „Nie teraz”); nic nie dzieje się bez kliknięcia.
- **Stany ładowania i błędu** nie są w makiecie — szkielety ekranów wchodzą w 3.6; błąd pobrania „Dziś” to karta z tekstem i przyciskiem „Spróbuj ponownie” w miejscu listy wizyt.
- **Zdania o zadatku na wizytówce** są przykładem ustawienia salonu (zadatek BLIK na telefon właścicielki), nie stałym tekstem.
