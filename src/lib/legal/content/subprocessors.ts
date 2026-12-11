/**
 * Treść dokumentu „Podprocesorzy” (prosty markdown, patrz `parseLegalMarkdown`).
 *
 * Znaczniki `[DO UZUPEŁNIENIA: …]` wypełnia właściciel produktu. Dopóki
 * zostają w treści, test bramki publikacji nie pozwoli włączyć flagi.
 *
 * Dwie wersje: bez płatności (obowiązuje dziś) i z płatną subskrypcją. Stronę
 * obsługuje ta, którą wybiera `PAID_TERMS_PUBLISHED`.
 */
import { PAID_TERMS_PUBLISHED } from "@/lib/legal/documents";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { type LegalTextChange, withLegalChanges } from "./variant";

/** Lista podprocesorów bez płatnej subskrypcji. */
export const SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS = `Stan na: 11.12.2026

Na tej liście są firmy, które przetwarzają dane osobowe w imieniu MyHelper, gdy świadczymy usługę. Firmy, które przetwarzają dane powierzone nam przez salony, są też w załączniku A do [umowy powierzenia przetwarzania danych](/dpa). Upstash, Inc. i Google Workspace przetwarzają wyłącznie dane, za które odpowiada MyHelper jako administrator (ochrona przed nadużyciami, poczta e-mail), dlatego nie ma ich w załączniku A. Tekst z darmowego narzędzia „opis profilu z AI” to też dane, za które odpowiada MyHelper, a nie salon.

O planowanej zmianie listy informujemy właścicieli salonów e-mailem co najmniej 14 dni wcześniej. Salon może zgłosić sprzeciw na kontakt@nordsignal.cc (umowa powierzenia, § 7).

| Firma | Gdzie przetwarza dane | Jakie dane | Po co | Podstawa przekazania poza EOG |
|---|---|---|---|---|
| Google Cloud (Google Cloud Poland sp. z o.o., Warszawa) | region europe-central2 (Warszawa, Polska) | wszystkie dane w aplikacji, w tym zdjęcia, kopie zapasowe i logi serwera | serwery, baza danych, przechowywanie plików, logi | brak przekazania |
| Google Cloud (Google Cloud Poland sp. z o.o., Warszawa), usługa Vertex AI | Unia Europejska (wiele regionów w UE) | asystent: nazwa i rodzaj salonu, liczba klientów, pracowników i usług, liczba wizyt z ostatnich 30 dni z podziałem na statusy i wskaźnikiem anulacji, przychód z zakończonych wizyt z ostatnich 30 dni, najczęściej wybierane usługi z ceną i liczbą wizyt, pierwsze imiona najaktywniejszych pracowników (z pierwszą literą nazwiska, gdy imię się powtarza) z liczbą ich wizyt, średnia ocena i liczba opinii, produkty z niskim stanem magazynu; w rozmowie o trendach także: przychód i liczba wizyt w bieżącym miesiącu ze zmianą wobec poprzedniego, liczba nowych klientów ze zmianą wobec poprzedniego miesiąca, liczba powracających i wszystkich klientów, wskaźnik anulacji i średnia ocena w bieżącym i poprzednim miesiącu, liczba wizyt w poszczególnych usługach ze zmianą wobec poprzedniego miesiąca, imię i nazwisko każdego pracownika z zakończonymi wizytami w bieżącym albo poprzednim miesiącu z jego przychodem za bieżący miesiąc i zmianą oraz wnioski z tych danych (m.in. nazwy usług oraz imię i nazwisko pracownika z najwyższym przychodem); treść rozmowy wpisanej przez personel salonu; wyszukiwanie: treść zapytania wpisanego przez personel salonu (wyniki wyszukiwania z bazy nie trafiają do modelu); opis usługi: nazwa i rodzaj salonu, nazwa, kategoria, cena i czas usługi; podpis zdjęcia: nazwa i rodzaj salonu, wykonana usługa, techniki, użyte produkty, pierwsze imię wykonawcy, opis zdjęcia z galerii, czas zabiegu i informacja, czy to para zdjęć przed/po; podsumowanie wizyty (tylko gdy salon włączył je w ustawieniach): nazwa i rodzaj salonu, nazwa, cena i czas usługi, preferencje klienta (klient opisany słowem „Klient”, bez imienia, nazwiska, danych kontaktowych i alergii), notatki z wizyty, receptury, techniki i notatki zabiegów, nazwy i ilości użytych materiałów z notatkami do materiałów, daty, usługi i notatki najwyżej pięciu ostatnich zakończonych wizyt klienta; opis profilu (darmowe narzędzie bez konta): specjalność salonu, miasto, kilka słów o salonie i wybrany ton, wpisane przez osobę bez konta. Treść rozmowy, treść zapytania, opisy zdjęć wraz z technikami i produktami, preferencje i notatki w podsumowaniu wizyty oraz tekst wpisany w opisie profilu trafiają do modelu bez filtrowania i mogą zawierać dowolne dane, w tym dotyczące zdrowia. | funkcje AI: asystent, wyszukiwanie, opis usługi, podpis zdjęcia; podsumowanie wizyty, gdy salon je włączył; opis profilu w darmowym narzędziu (dane, za które odpowiada MyHelper) | brak przekazania |
| JustSend (Digital Virgo Polska sp. z o.o., Warszawa) | Europejski Obszar Gospodarczy | numer telefonu odbiorcy i treść SMS-a | wysyłka SMS-ów | brak przekazania (przekazanie poza EOG tylko na pisemne polecenie MyHelper, którego nie wydaliśmy) |
| SMSAPI (LINK Mobility Poland sp. z o.o., Gliwice) | Polska | numer telefonu odbiorcy i treść SMS-a | zapasowa wysyłka SMS-ów: tylko wtedy, gdy wysyłka przez JustSend jest wyłączona | brak przekazania |
| Resend (Plus Five Five, Inc.) | USA | adres e-mail odbiorcy, temat i treść wiadomości (w tym link do decyzji o zdjęciu z wizyty i do wycofania tej zgody, który pokazuje to zdjęcie), a przy bonie podarunkowym także załącznik PDF z kodem bonu, imieniem osoby obdarowanej i dedykacją | e-maile z aplikacji, w tym wiadomości salonów o wolnych terminach | EU-U.S. Data Privacy Framework (decyzja Komisji (UE) 2023/1795); firma jest na oficjalnej liście programu |
| Upstash, Inc. | dane w regionie eu-central-1 (Frankfurt, Niemcy); spółka w USA | adres IP osoby sprawdzającej wolne terminy albo saldo bonu, korzystającej z opisu profilu z AI albo otwierającej link w sprawie zgody (zdjęcie z wizyty, wypisanie z wiadomości) oraz skrót (HMAC) adresu e-mail odbiorcy wiadomości o bonie, użyte jako klucze liczników | ochrona przed nadużyciami (dane, za które odpowiada MyHelper) | dostęp z USA (np. przy wsparciu technicznym) jest możliwy: standardowe klauzule umowne (decyzja Komisji (UE) 2021/914, moduł 2), włączone do umowy powierzenia z Upstash |
| Google Workspace (Google Cloud Poland sp. z o.o., Warszawa; dane przetwarza też Google LLC, USA) | centra danych Google, także poza EOG, w tym w USA | adres e-mail nadawcy, treść wiadomości i załączniki przesłane na ${SUPPORT_CONTACT}, odpowiedzi MyHelper, zgłoszenia z formularza /beta | poczta e-mail MyHelper (dane, za które odpowiada MyHelper) | EU-U.S. Data Privacy Framework (decyzja Komisji (UE) 2023/1795); firma jest na oficjalnej liście programu; dodatkowo standardowe klauzule umowne w umowie z Google |

Google może przechowywać zapytania do funkcji AI do 90 dni w Unii Europejskiej, wyłącznie w celu wykrywania nadużyć usługi, i w tym celu mogą je przejrzeć upoważnieni pracownicy Google.

**Czego nie ma na liście i dlaczego.** Nie korzystamy z narzędzi analitycznych ani reklamowych. Płatności kartą, generowanie grafik i wideo, powiadomienia push i logowanie kontem Google są wyłączone. Ich dostawcy nie dostają danych. Jeśli którąś z tych funkcji włączymy, najpierw zmienimy tę listę w trybie opisanym wyżej.

Kontakt: kontakt@nordsignal.cc
`;

/**
 * Zmiany w wersji z płatną subskrypcją: Stripe i Fakturownia (dane, za które odpowiada
 * MyHelper; poza załącznikiem A umowy powierzenia).
 */
const PAID_SUBPROCESSORS_CHANGES: readonly LegalTextChange[] = [
  [
    "dlatego nie ma ich w załączniku A.",
    "dlatego nie ma ich w załączniku A. Tak samo Stripe i Fakturownia: przetwarzają tylko dane salonu jako nabywcy planu (płatność i faktura), a nie dane powierzone przez salon.",
  ],
  [
    "\n\nGoogle może przechowywać zapytania do funkcji AI",
    "\n| Stripe (Stripe Payments Europe, Limited, Dublin, Irlandia) | Irlandia; spółka powiązana Stripe, Inc. w USA | adres e-mail konta właściciela salonu, dane karty wpisane na stronie płatności, plan, kwota i daty płatności | płatność kartą za plan salonu (dane, za które odpowiada MyHelper) | EU-U.S. Data Privacy Framework (decyzja Komisji (UE) 2023/1795); firma jest na oficjalnej liście programu |\n| Fakturownia (Fakturownia sp. z o.o., Warszawa) | Polska; podwykonawcy Fakturowni także w USA | pełna nazwa firmy, NIP i adres salonu, adres e-mail konta właściciela, pozycje i kwoty faktury | faktura VAT za plan (dane, za które odpowiada MyHelper) | u podwykonawców Fakturowni w USA: EU-U.S. Data Privacy Framework (decyzja Komisji (UE) 2023/1795) |\n\nGoogle może przechowywać zapytania do funkcji AI",
  ],
  [
    "Płatności kartą, generowanie grafik i wideo, powiadomienia push i logowanie kontem Google są wyłączone.",
    "Płatności kartą za zadatki, generowanie grafik i wideo, powiadomienia push i logowanie kontem Google są wyłączone.",
  ],
];

/** Lista podprocesorów z płatną subskrypcją. */
export const SUBPROCESSORS_CONTENT_WITH_PAYMENTS = withLegalChanges(SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS, PAID_SUBPROCESSORS_CHANGES);

/** Lista podprocesorów pokazywana na stronie. */
export const SUBPROCESSORS_CONTENT = PAID_TERMS_PUBLISHED ? SUBPROCESSORS_CONTENT_WITH_PAYMENTS : SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS;
