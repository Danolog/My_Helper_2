# Procedura — zatrzymanie zapisów i przełączenie ruchu

> **Wariant obowiązujący (plan 1.4, 2026-11-22): pusta baza, bez kopii.**
> Cloud SQL startuje ze schematem z migracji, bez danych z Neona. Neona nie
> kopiujemy, nie zamrażamy i nie zmieniamy do zadania 0.13 planu. Stripe nie
> był nigdy używany na produkcji. Logowanie Google jest wyłączone na betę
> (`production-gcp` bez `GOOGLE_CLIENT_ID`).
>
> - **Obowiązuje:** P1–P7, P8 jako „nie dotyczy”, P10, P11, P12 (przy F2 =
>   tak), P13, P14; W0–W4 i W6; T1–T7 (T1 to sam odczyt `all`, bo W5 odpada);
>   K1; R5; sekcja 5 przy stopie przed 2.9; sekcja 6 w wersji wariantu;
>   sekcja 7. Fakty: F1, F3, F4, F5 (tylko zakresy `POSTGRES_URL`), F8.
> - **Nie obowiązuje w wariancie bez kopii (plan 1.4):** W5 i W7 (chroniły
>   kopię i zamrożenie); w 0.3 wiersze W5 → T1 i W7; F2 jako warunek okna;
>   F6 i część F5 o `GOOGLE_CLIENT_ID`; ścieżki danych z odmrażaniem — droga A
>   pkt 1–2, droga B jako osobna droga (sekcja 4), droga C, okno powrotu
>   (3.3 runbooka przełączenia).
> - **Nie dotyczy (Stripe nieużywany):** L6, F7, P9, T8, B3, wiersze Stripe
>   w 0.3.
> - **Kotwica:** wszędzie, gdzie procedura mówi „po 2.10 z kodem 0 albo po
>   drodze C”, w tym wariancie obowiązuje „po 2.9 i po 2.8 z kodem 0”. Stan
>   „droga C bez K1” to tu stan „bez K1”. Koniec okna, w tej kolejności: 2.8
>   z kodem 0 → K1 (K1.1–K1.4) → R5 → koniec tunelu i haseł (runbook
>   przełączenia 1.5, 1.6). R5 nie czeka na K1.1, gdy K1.1 czeka na minimum
>   SOA.
> - **2.8 z kodem innym niż 0** = stan „bez K1”, bez R5. Zakaz scaleń (L7)
>   kończy decyzja właściciela zapisana w notatce okna albo powrót bez danych
>   (sekcja 6).
> - **Stop:** przed 2.9 (także T3 przy innym sha, bo rekordu `app` jeszcze nie
>   ma) = sekcja 5, bez drogi A pkt 1–2. Po T4 = powrót bez danych (sekcja 6).
>   „Stop przed 2.2” w W1–W6 znaczy tu „stop przed T1”.
> - **Zapora (L1) przy F2 = nie:** okno startuje bez reguły; W1, P12, K1.2,
>   K1.4 i R1 = „nie dotyczy”. Do K1 Vercel przyjmuje zapisy do Neona, które
>   nie przechodzą na GCP. Dopuszczalne tylko przy F8 = „nie”; przy F8 = „tak”
>   L1 wraca do nowej decyzji przed oknem.
> - **Fakty z próby 2026-11-23:** F2 = tak, F3 = nie (tabela 0.2). L2, W3
>   i R3 = „nie dotyczy (plan Hobby, F3 = nie)”; W3 to kontrola godziny
>   startu i planowanego końca okna, pierwszy raz na koniec W0.
> - **Konta:** na GCP nie ma kont ani danych z Vercela. Każdy zakłada konto
>   od nowa.
> - **Powrót bez danych** jest ważny do pierwszego prawdziwego salonu na GCP
>   (okres powrotu kończy się przed zadaniem 4.4 planu). Później powrót
>   wymaga kopii wstecznej i nowej próby generalnej.

Osobna procedura, której wymaga `docs/runbook-przelaczenie-bazy.md` 1.0 pkt 1.
Odwołują się do niej: 1.3 pkt 1, 2.1, 2.9, wycofanie (droga A pkt 3, droga B),
3.3 krok 1 (do przepisania razem z sekcją 6), krok 2 („stop”), krok 10
i „Stop w kroku 7 albo 8”. **Bez
odpowiedzi na fakty F1–F8 z sekcji 0 i bez wyników kroków „do potwierdzenia
w próbie” w `docs/drills/` nie startuje okno.**

Zasady jak w `docs/runbook-przelaczenie-bazy.md` sekcja 0: uruchamia wyłącznie
właściciel, we własnym terminalu; bloki bez linii komentarza, od `set +x`;
w repo tylko symbole zastępcze w `<…>`; do notatki okna wolno zapisać tylko
wartości z wyjątku w sekcji 0 runbooka przełączenia (host `<domena Vercel
Production>` i pozostałe domeny projektu z F1, adresy `*.vercel.app`,
`<LB_IP>`), nigdy w repo ani
w zgłoszeniach; polecenie oznaczone „(do potwierdzenia
w próbie)” ma wynik zapisany w `docs/drills/` przed oknem, a polecenie z innym
wynikiem w próbie poprawia się tu przed oknem. Kolumna „Zgoda” wskazuje wiersz
tabeli 1.2 runbooka przełączenia; zgoda jest zapisana w notatce okna przed
krokiem. Na czas kroków ze schowkiem (P9 i dodawanie wersji sekretów
z L5 i L6) menedżer schowka oraz Handoff/Universal Clipboard są wyłączone.

Symbole: `<projekt GCP>` jak w runbooku przełączenia (1.6); `<adres run.app
usługi>` = główny adres usługi `myhelper` z `docs/runbook-krok-d.md` sekcja 8
(bez ścieżki); `<LB_IP>` = adres `myhelper-lb-ip` (sekcja 10a); `<sha okna>` =
sha z 1.7; `<domena Vercel Production>` = domena projektu Vercel z F1 (host
tylko w notatce okna); `<adres starszego wdrożenia>` i `<adres wdrożenia
Preview>` = wygenerowane adresy `*.vercel.app` wybrane z panelu Vercela (tylko
w notatce okna).

## 0. Dwie domeny, decyzje i fakty do odczytu

**Założenie procedury: zmiana domeny, nie zmiana rekordu DNS.** Rekord `app`
(`app.nordsignal.cc`) nie istnieje dziś w Cloudflare. Vercel Production działa
pod `<domena Vercel Production>`, której repo nie zna (testy produkcyjne
Vercela biorą ją z sekretu, `.github/workflows/e2e-production.yml:7-8`, `:29`).
Komentarz przy jobie e2e w `.github/workflows/deploy-cloud-run.yml` mówi,
dlaczego e2e idzie na tag rewizji, a nie na domenę. GCP startuje pod nową domeną
`app.nordsignal.cc`; `<domena Vercel Production>` po oknie przekierowuje na nią
(krok K1).

Skutki:

- nie ma obniżania TTL ani zapisu starego rekordu — P7 sprawdza brak rekordu;
- użytkownicy, linki w e-mailach i SMS-ach, zakładki i zainstalowane PWA
  wskazują `<domena Vercel Production>` — bez K1 nikt nie trafi na GCP;
- sesje nie przechodzą (kopia pomija `session`, `copy-neon-to-cloudsql.sh:11-18`,
  a ciasteczka są przypisane do domeny): po przełączeniu każdy loguje się od
  nowa. Zapowiedź do salonów według F8. W wariancie bez kopii (plan 1.4) nie
  przechodzą też konta ani dane — każdy zakłada konto od nowa;
- `BETTER_AUTH_URL` i `NEXT_PUBLIC_APP_URL` na Vercelu zostają bez zmian (po K1
  kod Vercela nie obsługuje ruchu); na GCP obie = `https://app.nordsignal.cc`,
  ustawione i wdrożone przed oknem (P4, P5). W oknie przebieg wdrożenia GCP jest
  niemożliwy: smoke idzie na adres taga `run.app`
  (`deploy-cloud-run.yml:193-203`), który ingress `internal` blokuje.
  W wariancie bez kopii (plan 1.4) przebieg jest możliwy (ingress zostaje
  `all`). Chronią P14 (tylko `workflow_dispatch`) i odczyt rewizji w W4 na
  końcu okna.
- po P4 przeglądarka może logować się i rejestrować tylko z originu
  `https://app.nordsignal.cc` (`trustedOrigins` w `src/lib/auth.ts`). Przy
  logowaniu i rejestracji z innego originu, także z adresów `run.app`
  (głównego i tagów), Better Auth zwraca 403 `INVALID_ORIGIN`. To reguła
  użytkowania, nie zabezpieczenie: klient bez nagłówków `Origin`, `Referer`,
  `Sec-Fetch-*` i bez ciasteczka (np. `curl`) przechodzi bez sprawdzenia
  originu. Ręcznie i z przeglądarki adresy `run.app` służą po P4 wyłącznie do
  odczytów: smoke `/api/health` i e2e `@production`
  (`tests/production/health.spec.ts`, same wejścia na strony, bez
  logowania). Cloud Scheduler (R5) woła `run.app` z `CRON_SECRET`, poza tą
  regułą. Salon testowy (2.8), test SMS i inne próby z logowaniem idą przez
  LB: przed T5 z mapowaniem `app.nordsignal.cc` na `<LB_IP>` (`curl
  --resolve` jak w P6, w przeglądarce wpis w pliku hosts, usunięty zaraz po
  T5), po T5 wprost na domenę, gdy lokalny resolver zna już rekord (jak w
  T6). Linki z e-maili (weryfikacja, reset hasła) prowadzą na domenę, więc
  przed T5 też otwierają się tylko z tym mapowaniem. Adresów `run.app` do
  `trustedOrigins` nie dopisujemy.

### 0.1 Decyzje

| | Decyzja | Kroki |
|---|---|---|
| L1 | Zatrzymanie zapisów Vercela = reguła zapory Vercela (Firewall → Custom Rules) na poziomie projektu: `Deny` dla wszystkich żądań (każda ścieżka, każda metoda), bez wyjątków. Tworzona przed oknem jako wyłączona; w oknie włączana i publikowana; cofnięcie = wyłączenie. Bez kodu i bez wdrożenia. Blokuje też `GET`, bo `GET` odświeża sesję. Zmienna środowiskowa odpada (wymaga wdrożenia w oknie). Jeśli plan Vercela nie daje reguł własnych z `Deny` (F2 = nie): stop, nowa decyzja przed próbą (wariant zapasowy: tryb utrzymania w aplikacji, osobny PR w pełnym procesie). W wariancie bez kopii (plan 1.4) F2 nie jest warunkiem okna: przy F2 = nie — blok na górze („Zapora (L1) przy F2 = nie”). Zapora projektu wystarczy. Pierwsze włączenie reguły dla całego projektu następuje w oknie (W1); przed oknem nie testuje się jej na domenie produkcyjnej (sekcja 0.3) | W1, R1, K1.2 |
| L2 | Crony Vercela: plan Hobby nie ma przełącznika cronów (F3 = nie), więc L2 nie dotyczy i crony nie są wyłączane. Okno poza 02:00–04:00 UTC (na Hobby cron `0 3 * * *` może ruszyć do 03:59 — dokumentacja Vercela, „Hobby scheduling limits”). Po przekierowaniu (K1) wywołania cronów Vercela dostają `307` i się nie wykonują. Zadań cyklicznych na GCP (Cloud Scheduler) do czasu ich utworzenia nie ma, więc żadne zadanie cykliczne nie działa. Dopuszczalne tylko dopóki nie ma prawdziwych salonów: zadania Scheduler (tworzy je `infra/gcp/scheduler.sh` w trybie domyślnym) muszą powstać przed pierwszym prawdziwym salonem. Uzasadnienie: crony Vercela piszą tylko do Neona; Neona nie kopiujemy ani nie zamrażamy; Cloud SQL startuje pusty, więc nic nie wykona się dwa razy na tej samej bazie. Usunięcie klucza `crons` z `vercel.json` — osobny krok porządkowy po oknie (sekcja 7 pkt 2) | W3, R3 |
| L3 | Przed oknem, na stałe: Deployment Protection = „Standard Protection” (Vercel Authentication — blokuje Preview i wygenerowane adresy starszych wdrożeń Production, domena produkcyjna działa dalej) oraz usunięcie `POSTGRES_URL` z zakresu Preview. Preview nie dostaje go z powrotem (nowe Preview nie powstają, `vercel.json:3-7`; gdy wrócą — osobna gałąź Neona). Istniejących wdrożeń Preview nie usuwa się. W oknie W2 = odczyt stanu | P11, W2, R2 |
| L4 | Zmiana domeny (wyżej). Rekord `A app` → `<LB_IP>`, **DNS only** (bez proxy Cloudflare — `TRUSTED_PROXIES` ustawiony z pomiaru adresów LB, `env.example:70-84`), TTL 60 s. Droga B = usunięcie rekordu. Przekierowanie starej domeny = K1 po 2.10 z kodem 0 albo po drodze C (sekcja 3, K1); w wariancie bez kopii (plan 1.4) K1 po 2.9 i po 2.8 z kodem 0 | P7, T4–T6, B1–B3, K1 |
| L5 | Google OAuth: według F5/F6. Jeśli logowanie Google działa na Vercelu — przed oknem **dopisać** (nie podmieniać) adres przekierowania i origin `app.nordsignal.cc` do tego samego klienta OAuth; wersja `google-client-secret` i `GOOGLE_CLIENT_ID` w `production-gcp` przed przebiegiem z P5. Wersja sekretu jak w L6: `pbpaste \| CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1 gcloud --project='<projekt GCP>' secrets versions add google-client-secret --data-file=-`, potem `pbcopy </dev/null`. Jeśli nie działa — GCP startuje bez Google, P8 = „nie dotyczy”, a przed P10 osobne sprawdzenie w kodzie, że przycisk Google nie pokazuje się bez `GOOGLE_CLIENT_ID`. Logowania Google na GCP nie testuje się przed oknem (zapis do pustego Cloud SQL rozbiłby `--expect-empty`) — pierwsza próba po 2.10. W wariancie bez kopii (plan 1.4) Google jest wyłączony na betę niezależnie od F5/F6: GCP startuje bez Google, P8 = „nie dotyczy”, bez dopisywania adresów do klienta OAuth i bez wersji `google-client-secret`; sprawdzenie w kodzie przed P10 obowiązuje (warunek P10). Zdanie o pierwszej próbie po 2.10 nie obowiązuje | P4, P5, P8, P10 |
| L6 | **Nie dotyczy (Stripe nieużywany).** Stripe: jeden endpoint; w oknie zmiana jego adresu (T8), bez nowego endpointu i bez rotacji sekretu — **nie używać „Roll secret”**. Przed oknem sekret podpisu tego endpointu jako wersja `stripe-webhook-secret` (zgodność skrótem, P9): `pbpaste \| CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1 gcloud --project='<projekt GCP>' secrets versions add stripe-webhook-secret --data-file=-`, potem `pbcopy </dev/null` (nigdy `echo … \|`, sekret trafiłby do historii powłoki). Cofnięcie (B3, droga B) przywraca stary adres. Jeśli F7 = brak endpointu live (zadatki Stripe wyłączone): L6, P9 i T8 = „nie dotyczy”, zapis w notatce | P9, T8, B3 |
| L7 | Zakaz scaleń do `main` trwa od W0 do jednego z czterech zdarzeń: 2.10 z kodem 0, potwierdzenie drogi C odczytem `off`, koniec drogi A albo koniec drogi B. Ogłaszają go w kanale zespołu przed W0 osoby scalające do `main`. Ustawienia GitHuba bez zmian. Wyjątek: K1, scalany po zakazie (po 2.10 z kodem 0 albo po drodze C według sekcji 3, K1). Kontrola: W4. W wariancie bez kopii (plan 1.4) zakaz trwa od W0 do chwili po 2.9 i po 2.8 z kodem 0 albo do końca powrotu bez danych (sekcja 6); wyjątek K1 po 2.9 i po 2.8 z kodem 0. 2.8 z kodem innym niż 0 = stan „bez K1”, bez R5; zakaz kończy decyzja właściciela zapisana w notatce okna albo powrót bez danych (sekcja 6) | W4, T3 |
| L8 | Zakres próby generalnej na produkcji — sekcja 0.3 | — |
| L9 | Wiersze tabeli 1.2 runbooka przełączenia dla kroków tej procedury — dopisane | kolumny „Zgoda” |

### 0.2 Fakty do odczytu przez właściciela (przed P10)

Odpowiedź tylko do notatki okna — bez wartości w repo i w zgłoszeniach.

| | Co | Gdzie | Postać odpowiedzi | Skutek |
|---|---|---|---|---|
| F1 | domena Production projektu i inne domeny | Vercel → projekt → Settings → Domains | host = `<domena Vercel Production>`; lista innych domen albo „brak” | każda inna domena dostaje to samo przekierowanie w K1 |
| F2 | reguła własna z akcją `Deny` | Vercel → projekt → Firewall | tak/nie; limit reguł | „nie” = L1 do nowej decyzji, okno nie startuje; w wariancie bez kopii (plan 1.4) nie jest warunkiem okna — blok na górze („Zapora (L1) przy F2 = nie”). **Odczyt 2026-11-23: tak** — reguły `Deny` działają na planie Hobby (sprawdzone przez CLI `vercel firewall rules add`, `publish`, `remove`) |
| F3 | przełącznik „Disable Cron Jobs” | Vercel → Settings → Cron Jobs | tak/nie | „nie” = L2 do nowej decyzji. **Odczyt 2026-11-23: nie** — plan Hobby nie ma przełącznika wyłączającego crony; decyzja w L2 (wariant bez kopii: „nie dotyczy”) |
| F4 | obecne ustawienie ochrony wdrożeń | Vercel → Settings → Deployment Protection | nazwa ustawienia | wejście do P11 |
| F5 | zakresy `POSTGRES_URL`; `GOOGLE_CLIENT_ID` w Production | Vercel → Settings → Environment Variables | lista zakresów (Production / Preview / Development); tak/nie | wejście do P11 i L5; w wariancie bez kopii (plan 1.4) tylko zakresy `POSTGRES_URL` (P11), część o `GOOGLE_CLIENT_ID` nie obowiązuje |
| F6 | adresy przekierowań i originy klienta OAuth z F5 | konsola Google → Credentials → klient OAuth | host = `<domena Vercel Production>` tak/nie; inne hosty: liczba (bez identyfikatora klienta) | wejście do P8 (L5); nie obowiązuje w wariancie bez kopii (plan 1.4) — Google wyłączony na betę |
| F7 | **nie dotyczy (Stripe nieużywany)**; endpointy webhooka Stripe live | Stripe (live) → Developers → Webhooks | liczba endpointów; host = `<domena Vercel Production>` tak/nie; inne hosty: liczba; włączony/wyłączony | więcej niż jeden albo host inny niż `<domena Vercel Production>` = L6 do nowej decyzji; brak = L6 „nie dotyczy” |
| F8 | salon z prawdziwymi danymi na `<domena Vercel Production>` | właściciel | tak/nie | „tak” = K1 obowiązkowy w tym samym oknie i zapowiedź „zaloguj się ponownie, nowy adres” do salonów przed oknem; „nie” = K1 i tak, bez zapowiedzi |

### 0.3 Próba generalna na produkcji (L8)

Godzina małego ruchu, poza 02:00–03:30 UTC (plan Hobby: poza 02:00–04:00 UTC); zgoda: wiersz 1.2 „próba
generalna na produkcji”; każdy wynik w `docs/drills/`. W `docs/drills/` wyniki P3, P5, W0, T5 bez adresów IP, hostów i numerów projektu — tylko tak/nie, stany, czasy.

| W próbie | Co sprawdza |
|---|---|
| W0, W4, P2–P5 | odczyty, składnia poleceń |
| W5 → T1 (ingress `internal` → `all`) — nie obowiązuje w wariancie bez kopii (plan 1.4) | oba `curl` z W5; usługa nie ma użytkowników |
| W6 → R5 (pauza i wznowienie zadań Scheduler) | Cloud SQL pusty, zadania bez skutków |
| przełącznik cronów Vercela wyłącz → włącz | F3, ścieżka w panelu. Wynik 2026-11-23: przełącznika nie ma (F3 = nie, L2) |
| reguła zapory jak w L1, zawężona warunkiem do hosta `<adres starszego wdrożenia>`; potem usunięta (przy F2 = nie — nie dotyczy) | czy zapora obejmuje adresy wdrożeń; kod odpowiedzi W1. Wynik 2026-11-23: starsze wdrożenie nadal `302` do SSO, produkcja `200` przez cały test, reguła usunięta. Wniosek nierozstrzygnięty: albo ochrona wdrożeń działa przed zaporą, albo zapora nie dopasowuje hosta adresu wdrożenia |
| odczyt W2 | kod odpowiedzi przy ochronie wdrożeń. Wynik 2026-11-23: `302` do SSO; adres przekierowania odczytany tego dnia: `https://vercel.com/sso-api…` |
| zgodność sekretu Stripe (P9): tylko `yes`/`no` — nie dotyczy (Stripe nieużywany) | zgodność sekretu |
| zmiana adresu endpointu i ponowienie zdarzeń w **trybie testowym** Stripe — nie dotyczy (Stripe nieużywany) | czy Stripe ponawia zdarzenia na zmieniony adres |
| W7 na gałęzi próbnej Neona (zasada 1.1) — nie obowiązuje w wariancie bez kopii (plan 1.4) | składnia i zachowanie liczników |

**Pierwszy raz w oknie, bez wyniku w `docs/drills/` (decyzja wprost):**
włączenie reguły z L1 dla całego projektu (wyłączyłoby produkcję); T4–T6
(rekord `app` przed oknem wystawiłby GCP z pustą bazą; w próbie zastępuje je
P6 z `--resolve`); T8 na endpoincie live; K1; W7 na produkcyjnym Neonie;
logowanie Google na GCP (L5). Kontrolą zastępczą są W7 i P6. W wariancie
bez kopii (plan 1.4): T8 nie dotyczy (Stripe nieużywany), W7 i logowanie
Google na GCP nie obowiązują; kontrolą zastępczą jest P6.

**Do potwierdzenia w próbie** (nieznane zachowanie Vercela i Stripe): kod
odpowiedzi zapory (`403`) na domenie i na adresie wdrożenia; kod odpowiedzi
ochrony wdrożeń (`401` albo `403`; w próbie 2026-11-23: `302` do SSO;
reguła `Deny` na hoście wdrożenia nie zmieniła `302` — albo ochrona działa
przed zaporą, albo zapora nie dopasowuje hosta adresu wdrożenia; próba tego
nie rozstrzyga, więc kodu zapory na adresie wdrożenia nie znamy); czy wywołanie crona przechodzi przez
zaporę (dlatego L2 jest osobnym krokiem); ponawianie zdarzeń Stripe na
zmieniony adres (inny wynik = zdarzenia z okna ponawia się ręcznie z panelu
Stripe); składnia `--format` w W0; składnia w P3, w P5 (poza `secrets versions list`) i w W4 (potwierdzone 2026-11-23, `docs/drills/restore-20261123.md`); `secrets versions list` w P5 do potwierdzenia; rewizja obsługująca ruch w P5 i W4 — `traffic[0]` zwracał w próbie rewizję z wpisu z samym tagiem (0% ruchu), poprawione na `--flatten='status.traffic'`; nagłówek `x-vercel-id` w T6 (potwierdzone 2026-11-23 wariantem z `--resolve`, jak P6, `docs/drills/restore-20261123.md`); nazwy zmiennych rewizji w P5 (`spec.containers[0].env[].name`) (potwierdzone 2026-11-23, `docs/drills/restore-20261123.md`) i odczyt wyników zadań Schedulera po R5; odczyt `metadata.creationTimestamp` rewizji i zapytanie o wpisy „Invalid origin” (sekcja 3, „Kontrola originu logowania”): składnia i `--bucket`/`--view` potwierdzone 2026-11-23 (`docs/drills/restore-20261123.md`); dopasowanie pól `message` i `origin` w `jsonPayload` do żywego wpisu niepotwierdzone (pusty wynik w próbie). Ponawianie zdarzeń Stripe — nie dotyczy (Stripe nieużywany).

## 1. Warunki przed oknem

Każdy wynik w notatce okna. Inny wynik = okno nie startuje. Zgoda na zmiany
przed oknem: wiersze 1.2 „przed oknem, poza repo, bez wpływu na ruch” (P8,
P9, P11, P12) i „przed oknem: zmienne środowiska `production-gcp` …” (P4, P5).

| # | Warunek | Polecenie | Oczekiwane |
|---|---|---|---|
| P1 | filtr logów i nagłówki `no-referrer` na rewizji GCP (`docs/runbook-krok-d.md` sekcja 10a „Logi LB”, 10b) | sprawdzenia z sekcji 10b („Sprawdzenie”, „Próba filtra”) | jak w 10b |
| P2 | certyfikat LB aktywny | `gcloud --project='<projekt GCP>' certificate-manager certificates describe myhelper-lb-cert --location=europe-central2 --format='value(managed.state)'` | `ACTIVE` |
| P3 | adres LB znany (do notatki, nie do repo) | `gcloud --project='<projekt GCP>' compute addresses describe myhelper-lb-ip --region=europe-central2 --format='value(address)'` (potwierdzone 2026-11-23, `docs/drills/restore-20261123.md`) | jeden adres IPv4 = `<LB_IP>` |
| P4 | adresy domeny na GCP | `gh variable get BETTER_AUTH_URL --env production-gcp` i `gh variable get NEXT_PUBLIC_APP_URL --env production-gcp`; przy L5 „Google działa” także `[[ -n "$(gh variable get GOOGLE_CLIENT_ID --env production-gcp)" ]] && echo google_client_id_set=yes \|\| echo google_client_id_set=no` (identyfikator nie trafia na ekran) | oba adresy `https://app.nordsignal.cc`; `google_client_id_set=yes` (L5); w wariancie bez kopii (plan 1.4) polecenie z `GOOGLE_CLIENT_ID` też, oczekiwane `google_client_id_set=no` (Google wyłączony na betę) |
| P5 | rewizja zbudowana po ustawieniu P4 i wersji `cron-secret` (i wersji `google-client-secret`, L5) | `gh variable list --env production-gcp --json name,updatedAt` oraz `gh run list --workflow=deploy-cloud-run.yml --branch main --limit 20 --json headSha,conclusion,createdAt,displayTitle -q '[.[] \| select(.displayTitle != "Seed demo salon")][0]'` — ostatni przebieg wdrożenia z pominięciem przebiegów seeda demo (od #660 seed jest w tym samym workflow i nie buduje rewizji; filtr po nazwie przebiegu jak w `docs/runbook-salon-demo.md`, sprawdzenie (b); zapis próby w `docs/drills/restore-20261123.md` ma postać sprzed #660 z `--limit=1`, potwierdzoną 2026-11-23); przy L5 „Google działa” także `gcloud --project='<projekt GCP>' secrets versions list google-client-secret --limit=1 --format='value(name.basename(),createTime)'` (do potwierdzenia w próbie); rewizja obsługująca ruch: `gcloud --project='<projekt GCP>' run services describe myhelper --region=europe-central2 --flatten='status.traffic' --format='value(status.traffic.percent,status.traffic.revisionName,status.traffic.tag)'` (potwierdzone 2026-11-23, `docs/drills/restore-20261123.md`) — jeden wiersz na wpis ruchu, rewizja obsługująca ruch = wiersz z `100` w pierwszej kolumnie (`traffic[0]` zwraca wpis z samym tagiem; `run services describe` nie ma `--filter`); rewizja ma `CRON_SECRET` (`infra/gcp/run-deploy.sh` po cichu pomija sekret opcjonalny bez włączonej wersji): `gcloud --project='<projekt GCP>' run revisions describe <nazwa rewizji z wiersza ze 100> --region=europe-central2 --format='value(spec.containers[0].env[].name)'` — same nazwy zmiennych, bez wartości (potwierdzone 2026-11-23, `docs/drills/restore-20261123.md`; logu przebiegu `gh run view --log` nie czytać bez filtra: nagłówki kroków pokazują wartości `vars.*`) | ostatni przebieg `success`, `headSha` = `<sha okna>`, `createdAt` późniejsze niż `updatedAt` zmiennych z P4 i niż `createTime` wersji `google-client-secret` (L5); rewizja obsługująca ruch: dokładnie jeden wiersz z `100`, tag `sha-<7 znaków sha okna>`; inny wynik = okno nie startuje; nazwa rewizji do notatki okna (wartość odniesienia dla W4 na końcu okna); ruch nadal na Vercelu; lista nazw zawiera `CRON_SECRET` (brak = każde zadanie Scheduler dostałoby 500: dodać wersję `cron-secret`, nowy przebieg wdrożenia, P5 od nowa). W wariancie bez kopii (plan 1.4) części o `google-client-secret` nie dotyczą (Google wyłączony na betę), a lista nazw zmiennych rewizji nie zawiera `GOOGLE_CLIENT_ID` ani `GOOGLE_CLIENT_SECRET` (obecna = okno nie startuje) |
| P6 | LB odpowiada przed utworzeniem rekordu | `curl -s -o /dev/null -w '%{http_code}\n' --resolve "app.nordsignal.cc:443:<LB_IP>" "https://app.nordsignal.cc/api/health"` (przy ingress `all`, przed W5) | `200` |
| P7 | brak rekordu `app` | panel Cloudflare: brak rekordu `app` (A/AAAA/CNAME) do notatki; `dig +short NS nordsignal.cc`, potem `dig +short app.nordsignal.cc @<serwer NS strefy>`; `dig +short SOA nordsignal.cc` — ostatnie pole (minimum SOA) do notatki. Do T4 bez pytań o `app` do resolverów publicznych ani lokalnego (zapamiętałyby brak rekordu na czas minimum SOA, nie 60 s TTL) | pusty wynik z serwera autorytatywnego; minimum SOA w notatce |
| P8 | Google OAuth (L5) | konsola Google: klient OAuth z F6 | lista przekierowań zawiera `https://app.nordsignal.cc/api/auth/callback/google` obok dotychczasowego, originy zawierają `https://app.nordsignal.cc`; przy L5 „nie działa” — „nie dotyczy”. W wariancie bez kopii (plan 1.4) — „nie dotyczy” (Google wyłączony na betę) |
| P9 | **Nie dotyczy (Stripe nieużywany).** Stripe (L6) | panel Stripe live: endpoint z F7 ma adres `https://<domena Vercel Production>/api/stripe/webhook`. Zgodność sekretu: właściciel kopiuje sekret podpisu z panelu, potem jedno porównanie bez wypisywania skrótów: `[ "$(pbpaste \| shasum -a 256)" = "$(CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1 gcloud --project='<projekt GCP>' secrets versions access latest --secret=stripe-webhook-secret \| shasum -a 256)" ] && echo stripe_secret_match=yes \|\| echo stripe_secret_match=no; pbcopy </dev/null` (na ekranie tylko `yes`/`no`; sekret nie zostaje w schowku). Końcowy znak nowej linii w schowku da fałszywe `no` — kopiować sam sekret; sprawdzić w próbie; przy `no` powtórzyć kopiowanie, sekretu nie zmieniać | adres na `<domena Vercel Production>` (na `app.nordsignal.cc` dopiero po T8); `stripe_secret_match=yes` — do notatki „równe tak/nie”; przy F7 = brak — „nie dotyczy” |
| P10 | F1–F8 odczytane, wyniki „do potwierdzenia w próbie” w `docs/drills/` | — | brak decyzji otwartej (F2, F3, F7). W wariancie bez kopii (plan 1.4): F6 i F7 „nie dotyczy”, F2 nie otwiera decyzji (blok na górze), a w notatce wynik sprawdzenia w kodzie, że przycisk Google nie pokazuje się bez `GOOGLE_CLIENT_ID` (L5); przycisk widoczny = okno nie startuje |
| P11 | Preview i starsze wdrożenia zamknięte (L3) | panel Vercela: Deployment Protection = „Standard Protection”; Environment Variables: `POSTGRES_URL` bez zakresu Preview; `curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://<adres wdrożenia Preview>/api/health"` | ustawienie i zakresy jak obok; `302 https://vercel.com/sso-api…` (302 z adresem od `https://vercel.com/sso-api`), `401` albo `403` = zamknięte; `200` = okno nie startuje; inny kod (także `302` na inny adres) = okno nie startuje (próba 2026-11-23: `302` do SSO) |
| P12 | reguła zapory gotowa (L1) | panel Vercela → Firewall: reguła `Deny`, cały projekt, każda ścieżka i metoda | reguła istnieje, **wyłączona**; w wariancie bez kopii (plan 1.4) przy F2 = nie — „nie dotyczy” |
| P13 | PR K1 gotowy | PR z przekierowaniem w `vercel.json` (sekcja 3, K1) zrecenzowany (1 recenzja — konfiguracja routingu), niescalony | recenzja zatwierdzona, PR otwarty |
| P14 | scalenie K1 nie wdraża GCP | `deploy-cloud-run.yml` w dniu okna ma tylko wyzwalacz `workflow_dispatch` (odczyt `on:` w pliku na `<sha okna>`) | tylko `workflow_dispatch`; inny wyzwalacz = okno nie startuje (zmiana wyzwalacza przed oknem to osobny krok i nowa decyzja) |

## 2. Zatrzymanie zapisów

Kiedy: 2.1 (okno w przód). 3.3 krok 1 (okno powrotu) — do przepisania razem
z sekcją 6. Kolejność
W0 → W7; W7 jest kontrolą końcową przed 2.2. W wariancie bez kopii (plan 1.4):
W0–W4 i W6; W5 i W7 nie obowiązują, a „stop przed 2.2” znaczy „stop przed T1”.

| Krok | Działanie | Zgoda (1.2) |
|---|---|---|
| W0 | zapis stanu sprzed okna; przy F3 = nie: kontrola godziny (blok z W3) | — (odczyt) |
| W1 | reguła zapory Vercela włączona (L1) | „start okna” |
| W2 | Preview i starsze wdrożenia zamknięte (L3) | — (odczyt; zmiana przed oknem, P11) |
| W3 | crony Vercela wyłączone (L2); przy F3 = nie: kontrola godziny, odczyt | „start okna” |
| W4 | sha `main` bez zmian (L7) | — (odczyt) |
| W5 | ingress Cloud Run `internal` | „start okna” |
| W6 | zadania Scheduler wstrzymane | „start okna” |
| W7 | kontrola braku zapisów w Neonie | — (odczyt) |

**W0 — stan sprzed okna.** Do notatki okna (bez nazw projektów):

```bash
set +x
gcloud --project='<projekt GCP>' run services describe myhelper --region=europe-central2 --format='value(metadata.annotations."run.googleapis.com/ingress")'
gcloud --project='<projekt GCP>' scheduler jobs list --location=europe-central2 --format='value(name.basename(),state)'
git ls-remote origin refs/heads/main
```

Oczekiwane: ingress `all` (`docs/runbook-krok-d.md` sekcja 10a); lista zadań
`mh-*` ze stanem (R5 przywraca dokładnie tę listę); sha = `<sha okna>`. Oba
polecenia gcloud do potwierdzenia w próbie (składnia `--format`). Listy zadań
nie odczytuje się z polem nagłówków (`docs/runbook-krok-d.md` sekcja 4,
koniec). Zakaz scaleń (L7) ogłoszony przed W0.

W wariancie bez kopii przy F3 = nie: na koniec W0 blok `date -u` z W3;
wynik poza przedziałem = okno nie startuje.

**W1 — Vercel Production.** Panel Vercela → Firewall: włączyć regułę z P12
i opublikować. To pierwsze włączenie reguły dla całego projektu (L1); przed
oknem nie testuje się jej na domenie produkcyjnej. Kontrola (kod na domenie
produkcyjnej do potwierdzenia w oknie):

```bash
set +x
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://<domena Vercel Production>/api/health"
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://<adres starszego wdrożenia>/api/health"
```

Pierwszy odczyt do notatki okna. Reguła po `publish` może działać z
opóźnieniem. Po 60 s ten sam blok `curl` jeszcze raz. Blok z `sleep` wkleja
się osobno, następny dopiero po jego końcu (`docs/runbook-przelaczenie-bazy.md`
sekcja 0, „Wklejanie do zsh”):

```bash
set +x
sleep 60
```

```bash
set +x
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://<domena Vercel Production>/api/health"
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' "https://<adres starszego wdrożenia>/api/health"
```

Rozstrzyga drugi odczyt. Oczekiwane: domena produkcyjna `403`. Starsze
wdrożenie: `302 https://vercel.com/sso-api…` (302 z adresem od
`https://vercel.com/sso-api`), `401` albo `403` = zamknięte (ochrona z L3);
`200` = stop przed 2.2; inny kod (także `302` na inny adres) = stop przed
2.2. Domena produkcyjna z kodem innym niż `403` i `200` = stop przed 2.2
w obu wariantach. Adres przekierowania SSO odczytany 2026-11-23 na starszym
wdrożeniu: `302 https://vercel.com/sso-api…`. Próba 2026-11-23 nie rozstrzyga, czy zapora obejmuje adres wdrożenia.
Reguła `Deny` na hoście starszego wdrożenia nie zmieniła `302`: albo ochrona
wdrożeń działa przed zaporą, albo zapora nie dopasowuje hosta adresu
wdrożenia.

W wariancie bez kopii (plan 1.4): domena produkcyjna z `200` w drugim
odczycie przy F8 = nie — wyłączyć regułę, wpis do notatki okna, dalej jak
w „Zapora (L1) przy F2 = nie” z bloku na górze. Okna nie przerywać. Przy
F8 = tak `200` z domeny produkcyjnej = stop przed 2.2. W wariancie z kopią:
`200` z któregokolwiek adresu = stop przed 2.2. Główna kontrola: W7
(w wariancie bez kopii: te dwa `curl`).

**W2 — Preview.** Odczyt, bez zmiany: `curl` z P11 →
`302 https://vercel.com/sso-api…`, `401` albo `403` = zamknięte; `200` =
stop przed 2.2; inny kod (także `302` na inny adres) = stop przed 2.2.
`POSTGRES_URL` w panelu bez zakresu Preview, inaczej stop przed 2.2.
W2 nie jest pełną kontrolą: „Standard Protection” przepuszcza zalogowanych
członków zespołu Vercela, a istniejące Preview mają wbudowany stary
`POSTGRES_URL`. W oknie chroni je zapora całego projektu (W1) —
niepotwierdzone w obu wariantach (próba 2026-11-23 tego nie rozstrzyga, W1).
Kontrolą jest W7 (w wariancie bez kopii: W1 i W2, bo Preview pisze tylko do
Neona).

**W3 — crony Vercela.** Panel Vercela → Settings → Cron Jobs → „Disable Cron
Jobs”. Oczekiwane: oba crony w panelu wyłączone. Okno planowane poza
02:00–03:30 UTC, na planie Hobby 02:00–04:00 UTC (W7 i tak obowiązuje).

W wariancie bez kopii (plan 1.4) przy F3 = nie: W3 = „nie dotyczy (plan
Hobby, F3 = nie)”, uzasadnienie w L2. Zamiast przełącznika kontrola godziny
startu i planowanego końca okna (start + planowany czas okna):

```bash
set +x
date -u +%H:%M
date -u -v+'<planowany czas okna w minutach>'M +%H:%M
```

Oczekiwane: obie godziny poza 02:00–04:00 UTC (plan Hobby: cron startuje
w dowolnej chwili zadanej godziny, więc `0 3 * * *` może ruszyć do 03:59),
a przedział nie leży między nimi — także gdy okno przechodzi przez północ
(np. start 23:30, koniec 04:30 obejmuje przedział); obie do notatki okna.
Ten blok uruchamia się najpierw na końcu W0, przed W1: inny wynik tam =
okno nie startuje, start przesunięty poza przedział. W W3 to powtórka;
inny wynik w W3 = stop przed T1 (sekcja 5). Przy F3 = nie crony i tak działają i piszą tylko do Neona, więc
to kwestia zgodności z decyzją, nie ochrony danych.

**W4 — `main`.** Scalenia wstrzymane (L7):

```bash
set +x
git ls-remote origin refs/heads/main
```

Oczekiwane: `<sha okna>`. To samo polecenie w trzech miejscach; reguła przy
innym sha zależy od miejsca odczytu (inny sha = nowe wdrożenie Vercela
w oknie; ruchu nie dostaje, bo zapora działa na cały projekt):

- **przed 2.9** — stop, droga A, wyjaśnienie przed nowym oknem;
- **T3 (po T1, ingress `all`)** — stop według reguły pod tabelą sekcji 3:
  odczyt stanu (2.10, blok „Odczyt stanu”), dalej droga B albo C. Drogą A
  bez cofnięcia T1 iść nie wolno. W wariancie bez kopii (plan 1.4): stop,
  sekcja 5 jak przed 2.9 (rekordu `app` jeszcze nie ma, T1 niczego nie
  zmienił);
- **na końcu okna przed K1.1** (po 2.10 z kodem 0 albo po drodze C; po K1
  oczekiwany sha = scalenie K1) — drogi A nie ma (Cloud SQL odmrożony, GCP
  mógł zapisać; runbook przełączenia, droga C). K1 się nie scala, ruch
  zostaje na GCP, reguła zapory zostaje `Deny` dla wszystkiego (stan „droga
  C bez K1”, sekcja 3, K1). W wariancie bez kopii (plan 1.4): po 2.9 i po
  2.8 z kodem 0; drogi A nie ma, bo GCP zapisał; reszta reguły bez zmian
  (stan „bez K1”). Dodatkowo odczyt rewizji Cloud Run obsługującej
  ruch:

  ```bash
  set +x
  gcloud --project='<projekt GCP>' run services describe myhelper --region=europe-central2 --flatten='status.traffic' --format='value(status.traffic.percent,status.traffic.revisionName,status.traffic.tag)'
  ```

  Oczekiwane: dokładnie jeden wiersz z `100`, tag `sha-<7 znaków sha okna>`,
  rewizja z P5 (potwierdzone 2026-11-23, `docs/drills/restore-20261123.md`). Inny wynik = stop, decyzja właściciela na
  miejscu (bez cofania rewizji — mogła zapisać). Do notatki okna: oba sha,
  rewizja, wpis „droga C bez K1: inny sha `main`”. K1 dopiero po
  wyjaśnieniu rozjazdu, osobnym scaleniem.

**W5 — ingress Cloud Run `internal`** (od 2.1 do 2.9; w 3.3 do końca okna
powrotu) — nie obowiązuje w wariancie bez kopii (plan 1.4); blok zostaje dla
B4:

```bash
set +x
gcloud --project='<projekt GCP>' run services update myhelper --region=europe-central2 --ingress=internal
gcloud --project='<projekt GCP>' run services describe myhelper --region=europe-central2 --format='value(metadata.annotations."run.googleapis.com/ingress")'
curl -s -o /dev/null -w '%{http_code}\n' '<adres run.app usługi>/api/health'
curl -s -o /dev/null -w '%{http_code}\n' --resolve "app.nordsignal.cc:443:<LB_IP>" "https://app.nordsignal.cc/api/health"
```

Oczekiwane (do potwierdzenia w próbie): aktualizacja bez błędu; odczyt
`internal`; oba `curl` ≠ `200` (oczekiwany `404` — ingress `internal`
odrzuca też ruch z zewnętrznego LB). `200` z któregokolwiek = stop: usługa
przyjmuje ruch, 2.3–2.6 nie mają głównej kontroli (1.3 pkt 1).

**W6 — Scheduler.** Dla każdego zadania ze stanem `ENABLED` z W0 jeden wiersz
(pauza zadania `PAUSED` kończy się błędem `FAILED_PRECONDITION`,
`infra/gcp/scheduler.sh:40-41`):

```bash
set +x
gcloud --project='<projekt GCP>' scheduler jobs pause '<nazwa zadania>' --location=europe-central2
gcloud --project='<projekt GCP>' scheduler jobs list --location=europe-central2 --format='value(name.basename(),state)'
```

Oczekiwane: każde zadanie `PAUSED`. Błąd `ABORTED` = powtórzyć wiersz po
30 s (`scheduler.sh:163-171`). Inny błąd albo zadanie nie `PAUSED` = stop
przed 2.2.

**W7 — brak zapisów w Neonie** — nie obowiązuje w wariancie bez kopii
(plan 1.4). Po W1–W6, poleceniem `psql_neon_owner`
(runbook przełączenia 1.6), dwa razy w odstępie co najmniej 2 min (liczniki
statystyk trafiają do widoku z opóźnieniem):

```bash
set +x
psql_neon_owner <<'SQL'
SELECT coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) FROM pg_stat_user_tables WHERE schemaname = 'public' AND relname NOT IN ('session', 'verification', 'auth_rate_limit');
SELECT coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) FROM pg_stat_user_tables WHERE schemaname = 'public' AND relname IN ('session', 'verification', 'auth_rate_limit');
SQL
```

Oczekiwane: pierwsza liczba **równa** w obu odczytach. Druga liczba tylko do
notatki (tych trzech tabel kopia nie przenosi, `copy-neon-to-cloudsql.sh:11-18`;
zapisy w nich kończy zamrożenie w 2.2). Pierwsza liczba wyższa w drugim
odczycie = coś nadal zapisuje: stop przed 2.2, przyczyna (W1–W3, lokalne
środowisko z adresem produkcyjnego Neona), potem W7 od nowa. Liczba niższa
w drugim odczycie (wyzerowanie statystyk po restarcie obliczeń Neona) = W7
od nowa.

## 3. Przełączenie ruchu na GCP (2.9) i przekierowanie (K1)

Zgoda: wiersz 1.2 „przełączenie ruchu aplikacji na GCP …”. Warunki: 2.8
z kodem 0; sekcja 1 spełniona. Kolejność: ingress przed DNS (przy `internal`
LB nie dostaje odpowiedzi usługi). W wariancie bez kopii (plan 1.4) 2.8 idzie
po 2.9 (runbook przełączenia, 2.8 „Kiedy”), więc warunkiem jest tylko sekcja 1.

| Krok | Działanie | Polecenie | Oczekiwane |
|---|---|---|---|
| T1 | ingress `all` | `gcloud --project='<projekt GCP>' run services update myhelper --region=europe-central2 --ingress=all`, potem odczyt jak w W5 | odczyt `all`; w wariancie bez kopii (W5 odpada) sam odczyt, bez `update` |
| T2 | LB odpowiada | `curl` z P6 | `200` (Cloud SQL zamrożony — odczyt działa; w wariancie bez kopii Cloud SQL nie jest zamrożony) |
| T3 | sha `main` | blok W4 | `<sha okna>` |
| T4 | rekord `app` utworzony | panel Cloudflare: **nowy** rekord `A`, nazwa `app`, wartość `<LB_IP>`, **DNS only** (bez proxy), TTL 60 s | zapis w panelu bez błędu |
| T5 | DNS wskazuje LB | najpierw serwer autorytatywny: `dig +short app.nordsignal.cc @<serwer NS strefy>` (z P7); potem `dig +short app.nordsignal.cc @1.1.1.1` i `@8.8.8.8` | `<LB_IP>` z serwera autorytatywnego; z resolverów publicznych `<LB_IP>` najpóźniej po minimum SOA z P7 |
| T6 | odpowiada GCP, nie Vercel | `curl -s -o /dev/null -w '%{http_code}\n' "https://app.nordsignal.cc/api/health"` i `curl -sI "https://app.nordsignal.cc/api/health" \| grep -ci '^x-vercel-id:'` (potwierdzone 2026-11-23 wariantem z `--resolve`, `docs/drills/restore-20261123.md`); gdy lokalny resolver nie zna jeszcze rekordu — te same dwa polecenia z `--resolve "app.nordsignal.cc:443:<LB_IP>"` jako kontrola zastępcza | `200` i `0` |
| T7 | alert uptime | konsola Cloud Monitoring: włączyć politykę `myhelper-app-health-alert` (`docs/runbook-krok-d.md` sekcja 10a), potem odczyt stanu | włączona |
| T8 | **Nie dotyczy (Stripe nieużywany).** Adres webhooka Stripe (L6) | panel Stripe live → endpoint z F7 → zmiana adresu z `https://<domena Vercel Production>/api/stripe/webhook` na `https://app.nordsignal.cc/api/stripe/webhook`; **bez „Roll secret”** | endpoint włączony, nowy adres, sekret bez zmian; przy F7 = brak — „nie dotyczy” |

T5 z serwera autorytatywnego bez `<LB_IP>` po dwóch minutach (dwa TTL) albo
T6 (także z `--resolve`) z wynikiem innym niż oczekiwany = stop: odczyt
stanu (2.10, blok „Odczyt stanu”), dalej droga B albo C według runbooka
przełączenia. Resolver publiczny bez `<LB_IP>` przy poprawnym wyniku
z serwera autorytatywnego to buforowany brak rekordu, nie powód do stopu —
ponowić po minimum SOA, wynik do notatki. Po T8 — 2.10. Od T1 do 2.10 zapisy
na GCP kończą się błędem tylko do odczytu (2.9) — odcinek ma być krótki. Zdarzenia Stripe
odrzucone przez zaporę w oknie Stripe ponawia na bieżący adres endpointu (do
potwierdzenia w próbie, sekcja 0.3). OAuth bez zmian w oknie (P8).

W wariancie bez kopii (plan 1.4): stop z T5 albo T6 = powrót bez danych
(sekcja 6). Po T7 — salon testowy i 2.8. Dalej w tej kolejności: 2.8
z kodem 0 → K1 (K1.1–K1.4) → R5 → koniec tunelu i haseł; R5 nie czeka na
K1.1, gdy K1.1 czeka na minimum SOA. 2.8 z kodem innym niż 0 = stan „bez
K1”, bez R5 (L7). Zdania o 2.10, drogach B i C, zapisach tylko do odczytu
i zdarzeniach Stripe nie dotyczą.

**Kontrola originu logowania (po P4).** Odrzucony origin Better Auth zapisuje
jako WARNING „Invalid origin” z polem `origin` (`src/lib/auth-log.ts`), nie jako
ERROR, więc alert błędów (`infra/gcp/monitoring.sh`) go nie złapie. Jeśli
`BETTER_AUTH_URL` albo `trustedOrigins` nie zgadza się z originem
`https://app.nordsignal.cc`, każda rejestracja i każde logowanie z przeglądarki
dostaje 403 `INVALID_ORIGIN`, a alert milczy. Pierwszy raz żądanie z originu
domeny idzie przy salonie testowym z 2.8 (runbook przełączenia): przez LB
z mapowaniem na `<LB_IP>` (przed T5) albo wprost na domenę (po T5). Kontrola
idzie przy tym pierwszym żądaniu, przed K1:

1. rejestracja i logowanie konta salonu testowego z
   `https://app.nordsignal.cc` przechodzą (bez 403);
2. wpisów WARNING „Invalid origin” z originem `https://app.nordsignal.cc` od
   chwili, gdy działa rewizja z P5, jest 0 (`<czas rewizji z P5>` =
   `metadata.creationTimestamp` tej rewizji):

```bash
set +x
gcloud --project='<projekt GCP>' run revisions describe <nazwa rewizji z P5> --region=europe-central2 --format='value(metadata.creationTimestamp)'
gcloud --project='<projekt GCP>' logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="myhelper" AND severity=WARNING AND jsonPayload.message="Invalid origin" AND jsonPayload.origin="https://app.nordsignal.cc" AND timestamp>="<czas rewizji z P5>"' --bucket=myhelper-logs --location=europe-central2 --view=_AllLogs --limit=5 --format='value(timestamp)'
```

Oczekiwane (składnia obu poleceń potwierdzona 2026-11-23, `docs/drills/restore-20261123.md`; dopasowanie filtru do żywego wpisu niepotwierdzone, pusty wynik w próbie): rejestracja
i logowanie bez 403; drugie polecenie bez błędu gcloud i z pustym wynikiem.
Wpisy z innymi originami (obcy ruch na publicznym adresie) filtr pomija
celowo. Dowolny wiersz wyniku albo 403 `INVALID_ORIGIN` przy rejestracji lub
logowaniu = stop. Przed oknem (salon testowy przez LB przed W0) okno nie
startuje (reguła sekcji 1). W oknie powrót według reguły „Stop” z bloku na
górze: przed T4 sekcja 5, po T4 powrót bez danych (sekcja 6). Nowej procedury
cofania nie ma. Po poprawce adresów (P4) i nowym przebiegu wdrożenia (P5 od
nowa) kontrolę powtarza się od początku, z nowym `<czas rewizji z P5>`.

**K1 — przekierowanie `<domena Vercel Production>` → `app.nordsignal.cc`.**
Wykonuje się po 2.10 z kodem 0 albo po drodze C, czyli zawsze po zakazie
scaleń z L7. Warunki przed K1.1 (obie drogi):

1. W4 na końcu okna = `<sha okna>` (inny sha — reguła W4, K1 się nie scala);
2. T5 z serwera autorytatywnego = `<LB_IP>`, oraz resolvery publiczne
   (`@1.1.1.1`, `@8.8.8.8`) = `<LB_IP>` albo od T4 upłynęło minimum SOA
   z P7 (czas do notatki okna);
3. T6 = `200` i `0`; kontrola z `--resolve` wystarcza tylko przy spełnionym
   pkt 2.

Po 2.10 z kodem 0 niespełniony pkt 2 albo 3 = K1.1 czeka do spełnienia
(ruch już na GCP). Po drodze C niespełniony warunek: K1 się nie wykonuje,
reguła zapory zostaje `Deny` dla wszystkiego (nie wyłączać, bo GCP mógł
zapisać), do notatki okna idzie wpis „droga C bez K1: aplikacja wyłączona
dla `<domena Vercel Production>`”, a dalej decyduje właściciel na miejscu.
Zgoda: wiersz 1.2 „po 2.10 z kodem 0 albo po drodze C …”. To wdrożenie
Vercel Production.

W wariancie bez kopii (plan 1.4) K1 wykonuje się po 2.9 i po 2.8 z kodem 0.
Niespełniony pkt 2 albo 3 = K1.1 czeka, jak po 2.10 z kodem 0. Przy F2 = nie
K1.2 i K1.4 = „nie dotyczy”.

| Krok | Działanie | Polecenie | Oczekiwane |
|---|---|---|---|
| K1.1 | scalenie PR z P13 | PR dodaje do `vercel.json` jedno przekierowanie w `redirects`: `{"source": "/:path*", "destination": "https://app.nordsignal.cc/:path*", "permanent": false}` (tymczasowe, żeby powrót z sekcji 6 nie walczył z pamięcią przeglądarek) | wdrożenie Vercel Production `Ready` |
| K1.2 | zawężenie reguły zapory | panel Vercela → Firewall: zmieniasz ISTNIEJĄCĄ regułę `okno-deny` (nie dodajesz nowej): w jej wierszu „If” zamieniasz pole „Request Path” na „Method”, operator „Is not any of”, wartości `GET` i `HEAD`; Publish (zapora działa przed przekierowaniem — `Deny` dla wszystkiego zablokowałby też przekierowanie). Po Publish na liście reguł projektu jest dokładnie jedna reguła. Przed K1.3 wykonaj odczyt `GET` (`curl -s -o /dev/null -D - "https://<domena Vercel Production>/salon/x"`, wysyła prawdziwy GET i wypisuje nagłówki): wynik `403` z nagłówkiem `x-vercel-mitigated: deny` oznacza, że zawężenie nie działa | jedna reguła, warunek metody; `GET` bez `403` i bez `x-vercel-mitigated: deny` |
| K1.3 | przekierowanie działa | `curl -sI "https://<domena Vercel Production>/salon/x" \| grep -i '^location:'` | `location: https://app.nordsignal.cc/salon/x` |
| K1.4 | zapisy na Vercelu nadal blokowane | `curl -s -o /dev/null -w '%{http_code}\n' -X POST "https://<domena Vercel Production>/api/health"` (do potwierdzenia przy K1) | `403`; inny wynik = reguła z powrotem `Deny` dla wszystkiego (zgoda jak K1.2), decyzja właściciela |

Każda inna domena z F1 jest objęta tym samym przekierowaniem: reguła
`/:path*` bez warunku `host` działa na wszystkich domenach projektu Vercela.
Nazw domen nie wpisuje się do `vercel.json` ani do PR (repo publiczne);
lista domen z F1 tylko w notatce okna, sprawdzenie K1.3 dla każdej z nich. Przy F8 = tak K1 jest obowiązkowy w tym samym oknie.

## 4. Cofnięcie przełączenia ruchu — droga B

W wariancie bez kopii (plan 1.4) droga B nie obowiązuje jako osobna droga.
Kroki B1, B2, B4 i B5 służą powrotowi bez danych (sekcja 6); B3 nie dotyczy
(Stripe nieużywany).

Tylko po odczycie stanu Cloud SQL = `on` (runbook przełączenia, droga B;
2.10 „Odczyt stanu”). K1 nie był scalony (scalenie dopiero po 2.10 z kodem 0
albo po drodze C — obie wykluczają drogę B).
Zgoda: wiersz 1.2 „przełączenie ruchu aplikacji na GCP … przy wycofaniu
(droga B) …”. Do starej domeny wraca się bez DNS. Użytkownicy, którzy
w odcinku T6–2.10 weszli na `app.nordsignal.cc`, po B1 dostają błąd nazwy —
przyjęte (odcinek krótki, zapisy na GCP i tak zablokowane).

| Krok | Działanie | Polecenie | Oczekiwane |
|---|---|---|---|
| B1 | rekord `app` usunięty (jeśli T4 wykonany) | panel Cloudflare: usunięcie rekordu `A app` z T4 | zapis bez błędu; T4 niewykonany — „nie dotyczy” |
| B2 | rekordu brak | `dig +short app.nordsignal.cc @<serwer NS strefy>` (z P7) | pusty wynik; T4 niewykonany — „nie dotyczy” |
| B3 | **Nie dotyczy (Stripe nieużywany).** Adres webhooka Stripe przywrócony (jeśli T8 wykonany) | panel Stripe live: adres endpointu z powrotem `https://<domena Vercel Production>/api/stripe/webhook`, bez „Roll secret” | adres jak w P9; przy F7 = brak — „nie dotyczy” |
| B4 | ingress `internal` | blok W5 | odczyt `internal`, oba `curl` ≠ `200` |
| B5 | alert uptime | konsola: polityka `myhelper-app-health-alert` z powrotem wyłączona, jeśli T7 ją włączył | stan wyłączony |

Potem droga A od pkt 1 (odmrożenie Neona, Cloud SQL). Jej pkt 3 to sekcja 5,
a R1 wyłącza tam regułę zapory (zgoda: wiersz „start okna”).

## 5. Wznowienie stanu sprzed okna — droga A pkt 3

Po drodze A pkt 1–2 (Neon odmrożony, Cloud SQL przywrócony albo bez zmian).
Zgoda: kolumna „Zgoda” niżej. Ta sama dotyczy drogi A, do której doszło się
po drodze B.

W wariancie bez kopii (plan 1.4) ta sekcja obowiązuje przy stopie przed 2.9
(droga A pkt 3, bez pkt 1–2: Neon nie był zamrożony, Cloud SQL bez kopii
„przed importem”). R4 to sam odczyt `all` (W5 odpada). R1 przy F2 = nie —
„nie dotyczy”. R3 przy F3 = nie — „nie dotyczy (plan Hobby, F3 = nie)”:
crony Vercela nie były wyłączone (L2).

| Krok | Działanie | Polecenie | Oczekiwane | Zgoda (1.2) |
|---|---|---|---|---|
| R1 | Vercel Production przyjmuje ruch | panel Vercela → Firewall: reguła z L1 **wyłączona** (nie usunięta — zostaje na następne okno) | reguła wyłączona | „start okna” |
| R2 | Preview | bez zmian (L3 na stałe: ochrona zostaje, `POSTGRES_URL` bez zakresu Preview) | `curl` z P11 → `302 https://vercel.com/sso-api…`, `401` albo `403`; inny wynik = do notatki, wycofanie idzie dalej; Preview z `200` = decyzja właściciela przed końcem wycofania (L3) | — (odczyt) |
| R3 | crony Vercela | panel Vercela → Settings → Cron Jobs → „Enable” | oba crony włączone; w wariancie bez kopii przy F3 = nie — „nie dotyczy (plan Hobby, F3 = nie)” | „start okna” |
| R4 | ingress `all` dopiero po kontrolach drogi A pkt 2 | blok T1 | odczyt `all` | „start okna” |
| R5 | zadania Scheduler jak w W0 | niżej | lista = lista z W0 | „po oknie albo przy wycofaniu (droga A pkt 3) …” |
| R6 | odpowiada Vercel | `curl -s -o /dev/null -w '%{http_code}\n' "https://<domena Vercel Production>/api/health"` i `curl -sI "https://<domena Vercel Production>/api/health" \| grep -ci '^x-vercel-id:'` | `200` i `1` | — (odczyt) |

R5 — tylko zadania, które w W0 miały `ENABLED` (wiersz 1.2 „po oknie albo
przy wycofaniu (droga A pkt 3) …”):

```bash
set +x
PROJECT_ID='<projekt GCP>' REGION=europe-central2 BASE_URL='<adres run.app usługi>' infra/gcp/scheduler.sh --resume <nazwy zadań ENABLED z W0>
gcloud --project='<projekt GCP>' scheduler jobs list --location=europe-central2 --format='value(name.basename(),state)'
```

Oczekiwane: `resumed <nazwa>` dla każdej nazwy, kod 0; lista = lista z W0.
`--resume` odrzuca przed gcloud nazwę spoza tabeli i zadanie `PAUSED`
w tabeli (`scheduler.sh:112-129`). Zmienne w jednym wierszu z poleceniem
(w zsh `env $S` nie dzieli zmiennej na słowa).

Wynik pierwszego przebiegu każdego wznowionego zadania — po jego pierwszym
planowym uruchomieniu (`infra/gcp/scheduler.sh`, tabela `JOBS`: najpóźniej
po godzinie). Tylko znacznik czasu i status; nigdy `scheduler jobs describe`
(nagłówek niesie token):

```bash
set +x
gcloud --project='<projekt GCP>' logging read 'resource.type="cloud_scheduler_job" AND resource.labels.job_id="<nazwa zadania>" AND jsonPayload.@type="type.googleapis.com/google.cloud.scheduler.logging.AttemptFinished"' --bucket=myhelper-logs --location=europe-central2 --view=_AllLogs --limit=1 --format='value(timestamp,httpRequest.status)'
```

Oczekiwane: dla każdego zadania znacznik czasu późniejszy niż R5 i status
`200` (polecenie do potwierdzenia w próbie, W6 → R5). Znacznik wcześniejszy
niż R5 albo pusty wynik = zadanie jeszcze nie ruszyło po wznowieniu (wynik
sprzed okna), powtórzyć później. Każdy status inny niż `200` = pauza zadania
(`gcloud … scheduler jobs pause`), decyzja właściciela. Podpowiedzi przyczyny:
`500` — rewizja bez `CRON_SECRET` albo błąd trasy (np. bazy), `401` — sekret
w zadaniu inny niż w rewizji (np. rotacja bez ponownego `scheduler.sh`),
`503` — `mh-sms-reminders` bez skonfigurowanego dostawcy SMS.

**Okno w przód zakończone (2.10 z kodem 0 albo droga C).** Neon jest
zamrożony. Vercel: K1 scalony i reguła zapory zawężona do metod innych niż
`GET`/`HEAD` (K1.2). Wyjątek: droga C bez K1 (sekcja 3, K1), gdzie reguła
zostaje `Deny` dla wszystkiego. Crony Vercela po K1 dostają `307` i się nie
wykonują (L2). Ingress zostaje `all`. Scheduler: tylko R5, a po drodze C według decyzji
właściciela (runbook przełączenia, droga C).

W wariancie bez kopii (plan 1.4) okno kończy się po 2.9, w tej kolejności:
2.8 z kodem 0 → K1 (K1.1–K1.4) → R5 → koniec tunelu i haseł; R5 nie czeka
na K1.1, gdy K1.1 czeka na minimum SOA. Neon nie jest zamrożony: działa
dalej za zaporą (przy F2 = nie bez niej) i za K1, bez użytkowników. Wyjątek
„bez K1” jak wyżej; 2.8 z kodem innym niż 0 = stan „bez K1”, bez R5 (L7).
Ingress `all`. Po K1 wywołania cronów Vercela dostają `307` i się nie
wykonują (na planie Hobby nie ma przełącznika cronów, więc L2 nie dotyczy).
Cloud Scheduler do czasu utworzenia zadań nie działa, więc żadne zadanie
cykliczne nie jest wykonywane. Dopuszczalne tylko do pierwszego prawdziwego
salonu: zadania Scheduler (tworzy je `infra/gcp/scheduler.sh` w trybie domyślnym) muszą powstać przed pierwszym prawdziwym salonem. Klucz `crons`
usuwa się osobnym krokiem po oknie (sekcja 7 pkt 2).

**Stop w oknie powrotu** — nie obowiązuje w wariancie bez kopii (plan 1.4)
(3.3 krok 2 „stop” i „Stop w kroku 7 albo 8” — ruch
zostaje na GCP): R4 i R5; Vercel bez zmian (przekierowanie i zawężona reguła).

## 6. Powrót ruchu na Vercela — 3.3 krok 10

**Wariant bez kopii (plan 1.4) — powrót bez danych.** Ważny do pierwszego
prawdziwego salonu na GCP (okres powrotu kończy się przed zadaniem 4.4
planu). Nic nie wraca na Neon: zapisy na Cloud SQL po 2.9 zostają na GCP.
Neon nie był zamrożony, więc nic się na nim nie odmraża. Kroki w tej
kolejności:

1. cofnięcie K1, jeśli był scalony: PR usuwający przekierowanie
   z `vercel.json` (razem ze zmianą z sekcji 7 pkt 1, jeśli scalona);
   oczekiwane: wdrożenie Vercel Production `Ready`;
2. R1 (reguła zapory wyłączona; przy F2 = nie — „nie dotyczy”), R2, R3
   (crony Vercela włączone; przy F3 = nie — „nie dotyczy”);
3. B1 i B2 (rekord `app` usunięty), B5 (alert wyłączony);
4. B4 (ingress `internal`) i zadania Scheduler. Przed R5 zadania są już
   `PAUSED` po W6 — wtedy sam odczyt listy. Po R5 blok W6 dla zadań
   `ENABLED`. Oczekiwane: każde zadanie `PAUSED`. Stanu z W0 nie przywraca
   się: pracę cronów przejmuje Vercel (R3), a Cloud SQL ma zapisy z GCP;
5. R6 (odpowiada Vercel).

Zgody: wiersze 1.2 „powrót bez danych: PR cofający K1” (pkt 1), „start
okna” i „przełączenie ruchu … przy wycofaniu (droga B)”. Użytkownicy na `app.nordsignal.cc` po B1
dostają błąd nazwy — przyjęte. Na czas tego powrotu obowiązuje zakaz scaleń
(L7), poza PR z pkt 1.
Dalsza część sekcji dotyczy wariantu z kopią.

**Do przepisania pod dwie domeny przed oknem powrotu.** Nie blokuje próby
generalnej ani okna w przód. Poprzednia wersja tej sekcji zakładała jedną
domenę i nie obowiązuje.

Kierunek (do rozpisania na kroki z poleceniem i oczekiwanym wynikiem):
cofnięcie K1 (wdrożenie Vercel Production bez przekierowania), wyłączenie
reguły zapory z L1, włączenie cronów Vercela, usunięcie rekordu `app`,
przywrócenie adresu webhooka Stripe na `<domena Vercel Production>`, ingress
`internal` i Scheduler wstrzymany (3.3 krok 11), alert uptime wyłączony. Do
rozstrzygnięcia przy przepisaniu: kolejność cofnięcia K1 względem usunięcia
rekordu `app` (użytkownicy na `app.nordsignal.cc` po usunięciu dostają błąd
nazwy), zakaz scaleń na czas okna powrotu i wiersz 1.2 „okno powrotu” dla
wdrożenia cofającego K1.

## 7. Po oknie — porządki w kodzie

Zmiany w kodzie, które czekają na okno, okres powrotu albo odłączenie
Vercela. **Żadna nie wchodzi w dniu okna** (L7: zakaz scaleń; P14: jedyny
wyzwalacz wdrożenia to `workflow_dispatch`). Każde scalenie po próbie
generalnej zmienia sha z 1.7 (nowa próba albo decyzja przed oknem), a po
przebiegu P5 wymaga też P5 od nowa.

„Koniec okresu powrotu” = decyzja o jego zakończeniu (runbook przełączenia
bazy, 3.1), najwcześniej D+14, razem z usunięciem kopii `pre-import`. 0.13
(odłączenie Vercela, wyłączenie Neona) nie następuje przed tym zdarzeniem:
wcześniej znika cel powrotu. W wariancie bez kopii (plan 1.4) kopii
`pre-import` nie ma, a okres powrotu kończy się przed pierwszym prawdziwym
salonem na GCP (przed zadaniem 4.4 planu).

Kolejność:

1. **Po K1:** e2e po wdrożeniu bez Vercela. Od K1 do scalenia tej zmiany
   każde scalenie wdraża Vercel Production, a `e2e-production.yml` (gałąź
   `deployment_status`) biegnie na adresie z przekierowaniem i zaporą. Wynik
   tego przebiegu nie jest bramką okna. Powrót na Vercela (sekcja 6) =
   cofnięcie tej zmiany; sekret `BETTER_AUTH_BASE_URL_PROD` zostaje do 0.13.
2. **Po końcu okresu powrotu:**
   - usunięcie klucza `crons` z `vercel.json` (L2: osobny krok porządkowy po
     oknie). Powrót na Vercela (sekcja 6) wymaga cronów Vercela, więc nie
     wcześniej. Po przekierowaniu (K1) wywołania cronów Vercela dostają
     `307` i się nie wykonują (L2); klucz `crons` zostaje do tego kroku
     tylko jako nieszkodliwy wpis. Plik zostaje: bez niego Vercel wdraża każdą gałąź i buduje z
     migracjami. Zachować `redirects` z K1;
   - pliki z Vercel Blob nie są przenoszone. Przesłanka: F8 = „nie” w notatce
     okna (na produkcji tylko konta testowe); F8 = „tak” otwiera tę decyzję
     ponownie. Bramka: odczyt w Cloud SQL wszystkich kolumn tekstowych i
     `jsonb` schematu `public` pod kątem `.public.blob.vercel-storage.com`,
     zapytaniem generowanym z katalogu (nie z ręcznej listy kolumn). Wynik
     > 0 = zapis na produkcji pod bramką (j) z 0.5 razem z usuwaniem danych
     testowych: wyzerowanie pól, a przy kolumnach NOT NULL usunięcie wierszy.
     Wykonuje recenzent techniczny bazy. W wariancie bez kopii (plan 1.4)
     bramka nie dotyczy: na GCP nie ma danych z Neona, więc nie ma też
     adresów plików z Vercel Blob. Warunek: `BLOB_STORE_ID` nieustawiony
     w `production-gcp` — z nim Cloud Run przyjmuje stare adresy Blob
     (`src/lib/upload-url.ts:52-57`, `:82-86`) i bramka zostaje;
   - po bramce: usunięcie źródła Vercel Blob w 2–3 PR-ach — pakiet
     `@vercel/blob` (`src/lib/storage.ts`), źródło w `src/lib/upload-url.ts`,
     wpis w `images.remotePatterns` (`next.config.ts`), `BLOB_STORE_ID` w
     `infra/gcp/env-manifest.json` i `.github/workflows/deploy-cloud-run.yml`.
     Wpis w `next.config.ts` nie wcześniej niż bramka, inaczej stare obrazy
     przestaną się ładować.
3. **Po końcu okresu powrotu, przed 0.13:** decyzja właściciela o wdrożeniu
   automatycznym po zielonym quality-gate. Wymaga zmiany warunku tożsamości
   wdrożeniowej (`infra/gcp/bootstrap.sh`: `event_name == 'workflow_dispatch'`
   i `actor_id` właściciela) oraz wymaganego recenzenta środowiska
   `production-gcp`. Migracje zostają ręczne.
4. **W 0.13, po odłączeniu projektu Vercel od repo:** `output: 'standalone'`
   bez warunku `BUILD_STANDALONE` w `next.config.ts` (warunek służy też CI:
   serwer E2E startuje przez `pnpm start`) — razem ze strażnikiem G-C1 i
   sprawdzeniem startu serwera E2E; usunięcie `vercel.json`; usunięcie sekretu
   `BETTER_AUTH_BASE_URL_PROD` (właściciel).
5. **Po `--resume` Schedulera:** `CRON_SECRET` jako wymagany we wdrożeniu,
   osobny PR w pełnym procesie, razem z alertem na nieudane przebiegi zadań
   Schedulera. Nie zastępuje odczytów z P5 i R5.

Dług bez terminu okna: numer projektu GCP wpisany na sztywno
(`infra/gcp/scheduler.sh`, `e2e-production.yml`) — do przeniesienia przy
zmianie projektu GCP.
