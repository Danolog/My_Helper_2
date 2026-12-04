// @vitest-environment node
/**
 * Strażnik listy powiązań kart przy cofnięciu importu (spec „Przeprowadzka”,
 * sekcja 13; E-6): `CLIENT_REFERENCES` w `src/lib/server/client-import-revert.ts`
 * to DOKŁADNIE kolumny schematu z kluczem obcym do `clients.id`, a zapytanie
 * cofnięcia (`revertableCardsWhere`) sprawdza każdą z nich.
 *
 * Powód: część kluczy ma `ON DELETE SET NULL` (wizyty, faktury), więc karta
 * z powiązaniem usunięta przez cofnięcie zostawiłaby osierocone dane. Nowa
 * tabela z kluczem do `clients` bez wpisu w liście czerwieni ten test —
 * dopisz ją do `CLIENT_REFERENCES` (karta z takim wierszem zostaje).
 * Lista nie jest przepisana ręcznie w teście: wyznacza ją schemat.
 */
import { getTableName, isTable } from "drizzle-orm";
import { PgDialect, getTableConfig, pgTable, uuid, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/lib/schema";
import { CLIENT_REFERENCES, revertableCardsWhere } from "@/lib/server/client-import-revert";

const tables = Object.values(schema)
  .filter((value) => isTable(value))
  .map((table) => table as PgTable);

/** `tabela.kolumna` każdej kolumny z kluczem obcym do `clients` (także wielokolumnowym). */
function clientForeignKeyColumns(from: readonly PgTable[]): string[] {
  return from
    .flatMap((table) => {
      const config = getTableConfig(table);
      return config.foreignKeys
        .filter((fk) => getTableName(fk.reference().foreignTable) === "clients")
        .flatMap((fk) => fk.reference().columns.map((column) => `${config.name}.${column.name}`));
    })
    .sort();
}

const listed = CLIENT_REFERENCES.map(({ table, column }) => `${getTableName(table)}.${column.name}`).sort();

describe("cofnięcie importu: lista tabel z kluczem obcym do clients", () => {
  it("CLIENT_REFERENCES = kolumny schematu z kluczem obcym do clients (bez braków i bez nadmiaru)", () => {
    const fromSchema = clientForeignKeyColumns(tables);
    expect(fromSchema.length).toBeGreaterThanOrEqual(8);
    expect(
      listed,
      "nowa tabela z kluczem obcym do clients: dopisz ją do CLIENT_REFERENCES w src/lib/server/client-import-revert.ts"
    ).toEqual(fromSchema);
  });

  it("każda pozycja listy: kolumna należy do swojej tabeli, bez powtórzeń", () => {
    for (const { table, column } of CLIENT_REFERENCES) {
      expect(getTableName(column.table)).toBe(getTableName(table));
    }
    expect(new Set(listed).size).toBe(listed.length);
  });

  it("kolumna client_id bez klucza obcego nie istnieje (inaczej cofnięcie by jej nie widziało)", () => {
    const withFk = new Set(clientForeignKeyColumns(tables));
    const loose = tables.flatMap((table) => {
      const config = getTableConfig(table);
      return config.columns
        .filter((column) => column.name === "client_id" && !withFk.has(`${config.name}.${column.name}`))
        .map((column) => `${config.name}.${column.name}`);
    });
    expect(loose).toEqual([]);
  });

  it("zapytanie cofnięcia sprawdza każdą kolumnę z listy, zgodę na dane o zdrowiu i blokadę", () => {
    const query = new PgDialect().sqlToQuery(
      revertableCardsWhere("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222")
    );
    for (const { table, column } of CLIENT_REFERENCES) {
      const name = getTableName(table);
      expect(query.sql).toContain(`not exists (select 1 from "${name}" where "${name}"."${column.name}" = "clients"."id")`);
    }
    expect(query.sql).toContain('"clients"."import_id" = ');
    expect(query.sql).toContain('"clients"."salon_id" = ');
    expect(query.sql).toContain('"clients"."health_data_consent_at" is null');
    expect(query.sql).toContain('"clients"."blocked_at" is null');
    expect(query.params).toEqual(["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"]);
  });

  it("kontrola: nowa tabela z kluczem do clients spoza listy jest wykrywana", () => {
    const visitPhotos = pgTable("visit_photos_fixture", {
      id: uuid("id").primaryKey(),
      clientId: uuid("client_id").references(() => schema.clients.id, { onDelete: "set null" }),
    });
    const fromSchema = clientForeignKeyColumns([...tables, visitPhotos]);
    expect(fromSchema).toContain("visit_photos_fixture.client_id");
    expect(listed).not.toEqual(fromSchema);
  });
});
