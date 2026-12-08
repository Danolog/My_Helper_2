/**
 * Blok usunięcia danych testowych (`scripts/cleanup-test-data-sql.ts`, pliki
 * `infra/db/cleanup/*.sql`) bez bazy:
 * - każda tabela `src/lib/schema.ts` ma decyzję (usunąć albo zostawić z uzasadnieniem), a każda
 *   tabela z `salon_id`, `user_id` albo kluczem obcym do salonu lub konta jest usuwana;
 * - lista jest tą samą listą tabel co inwentarz odcisku seeda demo (`DEMO_ISOLATION_SCOPES`);
 * - tabela z `salon_id` ma warunek dokładnie „salon_id IS DISTINCT FROM salonu demo” (wyjątki
 *   tylko z dodatkowym warunkiem konta), a SQL runbooka ma te same id demo co kod;
 * - kolejność usuwania zgadza się z każdym kluczem obcym schematu (podrzędna przed nadrzędną);
 * - oba pliki ustawiają znacznik transakcji zaraz po `BEGIN`, a blok `DO` bez niego odmawia
 *   jako pierwsza kontrola (zaznaczony fragment albo autocommit nie usuwa bez raportu);
 * - pliki w repo są dokładnie wynikiem generatora, a warianty różnią się tylko nagłówkiem,
 *   stałą `rehearsal`, etykietą i ostatnią instrukcją (ROLLBACK albo COMMIT).
 * Uruchomienie na Postgresie: `__tests__/pg/cleanup-test-data.pg.test.ts` (tylko CI).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableName, isTable } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/lib/schema";
import {
  CLEANUP_ORDER,
  CLEANUP_SCOPES,
  CLEANUP_SQL_FILES,
  MAX_NON_DEMO_SALONS,
  MAX_USERS_OUTSIDE_DEMO,
  REHEARSAL_SQLSTATE,
  renderCleanupSql,
  SMS_QUEUE_INSERT,
  TX_MARKER_REFUSAL,
  TX_MARKER_SETTING,
} from "../../scripts/cleanup-test-data-sql";
import { DEMO_OWNER_USER_ID, DEMO_OWNER_VERIFICATION_ID, DEMO_SALON_ID } from "../../scripts/seed-demo-constants";
import { DEMO_ISOLATION_SCOPES } from "../../scripts/seed-demo-prod-guard";

const ROOT = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const tables = Object.values(schema)
  .filter((value) => isTable(value))
  .map((table) => table as PgTable);
const configs = tables.map((table) => getTableConfig(table));

/** Krawędzie kluczy obcych schematu: tabela podrzędna → nadrzędna. */
const foreignKeys = configs.flatMap((config) =>
  config.foreignKeys.map((fk) => ({ child: config.name, parent: getTableName(fk.reference().foreignTable) })),
);

const deleted = Object.entries(CLEANUP_SCOPES)
  .filter(([, scope]) => scope.kind === "delete")
  .map(([table]) => table);
const kept = Object.entries(CLEANUP_SCOPES)
  .filter(([, scope]) => scope.kind === "keep")
  .map(([table]) => table);

/** Tabele z salon_id, które blok zostawia w całości (wyzwalacz albo kolejka u dostawcy). */
const SALON_ROWS_KEPT: readonly string[] = ["sms_provider_deletions", "visit_photo_audit_events"];

describe("zakres bloku względem schematu", () => {
  it("każda tabela schematu ma decyzję i nic poza nimi", () => {
    const names = tables.map((table) => getTableName(table)).sort();
    expect(names.length).toBeGreaterThan(40);
    expect(Object.keys(CLEANUP_SCOPES).sort()).toEqual(names);
  });

  it("ta sama lista tabel co inwentarz odcisku seeda demo (blok i Job sprawdzają tę samą bazę)", () => {
    expect(Object.keys(CLEANUP_SCOPES).sort()).toEqual(Object.keys(DEMO_ISOLATION_SCOPES).sort());
  });

  it("tabela z salon_id, user_id albo kluczem obcym do salonu lub konta jest usuwana", () => {
    const linked = configs
      .filter(
        (config) =>
          config.columns.some((column) => column.name === "salon_id" || column.name === "user_id") ||
          foreignKeys.some((fk) => fk.child === config.name && (fk.parent === "salons" || fk.parent === "user")),
      )
      .map((config) => config.name);
    expect(linked.length).toBeGreaterThan(30);
    // Wyjątki: kolejka usunięć u dostawcy SMS (blok tylko do niej dopisuje, zanim usunie salony)
    // i ślad zdjęć wizyt (365 dni bez skracania, 0041).
    for (const table of linked.filter((t) => !SALON_ROWS_KEPT.includes(t))) expect(CLEANUP_SCOPES[table]?.kind, table).toBe("delete");
    for (const table of SALON_ROWS_KEPT) expect(CLEANUP_SCOPES[table]?.kind, table).toBe("keep");
  });

  it("tabele wyłączone: jednozdaniowe uzasadnienie, bez kolumn salonu i konta, bez kluczy obcych do danych", () => {
    expect(kept.sort()).toEqual(["auth_rate_limit", "sms_provider_deletions", "subscription_plans", "visit_photo_audit_events"]);
    for (const table of kept.filter((t) => !SALON_ROWS_KEPT.includes(t))) {
      const scope = CLEANUP_SCOPES[table]!;
      const reason = scope.kind === "keep" ? scope.reason.trim() : "";
      expect(reason.length, table).toBeGreaterThanOrEqual(20);
      expect(reason, table).toMatch(/\.$/);
      const config = configs.find((c) => c.name === table)!;
      expect(config.columns.map((column) => column.name)).not.toContain("salon_id");
      expect(config.columns.map((column) => column.name)).not.toContain("user_id");
      expect(foreignKeys.filter((fk) => fk.child === table)).toEqual([]);
    }
  });

  it("tabela z salon_id: warunek dokładnie „salon_id IS DISTINCT FROM salonu demo”, wyjątki tylko z warunkiem konta", () => {
    const notDemoSalon = `t.salon_id IS DISTINCT FROM '${DEMO_SALON_ID}'::uuid`;
    const notDemoUser = (column: string) => `t.${column} IS DISTINCT FROM '${DEMO_OWNER_USER_ID}'::text`;
    // Wiersz salonu demo zapisany przez konto testowe to dane tego konta (procedura 1a).
    const exceptions: Record<string, string> = {
      legal_acceptances: `${notDemoSalon} OR ${notDemoUser("user_id")}`,
      owner_marketing_consents: `${notDemoSalon} OR ${notDemoUser("user_id")}`,
      favorite_salons: `${notDemoSalon} OR ${notDemoUser("client_user_id")}`,
    };
    const withSalonId = configs
      .filter((config) => config.columns.some((column) => column.name === "salon_id"))
      .map((config) => config.name);
    expect(withSalonId.length).toBeGreaterThan(25);
    expect(withSalonId).toEqual(expect.arrayContaining(Object.keys(exceptions)));
    for (const table of withSalonId.filter((t) => !SALON_ROWS_KEPT.includes(t))) {
      const scope = CLEANUP_SCOPES[table]!;
      expect(scope.kind === "delete" ? scope.where : scope.kind, table).toBe(exceptions[table] ?? notDemoSalon);
    }
    expect(CLEANUP_SCOPES.salons).toEqual({ kind: "delete", where: `t.id IS DISTINCT FROM '${DEMO_SALON_ID}'::uuid` });
    expect(CLEANUP_SCOPES.user).toEqual({ kind: "delete", where: `t.id IS DISTINCT FROM '${DEMO_OWNER_USER_ID}'::text` });
  });

  it("warunki są niepuste, jednoliniowe, bez średnika i znacznika $w$", () => {
    for (const table of deleted) {
      const scope = CLEANUP_SCOPES[table]!;
      const where = scope.kind === "delete" ? scope.where : "";
      expect(where.trim().length, table).toBeGreaterThan(10);
      expect(where, table).not.toMatch(/[;\n]|\$w\$/);
    }
  });
});

describe("kolejność usuwania", () => {
  it("permutacja listy tabel, tabele wyłączone na końcu", () => {
    expect([...CLEANUP_ORDER].sort()).toEqual(Object.keys(CLEANUP_SCOPES).sort());
    expect(new Set(CLEANUP_ORDER).size).toBe(CLEANUP_ORDER.length);
    expect(CLEANUP_ORDER.slice(-kept.length).sort()).toEqual([...kept].sort());
  });

  it("tabela podrzędna przed nadrzędną dla każdego klucza obcego schematu", () => {
    expect(foreignKeys.length).toBeGreaterThan(50);
    const wrong = foreignKeys
      .filter((fk) => fk.child !== fk.parent && CLEANUP_SCOPES[fk.parent]?.kind === "delete")
      .filter((fk) => CLEANUP_ORDER.indexOf(fk.child) > CLEANUP_ORDER.indexOf(fk.parent))
      .map((fk) => `${fk.child} → ${fk.parent}`);
    expect(wrong).toEqual([]);
  });
});

describe("pliki SQL", () => {
  const rehearsal = read(CLEANUP_SQL_FILES.rehearsal);
  const production = read(CLEANUP_SQL_FILES.production);

  it("są dokładnie wynikiem generatora (pnpm exec tsx scripts/cleanup-test-data-render.ts)", () => {
    expect(rehearsal).toBe(renderCleanupSql("rehearsal"));
    expect(production).toBe(renderCleanupSql("production"));
  });

  it("kolejka usunięć u dostawcy SMS: INSERT … SELECT z notifications po blokadzie tabel, przed stanem „przed” i przed DELETE", () => {
    for (const text of [rehearsal, production]) {
      const insertAt = text.indexOf("INSERT INTO public.sms_provider_deletions");
      expect(insertAt).toBeGreaterThan(text.indexOf("' IN SHARE MODE'"));
      expect(insertAt).toBeLessThan(text.indexOf("    EXECUTE format('SELECT count(*) FROM public.%I t WHERE %s', plan[i][1], plan[i][2]) INTO n;\n    to_delete"));
      expect(insertAt).toBeLessThan(text.search(/\bDELETE\s+FROM\b/));
      expect(text.split("INSERT INTO public.sms_provider_deletions")).toHaveLength(2);
      expect(text).toContain("$sms$ USING demo_salon;");
      expect(text).toContain("GET DIAGNOSTICS sms_queued = ROW_COUNT;");
    }
    expect(SMS_QUEUE_INSERT).toContain("FROM public.notifications n");
    expect(SMS_QUEUE_INSERT).toContain("WHERE n.provider IN ('justsend', 'smsapi')");
    expect(SMS_QUEUE_INSERT).toContain("'test_data_deleted'");
    expect(SMS_QUEUE_INSERT).toContain("ON CONFLICT (notification_id) DO NOTHING");
    // Bez numeru i treści: tylko identyfikator, dostawca i data wiadomości.
    expect(SMS_QUEUE_INSERT).not.toMatch(/message\b(?!_)|phone|client_id/);
  });

  it("kolejka usunięć: warunek zakresu ten sam co usuwanie notifications", () => {
    expect(SMS_QUEUE_INSERT).toContain("AND (n.salon_id IS DISTINCT FROM $1)");
  });

  /** Ostatnia instrukcja pliku: ostatnia niepusta linia bez komentarza. */
  const lastStatement = (text: string) =>
    text
      .split("\n")
      .map((line) => line.replace(/--.*$/, "").trim())
      .filter(Boolean)
      .at(-1);

  it("próba: stała rehearsal = true, wartownik, na końcu ROLLBACK, nigdzie COMMIT", () => {
    expect(rehearsal.split("\n")[0]).toMatch(/^-- WARIANT: PRÓBA\./);
    expect(rehearsal).toContain("rehearsal constant boolean := true;");
    expect(rehearsal).toContain(`ERRCODE = '${REHEARSAL_SQLSTATE}'`);
    expect(rehearsal).toContain(`EXCEPTION WHEN SQLSTATE '${REHEARSAL_SQLSTATE}' THEN`);
    expect(lastStatement(rehearsal)).toBe("ROLLBACK;");
    // `ON COMMIT DROP` tabel wyniku to nie instrukcja COMMIT.
    expect(rehearsal.replace(/--.*$/gm, "").replace(/\bON COMMIT DROP\b/g, "")).not.toMatch(/\bCOMMIT\b/i);
  });

  it("produkcja: stała rehearsal = false, na końcu COMMIT, nigdzie ROLLBACK", () => {
    expect(production.split("\n")[0]).toMatch(/^-- WARIANT: PRODUKCJA\./);
    expect(production).toContain("rehearsal constant boolean := false;");
    expect(lastStatement(production)).toBe("COMMIT;");
    expect(production.replace(/--.*$/gm, "")).not.toMatch(/\bROLLBACK\b/i);
  });

  it("warianty różnią się tylko nagłówkiem, stałymi wariantu i ostatnią instrukcją", () => {
    const body = (text: string) =>
      text
        .split("\n")
        .filter((line) => !line.startsWith("-- WARIANT:") && !/^-- (Miejsce|Warunki|i kroki)/.test(line))
        .filter((line) => !/^\s*(rehearsal|variant_label) constant /.test(line))
        .filter((line) => !/^(ROLLBACK|COMMIT);/.test(line))
        .join("\n");
    expect(body(rehearsal)).toBe(body(production));
  });

  it.each([
    ["próba", "rehearsal"],
    ["produkcja", "production"],
  ] as const)("%s: stałe demo z repo, limity salonów i kont, jedno DELETE z warunkiem, bez adresów e-mail", (_label, variant) => {
    const text = read(CLEANUP_SQL_FILES[variant]);
    expect(text).toContain(`demo_salon constant uuid := '${DEMO_SALON_ID}';`);
    expect(text).toContain(`demo_user constant text := '${DEMO_OWNER_USER_ID}';`);
    expect(text).toContain(`'${DEMO_OWNER_VERIFICATION_ID}'::text`);
    expect(text).toContain(`max_non_demo_salons constant int := ${MAX_NON_DEMO_SALONS};`);
    expect(MAX_NON_DEMO_SALONS).toBe(2);
    expect(text).toContain(`max_users_outside_demo constant int := ${MAX_USERS_OUTSIDE_DEMO};`);
    expect(MAX_USERS_OUTSIDE_DEMO).toBe(10);
    const deletes = text.match(/\bDELETE\s+FROM\b[^;\n]*/gi) ?? [];
    expect(deletes).toEqual(["DELETE FROM public.%I AS t WHERE %s', plan[i][1], plan[i][2])"]);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(text).not.toMatch(/\bTRUNCATE\b/i);
    // Każda tabela listy w planie bloku, w kolejności CLEANUP_ORDER.
    const planTables = [...text.matchAll(/^ {4}\['([a-z_]+)', \$w\$/gm)].map((m) => m[1]);
    expect(planTables).toEqual([...CLEANUP_ORDER]);
  });

  it.each([
    ["próba", "rehearsal"],
    ["produkcja", "production"],
  ] as const)("%s: znacznik transakcji pliku po BEGIN, DO bez niego odmawia przed pierwszą kontrolą", (_label, variant) => {
    const text = read(CLEANUP_SQL_FILES[variant]);
    const lines = text.split("\n");
    expect(TX_MARKER_SETTING).toMatch(/^mh\.[a-z_]+$/);
    expect(TX_MARKER_REFUSAL).toMatch(/^\[cleanup\] Odmowa: blok uruchomiony poza transakcją pliku/);
    expect(TX_MARKER_REFUSAL).not.toMatch(/['%]/);
    // Plik: jedno BEGIN, a zaraz po nim SET LOCAL znacznika (przed limitami czasu i blokiem DO).
    expect(lines.filter((line) => line === "BEGIN;")).toHaveLength(1);
    expect(lines[lines.indexOf("BEGIN;") + 1]).toBe(`SET LOCAL ${TX_MARKER_SETTING} = 'on';`);
    // Blok DO: pierwsza instrukcja ciała to kontrola znacznika z odmową.
    const doStart = lines.indexOf("DO $cleanup$");
    const bodyStart = lines.indexOf("BEGIN", doStart);
    expect(doStart).toBeGreaterThan(lines.indexOf("BEGIN;"));
    const body = lines.slice(bodyStart + 1).filter((line) => line.trim() !== "" && !line.trim().startsWith("--"));
    expect(body.slice(0, 3)).toEqual([
      `  IF current_setting('${TX_MARKER_SETTING}', true) IS DISTINCT FROM 'on' THEN`,
      `    RAISE EXCEPTION '${TX_MARKER_REFUSAL}';`,
      "  END IF;",
    ]);
    const check = text.indexOf(`current_setting('${TX_MARKER_SETTING}', true)`);
    expect(check).toBeLessThan(text.indexOf("nie jest właścicielem tabel"));
    expect(check).toBeLessThan(text.indexOf("LOCK TABLE"));
    expect(check).toBeLessThan(text.indexOf("DELETE FROM"));
  });

  it("kontrole bloku: właściciel tabel, inwentarz, wyzwalacze, blokada, demo, limity, liczby po, odczyt 1a", () => {
    for (const fragment of [
      "SET LOCAL row_security = off;",
      "nie jest właścicielem tabel",
      "tabele spoza listy bloku",
      "AND ns.nspname NOT LIKE 'pg_toast%'",
      "AND ns.nspname NOT LIKE 'pg\\_temp\\_%'",
      "brak tabel z listy bloku",
      "wyzwalacze użytkownika",
      "IN SHARE MODE",
      "salon demo nie istnieje albo nie należy do konta demo",
      "brak konta demo",
      "salonów poza demo jest %, limit bloku to %",
      "kont poza demo jest %, limit bloku to %",
      "konta_poza_demo_przed bigint",
      "IF deleted[i] <> to_delete[i] THEN",
      "po usunięciu zostało % wierszy do usunięcia",
      "wiersze, które zostają (demo albo tabela wyłączona), zmieniły się",
      "odczyt 1a salony=% wizyty=% klienci=% akceptacje=% salon_demo=% konto_demo=%",
    ]) {
      expect(production, fragment).toContain(fragment);
    }
  });
});

describe("runbook (docs/runbook-usuniecie-danych-testowych.md)", () => {
  const sql = [...read("docs/runbook-usuniecie-danych-testowych.md").matchAll(/```sql\n([\s\S]*?)```/g)]
    .map((match) => match[1]!)
    .join("\n");

  it("SQL runbooka ma te same id salonu demo i konta demo co kod (i żadnych innych)", () => {
    expect(sql).toContain(`'${DEMO_SALON_ID}'::uuid`);
    expect(sql).toContain(`'${DEMO_OWNER_USER_ID}'`);
    const uuids = sql.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
    expect(new Set(uuids)).toEqual(new Set([DEMO_SALON_ID]));
    const demoUsers = sql.match(/'demo-[^']*'/g) ?? [];
    expect(demoUsers.length).toBeGreaterThanOrEqual(2);
    expect(new Set(demoUsers)).toEqual(new Set([`'${DEMO_OWNER_USER_ID}'`]));
  });
});
