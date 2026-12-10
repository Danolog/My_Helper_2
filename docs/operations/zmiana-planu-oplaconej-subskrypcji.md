# Zmiana planu opłaconej subskrypcji

Właściciel: obsługa. Przegląd: przy zmianie cennika.

Instrukcja dla obsługi. Opisuje, jak zmienić plan salonu, który płaci za subskrypcję przez Stripe, z Basic na Pro albo z Pro na Basic.

## Dlaczego zmianę robi obsługa

Salon nie zmienia planu sam w panelu. Panel pokazuje zamiast przycisku adres obsługi, a próba zmiany przez aplikację kończy się odmową. Powód jest prosty: o tym, ile salon płaci, decyduje cena ustawiona w Stripe, a o tym, jakie funkcje salon ma, decyduje plan zapisany w naszej bazie. Gdyby zmienić tylko jedno z nich, salon płaciłby za jeden plan, a korzystał z innego.

Regulamin (punkt 12.10) obiecuje salonowi trzy rzeczy: zmianę zgłasza e-mailem, przed zmianą dostaje e-mail z nową ceną i datą, a zmiana wchodzi od kolejnego okresu rozliczeniowego, bez dopłat i bez częściowych zwrotów. Ta instrukcja prowadzi przez zmianę tak, żeby każda z tych obietnic była spełniona.

## Krok 1. Odpowiedź na zgłoszenie: nowa cena i data

Salon pisze na adres obsługi, ten sam, który widzi w panelu subskrypcji i w regulaminie. Odpowiedz z tej samej skrzynki. W odpowiedzi napisz:

- na jaki plan salon przechodzi;
- jaką cenę miesięczną zapłaci za nowy plan, brutto, z kwotą netto i stawką VAT, tak jak w cenniku;
- od kiedy zmiana obowiązuje, czyli od pierwszego dnia kolejnego okresu rozliczeniowego (datę odczytasz w Stripe jako koniec bieżącego okresu subskrypcji albo w panelu salonu jako koniec okresu);
- że do tej daty salon ma dotychczasowy plan i płaci dotychczasową cenę, bez dopłat i bez częściowych zwrotów;
- prośbę o wyraźną zgodę w odpowiedzi, na przykład jednym zdaniem „Zgadzam się na zmianę planu na … za … od …”.

Nie zmieniaj niczego, dopóki salon nie odpowie ze zgodą. Brak odpowiedzi albo odpowiedź niejasna oznacza, że plan zostaje bez zmian.

## Krok 2. Zgoda salonu jako dowód

Odpowiedź salonu ze zgodą to dowód, że salon zaakceptował nową cenę przed obciążeniem. Zachowaj cały wątek: twoją wiadomość z ceną i datą oraz odpowiedź salonu.

- Wątek zostaje w skrzynce obsługi i nie wolno go usuwać.
- Przechowujemy go tak długo jak historię płatności salonu, czyli przez okres, w którym musimy trzymać dokumenty rozliczeniowe (zgodnie z punktem 6.6 regulaminu i polityką prywatności).

## Krok 3. Zmiana ceny w Stripe

Zmień cenę w Stripe dopiero po zgodzie. W panelu Stripe otwórz subskrypcję salonu i zmień cenę jej pozycji na cenę nowego planu (tę samą, której używa sprzedaż tego planu w aplikacji). Przy zapisie:

- **bez proracji** — ustaw zachowanie proracji na „brak” (w interfejsie programistycznym Stripe to `proration_behavior: none`). Stripe domyślnie liczy dopłatę albo zwrot za resztę okresu, a regulamin tego zakazuje;
- **bez zmiany daty rozliczenia** — nie przesuwaj początku okresu rozliczeniowego (w interfejsie programistycznym nie zmieniaj `billing_cycle_anchor`). Nowa cena ma wejść z kolejną fakturą, w dniu, który podałeś salonowi;
- nie wystawiaj osobnej faktury i nie rób zwrotów częściowych.

Po zapisie sprawdź w podglądzie najbliższej faktury, że pokazuje nową cenę, datę zgodną z e-mailem do salonu i brak pozycji proracyjnych.

## Krok 4. Planu w bazie nie zmieniasz ręcznie

Plan w aplikacji zmienia się sam w dniu, w którym Stripe pobierze pierwszą płatność po nowej cenie: aplikacja odczytuje cenę opłaconej faktury i ustawia odpowiadający jej plan. Do tego dnia salon ma dotychczasowy plan, zgodnie z tym, co dostał w e-mailu.

Nie zmieniaj planu w bazie ręcznie i nie używaj do tego przełącznika planów administratora (dla subskrypcji opłacanych w Stripe przełącznik i tak odmawia). Ręczna zmiana rozjechałaby plan z ceną, którą pobiera Stripe.

## Krok 5. Kontrola po kolejnej opłaconej fakturze

W dniu zmiany albo dzień później:

1. W Stripe sprawdź, że faktura za nowy okres jest opłacona i ma nową cenę.
2. W panelu administratora albo w panelu salonu sprawdź, że salon ma już nowy plan.
3. Jeśli faktura jest opłacona, a plan się nie zmienił, sprawdź w logu błędów wpis o nieznanej cenie opłaconej faktury dla tej subskrypcji. Taki wpis oznacza, że cena ustawiona w Stripe nie jest ceną żadnego planu w aplikacji, zwykle przez pomyłkę w kroku 3. To wymaga interwencji zespołu technicznego; nie poprawiaj planu w bazie samodzielnie.
4. Jeśli płatność się nie udała, salon przechodzi zwykłą ścieżką zaległej płatności. Plan zmieni się dopiero po opłaceniu faktury.

## Gdy proracja jednak poszła

Jeśli zmiana ceny zapisała się z proracją, Stripe dolicza dopłatę albo uznanie za resztę okresu: albo od razu osobną fakturą, albo jako dodatkowe pozycje na najbliższej fakturze odnowienia. W pierwszym przypadku aplikacja nie zmieni planu po opłaceniu tej faktury (w logu błędów pojawi się wpis o cenie, która nie odpowiada jednemu planowi), a nowy plan wejdzie z fakturą odnowienia. W drugim plan zmieni się w dacie z e-maila, ale salon zapłaci inną kwotę niż podana. W obu przypadkach salon dostał dopłatę albo zwrot, których regulamin zakazuje.

Co zrobić:

1. Nie poprawiaj planu w bazie ręcznie i nie używaj przełącznika planów administratora.
2. Nie wystawiaj samodzielnie zwrotu ani korekty w Stripe.
3. Zgłoś sprawę zespołowi technicznemu i opisz ją bez danych salonu w zgłoszeniu: data zmiany, kierunek zmiany (Basic na Pro albo Pro na Basic), czy faktura zmiany została już opłacona, czy proracja była na osobnej fakturze, czy na fakturze odnowienia. Identyfikatory przekaż bezpośrednio zespołowi, nie w repozytorium.
4. Zespół techniczny razem z obsługą ustala, jak wyrównać kwotę z salonem i czy plan ma zostać, czy wrócić do dotychczasowego do końca okresu. Salonowi odpowiadasz dopiero po tej decyzji.

## Czego nie robić

- Nie zmieniaj ceny w Stripe bez zgody salonu w odpowiedzi e-mail.
- Nie włączaj proracji i nie przesuwaj daty rozliczenia.
- Nie rób dopłat ani częściowych zwrotów za bieżący okres.
- Nie zmieniaj planu w bazie ręcznie.
- Nie wpisuj do tej instrukcji ani do zgłoszeń w repozytorium adresów e-mail, identyfikatorów klientów i subskrypcji Stripe ani identyfikatorów kont w chmurze.

## Ślad w logach: zakup Basic przy zbyt wielu osobach

**Co oznacza.** Plan Basic obejmuje najwyżej dwie osoby przyjmujące klientów. Zakup Basic przy większej liczbie osób panel i trasa zakupu blokują, ale okno płatności w Stripe jest otwarte do 35 minut. Jeśli salon w tym czasie doda osobę, płatność i tak przejdzie. Nie cofamy jej: salon zostaje na Basic, a kolejnej osoby nie doda, dopóki nie zejdzie do limitu. Przy aktywacji subskrypcji aplikacja zapisuje wtedy ostrzeżenie o stałej treści „Subscription purchased while staff exceeds plan limit — salon keeps the plan, new staff blocked until within limit”. Ślad zawiera tylko identyfikator salonu i dwie liczby (osoby i limit), bez danych osobowych.

**Jak znaleźć.** Raz dziennie, razem z odczytem dziennym, sprawdź, czy ślad się pojawił. Logi czytamy wyłącznie przez skrypt maskujący (zasady: `docs/runbook-krok-d.md`, sekcja 9c, „Logi produkcji w rozmowie”). Projekt wpisz dosłownie, wartość `<PROJECT_ID>` jest w zmiennych repozytorium (`vars`) workflow wdrożenia:

```bash
gcloud --project=<PROJECT_ID> logging read 'resource.type="cloud_run_revision" AND jsonPayload.message:"staff exceeds plan limit"' --freshness=2d --limit=20 --format=json | pnpm -s logs:read --message
```

Pusty wynik oznacza, że nie ma nic do zrobienia. Każdy wiersz to jeden zakup z czasem i treścią śladu. Do rozmowy przekazujemy tylko liczbę wpisów i ich czas. Salon odczytuje wyłącznie właściciel, we własnym terminalu, z pól czasu, `salonId`, `staff` i `limit`:

```bash
gcloud --project=<PROJECT_ID> logging read 'resource.type="cloud_run_revision" AND jsonPayload.message:"staff exceeds plan limit"' --freshness=2d --limit=20 --format='value(timestamp,jsonPayload.salonId,jsonPayload.staff,jsonPayload.limit)'
```

**Co zrobić.** Salon niczego nie traci i nic nie jest zablokowane poza dodaniem kolejnej osoby, więc sprawa nie jest pilna, ale salon trzeba o niej poinformować, zanim sam trafi na blokadę. Tego samego albo następnego dnia roboczego napisz do salonu z adresu obsługi. Napisz, że plan Basic obejmuje dwie osoby przyjmujące klientów, a salon ma ich więcej, i podaj dwie drogi: przejście na Pro według tej instrukcji (kroki 1–5, od kolejnego okresu rozliczeniowego) albo wyłączenie osoby, która nie przyjmuje już klientów, lub zmianę jej roli na recepcję (recepcja nie wlicza się do limitu). Nie zmieniaj planu ani osób salonu bez jego zgody. Gdy ten sam salon pojawi się w śladzie drugi raz, przekaż sprawę właścicielowi.
