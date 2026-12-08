# Prywatny zasobnik na zdjęcia wizyt — runbook

Zdjęcie pracy zrobione przy wizycie czeka na zgodę klientki. Do tego czasu nie
może mieć publicznego adresu, więc nie trafia do zwykłego zasobnika ze
zdjęciami galerii (ten ma odczyt dla wszystkich). Trafia do osobnego,
prywatnego zasobnika, który aplikacja czyta wyłącznie przez swoje konto usługi.
Darek zgodził się na ten zasobnik 07.12.

Kod: `src/lib/storage-private.ts`. Skrypt: `infra/gcp/storage-private.sh`.
Zmienna usługi: `GCS_VISIT_PHOTOS_BUCKET` (manifest `infra/gcp/env-manifest.json`).

## Co ustawia skrypt i dlaczego

- **Region europe-central2** — zdjęcia leżą tam, gdzie aplikacja i baza.
- **Jednolity dostęp (uniform bucket-level access)** — uprawnienia tylko na
  poziomie zasobnika, bez wyjątków na pojedynczych plikach.
- **Blokada dostępu publicznego (public access prevention = enforced)** —
  Google odrzuca każdą próbę udostępnienia zdjęć „wszystkim”, także pomyłkę
  w konsoli.
- **Bez wersjonowania i bez kosza (soft delete)** — usunięte zdjęcie (np. po
  wycofaniu zgody) znika od razu; nie zostaje kopia do odzyskania.
- **Usuwanie po 30 dniach** — zasobnik trzyma tylko oryginały czekające na
  zgodę i publikację. Prośba o zgodę z jednym przypomnieniem i czas na
  publikację mieszczą się w 30 dniach, a wizerunek bez zgody nie powinien
  leżeć dłużej. Zdjęcie ze zgodą na galerię aplikacja przenosi do zwykłego
  zasobnika, więc ta reguła go nie dotyczy.
- **Wiązanie dla aplikacji** — na poziomie zasobnika skrypt dodaje jedno
  wiązanie: konto usługi Cloud Run dostaje rolę `roles/storage.objectUser`
  (zapis, odczyt, usuwanie plików). Innych wiązań nie usuwa. Dostęp nadany na
  poziomie projektu (właściciele, edytorzy, role storage na projekcie)
  dziedziczy się na zasobnik. Skrypt gwarantuje brak dostępu publicznego
  (blokada + brak `allUsers` i `allAuthenticatedUsers`), a na końcu wypisuje
  wiązania zasobnika do przejrzenia.
- **Region istniejącego zasobnika** — jeśli zasobnik o tej nazwie już istnieje
  poza europe-central2, skrypt kończy się kodem 2 bez żadnej zmiany (regionu
  nie da się zmienić; wybierz inną nazwę).

Zdjęcie pokazuje trasa aplikacji, która sprawdza uprawnienia przy każdym
odczycie i oddaje bajty. Nie używamy podpisanych adresów: wymagałyby
dodatkowego uprawnienia konta usługi (podpisywanie w jego imieniu), a sam
adres działałby jak hasło do zdjęcia dla każdego, kto go dostanie.

Koszt: ok. 6 zł miesięcznie przy 100 salonach (szacunek z planu).

## Kroki Darka

Bloki działają w zsh. Wartości bierzesz z GitHuba, nie z tego pliku.

### 1. Zmienne do terminala

```sh
export PROJECT_ID="$(gh variable get GCP_PROJECT_ID --env production-gcp --repo Danolog/My_Helper_2)"
export RUNTIME_SA="$(gh variable get GCP_RUNTIME_SA --env production-gcp --repo Danolog/My_Helper_2)"
export PUBLIC_BUCKET="$(gh variable get GCS_BUCKET --env production-gcp --repo Danolog/My_Helper_2)"
export PHOTOS_BUCKET="${PROJECT_ID}-zdjecia-wizyt"
echo "$PROJECT_ID | $RUNTIME_SA | $PUBLIC_BUCKET | $PHOTOS_BUCKET"
```

Sprawdź: żadna wartość nie jest pusta, a `PHOTOS_BUCKET` jest **inny** niż
`PUBLIC_BUCKET` (aplikacja i tak odmówi zapisu, gdy są równe).

### 2. Podgląd (nic nie zmienia)

```sh
infra/gcp/storage-private.sh --project="$PROJECT_ID" --bucket="$PHOTOS_BUCKET" --runtime-sa="$RUNTIME_SA"
```

Na końcu ma być `done`. Polecenia z `+` to zmiany, które wykona krok 3.

### 3. Założenie zasobnika

```sh
infra/gcp/storage-private.sh --project="$PROJECT_ID" --bucket="$PHOTOS_BUCKET" --runtime-sa="$RUNTIME_SA" --apply
```

Na końcu ma być `check: no allUsers/allAuthenticatedUsers in IAM policy`
i `done`. Kod 2 z `bucket settings not as expected` albo `grants allUsers`
oznacza, że zasobnik nie jest prywatny: zatrzymaj się i daj znać. Skrypt
można uruchomić ponownie — ponownie wymusza uniform access, blokadę dostępu
publicznego, brak wersjonowania i kosza oraz cykl życia (wiązań nie usuwa).

### 4. Sprawdzenie z zewnątrz: anonimowy odczyt = 403

```sh
echo test > /tmp/zdjecia-wizyt-test.txt
gcloud --project="$PROJECT_ID" storage cp /tmp/zdjecia-wizyt-test.txt "gs://$PHOTOS_BUCKET/test.txt"
curl -s -o /dev/null -w '%{http_code}\n' "https://storage.googleapis.com/$PHOTOS_BUCKET/test.txt"
gcloud --project="$PROJECT_ID" storage rm "gs://$PHOTOS_BUCKET/test.txt"
rm /tmp/zdjecia-wizyt-test.txt
```

`curl` ma wypisać `403`. Wynik `200` oznacza, że zdjęcia byłyby publiczne:
nie ustawiaj kroku 5 i daj znać. Inny wynik (np. `404` po nieudanym `cp`):
też daj znać.

### 5. Zmienna dla aplikacji

```sh
gh variable set GCS_VISIT_PHOTOS_BUCKET --env production-gcp --repo Danolog/My_Helper_2 --body "$PHOTOS_BUCKET"
```

Działa od następnego wdrożenia. Bez tej zmiennej aplikacja odmawia zapisu
prywatnych zdjęć (reszta działa normalnie).

## Zachowanie aplikacji (dla recenzji)

- `STORAGE_DRIVER=gcs` bez `GCS_VISIT_PHOTOS_BUCKET` albo z tym samym
  zasobnikiem co `GCS_BUCKET` → błąd przy każdej operacji.
- `vercel-blob` albo `local` w produkcji → błąd.
- Poza produkcją bez `gcs` zdjęcia trafiają do `.data/private` w katalogu
  projektu (poza `public/`, ignorowany przez git).
- Nazwa pliku: `<id salonu>/<losowy UUID>.<jpg|png|webp>` — bez imienia
  klientki i bez nazwy pliku z telefonu. Odczyt i usuwanie sprawdzają, że plik
  należy do salonu, który pyta.
- Plik po 30 dniach znika; aplikacja traktuje brak pliku jak wygaśnięcie.

## Zdjęcia wizyt w aplikacji (A2b)

Kod: `src/lib/visit-photos/repository.ts` (zapis, odczyt, usuwanie),
`src/app/api/visit-photos/[id]/route.ts` (podgląd i usunięcie),
`src/lib/server/system/visit-photos-retention.ts` (retencja w cronie).
Flaga: `VISIT_PHOTOS_ENABLED` (manifest, `vars`, `lib/features.isVisitPhotosEnabled`).

- **Flaga wyłączona (stan domyślny).** Zapis zdjęcia jest odrzucany, a trasa
  podglądu odpowiada 404 tak, jakby nie istniała. Usuwanie działa zawsze:
  wyłączenie funkcji nie może zostawić wizerunku. Tak samo wycofanie zgody
  trwałym linkiem klientki (`/zdjecie`).
- **Metadane.** Przed zapisem aplikacja koduje zdjęcie od nowa bez metadanych
  (położenie GPS, model telefonu, data wykonania). Orientację z telefonu nanosi
  na piksele, więc zdjęcie się nie obraca. Skrót zgody liczy z bajtów po
  usunięciu metadanych.
- **Kto widzi i kto usuwa.** Podgląd: właściciel i recepcja każde zdjęcie
  salonu, pracownik tylko zdjęcie przypisane do siebie. Usunięcie: tylko
  właściciel. Zdjęcie innego salonu daje 404, bez sięgania do zasobnika.
- **Ślad.** Zapis, podgląd i usunięcie zostawiają wpis w logu aplikacji
  `[VisitPhotos] audit` z rodzajem zdarzenia, salonem, id zdjęcia i kontem
  personelu. Bez imienia, karty i wizyty klientki.
- **Usunięcie karty klientki (RODO).** Usuwa zdjęcia przypięte do karty i do
  wizyt tej karty: najpierw plik w zasobniku, potem wiersz, w tej samej
  transakcji co anonimizacja i usunięcie karty. Pominięta ścieżka usuwania
  kończy się błędem bazy (klucze z migracji 0036), a nie zdjęciem bez osoby.
- **Retencja wierszy.** Cykl życia zasobnika usuwa plik po 30 dniach. Wiersz
  usuwa codzienny cron `/api/cron/cleanup-expired-auth` po 32 dniach (2 dni
  zapasu, bo Google kasuje pliki z opóźnieniem). Zdjęcie z wpisem galerii
  zostaje (decyzja A3): wpis galerii powstaje tylko ze zgodą klientki na
  galerię, a kopia publiczna znika razem ze zdjęciem przy wycofaniu zgody albo
  usunięciu karty. Retencja nie kasuje takiego zdjęcia, więc nigdy nie zostawia
  kopii publicznej bez wiersza, który ją sprząta. Wiersze zgód zostają jako
  ślad (jak cały rejestr zgód). Nie ma nowego zadania harmonogramu.
- **Zgody klientki (A3, migracja 0038).** Zgoda dotyczy jednego zdjęcia:
  wiersz w rejestrze zgód (`client_consents`) wiąże id zdjęcia i skrót jego
  bajtów. Trzy osobne zakresy: karta (zdjęcie zostaje w karcie przez 30 dni
  od dodania, potem jest usuwane automatycznie), media społecznościowe salonu,
  galeria salonu w MyHelper. Zgody udziela tylko klientka jednorazowym linkiem
  (`/zdjecie#<token>`, token we fragmencie adresu, strona w A4, link ważny
  14 dni, w bazie tylko skrót tokenu); personel zapisuje
  wyłącznie odmowę. Treści i numery wersji: `src/lib/consents/texts.ts`
  (`PHOTO_CONSENT_VERSION`). Repozytorium: `src/lib/visit-photos/consents.ts`.
  - Odmowa wszystkich zakresów usuwa zdjęcie od razu (plik i wiersz).
  - Wycofanie usuwa w jednej transakcji wszystkie kopie: kopię publiczną
    (`zdjecia-wizyt/<salon>/…`) z wpisem galerii, plik prywatny i wiersz
    zdjęcia; potem zapisuje wycofanie w rejestrze. Status `wycofany` nie
    zostaje na wierszu, bo wiersza już nie ma. Baza odrzuca wycofanie zgody
    na zdjęcie, które wciąż istnieje.
  - Baza (wyzwalacze z 0038) wpuszcza status `gotowy` i `udostepniony`
    tylko z aktywną zgodą na media społecznościowe dla tego zdjęcia i tego
    skrótu, a wpis galerii ze zdjęciem wizyty tylko ze zgodą na galerię,
    bez zdjęcia „przed” i z kopią z folderu własnego salonu. Powiązania wpisu
    galerii ze zdjęciem nie da się zmienić ani wyzerować (zamiast uprawnienia
    kolumnowego: wyzwalacz działa też dla roli właściciela).
  - Adres kopii publicznej baza i aplikacja sprawdzają tym samym,
    zakotwiczonym wzorcem (`src/lib/visit-photos/public-copy-url.ts`):
    dokładny prefiks dysku (`/uploads/`), GCS
    (`https://storage.googleapis.com/<bucket>/`) albo Blob, potem
    `zdjecia-wizyt/<salon>/<uuid>.<jpg|png|webp>`. Adres z innym początkiem
    (obcy host, własny `GCS_PUBLIC_BASE_URL`) baza odrzuca przy zapisie wpisu.
    Własny host GCS dla kopii wymaga zmiany wzorca i nowej migracji.
  - Usunięcie zdjęcia przez salon, odmowa, wycofanie zgody i usunięcie karty
    usuwają kopię publiczną. Kopia, której aplikacja nie umie usunąć (adres
    spoza wzorca albo z innego źródła niż bieżący sterownik, np. po zmianie
    zasobnika), nigdy nie jest pomijana po cichu:
    - ścieżki realizujące żądanie osoby ze zdjęcia nie zatrzymują się:
      usunięcie zdjęcia przez salon i usunięcie karty (art. 17 RODO) oraz
      wycofanie zgody (art. 7 ust. 3). Wpis galerii i zdjęcie znikają, w logu
      błąd `[VisitPhotos] public copy needs manual cleanup` i ślad
      `visit_photo.public_copy_orphaned` (id salonu i zdjęcia, bez adresu);
    - pozostałe ścieżki (domyślna polityka `"throw"`, np. cofnięcie
      publikacji przez salon w A5) zatrzymują operację (fail-closed): błąd
      `PUBLIC_COPY_UNRECOGNIZED`, w logu `[VisitPhotos] public copy not
      recognized` z id salonu i zdjęcia, nic nie znika.
  - Ręczne sprzątnięcie po takim wpisie: w każdym zasobniku publicznym,
    z którego aplikacja kiedykolwiek zapisywała (GCS, dawny Blob), wylistować
    `zdjecia-wizyt/<salonId>/` i usunąć obiekty, których adresu nie ma
    w żadnym `gallery_photos.after_photo_url` tego salonu (folder zawiera
    wyłącznie kopie z wpisów galerii). Pomijać obiekty młodsze niż 1 h (wpis galerii
    może jeszcze nie być zatwierdzony). Sprzątnąć w ciągu 7 dni od wpisu
    (górna granica, pod warunkiem alertu A5-1, trwałości śladu A2-5 i zapisu
    wykonania): ślad w logu żyje 30 dni, dopóki punkt „A2-5, trwałość śladu”
    nie jest zrobiony. Po sprzątnięciu wpis do dziennika operacji: kto, kiedy,
    salon, liczba usuniętych obiektów, bez adresów.
  - Sprzątanie automatyczne (A5): codzienny cron `cleanup-expired-auth`
    (`cleanupOrphanedVisitPhotoCopies`) listuje stronami po 1000 obiektów
    `zdjecia-wizyt/` w bieżącym zasobniku publicznym i usuwa te starsze niż 1 h,
    których nazwy nie ma w żadnym adresie wpisu galerii salonu z nazwy obiektu.
    Log `[VisitPhotos] orphaned public copies removed` z kodem
    `public_copy_orphaned` i samą liczbą. Przebieg przechodzi cały folder
    stronami (kursor) do 100 stron albo 60 s; po budżecie log
    `public_copy_sweep_incomplete` (alert razem z A5-1) i pole
    `orphanedVisitPhotoCopiesComplete: false` w odpowiedzi crona. Ręczna procedura wyżej zostaje dla
    dawnych zasobników (np. Blob po przenosinach), których cron nie widzi.
  - Panel `/api/gallery` a `/api/visit-photos` (U6, decyzja A3): reguły
    widoczności zostają różne świadomie. Wpis galerii ze zdjęciem wizyty
    istnieje tylko po zgodzie na galerię i pokazuje kopię publiczną, którą
    i tak widzi każdy odwiedzający galerię salonu. Węższa reguła z
    `/api/visit-photos` (pracownik widzi tylko swoje zdjęcie) chroni zdjęcie
    przed zgodą, czyli plik prywatny.
- **Salon demo** nie przyjmuje zdjęć, więc seed demo może usuwać wizyty i karty
  demo bez wiedzy o plikach.
- **Sprzątanie po E2E** (`tests/e2e-cleanup.ts`) usuwa zdjęcia wizyt testowych
  razem z plikami w `.data/private`. Przy `STORAGE_DRIVER=gcs` odmawia.

## Panel: „Zdjęcie pracy” (A4a)

Kod: `src/app/api/appointments/[id]/visit-photos/route.ts` (lista i wgranie),
`src/components/appointments/detail/visit-photo-card.tsx` (karta w szczegółach
wizyty). Prośba o zgodę (link do klientki) i strona `/zdjecie` przychodzą w A4b.
Flagi nie włączamy po samym A4a, także „na próbę dla jednego salonu”: do A4b
nic nie pyta klientki o zgodę.

- **Kiedy.** Tylko przy wizycie zakończonej i z kartą klientki (bez karty nie ma
  kogo zapytać o zgodę). Inaczej 409. Flaga wyłączona: trasa daje 404, a karta
  w panelu się nie pokazuje.
- **Kto.** Właściciel i recepcja przy każdej wizycie salonu, pracownik przy swojej.
  Usuwa tylko właściciel (istniejące `DELETE /api/visit-photos/[id]`).
- **Oświadczenia personelu.** Przed wgraniem personel zaznacza dwa pola:
  „Klientka wie o zdjęciu i zgodziła się na jego zrobienie” (podstawa, A2-3)
  i „Zdjęcie nie pokazuje stanu zdrowia” (R2). Serwer odrzuca wgranie bez obu (400).
  Potwierdzenie zostaje w śladzie zapisu (`reason: staff_declarations_confirmed`);
  osobnej kolumny nie ma (bez migracji). Treść pól do potwierdzenia z opinią
  prawnika w punkcie A2-3.
- **Powiązania z wiersza wizyty.** Karta, pracownik i usługa zdjęcia pochodzą
  z wizyty w bazie, nie z żądania. Para wizyta–karta jest sprawdzana drugi raz
  w transakcji zapisu (wiersz wizyty zablokowany `FOR SHARE`): gdy w trakcie
  wgrania ktoś zmieni klientkę wizyty albo jej status, wiersz zdjęcia nie powstaje,
  obiekt jest usuwany, a trasa daje 404.
- **Limity.** Ciało żądania czytane strumieniem z licznikiem bajtów (10 MB +
  64 KB narzutu multipart, niezależnie od nagłówka Content-Length). Proxy Next
  (`src/proxy.ts`) buforuje ciało `/api/*` do `experimental.proxyClientMaxBodySize`
  i nadmiar ucina po cichu, więc ten limit w `next.config.ts` jest ustawiony
  o 64 KB wyżej niż limit trasy (`lib/visit-photos/upload-limits.ts`, strażnik
  w testach): ucięte ciało i tak przekracza limit trasy i daje 413. Plik do 10 MB, JPEG, PNG albo WebP
  z bajtów, do 40 Mpx, 30 wgrań na godzinę na salon, 1 przetworzenie naraz na
  instancję (4 czekają w kolejce, 20 s czekania i 20 s przetwarzania, potem
  503 `BUSY`; budżet pamięci 160 MB na obraz, patrz A4-1 niżej). Kolory konwertowane do sRGB, bo profil ICC znika razem z metadanymi.
- **HEIC z iPhone'a.** Pole pliku przyjmuje tylko JPEG, PNG i WebP (iPhone przy
  wyborze z galerii zapisuje wtedy JPEG). Plik `.heic`/`.heif` przeglądarka
  odrzuca z komunikatem, a serwer i tak daje `INVALID_IMAGE` z tym samym wyjaśnieniem.
- **Tryb tylko do odczytu.** Wgranie odrzucone (403); usuwanie działa jak dotąd.

## Alert na zdjęcia wizyt

Polityka `myhelper-visit-photos-alert` (skrypt `infra/gcp/monitoring.sh`, ten
sam kanał e-mail co pozostałe alerty) wysyła powiadomienie, gdy w logach usługi
(od severity WARNING) pojawi się jeden z kodów:

- `VISIT_PHOTO_AUDIT_GUARD_OFF`: wyzwalacz śladu jest wyłączony albo usunięty,
  cron retencji niczego nie usuwa i zwraca 500 dla tej części;
- `public_copy_sweep_incomplete`: sprzątanie kopii publicznych nie przeszło
  całego folderu w budżecie;
- `public_copy_orphaned`: kopia publiczna bez wpisu galerii (usunięta albo
  osierocona);
- `public_copy_delete_failed`: nie udało się usunąć osieroconego obiektu;
- komunikat `[VisitPhotos] public copy not recognized`;
- komunikat `[VisitPhotos] public copy needs manual cleanup`: przy usunięciu karty
  klientki, wycofaniu zgody albo usunięciu zdjęcia adres kopii publicznej nie
  został rozpoznany, wpis galerii zniknął, a kopia z wizerunkiem została w
  zasobniku; trzeba ją usunąć ręcznie (termin 7 dni).

Limit powiadomień 10 minut, automatyczne zamknięcie po 30 minutach. Filtr jest
przypięty testem `__tests__/lib/monitoring-config.test.ts` do kodów w kodzie
aplikacji: zmiana kodu bez zmiany filtra zapala test.

Uruchomienie (Darek, z katalogu głównego repo, na `main` po scaleniu).
`<PROJECT_ID>` to identyfikator projektu usługi `myhelper`; kanał
`myhelper-lb-owner-email` musi już istnieć (`infra/gcp/lb.sh`).
Istniejące polityki zostają bez zmian, tworzona jest tylko brakująca:

```bash
infra/gcp/monitoring.sh --project=<PROJECT_ID>
infra/gcp/monitoring.sh --project=<PROJECT_ID> --apply
```

Po `--apply`: w konsoli Monitoring → Alerting sprawdzić, że polityka
`myhelper-visit-photos-alert` jest włączona i ma kanał. Gdy dostaniesz
powiadomienie: odczytać wpis w logach `myhelper-logs` (kod, `salonId`,
`photoId`, bez adresów); przy `VISIT_PHOTO_AUDIT_GUARD_OFF` nie włączać
wyzwalacza samemu, tylko zgłosić Ethanowi (decyzja Z2); przy kopiach
publicznych użyć ręcznej procedury sprzątania z sekcji A5 poniżej.

## Resend (dostawca e-maili z linkiem zgody)

Stan potwierdzony 08.12.2026:
- śledzenie kliknięć i otwarć jest wyłączone na domenie wysyłkowej (link zgody przechodzi bez przepisywania adresu i bez pikseli śledzących);
- klucz API ma uprawnienie tylko do wysyłki;
- konto u dostawcy ma jednego właściciela i włączone 2FA;
- dane wiadomości przechowuje Resend do 30 dni, według dokumentacji dostawcy.

Przy zmianie planu u dostawcy lub wymianie klucza sprawdź te ustawienia jeszcze raz. Nowy klucz tworzymy znów z uprawnieniem tylko do wysyłki.

## Lista kontrolna przed włączeniem VISIT_PHOTOS_ENABLED

Flagę włączamy dopiero, gdy każdy punkt jest spełniony. Punkty z kodu
zamyka PR A2b; pozostałe to dokumenty i kolejne kroki autopilota.

Zrobione w kodzie (A2b):

- [x] Usunięcie karty klientki usuwa zdjęcia karty i jej wizyt (plik, potem
      wiersz), test na prawdziwej bazie (warunek Leo, rec. 2, pkt 3).
- [x] Seed demo: salon demo odrzuca zapis zdjęcia (warunek Ethana 5).
- [x] Sprzątanie po E2E usuwa zdjęcia przed wizytami (warunek Ethana 6).
- [x] Ślad zapisu, podglądu i usunięcia w logu bez danych klientki (A2-5,
      Ethan 7): wpis w logu aplikacji (retencja 30 dni). Trwałość śladu: punkt
      „A2-5, trwałość śladu” niżej.
- [x] Podgląd: 404 dla statusu `wygasly` i dla brakującego pliku (Ethan 8).
- [x] Retencja wierszy po wygaśnięciu pliku (Ryan R1).
- [x] Metadane usuwane przed zapisem, test na pliku z GPS (A2-4).
- [x] Galeria publiczna pomija wpisy powiązane ze zdjęciem wizyty.

Do zrobienia przed włączeniem:

- [ ] **A2-1, dokumenty.** Umowa powierzenia (`src/lib/legal/content/dpa.ts`):
      zakres, kategoria „klienci na zdjęciach z wizyt”, przechowywanie oryginału
      bez zgody do 30 dni i usunięcie po odmowie albo wycofaniu, region
      europe-central2. Polityka prywatności (`privacy.ts`): to samo dla
      klientki, w tym że przed zgodą zdjęcie widzi tylko personel salonu.
      Polityka i umowa powierzenia podają też, że ślad dostępu personelu do
      zdjęć (konto, id zdjęcia, czas) jest przechowywany 12 miesięcy; dziś
      `privacy.ts` (ok. l. 193) mówi „Logi serwera: 30 dni”, co dla tych wpisów
      przestanie być prawdą.
      Regulamin: funkcja i obowiązki salonu. Dopisek „obecnie niedostępne”
      zdejmuje ten sam PR, który włącza zapis.
- [ ] **A2-5, trwałość śladu.** Wpisy `[VisitPhotos] audit` trafiają do
      zasobnika `myhelper-audit` (365 dni, europe-central2), a nie tylko do
      `myhelper-logs` (30 dni). Droga: drugie ujście albo rozszerzenie filtru
      `myhelper-audit-sink` w `infra/gcp/logging.sh`, z testem w
      `__tests__/lib/logging-config.test.ts`. Zmianę stosuje Darek; pierwszy
      wpis po włączeniu trzeba odczytać z `myhelper-audit`. Alternatywa: tabela
      w kolejnej migracji bez UPDATE i DELETE dla roli aplikacji, z retencją
      12 miesięcy w cronie.
- [ ] **A2-3, podstawa zrobienia zdjęcia.** Zgoda na publikację nie obejmuje
      samego zrobienia i przechowania zdjęcia. Salon potwierdza w aplikacji, że
      ma podstawę (np. zgodę ustną przy wizycie). Decyzja według opinii
      prawnika, którą Darek już ma; jeśli jej nie obejmuje, jedno pytanie do Darka.
- [ ] **R2, zdrowie.** Regulamin i umowa powierzenia mówią wprost, że funkcja
      nie służy do zdjęć ujawniających stan zdrowia (art. 9 RODO). Jeśli opinia
      prawnika nie obejmuje segmentu zdrowia, jedno pytanie do Darka.
- [ ] **A3, zgody (migracja 0038).** Rejestr zgód na zdjęcie, przejście do
      `gotowy` i `udostepniony` tylko z aktywną zgodą (wyzwalacz), usunięcie
      kopii publicznej przy wycofaniu zgody, wpis galerii tylko ze zgodą,
      z niezmiennym powiązaniem i niezmiennym adresem kopii (wyzwalacz zamiast
      uprawnienia kolumnowego).
      Usunięcie karty klientki usuwa kopię publiczną i wpis galerii w tej
      samej transakcji, test na prawdziwej bazie; retencja zdjęć z wpisem
      galerii nie usuwa (opis wyżej). `HAS_GALLERY_COPY` usunięte.
      Warunek Leo/Z3 zrobiony w PR A5: `DELETE /api/gallery/[id]`
      wpisu ze zdjęciem wizyty (`visit_photo_id`) usuwa kopię publiczną (ta
      sama funkcja co repozytorium zdjęć, w transakcji przed usunięciem wpisu,
      polityka `"orphan"` ze śladem) — dziś kasuje tylko pliki z `gallery/`,
      więc kopia z `zdjecia-wizyt/` zostałaby publiczna bez wpisu, przez
      który ją znajduje wycofanie zgody (warunek Leo/Z3 recenzji #780).
      Zrobione: `deleteGalleryEntryOfVisitPhoto` w repozytorium zdjęć, przy
      błędzie zasobnika ślad `public_copy_orphaned` i sprzątanie cronem.
- [x] **A3, przegląd treści zgód (wynik: poprawki T1–T6, warunek przed
      włączeniem, robi je PR A4).** Wersja v1 nie była nikomu pokazana, więc
      zostaje numer v1 (`PHOTO_CONSENT_VERSION` w `src/lib/consents/texts.ts`).
      - T1: dopisać, jak wycofać zgodę: „Zgodę wycofam linkiem, który dostanę
        po decyzji, albo mówiąc o tym w salonie.” (zależy od W1).
      - T2: dopisać: „Wycofanie nie zmienia tego, co zostało zrobione wcześniej
        na podstawie zgody.”
      - T3: zdanie o mediach społecznościowych zastąpić: „Po wycofaniu zgody
        salon usunie też zdjęcie ze swoich profili w mediach społecznościowych.
        Nie usunie kopii, które ktoś inny zapisał albo udostępnił dalej.”
        (zależy od W5).
      - T4: w polach social i galeria dopisać „(wymaga zgody na zachowanie
        zdjęcia w karcie)”; w polu karta „najdłużej 30 dni od jego zrobienia”
        zamienić na „przez 30 dni od dodania, potem zostanie usunięte
        automatycznie” (cykl życia zasobnika działa z opóźnieniem do ok. doby).
      - T5: „w swojej publicznej galerii prac w MyHelper” zamienić na „w swojej
        galerii prac w MyHelper, którą może obejrzeć każdy w internecie”.
      - T6: pusta nazwa salonu (`withSalonName`) daje błąd, a nie zgodę
        z tekstem „żeby salonu przechowywał”; strona zawsze podaje nazwę. Test.
      - Test przypinający pełną treść każdego zakresu do numeru wersji (np.
        skrót treści): zmiana tekstu bez zmiany numeru czerwieni CI. Dziś
        wersjonowanie to tylko umowa, a dowód zgody (art. 7 ust. 1) zapisuje
        numer, nie tekst.
      - Po scaleniu A4 Ryan wpisuje treści do dokumentu treści zgód.
- [x] **A4, strona zdjęcia.** `/zdjecie#<token>` (token we fragmencie adresu,
      nie w ścieżce): wyjście systemowe tokenu na salon (tylko odczyt, jak
      `resolveConsentConfirmToken`, limit żądań na IP, zwraca tylko id salonu
      i zdjęcia), potem `decidePhotoConsentByToken` i `withdrawPhotoConsent`
      przez `forSalon`; wysyłka linku do klientki tylko na kontakt z karty.
- [x] **A4, token poza logiem żądań (Ethan A4-T1, wariant (a) wybrany przez
      Ryana).** Link ma postać `/zdjecie#<token>`, token idzie wyłącznie
      w treści POST. Wariant z tokenem w ścieżce odrzucony (nie da się
      sprawdzić testem w repo wykluczenia ścieżki z logu Cloud Run). Dotyczy
      też linku wycofania z W1. Test: żadne żądanie GET z tokenem w ścieżce nie
      dociera do trasy decyzji.
- [x] **A4, GET nie decyduje (Ethan A4-T2).** Decyzja i wycofanie tylko przez
      POST z kontrolą Origin; strona wysyła `Referrer-Policy: no-referrer`
      i `Cache-Control: no-store`. Test: GET niczego nie zmienia (ani
      `consent_token_hash`, ani rejestru).
- [x] **A4, W1: wycofanie bez tokenu decyzji (art. 7 ust. 3).** Link decyzji
      jest jednorazowy (decyzja zeruje skrót), więc po decyzji klientka nie ma
      drogi do samodzielnego wycofania. Wycofanie ma być tak samo łatwe jak
      zgoda, czyli jednym krokiem w linku. Po decyzji klientka dostaje trwały
      link wycofania: nie jest jednorazowy przed wycofaniem i nie wygasa po
      14 dniach; w bazie tylko skrót tokenu, w adresie we fragmencie (jak
      wyżej). Dotyczy też wycofania zgody na social jednym krokiem. Obecny
      `unsubscribeToken` w `decisionRows` (losowany, nieużywany) wolno użyć
      tylko po przejściu na skrót w bazie i fragment adresu. Test: po decyzji
      ten link wycofuje zgodę i usuwa zdjęcie, a link decyzji daje `invalid`.
- [x] **A4, zakres „karta” jest warunkiem „social” i „galerii” (A4-Z,
      rozstrzygnięcie Ryana: wariant (b)).** `decidePhotoConsentByToken`
      odrzuca `social` albo `galeria` bez `karta`, a strona nie pozwala
      zaznaczyć ich osobno. Przechowanie oryginału do 30 dni jest technicznie
      niezbędne do publikacji (to nie wiązanie z czymś zbędnym, art. 7 ust. 4);
      treść T4 mówi to wprost. Test: `granted = [social]` daje błąd
      walidacji, w bazie nie powstaje żaden wiersz, a zdjęcie zostaje bez
      decyzji.
- [x] **A4, W3: strona pokazuje zdjęcie i informację.** Miniatura tego zdjęcia
      przy polach zgody (odczyt z zakresem tokenu, bez sesji, jak A4-T3) oraz
      link do informacji o przetwarzaniu (art. 13): administratorem jest salon,
      MyHelper przetwarza na jego zlecenie; okres przechowywania i prawa
      klientki. Wycofanie usuwa całe zdjęcie, a nie pojedynczy zakres, i strona
      mówi to wprost (U2 Ethana).
- [x] **A4, W4: dowód wysyłki linku.** `visit_photo.consent_link_issued`
      zapisuje kanał (SMS albo e-mail), bez numeru i adresu. Ślad jest trwały
      dopiero po A2-5.
- [ ] **A4b, co zostaje po scaleniu (stan w PR A4b).**
      - Poprawki T1–T6 i test przypinający treść do numeru wersji:
        `__tests__/lib/consents-texts.test.ts`. Ryan wpisuje treści do
        dokumentu treści zgód.
      - Strona `src/app/zdjecie`, trasy POST `/api/visit-photos/link`
        (podgląd stanu, decyzja, wycofanie) i `/api/visit-photos/link/photo`
        (miniatura); wyjście systemowe `resolvePhotoLinkToken` (tylko odczyt,
        rozróżnia link decyzji i link wycofania). Bramki: flaga (404, poza
        wycofaniem — niżej), Origin (403), limit 30/min na IP (429), Zod (400).
      - W1: skrót trwałego tokenu wycofania w `client_consents.unsubscribe_token`
        wiersza udzielonej zgody „karta”; pozostałe wiersze mają skrót tokenu,
        którego nikt nie dostaje (indeks unikalny). Bez migracji.
      - W4: link idzie e-mailem na adres z karty
        (`POST /api/visit-photos/[id]/consent-link`); ślad z `channel:email`
        bez adresu, zapisany dopiero po udanej wysyłce. SMS poza A4b.
      - Przycisk „Poproś o zgodę e-mailem” (`PhotoConsentRequestButton`) czeka
        na kartę zdjęcia z A4a (#785).
      - Wysyłka e-maili z linkiem: śledzenie kliknięć dostawcy poczty musi zostać
        wyłączone, inaczej adres z tokenem przejdzie przez przekierowanie
        dostawcy.
      - Przy wyłączonej fladze trwały link wycofania działa dalej (art. 7
        ust. 3 RODO, jak usuwanie zdjęcia przez salon): strona `/zdjecie`
        pokazuje tylko przycisk wycofania, bez miniatury i bez nowej decyzji;
        wycofanie usuwa zdjęcie i zapisuje ślad jak przy włączonej fladze.
        Link decyzji, decyzja i miniatura dają wtedy 404. Origin, limit na IP
        i Zod obowiązują także przy wyłączonej fladze.
- [x] **SEC-A4b-1a, link decyzji związany z adresem karty (#792).** Token
      to część losowa i HMAC (id zdjęcia + adres, klucz z `BETTER_AUTH_SECRET`),
      w bazie tylko skrót tokenu. Podgląd, miniatura i decyzja liczą HMAC
      z adresem, który karta ma teraz: zmiana adresu unieważnia link. Zmiana
      adresu na karcie ze zdjęciem bez decyzji wysyła informację na POPRZEDNI
      adres (bez zdjęcia i tokenu). Ślad `visit_photo.consent_link_issued`
      niesie `recipientHash` (HMAC adresu). Trwały link wycofania nie zależy od
      adresu. Skutki zmiany `BETTER_AUTH_SECRET`: `docs/runbook-krok-d.md`,
      sekcja „Zmiana better-auth-secret — skutki”.
- [ ] **SEC-A4b-1b, adres i wydający link zapisane w bazie (migracja 0040;
      odznaczyć po scaleniu).**
      - Przy zrobieniu zdjęcia `visit_photos.client_email_hash` zapisuje skrót
        adresu z karty (ten sam kształt co `client_consents.contact_hash`).
        Gdy karta ma teraz inny adres albo zdjęcie powstało przy karcie bez
        adresu, link decyzji nie powstaje (409 `CARD_EMAIL_CHANGED`); zdjęcie
        bez decyzji usuwa się samo po 30 dniach.
      - Przed wysłaniem linku personel zaznacza oświadczenie „Adres e-mail na
        karcie podała klientka i link trafi do niej” (bez niego 400
        `RECIPIENT_NOT_CONFIRMED`). Konto i czas oświadczenia trafiają do
        `visit_photos.consent_link_issued_by` i `consent_link_attested_at`.
      - Decyzja z linku zapisuje w `client_consents` kanał `email`, skrót
        adresu odbiorcy (`contact_hash`) oraz konto i czas oświadczenia
        (`link_issued_by`, `link_attested_at`). Wyzwalacz sprawdza zgodność
        z wierszem zdjęcia; pola są niezmienne, rola aplikacji nie ma UPDATE.
        Linki wydane przed 0040 dają `invalid` (salon wysyła ponownie).
      - Informacja na poprzedni adres jest bezosobowa i warunkowa („jeśli
        otrzymano link…”) i podlega limitowi wiadomości na odbiorcę (3 na
        godzinę, 10 na dobę). Pominięcie przez limit: ostrzeżenie w logu ze
        skrótem adresu; nieudana wysyłka: wpis w historii powiadomień, jak
        każdy e-mail.
- [ ] **SEC-A4b-1c, akceptacja ryzyka resztkowego (właściciel: CRCO).**
      Przegląd przy włączeniu flagi, po 90 dniach albo przy pierwszej skardze.
      Ścieżki, które zostają:
      - personel wpisuje własny adres, zanim powstanie zdjęcie, albo zdjęcie
        robi przy karcie bez adresu i adres dopisuje — w drugim przypadku link
        nie powstanie (brak skrótu), w pierwszym oświadczenie personelu jest
        fałszywe i zostaje w rejestrze zgód z kontem wydającego;
      - zmiana adresu przed zdjęciem → decyzja → przywrócenie adresu: żadna
        wiadomość nie wychodzi, ślad zostaje tylko w rejestrze (skrót adresu
        odbiorcy inny niż bieżący adres karty).
      Pełna ochrona wymaga adresu potwierdzonego przez klientkę (osobna
      decyzja). Zdanie do umowy powierzenia (odpowiedzialność salonu za
      adres na karcie) — osobne zadanie, jeszcze otwarte.
- [ ] **A5, ślady i sprzątanie (Ethan A5-1, A5-2, A5-3; każdy blokuje A5).**
      - A5-1 (kod gotowy, uruchomienie `monitoring.sh --apply` czeka na Darka,
        sekcja „Alert na zdjęcia wizyt”): alert na `public_copy_orphaned` oraz `public copy not
        recognized` (metryka z logu i powiadomienie do właściciela runbooka)
        uruchomiony przed pierwszą kopią publiczną; sam log (30 dni) nie
        wystarcza. Bez alertu termin 7 dni na sprzątnięcie jest niewykonalny.
      - A5-2: usunięcie salonu sprząta kopie publiczne (krok „usunąć prefiks
        `zdjecia-wizyt/<salonId>/` w zasobniku publicznym” w procedurze
        `delete-one-salon` albo skrypt robi to sam); test albo próba na
        kopii zapasowej.
      - A5-3: plan przenosin zasobnika publicznego ma krok przeniesienia kopii
        z `zdjecia-wizyt/` i przepisania `after_photo_url` (osobna migracja
        z jawnym, jednorazowym oknem na wyzwalacz niezmienności adresu).
- [x] **A5, kopia i wpis galerii (Ethan A5-4).** Kopia powstaje
      z bajtów po `stripImageMetadata`, adres wpisu pochodzi tylko z wyniku
      zapisu, PATCH wpisu powiązanego daje czytelne 4xx. Zrobione w PR A5:
      `addVisitPhotoToGallery` (`src/lib/visit-photos/publication.ts`) czyta
      bajty prywatnego obiektu i sprawdza ich skrót z `content_hash`, adres
      wpisu z wyniku `upload` i `isOwnUploadUrl`; PATCH z adresem zdjęcia we
      wpisie powiązanym → 409 `VISIT_PHOTO_COPY_LOCKED`.
- [ ] **A5, W5: wycofanie a media społecznościowe.** Wycofanie w MyHelper
      tworzy dla salonu zadanie „usuń z profili społecznościowych”. Zadanie
      trzyma id zdjęcia i nie trzyma danych klientki; zamknięcie zadania
      zostawia ślad (kto, kiedy). Bez tego wycofanie zgody na social wymagałoby
      od klientki drugiej prośby (art. 7 ust. 3). Powiązane z T3.
- [ ] **A2-1 (uzupełnienie), rejestr zgód na zdjęcie.** Wiersze zgód i odmów
      zostają po usunięciu zdjęcia (bez FK, 0038). Zawierają id zdjęcia, skrót
      bajtów, kartę, wersję treści i daty. Polityka prywatności i umowa
      powierzenia podają ten zakres i okres przechowywania dowodu: 3 lata od
      końca roku wycofania albo usunięcia zdjęcia (jak zgoda właściciela,
      `privacy.ts` ok. l. 201). Mechanizm usuwania po terminie może poczekać,
      ale termin w dokumentach i ta pozycja muszą być przed włączeniem.
- [ ] **Ślady przed zatwierdzeniem transakcji (U2 Leo, U1 z #775).**
      `public_copy_deleted` i `public_copy_orphaned` powstają przed
      zatwierdzeniem transakcji; poprawić razem, przed włączeniem.
- [ ] **A4, dodawanie zdjęć w panelu.** Jeśli podpis AI wysyła do modelu samo
      zdjęcie, wykaz podprocesorów, polityka i umowa powierzenia muszą to
      wymienić przed włączeniem (R3).
- [x] **A4-1, limit pikseli i obciążenia (Ethan, rec. #775 i E785-1/E785-2 z rec. #785;
      zrobione w A4a).** Instancja Cloud Run ma 1 GiB i 1 vCPU. Pomiar Ethana:
      jedno przetworzenie 8-bit RGB 40 Mpx to ~200 MB przyrostu pamięci, PNG
      16-bit RGBA ~340 MB, dwa takie naraz ~720 MB — stąd limity:
      - limit pikseli: oba wywołania `sharp` mają `limitInputPixels`
        (`VISIT_PHOTO_MAX_INPUT_PIXELS` = 40 Mpx);
      - budżet bajtów z nagłówka, przed dekodowaniem: szerokość × wysokość ×
        kanały × bajty na próbkę ≤ `VISIT_PHOTO_MAX_DECODED_BYTES` = 160 MB
        (40 Mpx × RGBA 8-bit). Przekroczenie któregoś limitu → `IMAGE_TOO_LARGE`
        (413) bez `uploadPrivate` (testy: PNG 68 B 10000 × 10000 i PNG 16-bit
        RGBA 40 Mpx);
      - `VISIT_PHOTO_MAX_CONCURRENT` = 1 przetworzenie naraz na instancję,
        4 czekają, kolejne dostają 503 (`BUSY`). Podniesienie stałej tylko razem
        z `--memory` w infra/gcp/run-deploy.sh;
      - limity czasu: przetworzenie w sharp 20 s (`timeout`, przekroczenie →
        `INVALID_IMAGE`, slot wolny), czekanie w kolejce 20 s (→ 503 `BUSY`);
      - trasa zapisu ma limit 30 wgrań na godzinę na salon.
      Aparat 48 Mpx bez binningu wymaga świadomego podniesienia limitu pikseli
      i budżetu razem z pamięcią instancji.
- [x] **W1, limit ciała w proxy Next (Leo, rec. #785; zrobione w A4a).**
      `experimental.proxyClientMaxBodySize` wyżej niż limit trasy, więc za duże
      ciało daje 413 także po ucięciu przez proxy (strażnik
      `__tests__/lib/visit-photo-upload-limits.test.ts`).
- [x] **W2, para wizyta–karta w transakcji zapisu (Leo, rec. #785; zrobione w A4a).**
      INSERT zdjęcia idzie po odczycie wiersza wizyty `FOR SHARE` z warunkiem
      tej samej karty i statusu `completed`; inaczej brak wiersza i obiekt
      usunięty (test w `__tests__/lib/visit-photos-repository.test.ts`; na
      prawdziwym Postgresie w roli aplikacji, z odmową blokady wizyty innego
      salonu: `__tests__/pg/visit-photo-create-lock.pg.test.ts`, E785-3).
- [x] **Z1 (Ryan, rec. #785): wersja oświadczeń w śladzie.** Treść obu
      oświadczeń personelu jest w jednym miejscu z numerem wersji:
      `src/lib/visit-photos/staff-statements.ts` (dodanie zdjęcia
      `zdjecie.dodanie.v1`, potwierdzenie adresu `zdjecie.adres.v1`). Karta
      i przycisk linku wyświetlają tę treść i odsyłają numer wersji; serwer
      przyjmuje tylko bieżącą (inna → 409 `STATEMENTS_OUTDATED`, pracownik
      odświeża stronę). Numer trafia do tabeli śladu (`created`,
      `consent_link_issued`), do wiersza zdjęcia
      (`consent_link_statement_version`) i do dowodu zgody
      (`client_consents.link_statement_version`, wyzwalacz sprawdza zgodność
      z wierszem zdjęcia). Zmiana treści = nowa wersja; test
      `__tests__/lib/visit-photo-staff-statements.test.ts` przypina treść do
      wersji skrótem.
- [x] **Z2 (Ryan, rec. #785): ślad na 365 dni bez możliwości skrócenia.**
      Wybrana alternatywa z tabelą (migracja 0041): `visit_photo_audit_events`
      w bazie, wpis w tej samej transakcji co operacja (błąd zapisu śladu =
      błąd operacji); wyjątek: wpis `consent_link_issued` powstaje po
      wysłaniu e-maila, we własnej transakcji. Rola aplikacji (ścieżki salonu) tylko dopisuje: nie zmienia, nie usuwa i nie skraca śladu. UPDATE odrzucony dla każdej roli. DELETE wpisu młodszego niż 365 dni odrzucony dla każdej roli. Czas wpisu dla roli aplikacji = czas transakcji. Właściciel tabel (login myhelper_svc, którym dziś łączy się także proces aplikacji, w tym pula systemowa i migracje) może wstawić wpis z czasem źródła, wyłączyć wyzwalacz, wyczyścić albo usunąć tabelę. Ścieżki salonu (rola myhelper_app) nie mogą tego zrobić. Ta możliwość zostaje do rozdzielenia loginu aplikacji od właściciela tabel (plan z PR #623). Każde jej użycie poza odtwarzaniem kopii to decyzja Ethana albo Darka. Rola aplikacji ma tylko
      SELECT i INSERT. Salon nie ma żadnej drogi skrócenia: tabela zostaje
      przy usunięciu salonu i przy czyszczeniu danych testowych. Starsze wpisy
      usuwa codzienny cron `/api/cron/cleanup-expired-auth`
      (`deletedVisitPhotoAudit` w odpowiedzi). Cron przed usuwaniem sprawdza,
      że wyzwalacz `visit_photo_audit_events_guard` istnieje i jest włączony;
      jeśli nie, retencja śladu nic nie usuwa, cron zwraca 500 dla tej części
      i loguje kod `VISIT_PHOTO_AUDIT_GUARD_OFF`. Zostaje: pierwszy wpis
      `created` po włączeniu flagi odczytać z tabeli i zapisać tutaj.
      Wcześniejszy opis (zasobnik logów z blokadą retencji):
      Do zasobnika z retencją 365 dni trafia też `visit_photo.created` (niesie
      oświadczenie), a retencja zasobnika jest zablokowana (blokada retencji
      w Cloud Logging; dziś `infra/gcp/logging.sh` tworzy zasobnik bez blokady).
      Przy alternatywie z tabelą: rola aplikacji bez UPDATE i DELETE, usuwanie
      po 12 miesiącach tylko w cronie. Pierwszy wpis `visit_photo.created` po
      włączeniu flagi odczytać z zasobnika audytu i zapisać tutaj. Uzasadnienie
      12 miesięcy: zdjęcie bez zgody żyje 30 dni, a dla zdjęć ze zgodą dowodem
      na dłużej jest rejestr zgód (3 lata). Dopisać to przy A2-5.
- [ ] **Z3 (Ryan, rec. #785): informacja dla klientki przy zrobieniu zdjęcia
      (art. 13).** Obowiązek wiąże się z chwilą zrobienia zdjęcia w salonie,
      a strona `/zdjecie` jest drugą warstwą. Regulamin i umowa powierzenia
      (A2-1, R2) mówią, że salon informuje klientkę przy robieniu zdjęcia: kto
      jest administratorem, w jakim celu, że bez jej zgody zdjęcie zniknie po
      30 dniach i że dostanie link z pytaniem. Treść oświadczenia o podstawie
      obejmuje też poinformowanie; nowa treść oznacza nową wersję (Z1).
- [ ] **Zasobnik.** Kroki 1–5 wyżej wykonane, `GCS_VISIT_PHOTOS_BUCKET`
      ustawione, anonimowy odczyt daje 403.

### Włączenie i wyłączenie

Włączenie po spełnieniu listy (wdrożenie robi sesja główna):

```sh
gh variable set VISIT_PHOTOS_ENABLED --env production-gcp --repo Danolog/My_Helper_2 --body on
```

Działa od następnego wdrożenia. Tylko dokładnie `on` włącza funkcję.
Wyłączenie: `gh variable delete VISIT_PHOTOS_ENABLED --env production-gcp --repo Danolog/My_Helper_2`
i wdrożenie. Zapisane zdjęcia zostają do usunięcia przez salon albo retencję.
