#!/usr/bin/env bash
# Czy zmiana to wyłącznie dokumentacja? Czyta listę zmienionych plików (jeden
# na linię) ze stdin i wypisuje "true" albo "false".
#
# Używa go job "changes" w .github/workflows/quality-gate.yml: PR tylko
# z dokumentacją nie uruchamia E2E Smoke (w nim test:pg i build), bo żaden
# z tych kroków nie czyta plików .md. Unit Tests biegną zawsze — część testów
# czyta pliki docs/.
#
# Dokumentacja = docs/** albo *.md poza katalogami z kodem i treścią serwowaną
# (src, public, tests, __tests__, scripts, infra, drizzle) — tam .md może
# trafić do aplikacji albo testów E2E. Pusta lista = "false" (w razie
# wątpliwości pełna bramka).
set -euo pipefail

seen=0
while IFS= read -r path || [ -n "$path" ]; do
  [ -z "$path" ] && continue
  seen=1
  case "$path" in
    src/* | public/* | tests/* | __tests__/* | scripts/* | infra/* | drizzle/*)
      echo false
      exit 0
      ;;
    docs/* | *.md)
      ;;
    *)
      echo false
      exit 0
      ;;
  esac
done

if [ "$seen" -eq 1 ]; then
  echo true
else
  echo false
fi
