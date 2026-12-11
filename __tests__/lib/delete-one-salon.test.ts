/**
 * Blok usunięcia jednego salonu (`scripts/delete-one-salon-sql.ts`, pliki
 * `infra/db/cleanup/delete-one-salon.*.sql`) bez bazy:
 * - każda tabela `src/lib/schema.ts` ma decyzję, a każda tabela z `salon_id`, `user_id` albo
 *   kluczem obcym (także pośrednim) do salonu lub konta jest usuwana albo stoi na jawnej
 *   liście zachowanych (`RETAINED_TABLES`) z uzasadnieniem;
 * - tabela z `salon_id` ma warunek dokładnie „`t.salon_id = $1`” (wyjątki wypisane w teście);
 * - kolejność zgadza się z każdym kluczem obcym schematu (podrzędna przed nadrzędną);
 * - pliki w repo są dokładnie wynikiem generatora, a warianty różnią się tylko oznaczeniem
 *   (nagłówek, stała `rehearsal`, etykieta, ostatnia instrukcja);
 * - znaczniki id salonu i konta stoją w pliku dokładnie raz, bez prawdziwych id i adresów;
 * - runbook wymienia każdą tabelę i nie zawiera adresów e-mail ani id spoza demo.
 * Uruchomienie na Postgresie: `__tests__/pg/delete-one-salon.pg.test.ts` (tylko CI).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableName, isTable } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/lib/schema";
import { CLEANUP_SCOPES } from "../../scripts/cleanup-test-data-sql";
import {
  ACCOUNT_RULE,
  CONSENT_REVOKE_DONE,
  CONSENT_REVOKE_SET,
  CONSENT_REVOKE_TABLE,
  DELETE_SALON_ORDER,
  DELETE_SALON_SCOPES,
  DELETE_SALON_SQL_FILES,
  OWNER_ID_PLACEHOLDER,
  REHEARSAL_SQLSTATE,
  RETAINED_SALON_NAME,
  RETAINED_TABLES,
  SALON_ID_PLACEHOLDER,
  SMS_QUEUE_INSERT,
  STRIPE_REFUSAL,
  TX_MARKER_REFUSAL,
  TX_MARKER_SETTING,
  USERS_TEMP_TABLE,
  planColumns,
  renderDeleteSalonSql,
} from "../../scripts/delete-one-salon-sql";
import { DEMO_OWNER_USER_ID, DEMO_SALON_ID } from "../../scripts/seed-demo-constants";

const ROOT = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const RUNBOOK = "docs/runbook-usuniecie-jednego-salonu.md";

const tables = Object.values(schema)
  .filter((value) => isTable(value))
  .map((table) => table as PgTable);
const configs = tables.map((table) => getTableConfig(table));
const columnsOf = (table: string) => configs.find((c) => c.name === table)!.columns.map((column) => column.name);

/** Krawędzie kluczy obcych schematu: tabela podrzędna → nadrzędna. */
const foreignKeys = configs.flatMap((config) =>
  config.foreignKeys.map((fk) => ({ child: config.name, parent: getTableName(fk.reference().foreignTable) })),
);

/**
 * Tabele z danymi salonu albo konta: kolumna `salon_id` lub `user_id`, a potem domknięcie po
 * kluczach obcych (tabela wskazująca na taką tabelę też jest powiązana).
 */
function linkedTables(): string[] {
  // `verification` nie ma kluczy obcych, ale trzyma adres konta (identyfikator) i id konta
  // (wartość resetu hasła), więc należy do danych konta.
  const linked = new Set(
    configs
      .filter((config) => ["salons", "user", "verification"].includes(config.name))
      .concat(configs.filter((config) => config.columns.some((c) => c.name === "salon_id" || c.name === "user_id")))
      .map((config) => config.name),
  );
  let grew = true;
  while (grew) {
    grew = false;
    for (const fk of foreignKeys) {
      if (linked.has(fk.parent) && !linked.has(fk.child)) {
        linked.add(fk.child);
        grew = true;
      }
    }
  }
  return [...linked].sort();
}

const kindOf = (table: string) => DELETE_SALON_SCOPES[table]!.kind;
const deletesFrom = (table: string) => kindOf(table) === "delete" || kindOf(table) === "split";

describe("zakres bloku względem schematu", () => {
  it("każda tabela schematu ma decyzję i nic poza nimi (ta sama lista co blok danych testowych)", () => {
    const names = tables.map((table) => getTableName(table)).sort();
    expect(names.length).toBeGreaterThan(40);
    expect(Object.keys(DELETE_SALON_SCOPES).sort()).toEqual(names);
    expect(Object.keys(DELETE_SALON_SCOPES).sort()).toEqual(Object.keys(CLEANUP_SCOPES).sort());
  });

  it("tabela salonu lub konta jest w całości usuwana albo stoi na liście zachowanych", () => {
    const linked = linkedTables();
    expect(linked.length).toBeGreaterThan(40);
    const notFullyDeleted = linked.filter((table) => kindOf(table) !== "delete").sort();
    expect(notFullyDeleted).toEqual([...RETAINED_TABLES].sort());
    // Jedyne tabele bez związku z salonem i kontem: wspólne, bez zmian.
    const unlinked = Object.keys(DELETE_SALON_SCOPES).filter((table) => !linked.includes(table)).sort();
    expect(unlinked).toEqual(["auth_rate_limit", "subscription_plans"]);
    for (const table of unlinked) expect(kindOf(table), table).toBe("keep");
  });

  it("zachowane tabele: jednozdaniowe uzasadnienie i oczekiwany rodzaj decyzji", () => {
    expect(Object.fromEntries(RETAINED_TABLES.map((table) => [table, kindOf(table)]))).toEqual({
      salon_subscriptions: "split",
      salons: "split",
      subscription_payments: "keep",
      legal_acceptances: "keep",
      owner_marketing_consents: "anonymize",
      sms_provider_deletions: "keep",
      visit_photo_audit_events: "keep",
    });
    for (const table of Object.keys(DELETE_SALON_SCOPES)) {
      const scope = DELETE_SALON_SCOPES[table]!;
      const reason = scope.kind === "keep" ? scope.reason : scope.kind === "delete" ? null : scope.anonymize.reason;
      if (reason === null) continue;
      expect(reason.trim().length, table).toBeGreaterThanOrEqual(20);
      expect(reason, table).toMatch(/\.$/);
    }
  });

  it("tabela z salon_id: warunek dokładnie „t.salon_id = $1”, wyjątki wypisane", () => {
    const exceptions = [
      "favorite_salons",
      "legal_acceptances",
      "owner_marketing_consents",
      "salon_subscriptions",
      "sms_provider_deletions",
      "subscription_payments",
      "visit_photo_audit_events",
    ];
    const withSalonId = configs.filter((config) => config.columns.some((c) => c.name === "salon_id")).map((c) => c.name);
    expect(withSalonId.length).toBeGreaterThan(25);
    expect(withSalonId).toEqual(expect.arrayContaining(exceptions));
    for (const table of withSalonId.filter((t) => !exceptions.includes(t))) {
      expect(DELETE_SALON_SCOPES[table], table).toEqual({ kind: "delete", where: "t.salon_id = $1" });
    }
    const usersOf = (column: string) => `t.${column} IN (SELECT id FROM ${USERS_TEMP_TABLE})`;
    expect(DELETE_SALON_SCOPES.favorite_salons).toEqual({ kind: "delete", where: `t.salon_id = $1 OR ${usersOf("client_user_id")}` });
    // Faktury salonu: oddane w kopii i usunięte w całości (decyzja Ethana i Ryana).
    expect(DELETE_SALON_SCOPES.invoices).toEqual({ kind: "delete", where: "t.salon_id = $1" });
  });

  it("weryfikacja e-maila: adres porównany bez względu na wielkość liter", () => {
    const scope = DELETE_SALON_SCOPES.verification!;
    expect(scope.kind === "delete" ? scope.where : "").toContain(`lower(t.identifier) IN (SELECT lower(email) FROM ${USERS_TEMP_TABLE})`);
  });

  it("tabela konta bez salon_id: usuwane tylko wiersze kont z reguły (tabela tymczasowa)", () => {
    const userOnly = configs
      .filter((config) => config.name !== "salons" && !config.columns.some((c) => c.name === "salon_id"))
      .filter((config) => foreignKeys.some((fk) => fk.child === config.name && fk.parent === "user"))
      .map((config) => config.name)
      .sort();
    expect(userOnly).toEqual(["account", "push_subscriptions", "session", "temporary_access"]);
    for (const table of [...userOnly, "user", "verification"]) {
      const scope = DELETE_SALON_SCOPES[table]!;
      expect(scope.kind, table).toBe("delete");
      expect(scope.kind === "delete" ? scope.where : "", table).toContain(USERS_TEMP_TABLE);
    }
    expect(DELETE_SALON_SCOPES.temporary_access).toEqual({
      kind: "delete",
      where: `t.user_id IN (SELECT id FROM ${USERS_TEMP_TABLE}) OR t.granted_by IN (SELECT id FROM ${USERS_TEMP_TABLE})`,
    });
  });

  it("tabela bez salon_id z rodzicem salonu: warunek przez każdego rodzica z kaskadą", () => {
    for (const config of configs) {
      if (config.columns.some((c) => c.name === "salon_id") || kindOf(config.name) !== "delete") continue;
      const scope = DELETE_SALON_SCOPES[config.name]!;
      const where = scope.kind === "delete" ? scope.where : "";
      for (const fk of config.foreignKeys) {
        const parent = getTableName(fk.reference().foreignTable);
        if (parent === "user" || fk.onDelete !== "cascade") continue;
        const column = fk.reference().columns[0]!.name;
        expect(where, `${config.name}.${column} → ${parent}`).toContain(`t.${column}`);
      }
    }
  });

  it("anonimizacja: każde „kolumna = NULL” ma kontrolę „t.kolumna IS NULL”, salon dostaje stałą nazwę", () => {
    for (const table of Object.keys(DELETE_SALON_SCOPES)) {
      const scope = DELETE_SALON_SCOPES[table]!;
      if (scope.kind !== "anonymize" && scope.kind !== "split") continue;
      // Jedyny wyjątek bez „= NULL”: wycofanie zgody właściciela (osobny test niżej).
      if (table === CONSENT_REVOKE_TABLE && scope.anonymize.set === CONSENT_REVOKE_SET) continue;
      const nulled = [...scope.anonymize.set.matchAll(/(\w+) = NULL/g)].map((m) => m[1]!);
      expect(nulled.length, table).toBeGreaterThan(0);
      for (const column of nulled) {
        expect(columnsOf(table), table).toContain(column);
        expect(scope.anonymize.done, `${table}.${column}`).toContain(`t.${column} IS NULL`);
      }
    }
    const salons = DELETE_SALON_SCOPES.salons!;
    expect(salons.kind === "split" ? salons.anonymize.set : "").toContain(`name = '${RETAINED_SALON_NAME}'`);
    // Osobowe pola salonu i powiązanie z kontem znikają.
    for (const column of ["phone", "email", "address", "owner_id", "slug"]) {
      expect(salons.kind === "split" ? salons.anonymize.set : "").toContain(`${column} = NULL`);
    }
  });

  it("zgoda właściciela: usunięcie konta tylko wycofuje (revoked_at), wąski wyjątek jednej tabeli i kolumny", () => {
    const usersOf = (column: string) => `t.${column} IN (SELECT id FROM ${USERS_TEMP_TABLE})`;
    expect(CONSENT_REVOKE_TABLE).toBe("owner_marketing_consents");
    expect(DELETE_SALON_SCOPES.owner_marketing_consents).toEqual({
      kind: "anonymize",
      anonymize: {
        where: usersOf("user_id"),
        set: "revoked_at = coalesce(t.revoked_at, now())",
        done: "t.revoked_at IS NOT NULL",
        reason: expect.stringContaining("revoked_at"),
      },
    });
    expect(CONSENT_REVOKE_SET).toBe("revoked_at = coalesce(t.revoked_at, now())");
    expect(CONSENT_REVOKE_DONE).toBe("t.revoked_at IS NOT NULL");
    expect(columnsOf(CONSENT_REVOKE_TABLE)).toEqual(expect.arrayContaining(["user_id", "revoked_at"]));
    // Warunek nie zależy od revoked_at: wiersz zostaje w zbiorze anonimizacji przed i po zmianie.
    expect(DELETE_SALON_SCOPES.owner_marketing_consents!.kind === "anonymize" && DELETE_SALON_SCOPES.owner_marketing_consents!.anonymize.where).not.toContain("revoked_at");
    // Żadna inna tabela nie anonimizuje bez „= NULL” i nikt poza tą tabelą nie używa przypisań wycofania.
    for (const table of Object.keys(DELETE_SALON_SCOPES)) {
      if (table === CONSENT_REVOKE_TABLE) continue;
      const scope = DELETE_SALON_SCOPES[table]!;
      if (scope.kind !== "anonymize" && scope.kind !== "split") continue;
      expect(scope.anonymize.set, table).toMatch(/\w+ = NULL/);
      expect(scope.anonymize.set, table).not.toContain("revoked_at");
    }
    // Wycofanie przed usunięciem kont (tabela tymczasowa istnieje, konto jeszcze jest).
    expect(DELETE_SALON_ORDER.indexOf(CONSENT_REVOKE_TABLE)).toBeLessThan(DELETE_SALON_ORDER.indexOf("user"));
  });

  it("warunki: niepuste, jednoliniowe, bez średnika i znacznika $w$; usunięcie i anonimizacja rozłączne", () => {
    for (const table of Object.keys(DELETE_SALON_SCOPES)) {
      const [deleteWhere, anonymizeWhere, set, done] = planColumns(DELETE_SALON_SCOPES[table]!);
      for (const text of [deleteWhere, anonymizeWhere, set, done]) {
        expect(text, table).not.toMatch(/[;\n]|\$w\$/);
      }
      expect(deleteWhere.length, table).toBeGreaterThan(4);
      const scope = DELETE_SALON_SCOPES[table]!;
      if (scope.kind === "split") {
        // Ten sam warunek bazowy, raz z NOT, raz bez: wiersz trafia dokładnie do jednej akcji.
        expect(scope.where.replace(" AND NOT ", " AND "), table).toBe(scope.anonymize.where);
      }
    }
  });

  it("reguła kont: kandydaci to właściciel i personel, wyłączenia za każdy ślad poza salonem", () => {
    for (const fragment of [
      `INSERT INTO ${USERS_TEMP_TABLE} (id, email)`,
      "u.id IS DISTINCT FROM $3",
      "u.id = $2 OR u.id IN (SELECT e.user_id FROM public.employees e WHERE e.salon_id = $1)",
      "public.salons s WHERE s.owner_id = u.id AND s.id <> $1",
      "public.employees e WHERE e.user_id = u.id AND e.salon_id <> $1",
      "public.appointments a WHERE a.booked_by_user_id = u.id AND a.salon_id <> $1",
      "public.waiting_list w WHERE w.created_by_user_id = u.id AND w.salon_id <> $1",
      "public.favorite_salons f WHERE f.client_user_id = u.id AND f.salon_id <> $1",
      "public.legal_acceptances l WHERE l.user_id = u.id AND l.salon_id <> $1",
    ]) {
      expect(ACCOUNT_RULE, fragment).toContain(fragment);
    }
    // Każdy klucz obcy do konta z tabeli salonu (SET NULL albo kaskada) ma wyłączenie albo
    // należy do tabeli usuwanej razem z kontem.
    const userRefs = configs.flatMap((config) =>
      config.foreignKeys
        .filter((fk) => getTableName(fk.reference().foreignTable) === "user")
        .map((fk) => ({ table: config.name, column: fk.reference().columns[0]!.name })),
    );
    for (const { table, column } of userRefs) {
      const covered =
        ACCOUNT_RULE.includes(`public.${table} `) && ACCOUNT_RULE.includes(`.${column} = u.id`)
          ? true
          : (DELETE_SALON_SCOPES[table]!.kind === "delete" &&
              JSON.stringify(DELETE_SALON_SCOPES[table]).includes(`t.${column} IN (SELECT id FROM ${USERS_TEMP_TABLE})`));
      expect(covered, `${table}.${column}`).toBe(true);
    }
  });
});

describe("kolejność", () => {
  it("permutacja listy tabel, tabele bez zmian na końcu", () => {
    expect([...DELETE_SALON_ORDER].sort()).toEqual(Object.keys(DELETE_SALON_SCOPES).sort());
    expect(new Set(DELETE_SALON_ORDER).size).toBe(DELETE_SALON_ORDER.length);
    const kept = Object.keys(DELETE_SALON_SCOPES).filter((table) => kindOf(table) === "keep");
    expect(DELETE_SALON_ORDER.slice(-kept.length).sort()).toEqual(kept.sort());
  });

  /**
   * Zachowane wiersze tabeli z kaskadą do usuwanej tabeli: rodzic usuwa tylko wiersze bez
   * takich dzieci (warunek z NOT EXISTS na tabeli w wartości). Subskrypcja z płatnościami
   * należy do salonu z płatnościami, więc salon chroni ten sam warunek.
   */
  const RETAINED_CHILD_GUARDS: Readonly<Record<string, string>> = {
    "subscription_payments → salon_subscriptions": "public.subscription_payments d",
    "subscription_payments → salons": "public.subscription_payments d",
    "salon_subscriptions → salons": "public.subscription_payments d",
  };

  it("wiersz salonu zostaje tylko przy płatnościach abonamentu, nie przy fakturach", () => {
    const [deleteWhere, anonymizeWhere] = planColumns(DELETE_SALON_SCOPES.salons!);
    for (const where of [deleteWhere, anonymizeWhere]) {
      expect(where).toContain("public.subscription_payments d");
      expect(where).not.toContain("public.invoices");
    }
  });

  /**
   * Klucze SET NULL, których blok celowo nie zeruje w zachowanym wierszu: kolumna zostaje,
   * dopóki istnieje rodzic, a znika tylko kaskadą przy usunięciu rodzica.
   */
  const SET_NULL_LEFT_TO_CASCADE: Readonly<Record<string, string>> = {
    // Kto włączył pilotaż: pseudonimowy identyfikator pracownika platformy, nie dana salonu.
    // Zostaje na zachowanej subskrypcji (z płatnościami) jako dowód, kto przyznał warunki;
    // czyści go SET NULL dopiero przy usunięciu konta administratora.
    "salon_subscriptions → user": "pilot_set_by",
  };

  it("zachowana subskrypcja zostawia pilot_set_by (kto włączył pilotaż); czyści je tylko kaskada konta", () => {
    const scope = DELETE_SALON_SCOPES.salon_subscriptions!;
    expect(scope.kind).toBe("split");
    if (scope.kind !== "split") return;
    expect(scope.anonymize.set).not.toContain("pilot_set_by");
    expect(scope.anonymize.done).not.toContain("pilot_set_by");
  });

  it("zachowany wiersz nie znika przez kaskadę ani nie zmienia się przez SET NULL rodzica", () => {
    const edges = configs.flatMap((config) =>
      config.foreignKeys.map((fk) => ({
        child: config.name,
        parent: getTableName(fk.reference().foreignTable),
        column: fk.reference().columns[0]!.name,
        onDelete: fk.onDelete,
      })),
    );
    for (const edge of edges) {
      if (kindOf(edge.child) === "delete" || !deletesFrom(edge.parent)) continue;
      const name = `${edge.child} → ${edge.parent}`;
      const parentWhere = planColumns(DELETE_SALON_SCOPES[edge.parent]!)[0];
      const childScope = DELETE_SALON_SCOPES[edge.child]!;
      const detached =
        (childScope.kind === "anonymize" || childScope.kind === "split") &&
        childScope.anonymize.set.includes(`${edge.column} = NULL`);
      if (edge.onDelete === "cascade" && detached) {
        // Zachowany wiersz traci powiązanie przed usunięciem rodzica (np. salon bez właściciela).
        continue;
      }
      if (edge.onDelete === "cascade") {
        expect(RETAINED_CHILD_GUARDS[name], name).toBeDefined();
        expect(parentWhere, name).toContain(`NOT `);
        expect(parentWhere, name).toContain(RETAINED_CHILD_GUARDS[name]!);
      } else if (edge.onDelete === "set null" && SET_NULL_LEFT_TO_CASCADE[name] === edge.column) {
        // Celowo zostawione kaskadzie (lista wyżej): blok nie zeruje tej kolumny.
        const scope = DELETE_SALON_SCOPES[edge.child]!;
        const set = scope.kind === "anonymize" || scope.kind === "split" ? scope.anonymize.set : "";
        expect(set, name).not.toContain(`${edge.column} = NULL`);
      } else if (edge.onDelete === "set null") {
        // Anonimizacja (przed usunięciem) już zeruje tę kolumnę w zachowanym wierszu.
        const scope = DELETE_SALON_SCOPES[edge.child]!;
        const set = scope.kind === "anonymize" || scope.kind === "split" ? scope.anonymize.set : "";
        expect(set, name).toContain(`${edge.column} = NULL`);
      } else {
        throw new Error(`[delete-one-salon-test] Nieobsłużony klucz obcy zachowanej tabeli: ${name} (${edge.onDelete})`);
      }
    }
  });

  it("tabela podrzędna przed nadrzędną dla każdego klucza obcego schematu", () => {
    expect(foreignKeys.length).toBeGreaterThan(50);
    const wrong = foreignKeys
      .filter((fk) => fk.child !== fk.parent && deletesFrom(fk.parent) && kindOf(fk.child) !== "keep")
      .filter((fk) => DELETE_SALON_ORDER.indexOf(fk.child) > DELETE_SALON_ORDER.indexOf(fk.parent))
      .map((fk) => `${fk.child} → ${fk.parent}`);
    expect(wrong).toEqual([]);
  });
});

describe("pliki SQL", () => {
  const rehearsal = read(DELETE_SALON_SQL_FILES.rehearsal);
  const production = read(DELETE_SALON_SQL_FILES.production);

  it("są dokładnie wynikiem generatora (pnpm exec tsx scripts/delete-one-salon-render.ts)", () => {
    expect(rehearsal).toBe(renderDeleteSalonSql("rehearsal"));
    expect(production).toBe(renderDeleteSalonSql("production"));
  });

  it("kolejka usunięć u dostawcy SMS: INSERT … SELECT z notifications po blokadzie tabel, przed stanem „przed” i przed DELETE", () => {
    for (const text of [rehearsal, production]) {
      const insertAt = text.indexOf("INSERT INTO public.sms_provider_deletions");
      expect(insertAt).toBeGreaterThan(text.indexOf("' IN SHARE MODE'"));
      expect(insertAt).toBeLessThan(text.indexOf("-- 6. Stan przed"));
      expect(insertAt).toBeLessThan(text.search(/\bDELETE\s+FROM\b/));
      expect(text.split("INSERT INTO public.sms_provider_deletions")).toHaveLength(2);
      expect(text).toContain("$sms$ USING target_salon;");
      expect(text).toContain("GET DIAGNOSTICS sms_queued = ROW_COUNT;");
    }
    expect(SMS_QUEUE_INSERT).toContain("FROM public.notifications n");
    expect(SMS_QUEUE_INSERT).toContain("WHERE n.provider IN ('justsend', 'smsapi')");
    expect(SMS_QUEUE_INSERT).toContain("'salon_deleted'");
    expect(SMS_QUEUE_INSERT).toContain("ON CONFLICT (notification_id) DO NOTHING");
    // Bez numeru i treści: tylko identyfikator, dostawca i data wiadomości.
    expect(SMS_QUEUE_INSERT).not.toMatch(/message\b(?!_)|phone|client_id/);
  });

  it("kolejka usunięć: warunek zakresu ten sam co usuwanie notifications", () => {
    expect(SMS_QUEUE_INSERT).toContain("AND (n.salon_id = $1)");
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
    expect(rehearsal.replace(/--.*$/gm, "").replace(/\bON COMMIT DROP\b/g, "")).not.toMatch(/\bCOMMIT\b/i);
  });

  it("produkcja: stała rehearsal = false, na końcu COMMIT, nigdzie ROLLBACK", () => {
    expect(production.split("\n")[0]).toMatch(/^-- WARIANT: PRODUKCJA\./);
    expect(production).toContain("rehearsal constant boolean := false;");
    expect(lastStatement(production)).toBe("COMMIT;");
    expect(production.replace(/--.*$/gm, "")).not.toMatch(/\bROLLBACK\b/i);
  });

  it("warianty różnią się tylko oznaczeniem: nagłówek, stała rehearsal, etykieta, ostatnia instrukcja", () => {
    const body = (text: string) =>
      text
        .split("\n")
        .filter((line) => !line.startsWith("-- WARIANT:") && !/^-- (Miejsce|Warunki|i zielona)/.test(line))
        .filter((line) => !/^\s*(rehearsal|variant_label) constant /.test(line))
        .filter((line) => !/^(ROLLBACK|COMMIT);/.test(line))
        .join("\n");
    expect(body(rehearsal)).toBe(body(production));
    const changed = (a: string, b: string) => {
      const x = a.split("\n");
      const y = b.split("\n");
      return x.filter((line, i) => line !== y[i]).length;
    };
    // Nagłówek ma 2 i 3 linie, więc porównanie linia po linii dotyczy tylko ciała po nim.
    const fromBegin = (text: string) => text.slice(text.indexOf("BEGIN;"));
    expect(changed(fromBegin(rehearsal), fromBegin(production))).toBe(3);
  });

  it.each([
    ["próba", "rehearsal"],
    ["produkcja", "production"],
  ] as const)("%s: znaczniki id raz, stałe demo z repo, jedno DELETE i jedno UPDATE z planu, bez adresów i obcych id", (_label, variant) => {
    const text = read(DELETE_SALON_SQL_FILES[variant]);
    expect(text.split(`'${SALON_ID_PLACEHOLDER}'`)).toHaveLength(2);
    expect(text.split(`'${OWNER_ID_PLACEHOLDER}'`)).toHaveLength(2);
    expect(text).toContain(`salon_input constant text := '${SALON_ID_PLACEHOLDER}';`);
    expect(text).toContain(`owner_input constant text := '${OWNER_ID_PLACEHOLDER}';`);
    expect(text).toContain(`demo_salon constant uuid := '${DEMO_SALON_ID}';`);
    expect(text).toContain(`demo_user constant text := '${DEMO_OWNER_USER_ID}';`);
    const uuids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
    expect(new Set(uuids)).toEqual(new Set([DEMO_SALON_ID]));
    expect(text.match(/\bDELETE\s+FROM\b[^;\n]*/gi) ?? []).toEqual([
      "DELETE FROM public.%I AS t WHERE %s', plan[i][1], plan[i][2]) USING target_salon",
    ]);
    expect(text.match(/\bUPDATE\s+public\b[^;\n]*/gi) ?? []).toEqual([
      "UPDATE public.%I AS t SET %s WHERE %s', plan[i][1], plan[i][4], plan[i][3]) USING target_salon",
    ]);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(text).not.toMatch(/\b(TRUNCATE|DROP\s+TABLE)\b/i);
    const planTables = [...text.matchAll(/^ {4}\['([a-z_]+)', \$w\$/gm)].map((m) => m[1]);
    expect(planTables).toEqual([...DELETE_SALON_ORDER]);
    // Zgoda właściciela: w planie UPDATE (wycofanie), bez DELETE (warunek usunięcia = false).
    const consentRow = text.split("\n").find((line) => line.startsWith("    ['owner_marketing_consents', "));
    expect(consentRow).toBe(
      `    ['owner_marketing_consents', $w$false$w$, $w$t.user_id IN (SELECT id FROM ${USERS_TEMP_TABLE})$w$, $w$revoked_at = coalesce(t.revoked_at, now())$w$, $w$t.revoked_at IS NOT NULL$w$],`,
    );
  });

  it.each([
    ["próba", "rehearsal"],
    ["produkcja", "production"],
  ] as const)("%s: znacznik transakcji pliku po BEGIN, DO bez niego odmawia przed pierwszą kontrolą", (_label, variant) => {
    const text = read(DELETE_SALON_SQL_FILES[variant]);
    const lines = text.split("\n");
    expect(TX_MARKER_SETTING).toMatch(/^mh\.[a-z_]+$/);
    expect(TX_MARKER_REFUSAL).toMatch(/^\[delete-salon\] Odmowa: blok uruchomiony poza transakcją pliku/);
    expect(TX_MARKER_REFUSAL).not.toMatch(/['%]/);
    expect(lines.filter((line) => line === "BEGIN;")).toHaveLength(1);
    expect(lines[lines.indexOf("BEGIN;") + 1]).toBe(`SET LOCAL ${TX_MARKER_SETTING} = 'on';`);
    const doStart = lines.indexOf("DO $delete_salon$");
    const bodyStart = lines.indexOf("BEGIN", doStart);
    expect(doStart).toBeGreaterThan(lines.indexOf("BEGIN;"));
    const body = lines.slice(bodyStart + 1).filter((line) => line.trim() !== "" && !line.trim().startsWith("--"));
    expect(body.slice(0, 3)).toEqual([
      `  IF current_setting('${TX_MARKER_SETTING}', true) IS DISTINCT FROM 'on' THEN`,
      `    RAISE EXCEPTION '${TX_MARKER_REFUSAL}';`,
      "  END IF;",
    ]);
    const check = text.indexOf(`current_setting('${TX_MARKER_SETTING}', true)`);
    for (const later of ["salon_input to nie id salonu", "nie jest właścicielem tabel", "LOCK TABLE", "UPDATE public", "DELETE FROM"]) {
      expect(check, later).toBeLessThan(text.indexOf(later));
    }
  });

  it("kontrole bloku: wpisane id, demo, właściciel tabel, inwentarz, wyzwalacze, salon i właściciel, paragony, liczby po", () => {
    for (const fragment of [
      "SET LOCAL row_security = off;",
      "salon_input to nie id salonu",
      "owner_input to nie id konta",
      "salon demo i konto demo nie są usuwane tym blokiem",
      "nie jest właścicielem tabel",
      "tabele spoza listy bloku",
      "brak tabel z listy bloku",
      "wyzwalacze użytkownika",
      "IN SHARE MODE",
      "WHERE id = target_salon AND owner_id = owner_input",
      "salon o tym id nie istnieje albo nie należy do tego konta",
      "salon ma paragony fiskalne",
      STRIPE_REFUSAL,
      "stripe_subscription_id IS NOT NULL OR stripe_customer_id IS NOT NULL",
      "OR c_invoices <> 0",
      "WHEN c_subscription_payments > 0 THEN 1 ELSE 0",
      "czas_bloku_s numeric",
      "IF deleted[i] <> to_delete[i] OR anonymized[i] <> to_anonymize[i] THEN",
      "po usunięciu zostało % wierszy do usunięcia",
      "wierszy bez pełnej anonimizacji",
      "wiersze innych salonów i kont zmieniły się",
      "Próba nie wycofała zmian",
    ]) {
      expect(production, fragment).toContain(fragment);
    }
    // Kolejność kontroli: format id i demo przed odczytem danych, salon przed kontami.
    const at = (s: string) => production.indexOf(s);
    expect(at("salon demo i konto demo nie są usuwane")).toBeLessThan(at("LOCK TABLE"));
    expect(at("LOCK TABLE")).toBeLessThan(at("WHERE id = target_salon AND owner_id = owner_input"));
    expect(at("salon ma paragony fiskalne")).toBeLessThan(at("CREATE TEMP TABLE delete_salon_users"));
    expect(at(STRIPE_REFUSAL)).toBeLessThan(at("CREATE TEMP TABLE delete_salon_users"));
    expect(STRIPE_REFUSAL).not.toMatch(/['%]/);
    expect(at("CREATE TEMP TABLE delete_salon_users")).toBeLessThan(at("UPDATE public"));
  });
});

describe("runbook (docs/runbook-usuniecie-jednego-salonu.md)", () => {
  const text = read(RUNBOOK);

  it("wymienia oba pliki, każdą tabelę bloku i decyzje Ethana i Ryana", () => {
    expect(text).toContain(DELETE_SALON_SQL_FILES.rehearsal);
    expect(text).toContain(DELETE_SALON_SQL_FILES.production);
    for (const table of DELETE_SALON_ORDER) expect(text, table).toContain("`" + table + "`");
    expect(text).toMatch(/Ethan/);
    expect(text).toMatch(/Ryan/);
    expect(text).toContain(SALON_ID_PLACEHOLDER);
    expect(text).toContain(OWNER_ID_PLACEHOLDER);
  });

  it("bez adresów e-mail, bez id spoza demo, chmura tylko jako <PROJECT_ID>", () => {
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    const uuids = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? [];
    expect(uuids.every((uuid) => uuid === DEMO_SALON_ID)).toBe(true);
    expect(text).not.toMatch(/my-helper-2-\d+/);
    expect(text).toContain("<PROJECT_ID>");
  });

  it("faktury: eksport obowiązkowy przed blokiem, bez zdania o przepisach o rachunkowości", () => {
    expect(text).toContain("SELECT * FROM public.invoices WHERE salon_id = '<ID_SALONU>'");
    expect(text).toMatch(/Faktury: zawsze, gdy `faktury` > 0/);
    expect(text).toContain("pisemnej");
    expect(text).not.toMatch(/przepisy o rachunkowości/);
    expect(text).not.toMatch(/Pytania do Ethana i Ryana/);
  });

  it("tożsamość: nowa wiadomość na adres konta z bazy, SPF i DKIM, personel poinformowany", () => {
    expect(text).toContain("## 2a. Potwierdzenie z adresu konta");
    expect(text).toContain("u.email AS adres_konta");
    expect(text).toMatch(/SPF/);
    expect(text).toMatch(/DKIM/);
    expect(text).toContain("poinformował personel");
    expect(text.indexOf("## 2a.")).toBeLessThan(text.indexOf("## 4. Próba"));
  });

  it("rejestr w repo zamiast memory/, skrót salonu liczony w odczycie", () => {
    expect(text).toContain("docs/compliance/rejestr-usuniec-salonow.md");
    expect(text).not.toContain("memory/");
    expect(text).toContain("left(encode(sha256(convert_to(s.id::text, 'UTF8')), 'hex'), 12) AS skrot_rejestru");
  });

  it("pliki: osobny ls_exit ze stopem przed rm, filtr po prefiksie GCS, liczba spoza GCS, wersjonowanie", () => {
    const bash = text.slice(text.indexOf("## 7. Pliki zasobnika"), text.indexOf("## 7a."));
    expect(bash).toContain("LS_EXIT=$?");
    expect(bash).not.toMatch(/storage ls[^\n]*2>\/dev\/null/);
    expect(bash.indexOf('if [[ $LS_EXIT -ne 0 ]]')).toBeLessThan(bash.indexOf("storage rm"));
    expect(bash).toContain("versioning_enabled");
    expect(text).toContain("starts_with(m.url, '<PREFIKS_GCS>/gallery/')");
    expect(text).toContain("AS spoza_gcs");
  });

  it("kopie: na żądanie do blok + 30 dni, klon bez kopii końcowej, próg skali", () => {
    expect(text).toContain("## 7a. Kopie zapasowe na żądanie");
    expect(text).toContain('--filter="type=ON_DEMAND"');
    expect(text).toContain("--enable-final-backup");
    expect(text).toContain("clone_backups_after=0");
    expect(text).toMatch(/czas_bloku_s` > 30/);
    expect(text).toContain("1 mln wierszy");
  });
});

describe("rejestr usunięć (docs/compliance/rejestr-usuniec-salonow.md)", () => {
  const text = read("docs/compliance/rejestr-usuniec-salonow.md");

  it("tylko dopisywanie, bez adresów e-mail, id i identyfikatorów chmury", () => {
    expect(text).toMatch(/Tylko dopisywanie/);
    expect(text).toContain("usunąć po");
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(text).not.toMatch(/my-helper-2-\d+/);
    // Skrót salonu w wierszach wpisów: dokładnie 12 znaków szesnastkowych.
    const rows = text.slice(text.indexOf("## Wpisy")).split("\n").filter((line) => /^\| \d+ \|/.test(line));
    for (const row of rows) expect(row.split("|")[2]!.trim(), row).toMatch(/^`?[0-9a-f]{12}`?$/);
  });
});
