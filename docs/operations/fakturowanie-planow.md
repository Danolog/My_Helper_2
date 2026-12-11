# Fakturowanie planów MyHelper

Właściciel: Felix, dyrektor finansowy. Faktury wystawia Darek.
Przegląd: przed sprzedażą pierwszego płatnego planu, potem co kwartał i przy każdej zmianie cennika albo regulaminu. Najbliższy przegląd: 1 marca 2027.

Ta instrukcja opisuje, jak wystawiamy faktury za plany Basic i Pro, które salony opłacają kartą przez Stripe: kto to robi, kiedy, co musi być na fakturze, jak liczymy zwroty i co robimy, gdy salon kończy umowę albo płatność się nie udaje. Jest napisana dla osoby, która robi to pierwszy raz.

Zmianę planu w trakcie opłaconej subskrypcji opisuje osobna instrukcja: [Zmiana planu opłaconej subskrypcji](./zmiana-planu-oplaconej-subskrypcji.md). Zasada jest tam prosta: zmiana wchodzi od kolejnego okresu rozliczeniowego, bez dopłat i bez zwrotów za część okresu. Dzięki temu każdy okres ma jedną fakturę i zmiana planu nigdy nie wymaga korekty.

## Dlaczego faktury wystawiamy ręcznie

Stripe pobiera pieniądze, ale nie jest naszym systemem do faktur. Faktury wystawiamy w Fakturowni, która wysyła je do Krajowego Systemu e-Faktur, a salonowi przesyła kopię e-mailem. Automatyczne faktury i paragony Stripe są wyłączone. Gdyby działały, salon dostałby dwa dokumenty za jedną płatność i nie wiedziałby, który jest ważny. Potwierdzenie płatności, które salon widzi w aplikacji, nie jest fakturą.

Płatność za plan jest pobierana z góry za cały okres. W rozumieniu przepisów o podatku VAT to zapłata przed wykonaniem usługi, więc obowiązek podatkowy powstaje w dniu, w którym obciążyliśmy kartę salonu. Fakturę trzeba wystawić najpóźniej piętnastego dnia następnego miesiąca. Rytm opisany niżej daje kilka dni zapasu do tego terminu.

Kopia, którą salon dostaje e-mailem, to wizualizacja faktury z kodem weryfikującym z Krajowego Systemu e-Faktur. Gdy ten system nie działa, Darek wystawia fakturę w trybie awaryjnym Fakturowni i nie czeka na naprawę, bo termin piętnastego dnia biegnie dalej. Jeśli działalność Darka korzysta jeszcze ze zwolnienia z Krajowego Systemu e-Faktur dla najmniejszych sprzedawców (do końca 2026 roku), Darek potwierdza to z księgową; wtedy zdania o tym systemie stosujemy od 1 stycznia 2027.

## Kto wystawia faktury

Faktury wystawia Darek, bo to jego działalność jest sprzedawcą i tylko on ma dostęp do Fakturowni i do wysyłki do Krajowego Systemu e-Faktur. Zastępstwa nie ma.

Skutek: jeśli Darek wie, że nie będzie mógł wystawiać faktur dłużej niż dziesięć dni, wstrzymujemy sprzedaż nowych planów na ten czas. Odnowienia trwających subskrypcji idą dalej, a faktury za nie Darek wystawia po powrocie, nadal przed piętnastym dniem następnego miesiąca. Jeśli nieobecność zagraża temu terminowi, decyzję o zastępstwie podejmuje Darek, zanim wyjedzie.

## Kiedy

**Raz w tygodniu, w poniedziałek.** Darek otwiera w Stripe listę udanych płatności z poprzedniego tygodnia (od poniedziałku do niedzieli) i wystawia fakturę do każdej z nich. Tygodniowy rytm sprawia, że salon dostaje fakturę najpóźniej po kilku dniach, a pomyłkę łatwo znaleźć, bo dotyczy małej liczby płatności.

**Raz w miesiącu, najpóźniej dziesiątego dnia.** Sprawdzenie, czy każda udana płatność z poprzedniego miesiąca ma fakturę, a każdy zwrot ma fakturę korygującą. Szczegóły w części o uzgodnieniu miesięcznym. Dziesiąty dzień zostawia pięć dni na dopisanie brakujących faktur przed terminem ustawowym.

## Co musi być na fakturze

- **Nabywca:** dane do faktury, które salon wpisał w ustawieniach aplikacji. Jeśli ich brakuje albo są niepełne, nie zgadujemy. Piszemy do salonu z prośbą o uzupełnienie i wystawiamy fakturę po odpowiedzi, nadal w terminie ustawowym. Jeśli salon nie odpowie przed piętnastym dniem następnego miesiąca, wystawiamy fakturę w terminie na dane, które są w ustawieniach, a dane nabywcy poprawiamy fakturą korygującą po odpowiedzi salonu.
- **Data otrzymania zapłaty:** dzień, w którym Stripe obciążył kartę salonu, a nie dzień wystawienia faktury i nie dzień wypłaty pieniędzy na nasze konto.
- **Pozycja:** „Plan Basic MyHelper” albo „Plan Pro MyHelper”, z okresem od–do, za który salon zapłacił. Okres odczytujemy w Stripe przy płatności.
- **Kwoty:** cena netto, stawka 23% i kwota brutto. Kwota brutto musi być dokładnie równa kwocie pobranej z karty: 60,27 zł za Basic i 97,17 zł za Pro. Jeśli się nie zgadza, nie wystawiamy faktury, tylko zgłaszamy sprawę Felixowi, bo oznacza to złą cenę ustawioną w Stripe. Wyjątkiem są salony z rabatem pilotażowym, opisane w części niżej.
- **Powiązanie z płatnością:** w uwagach numer płatności ze Stripe. Bez tego przy uzgodnieniu miesięcznym nie da się szybko sprawdzić, która faktura odpowiada której płatności. Numeru nie przepisujemy do repozytorium ani do zgłoszeń w zespole.

## Salony z rabatem pilotażowym

Salony, które wzięły udział w pilotażu, płacą przez pierwsze sześć miesięcznych opłat połowę ceny planu. Rabat dodaje aplikacja przy zakupie, jako kupon Stripe o nazwie `pilot-50-6m`: pięćdziesiąt procent przez sześć miesięcy, jeden kupon dla obu planów. Salon nie wpisuje żadnego kodu. Rabat dostaje tylko pierwszy zakup salonu po pilotażu, najpóźniej trzydziestego dnia po jego końcu.

Fakturę za taką płatność wystawiamy **od kwoty brutto, którą Stripe faktycznie pobrał z karty**, a nie od ceny netto planu. W Fakturowni wpisujemy kwotę brutto i pozwalamy programowi wyliczyć z niej netto i VAT. Powód jest prosty: połowa ceny brutto daje pół grosza (połowa z 60,27 zł to 30,135 zł, a z 97,17 zł to 48,585 zł), a Stripe zaokrągla to po swojemu. Panel salonu pokazuje 30,14 zł za Basic i 48,59 zł za Pro, ale gdyby Stripe zaokrąglił w dół, pobierze grosz mniej. Faktura liczona od netto rozjechałaby się wtedy z płatnością o ten grosz. Rzeczywiste kwoty po rabacie dla obu planów sprawdzamy raz w trybie testowym Stripe, zanim pierwszy salon kupi plan z rabatem, i wpisujemy je tutaj: Basic: [do uzupełnienia po próbie], Pro: [do uzupełnienia po próbie]. Jeśli kwota ze Stripe różni się od kwoty w panelu, salon zgodził się na inną kwotę niż pobrana. Różnicę oddajemy wtedy według procedury zwrotu, z korektą faktury, i zgłaszamy sprawę Felixowi i Ethanowi.

Pozycja na fakturze ma tę samą nazwę co zwykle („Plan Basic MyHelper” albo „Plan Pro MyHelper”), a w uwagach obok numeru płatności dopisujemy „rabat pilotażowy 50%, opłata X z 6”. Dzięki temu przy uzgodnieniu miesięcznym od razu widać, dlaczego kwota jest niższa niż w cenniku.

Siódma faktura salonu pilotażowego wraca do pełnej kwoty, bo kupon wygasa po sześciu opłatach. Przy uzgodnieniu miesięcznym sprawdzamy, że salon, który miał już sześć opłat z rabatem, w kolejnym miesiącu zapłacił pełną cenę. Jeśli zapłacił mniej, zgłaszamy to Ethanowi, bo oznacza to kupon o innych warunkach niż w porozumieniu.

Zmiana planu w trakcie rabatu nie przedłuża go: nowy plan ma rabat do końca tych samych sześciu opłat, od kolejnego okresu, tak jak każda zmiana planu.

Kuponu nie zdejmujemy ręcznie z subskrypcji salonu w Stripe i nie zmieniamy jego warunków. Zdjęcie kuponu oznaczałoby pełną cenę wbrew porozumieniu z salonem. Zmiana warunków kuponu (procent, liczba miesięcy, zawężenie do produktów) sprawi, że aplikacja wstrzyma zakupy z rabatem i pokaże salonowi, że zakup jest chwilowo niedostępny, a w logach pojawi się błąd `Subscription checkout refused: pilot coupon does not match pilot terms`. To celowe: lepiej wstrzymać zakup niż pobrać kwotę inną niż obiecana.

## Numeracja

Faktury za plany mają w Fakturowni osobną serię numerów, używaną tylko do nich, w układzie: kolejny numer, miesiąc, rok, z przedrostkiem MyHelper. Numery idą po kolei, bez przeskoków i bez ręcznego wpisywania. Faktury nie usuwamy. Błędną fakturę poprawiamy fakturą korygującą.

Osobna seria pozwala w jednym widoku zobaczyć przychód z planów, oddzielnie od innych przychodów działalności Darka. Jeśli Fakturownia ma już serię dla działalności, ustawienie nowej serii Darek uzgadnia z księgową, zanim wystawi pierwszą fakturę za plan.

## Nieudana płatność

Gdy Stripe nie pobierze opłaty (karta odrzucona, brak środków, wygasła karta), salon przechodzi ścieżką zaległej płatności z punktu 12.9 regulaminu: Stripe ponawia próby, a salon dostaje wezwanie do aktualizacji karty. Harmonogram ponowień w ustawieniach Stripe musi mieścić się w siedmiu dniach z punktu 12.9, bo inaczej salon zapłaciłby za okres, którego część miał z panelem tylko do odczytu. Darek sprawdza to ustawienie przed pierwszą sprzedażą.

Zasada dla faktur: **nie ma zapłaty, nie ma faktury.** Nieudanej próby nie fakturujemy. Fakturę wystawiamy dopiero za płatność, która się udała przy ponowieniu, z datą tej udanej płatności. Jeśli żadne ponowienie się nie uda i subskrypcja wygaśnie, faktury za ten okres nie ma wcale.

## Zwrot i faktura korygująca

Każdy zwrot robimy w tej samej kolejności:

1. Zwrot w Stripe na kartę, z której salon zapłacił, w kwocie wyliczonej według właściwej części niżej.
2. Tego samego dnia faktura korygująca w Fakturowni do faktury za ten okres: do zera przy pełnym zwrocie albo o kwotę zwrotu przy zwrocie części. Datą korekty jest dzień zwrotu.
3. Korekta idzie do Krajowego Systemu e-Faktur, a kopię wysyłamy salonowi e-mailem.

Zwrot i korekta tego samego dnia, bo inaczej w uzgodnieniu miesięcznym zwrot nie będzie miał pary i trzeba go będzie wyjaśniać po tygodniach. Jeśli faktura za ten okres jeszcze nie powstała (zwrot przed poniedziałkowym fakturowaniem), najpierw wystawiamy fakturę, potem korektę. Nie pomijamy obu dokumentów, bo płatność i zwrot są widoczne w Stripe i muszą mieć odpowiedniki w księgach.

VAT ze zwrotu nie jest dla nas stratą, bo odzyskujemy go fakturą korygującą. Stratą jest prowizja Stripe, której Stripe przy zwrocie nie oddaje: szacunkowo około 1,90 zł przy Basic i około 2,50 zł przy Pro. Te kwoty trzeba potwierdzić w cenniku na koncie Stripe przed pierwszą sprzedażą.

### Druga opłacona subskrypcja (podwójny zakup)

Salon może otworzyć płatność za jeden plan, wrócić do panelu i otworzyć płatność za drugi. Aplikacja zamyka wtedy poprzednią płatność, ale jeśli salon zdążył opłacić obie, druga nie daje planu, a aplikacja od razu anuluje jej subskrypcję w Stripe, żeby nie pobierała opłat co miesiąc. Pieniądze z drugiej płatności zostają jednak na naszym koncie, a regulamin w punkcie 12.3 obiecuje, że nie obciążymy salonu bez jego zgody.

Jak to rozpoznać: w logach aplikacji pojawia się ostrzeżenie zaczynające się od `DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCELED`. Zawiera same identyfikatory: zdarzenia Stripe, sesji płatności, salonu i anulowanej subskrypcji. Po identyfikatorze sesji znajdujemy płatność w Stripe. Jeśli zamiast tego w logu jest błąd `DUPLICATE_SUBSCRIPTION_CHECKOUT_CANCEL_FAILED`, aplikacja nie zdołała anulować subskrypcji i Stripe ponowi próbę sam; gdy błąd się powtarza dłużej niż godzinę, anulujemy tę subskrypcję w Stripe ręcznie ze skutkiem natychmiastowym.

Co zrobić: tego samego dnia, w którym zobaczymy ostrzeżenie, **oddajemy całą pobraną kwotę drugiej płatności** (u salonu z rabatem pilotażowym to kwota po rabacie, nie cena z cennika) na kartę, z której salon zapłacił. Dokumenty robimy tak jak przy każdym zwrocie: najpierw fakturę do drugiej płatności, potem korektę do zera z datą zwrotu, obie tego samego dnia. Jeśli faktura do tej płatności powstała już w poniedziałkowym fakturowaniu, robimy tylko korektę. W uwagach faktury, obok numeru płatności, piszemy „podwójny zakup, zwrot w całości”, żeby przy uzgodnieniu miesięcznym było od razu widać, skąd ta para. Pierwsza płatność ma swoją zwykłą fakturę. Salonowi piszemy krótko, wyłącznie z adresu kontaktowego MyHelper podanego w aplikacji, że druga płatność była podwójna i wróciła w całości na tę samą kartę. Zwrot robimy wyłącznie w Stripe, z tej płatności. Nie prosimy salonu o numer karty ani o żadne inne dane karty. Jeśli salon je przyśle, nie przepisujemy ich nigdzie, usuwamy wiadomość i odpisujemy, że zwrot poszedł automatycznie na kartę z płatności; tak samo jak w instrukcji zmiany karty (docs/operations/zmiana-karty-salonu.md, część „Czego nigdy nie robimy”). Prowizji Stripe od tej płatności nikt nam nie oddaje, więc liczbę takich zwrotów Felix pokazuje w raporcie tygodniowym obok odstąpień.

Pytania do księgowej (wpłata nienależna, okres na fakturze, JPK przy zwrocie na przełomie miesięcy) są otwarte, a do czasu odpowiedzi obowiązuje faktura i korekta.

### Odstąpienie od umowy (punkty 14.1–14.3 regulaminu)

Każde oświadczenie o odstąpieniu złożone w terminie, czyli w ciągu czternastu dni od zakupu, od salonu prowadzonego jako jednoosobowa działalność przyjmujemy bez sprawdzania, czy umowa ma dla niego charakter zawodowy. Przy zakupie tego nie pytamy, więc nie ma czego sprawdzać. Odmowę spółce rozstrzyga Darek. Salon, którego oświadczenie przyjęliśmy, dostaje **pełny zwrot** całej zapłaconej kwoty. Pieniądze muszą wrócić najpóźniej w ciągu czternastu dni od dnia, w którym dostaliśmy oświadczenie o odstąpieniu. Robimy to wcześniej, najlepiej w dniu otrzymania oświadczenia. Czternaście dni to granica, a nie cel. Korekta do zera tego samego dnia co zwrot. Tego samego dnia odpisujemy też salonowi: że jego oświadczenie do nas dotarło, kiedy nastąpi zwrot, oraz że po zwrocie panel przechodzi w tryb tylko do odczytu, a dane salonu zostają.

Subskrypcji nie anulujemy ręcznie. Pełny zwrot płatności za plan w Stripe sam kończy subskrypcję: aplikacja dostaje od Stripe wiadomość o zwrocie, anuluje subskrypcję ze skutkiem natychmiastowym, bez dodatkowych rozliczeń, i od razu odbiera salonowi plan. Opłacony okres nie trwa dalej, bo pieniądze za niego wróciły: panel salonu przechodzi od razu w tryb tylko do odczytu, także wtedy, gdy salon wcześniej zrezygnował z subskrypcji w panelu i miał mieć plan do końca okresu. Salon może od razu kupić plan ponownie, bez czekania do końca dawnego okresu. Dzięki temu Stripe nie pobierze kolejnej opłaty, a salon nie korzysta z planu po odstąpieniu. W logach aplikacji pojawiają się wtedy ostrzeżenia zaczynające się od `PLAN_REFUND_SUBSCRIPTION_CANCELED` (anulowanie w Stripe) i `PLAN_REFUND_ACCESS_ENDED` (koniec planu w aplikacji), z samymi identyfikatorami. Samo anulowanie subskrypcji bez zwrotu, w panelu salonu albo w Stripe, dalej zostawia salonowi plan do końca opłaconego okresu.

Pełny zwrot dowolnej płatności za plan, także odnowienia (np. zwrot z dobrej woli albo za podwójnie pobraną opłatę miesięczną), kończy plan od razu; zwrot bez końca planu robimy jako zwrot częściowy. Pełny zwrot za plan robimy zawsze na subskrypcji jeszcze aktywnej i nie anulujemy jej ręcznie przed zwrotem, bo tylko anulowanie wykonane przez aplikację po zwrocie oznacza subskrypcję tak, że spóźnione potwierdzenie zapłaty nie przywróci planu.

Zanim zrobimy pełny zwrot odnowienia z dobrej woli albo w ramach reklamacji (punkt 18 regulaminu), piszemy do salonu, że plan skończy się od razu. Salon może wtedy kupić plan ponownie albo wybrać zwrot częściowy, po którym plan zostaje. Stripe czasem dostarcza potwierdzenie zapłaty za odnowienie dopiero po zwrocie. Aplikacja rozpoznaje subskrypcję anulowaną przez nią po pełnym zwrocie i wtedy nie przywraca salonowi opłaconego okresu. Aplikacja tego nie rozpozna w dwóch przypadkach: gdy subskrypcję anulowano ręcznie w Stripe przed zwrotem i gdy zwrot robimy po tym, jak Stripe sam zakończył subskrypcję po nieudanych próbach pobrania opłaty. Wtedy plan może wrócić, a w logach pojawia się ostrzeżenie `PAID_PERIOD_AFTER_ENDED_NO_REFUND_MARK`. W obu przypadkach osoba, która zrobiła zwrot, godzinę później sprawdza, że panel salonu jest w trybie tylko do odczytu, a jeśli nie jest, zgłasza sprawę Ethanowi. Przed każdym pełnym zwrotem sprawdzamy w Stripe, czy subskrypcja ma otwarte, niezapłacone faktury, i unieważniamy je, żeby salon nie zapłacił później za okres, którego już nie dostanie. Gdy w logach pojawi się ostrzeżenie `PAID_PERIOD_CAPPED_AT_ENDED`, sprawdzamy, czy dotyczy faktury, którą zwróciliśmy; jeśli dotyczy innej, zwracamy jej płatność tego samego dnia.

Przed każdym pełnym zwrotem przy podwójnym zakupie sprawdzamy w Stripe, że płatność należy do subskrypcji anulowanej jako duplikat: w szczegółach subskrypcji z faktury tej płatności powód anulowania ma komentarz `duplicate_checkout`. Pełny zwrot złej płatności, czyli płatności za główny plan salonu zamiast za duplikat, zakończyłby główny plan od razu, a salon zostałby bez planu, choć zapłacił.

Zwrot części płatności subskrypcji nie kończy. Takie zwroty robimy przy rozwiązaniu albo wypowiedzeniu umowy (części niżej), a w logach pojawia się wtedy ostrzeżenie `PLAN_PAYMENT_PARTIAL_REFUND`.

Ręczne anulowanie w Stripe („Cancel subscription”, opcja natychmiast) robimy tylko wtedy, gdy automat nie zadziałał: w logach jest błąd `PLAN_REFUND_CANCEL_FAILED` powtarzający się dłużej niż godzinę albo po zwrocie subskrypcja w Stripe nadal ma stan aktywny. Pierwszy przypadek oznacza, że Stripe nie mógł przyjąć anulowania i sam ponawia próbę. Drugi zwykle oznacza, że w ustawieniach webhooka brakuje zdarzenia `charge.refunded` (docs/operations/otwarcie-sprzedazy-pr5.md, krok 1f). Po ręcznym anulowaniu w Stripe salon zachowuje plan do końca dawnego okresu i nie kupi nowego przed jego końcem; jeśli salon chce kupić plan wcześniej, zgłaszamy to Ethanowi. Godzinę po zwrocie sprawdzamy też panel salonu, tak jak opisano wyżej przy spóźnionym potwierdzeniu płatności.

Liczbę odstąpień Felix pokazuje w raporcie tygodniowym, liczoną osobno dla każdego salonu, a nie tylko jako sumę. Drugie odstąpienie tego samego salonu trafia do Darka. Jeśli liczba odstąpień przekroczy jedną dziesiątą zakupów, Felix wraca z propozycją zmian. Przyczyna: czternaście dni okresu próbnego i czternaście dni na odstąpienie dają razem prawie miesiąc pełnego planu bez zapłaty.

### Rozwiązanie umowy przez nas (punkty 6.5 i 16.4 regulaminu)

Gdy to my kończymy umowę, za wypowiedzeniem (6.5) albo ze skutkiem natychmiastowym (16.4), salon dostaje zwrot za niewykorzystaną część opłaconego okresu. Liczymy go zawsze tym samym wzorem:

**zwrot = kwota brutto zapłacona za okres × liczba pełnych dni od końca umowy do końca okresu ÷ liczba wszystkich dni okresu**

- Dzień, w którym umowa się kończy, nie wchodzi do pełnych dni zwrotu, bo salon miał tego dnia jeszcze dostęp.
- Wynik zaokrąglamy do pełnego grosza w górę, na korzyść salonu.
- Liczbę dni okresu bierzemy z okresu od–do na fakturze, a nie przyjmujemy z góry trzydziestu, bo miesiące mają różną długość.

Przykład: salon zapłacił 60,27 zł za plan Basic na okres trzydziestu dni. Umowa kończy się osiemnastego dnia okresu, więc zostaje dwanaście pełnych dni. Zwrot: 60,27 × 12 ÷ 30 = 24,108 zł, po zaokrągleniu w górę 24,11 zł. Faktura korygująca zmniejsza fakturę o 24,11 zł brutto.

Ten sam wzór stosujemy przy rozwiązaniu natychmiastowym, bo regulamin w punkcie 6.5 go nie wyłącza, a jeden wzór dla obu przypadków wyklucza spór o sposób liczenia. Subskrypcję w Stripe anulujemy ze skutkiem na dzień końca umowy, żeby nie było kolejnej opłaty.

### Wypowiedzenie przez salon (punkt 6.4 regulaminu)

Salon wypowiada umowę e-mailem, a umowa kończy się w dniu, w którym dostaliśmy tę wiadomość, chyba że salon wskaże w niej późniejszy termin. Regulamin obiecuje, że po tym dniu nie pobieramy kolejnych opłat. Stripe sam o wypowiedzeniu nie wie. Jeśli nikt nie anuluje subskrypcji, Stripe pobierze kolejną opłatę w dniu odnowienia i złamiemy obietnicę z regulaminu.

Dlatego: **subskrypcję w Stripe anulujemy tego samego dnia, w którym przyszła wiadomość z wypowiedzeniem**: ze skutkiem natychmiastowym albo, jeśli salon wskazał późniejszy termin, ze skutkiem na ten dzień (w Stripe anulowanie w podanym dniu, nie od razu). Odpisujemy salonowi, kiedy umowa się kończy i że kolejnych opłat nie będzie. W odpowiedzi dopisujemy jedno zdanie: jeśli salon woli mieć dostęp do końca opłaconego okresu, może zamiast wypowiedzenia zrezygnować z subskrypcji w panelu (punkt 12.11 regulaminu), a wtedy zwrotu nie ma, bo okres jest wykorzystany do końca. Wiadomość z wypowiedzeniem i naszą odpowiedź zachowujemy w skrzynce obsługi jako dowód daty.

Salon dostaje zwrot za niewykorzystaną część opłaconego okresu, liczony tym samym wzorem co przy rozwiązaniu umowy przez nas (punkty 6.5 i 16.4), z fakturą korygującą tego samego dnia. Dniem końca umowy we wzorze jest dzień otrzymania wypowiedzenia albo późniejszy termin wskazany przez salon. Jeśli ten termin przypada na koniec opłaconego okresu albo później, zwrotu i korekty nie ma. Regulamin w punkcie 6.4 zwrotu nie wyklucza, a zatrzymanie opłaty za dni, w których nie świadczymy usługi, byłoby wątpliwe wobec salonu prowadzonego jako jednoosobowa działalność, który ma prawa konsumenta. Zwrot jest dla salonu korzystniejszy niż tekst regulaminu, więc nie zmienia jego warunków.

Skutek dla rachunku wyników: każde wypowiedzenie w trakcie okresu zmniejsza przychód o zwróconą część opłaty, a prowizja Stripe od pierwotnej płatności zostaje w całości kosztem. Liczbę i sumę takich zwrotów Felix pokazuje w raporcie tygodniowym obok odstąpień.

Jeśli mimo to Stripe pobrał opłatę po dniu wypowiedzenia (na przykład wiadomość przyszła w dniu odnowienia, a anulowanie zrobiliśmy później), oddajemy całą tę opłatę tego samego dnia, w którym to zauważymy, i wystawiamy do niej fakturę oraz korektę do zera, jak przy każdym zwrocie.

### Rezygnacja w panelu (punkt 12.11 regulaminu)

Salon, który rezygnuje z subskrypcji w panelu, korzysta z planu do końca opłaconego okresu, a Stripe nie pobiera kolejnej opłaty. Zwrotu ani faktury korygującej nie ma, bo okres jest wykonany do końca.

## Uzgodnienie miesięczne

Najpóźniej dziesiątego dnia miesiąca Darek albo Felix sprawdza poprzedni miesiąc:

1. Suma kwot brutto z faktur za plany równa się sumie udanych płatności w Stripe. Suma faktur korygujących równa się sumie zwrotów w Stripe.
2. Każda udana płatność ma swoją fakturę, a każdy zwrot swoją korektę. Parę wskazuje numer płatności w uwagach faktury.
3. Prowizje Stripe zapisujemy jako koszt, na podstawie raportu wypłat ze Stripe za ten miesiąc.
4. Do folderu finansów na Dysku, tego samego, do którego Darek co miesiąc wrzuca rozliczenia kosztów, trafia zestawienie bez danych nabywców: numer faktury, data, kwoty, suma miesiąca i wynik zgodności ze Stripe. Eksportu z Fakturowni ani raportu wypłat ze Stripe na Dysk nie wrzucamy, bo zawierają dane nabywców. Pełne dane zostają w Fakturowni i w Stripe.

Każda różnica oznacza brakującą fakturę, brakującą korektę albo zwrot bez dokumentu. Brakujący dokument wystawiamy od razu, a przyczynę zapisujemy w notatce do uzgodnienia, żeby powtarzający się błąd było widać. Z uzgodnionych liczb Felix robi rachunek wyników MyHelper za miesiąc. Bez uzgodnienia rachunek ma oznaczenie „plan, bez wykonania”.

Uzgodnienia, wypowiedzenia z naszymi odpowiedziami i oświadczenia o odstąpieniu przechowujemy pięć lat od końca roku, w którym minął termin zapłaty podatku, tak jak podaje polityka prywatności, a potem usuwamy. Pilnuje tego Felix przy przeglądzie w marcu.

## Czego nie robić

- Nie włączać automatycznych faktur ani paragonów w Stripe.
- Nie wystawiać faktury za nieudaną płatność.
- Nie usuwać faktur i nie poprawiać ich inaczej niż korektą.
- Nie robić zwrotu bez faktury korygującej tego samego dnia.
- Nie zdejmować ręcznie kuponu pilotażowego z subskrypcji salonu i nie zmieniać jego warunków w Stripe.
- Nie zostawiać wypowiedzenia od salonu bez anulowania subskrypcji w Stripe w tym samym dniu.
- Nie wpisywać do tej instrukcji, do repozytorium ani do zgłoszeń w zespole danych salonów, adresów e-mail, numerów płatności i subskrypcji, numerów kont ani numerów podatkowych.
