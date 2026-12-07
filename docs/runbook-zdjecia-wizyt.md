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
  wyłączenie funkcji nie może zostawić wizerunku.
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
  bajtów. Trzy osobne zakresy: karta (zdjęcie zostaje w karcie, najdłużej
  30 dni), media społecznościowe salonu, galeria salonu w MyHelper. Zgody
  udziela tylko klientka jednorazowym linkiem (`/zdjecie/<token>`, strona
  w A4, link ważny 14 dni, w bazie tylko skrót tokenu); personel zapisuje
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
    wyłącznie kopie z wpisów galerii). Sprzątnąć w ciągu 7 dni od wpisu: ślad
    w logu żyje 30 dni, dopóki punkt „A2-5, trwałość śladu” nie jest zrobiony.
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
      Zostaje otwarty jeden warunek, blokujący A5: `DELETE /api/gallery/[id]`
      wpisu ze zdjęciem wizyty (`visit_photo_id`) usuwa kopię publiczną (ta
      sama funkcja co repozytorium zdjęć, w transakcji przed usunięciem wpisu,
      polityka `"orphan"` ze śladem) — dziś kasuje tylko pliki z `gallery/`,
      więc kopia z `zdjecia-wizyt/` zostałaby publiczna bez wpisu, przez
      który ją znajduje wycofanie zgody (warunek Leo/Z3 recenzji #780). Dziś
      nic nie tworzy wpisów powiązanych (zrobi to A5).
- [ ] **A3, przegląd treści zgód.** Ryan czyta treści v1
      (`PHOTO_CONSENT_VERSION` w `src/lib/consents/texts.ts`) i wpisuje je do
      dokumentu treści zgód; zmiana tekstu = nowy numer wersji.
- [ ] **A4, strona zdjęcia.** `/zdjecie/<token>`: wyjście systemowe tokenu
      na salon (tylko odczyt, jak `resolveConsentConfirmToken`), potem
      `decidePhotoConsentByToken` i `withdrawPhotoConsent` przez `forSalon`;
      wysyłka linku do klientki tylko na kontakt z karty.
- [ ] **A4, dodawanie zdjęć w panelu.** Jeśli podpis AI wysyła do modelu samo
      zdjęcie, wykaz podprocesorów, polityka i umowa powierzenia muszą to
      wymienić przed włączeniem (R3).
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
