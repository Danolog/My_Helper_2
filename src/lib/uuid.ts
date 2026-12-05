/**
 * Sprawdzenie formatu UUID (schemat zod) bez innych zależności, więc moduł
 * może trafić do pakietu przeglądarki. `@/lib/api-validation` reeksportuje
 * tę funkcję; kod kliencki importuje ją stąd, bo tamten moduł ciągnie
 * zależności serwerowe (np. obsługę plików).
 */
import { z } from "zod";

/**
 * Validate a UUID string param. Returns true if valid.
 */
export function isValidUuid(value: string): boolean {
  return z.string().uuid().safeParse(value).success;
}
