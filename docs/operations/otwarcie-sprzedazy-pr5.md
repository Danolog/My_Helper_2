# Otwarcie sprzedaży planów (PR5): kolejność kroków

Właściciel: Darek, z Ethanem (technika) i Felixem (finanse). Ten dokument opisuje, w jakiej kolejności otwieramy sprzedaż planów Basic i Pro, kto co robi i po czym poznać, że krok się udał. Jest napisany dla osoby, która robi to pierwszy raz.

## Po co ta kolejność

Do tej pory aplikacja nie przyjmowała płatności za plany: salony korzystały z okresu próbnego, a przycisk zakupu był zamknięty. PR5 to zmiana w kodzie, która otwiera zakup i jednocześnie publikuje regulamin, politykę prywatności i listę podprocesorów w wersji dla płatnych planów. Po wdrożeniu salon może zapłacić kartą, a my musimy mieć wtedy gotowe wszystko dookoła: ceny w Stripe, alert na podwójny zakup, czystą bazę, włączone AI i sposób wystawienia faktury.

Kolejność jest ważna, bo część kroków da się wykonać tylko przed wdrożeniem (ceny, sekrety, zmienne repozytorium), a część tylko po (zakup testowy). Gdy pominiemy krok z początku listy, błąd wyjdzie dopiero przy pierwszym prawdziwym kliencie, a wtedy jest to pomyłka z pieniędzmi i fakturą. Dlatego idziemy po kolei i nie przechodzimy do następnego kroku, dopóki poprzedni nie ma potwierdzonego wyniku.

Zakres: scalenie PR5 do głównej gałęzi nie otwiera jeszcze sprzedaży, otwiera ją dopiero wdrożenie (krok 5). Wszystkie kroki 1 do 4 muszą być zamknięte przed wdrożeniem, a nie przed scaleniem.

Kto robi które kroki:

- Darek: konto Stripe, sekrety, zmienne repozytorium, uruchomienie skryptu monitoringu, odczyt z bazy produkcyjnej, wdrożenie i zakup testowy. Tylko on ma dostęp do Stripe, Fakturowni i konta chmury z odpowiednimi uprawnieniami.
- Sesja główna i agenci: przygotowują polecenia i sprawdzają wyniki, które Darek im poda. Nie logują się do Stripe, do bazy produkcyjnej ani do konta chmury w tych krokach.

Wartości, których nie wpisujemy do repozytorium, notatek ani zgłoszeń: identyfikator projektu chmury (w tekście `<PROJECT_ID>`, bierzemy go z selektora projektu w konsoli albo z `gh variable get GCP_PROJECT_ID`), identyfikatory cen i kluczy Stripe, adresy e-mail, numery płatności i subskrypcji.

## Krok 1. Konto Stripe (Darek)

Robimy to w panelu Stripe, w trybie produkcyjnym (nie testowym). Po każdym punkcie Darek zapisuje w kolejce zadań, że jest zrobiony, bez kluczy i identyfikatorów.

### 1a. Dwie ceny cykliczne

Tworzymy dwie ceny miesięczne w złotych, obie jako kwoty brutto (z podatkiem VAT w kwocie):

- plan Basic: 60,27 zł miesięcznie,
- plan Pro: 97,17 zł miesięcznie.

Powód: to są kwoty netto 49 zł i 79 zł powiększone o 23% VAT. Stripe pobiera z karty dokładnie tyle, ile wpiszemy, a faktura w Fakturowni musi się z tą kwotą zgadzać co do grosza (patrz `docs/operations/fakturowanie-planow.md`, część „Co musi być na fakturze”). Ceny muszą być cykliczne, naliczane co 1 miesiąc, w złotych i aktywne, bo subskrypcja odnawia się co miesiąc. Aplikacja sprawdza to przy każdym zakupie: walutę, okres, to, czy cena jest aktywna, i kwotę co do grosza. Cena niezgodna z tym opisem albo zamienione identyfikatory Basic i Pro zatrzymują zakup, zanim salon trafi na stronę Stripe (patrz krok 6, punkt 1).

Identyfikatory obu cen (zaczynają się od `price_`) zapisujemy w zmiennych repozytorium w kroku 1g, nigdzie indziej.

### 1b. Stripe Tax i Adaptive Pricing wyłączone

Oba mechanizmy muszą być wyłączone:

- Stripe Tax doliczyłby VAT do kwoty, która już go zawiera, więc salon zapłaciłby więcej niż 60,27 zł.
- Adaptive Pricing pokazywałby cenę w walucie kupującego, więc kwota na karcie mogłaby się różnić od faktury.

Sprawdzenie: w ustawieniach Stripe oba przełączniki są wyłączone, a w linku do płatności i w ustawieniach produktu nie ma pola „podatek” ani „waluty lokalne”. Ostateczne sprawdzenie robi zakup testowy w kroku 6: na stronie płatności Stripe ma być widoczne 60,27 zł, bez dopłaty i bez przeliczenia na inną walutę.

### 1c. Faktury i paragony Stripe wyłączone

W ustawieniach Stripe wyłączamy automatyczne wysyłanie faktur i potwierdzeń płatności e-mailem. Powód: faktury wystawiamy sami w Fakturowni, a salon nie może dostać dwóch dokumentów za jedną płatność. Uzasadnienie i dalszy ciąg procedury są w `docs/operations/fakturowanie-planow.md`, część „Dlaczego faktury wystawiamy ręcznie”.

### 1d. Ponowienia nieudanych płatności

Harmonogram ponowień ustawiamy tak, aby wszystkie próby zmieściły się w siedmiu dniach, a po ostatniej nieudanej próbie Stripe anulował subskrypcję (nie zostawiał jej jako „niezapłaconej”). Powód: punkt 12.9 regulaminu obiecuje, że po siedmiu dniach zaległości salon traci dostęp, a subskrypcja przestaje się odnawiać. Dłuższy harmonogram oznaczałby, że salon ma panel tylko do odczytu, a my nadal próbujemy go obciążyć.

### 1e. Portal klienta Stripe: tylko zmiana metody płatności

Jeśli korzystamy z portalu klienta Stripe, w jego ustawieniach zostawiamy wyłącznie zmianę metody płatności. Wyłączamy w nim: anulowanie subskrypcji, zmianę planu, zmianę ilości i pobieranie faktur. Powód: anulowanie i zmiana planu mają swoje ścieżki w aplikacji i w procedurach ręcznych (regulamin punkty 6.4, 12.10 i 12.11; instrukcje `docs/operations/zmiana-planu-oplaconej-subskrypcji.md` i `docs/operations/zmiana-karty-salonu.md`). Zmiana zrobiona w portalu omija te ścieżki, a nasza baza nie dowiedziałaby się o niej we właściwym momencie.

### 1f. Webhook z dziewięcioma zdarzeniami

W Stripe dodajemy punkt końcowy (webhook) wskazujący na adres `/api/stripe/webhook` wdrożonej aplikacji i zaznaczamy dokładnie te dziewięć zdarzeń:

1. `checkout.session.completed`
2. `checkout.session.async_payment_succeeded`
3. `checkout.session.async_payment_failed`
4. `checkout.session.expired`
5. `invoice.paid`
6. `invoice.payment_failed`
7. `customer.subscription.updated`
8. `customer.subscription.deleted`
9. `charge.refunded`

Powód: bez któregoś z nich aplikacja nie dowie się o zdarzeniu. Na przykład bez `invoice.paid` odnowienie nie przedłuży dostępu, a bez `checkout.session.expired` porzucona płatność zablokuje salonowi następną próbę zakupu. Bez `charge.refunded` pełny zwrot za plan przy odstąpieniu od umowy (punkt 14.3 regulaminu) nie kończy subskrypcji: Stripe pobrałby kolejną opłatę za miesiąc, a panel salonu dalej pokazywałby plan. Z tym zdarzeniem aplikacja sama anuluje subskrypcję od razu po pełnym zwrocie. Zdarzeń ponad te dziewięć nie dodajemy.

Jeśli webhook jest już utworzony z ośmioma zdarzeniami, w jego ustawieniach w panelu Stripe dopisujemy `charge.refunded`. Sekret podpisu się nie zmienia, więc kroku 1g nie powtarzamy.

Kolejność: najpierw wdrożenie zmiany #857 na produkcję, dopiero potem dopisanie `charge.refunded` w Stripe. Powód: wersja aplikacji sprzed #857 nie obsługuje tego zdarzenia i odpowiada na nie kodem 200, więc Stripe uznaje je za doręczone i już go nie ponawia. Pełny zwrot zrobiony w tym oknie nie zakończyłby subskrypcji i trzeba by ją anulować ręcznie.

Po utworzeniu Stripe pokazuje sekret podpisu webhooka (zaczyna się od `whsec_`). Zostaje on w panelu do kroku 1g.

### 1g. Sekrety i zmienne repozytorium

Sekrety trafiają do Secret Manager, a nie do repozytorium. Wartość z panelu Stripe zapisujemy najpierw do pliku poza repozytorium (tak jak w `docs/runbook-krok-d.md`, sekcja 5), dodajemy nową wersję sekretu i od razu usuwamy plik:

- `stripe-secret-key`: tajny klucz Stripe z trybu produkcyjnego,
- `stripe-webhook-secret`: sekret podpisu z kroku 1f.

Polecenie dla każdego z nich ma postać `gcloud secrets versions add <NAZWA_SEKRETU> --project=<PROJECT_ID> --data-file=<PLIK>`, po którym usuwamy plik. Oba sekrety dodajemy razem. Przy samym kluczu bez sekretu podpisu (albo odwrotnie) wdrożenie zatrzyma się na sprawdzeniu sekretów, a gdyby usługa jednak ruszyła, aplikacja nie wystartuje. Zły sekret podpisu przepuszcza wdrożenie, ale każdy webhook dostaje wtedy odpowiedź 400 (patrz krok 6, punkt 3). Nowa wersja sekretu zaczyna działać dopiero po kolejnym wdrożeniu usługi, więc w tym kroku nic się jeszcze nie zmienia dla użytkowników.

Zmienne repozytorium (Ustawienia repozytorium, „Variables”, albo `gh variable set <NAZWA> --body <WARTOŚĆ>`) to trzy wartości, które wdrożenie przekazuje do aplikacji:

- `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`: klucz publiczny Stripe z trybu produkcyjnego. Trafia do przeglądarki podczas budowania aplikacji, więc zmiana wymaga nowego wdrożenia,
- `STRIPE_PRICE_BASIC`: identyfikator ceny 60,27 zł,
- `STRIPE_PRICE_PRO`: identyfikator ceny 97,17 zł.

Częsta pomyłka: zamienione ceny (Basic na 97,17 zł). Dlatego po wpisaniu Darek sprawdza w panelu Stripe, że identyfikator w `STRIPE_PRICE_BASIC` odpowiada cenie 60,27 zł. Test w kroku 6 to potwierdzi, ale lepiej wychwycić to wcześniej.

### 1h. Prowizja Stripe przy zwrocie

Stripe nie oddaje prowizji od zwróconej płatności. Instrukcja fakturowania szacuje stratę na około 1,90 zł przy Basic i około 2,50 zł przy Pro (`docs/operations/fakturowanie-planow.md`, część „Zwrot i faktura korygująca”). Darek sprawdza w cenniku konta Stripe, ile wynosi prowizja od płatności kartą w złotych, i przekazuje Felixowi liczbę. Jeśli różni się od szacunku, Felix poprawia instrukcję i rachunek wyników przed pierwszą sprzedażą. Przy okazji Darek potwierdza z księgową dwie sprawy, które instrukcja fakturowania zostawia otwarte: czy działalność korzysta jeszcze ze zwolnienia z Krajowego Systemu e-Faktur oraz jak traktować okres na fakturze i zwrot na przełomie miesięcy.

Wynik kroku 1: Darek zapisuje „krok 1 zamknięty” z datą i liczbą z punktu 1h.

## Krok 2. Alert na podwójny zakup (Darek)

Salon może otworzyć płatność za jeden plan, wrócić do panelu i opłacić drugi. Aplikacja anuluje wtedy drugą subskrypcję, ale pieniądze zostają u nas, a regulamin (punkt 12.3) obiecuje zwrot tego samego dnia. Żeby ktoś o tym wiedział tego samego dnia, musi przyjść e-mail. Ten alert tworzy skrypt monitoringu i musi działać przed otwarciem sprzedaży.

Skrypt `infra/gcp/monitoring.sh` działa domyślnie na sucho (tylko wypisuje polecenia). Wykonanie opisuje `docs/runbook-krok-d.md`, sekcja 10c, część „Alert na podwójny zakup planu”. Uruchamia go Darek z katalogu głównego repozytorium, na aktualnej głównej gałęzi:

```bash
infra/gcp/monitoring.sh --project=<PROJECT_ID>
infra/gcp/monitoring.sh --project=<PROJECT_ID> --apply
```

Pierwsze polecenie to próba: sprawdzamy, że wypisuje utworzenie polityki `myhelper-duplicate-subscription-alert`. Drugie wykonuje zmiany. Skrypt nie tworzy kanału powiadomień, tylko używa kanału e-mail utworzonego wcześniej skryptem `infra/gcp/lb.sh`; bez niego kończy się błędem przed jakąkolwiek zmianą. Istniejące alerty zostają bez zmian.

Po wykonaniu: w wyniku jest utworzenie `myhelper-duplicate-subscription-alert` (albo `skip: ... exists`, jeśli polityka już jest), a w konsoli, w Monitoring, Alerting, polityka jest włączona i ma przypisany kanał. Wynik (utworzona albo już istniała, włączona) Darek zapisuje w kolejce. Samego e-maila testowego nie wysyłamy: wpis wywołujący alert pojawia się tylko przy prawdziwym podwójnym zakupie.

Co robić, gdy alert przyjdzie, opisuje `docs/operations/fakturowanie-planow.md`, część „Druga opłacona subskrypcja (podwójny zakup)”: zwrot całej kwoty drugiej płatności tego samego dnia, faktura i korekta do zera.

## Krok 3. Odczyt z produkcji: zaplanowane zmiany planu (Darek)

Aplikacja ma w tabeli subskrypcji dwa pola z dawnego pomysłu na zmianę planu od następnego okresu: `scheduled_plan_id` i `scheduled_change_at`. Zmiana planu działa dziś inaczej (opis w `docs/operations/zmiana-planu-oplaconej-subskrypcji.md`), więc nic nie powinno w tych polach być. Sprawdzamy to, bo salon z zaplanowaną zmianą, który kupi plan, mógłby dostać plan inny niż wybrał. Interesuje nas wyłącznie liczba, bez nazw salonów i bez żadnych innych danych.

Procedura wejścia do bazy jest w `docs/runbook-admin-cloud-sql-studio.md`, sekcja 1 („Jak wejść”) razem z częścią o logowaniu jako login serwisowy aplikacji. Wykonuje ją wyłącznie Darek, ręcznie w przeglądarce. Zapytanie tylko do odczytu:

```sql
BEGIN READ ONLY;
SELECT count(*) AS subskrypcje_z_zaplanowana_zmiana
FROM salon_subscriptions
WHERE scheduled_plan_id IS NOT NULL
   OR scheduled_change_at IS NOT NULL;
ROLLBACK;
```

Do sesji głównej i do zgłoszeń trafia tylko liczba, razem z datą odczytu. Wiersze zostają w Studio.

Co dalej zależy od wyniku:

- **0:** idziemy do kroku 4. Teksty o zaplanowanej zmianie planu, jeśli jeszcze gdzieś zostały, zapisujemy jako dług do posprzątania po otwarciu sprzedaży.
- **Więcej niż 0:** nie wdrażamy. Przed zakupem trzeba te pola wyczyścić albo wyjaśnić, skąd się wzięły. Czyszczenie to zmiana danych na produkcji, więc obowiązuje pełna procedura z `docs/runbook-krok-d.md` sekcje 9a i 9c oraz z `docs/runbook-admin-cloud-sql-studio.md` sekcje 2 i 6: decyzja Ethana, kopia przed zmianą, blok z `BEGIN`, próba z `ROLLBACK`, dopiero potem `COMMIT` i wpis w dzienniku audytu. Po czyszczeniu odczyt powtarzamy i wymagamy wyniku 0.

## Krok 4. AI w cenie planu: tylko sprawdzenie (Darek)

Zmienna `AI_IN_PLAN` jest włączona od 3 grudnia. Tu niczego nie przestawiamy, tylko potwierdzamy, że nadal jest włączona. Powód: salon kupujący Pro za 97,17 zł oczekuje AI, a zakup Pro nie sprawdza tej zmiennej (opis w `docs/runbook-ai-in-plan.md`, warunek 5). Przy wyłączonym AI salon zapłaciłby za plan bez jego głównego dodatku.

Sprawdzenie: `gh variable get AI_IN_PLAN --repo Danolog/My_Helper_2` ma zwrócić dokładnie `on`. Każda inna wartość, w tym puste pole, oznacza AI wyłączone. Dodatkowo:

- `gh variable get AI_MONTHLY_BUDGET_USD --repo Danolog/My_Helper_2`: pusta wartość oznacza brak sufitu awaryjnego (działają limity planów: Basic 3 USD i 100 wywołań, Pro 8 USD), liczba oznacza sufit na salon, a `0` zablokowałoby AI wszystkim salonom. Pytamy, czy to jest świadoma wartość.
- Po otwarciu zakupu do kosztu AI dochodzą płacące salony Pro, więc wzór „liczba okresów próbnych razy 8 USD” z `docs/runbook-ai-in-plan.md` (warunek 1) przestaje wystarczać. Darek z Felixem wracają do kwoty miesięcznej i potwierdzają, że ją akceptują.

Uwaga do starego runbooka: warunek 6 w `docs/runbook-ai-in-plan.md` (dolny przycisk strony cennika prowadzi do planu Basic) jest nieaktualny, bo przycisk prowadzi już do panelu zakupu, w którym salon wybiera plan. Ten warunek uznajemy za zamknięty, a w osobnej poprawce skreślamy go w tamtym dokumencie.

Jeśli `AI_IN_PLAN` nie jest `on`, ale ma być, włączamy je według `docs/runbook-ai-in-plan.md`, część „Włączenie”: najpierw zmienna repozytorium, potem wdrożenie, potem sprawdzenie.

**Warunek wejścia do kroku 5:** `AI_IN_PLAN` ma wartość `on`. Zakup Pro nie sprawdza tej zmiennej, więc dopóki tak jest, sprzedaż otwieramy tylko przy włączonym AI. To decyzja Ethana z przeglądu bramek z 9 grudnia (warunek 5 w `docs/runbook-ai-in-plan.md`). Bez `on` nie wdrażamy PR5.

## Krok 5. Wdrożenie PR5 (Darek)

Warunki wejścia, wszystkie naraz:

- kroki 1 do 4 zamknięte, każdy z zapisem w kolejce,
- PR5 scalony do głównej gałęzi, a testy na niej zielone (w tym pełny zestaw E2E; uruchamia się dopiero po scaleniu, więc na gałęzi PR5 trzeba go puścić ręcznie przed scaleniem),
- główna gałąź jest tą, którą chcemy wdrożyć (sprawdzenie: `git rev-parse --short=7 origin/main`).

Wdrożenie idzie wyłącznie przez workflow `deploy-cloud-run.yml`, ze środowiska `production-gcp` (wymaga zatwierdzenia). Uruchamiamy je z katalogu głównego repozytorium:

```bash
gh workflow run deploy-cloud-run.yml --repo Danolog/My_Helper_2 --ref main -f run_migrations=false
```

Wartość `run_migrations=false` wpisujemy, jeśli PR5 nie zawiera migracji bazy; jeśli ją zawiera, ustawiamy `true`, a przebieg robi kopię i migrację przed nową wersją (opis w `docs/runbook-krok-d.md`, sekcja 7). Zatwierdzamy środowisko i czekamy na koniec przebiegu (kilkanaście minut: budowa, testy, przełączenie ruchu).

Po przebiegu sprawdzamy, że:

- przebieg zakończył się sukcesem, w tym krok przełączenia ruchu,
- adres `/api/health` odpowiada zdrowo,
- strona cennika pokazuje przy planach cenę brutto 60,27 zł i 97,17 zł oraz możliwość zakupu w panelu, a regulamin ma nową datę wersji (dzień wdrożenia).

Dopóki nie zrobimy kroku 6, nikomu nie ogłaszamy, że sprzedaż jest otwarta.

## Krok 6. Zakup testowy na produkcji (Darek)

To sprawdzenie całego łańcucha na prawdziwych pieniądzach. Robi je Darek, własną kartą, na własnym koncie testowym salonu (nie na koncie prawdziwego klienta). Zakup kosztuje 60,27 zł, a zwrot nie oddaje prowizji Stripe, więc to jest świadomy koszt kilku złotych.

Kolejność i co sprawdzamy:

1. W panelu, w widoku subskrypcji, wybieramy plan Basic, zaznaczamy zgody i przechodzimy do płatności. **Na stronie Stripe widoczna jest kwota 60,27 zł**, bez dopłaty i bez przeliczenia na inną walutę. Inna kwota oznacza włączone Stripe Tax lub Adaptive Pricing: przerywamy, płatności nie kończymy i wracamy do kroku 1. Jeśli zamiast strony Stripe panel pokazuje błąd, a w logach jest `STRIPE_PRICE_MISMATCH` (odpowiedź 503), cena w Stripe nie zgadza się z opisem z kroku 1a albo identyfikatory Basic i Pro są zamienione: poprawiamy cenę lub zmienne i wdrażamy ponownie.
2. Płacimy kartą. Po powrocie do aplikacji panel pokazuje aktywną subskrypcję planu Basic, a informacja o dniach okresu próbnego jest zgodna z tym, co salon zobaczył przed zakupem (zakup kończy okres próbny).
3. W panelu Stripe, w zdarzeniach webhooka, zdarzenia z tej płatności mają odpowiedź **200**. Odpowiedź **400** oznacza zły sekret podpisu (inny niż pokazany przy webhooku w kroku 1f). Odpowiedź **503** oznacza, że webhook nie ma konfiguracji płatności. W obu przypadkach poprawiamy sekrety, wdrażamy ponownie i powtarzamy sprawdzenie.
4. Fakturę wystawiamy w Fakturowni według `docs/operations/fakturowanie-planow.md` (nie czekamy do poniedziałku): nabywca, data otrzymania zapłaty, pozycja „Plan Basic MyHelper” z okresem, kwota brutto dokładnie 60,27 zł, w uwagach numer płatności. Faktura trafia do Krajowego Systemu e-Faktur (albo nie, jeśli działalność ma jeszcze zwolnienie, które Darek potwierdził z księgową w kroku 1h), a kopia przychodzi e-mailem. W Stripe nie przyszedł żaden automatyczny dokument.
5. Zwrot i korekta, jako próba całej ścieżki: zwrot w Stripe w pełnej kwocie, a tego samego dnia faktura korygująca do zera, z numerem płatności w uwagach. Przy zwrocie w okresie czternastu dni dotyczy to także odstąpienia (regulamin punkt 14.3) i anulowania subskrypcji ze skutkiem natychmiastowym, co opisuje ta sama instrukcja w części „Odstąpienie od umowy”. Po zwrocie sprawdzamy, że subskrypcja jest anulowana w Stripe, a panel konta testowego nie pokazuje już aktywnego planu.

Po kroku 6 Darek zapisuje w kolejce: kwotę widoczną na stronie Stripe, kod odpowiedzi webhooka, numer faktury i numer korekty (numery dokumentów w Fakturowni, bez numerów płatności) oraz rzeczywistą stratę na prowizji. Dopiero wtedy sprzedaż uznajemy za otwartą.

Gdy którykolwiek punkt kroku 6 się nie powiedzie, nie ogłaszamy sprzedaży. Jeżeli problem nie daje się naprawić od ręki, przechodzimy do kroku 7. Dziś na produkcji nie ma prawdziwych salonów, więc wycofanie nikomu nie odbiera dostępu. Jeśli przed otwarciem pojawi się prawdziwy salon, rozmowa o nowej wersji regulaminu wymaga ogłoszenia czternaście dni wcześniej (regulamin, punkt 19).

## Krok 7. Wycofanie (Ethan z Darkiem)

Kiedy: krok 6 się nie udał i nie da się go naprawić od ręki, wykryto błąd w cenie albo w fakturowaniu, albo coś innego zmusza nas do zamknięcia sprzedaży.

Jak: jedna zmiana w kodzie, w jednym PR, która przestawia na `false` oba przełączniki otwarcia zakupu:

- `PAID_TERMS_PUBLISHED` w `src/lib/legal/documents.ts` (publikacja regulaminu, polityki prywatności i podprocesorów w wersji dla płatnych planów),
- `PLAN_PURCHASE_SWITCH` w `src/lib/features.ts` (sam zakup).

Oba przełączniki muszą być zmienione razem. Test `__tests__/lib/plan-purchase-paid-terms.test.ts` pilnuje, żeby miały tę samą wartość, a funkcja `isPlanPurchaseOpen()` jest prawdziwa tylko wtedy, gdy oba są włączone. Zmiana tylko jednego pozostawiłaby salonowi widoczny zakup przy nieopublikowanych warunkach albo odwrotnie. Testy, które w PR5 przestawiono na „zakup otwarty”, w PR wycofującym przywracamy do stanu „zakup zamknięty”. Nie kasujemy ich, tylko przepinamy (warunek Ethana przy PR5):

- bloki „zakup otwarty (wartość z modułu)” w testach `PurchaseClosedPanelViews`, `PanelPurchaseStates`, `DashboardTrialBanner`, `DlaSalonowPricingOnSale` i `legal-paid-terms` wracają na atrapę przełącznika z wartością „zamknięty”, a asercje stanu zamkniętego znów biorą wartość z modułu;
- testy przeglądarkowe `tests/dashboard/read-only-purchase.spec.ts` i `tests/dashboard/no-subscription-purchase.spec.ts` wracają do pomijania przy zamkniętym zakupie (`test.skip`);
- instrukcja pomocy w PDF (`public/pomoc/myhelper-instrukcja.pdf`) generujemy ponownie poleceniem `pnpm pomoc:pdf` po przełączeniu, bo test porównuje jej metadane z `PAID_TERMS_PUBLISHED`.

Przy samym otwarciu (PR5 scalany po krokach 1–4) obowiązują trzy zasady: w oknie od scalenia do wdrożenia nic innego nie wchodzi do głównej gałęzi; w tym oknie nie zmieniamy `AI_IN_PLAN`; czerwone testy przeglądarkowe pełne na głównej gałęzi po scaleniu oznaczają natychmiastowe cofnięcie PR5 (revert) przed jakimkolwiek wdrożeniem. Jedyny wyjątek to błąd samego importu stałej w teście przeglądarkowym, który można naprawić jednym commitem z recenzją.

Potem wdrożenie tą samą drogą co w kroku 5 (workflow `deploy-cloud-run.yml`, główna gałąź) i sprawdzenie, że zakup znów jest zamknięty: strona cennika i panel pokazują informację o zamkniętym zakupie.

Skutki, o których trzeba pamiętać:

- Wersja regulaminu wraca do poprzedniej (z 10 grudnia 2026). Zgody złożone na wersję płatną (z datą dnia wdrożenia) różnią się wtedy od obowiązującej wersji, więc salon, który już zaakceptował wersję płatną, zostanie poproszony o ponowną akceptację przy kolejnym zakupie.
- Subskrypcje już opłacone w Stripe nie znikają same. Każdy prawdziwy zakup z okresu otwarcia obsługujemy ręcznie: zwrot, faktura korygująca i anulowanie subskrypcji w Stripe (`docs/operations/fakturowanie-planow.md`). Webhook nadal działa i przyjmuje zdarzenia także po wycofaniu, żeby odnowienia i anulowania trafiały do bazy.
- Ceny, sekrety, webhook i alert zostają w Stripe i w chmurze bez zmian. Nie usuwamy ich przy wycofaniu, bo ponowne otwarcie sprzedaży wymaga wtedy tylko nowego PR i wdrożenia.

## Czego nie robić

- Nie wdrażać PR5, zanim kroki 1 do 4 mają zapis o zamknięciu.
- Nie włączać Stripe Tax, Adaptive Pricing ani automatycznych faktur i paragonów Stripe.
- Nie dodawać zdarzeń webhooka ponad dziewięć wymienionych i nie pomijać żadnego z nich.
- Nie wpisywać do repozytorium, do tego dokumentu ani do zgłoszeń: kluczy i sekretów Stripe, identyfikatorów cen, identyfikatora projektu chmury, adresów e-mail, numerów płatności i subskrypcji.
- Nie czyścić pól `scheduled_*` bez pełnej procedury zmiany danych na produkcji.
- Nie przestawiać tylko jednego z dwóch przełączników otwarcia zakupu.
