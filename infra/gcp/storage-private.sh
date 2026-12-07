#!/usr/bin/env bash
# Prywatny zasobnik zdjęć wizyt (autopilot A1). Procedura i sprawdzenie:
# docs/runbook-zdjecia-wizyt.md.
#
# KTO URUCHAMIA: właściciel (Darek) z własnego terminala, po recenzji.
# Agenci nie wykonują tego skryptu na projekcie.
#
# DOMYŚLNIE --dry-run: skrypt NICZEGO nie wykonuje, ani odczytu, ani zmiany.
# Wypisuje tylko polecenia: `? …` dla odczytu stanu, `+ …` dla zmiany.
# Dopiero `--apply` wykonuje odczyty stanu i zmiany.
#
# Zakres (w tej kolejności):
#   (1) zasobnik w europe-central2 (region aplikacji), klasa STANDARD;
#       istniejący zasobnik w innym regionie → stop (kod 2) przed jakąkolwiek
#       zmianą (regionu nie da się zmienić, a zdjęcia mają leżeć w regionie
#       aplikacji);
#   (2) ustawienia wymuszane przy każdym przebiegu (także po zmianie w konsoli):
#       - uniform bucket-level access (bez ACL na obiektach),
#       - public access prevention = enforced (allUsers i allAuthenticatedUsers
#         nie mogą dostać dostępu, nawet przez pomyłkę),
#       - wersjonowanie wyłączone, soft delete wyłączony: usunięte zdjęcie
#         (np. po wycofaniu zgody) znika od razu, bez kopii do odzyskania,
#       - cykl życia: usunięcie obiektu po RETENTION_DAYS dniach od zapisu;
#   (3) wiązanie IAM na zasobniku: konto usługi Cloud Run,
#       roles/storage.objectUser (zapis, odczyt, usuwanie obiektów; bez zmiany
#       ustawień zasobnika). Skrypt tylko DODAJE to wiązanie i nie usuwa innych
#       wiązań zasobnika (np. dodanych w konsoli). Dostęp nadany na poziomie
#       projektu (właściciele, edytorzy, role storage na projekcie) dziedziczy
#       się na zasobnik. Skrypt gwarantuje brak dostępu publicznego (public
#       access prevention + brak allUsers/allAuthenticatedUsers), a po zapisie
#       wypisuje polityki zasobnika do przejrzenia;
#   (4) sprawdzenie po zapisie (tylko --apply): public access prevention =
#       enforced, uniform access włączony, w polityce IAM brak allUsers
#       i allAuthenticatedUsers; inaczej stop (kod 2).
#
# Retencja 30 dni: zasobnik trzyma tylko oryginały czekające na zgodę klientki
# i na publikację. Prośba o zgodę z jednym przypomnieniem i czas na
# publikację mieszczą się w 30 dniach; zdjęcie (wizerunek) bez zgody nie
# powinno leżeć dłużej. Kod traktuje brak obiektu jak wygaśnięcie
# (readPrivate → null). Zdjęcie ze zgodą na galerię trafia do publicznego
# zasobnika osobnym krokiem (A2+), więc retencja go nie dotyczy.
#
# Bez usuwania zasobnika, bez blokady retencji, bez kluczy kont usług.
#
# Użycie:
#   infra/gcp/storage-private.sh --project=ID --bucket=NAZWA --runtime-sa=EMAIL [--region=europe-central2] [--apply]
#
# Strażnik: __tests__/lib/storage-private-config.test.ts.
set -euo pipefail
umask 077
# Bez logu plikowego gcloud (rozwinięte flagi i wyjście poleceń).
export CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1

APPLY=0
PROJECT_ID="" REGION="" BUCKET="" RUNTIME_SA=""
# Katalog tymczasowy z plikiem cyklu życia. Globalny, bo pułapka EXIT działa
# poza funkcją.
LC_TMP=""

# Jedyny dopuszczony region (lokalizacja zdjęć = lokalizacja aplikacji).
ALLOWED_REGION="europe-central2"
RETENTION_DAYS=30
OBJECT_ROLE="roles/storage.objectUser"

die() { echo "error: $*" >&2; exit 2; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --dry-run) APPLY=0 ;;
    --project=*) PROJECT_ID="${1#*=}" ;;
    --region=*) REGION="${1#*=}" ;;
    --bucket=*) BUCKET="${1#*=}" ;;
    --runtime-sa=*) RUNTIME_SA="${1#*=}" ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done

# --- walidacja przed pierwszym wywołaniem gcloud -----------------------------
[[ -n "$PROJECT_ID" ]] || die "missing required --project"
[[ "$PROJECT_ID" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || die "invalid --project"
REGION="${REGION:-$ALLOWED_REGION}"
[[ "$REGION" == "$ALLOWED_REGION" ]] || die "--region must be $ALLOWED_REGION"
[[ "$BUCKET" =~ ^[a-z0-9][a-z0-9_-]{1,61}[a-z0-9]$ ]] || die "missing or invalid --bucket"
[[ "$RUNTIME_SA" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$ ]] \
  || die "missing or invalid --runtime-sa (service account e-mail)"

GC=(gcloud --project="$PROJECT_ID" --quiet)

# Zmiana: wypisz; wykonaj tylko przy --apply.
run() {
  echo "+ gcloud --project=$PROJECT_ID --quiet $*"
  if [[ "$APPLY" == 1 ]]; then "${GC[@]}" "$@"; fi
}

# Odczyt stanu (kod wyjścia describe). Dry-run: „nie sprawdzono” = brak.
exists() {
  echo "? gcloud --project=$PROJECT_ID --quiet $*"
  if [[ "$APPLY" != 1 ]]; then
    echo "  state: not checked (dry-run)"
    return 1
  fi
  if "${GC[@]}" "$@" >/dev/null 2>&1; then
    echo "  state: exists"
    return 0
  fi
  echo "  state: missing"
  return 1
}

# Odczyt z treścią. Kod ≠ 0 to błąd odczytu — stop.
LOOKUP=""
lookup() {
  echo "? gcloud --project=$PROJECT_ID --quiet $*"
  LOOKUP=""
  if [[ "$APPLY" != 1 ]]; then
    echo "  state: not checked (dry-run)"
    return 0
  fi
  LOOKUP="$("${GC[@]}" "$@" 2>/dev/null)" || die "cannot read: $* — stopped"
}

cleanup() { [[ -n "$LC_TMP" ]] && rm -rf "$LC_TMP"; return 0; }
trap cleanup EXIT

LC_TMP="$(mktemp -d)"
LIFECYCLE_FILE="$LC_TMP/lifecycle.json"
printf '{"rule":[{"action":{"type":"Delete"},"condition":{"age":%d}}]}\n' "$RETENTION_DAYS" > "$LIFECYCLE_FILE"

if [[ "$APPLY" == 1 ]]; then
  echo "mode: APPLY (project=$PROJECT_ID region=$REGION bucket=$BUCKET)"
else
  echo "mode: DRY-RUN (nothing is read or changed; add --apply)"
fi
echo "lifecycle: $(cat "$LIFECYCLE_FILE")"

# (1) zasobnik. Istniejący: region sprawdzany PRZED jakąkolwiek zmianą.
if exists storage buckets describe "gs://$BUCKET"; then
  lookup storage buckets describe "gs://$BUCKET" --format="value(location)"
  existing_region="$(printf '%s' "$LOOKUP" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  [[ "$existing_region" == "$ALLOWED_REGION" ]] \
    || die "existing bucket gs://$BUCKET is in '$existing_region', expected $ALLOWED_REGION — nothing was changed; use another --bucket name"
  echo "  check: existing bucket is in $ALLOWED_REGION"
else
  run storage buckets create "gs://$BUCKET" --location="$REGION" \
    --default-storage-class=STANDARD --uniform-bucket-level-access \
    --public-access-prevention --soft-delete-duration=0 \
    --lifecycle-file="$LIFECYCLE_FILE"
fi

# (2) ustawienia wymuszane przy każdym przebiegu
run storage buckets update "gs://$BUCKET" --uniform-bucket-level-access \
  --public-access-prevention --no-versioning --clear-soft-delete \
  --lifecycle-file="$LIFECYCLE_FILE"

# (3) dodanie wiązania konta usługi Cloud Run (innych wiązań nie usuwa)
run storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$RUNTIME_SA" --role="$OBJECT_ROLE"

# (4) sprawdzenie po zapisie
lookup storage buckets describe "gs://$BUCKET" --format="value(public_access_prevention,uniform_bucket_level_access)"
if [[ "$APPLY" == 1 ]]; then
  state="$(printf '%s' "$LOOKUP" | tr '[:upper:]' '[:lower:]' | tr -s '[:space:]' ' ' | sed 's/ *$//')"
  [[ "$state" == "enforced true" ]] || die "bucket settings not as expected (public_access_prevention, uniform_bucket_level_access): $state"
  echo "  check: public access prevention enforced, uniform access on"
fi
lookup storage buckets get-iam-policy "gs://$BUCKET" --format=json
if [[ "$APPLY" == 1 ]]; then
  if printf '%s' "$LOOKUP" | grep -Eq '"(allUsers|allAuthenticatedUsers)"'; then
    die "IAM policy of gs://$BUCKET grants allUsers/allAuthenticatedUsers — remove it in the console and run again"
  fi
  echo "  check: no allUsers/allAuthenticatedUsers in IAM policy"
  echo "  info: bucket-level bindings (review; the script removes none, project-level access is inherited):"
  printf '%s\n' "$LOOKUP" | tr -d '\n' | sed 's/  */ /g'
  echo
fi

echo "done"
