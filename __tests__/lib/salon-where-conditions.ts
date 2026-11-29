/**
 * Odczyt warunku salonu z WHERE w testach z atrapami `eq`/`and`.
 *
 * Prawdziwe `eq`/`and` dają obiekty SQL, z których trudno odczytać kolumnę
 * i wartość. Plik testu podmienia je na atrapy zwracające drzewo węzłów,
 * a `salonEqualities` spłaszcza je do listy par „tabela.kolumna = wartość”
 * (nazwy z bazy, np. `clients.salon_id`), więc test rozróżnia
 * `eq(clients.salonId, salonId)` od `eq(clients.id, salonId)` i od braku
 * warunku. Pozostałe warunki (`gte`, `sql`) zostają prawdziwe i są pomijane.
 *
 * Atrapy w pliku testu (w fabryce, bez importu tego pliku — ten plik sam
 * importuje drizzle-orm):
 *   vi.mock("drizzle-orm", async (importActual) => ({
 *     ...(await importActual<typeof import("drizzle-orm")>()),
 *     eq: (column: unknown, value: unknown) => ({ op: "eq", column, value }),
 *     and: (...conditions: unknown[]) => ({ op: "and", conditions }),
 *   }));
 */
import { getTableName, type Column, type Table } from "drizzle-orm";
import { expect } from "vitest";

/** Węzeł atrapy `eq(column, value)`. */
interface EqNode {
  readonly op: "eq";
  readonly column: unknown;
  readonly value: unknown;
}

/** Węzeł atrapy `and(...conditions)`. */
interface AndNode {
  readonly op: "and";
  readonly conditions: readonly unknown[];
}

export interface Equality {
  /** `tabela.kolumna` z nazw w bazie, np. `clients.salon_id`. */
  readonly column: string;
  readonly value: unknown;
}

function isNode(x: unknown): x is EqNode | AndNode {
  return typeof x === "object" && x !== null && "op" in x;
}

/** Nazwa `tabela.kolumna` dla kolumny drizzle; inna wartość jako tekst. */
export function columnName(column: unknown): string {
  const c = column as Partial<Column> | null;
  if (c && typeof c.name === "string" && c.table) {
    return `${getTableName(c.table as Table)}.${c.name}`;
  }
  return String(column);
}

/**
 * Wszystkie równości z warunku WHERE (także zagnieżdżone w `and`).
 * Brak warunku (`undefined`) daje pustą listę.
 */
export function salonEqualities(where: unknown): Equality[] {
  if (!isNode(where)) return [];
  if (where.op === "and") return where.conditions.flatMap(salonEqualities);
  return [{ column: columnName(where.column), value: where.value }];
}

/**
 * WHERE zapytania ma dokładnie jedną równość na kolumnie salonu
 * (`salonColumn`, np. `clients.salon_id`) i jest nią salonId wołającego.
 * Czerwone, gdy: warunku brak, kolumna salonu porównana z innym salonem albo
 * salonId wołającego porównany z inną kolumną (np. `clients.id`).
 */
export function expectSalonCondition(
  where: unknown,
  salonColumn: string,
  salonId: string,
): void {
  const relevant = salonEqualities(where).filter(
    (e) => e.column === salonColumn || e.value === salonId,
  );
  expect(relevant).toEqual([{ column: salonColumn, value: salonId }]);
}
