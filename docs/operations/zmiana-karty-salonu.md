# Zmiana karty płatniczej salonu

Właściciel: Felix, dyrektor finansowy. Czynności w panelu Stripe wykonuje Darek.
Przegląd: przed pierwszym odnowieniem płacącego salonu, potem co kwartał i przy każdej zmianie sposobu, w jaki salon płaci. Najbliższy przegląd: 1 marca 2027.

Ta instrukcja opisuje, co robimy, gdy salon musi zapłacić za plan inną kartą niż dotychczas: kiedy to się zdarza, jak Darek wysyła salonowi bezpieczny link, czego nigdy nie przyjmujemy i co sprawdzamy po zmianie. Jest napisana dla osoby, która robi to pierwszy raz.

## Dlaczego robimy to ręcznie

W panelu MyHelper nie ma ekranu do zmiany karty. Salon nie może sam jej podmienić, a my nie mamy własnego formularza na dane karty i nie chcemy go mieć. Dane karty przyjmuje wyłącznie Stripe, na swojej stronie. Dzięki temu numer karty nigdy nie trafia do nas i nie odpowiadamy za jego ochronę.

Skutek: każda zmiana karty to wysłanie salonowi linku do strony Stripe. My nie widzimy numeru karty ani przy wysyłaniu linku, ani po zmianie. Widzimy tylko, że płatność przeszła albo nie.

## Kiedy salon potrzebuje zmiany karty

Są dwa różne przypadki. Warto je odróżnić, bo wymagają innej reakcji.

**Płatność się nie udała.** Karta została odrzucona, skończyły się środki albo karta wygasła. Salon dostaje od nas e-mail o nieudanej płatności z linkiem do faktury w Stripe. Ten link pozwala zapłacić tę jedną fakturę inną kartą. To wystarcza na dziś, ale nie zmienia karty zapisanej przy subskrypcji, więc przy następnym odnowieniu Stripe znów spróbuje obciążyć starą kartę. Jeśli salon zapłacił jednorazowo, a stara karta jest nadal zła, trzeba mu zaproponować stałą zmianę (niżej).

Czas jest ograniczony: zgodnie z punktem 12.9 regulaminu salon ma siedem dni na zapłatę z pełnym dostępem, potem przechodzi w tryb tylko do odczytu. Dane salonu zostają, a pełny dostęp wraca po opłaceniu planu. Dlatego na prośbę salonu o pomoc odpowiadamy tego samego dnia roboczego.

**Salon sam chce zmienić kartę.** Na przykład zmienił bank albo chce płacić kartą firmową. Nic się nie psuje, więc nie ma pośpiechu, ale nie odkładamy tego na później, żeby nie skończyło się nieudaną płatnością przy odnowieniu.

## Jak Darek wysyła salonowi link do zmiany karty

Nazwy w panelu Stripe zmieniają się z czasem, więc poniżej opisujemy sens kroków. Aktualne nazwy Darek sprawdza w dokumentacji Stripe o portalu klienta (Customer portal) i w samym panelu.

**Sposób podstawowy: portal klienta Stripe.** To strona Stripe, na której salon sam podaje nową kartę. Stripe udostępnia ją jako link logowania, który można wysłać klientowi bezpośrednio. Salon wpisuje na niej adres e-mail, a Stripe przysyła mu wiadomość z linkiem, który otwiera portal. Działa to tylko, gdy adres e-mail salonu w Stripe zgadza się z adresem, który salon wpisze. Jeśli wiadomość nie przychodzi, najczęściej adresy się różnią. Darek wyszukuje wtedy klienta w panelu Stripe po adresie z konta salonu i sprawdza, co tam jest zapisane.

1. W panelu Stripe Darek wchodzi do ustawień portalu klienta i sprawdza konfigurację. Włączona ma być wyłącznie możliwość aktualizacji metody płatności. Anulowanie subskrypcji, zmiana planu i inne funkcje zostają wyłączone, bo te sprawy salon załatwia w panelu MyHelper, a portal pozwalałby je obejść. To ustawienie Darek zatwierdza raz, zanim wyśle pierwszy link.
2. Darek kopiuje link logowania do portalu z ustawień portalu.
3. Darek wysyła salonowi ten link zwykłą wiadomością, razem z krótkim wyjaśnieniem: że strona należy do Stripe, że salon wpisuje na niej adres e-mail konta, dostaje od Stripe wiadomość i tam podaje nową kartę. Wzór wiadomości jest niżej.
4. Salon podaje nową kartę wyłącznie na stronie Stripe.

**Sposób awaryjny: link do faktury.** Gdy portal nie jest włączony albo salon ma do zapłacenia jedną konkretną, zaległą fakturę, Darek znajduje tę fakturę w panelu Stripe (w szczegółach klienta) i wysyła salonowi publiczny link do strony faktury, na której można zapłacić kartą. Ten sam link salon dostał w e-mailu o nieudanej płatności. Strona pozwala wybrać inną kartę, ale zapłaci tylko tę fakturę. Stałej zmiany karty w ten sposób nie ma, więc po opłaceniu zalecamy salonowi także portal, jeśli jest włączony.

Linków nie zapisujemy w repozytorium, w zgłoszeniach ani w wiadomościach zespołu. Link do faktury pozwala każdemu, kto go zna, wejść na stronę płatności tej faktury.

## Czego nigdy nie robimy

**Nie przyjmujemy numeru karty ani żadnych jej danych w e-mailu, telefonie, SMS-ie, komunikatorze, na zdjęciu ani w żadnej innej wiadomości.** Dotyczy to numeru, daty ważności i kodu z tyłu karty. Nie wpisujemy ich też sami do panelu Stripe w imieniu salonu. Powód: gdyby numer karty znalazł się w naszej skrzynce lub notatkach, odpowiadalibyśmy za jego ochronę, a skrzynka nie jest do tego przeznaczona. Wyciek skończyłby się dla salonu realną stratą pieniędzy, a dla nas poważnym problemem prawnym.

Gdy salon mimo to prześle dane karty:

1. Nie używamy ich, nawet jeśli salon prosi o „szybkie wpisanie". Nie ma wyjątków od tego zakazu, także w pilnej sprawie.
2. Usuwamy wiadomość nie tylko z głównej skrzynki, ale też z folderów systemowych (wysłane, archiwum, kosz) i z kopii na telefonie, bo skasowanie w programie pocztowym nie zawsze usuwa pozostałe kopie. Usuwamy też zdjęcie i notatkę z telefonu. Nie obiecujemy salonowi nic o kopiach zapasowych dostawcy poczty. Nie przekazujemy wiadomości dalej i nie robimy zrzutu ekranu. Przy rozmowie telefonicznej przerywamy podawanie danych, zanim padnie cały numer, i niczego nie zapisujemy.
3. Odpisujemy salonowi świeżą wiadomością, nie przez „odpowiedz", albo usuwamy cały cytat. Domyślna odpowiedź cytuje wiadomość salonu, więc numer karty wróciłby do nas i do salonu w nowej wiadomości. Odpisujemy uprzejmie i konkretnie: że z powodów bezpieczeństwa nie przyjmujemy danych karty tą drogą, że wiadomość usunęliśmy, że prosimy o zmianę karty przez bezpieczny link od Stripe, który dołączamy. Jeśli salon sam uważa, że dane mogły się dostać w niepowołane ręce, może zgłosić to swojemu bankowi.
4. Informujemy Felixa o zdarzeniu (bez podawania treści danych), a Felix Ryana, który klasyfikuje je według progu poniżej. Liczba takich zdarzeń trafia do przeglądu kwartalnego.

**Próg: kiedy to naruszenie ochrony danych.** Samo przysłanie numeru karty przez salon, gdy dane zostały tylko w naszej skrzynce i je usunęliśmy, nie jest naruszeniem naszego bezpieczeństwa (art. 4 pkt 12 RODO). Salon sam ujawnił swoje dane, a my nie straciliśmy nad nimi kontroli. Wpisujemy zdarzenie do wewnętrznego rejestru (art. 33 ust. 5 RODO), bez zgłoszenia do UODO i bez zawiadamiania salonu o naruszeniu.

Naruszeniem zdarzenie staje się, gdy zachodzi którykolwiek z warunków:

- dane trafiły do osoby lub systemu spoza zakresu: zostały przekazane dalej, wpisane w zgłoszeniu, na czacie zespołu, w notatce, arkuszu lub repozytorium albo wysłane do złego adresata;
- skrzynka lub urządzenie z danymi zostały przejęte, zgubione albo dostępne dla osoby nieuprawnionej, zanim dane usunęliśmy;
- karta należy do osoby trzeciej, a nie do salonu ani jego właściciela (np. klienta salonu), i dane wyszły poza naszą skrzynkę.

Wtedy: Ryan ocenia ryzyko tego samego dnia i uruchamia instrukcję incydentu. Jeśli ryzyko dla osób jest niepomijalne (dane karty z kodem takie są), zgłaszamy je do UODO w ciągu 72 godzin od stwierdzenia naruszenia. Jeśli ryzyko jest wysokie, zawiadamiamy osobę, której dane dotyczą, razem z radą, by zgłosiła się do swojego banku. Darka informujemy od razu, gdy dane wyszły poza nas.

## Wzór wiadomości do salonu

Dzień dobry,

widzimy, że płatność za plan MyHelper nie przeszła. W tym wypadku najprościej zmienić kartę na stronie naszego operatora płatności, Stripe: [tu link]. Na stronie wpisuje Pan/Pani adres e-mail konta w MyHelper, dostaje wiadomość od Stripe i tam podaje nową kartę. My nie widzimy numeru karty i prosimy go nie przesyłać nam w żadnej wiadomości. Po zmianie płatność zostanie ponowiona, a pełny dostęp do panelu wróci po jej opłaceniu. Dane salonu cały czas są zachowane.

## Co po zmianie karty

1. Darek sprawdza w panelu Stripe, czy przy kliencie jest nowa metoda płatności zapisana jako domyślna dla subskrypcji. Jeśli Stripe nie ponowi płatności sam w ciągu godziny, Darek ponawia ją ręcznie przy nieopłaconej fakturze. Zaległa faktura jest jedna na okres, więc nie zakładamy nowej.
2. Darek sprawdza, czy płatność się udała. Jeśli tak, Stripe przesyła do nas informację o opłaceniu faktury, a stan subskrypcji salonu wraca do aktywnego.
3. Darek lub Felix otwiera panel salonu i sprawdza, czy zniknął baner o nieudanej płatności i czy salon ma pełny dostęp, a nie tryb tylko do odczytu. Jeśli baner nadal jest po kilkunastu minutach, to nie naprawiamy go ręcznie w bazie, tylko zgłaszamy sprawę Felixowi.
4. Darek odpisuje salonowi, że sprawa załatwiona.
5. Płatność wpada do tygodniowego rytmu fakturowania opisanego w instrukcji [Fakturowanie planów](./fakturowanie-planow.md). Zasada się nie zmienia: faktura jest za udaną płatność, z datą tej udanej płatności, a nieudanych prób nie fakturujemy.

Jeśli płatność nadal nie przechodzi nową kartą, przyczyną jest zwykle bank salonu (np. blokada płatności internetowych albo wymagane dodatkowe potwierdzenie). Salon musi to wyjaśnić z bankiem. My nie mamy powodu odmowy i nie dopytujemy o niego.

## Gdzie nie zapisujemy danych

- Numeru, daty ważności ani kodu karty nie zapisujemy nigdzie: ani w skrzynce, ani w notatkach, ani w arkuszach, ani w zgłoszeniach, ani w repozytorium.
- Linków do faktur i portalu nie wklejamy do repozytorium, zgłoszeń ani wiadomości zespołu.
- W zgłoszeniach i w rozmowach zespołu salon występuje pod nazwą, bez numeru płatności ze Stripe.
- Nie robimy zrzutów ekranu stron płatności Stripe z danymi klienta.

## Dług, który ta instrukcja zamyka

Brak portalu Stripe w panelu został zaakceptowany na betę, bo nie ma jeszcze płacących salonów. Warunkiem Ethana i Ryana przy przeglądzie zmiany o e-mailu o nieudanej płatności było załatwienie ręcznej zmiany karty przed pierwszym odnowieniem płacącego salonu oraz dopisanie zakazu przyjmowania numerów kart w korespondencji. Ta instrukcja załatwia oba punkty. Gdy płacących salonów będzie dużo, wrócimy do pomysłu przycisku w panelu, który otwiera portal Stripe.
