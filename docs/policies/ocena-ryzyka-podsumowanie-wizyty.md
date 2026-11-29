# Ocena ryzyka: podsumowanie wizyty (art. 35 RODO)

Wersja: 2026-11-29 · Przegląd: przy każdej zmianie modelu, lokalizacji przetwarzania, zakresu danych funkcji albo warunków Google; nie rzadziej niż co kwartał (najbliższy: 2027-02-28).
Rola MyHelper: podmiot przetwarzający. Dokument wspiera ocenę, którą przeprowadza salon jako administrator (art. 28 ust. 3 lit. f RODO).

## Opis
Funkcja tworzy dla personelu salonu podsumowanie zakończonej wizyty: kluczowe punkty, propozycje produktów i termin następnej wizyty. Działa tylko w salonie, którego właściciel ją włączył; domyślnie jest wyłączona. Model: Gemini w usłudze Google Cloud Vertex AI, przetwarzanie w Unii Europejskiej.

## Dane
Nazwa i rodzaj salonu; nazwa, cena i czas usługi; preferencje klienta; notatki z wizyty; receptury, techniki i notatki zabiegów; nazwy i ilości materiałów z notatkami; daty, usługi i notatki najwyżej pięciu ostatnich zakończonych wizyt. Klient jest opisany słowem „Klient”; imię, nazwisko, dane kontaktowe i pole alergii nie są wysyłane. Notatki są tekstem wolnym i mogą zawierać informacje o zdrowiu (np. stan skóry, reakcja na zabieg), choć umowa powierzenia przeznacza na nie wyłącznie pole zgody w kartotece.

## Podstawa i konieczność
Podstawę przetwarzania ma salon (art. 6; dla informacji o zdrowiu wyłącznie wyraźna zgoda klienta, art. 9 ust. 2 lit. a). Funkcja jest pomocnicza: salon może prowadzić dokumentację wizyty bez niej. Zakres danych ogranicza się do pól potrzebnych do podsumowania zabiegu; pola kartoteki z danymi identyfikującymi klienta (imię, nazwisko, kontakt, alergie) są wycięte; notatki są tekstem wolnym i mogą nadal zawierać takie dane, jeśli personel je wpisze.

## Ryzyka dla osób
| Ryzyko | Prawdopodobieństwo | Skutek | Ocena |
|---|---|---|---|
| Informacje o zdrowiu z notatek trafiają do dostawcy AI | średnie (notatki zabiegów bywają opisem stanu skóry) | wysoki (dane szczególnej kategorii) | wysokie przed środkami |
| Przechowywanie zapytań przez Google do 90 dni i możliwy przegląd przez upoważnionych pracowników Google (wykrywanie nadużyć; zwolnienie niedostępne dla naszego rodzaju umowy) | pewne dla każdego zapytania | średni (dane w UE, objęte umową powierzenia Google, bez trenowania modeli) | średnie |
| Powiązanie podsumowania z klientem | pewne po stronie salonu | średni | niskie poza salonem: Google nie dostaje imienia, nazwiska ani kontaktu z kartoteki; notatki mogą je zawierać, jeśli personel je wpisze |
| Ujawnienie danych innemu salonowi | niskie | wysoki | niskie: odczyt danych w ramach jednego salonu z polityką RLS |
| Funkcja włączona bez wiedzy właściciela | niskie | średni | niskie: włącza wyłącznie właściciel, po ostrzeżeniu, z zapisem decyzji |

## Środki
1. Domyślnie wyłączona; włącza tylko właściciel salonu po przeczytaniu ostrzeżenia i zaznaczeniu potwierdzenia; zapis: kto, kiedy, wersja ostrzeżenia, historia zmian.
2. Zmiana treści ostrzeżenia albo zakresu danych wyłącza funkcję do ponownego potwierdzenia.
3. Bramka w serwerze: bez włączonej opcji funkcja nie czyta notatek i nie wysyła zapytania; wyłączenie działa od następnego użycia.
4. Pseudonimizacja klienta, pilnowana testem.
5. Przetwarzanie i przechowywanie w UE (lokalizacja `eu`, warunki Google „AI/ML Data Location”); pamięć podręczna Google wyłączona; brak trenowania modeli na danych; umowa powierzenia Google obejmuje usługę.
6. Instrukcja modelu: bez diagnoz i porad medycznych.
7. Treść notatek i odpowiedzi modelu nie trafia do logów aplikacji.
8. Stała informacja przy przycisku generowania; obowiązek salonu w umowie powierzenia: informacje o zdrowiu tylko w polu zgody.

## Ryzyko szczątkowe i decyzja
Po środkach ryzyko jest średnie. Głównym źródłem jest przechowywanie zapytań przez Google do 90 dni z możliwym przeglądem przez ludzi, w połączeniu z informacjami o zdrowiu wpisanymi do notatek wbrew umowie. Ryzyko jest akceptowalne dla funkcji opcjonalnej, włączanej świadomie przez administratora. Konsultacja z organem nadzorczym (art. 36) nie jest potrzebna. Ocenę zmieniamy, gdy: Google zwolni nasze konto z przechowywania zapytań (ryzyko spada), zmieni się model lub zakres danych, albo pojawi się zgłoszenie od klienta salonu dotyczące tej funkcji.
