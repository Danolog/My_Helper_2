#!/usr/bin/env bash
# Seed salonu demo na produkcji przez Cloud Run Job `myhelper-seed-demo`
# (procedura: docs/runbook-salon-demo.md). Wzorzec jak
# run-migrate.sh. NIE URUCHAMIAĆ ręcznie bez runbooka: pierwsze uruchomienie
# wymaga zgody właściciela (zapis danych na prod), odświeżenia — wpisu w kolejce.
#
# Kolejność: (1) kopia zapasowa na żądanie Cloud SQL,
#            (2) aktualizacja Joba do obrazu `seed-demo` z tego commita,
#            (3) wykonanie z --wait; kod ≠ 0 → workflow czerwony. Job sam
#                wycofuje zapis (ROLLBACK), gdy zmieniłby cokolwiek poza demo.
#
# Wymagane: PROJECT_ID, REGION, SQL_INSTANCE, SEED_DEMO_IMAGE, RUNTIME_SA,
#           DEMO_OWNER_EMAIL (adres konta demo z vars; tylko example.com,
#           domena EMAIL_FROM albo domena z COMPANY_EMAIL_DOMAINS w
#           scripts/seed-demo-prod-guard.ts — sprawdza to sam Job).
# Opcjonalne: EMAIL_FROM (adres nadawcy), VPC_NETWORK + VPC_SUBNET (jak
#           run-deploy.sh), JOB (domyślnie myhelper-seed-demo).
# Adres bazy i hasło konta demo: tylko z Secret Manager (postgres-url,
# demo-owner-password), nigdy z argumentu ani z env workflow.
set -euo pipefail

missing=()
for v in PROJECT_ID REGION SQL_INSTANCE SEED_DEMO_IMAGE RUNTIME_SA DEMO_OWNER_EMAIL; do
  if [[ -z "${!v:-}" ]]; then missing+=("$v"); fi
done
if [[ ${#missing[@]} -gt 0 ]]; then
  echo "error: missing required env: ${missing[*]}" >&2
  exit 2
fi

JOB="${JOB:-myhelper-seed-demo}"
GC=(gcloud --project="$PROJECT_ID" --quiet)
# Gniazdo /cloudsql/… (K-1): Job odmawia każdego innego połączenia.
CLOUDSQL_INSTANCE="${PROJECT_ID}:${REGION}:${SQL_INSTANCE}"

network=()
if [[ -n "${VPC_NETWORK:-}" || -n "${VPC_SUBNET:-}" ]]; then
  if [[ -z "${VPC_NETWORK:-}" || -z "${VPC_SUBNET:-}" ]]; then
    echo "error: VPC_NETWORK and VPC_SUBNET must be set together" >&2
    exit 2
  fi
  network=(--network="$VPC_NETWORK" --subnet="$VPC_SUBNET" --vpc-egress=private-ranges-only)
fi

# Zmienne Joba przez plik (wartości w JSON, który jest poprawnym YAML): EMAIL_FROM
# bywa w postaci „Nazwa <adres>”, a --set-env-vars dzieli po przecinkach.
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
node -e '
const fs = require("fs");
const vars = {
  SEED_DEMO_TARGET: "production",
  SEED_DEMO_OWNER_EMAIL: process.env.DEMO_OWNER_EMAIL,
  EMAIL_FROM: process.env.EMAIL_FROM || "",
};
fs.writeFileSync(process.argv[1], Object.entries(vars).map(([k, v]) => k + ": " + JSON.stringify(v)).join("\n") + "\n");
' "$workdir/seed-env.yaml"

echo "backup: on-demand Cloud SQL backup before demo seed"
"${GC[@]}" sql backups create --instance="$SQL_INSTANCE" --description="pre-seed-demo ${SEED_DEMO_IMAGE##*:}"

"${GC[@]}" run jobs deploy "$JOB" \
  --region="$REGION" \
  --image="$SEED_DEMO_IMAGE" \
  --service-account="$RUNTIME_SA" \
  --tasks=1 \
  --max-retries=0 \
  --task-timeout=900s \
  --set-secrets="DEMO_OWNER_PASSWORD=demo-owner-password:latest,POSTGRES_URL=postgres-url:latest" \
  --env-vars-file="$workdir/seed-env.yaml" \
  --set-cloudsql-instances="$CLOUDSQL_INSTANCE" \
  ${network[@]+"${network[@]}"}

"${GC[@]}" run jobs execute "$JOB" --region="$REGION" --wait
echo "seed-demo: done"
