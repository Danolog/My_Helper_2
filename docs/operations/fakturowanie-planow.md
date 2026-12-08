# Fakturowanie planów MyHelper

Właściciel: Felix, dyrektor finansowy. Faktury wystawia Darek.
Przegląd: przed sprzedażą pierwszego płatnego planu, potem co kwartał i przy każdej zmianie cennika albo regulaminu. Najbliższy przegląd: 1 marca 2027.

Ta instrukcja opisuje, jak wystawiamy faktury za plany Basic i Pro, które salony opłacają kartą przez Stripe: kto to robi, kiedy, co musi być na fakturze, jak liczymy zwroty i co robimy, gdy salon kończy umowę albo płatność się nie udaje. Jest napisana dla osoby, która robi to pierwszy raz.

Zmianę planu w trakcie opłaconej subskrypcji opisuje osobna instrukcja: [Zmiana planu opłaconej subskrypcji](./zmiana-planu-oplaconej-subskrypcji.md). Zasada jest tam prosta: zmiana wchodzi od kolejnego okresu rozliczeniowego, bez dopłat i bez zwrotów za część okresu. Dzięki temu każdy okres ma jedną fakturę i zmiana planu nigdy nie wymaga korekty.

## Dlaczego faktury wystawiamy ręcznie

Stripe pobiera pieniądze, ale nie jest naszym systemem do faktur. Faktury wystawiamy w Fakturowni, która wysyła je do Krajowego Systemu e-Faktur, a salonowi przesyła kopię e-mailem. Automatyczne faktury i paragony Stripe są wyłączone. Gdyby działały, salon dostałby dwa dokumenty za jedną płatność i nie wiedziałby, który jest ważny. Potwierdzenie płatności, które salon widzi w aplikacji, nie jest fakturą.

Płatność za plan jest pobierana z góry za cały okres. W rozumieniu przepisów o podatku VAT to zapłata przed wykonaniem usługi, więc obowiązek podatkowy powstaje w dniu, w którym obciążyliśmy kartę salonu. Fakturę trzeba wystawić najpóźniej piętnastego dnia następnego miesiąca. Rytm opisany niżej daje kilka dni zapasu do tego terminu.

## Kto wystawia faktury

Faktury wystawia Darek, bo to jego działalność jest sprzedawcą i tylko on ma dostęp do Fakturowni i do wysyłki do Krajowego Systemu e-Faktur. Zastępstwa nie ma.

Skutek: jeśli Darek wie, że nie będzie mógł wystawiać faktur dłużej niż dziesięć dni, wstrzymujemy sprzedaż nowych planów na ten czas. Odnowienia trwających subskrypcji idą dalej, a faktury za nie Darek wystawia po powrocie, nadal przed piętnastym dniem następnego miesiąca. Jeśli nieobecność zagraża temu terminowi, decyzję o zastępstwie podejmuje Darek, zanim wyjedzie.

## Kiedy

**Raz w tygodniu, w poniedziałek.** Darek otwiera w Stripe listę udanych płatności z poprzedniego tygodnia (od poniedziałku do niedzieli) i wystawia fakturę do każdej z nich. Tygodniowy rytm sprawia, że salon dostaje fakturę najpóźniej po kilku dniach, a pomyłkę łatwo znaleźć, bo dotyczy małej liczby płatności.

**Raz w miesiącu, najpóźniej dziesiątego dnia.** Sprawdzenie, czy każda udana płatność z poprzedniego miesiąca ma fakturę, a każdy zwrot ma fakturę korygującą. Szczegóły w części o uzgodnieniu miesięcznym. Dziesiąty dzień zostawia pięć dni na dopisanie brakujących faktur przed terminem ustawowym.

## Co musi być na fakturze

- **Nabywca:** dane do faktury, które salon wpisał w ustawieniach aplikacji. Jeśli ich brakuje albo są niepełne, nie zgadujemy. Piszemy do salonu z prośbą o uzupełnienie i wystawiamy fakturę po odpowiedzi, nadal w terminie ustawowym.
- **Data otrzymania zapłaty:** dzień, w którym Stripe obciążył kartę salonu, a nie dzień wystawienia faktury i nie dzień wypłaty pieniędzy na nasze konto.
- **Pozycja:** „Plan Basic MyHelper” albo „Plan Pro MyHelper”, z okresem od–do, za który salon zapłacił. Okres odczytujemy w Stripe przy płatności.
- **Kwoty:** cena netto, stawka 23% i kwota brutto. Kwota brutto musi być dokładnie równa kwocie pobranej z karty: 60,27 zł za Basic i 97,17 zł za Pro. Jeśli się nie zgadza, nie wystawiamy faktury, tylko zgłaszamy sprawę Felixowi, bo oznacza to złą cenę ustawioną w Stripe.
- **Powiązanie z płatnością:** w uwagach numer płatności ze Stripe. Bez tego przy uzgodnieniu miesięcznym nie da się szybko sprawdzić, która faktura odpowiada której płatności. Numeru nie przepisujemy do repozytorium ani do zgłoszeń w zespole.

## Numeracja

Faktury za plany mają w Fakturowni osobną serię numerów, używaną tylko do nich, w układzie: kolejny numer, miesiąc, rok, z przedrostkiem MyHelper. Numery idą po kolei, bez przeskoków i bez ręcznego wpisywania. Faktury nie usuwamy. Błędną fakturę poprawiamy fakturą korygującą.

Osobna seria pozwala w jednym widoku zobaczyć przychód z planów, oddzielnie od innych przychodów działalności Darka. Jeśli Fakturownia ma już serię dla działalności, ustawienie nowej serii Darek uzgadnia z księgową, zanim wystawi pierwszą fakturę za plan.

## Nieudana płatność

Gdy Stripe nie pobierze opłaty (karta odrzucona, brak środków, wygasła karta), salon przechodzi ścieżką zaległej płatności z punktu 12.9 regulaminu: Stripe ponawia próby, a salon dostaje wezwanie do aktualizacji karty.

Zasada dla faktur: **nie ma zapłaty, nie ma faktury.** Nieudanej próby nie fakturujemy. Fakturę wystawiamy dopiero za płatność, która się udała przy ponowieniu, z datą tej udanej płatności. Jeśli żadne ponowienie się nie uda i subskrypcja wygaśnie, faktury za ten okres nie ma wcale.

## Zwrot i faktura korygująca

Każdy zwrot robimy w tej samej kolejności:

1. Zwrot w Stripe na kartę, z której salon zapłacił, w kwocie wyliczonej według właściwej części niżej.
2. Tego samego dnia faktura korygująca w Fakturowni do faktury za ten okres: do zera przy pełnym zwrocie albo o kwotę zwrotu przy zwrocie części. Datą korekty jest dzień zwrotu.
3. Korekta idzie do Krajowego Systemu e-Faktur, a kopię wysyłamy salonowi e-mailem.

Zwrot i korekta tego samego dnia, bo inaczej w uzgodnieniu miesięcznym zwrot nie będzie miał pary i trzeba go będzie wyjaśniać po tygodniach. Jeśli faktura za ten okres jeszcze nie powstała (zwrot przed poniedziałkowym fakturowaniem), najpierw wystawiamy fakturę, potem korektę. Nie pomijamy obu dokumentów, bo płatność i zwrot są widoczne w Stripe i muszą mieć odpowiedniki w księgach.

VAT ze zwrotu nie jest dla nas stratą, bo odzyskujemy go fakturą korygującą. Stratą jest prowizja Stripe, której Stripe przy zwrocie nie oddaje: szacunkowo około 1,90 zł przy Basic i około 2,50 zł przy Pro. Te kwoty trzeba potwierdzić w cenniku na koncie Stripe przed pierwszą sprzedażą.

### Odstąpienie od umowy (punkt 14.3 regulaminu)

Salon, który ma prawo odstąpić od umowy, dostaje **pełny zwrot** całej zapłaconej kwoty. Pieniądze muszą wrócić najpóźniej w ciągu czternastu dni od dnia, w którym dostaliśmy oświadczenie o odstąpieniu. Robimy to wcześniej, najlepiej w dniu otrzymania oświadczenia. Czternaście dni to granica, a nie cel. Korekta do zera tego samego dnia co zwrot.

Subskrypcję w Stripe anulujemy ze skutkiem natychmiastowym, żeby Stripe nie pobrał kolejnej opłaty.

Liczbę odstąpień Felix pokazuje w raporcie tygodniowym. Jeśli przekroczy jedną dziesiątą zakupów, Felix wraca z propozycją zmian. Przyczyna: czternaście dni okresu próbnego i czternaście dni na odstąpienie dają razem prawie miesiąc pełnego planu bez zapłaty.

### Rozwiązanie umowy przez nas (punkty 6.5 i 16.4 regulaminu)

Gdy to my kończymy umowę, za wypowiedzeniem (6.5) albo ze skutkiem natychmiastowym (16.4), salon dostaje zwrot za niewykorzystaną część opłaconego okresu. Liczymy go zawsze tym samym wzorem:

**zwrot = kwota brutto zapłacona za okres × liczba pełnych dni od końca umowy do końca okresu ÷ liczba wszystkich dni okresu**

- Dzień, w którym umowa się kończy, nie wchodzi do pełnych dni zwrotu, bo salon miał tego dnia jeszcze dostęp.
- Wynik zaokrąglamy do pełnego grosza w górę, na korzyść salonu.
- Liczbę dni okresu bierzemy z okresu od–do na fakturze, a nie przyjmujemy z góry trzydziestu, bo miesiące mają różną długość.

Przykład: salon zapłacił 60,27 zł za plan Basic na okres trzydziestu dni. Umowa kończy się osiemnastego dnia okresu, więc zostaje dwanaście pełnych dni. Zwrot: 60,27 × 12 ÷ 30 = 24,108 zł, po zaokrągleniu w górę 24,11 zł. Faktura korygująca zmniejsza fakturę o 24,11 zł brutto.

Ten sam wzór stosujemy przy rozwiązaniu natychmiastowym, bo regulamin w punkcie 6.5 go nie wyłącza, a jeden wzór dla obu przypadków wyklucza spór o sposób liczenia. Subskrypcję w Stripe anulujemy ze skutkiem na dzień końca umowy, żeby nie było kolejnej opłaty.

### Wypowiedzenie przez salon (punkt 6.4 regulaminu)

Salon wypowiada umowę e-mailem, a umowa kończy się w dniu, w którym dostaliśmy tę wiadomość. Regulamin obiecuje, że po tym dniu nie pobieramy kolejnych opłat. Stripe sam o wypowiedzeniu nie wie. Jeśli nikt nie anuluje subskrypcji, Stripe pobierze kolejną opłatę w dniu odnowienia i złamiemy obietnicę z regulaminu.

Dlatego: **subskrypcję w Stripe anulujemy tego samego dnia, w którym przyszła wiadomość z wypowiedzeniem**, i odpisujemy salonowi, że umowa się zakończyła i kolejnych opłat nie będzie. Wiadomość z wypowiedzeniem i naszą odpowiedź zachowujemy w skrzynce obsługi jako dowód daty.

Zwrotu za resztę opłaconego okresu nie ma, bo umowę kończy salon, i nie ma faktury korygującej. Czy salonowi, który ma prawa konsumenta jako jednoosobowa działalność, wolno nie zwrócić reszty, ocenia dział prawny. Do tej oceny obowiązuje zasada z tego akapitu.

Jeśli mimo to Stripe pobrał opłatę po dniu wypowiedzenia (na przykład wiadomość przyszła w dniu odnowienia, a anulowanie zrobiliśmy później), oddajemy całą tę opłatę tego samego dnia, w którym to zauważymy, i wystawiamy do niej fakturę oraz korektę do zera, jak przy każdym zwrocie.

## Uzgodnienie miesięczne

Najpóźniej dziesiątego dnia miesiąca Darek albo Felix sprawdza poprzedni miesiąc:

1. Suma kwot brutto z faktur za plany równa się sumie udanych płatności w Stripe. Suma faktur korygujących równa się sumie zwrotów w Stripe.
2. Każda udana płatność ma swoją fakturę, a każdy zwrot swoją korektę. Parę wskazuje numer płatności w uwagach faktury.
3. Prowizje Stripe zapisujemy jako koszt, na podstawie raportu wypłat ze Stripe za ten miesiąc.
4. Eksport listy faktur z Fakturowni i raport wypłat ze Stripe trafiają do folderu finansów na Dysku, tego samego, do którego Darek co miesiąc wrzuca rozliczenia kosztów.

Każda różnica oznacza brakującą fakturę, brakującą korektę albo zwrot bez dokumentu. Brakujący dokument wystawiamy od razu, a przyczynę zapisujemy w notatce do uzgodnienia, żeby powtarzający się błąd było widać. Z uzgodnionych liczb Felix robi rachunek wyników MyHelper za miesiąc. Bez uzgodnienia rachunek ma oznaczenie „plan, bez wykonania”.

## Czego nie robić

- Nie włączać automatycznych faktur ani paragonów w Stripe.
- Nie wystawiać faktury za nieudaną płatność.
- Nie usuwać faktur i nie poprawiać ich inaczej niż korektą.
- Nie robić zwrotu bez faktury korygującej tego samego dnia.
- Nie zostawiać wypowiedzenia od salonu bez anulowania subskrypcji w Stripe w tym samym dniu.
- Nie wpisywać do tej instrukcji, do repozytorium ani do zgłoszeń w zespole danych salonów, adresów e-mail, numerów płatności i subskrypcji, numerów kont ani numerów podatkowych.
