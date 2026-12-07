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
