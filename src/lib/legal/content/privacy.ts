/**
 * Treść dokumentu „Polityka prywatności” (prosty markdown, patrz `parseLegalMarkdown`).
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

/** Polityka prywatności bez płatnej subskrypcji. */
export const PRIVACY_CONTENT_WITHOUT_PAYMENTS = `Wersja: 11.12.2026 · obowiązuje od: 11.12.2026

## 1. Kto odpowiada za Twoje dane

MyHelper to aplikacja do rezerwacji wizyt i prowadzenia salonu usługowego. Twoje dane trafiają do nas w dwóch rolach. Od roli zależy, kto za nie odpowiada.

**a) Sami decydujemy o danych (jesteśmy administratorem):**
- konta w aplikacji: właściciele salonów, pracownicy salonów i klienci z kontem w portalu klienta;
- konto salonu i jego okres próbny;
- numer BLIK właściciela salonu do zadatków, zapisany w ustawieniach. Osobom rezerwującym pokażemy go dopiero po włączeniu zadatków, które są obecnie niedostępne (pkt 2, „Numer BLIK do zadatków”);
- osobny numer BLIK właściciela salonu do wpłat za bony podarunkowe, zapisany w ustawieniach bonów. Osobom zamawiającym bon pokazujemy go od chwili zapisania (pkt 2, „Numer BLIK do bonów”);
- dane salonu publikowane na liście salonów;
- tekst wpisany w darmowym narzędziu „opis profilu z AI” (pkt 2, „Darmowe narzędzia bez konta”);
- dane techniczne: pliki cookie, logi serwera, adres IP używany do ochrony przed nadużyciami i ślad operacji na zdjęciach z wizyt (pkt 2, „Dane techniczne”).

Administrator: AMD Dariusz Gradzik, ul. T. Kościuszki 19, 72-200 Nowogard, NIP 8561293713, REGON 811103360, e-mail: **kontakt@nordsignal.cc**.

**b) Przetwarzamy dane w imieniu salonu.** Gdy umawiasz wizytę albo salon prowadzi Twoją kartotekę, za Twoje dane odpowiada **ten salon**. MyHelper przechowuje je i przetwarza tylko na polecenie salonu, na podstawie [umowy powierzenia przetwarzania danych](/dpa). Salon akceptuje tę umowę przy zakładaniu salonu, a jej nową wersję w panelu. Dotyczy to:
- kartoteki klienta,
- wizyt, także rezerwacji gościa bez konta,
- historii powiadomień SMS, także wysłanych wcześniej SMS-ów z numerem BLIK właściciela (nowe SMS-y go nie zawierają),
- listy oczekujących,
- zgód marketingowych zapisanych przez salon,
- zdjęć z wizyt i zgód na ich zachowanie i pokazanie,
- zgód na wiadomości o wolnych terminach i wiadomości wysłanych na ich podstawie,
- opinii o wizytach i odpowiedzi salonu,
- zamówień bonów podarunkowych (dane osoby kupującej i osoby obdarowanej),
- danych pracowników wpisanych przez salon.

W sprawie tych danych (dostęp, poprawienie, usunięcie) najlepiej napisz do salonu. Jeśli napiszesz do nas, przekażemy prośbę salonowi bez zbędnej zwłoki.

## 2. Jakie dane przetwarzamy

### Konto w aplikacji (odpowiada MyHelper)
- imię i nazwisko, adres e-mail, numer telefonu (jeśli go podasz), rola w aplikacji;
- hasło: **nie przechowujemy go.** Zapisujemy tylko jego skrót (hash), z którego nie da się odtworzyć hasła;
- dane sesji: czas logowania, adres IP i informacja o przeglądarce. Sesja wygasa po 15 minutach bezczynności;
- dane salonu: nazwa, branża, telefon i adres, które właściciel podaje przy zakładaniu salonu. Nazwa, branża i telefon są wymagane, bez nich salonu nie da się założyć. Adres jest dobrowolny: salon bez lokalu go nie podaje. Te dane, a także e-mail salonu, można później zmienić albo uzupełnić w ustawieniach. Telefon, adres i e-mail salonu są widoczne publicznie na wizytówce salonu i na liście salonów, bo na tym polega usługa zamówiona przez salon;
- zapis akceptacji regulaminu i umowy powierzenia przy zakładaniu salonu oraz akceptacji nowej wersji umowy powierzenia w panelu, na ekranie importu klientów (wersja dokumentu, data i konto, które go zaakceptowało);
- przy zakładaniu salonu, jeśli właściciel zaznaczy zgodę na e-maile od MyHelper: zapis zgody (konto, salon, wersja treści zgody, data udzielenia i wycofania). Zgoda jest dobrowolna, bez niej salon zakłada się tak samo;
- źródło rejestracji salonu: oznaczenia z linku, z którego właściciel wszedł do rejestracji (np. kod polecenia albo partnera, nazwa kampanii, darmowe narzędzie, z którego właściciel przeszedł do rejestracji), albo kod polecenia wpisany ręcznie. Te oznaczenia nie zawierają danych osobowych.

Logowanie kontem Google jest dziś wyłączone. Konto zakładasz adresem e-mail i hasłem.

Bez imienia i nazwiska, adresu e-mail i hasła nie założysz konta. Numer telefonu w koncie jest dobrowolny.

### Numer BLIK do zadatków (odpowiada MyHelper)
**Zadatki są obecnie niedostępne** ([Regulamin](/terms), pkt 8.2). Właściciel może zapisać numer w ustawieniach, ale dopóki zadatki nie działają, nie pokazujemy go nikomu i nie wysyłamy go w SMS-ach. Opis niżej dotyczy czasu po włączeniu zadatków. Zadatki włączymy tylko zmianą regulaminu i tej polityki.

Właściciel salonu może podać numer telefonu, na który klienci wpłacają zadatek BLIK-iem. Numer zapisujemy dopiero wtedy, gdy właściciel potwierdzi, że rozumie zasady jego pokazywania i chce włączyć wpłaty BLIK. Zapisujemy datę i wersję tego potwierdzenia. Zalecamy numer służbowy, nie prywatny. Gdy numer jest zapisany:
- **pokazujemy go każdej osobie, która zarezerwuje w tym salonie wizytę z zadatkiem, także gościowi bez konta.** Nie sprawdzamy, kim jest ta osoba;
- numer pojawia się na ekranie po rezerwacji. SMS z danymi wpłaty, który wysyłamy osobie rezerwującej, nie zawiera numeru: odsyła do numeru z ekranu rezerwacji.

Właściciel może usunąć numer w ustawieniach. Od tej chwili numer nie trafia do nowych rezerwacji. Zostaje jednak w SMS-ach wysłanych wcześniej, które go zawierały, i w historii powiadomień salonu.

Pieniądze z zadatku płyną bezpośrednio na telefon właściciela, poza MyHelper. MyHelper nie widzi tych płatności i nie bierze w nich udziału. Wpłatę oznacza w aplikacji salon.

Podanie numeru jest dobrowolne. Bez niego salon nie przyjmie zadatku BLIK przez MyHelper.

### Numer BLIK do bonów (odpowiada MyHelper)
Właściciel salonu, który sprzedaje bony podarunkowe online, podaje w ustawieniach bonów numer telefonu, na który kupujący wpłacają za bon BLIK-iem. To osobny numer, niezależny od numeru do zadatków. Numer zapisujemy dopiero wtedy, gdy właściciel potwierdzi, że rozumie zasady jego pokazywania i chce przyjmować na ten numer wpłaty za bony. Zapisujemy datę i wersję tego potwierdzenia. Zalecamy numer służbowy, nie prywatny. Gdy numer jest zapisany:
- **pokazujemy go każdej osobie, która złoży w tym salonie zamówienie bonu, także bez konta.** Nie sprawdzamy, kim jest ta osoba;
- numer pojawia się na ekranie po złożeniu zamówienia i w e-mailu z potwierdzeniem zamówienia, który wysyłamy osobie zamawiającej.

Właściciel może usunąć numer w ustawieniach bonów. Od tej chwili numer nie trafia do nowych zamówień, a sprzedaż bonów online w tym salonie się zatrzymuje. Numeru nie usuniemy z e-maili już wysłanych: zostaje w skrzynkach osób, które je dostały.

Pieniądze za bon płyną bezpośrednio na telefon właściciela, poza MyHelper. MyHelper nie widzi tych płatności i nie bierze w nich udziału. Wpłatę oznacza w aplikacji salon.

Podanie numeru jest dobrowolne. Bez niego salon nie sprzeda bonów online przez MyHelper.

### Darmowe narzędzia bez konta (odpowiada MyHelper)
Generator cennika i kalkulator pustych terminów liczą wszystko w Twojej przeglądarce. Wpisanych danych nie wysyłamy do nas i nie zapisujemy. Wyjątek: gdy w generatorze cennika klikniesz „Zrób z tego stronę rezerwacji”, zapisujemy usługi z cennika (nazwa, cena, czas trwania) w pamięci tej przeglądarki (pkt 8), żeby po rejestracji przenieść je do kreatora salonu.

W narzędziu „opis profilu z AI” specjalność salonu, miasto, kilka słów o salonie i wybrany ton wysyłamy do modelu Gemini w usłudze Google Cloud Vertex AI. Model przetwarza je w Unii Europejskiej i przygotowuje propozycje opisu. Wpisanego tekstu ani propozycji nie zapisujemy w bazie ani w logach aplikacji. Google nie używa ich do trenowania modeli, ale może przechowywać zapytanie do 90 dni w Unii Europejskiej, wyłącznie w celu wykrywania nadużyć usługi (jak w punkcie „Funkcje AI”). Nie wpisuj danych klientów ani numerów telefonów. Specjalność i ton są potrzebne do przygotowania propozycji. Miasto i kilka słów o salonie są dobrowolne.

Adres IP osoby, która korzysta z opisu profilu, służy jako klucz licznika: z jednego połączenia można przygotować najwyżej 3 zestawy propozycji na dobę.

Link do rejestracji na stronie narzędzia zawiera oznaczenie narzędzia (np. \`narzedzie-cennik\`). Zapisujemy je dopiero wtedy, gdy założysz salon, jako źródło rejestracji (wyżej, „Konto w aplikacji”).

### Rezerwacja wizyty (odpowiada salon)
- imię i nazwisko, numer telefonu, adres e-mail (u gościa opcjonalnie), uwagi do wizyty;
- termin, usługa, pracownik, status wizyty, a po włączeniu zadatków (obecnie niedostępne) także kwota zadatku i informacja, czy salon oznaczył go jako wpłacony;
- historia SMS-ów wysłanych w związku z wizytą: treść (z imieniem i danymi wizyty), status i czas wysyłki.

Rezerwacja gościa bez konta **nie zakłada kartoteki klienta.** Dane gościa są zapisane tylko przy wizycie i w treści wysłanych SMS-ów. Do kartoteki trafiasz dopiero, gdy salon sam Cię do niej doda.

Bez imienia i numeru telefonu gość nie zarezerwuje wizyty. Na ten numer idzie potwierdzenie. Dane wpłaty zadatku będą tam trafiać dopiero po włączeniu zadatków (obecnie niedostępne).

### Bon podarunkowy (odpowiada salon)
Bon sprzedaje salon, online albo na miejscu w salonie, i to salon odpowiada za dane z zamówienia. Przy zamówieniu online link do informacji salonu o przetwarzaniu danych jest w formularzu zamówienia i w e-mailu z potwierdzeniem. Przy bonie zapisujemy:
- imię i nazwisko oraz adres e-mail osoby kupującej (przy sprzedaży w salonie tylko te, które podasz);
- zamówiony bon (nazwa, wartość), czas zamówienia, stan wpłaty, datę ważności i historię zmian bonu. Kodu bonu nie przechowujemy, zapisujemy tylko jego skrót;
- imię osoby obdarowanej i dedykację, jeśli kupujący je poda. Trafiają tylko na bon w PDF.

Na adres e-mail kupującego wysyłamy potwierdzenie zamówienia z danymi do wpłaty, bon w PDF po potwierdzeniu wpłaty przez salon albo informację o wygaśnięciu zamówienia, gdy salon nie potwierdzi wpłaty w ciągu 72 godzin. Bez imienia i nazwiska oraz adresu e-mail nie złożysz zamówienia online.

Przy sprzedaży w salonie podanie imienia i nazwiska oraz adresu e-mail jest dobrowolne. Jeśli ich nie podasz, przy bonie zapisujemy zamiast nich „Sprzedaż w salonie” i adres e-mail salonu. Jeśli podasz adres e-mail i poprosisz o wysyłkę, wyślemy na niego bon w PDF z linkiem do informacji salonu o przetwarzaniu danych, jeśli salon ją udostępnił. W przeciwnym razie salon dostaje bon w PDF do wydruku.

### Kartoteka klienta (odpowiada salon)
- dane kontaktowe, notatki, preferencje, data urodzin, ulubiony pracownik, ustawienia zadatku;
- **informacje o zdrowiu (np. alergie).** Salon może je zapisać tylko za Twoją wyraźną zgodą. Kartoteka ma pole na tę zgodę. Informacji o zdrowiu i notatek nie zapisujemy w szkicach formularzy w przeglądarce (pkt 8);
- zgody marketingowe (e-mail, SMS, telefon) z datą udzielenia, które zapisuje salon.

### Lista oczekujących (odpowiada salon)
Gdy jako klient z kontem zapiszesz się na listę oczekujących w salonie, w którym nie masz jeszcze kartoteki, **aplikacja sama zakłada Ci kartotekę w tym salonie.** Trafiają do niej imię i nazwisko, adres e-mail i telefon z Twojego konta. Od tej chwili salon widzi Cię wśród swoich klientów.

### Opinie (odpowiada salon)
Opinię o wizycie może wystawić tylko zalogowany klient, który zarezerwował tę wizytę ze swojego konta. Może to zrobić dopiero wtedy, gdy salon oznaczy wizytę jako zrealizowaną. Do jednej wizyty można wystawić jedną opinię. Opinia zawiera ocenę od 1 do 5 i może zawierać komentarz. Jest przypisana do salonu i do pracownika z tej wizyty.

Opinia jest publiczna dopiero po akceptacji przez salon. **Publicznie widać ją z Twoim imieniem i pierwszą literą nazwiska.** Salon może na opinię odpowiedzieć.

### Zdjęcia z wizyt (odpowiada salon)
Salon może zrobić w aplikacji zdjęcie pracy po wizycie, np. fryzury albo paznokci. Zdjęcie jest przypięte do Twojej karty klienta i do wizyty. Przed zapisem usuwamy z niego metadane, np. położenie i model telefonu. Do Twojej decyzji zdjęcie widzi tylko personel salonu.

Na adres e-mail z Twojej karty salon wysyła link, w którym decydujesz o trzech osobnych zgodach: zachowanie zdjęcia w karcie przez 30 dni, pokazanie go na profilach salonu w mediach społecznościowych oraz w galerii salonu w MyHelper, którą może obejrzeć każdy w internecie. Bez zgody na zachowanie w karcie usuwamy zdjęcie od razu po Twojej decyzji, a bez żadnej decyzji po 30 dniach. Zgodę wycofasz linkiem, który dostaniesz po decyzji, albo w salonie. Wycofanie usuwa zdjęcie od razu, razem z kopią w galerii.

Przy decyzji zapisujemy, którego zdjęcia dotyczy (identyfikator i skrót pliku, bez samego zdjęcia), wersję treści zgody, daty, skrót adresu e-mail, na który poszedł link, oraz konto osoby z personelu, która wysłała prośbę. Funkcja nie służy do zdjęć, które pokazują stan zdrowia.

### Wiadomości o wolnych terminach (odpowiada salon)
Salon może wysyłać informację o wolnym terminie w tym salonie (dziś e-mailem) tylko klientom, którzy się na to zgodzili. Zgodę zaznaczasz przy rezerwacji albo prosisz o jej zapis w salonie. Zapisujemy wersję treści zgody, kanał, datę udzielenia i wycofania, sposób udzielenia oraz skrót kontaktu, na który zgoda pozwala pisać. Przy każdej wysłanej wiadomości zapisujemy, kto i kiedy ją wysłał, wersję treści i zgodę, na podstawie której poszła. Każda wiadomość ma link wypisania, który działa bez logowania.

### Funkcje AI (odpowiada salon)
Asystent AI, pomocniki AI (wyszukiwanie, opis usługi, podpis zdjęcia) i podsumowanie wizyty, jeśli salon je włączył, korzystają z modelu Gemini w usłudze Google Cloud Vertex AI. Do modelu trafiają tylko dane potrzebne do funkcji, której użył personel salonu. Listę danych dla każdej funkcji podajemy w [wykazie podprocesorów](/podprocesorzy). Zapytania i odpowiedzi są przetwarzane w Unii Europejskiej. Google nie używa ich do trenowania ani dostrajania modeli. Wyłączyliśmy przechowywanie zapytań w pamięci podręcznej Google.

Google może przechowywać zapytania do 90 dni w Unii Europejskiej, wyłącznie w celu wykrywania nadużyć usługi. W tym celu mogą je przejrzeć upoważnieni pracownicy Google.

Podsumowanie wizyty jest domyślnie wyłączone i włącza je salon. Jeśli salon je włączył, do modelu trafiają notatki z Twojej wizyty i zabiegów, preferencje oraz notatki z najwyżej pięciu ostatnich zakończonych wizyt, bez Twojego imienia, nazwiska, danych kontaktowych i informacji o alergiach zapisanych w Twojej kartotece. Te dane też mogą być przechowywane przez Google do 90 dni w celu wykrywania nadużyć. Salon nie powinien zapisywać w notatkach informacji o Twoim zdrowiu. Pytania o to kieruj do salonu.

Odpowiedź AI jest propozycją. Personel salonu sprawdza ją przed użyciem.

### Dane techniczne (odpowiada MyHelper)
- adres IP osoby, która sprawdza wolne terminy, rezerwuje wizytę albo sprawdza saldo bonu podarunkowego na stronie rezerwacji, a po włączeniu zadatków (obecnie niedostępne) także numer telefonu gościa (porównywany po ostatnich 9 cyfrach). Służą jako klucze liczników, które chronią salony przed nadużyciami;
- kod bonu podarunkowego wpisany przy sprawdzaniu salda: służy tylko do odszukania bonu w salonie i pokazania salda, ważności i stanu bonu. Wpisanego kodu nie zapisujemy i nie umieszczamy w logach, a wynik nie zawiera imienia osoby obdarowanej ani danych kupującego;
- adres e-mail, na który wysyłamy wiadomość o bonie podarunkowym: do licznika, który ogranicza liczbę takich wiadomości na jeden adres, trafia tylko jego skrót kryptograficzny (HMAC), nie sam adres;
- logi serwera: adres IP, czas, adres strony, kod odpowiedzi i informacja o przeglądarce;
- przebieg zakładania salonu: które kroki kreatora właściciel ukończył albo pominął, czy skopiował lub udostępnił link do rezerwacji, kiedy salon dostał pierwszą rezerwację online. Zapisujemy to przy salonie, bez e-maila, imienia, telefonu, adresu IP i treści wpisanej w formularze;
- adres IP osoby, która otwiera link w sprawie zgody (decyzja o zdjęciu z wizyty, wycofanie tej zgody, wypisanie z wiadomości o wolnych terminach, potwierdzenie zgody): służy jako klucz licznika, który chroni te strony przed nadużyciami;
- ślad operacji na zdjęciach z wizyt: rodzaj operacji, salon, identyfikator zdjęcia, konto osoby z personelu, czas, wersja oświadczenia personelu, a przy wysłaniu prośby o zgodę skrót kryptograficzny (HMAC) adresu e-mail odbiorcy, nie sam adres. Bez zdjęcia i bez danych wprost identyfikujących klienta.

## 3. Po co przetwarzamy dane i na jakiej podstawie

| Cel | Podstawa (RODO) | Kto decyduje |
|---|---|---|
| Założenie i prowadzenie konta, logowanie, potwierdzenie adresu e-mail, reset hasła | art. 6 ust. 1 lit. b (umowa o korzystanie z aplikacji) | MyHelper |
| Prowadzenie konta salonu, w tym okresu próbnego | art. 6 ust. 1 lit. b (umowa) | MyHelper |
| Zapis akceptacji regulaminu i umowy powierzenia | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: dowód zawarcia umowy) | MyHelper |
| E-maile od MyHelper do właściciela salonu z poradami, nowościami i ofertami dotyczącymi MyHelper oraz zapis tej zgody | art. 6 ust. 1 lit. a (zgoda właściciela; zapis zgody: art. 6 ust. 1 lit. c, obowiązek wykazania zgody, art. 7 ust. 1 RODO) | MyHelper |
| Pomiar, skąd trafiają do nas nowe salony, i rozliczenie partnerów (źródło rejestracji) | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: pomiar skuteczności kanałów i rozliczenie partnerów) | MyHelper |
| Pomiar przebiegu zakładania salonu, żeby ulepszać kreator | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: ulepszanie usługi) | MyHelper |
| Przygotowanie propozycji w darmowym narzędziu „opis profilu z AI” | art. 6 ust. 1 lit. b (umowa o korzystanie z narzędzia) | MyHelper |
| Publikacja danych kontaktowych salonu na liście salonów | art. 6 ust. 1 lit. b (usługa zamówiona przez salon) | MyHelper |
| Pokazanie numeru BLIK do zadatków osobom rezerwującym (na ekranie po rezerwacji), po włączeniu zadatków (obecnie niedostępne) | art. 6 ust. 1 lit. b (funkcja usługi, którą właściciel sam włącza) | MyHelper |
| Pokazanie numeru BLIK do bonów osobom zamawiającym bon (na ekranie po zamówieniu i w e-mailu z potwierdzeniem zamówienia) | art. 6 ust. 1 lit. b (funkcja usługi, którą właściciel sam włącza) | MyHelper |
| Ochrona przed nadużyciami (limity żądań, prób logowania, sprawdzeń salda bonu, e-maili o bonach na jeden adres i zapytań do opisu profilu z AI, otwarć linków w sprawie zgód, a po włączeniu zadatków także rezerwacji z zadatkiem), logi serwera | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: bezpieczeństwo usługi i ochrona salonów przed fałszywymi rezerwacjami) | MyHelper |
| Obsługa reklamacji, zgłoszeń treści i żądań dotyczących danych | art. 6 ust. 1 lit. c (obowiązki z prawa konsumenckiego, aktu o usługach cyfrowych i RODO) | MyHelper |
| Ustalenie, dochodzenie i obrona roszczeń | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: ochrona przed roszczeniami) | MyHelper |
| Ślad operacji na zdjęciach z wizyt (kto z personelu i kiedy dodał, obejrzał, udostępnił albo usunął zdjęcie albo wysłał prośbę o zgodę) | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: rozliczalność dostępu do wizerunku, bezpieczeństwo i obrona przed roszczeniami) | MyHelper |
| Rezerwacja wizyty, SMS z potwierdzeniem (z danymi wpłaty dopiero po włączeniu zadatków) | określa salon (zwykle art. 6 ust. 1 lit. b, umowa o usługę salonu) | salon |
| Kartoteka klienta | określa salon (zwykle art. 6 ust. 1 lit. b lub f) | salon |
| Informacje o zdrowiu w kartotece | art. 9 ust. 2 lit. a (wyraźna zgoda klienta odebrana przez salon) | salon |
| Lista oczekujących | art. 6 ust. 1 lit. b, na prośbę klienta | salon |
| Opinie i ich moderacja | określa salon | salon |
| Zamówienie bonu podarunkowego i e-maile do kupującego (potwierdzenie, bon w PDF, wygaśnięcie zamówienia) | określa salon (zwykle art. 6 ust. 1 lit. b, umowa sprzedaży bonu) | salon |
| Zdjęcie z wizyty do decyzji klienta (najdłużej 30 dni) | określa salon (zwykle art. 6 ust. 1 lit. f: zapytanie klienta o zgodę) | salon |
| Zachowanie zdjęcia w karcie i pokazanie go w galerii salonu i w mediach społecznościowych | art. 6 ust. 1 lit. a (zgoda klienta) | salon |
| Wiadomości o wolnych terminach | art. 6 ust. 1 lit. a (zgoda klienta) i art. 398 Prawa komunikacji elektronicznej | salon |
| Zapis zgód i wysłanych wiadomości | art. 6 ust. 1 lit. c (wykazanie zgody, art. 7 ust. 1 RODO) i lit. f (obrona przed roszczeniami) | salon |

**Decyzje automatyczne.** Nie podejmujemy wobec Ciebie decyzji opartych wyłącznie na zautomatyzowanym przetwarzaniu, które wywołują skutki prawne albo podobnie istotnie na Ciebie wpływają (art. 22 RODO). Aplikacja stosuje proste limity bezpieczeństwa: ogranicza liczbę żądań i prób logowania w krótkim czasie. Po włączeniu zadatków (obecnie niedostępne) dojdzie limit rezerwacji z zadatkiem. Aplikacja będzie wtedy ograniczać liczbę niewpłaconych rezerwacji z zadatkiem z jednego numeru telefonu albo konta w salonie w ciągu doby oraz łączną liczbę takich rezerwacji w salonie w ciągu doby. Po przekroczeniu limitu nowej rezerwacji z zadatkiem nie będzie się dało złożyć do końca doby. Będzie można wtedy skontaktować się z salonem bezpośrednio.

**Marketing.** Właścicielowi salonu MyHelper wysyła e-maile z poradami, nowościami i ofertami dotyczącymi MyHelper tylko wtedy, gdy przy zakładaniu salonu zaznaczył na to zgodę. MyHelper nie wysyła klientom salonów własnych wiadomości marketingowych. Na polecenie salonu wysyłamy w jego imieniu wiadomości o wolnych terminach, tylko do klientów, którzy wyrazili na nie zgodę (pkt 2, „Wiadomości o wolnych terminach”). Newslettery, życzenia urodzinowe i wiadomości „Tęsknimy” są w aplikacji wyłączone. Zgody marketingowe zapisane w kartotece klienta nie uruchamiają żadnej wysyłki.

## 4. Komu przekazujemy dane

Pełna, aktualna lista dostawców, którzy przetwarzają dane w naszym imieniu, jest na stronie [Podprocesorzy](/podprocesorzy).

| Odbiorca | Gdzie przetwarza dane | Co dostaje | Po co |
|---|---|---|---|
| Google Cloud (Google Cloud Poland sp. z o.o., Warszawa) | region europe-central2 (Warszawa, Polska) | wszystkie dane w aplikacji, w tym wgrane zdjęcia, oraz logi serwera | serwery, baza danych, przechowywanie plików, logi |
| Google Cloud (Google Cloud Poland sp. z o.o., Warszawa), usługa Vertex AI | Unia Europejska (wiele regionów w UE) | dane potrzebne do funkcji AI, której użył personel salonu (lista w wykazie podprocesorów); tekst wpisany w darmowym narzędziu „opis profilu z AI” | funkcje AI: asystent, wyszukiwanie, opis usługi, podpis zdjęcia; podsumowanie wizyty, gdy salon je włączył; opis profilu w darmowym narzędziu |
| JustSend (Digital Virgo Polska sp. z o.o., Warszawa) | Europejski Obszar Gospodarczy | numer telefonu odbiorcy i treść SMS-a | wysyłka SMS-ów |
| SMSAPI (LINK Mobility Poland sp. z o.o., Gliwice) | Polska | numer telefonu odbiorcy i treść SMS-a | zapasowa wysyłka SMS-ów: tylko wtedy, gdy wysyłka przez JustSend jest wyłączona |
| Resend (Plus Five Five, Inc.) | USA | adres e-mail odbiorcy, temat i treść wiadomości (e-mail z potwierdzeniem zamówienia bonu zawiera numer BLIK do bonów właściciela salonu), a przy bonie podarunkowym także załącznik PDF z kodem bonu, imieniem osoby obdarowanej i dedykacją | e-maile z aplikacji, np. potwierdzenie adresu e-mail, reset hasła, bony podarunkowe, prośby o zgodę na zdjęcie z wizyty z linkiem do decyzji i do wycofania zgody oraz wiadomości salonów o wolnych terminach |
| Upstash, Inc. | dane w regionie eu-central-1 (Frankfurt, Niemcy); spółka z siedzibą w USA | adres IP osoby sprawdzającej wolne terminy albo saldo bonu, korzystającej z opisu profilu z AI albo otwierającej link w sprawie zgody oraz skrót (HMAC) adresu e-mail odbiorcy wiadomości o bonie, użyte jako klucze liczników | ochrona przed nadużyciami |
| Google Workspace (Google Cloud Poland sp. z o.o., Warszawa; dane przetwarza też Google LLC, USA) | centra danych Google, także poza EOG, w tym w USA | adres e-mail nadawcy, treść wiadomości i załączniki przesłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy | poczta e-mail MyHelper: odpowiedzi na wiadomości, wnioski dotyczące danych osobowych, kontakt z salonami w sprawie pilotażu |
| **Każda osoba rezerwująca wizytę z zadatkiem w danym salonie, po włączeniu zadatków** (obecnie nikt, bo zadatki są niedostępne) | — | **numer BLIK do zadatków właściciela salonu** | wpłata zadatku |
| **Każda osoba zamawiająca bon w danym salonie** | — | **numer BLIK do bonów właściciela salonu**, na ekranie po zamówieniu i w e-mailu z potwierdzeniem zamówienia | wpłata za bon |
| Personel salonu | — | dane klientów i wizyt własnego salonu, historia powiadomień, opinie | obsługa klientów |
| Każdy odwiedzający listę salonów | — | dane kontaktowe salonu, zdjęcia z galerii salonu, zaakceptowane opinie z imieniem i pierwszą literą nazwiska autora | wybór salonu |

Skrypty aplikacji, w tym obsługę trybu offline, oraz czcionki serwujemy z własnej domeny. Przeglądarka nie pobiera ich z serwerów innych firm. Zdjęcia z galerii przeglądarka pobiera z przechowalni plików Google Cloud.

Nie korzystamy z narzędzi analitycznych ani reklamowych. Generowanie grafik i wideo, powiadomienia push i płatności kartą są wyłączone i nie dostają danych.

Organy publiczne dostają dane tylko wtedy, gdy wymaga tego prawo.

## 5. Przekazywanie danych poza Europejski Obszar Gospodarczy

Serwery i baza danych (Google Cloud, Warszawa), funkcje AI (Google Cloud Vertex AI, Unia Europejska) i SMS-y (JustSend, Digital Virgo Polska sp. z o.o., Warszawa; zapasowo SMSAPI, Polska) przetwarzają dane w EOG. Liczniki nadużyć (Upstash) są przechowywane we Frankfurcie.

Do USA mogą trafić dane przekazywane:
- **Resend (Plus Five Five, Inc.)**: e-maile z aplikacji;
- **Upstash, Inc.**: dane liczników są przechowywane we Frankfurcie, ale umowa z Upstash dopuszcza ich przetwarzanie także poza EOG, w tym przez spółkę w USA (np. przy wsparciu technicznym);
- **Google Workspace (Google LLC)**: poczta e-mail MyHelper, czyli wiadomości wysłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy.

Podstawą przekazania danych do Resend jest decyzja wykonawcza Komisji Europejskiej (UE) 2023/1795 o odpowiednim stopniu ochrony w ramach **EU-U.S. Data Privacy Framework**. Resend jest na oficjalnej liście tego programu. Podstawą przekazania danych do Upstash są **standardowe klauzule umowne** (decyzja wykonawcza Komisji (UE) 2021/914, moduł 2), włączone do umowy powierzenia z Upstash. Podstawą przekazania danych do Google LLC jest ta sama decyzja o **EU-U.S. Data Privacy Framework**. Google LLC jest na oficjalnej liście programu, a umowa z Google zawiera dodatkowo standardowe klauzule umowne. Kopię zabezpieczeń dostaniesz, pisząc na kontakt@nordsignal.cc.

## 6. Jak długo przechowujemy dane

**Dane, za które odpowiadamy:**
- **Konto użytkownika:** do usunięcia konta. Usuwamy je na Twoją prośbę wysłaną na kontakt@nordsignal.cc, w ciągu miesiąca od jej otrzymania.
- **Sesja logowania:** wygasa po 15 minutach bezczynności i od tej chwili nie działa. Zapis wygasłej sesji (adres IP, informacja o przeglądarce) oraz wygasłe kody i linki weryfikacyjne (z adresem e-mail) usuwamy automatycznie raz na dobę.
- **Numer BLIK do zadatków:** do usunięcia przez właściciela w ustawieniach albo do usunięcia salonu. Kopie w treści wysłanych SMS-ów należą do historii powiadomień salonu (niżej).
- **Numer BLIK do bonów:** do usunięcia przez właściciela w ustawieniach bonów albo do usunięcia salonu. Kopie numeru w wysłanych e-mailach z potwierdzeniem zamówienia zostają u odbiorców tych e-maili.
- **Zapis akceptacji regulaminu i umowy powierzenia:** przez czas trwania umowy i 3 lata od końca roku, w którym umowa się zakończyła.
- **Zgoda na e-maile od MyHelper:** do wycofania. Po wycofaniu zgody albo usunięciu konta zapis zgody przechowujemy jako dowód 3 lata od końca roku, w którym zgodę wycofano.
- **Źródło rejestracji salonu:** razem z salonem; usuwamy je, gdy usuwamy salon.
- **Przebieg zakładania salonu:** 24 miesiące od zapisu, a wcześniej, gdy usuwamy salon.
- **Licznik wiadomości o bonach na jeden adres e-mail (skrót adresu):** najdłużej 24 godziny, potem znika automatycznie.
- **Licznik sprawdzeń salda bonu (adres IP):** 15 minut od pierwszego sprawdzenia, potem znika automatycznie.
- **Licznik opisu profilu z AI (adres IP):** 24 godziny od pierwszego zapytania, potem znika automatycznie.
- **Tekst wpisany w opisie profilu z AI:** nie przechowujemy go. Google może przechowywać zapytanie do 90 dni (pkt 2, „Darmowe narzędzia bez konta”).
- **Logi serwera:** 30 dni, potem usuwa je automatycznie Google Cloud.
- **Ślad operacji na zdjęciach z wizyt:** 365 dni od zapisu, także po usunięciu salonu, potem usuwamy go automatycznie.
- **Licznik linków w sprawie zgód (adres IP):** 1 minuta od pierwszego otwarcia, potem znika automatycznie.
- **Kopie zapasowe bazy:** kopie automatyczne powstają codziennie i są przechowywane 7 dni, z możliwością odtworzenia stanu z dowolnej chwili w tym okresie. Kopie wykonywane przed zmianami w systemie przechowujemy najdłużej 30 dni. Dane usunięte z aplikacji znikają ze wszystkich kopii zapasowych najpóźniej po 30 dniach.
- **Dane salonu po zakończeniu umowy:** salon może zażądać kopii swoich danych przez 30 dni od zakończenia umowy. Potem usuwamy je w ciągu 30 dni.
- **Korespondencja w sprawie reklamacji, zgłoszeń treści i żądań dotyczących danych:** 3 lata od końca roku, w którym zamknęliśmy sprawę.

**Dane, za które odpowiada salon.** Okresy niżej to domyślne polecenia z umowy powierzenia. Salon może je zmienić.
- **Kartoteka klienta:** do usunięcia przez salon, najpóźniej do końca umowy z salonem. Gdy salon usuwa klienta, usuwamy też jego dane kontaktowe i wolny tekst z jego wizyt, powiadomień i opinii, a także powiązanie wizyt z kontem w portalu klienta. Zostają dane potrzebne salonowi do rozliczeń: data i godzina wizyty, usługa, pracownik, status, kwoty, a przy opinii sama ocena, bez komentarza i bez danych autora. Te dane mogą nadal pozwalać salonowi powiązać wizytę z Tobą. Salon przechowuje je do rozliczeń i ewentualnych roszczeń, najdłużej przez okres z punktu „Wizyty z danymi klienta”. Rezerwacji gościa bez konta, której salon nie połączył z kartoteką, ta operacja nie obejmuje.
- **Wizyty z danymi klienta:** 3 lata od końca roku kalendarzowego, w którym odbyła się wizyta. Potem usuwamy dane osobowe przy wizycie. Zostają data, usługa i kwota.
- **Rezerwacja gościa bez konta:** tak samo jak wizyty z danymi klienta.
- **Historia powiadomień SMS:** 12 miesięcy od wysłania SMS-a, potem ją usuwamy.
- **Lista oczekujących:** do usunięcia wpisu przez klienta albo salon, razem z kartoteką klienta albo z salonem.
- **Opinie i odpowiedzi salonu:** do usunięcia przez salon, najpóźniej do końca umowy z salonem.
- **Tymczasowe uprawnienia personelu:** przestają działać w ustawionym terminie.
- **Zdjęcie z wizyty:** do decyzji klienta, najdłużej 30 dni od dodania. Po odmowie zgody na zachowanie w karcie usuwamy je od razu. Ze zgodą na zachowanie w karcie: 30 dni od dodania. Zdjęcie pokazane w galerii za zgodą zostaje do wycofania zgody albo usunięcia przez salon.
- **Zgody na zdjęcia i na wiadomości o wolnych terminach oraz zapis wysłanych wiadomości:** zgoda do wycofania, potem 3 lata od końca roku, w którym zgodę wycofano, zdjęcie usunięto albo wiadomość wysłano; najpóźniej do usunięcia danych salonu po zakończeniu umowy.

## 7. Twoje prawa

Masz prawo do:
- dostępu do swoich danych i otrzymania ich kopii,
- poprawienia danych,
- usunięcia danych,
- ograniczenia przetwarzania,
- przeniesienia danych,
- sprzeciwu wobec przetwarzania opartego na prawnie uzasadnionym interesie (art. 6 ust. 1 lit. f),
- wycofania zgody w dowolnej chwili. Wycofanie nie wpływa na zgodność z prawem przetwarzania przed wycofaniem. Zgodę na zapis informacji o zdrowiu w kartotece wycofujesz u salonu. Zgodę na zdjęcie z wizyty wycofujesz linkiem, który dostajesz po decyzji, albo w salonie. Z wiadomości o wolnych terminach wypisujesz się linkiem z każdej wiadomości. Zgodę na e-maile od MyHelper wycofujesz, pisząc na adres kontaktowy z punktu 10,
- skargi do Prezesa Urzędu Ochrony Danych Osobowych (ul. Stawki 2, 00-193 Warszawa).

Jak to załatwić:
- Jako klient z kontem sam usuwasz w aplikacji swój wpis z listy oczekujących. Właściciel salonu sam zmienia albo usuwa numer BLIK i dane salonu w ustawieniach.
- Pozostałe sprawy (usunięcie konta, kopia danych, poprawienie imienia, e-maila albo telefonu w koncie) załatwiamy na prośbę wysłaną na **kontakt@nordsignal.cc**. Aplikacja nie ma dziś przycisku usunięcia konta ani eksportu danych, więc prośby wykonujemy ręcznie, **w ciągu miesiąca** od otrzymania. Przy dużej liczbie albo złożoności żądań termin może się wydłużyć o kolejne dwa miesiące. Wtedy poinformujemy Cię o tym w ciągu pierwszego miesiąca.
- Możemy poprosić o potwierdzenie tożsamości, np. wiadomością z adresu e-mail przypisanego do konta.

W sprawie danych, które prowadzi salon (wizyty, kartoteka, lista oczekujących, opinie, bony podarunkowe, zdjęcia z wizyt i zgody), napisz do salonu (pkt 1b). Jeśli napiszesz do nas, przekażemy prośbę salonowi.

## 8. Pliki cookie i pamięć przeglądarki

Nie używamy cookie reklamowych ani narzędzi analitycznych. Wszystko, co zapisujemy w przeglądarce, jest niezbędne do działania usługi, której chcesz użyć. Dlatego nie prosimy o zgodę (art. 399 ust. 3 pkt 2 Prawa komunikacji elektronicznej).

**Cookie niezbędne:**
- cookie sesji logowania, ważne do wylogowania albo 15 minut bezczynności;
- \`csrf-token\`, czyli zabezpieczenie formularzy przed podszyciem;
- \`mh_wizard_skip\`, czyli informacja, że właściciel salonu pominął kreator zakładania salonu, żeby panel nie otwierał go ponownie. Nie zawiera danych osobowych i znika po zamknięciu przeglądarki.

**Pamięć przeglądarki (localStorage)** na Twoim urządzeniu:
- szkice niewysłanych formularzy, żeby nie zginęły przy odświeżeniu strony: rejestracja (imię, e-mail), dodanie klienta (imię, nazwisko, telefon, e-mail), dodanie pracownika, usługi, produktu, rabatu. **Informacji o zdrowiu (alergie), zgody na ich zapis i notatek nie zapisujemy w szkicach.** Szkic znika po wysłaniu albo odrzuceniu formularza. Szkicu starszego niż 24 godziny aplikacja już nie odtwarza i usuwa go przy następnym otwarciu aplikacji, a przy otwartej aplikacji w ciągu kilkunastu minut. Limit dotyczy kopii w przeglądarce, nie formularza, który masz otwarty na ekranie;
- \`mh_price_list_import\`, czyli usługi z generatora cennika (nazwa, cena, czas trwania), zapisane dopiero po kliknięciu „Zrób z tego stronę rezerwacji”, żeby po rejestracji przenieść je do kreatora salonu. Kreator usuwa zapis, gdy zapiszesz usługi, odrzucisz cennik albo zakończysz krok z usługami. Zapisu starszego niż 24 godziny aplikacja nie używa i usuwa go przy następnym otwarciu kroku z usługami. Do nas trafiają tylko usługi, które zapiszesz w kreatorze;
- \`pwa-install-dismissed\`, czyli informacja, kiedy zamknięto propozycję instalacji aplikacji;
- wybrany motyw (jasny albo ciemny).

Te dane nie są wysyłane do nas. Usuniesz je, czyszcząc dane strony w przeglądarce. Na wspólnym komputerze w salonie szkic formularza może zobaczyć następna osoba. Wylogowuj się i nie zostawiaj niewysłanych formularzy.

## 9. Bezpieczeństwo

- Całą komunikację z aplikacją szyfrujemy (HTTPS).
- Baza danych, pliki i kopie zapasowe są szyfrowane u dostawcy infrastruktury (Google Cloud), kluczami zarządzanymi przez Google.
- Hasła przechowujemy wyłącznie jako skrót (hash).
- Personel każdego salonu ma dostęp tylko do danych własnego salonu. Numer BLIK w ustawieniach widzi tylko właściciel salonu.
- Numerów BLIK i numerów telefonów klientów nie zapisujemy w logach.

## 10. Kontakt i zmiany polityki

Kontakt w sprawie danych osobowych: **kontakt@nordsignal.cc**. Nie wyznaczyliśmy inspektora ochrony danych.

Aktualną wersję polityki i jej datę zawsze znajdziesz na tej stronie. Zmiany z 11.12.2026: w części „Kontakt z salonami” opisujemy pilotaż MyHelper zamiast bezpłatnych testów, poprawiliśmy nazwę spółki, z którą mamy umowę na Google Workspace, i uzupełniliśmy opis wiadomości w naszej poczcie (pkt 4 i 5). Zmiana zasad pokazywania numeru BLIK wymaga ponownego potwierdzenia przez właściciela.

## Kontakt z salonami {#kontakt-z-salonami}

Ta część dotyczy salonów, które nie mają jeszcze konta w MyHelper, a którym proponujemy udział w pilotażu MyHelper, czyli etapie wprowadzania aplikacji na rynek. Warunki pilotażu podajemy w zaproszeniu. Za te dane odpowiada MyHelper (administrator, dane w pkt 1). Dane salonu, np. jego nazwa, adres, e-mail i telefon, są danymi osobowymi wtedy, gdy salon prowadzi osoba fizyczna, zwłaszcza gdy w nazwie jest imię i nazwisko właściciela. Imię osoby prowadzącej salon jest daną osobową zawsze.

Z salonem kontaktujemy się po raz pierwszy **jednym** z czterech sposobów:
- **wizyta w salonie** w godzinach otwarcia. Rozmawia człowiek z naszej strony, nie program. Przy wizycie zostawiamy ulotkę z informacją o danych;
- **jeden list papierowy** zaadresowany na salon, na adres lokalu. Nigdy na adres domowy właściciela;
- **e-mail** na adres, który salon sam opublikował jako kontakt do salonu. Tę pierwszą wiadomość wysyłamy **bez Twojej wcześniejszej zgody**. To zwykły tekst bez załączników i bez linku do rejestracji, z pełną informacją o danych w stopce i z możliwością rezygnacji jednym słowem: NIE;
- **telefon** na numer, który salon sam opublikował jako kontakt do salonu, także **bez Twojej wcześniejszej zgody**, w dni robocze między 10:00 a 17:00. Na początku rozmowy mówimy, kim jesteśmy, skąd mamy numer i jak zrezygnować. Nie nagrywamy rozmów i nie zostawiamy wiadomości na poczcie głosowej.

Wiadomości e-mail wysyła i dzwoni wyłącznie administrator (pkt 1) osobiście, ręcznie, bez programów do masowej wysyłki i bez automatycznych połączeń. Nie łączymy kanałów: po liście nie piszemy e-maila, po e-mailu nie dzwonimy, po wizycie nie piszemy. Do pierwszego e-maila wysyłamy najwyżej jedno krótkie przypomnienie, nie wcześniej niż po 10 dniach roboczych. Po telefonie nie dzwonimy ponownie, chyba że sam wskażesz termin. Brak odpowiedzi traktujemy jak odmowę i więcej się nie odzywamy.

Nie wysyłamy SMS-ów ani wiadomości w komunikatorach i serwisach społecznościowych (np. WhatsApp, Messenger, Instagram, Facebook), chyba że sam o to poprosisz. Zaproszenie do pilotażu ze szczegółami i linkiem do rejestracji wysyłamy e-mailem dopiero po Twojej zgodzie (pkt „Po co przetwarzamy dane”).

### Skąd mamy dane salonu
- Nazwę i adres lokalu salonu, adres jego strony, sposób przyjmowania zapisów, **e-mail i telefon salonu, imię osoby prowadzącej salon oraz liczbę opinii o salonie** przepisujemy ręcznie, salon po salonie, z miejsc, w których salon sam je opublikował: z jego strony internetowej, profilu w serwisie rezerwacji (np. Booksy, Fresha), wizytówki w wyszukiwarce (np. Google) albo firmowej strony salonu w serwisie społecznościowym. Przy każdej z tych danych zapisujemy adres strony, z której ją wzięliśmy, i datę. W pierwszym e-mailu, w liście, na ulotce i w rozmowie podajemy, skąd pochodzą dane Twojego salonu.
- E-mail i telefon bierzemy tylko wtedy, gdy salon sam podaje je jako kontakt do salonu. Imię osoby prowadzącej bierzemy tylko wtedy, gdy salon sam je pokazuje (np. na szyldzie, w nazwie firmy, w opisie „o nas”). Nie zapisujemy nazwisk.
- Nie korzystamy z prywatnych profili osób (np. prywatny Facebook, Instagram, LinkedIn), nie zgadujemy adresów e-mail i nie sprawdzamy ich programami. Nie używamy programów do automatycznego zbierania danych, wyszukiwarek adresów ani kupionych lub wymienianych baz. Nie przepisujemy hurtem list salonów z serwisów rezerwacji. Nie zapisujemy treści opinii klientów, średnich ocen gwiazdkowych, imion pracowników ani danych klientów salonu.
- W Centralnej Ewidencji i Informacji o Działalności Gospodarczej (CEIDG) sprawdzamy tylko, czy firma działa. Nie przepisujemy stamtąd danych, w szczególności adresu domowego, e-maila, telefonu ani imienia.
- Pozostałe dane podajesz sam: w rozmowie w salonie albo przez telefon, na karcie zgody, w formularzu na stronie /beta albo w wiadomości, którą do nas wyślesz.

### Jakie dane zapisujemy
**W bazie salonów do pilotażu:**
- nazwę salonu w brzmieniu z szyldu albo strony, miasto i dzielnicę, rodzaj salonu, adres lokalu, adres strony albo profilu, system rezerwacji, z którego salon korzysta, wielkość salonu (liczba stanowisk albo przedział) i rok otwarcia;
- jeśli salon sam je opublikował: **e-mail salonu, telefon salonu, imię osoby prowadzącej** (bez nazwiska) i **liczbę opinii** o salonie (sama liczba, z nazwą serwisu i datą odczytu; bez treści opinii i bez średniej oceny);
- źródło każdej danej (adres strony, z której ją przepisaliśmy) i datę, z której pochodzi;
- krótką notatkę o salonie jako firmie (np. „zapisy tylko telefonicznie”, „nowe otwarcie”) i **naszą ocenę od 1 do 5, czy pilotaż może się salonowi przydać.** Nie zapisujemy opinii klientów salonu, ocen osób, informacji o życiu prywatnym ani o zdrowiu;
- podstawę kontaktu (Twoja zgoda albo kontakt bez wcześniejszej zgody) i przebieg kontaktu: datę i godzinę, sposób (wizyta, list, e-mail, telefon), użyty adres e-mail albo numer, wersję treści wiadomości, datę sprawdzenia listy „nie ponawiać”, osobę z naszej strony, wynik (np. zgoda, „nie teraz” z datą, do której mamy się nie odzywać, odmowa, sprzeciw, brak odpowiedzi), datę jedynego przypomnienia i ustalony następny krok. Nie zapisujemy imion rozmówców ani ich wypowiedzi;
- po zgodzie na e-maile: adres e-mail podany przez salon, datę zgody, sposób jej udzielenia (formularz /beta, karta, rozmowa albo odpowiedź TAK na nasz e-mail) i wersję treści zgody.

**W formularzu na stronie /beta:** nazwę salonu, miejscowość, adres e-mail, wiadomość (jeśli ją wpiszesz), datę i godzinę wysłania oraz wersję i pełną treść zgody. Formularz nie zapisuje tych danych w bazie aplikacji. Wysyła je jedną wiadomością e-mail na nasz adres kontaktowy, skąd przepisujemy je do bazy salonów do pilotażu. Adres IP osoby, która wysyła formularz, służy jako klucz licznika: z jednego adresu można wysłać najwyżej 5 zgłoszeń na godzinę.

**Na karcie zgody:** nazwę salonu, adres e-mail, datę i podpis.

**W naszej skrzynce e-mail:** wysłane wiadomości i Twoje odpowiedzi, w tym odpowiedź TAK (dowód zgody) albo NIE (dowód sprzeciwu).

**Ocena od 1 do 5** pomaga nam wybrać, którym salonom i w jakiej kolejności zaproponujemy pilotaż. Wystawia ją człowiek. Nie ma dla salonu skutków prawnych ani innych istotnych skutków, nie jest decyzją automatyczną w rozumieniu art. 22 RODO (pkt 3, „Decyzje automatyczne”).

Podanie adresu e-mail jest dobrowolne. Bez niego nie wyślemy zaproszenia e-mailem, ale możesz w każdej chwili sam zgłosić salon do pilotażu na stronie /beta albo napisać na **${SUPPORT_CONTACT}**.

### Po co przetwarzamy dane i na jakiej podstawie

| Cel | Podstawa (RODO) |
|---|---|
| Wybór salonów do pilotażu, prowadzenie bazy salonów i przebiegu kontaktu, ocena od 1 do 5 | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: marketing bezpośredni własnej usługi wobec firm, motyw 47 RODO) |
| Jednorazowa propozycja udziału w pilotażu przy wizycie, w liście, w pierwszym e-mailu (z jednym przypomnieniem) albo w rozmowie telefonicznej, bez Twojej wcześniejszej zgody | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: marketing bezpośredni własnej usługi wobec firm, motyw 47 RODO) |
| Zaproszenie do pilotażu ze szczegółami i dalsze wiadomości o pilotażu wysyłane e-mailem | art. 6 ust. 1 lit. a (Twoja zgoda) i art. 398 Prawa komunikacji elektronicznej |
| Przechowywanie dowodu zgody (karta, wpis w bazie, wiadomość z formularza /beta, odpowiedź TAK) | art. 6 ust. 1 lit. c (wykazanie zgody, art. 7 ust. 1 RODO) i lit. f (obrona przed roszczeniami) |
| Lista „nie ponawiać” (salony bez odpowiedzi) i lista „nie kontaktować” (salony, które odmówiły albo się sprzeciwiły) | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: uszanowanie odmowy i sprzeciwu, żeby nie odezwać się ponownie, oraz wykazanie, że sprzeciw uwzględniliśmy) |
| Odpowiedzi na Twoje wiadomości w sprawie pilotażu | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: korespondencja z salonem) |
| Ochrona formularza /beta przed nadużyciami (adres IP jako klucz licznika) | art. 6 ust. 1 lit. f (prawnie uzasadniony interes: bezpieczeństwo usługi) |

Przed rozpoczęciem kontaktu oceniliśmy, czy nasz interes nie narusza Twoich praw. Zapisujemy tylko dane, które salon sam opublikował, żeby pozyskiwać klientów, i tylko te, bez których nie dotrzemy z propozycją albo nie dobierzemy salonów do pilotażu. Proponujemy pilotaż jeden raz, jednym kanałem, z najwyżej jednym przypomnieniem e-mailem, bez serii wiadomości i bez łączenia z innymi źródłami. Przed każdym kontaktem sprawdzamy listy „nie ponawiać” i „nie kontaktować”. Wynik tej oceny przekażemy Ci na prośbę wysłaną na ${SUPPORT_CONTACT}.

### Komu przekazujemy dane
- Bazę salonów do pilotażu i przebieg kontaktu prowadzimy sami, na komputerze administratora. Nie udostępniamy ich innym firmom, nie sprzedajemy ich i nie łączymy z innymi bazami.
- **Google Cloud** (Warszawa): strona /beta i formularz działają na naszych serwerach; logi serwera jak w pkt 2, „Dane techniczne”.
- **Resend (Plus Five Five, Inc., USA)**: wiadomość ze zgłoszeniem z formularza /beta wysyłamy do siebie przez Resend (pkt 4 i 5).
- **Upstash** (dane we Frankfurcie, spółka z USA): adres IP osoby wysyłającej formularz /beta jako klucz licznika (pkt 4 i 5).
- **Google Workspace (Google Cloud Poland sp. z o.o., Warszawa)**: dostawca naszej poczty e-mail. Z tej skrzynki wysyłamy wiadomości do salonów i w niej odbieramy wiadomości na ${SUPPORT_CONTACT}. Google dostaje adres e-mail salonu i treść korespondencji. Dane mogą być przetwarzane także poza Europejskim Obszarem Gospodarczym, w tym w USA, przez Google LLC; podstawą przekazania jest decyzja Komisji Europejskiej o odpowiednim stopniu ochrony (EU-US Data Privacy Framework) i standardowe klauzule umowne.
- **Operator telekomunikacyjny**, przez którego dzwonimy: numer telefonu salonu i dane połączenia.
- **Operator pocztowy**, który doręcza list: nazwę i adres salonu z koperty.

Przekazanie danych do USA (Resend, Upstash, Google Workspace) opisujemy w pkt 5. Organy publiczne dostają dane tylko wtedy, gdy wymaga tego prawo.

### Jak długo przechowujemy dane
- **Salon, z którym się jeszcze nie skontaktowaliśmy:** 3 miesiące od dnia, z którego pochodzą dane. Potem je usuwamy.
- **Salon po wizycie, liście, e-mailu albo telefonie, który się nie odezwał:** po 6 miesiącach od pierwszego kontaktu usuwamy wszystko poza nazwą salonu, adresem lokalu, e-mailem i telefonem salonu, informacją „nie ponawiać” i datami kontaktu. Ten skrócony wpis (lista „nie ponawiać”) usuwamy po 12 miesiącach od pierwszego kontaktu. Bez niego przy kolejnej liście z tego samego miasta moglibyśmy odezwać się ponownie.
- **Salon, który poprosił o kontakt później („nie teraz”):** do wskazanej daty, najdłużej 6 miesięcy od pierwszego kontaktu. Potem odzywamy się jeden raz albo usuwamy dane.
- **Salon, który zgodził się na e-maile:** adres e-mail i wiadomości o pilotażu do wycofania zgody albo do końca pilotażu, co nastąpi wcześniej. Pozostałe dane z bazy tak jak wyżej, a po założeniu konta jak niżej.
- **Dowód zgody** (karta, wpis w bazie, wiadomość z formularza /beta, odpowiedź TAK w skrzynce): do wycofania zgody albo do końca wysyłki wiadomości o pilotażu, a potem jeszcze 5 lat od ostatniej wiadomości wysłanej na podstawie tej zgody, wyłącznie na wypadek kontroli albo sporu. Potem kartę niszczymy, a wpis i wiadomość usuwamy.
- **Salon, który założył konto i bierze udział w pilotażu:** od tej chwili jego konto prowadzimy na zasadach z regulaminu i z pozostałych punktów tej polityki. Wpis w bazie salonów do pilotażu usuwamy po 12 miesiącach od założenia konta.
- **Lista „nie kontaktować”:** gdy salon odmówi albo sprzeciwi się kontaktowi, od razu usuwamy imię osoby prowadzącej, liczbę opinii, notatki i pozostałe dane. Zostają tylko nazwa salonu, adres lokalu, e-mail i telefon salonu, informacja o sprzeciwie, jego data i kanał, którym go zgłoszono. Te dane zostają bez ograniczenia czasu, bo tylko dzięki nim nie odezwiemy się ponownie żadnym kanałem i możemy wykazać, że sprzeciw uwzględniliśmy.
- **Przebieg kontaktu:** usuwamy go razem z danymi salonu, poza zapisem odmowy albo sprzeciwu.
- **Licznik formularza /beta (adres IP):** 1 godzina od pierwszego zgłoszenia, potem znika automatycznie. Logi serwera: 30 dni (pkt 6).

Raz w miesiącu sprawdzamy bazę i usuwamy dane, których okres minął.

### Twoje prawa
**Masz prawo w każdej chwili sprzeciwić się wykorzystaniu danych Twojego salonu do propozycji udziału w pilotażu. Wystarczy odpisać NIE na naszą wiadomość, napisać NIE na ${SUPPORT_CONTACT}, powiedzieć „proszę nie dzwonić” w rozmowie telefonicznej albo powiedzieć to przy wizycie. Wtedy usuniemy dane salonu i więcej się nie odezwiemy żadnym kanałem. Zachowamy tylko nazwę i adres lokalu oraz e-mail i telefon salonu na liście „nie kontaktować”.** Sprzeciw wobec marketingu bezpośredniego uwzględniamy zawsze, bez uzasadnienia (art. 21 ust. 2 i 3 RODO). Potwierdzenie sprzeciwu wysyłamy najpóźniej w ciągu 7 dni.

**Zgodę na e-maile wycofujesz, odpisując NIE na dowolną naszą wiadomość albo pisząc na ${SUPPORT_CONTACT}.** Usuniemy wtedy adres z wysyłki i nie napiszemy ponownie w sprawie pilotażu. Wycofanie zgody nie wpływa na zgodność z prawem wiadomości wysłanych wcześniej. Jeśli masz już konto w MyHelper, wiadomości potrzebne do jego działania (np. reset hasła) wysyłamy dalej, zgodnie z regulaminem.

Masz też prawo dostępu do danych i otrzymania ich kopii, ich sprostowania, usunięcia i ograniczenia przetwarzania oraz skargi do Prezesa Urzędu Ochrony Danych Osobowych (pkt 7). Prośby wysyłaj na ${SUPPORT_CONTACT}. Załatwiamy je w terminach z pkt 7.
`;

/**
 * Zmiany w wersji z płatną subskrypcją: dane do faktury i płatności, cel „faktura za plan”,
 * Stripe i Fakturownia jako odbiorcy, przekazanie do USA, przechowywanie 5 lat.
 */
const PAID_PRIVACY_CHANGES: readonly LegalTextChange[] = [
  [
    "- konto salonu i jego okres próbny;",
    "- konto salonu, jego okres próbny i płatny plan (pkt 2, „Płatny plan salonu”);",
  ],
  [
    "### Numer BLIK do zadatków (odpowiada MyHelper)\n",
    "### Płatny plan salonu (odpowiada MyHelper)\nGdy salon kupuje plan, przetwarzamy:\n- dane do faktury: pełną nazwę firmy, NIP i adres salonu z ustawień. Bez nich nie da się kupić planu, bo nie wystawimy faktury;\n- zapis akceptacji regulaminu przy zakupie (wersja, data i konto);\n- dane płatności: plan, kwotę, okres, stan płatności oraz numery płatności i subskrypcji w Stripe;\n- faktury VAT za plan.\n\nPłatność kartą obsługuje Stripe. Dane karty wpisujesz na stronie płatności Stripe. Nie widzimy ich i nie przechowujemy. Stripe dostaje też adres e-mail konta właściciela. Faktury wystawiamy w programie Fakturownia i wysyłamy je e-mailem na adres konta właściciela salonu.\n\n### Numer BLIK do zadatków (odpowiada MyHelper)\n",
  ],
  [
    "| Prowadzenie konta salonu, w tym okresu próbnego | art. 6 ust. 1 lit. b (umowa) | MyHelper |",
    "| Prowadzenie konta salonu, w tym okresu próbnego i płatnego planu (płatność kartą, odnowienie, skutki braku płatności) | art. 6 ust. 1 lit. b (umowa) | MyHelper |\n| Faktura za plan: wystawienie, wysłanie e-mailem i przechowywanie faktur i dowodów płatności | art. 6 ust. 1 lit. c (obowiązki z ustawy o VAT i Ordynacji podatkowej) | MyHelper |",
  ],
  [
    "| **Każda osoba rezerwująca wizytę z zadatkiem w danym salonie, po włączeniu zadatków**",
    "| Stripe (Stripe Payments Europe, Limited, Dublin, Irlandia) | Irlandia; spółka powiązana Stripe, Inc. w USA | adres e-mail konta właściciela salonu, dane karty wpisane na stronie płatności, plan, kwota i daty płatności | płatność kartą za plan salonu |\n| Fakturownia (Fakturownia sp. z o.o., Warszawa) | Polska; podwykonawcy Fakturowni także w USA | pełna nazwa firmy, NIP i adres salonu, adres e-mail konta właściciela, pozycje i kwoty faktury | wystawienie i wysłanie faktury VAT za plan |\n| **Każda osoba rezerwująca wizytę z zadatkiem w danym salonie, po włączeniu zadatków**",
  ],
  [
    "umowy powierzenia w panelu, na ekranie importu klientów (wersja dokumentu",
    "umowy powierzenia w panelu, na ekranie importu klientów albo przy zakupie planu (wersja dokumentu",
  ],
  [
    "Generowanie grafik i wideo, powiadomienia push i płatności kartą są wyłączone i nie dostają danych.",
    "Generowanie grafik i wideo, powiadomienia push i płatności kartą za zadatki są wyłączone i nie dostają danych.",
  ],
  [
    `- **Google Workspace (Google LLC)**: poczta e-mail MyHelper, czyli wiadomości wysłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy.`,
    `- **Google Workspace (Google LLC)**: poczta e-mail MyHelper, czyli wiadomości wysłane na ${SUPPORT_CONTACT}, nasze odpowiedzi i wiadomości, które sami wysyłamy;\n- **Stripe, Inc.**: dane płatności za plan salonu;\n- **podwykonawcy Fakturowni** (m.in. Google LLC i Microsoft Corporation): dane z faktur za plan.`,
  ],
  [
    "włączone do umowy powierzenia z Upstash.",
    "włączone do umowy powierzenia z Upstash. Podstawą przekazania danych do Stripe, Inc. i do podwykonawców Fakturowni w USA jest ta sama decyzja o **EU-U.S. Data Privacy Framework**. Te firmy są na oficjalnej liście programu.",
  ],
  [
    "- **Zgoda na e-maile od MyHelper:**",
    "- **Faktury za plan i historia płatności:** 5 lat od końca roku, w którym minął termin zapłaty podatku z danej faktury. Tego wymagają przepisy podatkowe. Dane do faktury w ustawieniach salonu przechowujemy do ich zmiany albo do usunięcia salonu.\n- **Zgoda na e-maile od MyHelper:**",
  ],
];

/** Polityka prywatności z płatną subskrypcją. */
export const PRIVACY_CONTENT_WITH_PAYMENTS = withLegalChanges(PRIVACY_CONTENT_WITHOUT_PAYMENTS, PAID_PRIVACY_CHANGES);

/** Polityka prywatności pokazywana na stronie. */
export const PRIVACY_CONTENT = PAID_TERMS_PUBLISHED ? PRIVACY_CONTENT_WITH_PAYMENTS : PRIVACY_CONTENT_WITHOUT_PAYMENTS;
