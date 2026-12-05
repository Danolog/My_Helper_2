/**
 * Strażniki produkcyjnego seeda demo (scripts/seed-demo-prod-guard.ts) i jego
 * uruchomienia (Dockerfile `seed-demo`, infra/gcp/run-seed-demo.sh,
 * job seed-demo w .github/workflows/deploy-cloud-run.yml). Czyste funkcje i pliki jako tekst — bez bazy;
 * transakcję na prawdziwym Postgresie sprawdza __tests__/pg/seed-demo-isolation.pg.test.ts.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getTableName, isTable } from "drizzle-orm";
import { load } from "js-yaml";
import { describe, expect, it } from "vitest";
import * as schema from "@/lib/schema";
import { ALLOWED_GUARD_TRIGGERS } from "../../scripts/db-guard-triggers";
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

  it("strażniki z db-guard-triggers.ts (tylko RAISE) → bez odmowy; obok innego wyzwalacza odmowa nazywa tylko ten inny", () => {
    expect(checkTableInventory({ tables: scoped, userTriggers: [...ALLOWED_GUARD_TRIGGERS] })).toEqual({ ok: true });
    expect(checkTableInventory({ tables: scoped, userTriggers: [...ALLOWED_GUARD_TRIGGERS, "public.client_consents.other_trg"] })).toEqual({
      ok: false,
      reason: "wyzwalacze użytkownika (mogłyby pisać obok odcisku): public.client_consents.other_trg",
    });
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

describe("uruchomienie: job seed-demo w deploy-cloud-run.yml", () => {
  // Seed żyje w pliku wdrożenia, bo warunek Workload Identity wpuszcza tylko
  // deploy-cloud-run.yml (przebieg 47066153704: osobny seed-demo.yml odrzucony).
  type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string> };
  type Job = {
    if?: string;
    needs?: string | string[];
    environment?: string;
    permissions?: Record<string, string>;
    env?: Record<string, string>;
    steps?: Step[];
    uses?: string;
  };
  type Workflow = {
    on: { workflow_dispatch: { inputs: Record<string, { type: string; default: unknown }> } };
    jobs: Record<string, Job>;
  };
  const wf = load(read(".github/workflows/deploy-cloud-run.yml")) as Workflow;
  const seed = wf.jobs["seed-demo"]!;
  const deploy = wf.jobs.deploy!;
  const check = wf.jobs["inputs-check"]!;
  const runText = (job: Job) => (job.steps ?? []).map((s) => s.run ?? "").join("\n");
  const needs = (job: Job) => [job.needs ?? []].flat();

  it("osobny plik seed-demo.yml nie istnieje", () => {
    expect(existsSync(join(ROOT, ".github/workflows/seed-demo.yml"))).toBe(false);
  });

  it("wejście seed_demo: boolean, domyślnie false", () => {
    expect(wf.on.workflow_dispatch.inputs.seed_demo).toMatchObject({ type: "boolean", default: false });
  });

  it("job seed-demo: tylko z main i przy seed_demo, środowisko production-gcp, token OIDC", () => {
    expect(seed.if).toBe("github.ref == 'refs/heads/main' && inputs.seed_demo");
    expect(seed.environment).toBe("production-gcp");
    expect(seed.permissions).toEqual({ "id-token": "write", contents: "read" });
    expect(needs(seed)).toEqual(["inputs-check"]);
  });

  // Recenzja #660 (L1): runbooki odfiltrowują seed po nazwie przebiegu, więc
  // zmiana tekstu w run-name po cichu wyłączyłaby filtr „ostatnie wdrożenie”.
  it("run-name przebiegu seeda = literał filtra w runbookach (demo, sprawdzenie (b); zatrzymanie zapisów, P5)", () => {
    const runName = (load(read(".github/workflows/deploy-cloud-run.yml")) as { "run-name": string })["run-name"];
    const literal = runName.match(/^\$\{\{ inputs\.seed_demo && '([^']+)' \|\| '[^']+' \}\}$/)?.[1];
    expect(literal).toBe("Seed demo salon");
    for (const doc of ["docs/runbook-salon-demo.md", "docs/runbook-zatrzymanie-zapisow.md"]) {
      const filters = [...read(doc).matchAll(/select\(\.displayTitle != "([^"]+)"\)/g)].map((m) => m[1]);
      expect(filters.length, doc).toBeGreaterThan(0);
      expect(new Set(filters), doc).toEqual(new Set([literal]));
    }
  });

  it("job seed-demo: obraz seed-demo z commita na main, weryfikacja, kopia + Job przez run-seed-demo.sh", () => {
    const run = runText(seed);
    expect(run).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    expect(run).toContain('docker build --platform linux/amd64 --target seed-demo -t "$SEED_DEMO_IMAGE" .');
    expect(run).toContain('infra/gcp/verify-image.sh "$SEED_DEMO_IMAGE"');
    expect(seed.steps!.at(-1)!.run).toBe("infra/gcp/run-seed-demo.sh");
    const uses = (seed.steps ?? []).flatMap((s) => (s.uses ? [s.uses] : []));
    expect(uses.length).toBeGreaterThan(0);
    for (const ref of uses) expect(ref).toMatch(/@[0-9a-f]{40}$/);
  });

  it("job seed-demo nie buduje ani nie wdraża aplikacji i nie migruje", () => {
    const run = runText(seed);
    for (const forbidden of ["--target runner", "--target migrator", "run-deploy.sh", "run-migrate.sh", "smoke-container.sh"]) {
      expect(run, forbidden).not.toContain(forbidden);
    }
    expect([...run.matchAll(/docker build/g)]).toHaveLength(1);
    // Żaden job nie czeka na seed (np. e2e po wdrożeniu).
    for (const [name, job] of Object.entries(wf.jobs)) expect(needs(job), name).not.toContain("seed-demo");
  });

  it("job deploy nie rusza przy seed_demo=true; e2e zależy od deploy, więc też nie", () => {
    expect(deploy.if).toBe("github.ref == 'refs/heads/main' && !inputs.seed_demo");
    expect(needs(deploy)).toEqual(["inputs-check"]);
    expect(needs(wf.jobs.e2e!)).toEqual(["deploy"]);
  });

  it("adres bazy i hasło demo nigdy w env jobów GitHub ani z sekretów repo", () => {
    const forbidden = /^(POSTGRES_URL|DATABASE_URL|INTEGRATION_POSTGRES_URL|DEMO_OWNER_PASSWORD)$/;
    for (const [name, job] of Object.entries(wf.jobs)) {
      const envs = [job.env ?? {}, ...(job.steps ?? []).map((s) => s.env ?? {})];
      for (const env of envs) for (const key of Object.keys(env)) expect(key, `${name}: ${key}`).not.toMatch(forbidden);
    }
    const code = read(".github/workflows/deploy-cloud-run.yml")
      .split(/\r?\n/)
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    expect(code).not.toMatch(/secrets\./);
    expect(seed.env?.DEMO_OWNER_EMAIL).toBe("${{ vars.DEMO_OWNER_EMAIL }}");
  });

  describe("job inputs-check: seed_demo razem z run_migrations = błąd przed zatwierdzeniem środowiska", () => {
    const step = check.steps!.find((s) => s.run)!;
    const runCheck = (seedDemo: string, runMigrations: string) =>
      spawnSync("bash", ["-c", step.run!], {
        env: { NODE_ENV: "test", SEED_DEMO: seedDemo, RUN_MIGRATIONS: runMigrations },
        encoding: "utf8",
      });

    it("bez środowiska i bez uprawnień", () => {
      expect(check.environment).toBeUndefined();
      expect(check.permissions).toEqual({});
      expect(step.env).toEqual({ RUN_MIGRATIONS: "${{ inputs.run_migrations }}", SEED_DEMO: "${{ inputs.seed_demo }}" });
    });

    it("oba true → kod 1 z komunikatem", () => {
      const r = runCheck("true", "true");
      expect(r.status).toBe(1);
      expect(r.stdout).toContain("mutually exclusive");
    });

    it.each([
      ["true", "false"],
      ["false", "true"],
      ["false", "false"],
    ])("seed_demo=%s, run_migrations=%s → kod 0", (seedDemo, runMigrations) => {
      expect(runCheck(seedDemo, runMigrations).status).toBe(0);
    });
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
