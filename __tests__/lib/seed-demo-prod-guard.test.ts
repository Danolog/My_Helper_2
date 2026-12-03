/**
 * Strażniki produkcyjnego seeda demo (scripts/seed-demo-prod-guard.ts) i jego
 * uruchomienia (Dockerfile `seed-demo`, infra/gcp/run-seed-demo.sh,
 * .github/workflows/seed-demo.yml). Czyste funkcje i pliki jako tekst — bez bazy;
 * transakcję na prawdziwym Postgresie sprawdza __tests__/pg/seed-demo-isolation.pg.test.ts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableName, isTable } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as schema from "@/lib/schema";
import { DEMO_OWNER_USER_ID } from "../../scripts/seed-demo-constants";
import {
  checkDemoOwnerEmail,
  COMPANY_EMAIL_DOMAINS,
  checkDemoOwnerPassword,
  checkDemoRowsState,
  checkProdTarget,
  checkSchemaOwner,
  checkTableInventory,
  DEMO_ISOLATION_SCOPES,
  DRIZZLE_MIGRATIONS_TABLE,
  describeSeedError,
  diffFingerprints,
  emailFromDomain,
  resolveProdSeedConfig,
} from "../../scripts/seed-demo-prod-guard";

const ROOT = process.cwd();
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

const SOCKET_URL = "postgresql://owner:pw@localhost/pos?host=/cloudsql/proj:region:inst";
const PROD_ENV = {
  SEED_DEMO_TARGET: "production",
  POSTGRES_URL: SOCKET_URL,
  SEED_DEMO_OWNER_EMAIL: "demo@example.com",
  EMAIL_FROM: "MyHelper <powiadomienia@firma.example>",
  DEMO_OWNER_PASSWORD: "x".repeat(24),
};

describe("cel zapisu: tylko jawna produkcja przez gniazdo Cloud SQL", () => {
  it("happy path: konfiguracja z gniazdem /cloudsql/", () => {
    const result = resolveProdSeedConfig(PROD_ENV);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.config.connection.path).toBe("/cloudsql/proj:region:inst/.s.PGSQL.5432");
      expect(result.config.ownerEmail).toBe("demo@example.com");
    }
  });

  it.each([undefined, "", "prod", "PRODUCTION", "production "])("SEED_DEMO_TARGET=%j → odmowa", (target) => {
    const result = checkProdTarget({ ...PROD_ENV, SEED_DEMO_TARGET: target });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("SEED_DEMO_TARGET") });
  });

  it.each([
    ["brak adresu", undefined],
    ["host TCP zamiast gniazda", "postgresql://u:p@10.0.0.5:5432/pos"],
    ["localhost", "postgresql://u:p@localhost:5432/pos_dev"],
    ["gniazdo spoza /cloudsql/", "postgresql://u:p@localhost/pos?host=/tmp/sock"],
    ["śmieci", "nie-adres"],
  ])("%s → odmowa bez wypisania adresu", (_label, url) => {
    const result = checkProdTarget({ ...PROD_ENV, POSTGRES_URL: url });
    expect(result.ok).toBe(false);
    if (!result.ok && url) expect(result.reason).not.toContain(url);
  });
});

describe("adres konta demo (LOW-R9): example.com albo domena firmy", () => {
  it("dozwolone: example.com i domena EMAIL_FROM (z nazwą wyświetlaną albo bez)", () => {
    expect(checkDemoOwnerEmail("demo@example.com", undefined)).toEqual({ ok: true });
    expect(checkDemoOwnerEmail("demo+pokaz@firma.example", "MyHelper <x@firma.example>")).toEqual({ ok: true });
    expect(checkDemoOwnerEmail("demo@firma.example", "x@Firma.Example")).toEqual({ ok: true });
    expect(emailFromDomain("MyHelper <x@firma.example>")).toBe("firma.example");
    expect(COMPANY_EMAIL_DOMAINS).toEqual(["nordsignal.cc"]);
    expect(emailFromDomain(undefined)).toBeUndefined();
  });

  it("dozwolone: domena firmy z COMPANY_EMAIL_DOMAINS, także gdy EMAIL_FROM jest inny albo go brak", () => {
    expect(checkDemoOwnerEmail("demo@nordsignal.cc", "x@app.nordsignal.cc")).toEqual({ ok: true });
    expect(checkDemoOwnerEmail("demo@nordsignal.cc", undefined)).toEqual({ ok: true });
    expect(checkDemoOwnerEmail("demo@nordsignal.cc", "x@firma.example")).toEqual({ ok: true });
  });

  it("dopasowanie domeny firmy jest dokładne i małymi literami", () => {
    // wielkie litery w domenie EMAIL_FROM są normalizowane, w adresie konta nie (kształt adresu)
    expect(checkDemoOwnerEmail("demo@nordsignal.cc", "X@NORDSIGNAL.CC")).toEqual({ ok: true });
    expect(checkDemoOwnerEmail("demo@NORDSIGNAL.CC", "x@firma.example").ok).toBe(false);
  });

  it("domeny nadrzędnej z EMAIL_FROM nie wyliczamy", () => {
    expect(checkDemoOwnerEmail("demo@firma.example", "x@mail.firma.example").ok).toBe(false);
    expect(checkDemoOwnerEmail("demo@x.nordsignal.cc", "x@app.nordsignal.cc").ok).toBe(false);
  });

  it("lista domen firmy jest zamrożona w czasie działania", () => {
    expect(Object.isFrozen(COMPANY_EMAIL_DOMAINS)).toBe(true);
  });

  it.each([
    ["domena obca", "demo@gmail.com"],
    ["prefiks doklejony do domeny firmy", "demo@evil-nordsignal.cc"],
    ["domena firmy jako poddomena obcej", "demo@nordsignal.cc.evil.com"],
    ["poddomena domeny firmy poza EMAIL_FROM", "demo@x.nordsignal.cc"],
    ["poddomena udająca example.com", "demo@example.com.evil.pl"],
    ["example.org", "demo@example.org"],
    ["wielkie litery", "Demo@example.com"],
    ["dwa @", "a@b@example.com"],
    ["pusty", ""],
    ["kropka końcowa", "demo@nordsignal.cc."],
    ["spacja na końcu", "demo@nordsignal.cc "],
    ["spacja na początku", " demo@nordsignal.cc"],
    ["nowa linia na końcu", "demo@nordsignal.cc\n"],
    ["doklejona obca domena", "demo@nordsignal.cc@gmail.com"],
    ["znak spoza ASCII (IDN)", "demo@nordsıgnal.cc"],
  ])("%s → odmowa", (_label, email) => {
    expect(checkDemoOwnerEmail(email, "x@firma.example").ok).toBe(false);
  });

  it("bez EMAIL_FROM domena firmy nie jest dozwolona", () => {
    expect(checkDemoOwnerEmail("demo@firma.example", undefined).ok).toBe(false);
  });
});

describe("hasło konta demo", () => {
  it("wymagane i co najmniej 16 znaków; testowe hasło domyślne odpada", () => {
    expect(checkDemoOwnerPassword(undefined).ok).toBe(false);
    expect(checkDemoOwnerPassword("DemoZrzuty123!").ok).toBe(false);
    expect(checkDemoOwnerPassword("y".repeat(16))).toEqual({ ok: true });
  });

  it("resolveProdSeedConfig zwraca pierwszy powód odmowy, bez hasła w treści", () => {
    const result = resolveProdSeedConfig({ ...PROD_ENV, DEMO_OWNER_PASSWORD: "krotkie" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain("krotkie");
  });
});

describe("stan wiersza demo w bazie (recenzja #655 pkt 4)", () => {
  const clean = { ownerOtherSalons: 0, ownerOtherStaff: 0 };

  it("brak salonu demo albo salon konta demo → zgoda", () => {
    expect(checkDemoRowsState({ salon: null, ...clean })).toEqual({ ok: true });
    expect(checkDemoRowsState({ salon: { ownerId: DEMO_OWNER_USER_ID }, ...clean })).toEqual({ ok: true });
  });

  it.each([
    ["inny właściciel", { salon: { ownerId: "ktos-inny" }, ...clean }],
    ["salon bez właściciela", { salon: { ownerId: null }, ...clean }],
    ["konto demo ma inny salon", { salon: null, ownerOtherSalons: 1, ownerOtherStaff: 0 }],
    ["konto demo w personelu innego salonu", { salon: null, ownerOtherSalons: 0, ownerOtherStaff: 2 }],
  ])("%s → odmowa", (_label, state) => {
    expect(checkDemoRowsState(state).ok).toBe(false);
  });

  it("rola połączenia musi być właścicielem tabel", () => {
    expect(checkSchemaOwner({ currentUser: "owner", tableOwner: "owner" })).toEqual({ ok: true });
    expect(checkSchemaOwner({ currentUser: "myhelper_app", tableOwner: "owner" }).ok).toBe(false);
    expect(checkSchemaOwner({ currentUser: "owner", tableOwner: null }).ok).toBe(false);
  });
});

describe("odcisk wierszy spoza demo", () => {
  it("obejmuje każdą tabelę schematu (nowa tabela = decyzja w DEMO_ISOLATION_SCOPES)", () => {
    const tables = Object.values(schema)
      .filter((value) => isTable(value))
      .map((table) => getTableName(table))
      .sort();
    expect(tables.length).toBeGreaterThan(40);
    expect(Object.keys(DEMO_ISOLATION_SCOPES).sort()).toEqual(tables);
  });

  it("obejmuje tabele wskazane w recenzji: zadatki, faktury, lojalność, lista oczekujących, powiadomienia", () => {
    for (const table of [
      "deposit_status_events",
      "invoices",
      "loyalty_points",
      "loyalty_transactions",
      "waiting_list",
      "notifications",
    ]) {
      expect(DEMO_ISOLATION_SCOPES).toHaveProperty(table);
    }
  });

  it("diffFingerprints wskazuje zmienione, dodane i usunięte tabele", () => {
    const before = { a: { n: 1, h: "x" }, b: { n: 2, h: "y" }, c: { n: 0, h: "" } };
    expect(diffFingerprints(before, { ...before })).toEqual([]);
    expect(diffFingerprints(before, { a: { n: 1, h: "z" }, b: { n: 3, h: "y" }, d: { n: 0, h: "" } })).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });
});

describe("inwentarz tabel i wyzwalaczy w bazie", () => {
  const scoped = Object.keys(DEMO_ISOLATION_SCOPES).map((table) => `public.${table}`);

  it("stan poprawny: zakresy odcisku w public, z tabelą migracji albo bez niej", () => {
    expect(checkTableInventory({ tables: [...scoped, DRIZZLE_MIGRATIONS_TABLE], userTriggers: [] })).toEqual({ ok: true });
    expect(checkTableInventory({ tables: scoped, userTriggers: [] })).toEqual({ ok: true });
  });

  it.each([
    ["tabela nadmiarowa w public", "public.extra_probe"],
    ["tabela w innym schemacie", "drill_marker.marker"],
    ["tabela migracji w złym schemacie", "public.__drizzle_migrations"],
    ["zakres odcisku w złym schemacie", "drizzle.salons"],
  ])("%s → odmowa z nazwą tabeli", (_label, extra) => {
    const result = checkTableInventory({ tables: [...scoped, extra], userTriggers: [] });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining(`tabele spoza kontroli odcisku: ${extra}`) });
  });

  it("brakująca tabela z listy → odmowa z nazwą (zamiast 42P01 w odcisku)", () => {
    const result = checkTableInventory({ tables: scoped.filter((t) => t !== "public.salons"), userTriggers: [] });
    expect(result).toMatchObject({ ok: false, reason: "brak tabel z listy kontroli: public.salons" });
  });

  it("wyzwalacz użytkownika → odmowa z nazwą", () => {
    const result = checkTableInventory({ tables: scoped, userTriggers: ["public.appointments.audit_trg"] });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("public.appointments.audit_trg") });
  });

  it("kilka odstępstw naraz → wszystkie w jednym komunikacie", () => {
    const result = checkTableInventory(
      { tables: [...scoped.filter((t) => t !== "public.user"), "public.b_extra", "public.a_extra"], userTriggers: ["public.x.t"] },
    );
    expect(result).toEqual({
      ok: false,
      reason:
        "tabele spoza kontroli odcisku: public.a_extra, public.b_extra; brak tabel z listy kontroli: public.user; " +
        "wyzwalacze użytkownika (mogłyby pisać obok odcisku): public.x.t",
    });
  });
});

describe("komunikat błędu do logu Joba", () => {
  it("własny komunikat seeda w całości, cudzy tylko nazwa i kod", () => {
    expect(describeSeedError(new Error("[seed-demo-prod] Odmowa: x"))).toBe("[seed-demo-prod] Odmowa: x");
    const query = Object.assign(new Error("Failed query: insert ... params: demo@example.com,$2b$hash"), {
      cause: Object.assign(new Error("duplicate"), { code: "23505" }),
    });
    expect(describeSeedError(query)).toBe("Error (code: 23505)");
    expect(describeSeedError(new TypeError("postgresql://u:p@h/db"))).toBe("TypeError");
    expect(describeSeedError("tekst")).toBe("string");
  });
});

describe("uruchomienie: workflow seed-demo.yml", () => {
  const wf = read(".github/workflows/seed-demo.yml");
  const code = wf
    .split(/\r?\n/)
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

  it("tylko workflow_dispatch, bez push/pull_request/schedule i bez wejść", () => {
    const on = /^on:\n((?:[ \t]+.*\n?)*)/m.exec(code)?.[1] ?? "";
    expect(on.trim()).toBe("workflow_dispatch:");
    expect(code).not.toMatch(/^\s*(push|pull_request|pull_request_target|schedule|workflow_run|repository_dispatch):/m);
    expect(code).not.toMatch(/inputs:/);
  });

  it("środowisko production-gcp, tylko main, akcje przypięte do pełnego skrótu", () => {
    expect(code).toMatch(/^\s+environment: production-gcp$/m);
    expect(code).toContain("if: github.ref == 'refs/heads/main'");
    expect(code).toContain("git merge-base --is-ancestor");
    const uses = [...code.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]!);
    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) expect(ref).toMatch(/@[0-9a-f]{40}$/);
  });

  it("bez sekretów repo: identyfikatory z vars.*, sekrety tylko w Secret Manager", () => {
    expect(code).not.toMatch(/secrets\./);
    expect(code).toContain("vars.DEMO_OWNER_EMAIL");
    expect(code).toContain("run: infra/gcp/run-seed-demo.sh");
  });
});

describe("uruchomienie: infra/gcp/run-seed-demo.sh", () => {
  const sh = read("infra/gcp/run-seed-demo.sh");

  it("kopia zapasowa przed Jobem, potem deploy i execute --wait", () => {
    const backup = sh.indexOf("sql backups create");
    const deploy = sh.indexOf("run jobs deploy");
    const execute = sh.indexOf("run jobs execute");
    expect(backup).toBeGreaterThan(-1);
    expect(deploy).toBeGreaterThan(backup);
    expect(execute).toBeGreaterThan(deploy);
    expect(sh.slice(execute)).toMatch(/--wait/);
  });

  it("Job: jedno zadanie bez ponowień, sekrety po nazwie, gniazdo Cloud SQL, cel produkcja", () => {
    expect(sh).toContain("--max-retries=0");
    expect(sh).toContain("--tasks=1");
    expect(sh).toContain('--set-secrets="DEMO_OWNER_PASSWORD=demo-owner-password:latest,POSTGRES_URL=postgres-url:latest"');
    expect(sh).toContain("--set-cloudsql-instances=");
    expect(sh).toContain('SEED_DEMO_TARGET: "production"');
    expect(sh).toMatch(/^set -euo pipefail$/m);
  });
});

describe("uruchomienie: Dockerfile, etap seed-demo", () => {
  const lines = read("Dockerfile").split(/\r?\n/);
  const start = lines.findIndex((l) => /^FROM\s+\S+\s+AS\s+seed-demo$/i.test(l));
  const end = lines.findIndex((l, i) => i > start && /^FROM\s/i.test(l));
  const stage = lines.slice(start, end === -1 ? undefined : end).filter((l) => l.trim() && !l.trim().startsWith("#"));

  it("istnieje, działa jako node, ma tylko zależności produkcyjne i skrypt z etapu budowy", () => {
    expect(start).toBeGreaterThan(-1);
    expect(stage.filter((l) => /^USER\s/.test(l)).at(-1)).toBe("USER node");
    const copies = stage.filter((l) => /^COPY\s/.test(l));
    expect(copies).toEqual([
      "COPY --from=prod-deps /app/node_modules ./node_modules",
      "COPY --from=seed-demo-build /app/dist/seed-demo-prod.mjs ./seed-demo-prod.mjs",
    ]);
    expect(stage.at(-1)).toBe('CMD ["node", "seed-demo-prod.mjs"]');
  });
});
