"use client";

import { createContext, useContext } from "react";

/**
 * Flaga importu listy klientek w interfejsie. Wartość liczy serwer
 * (`isClientImportEnabled()` z `src/lib/server/client-import-flag.ts`)
 * w layoutcie panelu i podaje ją tutaj — do przeglądarki trafia tylko
 * true/false, nigdy odczyt zmiennej środowiska.
 *
 * Domyślnie false: render bez providera (testy, strony poza panelem) nie
 * pokazuje importu.
 */
const ClientImportFlagContext = createContext<boolean>(false);

export function ClientImportFlagProvider({
  enabled,
  children,
}: {
  enabled: boolean;
  children: React.ReactNode;
}) {
  return <ClientImportFlagContext.Provider value={enabled}>{children}</ClientImportFlagContext.Provider>;
}

export function useClientImportEnabled(): boolean {
  return useContext(ClientImportFlagContext);
}
