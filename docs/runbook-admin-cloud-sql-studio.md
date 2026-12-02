# Runbook: administracja salonami w Cloud SQL Studio

Dla kogo: właściciel (Darek). Do czego: sprawdzenie salonu, przedłużenie triala, zmiana planu Basic/Pro, wyłączenie i ponowne włączenie dostępu. Zamiast panelu administratora w aplikacji.

**Jedno miejsce z regułami: `docs/runbook-krok-d.md`, sekcje 9a i 9c.** Ten runbook jest tylko sposobem wykonania w Cloud SQL Studio (zamiast `psql` przez proxy) i nie dubluje reguł: kto decyduje, kopia przed zmianą, blokada wiersza, kontrola przed `COMMIT`, wpis w dzienniku audytu, rejestr odczytów sekretu. Przy rozbieżności obowiązuje 9a.

Wszystkie zapytania sprawdzone na schemacie (`src/lib/schema.ts`, `drizzle/`) i na logice kodu (`src/lib/subscription-predicates.ts`, `src/lib/subscription.ts`, `src/app/api/admin/salon-plans/route.ts`, `src/lib/server/system/admin-plans.ts`). Nie były uruchamiane na bazie produkcyjnej: pierwsze użycie zawsze jako próba (patrz „Zasada bezpieczeństwa").

## RODO (od Ryana)

Danych klientów salonu (imiona, telefony, e-maile, notatki, alergie) nie przeglądamy bez zgłoszenia salonu; dostęp tylko w zakresie potrzebnym do obsługi zgłoszenia (umowa powierzenia). Nazwy salonów, plany i stany subskrypcji to nasze dane.

W praktyce: zapytania poniżej czytają tylko tabele `salons`, `salon_subscriptions`, `subscription_plans` oraz same liczby z innych tabel (`count(*)`). Nie pisz zapytań, które wybierają kolumny z tabel `clients`, `appointments`, `notifications` i podobnych.

## 1. Jak wejść

**Kto uruchamia.** Wyłącznie właściciel, ręcznie, w przeglądarce (profil bez rozszerzenia Claude, którym agenci mogą sterować). Sesja główna i agenci nie logują się do Studio i nie uruchamiają tych zapytań (DPA § 9 ust. 1 i 10). Do rozmowy z sesją główną trafiają tylko liczby i wyniki kontroli („1 wiersz", `COMMIT`, stara i nowa data), bez wierszy z bazy, nazw, slugów i e-maili (jak `docs/runbook-krok-d.md`, sekcja 9a).

Wartości (nie wpisuj ich do repo, notatek ani czatu):

| Symbol | Skąd wziąć |
|---|---|
| `<PROJECT_ID>` | Konsola GCP, selektor projektu u góry (kolumna „ID"). Lista zmiennych repo: `gh variable list` |
| `<INSTANCE>` | Konsola GCP, SQL, lista instancji: instancja produkcyjna |
| `<DB>` | Konsola GCP, SQL, `<INSTANCE>`, zakładka Databases. Ta sama wartość jest w sekrecie `postgres-url` (Secret Manager) |

Kroki:

1. Konsola GCP, projekt `<PROJECT_ID>`, SQL, instancja `<INSTANCE>`, w menu po lewej **Cloud SQL Studio**.
2. Baza: `<DB>`. Użytkownik: patrz niżej. Hasło: z Secret Manager, sekret `postgres-url` (hasło jest wewnątrz adresu; skopiuj tylko hasło, nie wklejaj całego adresu nigdzie indziej, po zalogowaniu wyczyść schowek). Każdy odczyt `postgres-url` = wpis w rejestrze odczytów sekretów (`docs/runbook-krok-d.md`, sekcja 9c), przed zamknięciem sesji. Odczyt bez wpisu = incydent P0.
3. Na początek sprawdź, kim jesteś i czy widzisz dane:

```sql
SELECT current_user,
       (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS omija_rls,
       (SELECT count(*) FROM salons) AS salony_widoczne;
```

Oczekiwane: `salony_widoczne` równe liczbie salonów (nie 0).

### Którym użytkownikiem się logować (RLS)

Tabele salonowe mają włączone RLS (polityki `tenant_isolation` i `tenant_self`, migracje `drizzle/0005` i `0010`): wiersz jest widoczny tylko, gdy ustawiona jest zmienna sesji `app.current_salon_id`. Polityk nie ma w trybie FORCE (w repo `FORCE ROW LEVEL SECURITY` występuje tylko w komentarzu migracji 0021 i skryptu kontrolnego), więc **właściciel tabel omija RLS**.

- Właścicielem obiektów w schemacie `public` jest login serwisowy aplikacji `myhelper_svc` (`docs/runbook-przelaczenie-bazy.md`, krok o zmianie loginu). Ten login widzi wszystkie salony i do niego jest hasło w `postgres-url`. **Loguj się nim.**
- Rola `myhelper_app` (rola RLS aplikacji) nie ma loginu i nie nadaje się do Studio.
- Użytkownik IAM albo inny login, który nie jest właścicielem tabel i nie ma `BYPASSRLS`, zobaczy 0 salonów (RLS zwraca zero wierszy zamiast błędu). Jeśli zapytanie kontrolne wyżej pokazuje 0 przy istniejących salonach, to jest ten przypadek: wyloguj się i wejdź jako `myhelper_svc`.
- Użytkownik `postgres` (cloudsqlsuperuser) nie jest właścicielem tabel; czy omija RLS na tej instancji, nie jest potwierdzone w repo. Nie zakładaj, użyj zapytania kontrolnego.

Uwaga: jako właściciel omijasz RLS także przy zapisie. **Każda zmiana musi mieć warunek salonu** (poniższe zapytania go mają). UPDATE bez `WHERE` zmieni wszystkie salony.

## 2. Zasada bezpieczeństwa

### Wymagania procedury (źródło: 9a i 9c)

| Zmiana | Decyzja | Kopia na żądanie przed zmianą | Wpis w dzienniku audytu |
|---|---|---|---|
| Przedłużenie triala (zapytanie 2) | CTO (9a „Kto”) | tak, krok 1 z 9a (sesja główna, `gcloud`, bez połączenia z bazą) | tak, krok 5 z 9a |
| Zmiana planu (zapytanie 3), wyłączenie (4a), włączenie (4b) | CTO, tak jak przy przedłużeniu (9a obejmuje przedłużenie; reszta zmian subskrypcji idzie tą samą drogą, dopóki nie ma osobnej decyzji) | tak, jak krok 1 z 9a. Propozycja: przy zmianie jednego wiersza zastąpić kopię starymi wartościami we wpisie i PITR (7 dni); to decyzja Darka i CTO, obowiązuje dopiero po zapisie w 9a | tak, sekcja 6 |

Odczyt (zapytania 0, 1, A, B) nie wymaga decyzji CTO, kopii ani wpisu o zmianie. Odczyt hasła z `postgres-url` ma zawsze wpis w rejestrze 9c.

Ta sama reguła co w 9a: sesja główna i agenci nie łączą się z bazą ani nie uruchamiają zapytań; Studio uruchamia właściciel. Sesja główna robi kopię (jeśli wymagana) i wpis w dzienniku.

### Kroki

1. Najpierw SELECT: sprawdź salon i jego aktualny wiersz subskrypcji (zapytanie 1 lub A).
2. Zmiana tylko w `BEGIN; ... COMMIT;`, z podglądem wyniku przed `COMMIT`.
3. Wątpliwość, 0 wierszy, więcej wierszy niż jeden, dziwna data: `ROLLBACK;`.

Czy Studio trzyma jedną sesję między kolejnymi uruchomieniami, nie jest sprawdzone. Dlatego każda zmiana poniżej jest **jednym blokiem** zakończonym `ROLLBACK;` (próba: widzisz wynik po zmianie, nic się nie zapisuje). Gdy wynik jest dobry, uruchom ten sam blok jeszcze raz, zmieniając ostatnią linię na `COMMIT;`. Potem sprawdź zapytaniem A.

Uruchamiaj zawsze **cały blok**, bez zaznaczania fragmentu. Zaznaczony i uruchomiony sam `UPDATE` wykona się bez `BEGIN`, czyli od razu na stałe. Pierwsze polecenia po `BEGIN;` (`SET LOCAL ...`) ustawiają limity czasu: zapis nie zawiśnie na blokadzie wiersza trzymanej przez aplikację.

Nie otwieraj podglądu tabel (`clients`, `appointments` i innych z danymi klientów) w panelu bocznym Studio: podgląd pokazuje wiersze z danymi osobowymi (sekcja RODO wyżej).

Jak wskazać salon: w każdym zapytaniu jest jedno miejsce `'<SLUG>'` (adres salonu, np. z `/s/<slug>`). Slug jest unikalny, więc podzapytanie zwraca jeden salon albo błąd.

- Po nazwie (znajdź slug): zapytanie 0.
- Po id salonu (tak przekazuje parametr 9a krok 1): zamień `(SELECT id FROM salons WHERE slug = '<SLUG>')` na `'<ID_SALONU>'`. Błędne id daje 0 wierszy, nie wszystkie salony.
- Po e-mailu właściciela: zamień `(SELECT id FROM salons WHERE slug = '<SLUG>')` na
  `(SELECT s.id FROM salons s JOIN "user" u ON u.id = s.owner_id WHERE lower(u.email) = lower('<EMAIL>'))`. Jedno konto = jeden salon (`salons_owner_id_uq`), e-mail konta jest unikalny.

Czasy: kolumny to `timestamp` bez strefy, aplikacja zapisuje czas UTC. Dlatego w SQL używamy `(now() AT TIME ZONE 'UTC')`, nie samego `now()`.

## 3. Jak kod liczy dostęp

Źródło: `resolveSalonAccess` w `src/lib/subscription-predicates.ts`. Wiersz „bieżący" to status `trialing` albo `active` (co najwyżej jeden na salon, indeks `salon_subscriptions_salon_current_uq`); bez niego liczy się najnowszy wiersz po `created_at`.

| status w bazie | pełny dostęp, gdy | w przeciwnym razie |
|---|---|---|
| `trialing` | `trial_ends_at` jest w przyszłości | tylko odczyt (stan `expired`); brak daty = też `expired` |
| `active` | zawsze (daty nie mają wpływu) | |
| `past_due` | do `current_period_end` + 7 dni | tylko odczyt |
| `canceled` | `current_period_end` jest w przyszłości | tylko odczyt |
| inny | nigdy | tylko odczyt (`inactive`) |
| brak wierszy | nigdy | tylko odczyt (`none`) |

Plan salonu to `plan_id` wybranego wiersza (`subscription_plans.slug`: `basic`, `pro`). Bez pełnego dostępu aplikacja pokazuje `basic`. `current_period_start` nie wpływa na dostęp.

Co zmienia „tylko odczyt": w kodzie znalazłem go w interfejsie panelu, w bramce AI (`src/lib/ai/gate.ts`, `aiAvailableFor`) i w odpowiedzi `GET /api/subscriptions/current`. Nie znalazłem w repo osobnej blokady zapisów w pozostałych endpointach API. Nie obiecuj salonowi „twardej blokady".

### Cache

Nie ma cache planu ani subskrypcji po stronie serwera: `readSalonAccess` czyta bazę przy każdym sprawdzeniu, a plan nie siedzi w sesji logowania (sesja 15 min nie przechowuje planu). Panel pobiera stan przez `/api/subscriptions/current` z `cache: "no-store"` (`src/hooks/use-subscription.ts`), raz przy wejściu na stronę. Czekać ani niczego czyścić nie trzeba: salon widzi zmianę po odświeżeniu strony (F5). Otwarty wcześniej ekran sam się nie odświeży.

## 4. Zapytania

### 0. Znajdź salon (po nazwie albo slugu)

```sql
SELECT id, name, slug, created_at
FROM salons
WHERE name ILIKE '%<FRAGMENT NAZWY>%' OR slug = '<SLUG>'
ORDER BY name;
```

### 1. Lista salonów: plan, status, koniec triala, dostęp

Odpowiednik `listSalonPlansForAdmin` (`/admin/plany`), z dodatkiem wyliczonego dostępu (reguły z tabeli w sekcji 3). Stan liczony jest z wiersza bieżącego (`trialing`/`active`), a bez niego z najnowszego, jak w `pickSalonAccessRow`.

```sql
SELECT s.name,
       s.slug,
       p.slug AS plan,
       ss.status,
       ss.trial_ends_at,
       ss.current_period_end,
       (ss.stripe_subscription_id IS NOT NULL) AS stripe,
       (ss.scheduled_plan_id IS NOT NULL) AS zaplanowana_zmiana_planu,
       CASE
         WHEN ss.id IS NULL THEN 'tylko odczyt (brak subskrypcji)'
         WHEN ss.status = 'trialing' AND ss.trial_ends_at > (now() AT TIME ZONE 'UTC') THEN 'pelny (trial)'
         WHEN ss.status = 'trialing' THEN 'tylko odczyt (trial skonczony)'
         WHEN ss.status = 'active' THEN 'pelny'
         WHEN ss.status = 'past_due' AND ss.current_period_end + interval '7 days' > (now() AT TIME ZONE 'UTC') THEN 'pelny (luka platnosci 7 dni)'
         WHEN ss.status = 'canceled' AND ss.current_period_end > (now() AT TIME ZONE 'UTC') THEN 'pelny do konca okresu'
         ELSE 'tylko odczyt'
       END AS dostep
FROM salons s
LEFT JOIN LATERAL (
  SELECT x.*
  FROM salon_subscriptions x
  WHERE x.salon_id = s.id
  ORDER BY (x.status IN ('trialing', 'active')) DESC, x.created_at DESC, x.id DESC
  LIMIT 1
) ss ON true
LEFT JOIN subscription_plans p ON p.id = ss.plan_id
ORDER BY s.name, s.id;
```

### A. Podgląd subskrypcji jednego salonu (przed i po każdej zmianie)

Wszystkie wiersze salonu, najnowszy pierwszy. Pokazuje kolumny, które zmieniają zapytania 2 do 4.

```sql
SELECT ss.id, p.slug AS plan, ss.status, ss.trial_ends_at,
       ss.current_period_start, ss.current_period_end, ss.canceled_at,
       (ss.stripe_subscription_id IS NOT NULL) AS stripe,
       sp.slug AS zaplanowany_plan, ss.scheduled_change_at, ss.created_at
FROM salon_subscriptions ss
JOIN subscription_plans p ON p.id = ss.plan_id
LEFT JOIN subscription_plans sp ON sp.id = ss.scheduled_plan_id
WHERE ss.salon_id = (SELECT id FROM salons WHERE slug = '<SLUG>')
ORDER BY ss.created_at DESC, ss.id DESC;
```

Przed każdą zmianą: wiersz bieżący (`trialing`/`active`) ma być dokładnie jeden, `stripe` = false, `zaplanowany_plan` puste. Inaczej nie zmieniaj w SQL (patrz „Kiedy NIE").

### 2. Przedłuż trial do wskazanej daty

Wykonanie kroków 2 do 4 z 9a w Studio: ta sama blokada wiersza (`FOR UPDATE`), te same kontrole `po_teraz` i `po_starej`, w jednej instrukcji. **Przed:** kopia na żądanie i parametry (9a krok 1). **Po:** wpis w dzienniku (sekcja 6, 9a krok 5). Datę `<DATA_UTC>` podaj w UTC, np. `2027-03-01 23:00:00`, według zasad z 9a („Data w UTC”): północ czasu polskiego to 23:00 UTC zimą i 22:00 UTC latem.

Kolumny razem: `trial_ends_at` i `current_period_end` (rejestracja ustawia je na tę samą datę; `register-subscription`). Nie ruszamy: `status`, `current_period_start`, `plan_id`, `scheduled_*`. Blokada wiersza i warunki z 9a (`trialing`, bez Stripe) są w zapytaniu; nowa data musi być późniejsza od starej i od teraz, inaczej zmiana się nie wykona (0 wierszy), więc literówka w roku nie zapisze daty z przeszłości.

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

WITH przed AS (
  SELECT id, trial_ends_at AS stara
  FROM salon_subscriptions
  WHERE salon_id = (SELECT id FROM salons WHERE slug = '<SLUG>')
    AND status = 'trialing'
    AND stripe_subscription_id IS NULL
  FOR UPDATE
)
UPDATE salon_subscriptions ss
SET trial_ends_at      = '<DATA_UTC>'::timestamp,
    current_period_end = '<DATA_UTC>'::timestamp
FROM przed
WHERE ss.id = przed.id
  AND '<DATA_UTC>'::timestamp > przed.stara
  AND '<DATA_UTC>'::timestamp > (now() AT TIME ZONE 'UTC')
RETURNING current_user AS login, ss.status,
          przed.stara, ss.trial_ends_at AS nowa,
          ss.trial_ends_at > (now() AT TIME ZONE 'UTC') AS po_teraz,
          ss.trial_ends_at > przed.stara AS po_starej,
          ss.current_period_end = ss.trial_ends_at AS okres_rowny;

ROLLBACK;  -- po sprawdzeniu zmień na COMMIT; i uruchom blok jeszcze raz
```

Oczekiwane: dokładnie 1 wiersz, `login` = `myhelper_svc`, `status` = `trialing`, `nowa` równa wpisanej dacie, `po_teraz` = `t`, `po_starej` = `t`, `okres_rowny` = `t`. Każda rozbieżność albo 0 wierszy (salon nie jest w `trialing`, ma Stripe, slug błędny albo data nie jest późniejsza od starej i od teraz) = zostaw `ROLLBACK;`, sprawdź zapytaniem A i zapytaj CTO. Przy `active` salon już płaci i nie ma czego przedłużać. Zapisz `stara` dokładnie tak, jak wypisał Studio (do wpisu w dzienniku). Po `COMMIT` salon ma pełny dostęp (stan `trialing`).

### 3. Zmień plan Basic na Pro (albo Pro na Basic)

To samo, co robi `POST /api/admin/salon-plans`: zmienia **tylko** `plan_id` bieżącego wiersza. Status, `trial_ends_at`, okres zostają. Warunki z trasy powtórzone: wiersz bez Stripe (`stripe_subscription_id IS NULL`), bez zaplanowanej zmiany (`scheduled_plan_id IS NULL`), plan inny niż obecny. Trasa nie filtruje po `subscription_plans.is_active`, my też nie.

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

UPDATE salon_subscriptions
SET plan_id = (SELECT id FROM subscription_plans WHERE slug = '<pro albo basic>')
WHERE salon_id = (SELECT id FROM salons WHERE slug = '<SLUG>')
  AND status IN ('trialing', 'active')
  AND stripe_subscription_id IS NULL
  AND scheduled_plan_id IS NULL
  AND plan_id <> (SELECT id FROM subscription_plans WHERE slug = '<pro albo basic>')
RETURNING id, status,
          (SELECT slug FROM subscription_plans WHERE id = plan_id) AS nowy_plan,
          trial_ends_at, current_period_end;

ROLLBACK;  -- po sprawdzeniu zmień na COMMIT; i uruchom blok jeszcze raz
```

Oczekiwane: 1 wiersz z `nowy_plan` równym wpisanemu. 0 wierszy: salon już ma ten plan, ma Stripe albo zaplanowaną zmianę (trasa zwróciłaby 409). Błąd o `NULL` w `plan_id`: literówka w slugu planu.
Skutek: bramka planu czyta `plan_id` przy każdym sprawdzeniu, więc wystarczy ta jedna kolumna. Przy pełnym dostępie i otwartej fladze `AI_IN_PLAN` Basic ma tanie funkcje AI z limitem 100 wywołań w miesiącu, a Pro pełne AI z miesięcznym budżetem (`PLAN_AI_LIMITS` w `src/lib/ai/plan-ai-limits.ts`). Przy zamkniętej fladze żaden plan nie ma AI, także Pro.

#### Zmiana planu na prośbę salonu: ślad i potwierdzenie

Zmianę planu robimy tylko na prośbę właściciela salonu wysłaną e-mailem na `kontakt@nordsignal.cc` (tak mówi aplikacja: „Zmianę planu na Pro zgłoś e-mailem…”, „Zmianę planu na Basic zgłoś e-mailem…”, i regulamin pkt 12.10). Przy każdej zmianie planu, także z Pro na Basic:

1. **Wpis audytowy** (sekcja 6, nagłówek „zmiana planu nr N”) ma dodatkowo: **kto** wykonał zmianę (rola: „właściciel, Cloud SQL Studio” albo „administrator, `/admin/plany`”), **kiedy** (data i godzina UTC `COMMIT` albo zapisu w `/admin/plany`), **na czyją prośbę** („prośba właściciela salonu e-mailem z dnia RRRR-MM-DD”). Przy zmianie w `/admin/plany`: znacznik czasu wpisu `[Admin] Salon plan changed` z logów (pole `adminUserId`, `src/app/api/admin/salon-plans/route.ts`) jako dowód. We wpisie nie ma adresu e-mail, nazwy salonu ani sluga (zasada z sekcji 6).
2. **E-mail salonu z prośbą** trafia jako załącznik do prywatnego zgłoszenia zespołu, w którym trzymamy powiązanie numeru wpisu z salonem (sekcja 6). Do repozytorium, notatek i czatu nie trafia.
3. **E-mail potwierdzający do salonu** wysyła właściciel z `kontakt@nordsignal.cc` po `COMMIT` i sprawdzeniu zapytaniem A, według szablonu niżej. Datę wysłania dopisujemy do zgłoszenia z punktu 2.

Szablon e-maila (zmiana na Pro):

> Temat: MyHelper: plan Pro w Twoim salonie
>
> Dzień dobry,
>
> zgodnie z Twoją prośbą z dnia RRRR-MM-DD Twój salon korzysta od dziś z planu Pro.
>
> Warunki planu Pro (regulamin, pkt 12):
> - Cena planu Pro to 79 zł netto miesięcznie. W czasie pilotażu nie pobieramy opłat za żaden plan. Płatną subskrypcję możemy wprowadzić tylko nową wersją regulaminu i tylko za Twoją wyraźną zgodą na cenę i warunki płatności.
> - Plan Pro obejmuje wszystko z planu Basic oraz pozostałe funkcje AI: asystenta (rozmowa o danych salonu), analizę trendów, rekomendacje i podsumowanie wizyty.
> - Użycie AI w planie Pro ma miesięczny limit. Po jego wykorzystaniu funkcje AI są niedostępne do końca miesiąca i wracają 1. dnia następnego miesiąca. Pozostałe funkcje aplikacji działają bez zmian.
> - Podsumowanie wizyty jest domyślnie wyłączone. Możesz je włączyć w Ustawieniach, w sekcji funkcji AI, po przeczytaniu ostrzeżenia o przekazywaniu notatek z wizyty do Google (usługa Vertex AI).
> - W czasie pilotażu funkcje AI mogą być wyłączone dla wszystkich planów, także dla planu Pro.
> - Okres próbny i jego termin się nie zmieniają.
>
> Zmianę widać po odświeżeniu strony panelu. Powrót do planu Basic zgłoś odpowiedzią na tego e-maila.
>
> Pozdrawiam,
> MyHelper

Szablon e-maila (zmiana na Basic):

> Temat: MyHelper: plan Basic w Twoim salonie
>
> Dzień dobry,
>
> zgodnie z Twoją prośbą z dnia RRRR-MM-DD Twój salon korzysta od dziś z planu Basic.
>
> Warunki planu Basic (regulamin, pkt 12):
> - Cena planu Basic to 49 zł netto miesięcznie. W czasie pilotażu nie pobieramy opłat za żaden plan. Płatną subskrypcję możemy wprowadzić tylko nową wersją regulaminu i tylko za Twoją wyraźną zgodą na cenę i warunki płatności.
> - Funkcje AI w planie Basic to wyszukiwanie, opis usługi i podpis zdjęcia, łącznie do 100 wywołań w miesiącu, a także poprawianie zdjęć poza tym limitem. Po wykorzystaniu limitu te funkcje wracają 1. dnia następnego miesiąca.
> - Asystent, analiza trendów, rekomendacje i podsumowanie wizyty nie działają w planie Basic. Jeśli podsumowanie wizyty było włączone, od dziś nie przekazujemy do Google notatek z wizyt. Zapytania, które Google już przechowuje, są usuwane po upływie 90 dni.
> - W czasie pilotażu funkcje AI mogą być wyłączone dla wszystkich planów.
> - Okres próbny i jego termin się nie zmieniają.
>
> Zmianę widać po odświeżeniu strony panelu. Powrót do planu Pro zgłoś odpowiedzią na tego e-maila.
>
> Pozdrawiam,
> MyHelper

W szablonach nie ma kwot w USD ani liczby wywołań w planie Pro (limit Pro liczymy z szacunku kosztu). Treść warunków ma być zgodna z regulaminem pkt 12. Zmiana regulaminu = zmiana szablonu w tym samym PR.

### 4a. Wyłącz subskrypcję (dostęp tylko do odczytu)

W kodzie nie ma stanu „wyłączona". Wyłączenie to lokalne anulowanie, takie jak robi `POST /api/subscriptions/cancel` dla wiersza bez Stripe: `status = 'canceled'`, `canceled_at` = teraz. Dodatkowo ustawiamy `current_period_end` na teraz: wtedy `canceled` kończy pełny dostęp od razu (inaczej trwałby do końca okresu). Nie ruszamy: `trial_ends_at`, `current_period_start`, `plan_id`, `scheduled_*`.

Zanim uruchomisz: zapisz sobie wynik zapytania A (stare `status`, `trial_ends_at`, `current_period_end`), będą potrzebne do wycofania.

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

UPDATE salon_subscriptions
SET status             = 'canceled',
    canceled_at        = (now() AT TIME ZONE 'UTC'),
    current_period_end = (now() AT TIME ZONE 'UTC')
WHERE salon_id = (SELECT id FROM salons WHERE slug = '<SLUG>')
  AND status IN ('trialing', 'active')
  AND stripe_subscription_id IS NULL
RETURNING id, status, canceled_at, current_period_end;

ROLLBACK;  -- po sprawdzeniu zmień na COMMIT; i uruchom blok jeszcze raz
```

Oczekiwane: 1 wiersz. Salon po odświeżeniu widzi stan `canceled` / tylko odczyt, AI wyłączone. Dane salonu zostają nietknięte.

### 4b. Włącz ponownie

Przywraca ostatnio anulowany wiersz salonu (bez Stripe) jako okres próbny na N dni, jak rejestracja: `status = 'trialing'`, `trial_ends_at` = teraz + N dni, `current_period_start` = teraz, `current_period_end` = `trial_ends_at`, `canceled_at` = NULL. `plan_id` i `scheduled_*` zostają. Jeśli salon ma już inny wiersz bieżący, baza odrzuci zmianę błędem `salon_subscriptions_salon_current_uq` (to zabezpieczenie, nie awaria).

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

UPDATE salon_subscriptions
SET status               = 'trialing',
    trial_ends_at        = (now() AT TIME ZONE 'UTC') + make_interval(days => <N>),
    current_period_start = (now() AT TIME ZONE 'UTC'),
    current_period_end   = (now() AT TIME ZONE 'UTC') + make_interval(days => <N>),
    canceled_at          = NULL
WHERE id = (
  SELECT id
  FROM salon_subscriptions
  WHERE salon_id = (SELECT id FROM salons WHERE slug = '<SLUG>')
    AND status = 'canceled'
    AND stripe_subscription_id IS NULL
  ORDER BY created_at DESC, id DESC
  LIMIT 1
)
  AND status = 'canceled'
  AND stripe_subscription_id IS NULL
RETURNING id, status, trial_ends_at, current_period_end, canceled_at;

ROLLBACK;  -- po sprawdzeniu zmień na COMMIT; i uruchom blok jeszcze raz
```

Warunki `status` i `stripe_subscription_id` są powtórzone poza podzapytaniem celowo: przy równoległej zmianie wiersza Postgres sprawdza ponownie tylko warunki zewnętrznego `WHERE`, nie podzapytania.

Włączenie zawsze jako okres próbny. Stanu „opłacony ręcznie” (`active` bez Stripe) nie ustawiamy w SQL: nie ma go w kodzie ani w gotowych zapytaniach. Taka potrzeba = pytanie do CTO, nie ręcznie pisany UPDATE.

### B. Podgląd salonu (bez danych osobowych klientów)

Dane salonu i same liczby. Nie ma tu żadnej kolumny z tabeli klientów.

```sql
SELECT s.id, s.name, s.slug, s.industry_type, s.created_at,
       (SELECT count(*) FROM clients      WHERE salon_id = s.id) AS klienci,
       (SELECT count(*) FROM appointments WHERE salon_id = s.id) AS wizyty,
       (SELECT count(*) FROM employees    WHERE salon_id = s.id) AS pracownicy,
       (SELECT count(*) FROM services     WHERE salon_id = s.id) AS uslugi
FROM salons s
WHERE s.slug = '<SLUG>';
```

Do tego zapytanie A (stan subskrypcji).

## 5. Kiedy NIE zmieniać w SQL

- `stripe` = true (`stripe_subscription_id` ustawione): plan, status i okres tego wiersza prowadzi Stripe (webhooki zapisują stan ze Stripe i nadpiszą ręczną zmianę). Zmieniaj w Stripe albo przez aplikację. Trasa administratora też to odrzuca (409 `STRIPE_MANAGED`).
- `zaplanowany_plan` niepusty (`scheduled_plan_id`, `scheduled_change_at`): obniżka planu na koniec okresu. Trasa odrzuca (409 `SCHEDULED_CHANGE`). Nie czyść tych kolumn bez decyzji, po co zmiana została zaplanowana.
- Status `past_due` albo inny niż `trialing`/`active`/`canceled`: nie ma gotowego zapytania; zapytaj, zanim cokolwiek zmienisz.
- Więcej niż jeden wiersz bieżący albo 0 wierszy po UPDATE: `ROLLBACK`, sprawdź zapytaniem A.

## 6. Po zmianie i wpis w dzienniku audytu

1. Uruchom zapytanie A: stan zgodny z oczekiwanym.
2. Poproś salon o odświeżenie strony (F5); nie ma cache do czyszczenia.
3. **Wpis w dzienniku audytu po każdej zmianie** (nie wystarcza notatka prywatna): ten sam mechanizm co w 9a krok 5, czyli komentarz w #121 dodany przez sesję główną, jak przy kopiach na żądanie. Właściciel przekazuje sesji głównej tylko liczby i wartości niepowiązane z osobą: rodzaj zmiany, starą i nową wartość, wynik („1 wiersz”, `COMMIT`).

   | Zmiana | Nagłówek wpisu | Stara i nowa wartość we wpisie |
   |---|---|---|
   | Przedłużenie triala | „przedłużenie pilotażu nr N” (numeracja z 9a, bez zmian) | `trial_ends_at` (stara `stara`, nowa `nowa`) |
   | Zmiana planu | „zmiana planu nr N” | slug planu przed i po; kto, kiedy (UTC), na czyją prośbę (sekcja 4, zapytanie 3, „Zmiana planu na prośbę salonu”) |
   | Wyłączenie | „wyłączenie dostępu nr N” | `status` i `current_period_end` przed i po |
   | Włączenie | „włączenie dostępu nr N” | `status`, `trial_ends_at` przed i po |

   Wpis zawiera też: wynik „1 wiersz”, id kopii z kroku 1 (przy przedłużeniu) oraz „decyzja CTO, zapis wykonał właściciel (Cloud SQL Studio)”. Wpis **nie zawiera** id salonu ani jego skrótu, sluga, nazwy salonu, adresów e-mail ani danych osobowych. Powiązanie numeru z salonem trzymamy poza repozytorium, w prywatnym zgłoszeniu zespołu (jak w 9a krok 5).
4. Cotygodniowy przegląd z 9a czyta te wpisy bez łączenia się z bazą.

Zmiana w Studio nie zostawia śladu w logach aplikacji (trasa administratora loguje `[Admin] Salon plan changed`, SQL nie), a audyt Data Access dla Cloud SQL, jeśli włączony, pokazuje co najwyżej połączenia, nie treść SQL. Wpis w #121 jest więc dziś jedynym śladem treści zmiany; brak wpisu traktuj jak brak procedury.

## 7. Docelowo (plan przed pierwszym prawdziwym salonem, bez wdrażania)

Dziś: logowanie jako `myhelper_svc` (login aplikacji z pełnym zapisem) przez hasło z `postgres-url`. Akceptowalne przy zerze prawdziwych salonów i warunkach z sekcji 1, nie przed pierwszym prawdziwym salonem. Plan docelowy (rekomendacja Ryana, PR #623):

1. **Logowanie IAM** zamiast hasła: flaga instancji `cloudsql.iam_authentication=on` i użytkownik IAM (`CLOUD_IAM_USER`) dla osobnego konta administratora Google, nie konta zalogowanego na Macu, na którym pracują agenci. Odpada hasło, schowek i odczyt `postgres-url`.
2. **Rola `myhelper_admin`** (NOLOGIN, NOBYPASSRLS) z minimalnymi prawami: `SELECT` na `salons` i `subscription_plans`; `SELECT` i `UPDATE` tylko na kolumnach `status, trial_ends_at, current_period_start, current_period_end, canceled_at, plan_id` w `salon_subscriptions`; polityki RLS `TO myhelper_admin USING (true)` na tych trzech tabelach. Bez praw do `clients`, `appointments` i innych tabel z danymi klientów; liczniki z zapytania B przez funkcję `SECURITY DEFINER` zwracającą same liczby. Wtedy zasada RODO jest egzekwowana przez bazę.
3. **pgaudit** (flaga `cloudsql.enable_pgaudit`, restart instancji), włączony na poziomie roli: `ALTER ROLE myhelper_admin SET pgaudit.log = 'write, ddl'`. Zapisuje treść zapytań tej roli, więc zastępuje ręczny wpis jako dowód zmiany (wpis w #121 zostaje jako decyzja). Dodatkowo audyt Data Access dla `cloudsql.googleapis.com` (zakres wpisów sprawdzić w dokumentacji Cloud SQL przed włączeniem).
4. Zakres: migracja (rola, polityki, funkcja) i zmiana flag instancji produkcyjnej, więc pełny proces z Ethanem i zgoda Darka, razem z decyzją o osobnym koncie administratora GCP.

Do czasu wdrożenia nie zakładaj, że te zabezpieczenia istnieją.
