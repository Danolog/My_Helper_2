/**
 * Treść dokumentu „Regulamin” (prosty markdown, patrz `parseLegalMarkdown`).
 *
 * Znaczniki `[DO UZUPEŁNIENIA: …]` wypełnia właściciel produktu. Dopóki
 * zostają w treści, test bramki publikacji nie pozwoli włączyć flagi.
 *
 * Dwie wersje: bez płatności (obowiązuje dziś) i z płatną subskrypcją. Stronę
 * i akceptacje obsługuje ta, którą wybiera `PAID_TERMS_PUBLISHED`.
 */
import { PLANS } from "@/lib/constants";
import { PAID_TERMS_PUBLISHED } from "@/lib/legal/documents";
import { planGrossWithNetText } from "@/lib/plan-price";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { type LegalTextChange, withLegalChanges } from "./variant";

export { PAID_TERMS_PUBLISHED };

/** Regulamin bez płatnej subskrypcji. */
export const TERMS_CONTENT_WITHOUT_PAYMENTS = `Wersja: 10.12.2026 · obowiązuje od: 10.12.2026

## 1. Kim jesteśmy

Usługę MyHelper świadczy AMD Dariusz Gradzik, przedsiębiorca wpisany do Centralnej Ewidencji i Informacji o Działalności Gospodarczej (CEIDG), ul. T. Kościuszki 19, 72-200 Nowogard, NIP 8561293713, REGON 811103360, e-mail: **kontakt@nordsignal.cc**, telefon: **+48 669 149 383** (dalej „my” albo „MyHelper”).

**Punkt kontaktowy** dla użytkowników oraz dla organów państw UE, Komisji Europejskiej i Europejskiej Rady ds. Usług Cyfrowych (art. 11 i 12 aktu o usługach cyfrowych, DSA): **kontakt@nordsignal.cc**. Piszesz do człowieka, nie do automatu. Kontakt prowadzimy w języku polskim.

## 2. Definicje

- **Aplikacja**: serwis MyHelper dostępny w przeglądarce pod adresem https://app.nordsignal.cc.
- **Salon**: przedsiębiorca prowadzący salon usługowy, który zakłada w Aplikacji konto właściciela.
- **Klient**: osoba, która rezerwuje wizytę w salonie przez Aplikację, z kontem w portalu klienta albo jako gość bez konta.
- **Konsument**: osoba fizyczna zawierająca umowę niezwiązaną bezpośrednio z jej działalnością gospodarczą lub zawodową.
- **Przedsiębiorca na prawach konsumenta**: osoba fizyczna prowadząca działalność gospodarczą, dla której umowa z nami nie ma charakteru zawodowego (art. 385⁵ Kodeksu cywilnego, art. 7aa ustawy o prawach konsumenta).
- **Treści użytkownika**: wszystko, co użytkownik publikuje w Aplikacji: opisy salonu i usług, zdjęcia w galerii, opinie i odpowiedzi na opinie.

## 3. Co to jest MyHelper

MyHelper to aplikacja internetowa:
- **dla salonów:** kalendarz wizyt, kartoteka klientów, usługi, pracownicy, rezerwacja online, powiadomienia SMS dla klientów (obecnie niedostępne, pkt 12.4), zadatki BLIK na telefon salonu (obecnie niedostępne, pkt 8.2), opinie, galeria, zdjęcia pracy z wizyt (pkt 11.9), ogłaszanie wolnych terminów i wiadomości e-mail o nich do klientów, którzy się na nie zgodzili (pkt 11.10), podstawowe raporty. Salon może też włączyć w ustawieniach moduły dodatkowe: magazyn, rabaty i kody rabatowe, listę oczekujących, bony podarunkowe i raporty zaawansowane;
- **dla klientów salonów:** wyszukanie salonu, rezerwacja wizyty (z kontem albo jako gość), podgląd i odwołanie wizyt w portalu klienta, ulubione salony, lista oczekujących, opinie, decyzja o zgodzie na zdjęcie z wizyty i jej wycofanie przez link z wiadomości, wiadomości o wolnych terminach po wyrażeniu zgody, zamówienie bonu podarunkowego salonu;
- **dla każdego, bez konta:** darmowe narzędzia dla salonów (niżej, „Darmowe narzędzia bez konta”).

Zakres usługi to funkcje opisane powyżej, funkcje AI według planu salonu (pkt 12.4–12.9) oraz darmowe narzędzia bez konta opisane niżej.

### Darmowe narzędzia bez konta

Na stronie \`/narzedzia\` każdy może bezpłatnie, bez konta i bez podawania e-maila, korzystać z narzędzi dla salonów:
- **generator cennika:** z wpisanych usług, cen i czasu trwania układa cennik do pobrania jako PDF i grafikę. Działa w przeglądarce. Usługi zapamiętuje w tej przeglądarce tylko wtedy, gdy klikniesz „Zrób z tego stronę rezerwacji”, żeby po rejestracji przenieść je do kreatora salonu (Polityka prywatności, pkt 8);
- **kalkulator pustych terminów:** z wpisanych liczb szacuje, ile salon traci na pustych terminach i nieodbytych wizytach. Działa w przeglądarce i niczego nie zapisuje;
- **opis profilu z AI:** z wpisanej specjalności, miasta, kilku słów o salonie i wybranego tonu model AI (Gemini w usłudze Google Cloud Vertex AI) przygotowuje trzy propozycje krótkiego opisu profilu, np. na Instagram.

1. Umowa o korzystanie z narzędzia zaczyna się, gdy zaczynasz go używać, i kończy się, gdy zamykasz stronę narzędzia. Możesz przestać z niego korzystać w każdej chwili.
2. **Propozycje z AI są tylko propozycjami.** Model może się pomylić, np. dopisać coś, czego salon nie oferuje. Sprawdź tekst przed publikacją.
3. Wynik narzędzia zależy od wpisanych danych. Wynik kalkulatora to szacunek. Nie gwarantujemy, że cennik, wynik kalkulatora albo opis profilu przyniosą salonowi klientów lub przychód.
4. W opisie profilu nie wpisuj danych klientów ani numerów telefonów: tekst trafia do modelu AI (Polityka prywatności, pkt 2).
5. Opis profilu przygotujesz najwyżej 3 razy na dobę z jednego połączenia internetowego. Wszyscy użytkownicy mają też wspólny limit dzienny. Po jego wyczerpaniu narzędzie jest niedostępne do odnowienia limitu.

## 4. Wymagania techniczne

Potrzebujesz aktualnej przeglądarki internetowej z włączoną obsługą cookie i JavaScriptu oraz dostępu do internetu. Do rezerwacji potrzebny jest polski numer telefonu komórkowego (9 cyfr, opcjonalnie z +48).

## 5. Szczególne zagrożenia związane z korzystaniem z usługi

Korzystanie z usług przez internet wiąże się z zagrożeniami. Uprzedzamy o tych, które dotyczą MyHelper:
1. **Phishing.** Ktoś może podszyć się pod MyHelper albo salon w e-mailu lub SMS-ie. Nigdy nie prosimy o hasło ani o kod BLIK. Wpisuj adres Aplikacji ręcznie. Podejrzaną wiadomość prześlij na kontakt@nordsignal.cc.
2. **Wspólne komputery w salonie.** Sesja wygasa po 15 minutach bezczynności, ale do tego czasu konto jest otwarte. Wylogowuj się po pracy. Niewysłany szkic formularza zostaje w przeglądarce i może go zobaczyć następna osoba (Polityka prywatności, pkt 8).
3. **Widoczność numeru BLIK.** Numer telefonu salonu do wpłat BLIK widzi każda osoba, która zarezerwuje wizytę z zadatkiem, także gość bez konta. Nie sprawdzamy tożsamości rezerwujących. Numer może więc trafić do kogoś, kto rezerwuje tylko po to, żeby go poznać. Zalecamy numer służbowy.
4. **Fałszywe rezerwacje.** Ktoś może zarezerwować wizytę na cudzy numer telefonu. Ograniczamy to limitem liczby rezerwacji składanych w krótkim czasie bez logowania, a gdy działają zadatki, także limitami rezerwacji z zadatkiem (pkt 8.2.7). Nie wykluczymy tego całkowicie.
5. **Złośliwe oprogramowanie i słabe hasła.** Używaj aktualnej przeglądarki i systemu oraz własnego, niepowtarzalnego hasła. Nie udostępniaj go innym.

## 6. Zawarcie i rozwiązanie umowy

1. **Konto klienta (bezpłatne).** Umowę o prowadzenie konta zawieramy, gdy zakładasz konto i akceptujesz regulamin. Umowa jest zawarta na czas nieokreślony. Możesz ją rozwiązać w każdej chwili, bez podania przyczyny i bez kosztów, pisząc na kontakt@nordsignal.cc. Konto usuwamy w ciągu miesiąca od prośby. Aplikacja nie ma dziś przycisku usunięcia konta.
2. **Rezerwacja gościa.** Rezerwując wizytę bez konta, akceptujesz regulamin w zakresie rezerwacji (pkt 8). Umowa dotyczy jednej rezerwacji i kończy się z jej wykonaniem albo odwołaniem.
3. **Konto salonu.** Umowę zawieramy przy zakładaniu salonu, gdy salon akceptuje regulamin i, osobnym polem, umowę powierzenia przetwarzania danych (pkt 11.1). Do zawarcia umowy nie wymagamy oświadczenia o zawodowym charakterze umowy. Umowa jest zawarta na czas nieokreślony.
4. **Wypowiedzenie przez salon.** Salon może wypowiedzieć umowę w każdej chwili, bez kosztów, pisząc na kontakt@nordsignal.cc. Umowa kończy się z dniem otrzymania wypowiedzenia, chyba że salon wskaże późniejszy termin.
5. **Wypowiedzenie przez nas.** Możemy wypowiedzieć umowę z ważnej przyczyny, z 30-dniowym okresem wypowiedzenia, przesyłając uzasadnienie e-mailem. Ważne przyczyny to: zakończenie świadczenia usługi MyHelper, zmiana przepisów uniemożliwiająca świadczenie usługi, uporczywe naruszanie regulaminu mimo wezwania. Przy rażącym naruszeniu regulaminu (pkt 15) możemy rozwiązać umowę ze skutkiem natychmiastowym, z uzasadnieniem (pkt 16.4).
6. **Dane po rozwiązaniu umowy z salonem.** Przez 30 dni od zakończenia umowy salon może zażądać na kontakt@nordsignal.cc kopii swoich danych (m.in. kartoteka, wizyty, historia powiadomień i zapisane zgody klientów) w formacie CSV. Przekażemy ją w ciągu 14 dni od żądania. Po tym okresie usuwamy dane salonu w ciągu 30 dni, a z kopii zapasowych najpóźniej po upływie ich okresu przechowywania (Polityka prywatności, pkt 6).

## 7. Konto

1. Konto zakładasz, podając imię i nazwisko, adres e-mail i hasło (co najmniej 8 znaków). Logowanie kontem Google jest dziś wyłączone.
2. Adres e-mail potwierdzasz linkiem z wiadomości.
3. Sesja wygasa po 15 minutach bezczynności.
4. Jedno konto właściciela to jeden salon.
5. Nie udostępniaj hasła innym osobom. Pracownicy salonu dostają własne konta z rolą nadaną przez właściciela.
6. Zmianę imienia, adresu e-mail albo telefonu w koncie wykonujemy na prośbę wysłaną na kontakt@nordsignal.cc, w ciągu miesiąca.

## 8. Klienci salonów

### 8.1. Rezerwacja wizyty
1. Rezerwujesz wizytę w konkretnym salonie. Umowę o usługę (np. zabieg, strzyżenie) zawierasz **z salonem, nie z MyHelper**. MyHelper udostępnia tylko narzędzie do rezerwacji. Dla klienta jest ono bezpłatne.
2. Jako gość podajesz imię i nazwisko oraz numer telefonu. Gdy wysyłka SMS będzie dostępna (pkt 3), na ten numer dostaniesz SMS z potwierdzeniem. Po włączeniu zadatków (obecnie niedostępne, pkt 8.2) SMS będzie zawierał też dane wpłaty, jeśli salon wymaga zadatku.
3. Podawaj tylko własny numer telefonu albo numer osoby, która się na to zgodziła.
4. Wizytę odwołasz w portalu klienta albo kontaktując się z salonem.
5. Zapis na listę oczekujących zakłada Twoją kartotekę w tym salonie (Polityka prywatności, pkt 2). Powiadomienia SMS z listy oczekujących nie wychodzą między 21:00 a 8:00.

### 8.2. Zadatek BLIK na telefon salonu
Zadatki są obecnie niedostępne. Salon nie może w Aplikacji wymagać zadatku, a rezerwacja przez Aplikację nie wymaga wpłaty i nie pokazuje danych do przelewu. Do czasu włączenia zadatków nie stosuje się tego punktu ani pkt 5.3, 11.4 i 11.5. Zadatki włączymy tylko zmianą regulaminu w trybie pkt 19. Zmiana nie obejmie rezerwacji złożonych przed jej wejściem w życie (pkt 19.4).

1. Salon może wymagać zadatku za wizytę. Kwotę wylicza Aplikacja według ustawień salonu.
2. Zasady zadatku i odwołania wizyty ustala salon i powinien Ci je przekazać przed rezerwacją. Jeśli salon ich nie określił, zadatek działa według art. 394 Kodeksu cywilnego. Gdy nie przyjdziesz na wizytę z przyczyn, za które odpowiadasz, salon może zatrzymać zadatek. Gdy wizyta nie dojdzie do skutku z przyczyn, za które odpowiada salon, możesz żądać zwrotu dwukrotności zadatku. Gdy umowa zostanie rozwiązana albo wizyta nie dojdzie do skutku z przyczyn, za które nikt nie odpowiada lub odpowiadają obie strony, zadatek wraca do Ciebie. Jeśli jesteś konsumentem, Twoje prawa wobec salonu wynikają z ustawy o prawach konsumenta. Zasady salonu ich nie ograniczają.
3. Zadatek wpłacasz **przelewem BLIK na numer telefonu podany przez salon**. Numer, kwotę i tytuł przelewu zobaczysz na ekranie po rezerwacji i w SMS-ie.
4. **Pieniądze trafiają bezpośrednio do salonu, poza MyHelper.** MyHelper nie przyjmuje, nie przechowuje ani nie zwraca tych pieniędzy i nie jest stroną tej płatności. Płatność zadatku kartą jest wyłączona.
5. Wpłatę potwierdza salon, oznaczając ją w Aplikacji. Do tego czasu wizyta czeka na zadatek.
6. Zwroty i spory dotyczące zadatku rozstrzygasz z salonem. Za błędy samej Aplikacji (np. źle wyliczoną kwotę zadatku) odpowiadamy wobec salonu na zasadach z pkt 17.
7. Aby chronić salony przed nadużyciami, Aplikacja ogranicza liczbę niewpłaconych rezerwacji z zadatkiem z jednego numeru telefonu albo konta w salonie w ciągu doby oraz łączną liczbę rezerwacji z zadatkiem w salonie w ciągu doby.

### 8.3. Opinie
1. Opinię o wizycie może wystawić **tylko zalogowany klient, który zarezerwował tę wizytę ze swojego konta, i dopiero gdy salon oznaczy wizytę jako zrealizowaną.** Gość bez konta nie wystawia opinii. Do jednej wizyty można wystawić jedną opinię.
2. W ten sposób sprawdzamy, że opinia pochodzi od osoby, która zarezerwowała wizytę. Nie sprawdzamy w inny sposób, czy usługa została wykonana. Polegamy na oznaczeniu wizyty przez salon.
3. **Opinia jest publiczna z imieniem i pierwszą literą nazwiska autora.** Informację o tym zobaczysz przy formularzu opinii.
4. Opinia staje się publiczna **dopiero po akceptacji przez salon.** Salon może opinię zaakceptować, odrzucić albo na nią odpowiedzieć. **Odrzucenie jest ostateczne: odrzuconej opinii salon nie może później opublikować.** Salon może odrzucić opinię tylko wtedy, gdy: narusza prawo albo pkt 15, nie dotyczy tej wizyty, zawiera dane osobowe innych osób albo treści obraźliwe. Salon nie może odrzucić opinii tylko dlatego, że jest negatywna.
5. Gdy salon usunie Twoją kartotekę, usuwamy komentarz i dane autora opinii. Zostaje sama ocena.
6. Opinia ma opisywać Twoje rzeczywiste doświadczenie. Nie wolno wystawiać opinii za wynagrodzeniem ani na prośbę salonu w zamian za korzyść.
7. Opinię, która narusza prawo albo regulamin, możesz zgłosić (pkt 16.3).

### 8.4. Reklamacje i odstąpienie dla klientów
Reklamacje: pkt 18. Konto klienta jest bezpłatne i możesz je rozwiązać w każdej chwili (pkt 6.1). Prawo odstąpienia opisuje pkt 14.

## 9. Opłaty dla klientów

Korzystanie z Aplikacji przez klientów salonów jest bezpłatne. Cenę usługi salonu i zadatek ustala salon (zadatki obecnie niedostępne, pkt 8.2).

## 10. Dostęp salonu do Aplikacji

Salon korzysta z panelu, w którym prowadzi kalendarz, kartotekę, usługi i pracowników. Dane kontaktowe, które salon poda w ustawieniach (telefon, e-mail, adres), są widoczne publicznie na liście salonów. Salon sam decyduje, które z nich wpisze.

## 11. Obowiązki salonu

1. Salon jest administratorem danych swoich klientów i pracowników. MyHelper przetwarza je w imieniu salonu na podstawie [umowy powierzenia przetwarzania danych](/dpa). Umowa jest załącznikiem nr 2 do regulaminu. Salon akceptuje ją przy zakładaniu salonu osobnym polem. Nową wersję umowy salon akceptuje w panelu, na ekranie importu klientów. Zapisujemy wersję, datę akceptacji i konto, które ją złożyło.
2. Salon informuje swoich klientów o przetwarzaniu ich danych i ma podstawę prawną do danych wpisywanych do kartoteki. **Informacje o zdrowiu (np. alergie) salon zapisuje tylko za wyraźną zgodą klienta** i zaznacza ją w polu zgody w kartotece.
3. Salon nie wpisuje do pól tekstowych więcej danych, niż potrzebuje.
4. Salon, który zapisuje numer BLIK, potwierdza, że numer zobaczy każda osoba rezerwująca wizytę z zadatkiem, także gość, na ekranie i w SMS-ie. Numer można usunąć w ustawieniach. Nie znika on wtedy z SMS-ów już wysłanych ani z historii powiadomień.
5. Salon, który wymaga zadatku, przekazuje klientom przed rezerwacją swoje zasady zadatku i odwołania wizyty, np. w opisie salonu albo usługi.
6. Salon oznacza wizytę jako zrealizowaną zgodnie z faktami, bo od tego zależy możliwość wystawienia opinii. Salon moderuje opinie według zasad z pkt 8.3.4.
7. Salon odpowiada za treści, które publikuje: nazwę, opisy usług, zdjęcia w galerii i odpowiedzi na opinie. Publikując zdjęcia z wizerunkiem klienta, salon musi mieć jego zgodę.
8. Salon odpowiada za prawdziwość danych kontaktowych klientów wpisanych do kartoteki oraz za zgody klientów, w tym zgody na zdjęcia, zbierane przez jego personel. Prośba o zgodę wysłana na adres, który nie należy do klienta, narusza regulamin.
9. Salon robi zdjęcie pracy w Aplikacji tylko za wiedzą i zgodą klienta. Przy robieniu zdjęcia informuje klienta, że administratorem zdjęcia jest salon, po co jest zdjęcie, że bez zgody klienta zostanie usunięte najpóźniej po 30 dniach i że klient dostanie e-mailem link z pytaniem o zgodę. Funkcja nie służy do zdjęć, które pokazują stan zdrowia (np. zmiany skórne, blizny, objawy chorób). Zdjęcie w mediach społecznościowych salon pokazuje tylko za zgodą klienta wyrażoną przez link i usuwa je stamtąd po wycofaniu zgody.
10. Wiadomości o wolnych terminach są informacją handlową salonu. Salon jest ich nadawcą i odpowiada za ich treść. Aplikacja wysyła je tylko do klientów z aktywną zgodą na dany kanał, z linkiem wypisania i w limitach, których salon nie może zmienić. Zgodę w karcie klienta salon zapisuje tylko na prośbę klienta, po przeczytaniu mu jej treści.

## 12. Okres próbny, plany i opłaty (salon)

1. Po założeniu salonu zaczyna się bezpłatny okres próbny trwający 14 dni. Po jego końcu panel salonu przechodzi w tryb tylko do odczytu.
2. W czasie pilotażu nie pobieramy opłat przez Aplikację. Dalsze bezpłatne korzystanie po okresie próbnym ustalamy z salonem e-mailem i wtedy przedłużamy dostęp.
3. Płatną subskrypcję wprowadzimy tylko nową wersją regulaminu (pkt 19). Nie obciążymy salonu żadną opłatą bez jego wyraźnej zgody na cenę i warunki płatności.
4. **Plany.** Salon korzysta z planu Basic albo Pro. Cena planu Basic to 49 zł netto miesięcznie, a planu Pro 79 zł netto miesięcznie. Ceny dotyczą płatnej subskrypcji, którą możemy wprowadzić tylko w trybie pkt 12.3. W czasie pilotażu nie pobieramy opłat za żaden plan. Ceny planów nie obejmują powiadomień SMS. Powiadomienia SMS uruchomimy tylko zmianą regulaminu w trybie pkt 19, która poda ich koszt i sposób rozliczenia.
5. **Plan Basic** obejmuje funkcje z pkt 3 oraz funkcje AI: wyszukiwanie, opis usługi i podpis zdjęcia, łącznie do 100 wywołań w miesiącu kalendarzowym, a także poprawianie zdjęć poza tym limitem.
6. **Plan Pro** obejmuje wszystko z planu Basic oraz pozostałe funkcje AI: asystenta (rozmowa o danych salonu), analizę trendów, rekomendacje i podsumowanie wizyty. Użycie AI w planie Pro ma miesięczny limit.
7. **Po wykorzystaniu limitu** funkcje AI objęte limitem są niedostępne do końca miesiąca kalendarzowego i wracają 1. dnia następnego miesiąca (według czasu polskiego). Pozostałe funkcje Aplikacji działają bez zmian.
8. **Podsumowanie wizyty** jest domyślnie wyłączone. Włącza je właściciel salonu w ustawieniach, po przeczytaniu ostrzeżenia: funkcja przekazuje notatki z wizyty do Google Cloud (usługa Vertex AI), a Google może przechowywać te dane do 90 dni w Unii Europejskiej w celu wykrywania nadużyć. Szczegóły opisują [umowa powierzenia](/dpa) (§ 4 ust. 5–7) i [Polityka prywatności](/privacy).
9. **Wyłączenie AI.** W czasie pilotażu funkcje AI mogą być wyłączone dla wszystkich planów, także dla planu Pro. Wyłączenie nie zmienia pozostałych funkcji Aplikacji.
10. **Zmiana planu.** Okres próbny salon zaczyna na planie Basic. Zmianę planu w czasie pilotażu salon zgłasza e-mailem na kontakt@nordsignal.cc. Zmianę wykonujemy ręcznie i potwierdzamy e-mailem z warunkami nowego planu.

## 13. Zmiany zakresu usługi

Zmieniamy funkcje Aplikacji, gdy wymaga tego bezpieczeństwo, zmiana prawa albo rozwój usługi. Zmiana, która istotnie i niekorzystnie wpływa na salon, podlega zasadom z pkt 19.

## 14. Odstąpienie od umowy

1. **Kto może odstąpić.** Konsument oraz przedsiębiorca na prawach konsumenta mogą odstąpić od umowy zawartej przez internet w ciągu **14 dni od jej zawarcia**, bez podania przyczyny i bez kosztów.
2. **Jak odstąpić.** Wystarczy wysłać przed upływem terminu jednoznaczne oświadczenie na kontakt@nordsignal.cc albo na adres z pkt 1. Możesz użyć wzoru formularza z załącznika nr 1, ale nie musisz. Potwierdzimy otrzymanie oświadczenia e-mailem.
3. **Skutek.** Umowę uważa się za niezawartą. Konto i salon są bezpłatne (pkt 9 i 12), więc nie ma płatności do zwrotu.

## 15. Zakazane działania

Nie wolno:
- rezerwować wizyt fikcyjnych ani na cudzy numer telefonu bez zgody tej osoby;
- rezerwować wizyt po to, żeby zebrać numery BLIK salonów;
- obchodzić limitów i zabezpieczeń Aplikacji;
- uzyskiwać dostępu do danych innego salonu;
- publikować treści bezprawnych, m.in. naruszających dobra osobiste, prawa autorskie albo wizerunek bez zgody, nawołujących do nienawiści, a także fałszywych opinii;
- wystawiać opinii niezgodnych z rzeczywistym doświadczeniem.

## 16. Treści użytkowników i moderacja (DSA)

1. **Co przechowujemy i publikujemy.** Przechowujemy i publikujemy treści użytkowników: opisy salonów i usług, zdjęcia w galerii, opinie i odpowiedzi na opinie. Nie sprawdzamy ich z góry. Wyjątkiem są opinie, które przed publikacją akceptuje salon (pkt 8.3).
2. **Co usuwamy.** Usuwamy albo blokujemy dostęp do treści bezprawnych i naruszających pkt 15. Możemy też ograniczyć widoczność treści albo zablokować konto użytkownika, który uporczywie je publikuje. Decyzje podejmuje człowiek: właściciel MyHelper. Nie stosujemy automatycznej moderacji.
3. **Zgłoszenie treści.** Każdy może zgłosić treść, którą uważa za bezprawną, e-mailem na kontakt@nordsignal.cc. Zgłoszenie powinno zawierać: uzasadnienie, dlaczego treść jest bezprawna; dokładny adres (URL) treści; imię i nazwisko oraz e-mail zgłaszającego (nie dotyczy zgłoszeń wykorzystywania seksualnego dzieci); oświadczenie, że zgłoszenie jest zgodne z prawdą według najlepszej wiedzy zgłaszającego. Potwierdzimy otrzymanie zgłoszenia i poinformujemy o decyzji oraz o możliwości odwołania.
4. **Uzasadnienie decyzji.** Gdy usuwamy albo ograniczamy treść, blokujemy albo zawieszamy konto, przesyłamy osobie, której to dotyczy, uzasadnienie: co zrobiliśmy i w jakim zakresie, na podstawie jakich faktów, czy decyzja wynika ze zgłoszenia, jaki przepis albo punkt regulaminu naruszono i jak się odwołać.
5. **Odwołanie.** Od decyzji z pkt 16.3–16.4 możesz się odwołać w ciągu 6 miesięcy, pisząc na kontakt@nordsignal.cc. Odwołanie rozpatruje człowiek w ciągu 14 dni. Możesz też skorzystać z pozasądowego organu rozstrzygania sporów certyfikowanego na podstawie DSA albo z drogi sądowej.
6. **Nadużycia zgłoszeń.** Jeśli ktoś często wysyła oczywiście bezpodstawne zgłoszenia, możemy po uprzedzeniu na pewien czas przestać je rozpatrywać.

## 17. Dostępność i odpowiedzialność

1. Dbamy o to, żeby Aplikacja działała bez przerw. Planowane przerwy techniczne zapowiadamy w Aplikacji albo e-mailem co najmniej 24 godziny wcześniej. Awarii nie da się zapowiedzieć.
2. SMS-y wysyłamy przez zewnętrznego dostawcę. Nie odpowiadamy za opóźnienia po stronie operatorów telefonii.
3. Nie jesteśmy stroną umów między klientem a salonem (usługa salonu, zadatek). Nie zwalnia nas to z odpowiedzialności za działanie samej Aplikacji.
4. **Wobec konsumentów i przedsiębiorców na prawach konsumenta** odpowiadamy na zasadach ogólnych, bez ograniczeń.
5. **Wobec pozostałych salonów** odpowiadamy za szkody z niewykonania lub nienależytego wykonania umowy do wyższej z dwóch kwot: łącznej kwoty opłat, które salon zapłacił nam w ciągu 12 miesięcy przed zdarzeniem, które wywołało szkodę, albo 500 zł. Ograniczenie nie dotyczy szkód wyrządzonych umyślnie ani z rażącego niedbalstwa.

## 18. Reklamacje

1. Reklamację dotyczącą działania Aplikacji wyślij na kontakt@nordsignal.cc albo na adres z pkt 1. Opisz problem i podaj adres e-mail konta, jeśli je masz.
2. Odpowiadamy e-mailem **w ciągu 14 dni** od otrzymania reklamacji. **Jeśli nie odpowiemy w tym terminie, reklamację uważa się za uznaną.** Ta zasada dotyczy wszystkich: klientów i salonów. Jeśli nie uwzględnimy reklamacji konsumenta, w odpowiedzi poinformujemy, czy zgadzamy się na pozasądowe rozwiązanie sporu.
3. Reklamacje usługi salonu (zabieg, zadatek) kieruj do salonu.
4. Konsument może skorzystać z pozasądowych sposobów rozwiązywania sporów, np. zwrócić się do miejskiego albo powiatowego rzecznika konsumentów albo do wojewódzkiego inspektoratu Inspekcji Handlowej.

## 19. Zmiany regulaminu

1. Możemy zmienić regulamin tylko z ważnej przyczyny. Ważne przyczyny to: zmiana przepisów prawa albo ich wykładni przez sądy lub organy; decyzja lub zalecenie organu; konieczność zapewnienia bezpieczeństwa Aplikacji lub danych; zmiana dostawców usług, na których opiera się Aplikacja; wprowadzenie nowych funkcji albo wycofanie funkcji; wprowadzenie płatnej subskrypcji albo zmiana jej ceny z powodu zmiany kosztów świadczenia usługi.
2. O zmianie informujemy e-mailem co najmniej **15 dni** przed jej wejściem w życie i podajemy treść zmian.
3. Jeśli nie akceptujesz zmian, możesz wypowiedzieć umowę przed ich wejściem w życie, bez kosztów.
4. Zmiana nie dotyczy rezerwacji złożonych przed jej wejściem w życie.

## 20. Postanowienia końcowe

1. Zasady przetwarzania danych opisuje [Polityka prywatności](/privacy).
2. Prawo właściwe: polskie. Wybór prawa nie pozbawia konsumenta ochrony, którą dają mu bezwzględnie obowiązujące przepisy jego kraju.
3. Regulamin jest dostępny bezpłatnie pod adresem \`/terms\` przed zawarciem umowy, w formie, która pozwala go pobrać, zapisać i wydrukować.
4. Załączniki: nr 1, wzór formularza odstąpienia od umowy; nr 2, [umowa powierzenia przetwarzania danych](/dpa) (dla salonów).

---

## Załącznik nr 1. Wzór formularza odstąpienia od umowy

(formularz ten należy wypełnić i odesłać tylko w przypadku chęci odstąpienia od umowy)

Adresat: AMD Dariusz Gradzik, ul. T. Kościuszki 19, 72-200 Nowogard, e-mail: kontakt@nordsignal.cc, telefon: +48 669 149 383

Ja/My(*) niniejszym informuję/informujemy(*) o moim/naszym odstąpieniu od umowy o świadczenie następującej usługi: MyHelper, [konto salonu / konto klienta](*)

Data zawarcia umowy: ……………………

Imię i nazwisko konsumenta(-ów): ……………………

Adres konsumenta(-ów): ……………………

Adres e-mail konta: ……………………

Podpis konsumenta(-ów) (tylko jeżeli formularz jest przesyłany w wersji papierowej): ……………………

Data: ……………………

(*) Niepotrzebne skreślić.
`;

/**
 * Zmiany w wersji z płatną subskrypcją: daty wersji, ceny brutto, płatność
 * i odnowienie przez Stripe, przechowywanie faktur po końcu umowy, brak
 * płatności, zmiana planu, rezygnacja, faktura VAT i zwrot przy odstąpieniu,
 * zakres planów Basic i Pro (limit osób przyjmujących klientów, moduły Pro,
 * recepcja bez rezerwacji).
 *
 * Data w nagłówku to dzień wdrożenia; ta sama data stoi w `PAID_DOCS_VERSION`
 * (`src/lib/legal/documents.ts`), a pilnuje tego legal-paid-terms.test.ts.
 */
const PAID_TERMS_CHANGES: readonly LegalTextChange[] = [
  [
    "Wersja: 10.12.2026 · obowiązuje od: 10.12.2026",
    "Wersja: 11.12.2026 · obowiązuje od: 11.12.2026",
  ],
  [
    "funkcje AI według planu salonu (pkt 12.4–12.9)",
    "funkcje AI według planu salonu (pkt 12.4–12.8; zakres planów Basic i Pro opisują pkt 12.5 i 12.6)",
  ],
  [
    "kalendarz wizyt, kartoteka klientów, usługi, pracownicy, rezerwacja online",
    "kalendarz wizyt, kartoteka klientów, usługi, pracownicy (u osób z rolą recepcji nie rezerwuje się wizyt; w planie Basic najwyżej 2 osoby przyjmujące klientów, pkt 12.5), rezerwacja online",
  ],
  [
    "podstawowe raporty. Salon może też włączyć w ustawieniach moduły dodatkowe: magazyn, rabaty i kody rabatowe, listę oczekujących, bony podarunkowe i raporty zaawansowane;",
    "podstawowe raporty. Salon może też włączyć w ustawieniach moduły dodatkowe: listę oczekujących i bony podarunkowe, a w planie Pro i w okresie próbnym także magazyn, rabaty i kody rabatowe oraz raporty zaawansowane (pkt 12.6);",
  ],
  [
    "Nigdy nie prosimy o hasło ani o kod BLIK.",
    "Nigdy nie prosimy o hasło, kod BLIK ani dane karty. Dane karty wpisujesz tylko na stronie płatności Stripe (pkt 12.3).",
  ],
  [
    "Umowa kończy się z dniem otrzymania wypowiedzenia, chyba że salon wskaże późniejszy termin.",
    "Umowa kończy się z dniem otrzymania wypowiedzenia, chyba że salon wskaże późniejszy termin. Z końcem umowy kończy się też płatna subskrypcja i nie pobieramy kolejnych opłat.",
  ],
  [
    "możemy rozwiązać umowę ze skutkiem natychmiastowym, z uzasadnieniem (pkt 16.4).",
    "możemy rozwiązać umowę ze skutkiem natychmiastowym, z uzasadnieniem (pkt 16.4). Gdy umowa kończy się z naszej inicjatywy, zwracamy część opłaty za czas po jej zakończeniu.",
  ],
  [
    "a z kopii zapasowych najpóźniej po upływie ich okresu przechowywania (Polityka prywatności, pkt 6).",
    "a z kopii zapasowych najpóźniej po upływie ich okresu przechowywania (Polityka prywatności, pkt 6). Wyjątek: faktury za plan i historię płatności przechowujemy 5 lat od końca roku, w którym minął termin zapłaty podatku z danej faktury, bo tego wymagają przepisy podatkowe.",
  ],
  [
    "1. Po założeniu salonu zaczyna się bezpłatny okres próbny trwający 14 dni. Po jego końcu panel salonu przechodzi w tryb tylko do odczytu.",
    "1. Po założeniu salonu zaczyna się bezpłatny okres próbny trwający 14 dni. Po jego końcu panel salonu przechodzi w tryb tylko do odczytu, chyba że salon kupił plan. W trybie tylko do odczytu salon widzi swoje dane, ale nie dodaje nowych wizyt, a klienci nie zarezerwują wizyty online. Magazyn, rabaty i kody rabatowe oraz raporty zaawansowane są w tym trybie ukryte. Dane salonu zostają, także dane tych modułów, które wracają po zakupie planu Pro.",
  ],
  [
    "2. W czasie pilotażu nie pobieramy opłat przez Aplikację. Dalsze bezpłatne korzystanie po okresie próbnym ustalamy z salonem e-mailem i wtedy przedłużamy dostęp.",
    "2. **Zakup planu.** Salon kupuje plan w panelu, w okresie próbnym albo po nim, także w trybie tylko do odczytu. Przed zakupem salon podaje dane do faktury i akceptuje regulamin, w tym cenę i warunki płatności.",
  ],
  [
    "3. Płatną subskrypcję wprowadzimy tylko nową wersją regulaminu (pkt 19). Nie obciążymy salonu żadną opłatą bez jego wyraźnej zgody na cenę i warunki płatności.",
    "3. **Płatność i odnowienie.** Płatność kartą obsługuje operator płatności Stripe. Salon płaci z góry za każdy okres miesięczny, liczony od dnia zakupu. Zakup planu w okresie próbnym kończy okres próbny. Subskrypcja odnawia się automatycznie co miesiąc, a Stripe pobiera opłatę z karty na początku każdego okresu, aż do rezygnacji (pkt 12.11). Nie obciążymy salonu żadną opłatą bez jego wyraźnej zgody na cenę i warunki płatności.",
  ],
  [
    "4. **Plany.** Salon korzysta z planu Basic albo Pro. Cena planu Basic to 49 zł netto miesięcznie, a planu Pro 79 zł netto miesięcznie. Ceny dotyczą płatnej subskrypcji, którą możemy wprowadzić tylko w trybie pkt 12.3. W czasie pilotażu nie pobieramy opłat za żaden plan. Ceny planów nie obejmują powiadomień SMS.",
    `4. **Plany i ceny.** Salon korzysta z planu Basic albo Pro. Cena planu Basic to ${planGrossWithNetText(PLANS.basic.priceMonthly)} miesięcznie, a planu Pro ${planGrossWithNetText(PLANS.pro.priceMonthly)} miesięcznie. Ceny planów nie obejmują powiadomień SMS.`,
  ],
  [
    "5. **Plan Basic** obejmuje funkcje z pkt 3 oraz funkcje AI: wyszukiwanie, opis usługi i podpis zdjęcia, łącznie do 100 wywołań w miesiącu kalendarzowym, a także poprawianie zdjęć poza tym limitem.",
    "5. **Plan Basic** obejmuje funkcje z pkt 3 poza magazynem, rabatami i kodami rabatowymi oraz raportami zaawansowanymi, dla najwyżej 2 osób przyjmujących klientów. Raporty podstawowe to przychody, popularność usług, popularność pracowników i źródła rezerwacji. Osoba przyjmująca klientów to aktywna osoba w module Pracownicy z rolą inną niż recepcja. Właściciel salonu liczy się do limitu, gdy ma tam swój wpis. Recepcja nie liczy się do limitu. Gdy salon ma już 2 takie osoby, w planie Basic nie doda kolejnej, nie przywróci osoby nieaktywnej i nie zmieni roli recepcji na przyjmującą klientów. Plan Basic obejmuje też funkcje AI: wyszukiwanie, opis usługi i podpis zdjęcia, łącznie do 100 wywołań w miesiącu kalendarzowym, a także poprawianie zdjęć poza tym limitem.",
  ],
  [
    "6. **Plan Pro** obejmuje wszystko z planu Basic oraz pozostałe funkcje AI: asystenta (rozmowa o danych salonu), analizę trendów, rekomendacje i podsumowanie wizyty. Użycie AI w planie Pro ma miesięczny limit.",
    "6. **Plan Pro** obejmuje wszystko z planu Basic, bez limitu liczby osób przyjmujących klientów, a także magazyn (w tym odejmowanie zużytych materiałów przy zakończeniu wizyty), rabaty i kody rabatowe, raporty zaawansowane oraz pozostałe funkcje AI: asystenta (rozmowa o danych salonu), analizę trendów, rekomendacje i podsumowanie wizyty. Użycie AI w planie Pro ma miesięczny limit.",
  ],
  [
    "9. **Wyłączenie AI.** W czasie pilotażu funkcje AI mogą być wyłączone dla wszystkich planów, także dla planu Pro. Wyłączenie nie zmienia pozostałych funkcji Aplikacji.",
    "9. **Brak płatności.** Gdy płatność za kolejny okres się nie uda, salon ma 7 dni na zapłatę, np. po zmianie karty. Przez te dni działa pełny dostęp. Potem panel przechodzi w tryb tylko do odczytu, a dane salonu zostają. Pełny dostęp wraca po opłaceniu planu.",
  ],
  [
    "10. **Zmiana planu.** Okres próbny salon zaczyna na planie Basic. Zmianę planu w czasie pilotażu salon zgłasza e-mailem na kontakt@nordsignal.cc. Zmianę wykonujemy ręcznie i potwierdzamy e-mailem z warunkami nowego planu.",
    `10. **Zmiana planu.** W okresie próbnym salon ma funkcje planu Pro bez limitu osób przyjmujących klientów, a funkcje AI w zakresie planu Basic (pkt 12.5). Przy zakupie salon wybiera plan Basic albo Pro. Plan Basic salon kupi, gdy ma najwyżej 2 aktywne osoby przyjmujące klientów (pkt 12.5). Przy większej liczbie odmawiamy zakupu przed płatnością i nic nie pobieramy. O tym, które osoby zostają aktywne, decyduje salon. Liczbę osób sprawdzamy przed przejściem do strony płatności. Jeśli salon doda osobę po tym sprawdzeniu, a przed zakończeniem płatności, plan Basic zacznie działać mimo to: osoby już dodane pracują dalej, ale kolejnej osoby przyjmującej klientów salon nie doda ani nie przywróci, dopóki ma ich 2 lub więcej. Zmianę planu w opłaconej subskrypcji, z Basic na Pro albo z Pro na Basic, salon zgłasza e-mailem na ${SUPPORT_CONTACT}. Przed zmianą wysyłamy e-mail z nową ceną i datą, od której obowiązuje, a przy zmianie na Basic także z listą funkcji, których salon nie będzie miał. Plan zmieniamy dopiero po wyraźnej zgodzie salonu w odpowiedzi na ten e-mail. Na Basic zmieniamy plan tylko wtedy, gdy salon ma najwyżej 2 aktywne osoby przyjmujące klientów. Nowy plan i nowa cena obowiązują od kolejnego okresu rozliczeniowego. Nie pobieramy dopłat i nie zwracamy części opłaty za bieżący okres. Gdy zaczyna działać plan Basic, po okresie próbnym albo po planie Pro, magazyn, rabaty i kody rabatowe oraz raporty zaawansowane przestają być dostępne, a kody rabatowe przestają działać przy rezerwacjach. Dane tych modułów zachowujemy, ale salon ich nie widzi. Wracają po przejściu na Pro albo usuwamy je razem z danymi salonu po rozwiązaniu umowy (pkt 6.6). Wizyty już umówione zostają, także z rabatem naliczonym wcześniej.\n11. **Rezygnacja.** Salon może w każdej chwili zrezygnować z subskrypcji w panelu. Subskrypcja kończy się z końcem opłaconego okresu i nie pobieramy kolejnych opłat. Do tego dnia salon ma pełny dostęp, potem panel przechodzi w tryb tylko do odczytu. Rezygnacja z subskrypcji nie kończy umowy o konto salonu (pkt 6.4).\n12. **Faktura.** Za każdą opłatę wystawiamy fakturę VAT na dane do faktury salonu. Wysyłamy ją e-mailem na adres konta właściciela, w terminie z ustawy o VAT. Potwierdzenie płatności w Aplikacji nie jest fakturą.`,
  ],
  [
    "w ciągu **14 dni od jej zawarcia**, bez podania przyczyny i bez kosztów.",
    "w ciągu **14 dni od jej zawarcia**, bez podania przyczyny i bez kosztów. Przy zakupie planu termin liczymy od dnia zakupu.",
  ],
  [
    "3. **Skutek.** Umowę uważa się za niezawartą. Konto i salon są bezpłatne (pkt 9 i 12), więc nie ma płatności do zwrotu.",
    "3. **Skutek.** Umowę uważa się za niezawartą. Zwracamy wszystkie płatności otrzymane na jej podstawie niezwłocznie, najpóźniej w ciągu 14 dni od otrzymania oświadczenia. Zwrot trafia na kartę, którą salon zapłacił, chyba że zgodzi się na inny sposób. Zwrot nic nie kosztuje. Po odstąpieniu od zakupu planu panel salonu przechodzi w tryb tylko do odczytu, a dane salonu zostają.",
  ],
  [
    "Nową wersję umowy salon akceptuje w panelu, na ekranie importu klientów.",
    "Nową wersję umowy salon akceptuje w panelu, na ekranie importu klientów albo przy zakupie planu.",
  ],
  [
    "MyHelper, [konto salonu / konto klienta](*)",
    "MyHelper, [konto salonu / plan salonu Basic albo Pro / konto klienta](*)",
  ],
];

/** Regulamin z płatną subskrypcją. */
export const TERMS_CONTENT_WITH_PAYMENTS = withLegalChanges(TERMS_CONTENT_WITHOUT_PAYMENTS, PAID_TERMS_CHANGES);

/** Regulamin pokazywany na stronie i akceptowany w Aplikacji. */
export const TERMS_CONTENT = PAID_TERMS_PUBLISHED ? TERMS_CONTENT_WITH_PAYMENTS : TERMS_CONTENT_WITHOUT_PAYMENTS;
