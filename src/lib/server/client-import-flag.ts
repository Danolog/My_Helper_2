import { hostingPlatform } from "@/lib/hosting";

type FlagEnv = Readonly<Record<string, string | undefined>>;

/**
 * Czy ekran importu listy klientek („Przeprowadzka salonu”, spec 2026-12-04)
 * jest dostępny. Moduł TYLKO serwerowy: czyta zmienne środowiska serwera, więc
 * nie wolno go importować w komponencie `"use client"` (pilnuje
 * `__tests__/lint/client-import-e2e-switch-guard.test.ts`). Interfejs dostaje
 * gotową wartość z layoutu panelu (`src/app/dashboard/layout.tsx`) przez
 * `ClientImportFlagProvider`.
 *
 * Na każdym hostingu (Vercel, Cloud Run) zwraca false. Jedyny wyjątek to
 * przełącznik `CLIENT_IMPORT_E2E=1` honorowany WYŁĄCZNIE poza hostingiem
 * (`hostingPlatform(env) === null`): serwer E2E w CI (`pnpm start`, kroki E2E
 * w `quality-gate.yml`) i lokalny dev. Ustawienie zmiennej na Cloud Run albo
 * Vercelu nic nie zmienia (decyzja Ethana 2026-12-04, wariant C). Tylko dokładnie
 * `"1"`; NODE_ENV nie jest kryterium (w CI też `production`).
 *
 * Włączenie na produkcji to osobny PR zmieniający ten warunek w kodzie — po
 * zielonym E2E importu, decyzji z sekcji 16 specu i zgodzie właściciela
 * produktu; wdrożenie wyłącznie przez `deploy-cloud-run.yml`. Nie przez zmienną.
 *
 * Flagę czytają też trasy importu (`POST /api/clients/import`,
 * `GET /api/clients/import/keys`, `GET /api/clients/imports`,
 * `DELETE /api/clients/imports/[id]`) przez `clientImportDisabledResponse()`
 * z `src/lib/server/frozen-guard.ts`: przy false odpowiadają 404
 * `MODULE_DISABLED`, zanim sprawdzą sesję. Po włączeniu dalej sprawdzają rolę,
 * tryb tylko do odczytu i umowę powierzenia.
 */
export function isClientImportEnabled(env: FlagEnv = process.env): boolean {
  return env.CLIENT_IMPORT_E2E === "1" && hostingPlatform(env) === null;
}
