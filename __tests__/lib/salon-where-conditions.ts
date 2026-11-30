/**
 * Odczyt warunku salonu z WHERE w testach z atrapami `eq`/`and`.
 *
 * Prawdziwe `eq`/`and` dają obiekty SQL, z których trudno odczytać kolumnę
 * i wartość. Plik testu podmienia je na atrapy zwracające drzewo węzłów,
 * a `salonEqualities` spłaszcza je do listy par „tabela.kolumna = wartość”
 * (nazwy z bazy, np. `clients.salon_id`), więc test rozróżnia
 * `eq(clients.salonId, salonId)` od `eq(clients.id, salonId)` i od braku
 * warunku.
 *
 * Pozostałe warunki (`gte`, `sql`, `or`) zostają prawdziwe i helper nie umie
 * ocenić ich treści: surowy fragment `sql` z `... OR true` obok poprawnej równości salonu
 * unieważnia cały warunek. Dlatego `expectSalonCondition` renderuje każdy
 * taki fragment do tekstu SQL i przepuszcza tylko te, które test jawnie
 * wymienił w `allowedFragments` (dokładny tekst, nie podciąg). Każdy inny
 * fragment — także nieczytelny — daje czerwony test.
 *
 * Atrapy w pliku testu (w fabryce, bez importu tego pliku — ten plik sam
 * importuje drizzle-orm):
 *   vi.mock("drizzle-orm", async (importActual) => ({
 *     ...(await importActual<typeof import("drizzle-orm")>()),
 *     eq: (column: unknown, value: unknown) => ({ op: "eq", column, value }),
 *     and: (...conditions: unknown[]) => ({ op: "and", conditions }),
 *   }));
 */
import { Column, getTableName, is, sql, SQL, type Table } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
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

export interface SalonConditionOptions {
  /**
   * Teksty SQL fragmentów spoza atrap, które mogą stać obok równości salonu,
   * dokładnie tak, jak renderuje je `fragmentText`, np.
   * `"appointments"."start_time" >= $1` (wartości jako `$n`).
   */
  readonly allowedFragments?: readonly string[];
}

/** Tekst zamiast SQL fragmentu, którego nie da się wyrenderować. */
export const UNREADABLE_FRAGMENT = "<nieczytelny fragment>";

const dialect = new PgDialect();

function isEq(x: unknown): x is EqNode {
  return typeof x === "object" && x !== null && (x as { op?: unknown }).op === "eq";
}

function isAnd(x: unknown): x is AndNode {
  return (
    typeof x === "object" &&
    x !== null &&
    (x as { op?: unknown }).op === "and" &&
    Array.isArray((x as { conditions?: unknown }).conditions)
  );
}

/** Wartość, którą `eq` wstawi jako parametr: prymityw, `null` albo data. */
function isParamValue(value: unknown): boolean {
  return (
    value === null ||
    value instanceof Date ||
    (typeof value !== "object" && typeof value !== "function")
  );
}

/**
 * Równość z atrapy jako fragment do sprawdzenia, gdy nie jest zwykłym
 * „kolumna = wartość”: prawdziwe `eq` wstawia SQL z obu stron bez nawiasów,
 * więc `eq(clients.email, sql`'x' OR true`)` w bazie unieważnia warunek
 * salonu. Kolumnę i SQL renderujemy tak jak `eq` (`lewa = prawa`), żeby
 * test mógł jawnie dopuścić dokładny tekst; inne obiekty zostają węzłem,
 * którego `fragmentText` nie wyrenderuje (nieczytelny = czerwony).
 */
function eqAsFragment(node: EqNode): unknown[] {
  const { column, value } = node;
  if (is(column, Column) && (isParamValue(value) || is(value, Column))) return [];
  const sideOk = (x: unknown) => is(x, Column) || is(x, SQL);
  if (sideOk(column) && (sideOk(value) || isParamValue(value))) {
    return [sql`${column} = ${value}`];
  }
  return [node];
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
 * Brak warunku (`undefined`) daje pustą listę. Fragmenty spoza atrap
 * pomija — sprawdza je `unevaluatedFragments`.
 */
export function salonEqualities(where: unknown): Equality[] {
  if (isAnd(where)) return where.conditions.flatMap(salonEqualities);
  if (isEq(where)) return [{ column: columnName(where.column), value: where.value }];
  return [];
}

/**
 * Części WHERE, których treści helper nie ocenia: wszystko poza atrapami
 * `eq`/`and` (prawdziwe `sql`, `gte`, `or`, nieznane węzły) oraz atrapy
 * `eq` z SQL albo obiektem spoza kolumn drizzle po którejś stronie.
 * `undefined` w `and` pomija, tak jak prawdziwe `and`.
 */
export function unevaluatedFragments(where: unknown): unknown[] {
  if (where === undefined) return [];
  if (isAnd(where)) return where.conditions.flatMap(unevaluatedFragments);
  if (isEq(where)) return eqAsFragment(where);
  return [where];
}

/**
 * Tekst SQL fragmentu z wartościami jako `$n`. Fragment, którego nie da się
 * wyrenderować jako SQL, daje `UNREADABLE_FRAGMENT` — taki fragment nigdy nie
 * jest dozwolony, bo jego treści nie widać.
 */
export function fragmentText(fragment: unknown): string {
  if (!is(fragment, SQL)) return UNREADABLE_FRAGMENT;
  try {
    return dialect.sqlToQuery(fragment).sql;
  } catch {
    return UNREADABLE_FRAGMENT;
  }
}

/**
 * WHERE zapytania ma dokładnie jedną równość na kolumnie salonu
 * (`salonColumn`, np. `clients.salon_id`) i jest nią salonId wołającego,
 * a każdy inny fragment jest jawnie dozwolony w `allowedFragments`.
 * Czerwone, gdy: warunku brak, kolumna salonu porównana z innym salonem,
 * salonId wołającego porównany z inną kolumną (np. `clients.id`) albo obok
 * równości stoi fragment spoza listy (np. surowy `sql` z `... OR true`).
 */
export function expectSalonCondition(
  where: unknown,
  salonColumn: string,
  salonId: string,
  options: SalonConditionOptions = {},
): void {
  const relevant = salonEqualities(where).filter(
    (e) => e.column === salonColumn || e.value === salonId,
  );
  expect(relevant, "równość salonu w WHERE").toEqual([{ column: salonColumn, value: salonId }]);

  const allowed = new Set(options.allowedFragments ?? []);
  allowed.delete(UNREADABLE_FRAGMENT);
  const notAllowed = unevaluatedFragments(where)
    .map(fragmentText)
    .filter((text) => !allowed.has(text));
  expect(notAllowed, "fragmenty WHERE spoza allowedFragments").toEqual([]);
}
