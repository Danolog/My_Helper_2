// @vitest-environment node
/**
 * Strażnik kolejki usunięć u dostawcy SMS (`sms_provider_deletions`, migracja 0029).
 *
 * Identyfikator wiadomości u dostawcy (`notifications.provider_message_id`) nie może zniknąć
 * z bazy, zanim trafi do kolejki. Każdy plik w `src/` i `scripts/`, który usuwa wiersze
 * `notifications`, zmienia je (anonimizacja, zerowanie identyfikatora) albo usuwa salon
 * (kaskada na `notifications`), musi w tym samym pliku wołać moduł kolejki:
 * `queueSmsProviderDeletions` (aplikacja, przyszła retencja 12 miesięcy) albo
 * `smsProviderDeletionsInsertSql` / `SMS_QUEUE_INSERT` (bloki SQL usuwania salonu i danych
 * testowych). Granica: strażnik sprawdza obecność wywołania; kolejność (kolejka przed zmianą,
 * ta sama transakcja) sprawdzają testy tych dróg (`retention-anonymize-client.test.ts`,
 * `delete-one-salon.test.ts`, `cleanup-test-data.test.ts` i ich odpowiedniki pg).
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const DIRS = ["src", "scripts"];

/**
 * Zmiana albo usunięcie wierszy notifications (ORM i SQL), usunięcie salonu oraz usunięcie
 * konta (`salons.owner_id` ma ON DELETE CASCADE: konto → salon → notifications).
 */
const TOUCHES_NOTIFICATIONS: readonly RegExp[] = [
  /\.(delete|update)\(\s*(schema\.)?notifications\s*\)/,
  /\b(DELETE\s+FROM|UPDATE|TRUNCATE)\s+("?public"?\.)?"?notifications\b/i,
  /providerMessageId\s*:\s*null/,
  /provider_message_id\s*=\s*NULL/i,
  /\.delete\(\s*(schema\.)?(salons|user)\s*\)/,
  /\b(DELETE\s+FROM|TRUNCATE)\s+("?public"?\.)?"?(salons|user)\b/i,
  // Better Auth: każda konfiguracja usuwania konta przez użytkownika (kaskada na salon) —
  // także zagnieżdżona i z `enabled` z warunku; każda wymaga przeglądu kolejki.
  /\bdeleteUser\s*:/,
  // Bloki SQL z planem tabel: wiersz planu notifications z warunkiem usunięcia.
  /^\s*notifications:\s*del\(/m,
];

const QUEUE_CALLS = /\b(queueSmsProviderDeletions|smsProviderDeletionsInsertSql|SMS_QUEUE_INSERT)\b/;

/** Moduł kolejki sam definiuje te nazwy. */
const QUEUE_MODULE = "src/lib/server/retention/sms-provider-deletions.ts";

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) acc.push(full);
  }
  return acc;
}

const files = DIRS.flatMap((dir) => walk(path.join(ROOT, dir))).map((full) => ({
  rel: path.relative(ROOT, full).split(path.sep).join("/"),
  text: fs.readFileSync(full, "utf8"),
}));

/** Konfiguracja Better Auth: tu każde wystąpienie `deleteUser` poza komentarzem = alarm. */
const AUTH_CONFIG = "src/lib/auth.ts";

/**
 * Tekst bez komentarzy: bloki `/* … *\/` i `//` do końca linii, gdy `//` stoi na początku
 * linii albo po białym znaku (adres `https://` w napisie zostaje).
 */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/.*$/gm, "$1");
}

/** Wystąpienia `deleteUser` w konfiguracji Better Auth poza komentarzem. */
function authDeleteUserMentions(text: string): number {
  return (withoutComments(text).match(/deleteUser/g) ?? []).length;
}

/** Pliki zmieniające albo usuwające notifications. */
function touchingFiles(list: ReadonlyArray<{ rel: string; text: string }>): string[] {
  return list
    .filter((f) => {
      if (f.rel === QUEUE_MODULE) return false;
      if (f.rel !== AUTH_CONFIG) return TOUCHES_NOTIFICATIONS.some((re) => re.test(f.text));
      // Konfiguracja Better Auth bez komentarzy (zdanie o deleteUser w komentarzu jest dozwolone).
      // Pozostałe pliki z komentarzami: ostrożniej, wzorzec w komentarzu też alarmuje.
      const code = withoutComments(f.text);
      return authDeleteUserMentions(f.text) > 0 || TOUCHES_NOTIFICATIONS.some((re) => re.test(code));
    })
    .map((f) => f.rel);
}

describe("kolejka usunięć u dostawcy SMS — każda droga zmiany notifications", () => {
  it("strażnik widzi znane drogi (kontrola fałszywej zieleni)", () => {
    expect(touchingFiles(files)).toEqual(
      expect.arrayContaining([
        "src/lib/server/retention/anonymize-client.ts",
        "scripts/delete-one-salon-sql.ts",
        "scripts/cleanup-test-data-sql.ts",
      ]),
    );
  });

  it("każdy plik, który zmienia albo usuwa notifications, woła moduł kolejki", () => {
    const missing = touchingFiles(files).filter((rel) => !QUEUE_CALLS.test(files.find((f) => f.rel === rel)!.text));
    expect(missing).toEqual([]);
  });

  it.each([
    ["DELETE ORM", "await tx.delete(notifications).where(x);"],
    ["DELETE ORM przez schema.", "await tx.delete(schema.notifications).where(x);"],
    ["UPDATE SQL", 'await sql`UPDATE public.notifications SET message = 1`;'],
    ["DELETE SQL z cytowaną nazwą", 'await sql`DELETE FROM "public"."notifications" WHERE x`;'],
    ["zerowanie identyfikatora", "set({ providerMessageId: null })"],
    ["usunięcie salonu", "await db.delete(salons).where(x);"],
    ["usunięcie salonu przez schema.", "await db.delete(schema.salons).where(x);"],
    ["usunięcie konta ORM", "await db.delete(user).where(eq(user.id, id));"],
    ["usunięcie konta przez schema.", "await db.delete(schema.user).where(x);"],
    ["usunięcie konta SQL", 'await sql`DELETE FROM "user" WHERE id = ${id}`;'],
    ["usunięcie konta SQL z public.", "await sql`DELETE FROM public.user WHERE id = 1`;"],
    ["Better Auth deleteUser włączone", "user: { deleteUser: { enabled: true } },"],
    ["Better Auth deleteUser wyłączone (konfiguracja i tak do przeglądu)", "user: { deleteUser: { enabled: false } },"],
    [
      "Better Auth deleteUser z zagnieżdżonym obiektem przed enabled",
      "user: { deleteUser: { sendDeleteAccountVerification: async () => { await send(); }, enabled: true } },",
    ],
    ["Better Auth deleteUser z enabled z warunku", 'user: { deleteUser: { enabled: process.env.X === "1" } },'],
    ["Better Auth deleteUser wieloliniowo", "user: {\n  deleteUser: {\n    enabled: flag,\n  },\n},"],
  ])("nowy plik (%s) bez kolejki → wykryty", (_label, text) => {
    expect(touchingFiles([{ rel: "src/lib/server/retention/retention-12m.ts", text }])).toEqual([
      "src/lib/server/retention/retention-12m.ts",
    ]);
  });

  it.each([
    ["odczyt notifications", "await tx.select().from(notifications);"],
    ["tabela o podobnej nazwie", "await db.delete(userSessions).where(x); await sql`DELETE FROM user_sessions`;"],
    ["wywołanie klienta auth (nie konfiguracja)", "await authClient.deleteUser();"],
  ])("%s nie jest zmianą", (_label, text) => {
    expect(touchingFiles([{ rel: "src/x.ts", text }])).toEqual([]);
  });

  it.each([
    ["konfiguracja", "export const auth = betterAuth({ user: { deleteUser: { enabled: true } } });"],
    ["samo odwołanie (np. hook)", "const opts = { hooks: { before: [deleteUser] } };"],
    ["po komentarzu w tej samej linii kodu", "const a = 1; /* x */ const o = { deleteUser };"],
    ["po adresie z // w napisie", 'const u = "https://example.invalid/x"; const o = { deleteUser: {} };'],
  ])("src/lib/auth.ts: każde wystąpienie deleteUser poza komentarzem (%s) → wykryte", (_label, text) => {
    expect(touchingFiles([{ rel: AUTH_CONFIG, text }])).toEqual([AUTH_CONFIG]);
  });

  it.each([
    ["komentarz linii", "// deleteUser celowo wyłączone: kaskada konto → salon bez kolejki\nexport const x = 1;"],
    ["komentarz blokowy", "/**\n * deleteUser: { enabled: true } — nie włączać bez kolejki\n */\nexport const x = 1;"],
  ])("src/lib/auth.ts: deleteUser tylko w komentarzu (%s) → bez alarmu", (_label, text) => {
    expect(touchingFiles([{ rel: AUTH_CONFIG, text }])).toEqual([]);
  });

  it("src/lib/auth.ts nie włącza usuwania konta przez Better Auth (kaskada na salon bez kolejki)", () => {
    const auth = files.find((f) => f.rel === "src/lib/auth.ts");
    expect(auth).toBeDefined();
    expect(touchingFiles([auth!])).toEqual([]);
  });
});

/**
 * Zapis do kolejki (`sms_provider_deletions`) tylko w module kolejki, generatorach bloków SQL
 * i zadaniu retencji crona. Rola aplikacji ma na tabeli tylko SELECT i INSERT, ale kod spoza
 * `forSalon` (crony, system/**) łączy się rolą właściciela tabel i mógłby ją zmienić albo
 * wyczyścić. Oznaczanie próśb (UPDATE) i retencję wierszy (DELETE) robi wyłącznie procedura
 * ręczna (docs/runbook-krok-d.md, sekcja 10e).
 */
const WRITES_QUEUE: readonly RegExp[] = [
  /\.(insert|update|delete)\(\s*(schema\.)?smsProviderDeletions\s*\)/,
  /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+("?public"?\.)?"?sms_provider_deletions\b/i,
];

const QUEUE_WRITERS = [
  QUEUE_MODULE,
  "scripts/delete-one-salon-sql.ts",
  "scripts/cleanup-test-data-sql.ts",
  "src/lib/server/system/sms-retention.ts",
];

function queueWritingFiles(list: ReadonlyArray<{ rel: string; text: string }>): string[] {
  return list.filter((f) => !QUEUE_WRITERS.includes(f.rel) && WRITES_QUEUE.some((re) => re.test(f.text))).map((f) => f.rel);
}

describe("kolejka usunięć u dostawcy SMS — zapis tylko w module kolejki", () => {
  it("strażnik widzi zapis modułu kolejki (kontrola fałszywej zieleni)", () => {
    const queue = files.find((f) => f.rel === QUEUE_MODULE)!;
    expect(WRITES_QUEUE.some((re) => re.test(queue.text))).toBe(true);
  });

  it("lista dopuszczonych plików: każdy istnieje", () => {
    for (const rel of QUEUE_WRITERS) expect(files.some((f) => f.rel === rel), rel).toBe(true);
  });

  it("poza dopuszczonymi plikami nikt nie zapisuje do kolejki", () => {
    expect(queueWritingFiles(files)).toEqual([]);
  });

  it.each([
    ["insert ORM", "await db.insert(smsProviderDeletions).values(x);"],
    ["insert ORM przez schema.", "await db.insert(schema.smsProviderDeletions).values(x);"],
    ["update ORM", "await db.update(smsProviderDeletions).set({ requestedAt: new Date() });"],
    ["delete ORM", "await db.delete(smsProviderDeletions);"],
    ["INSERT SQL", "sql`INSERT INTO public.sms_provider_deletions (salon_id) VALUES (1)`"],
    ["INSERT SQL z cytowaną nazwą", 'sql`INSERT INTO "public"."sms_provider_deletions" VALUES (1)`'],
    ["UPDATE SQL", "sql`UPDATE sms_provider_deletions SET requested_at = now()`"],
    ["DELETE SQL", "sql`DELETE FROM sms_provider_deletions WHERE confirmed_at < now()`"],
    ["TRUNCATE SQL", "sql`TRUNCATE public.sms_provider_deletions`"],
  ])("nowy plik (%s) → wykryty", (_label, text) => {
    expect(queueWritingFiles([{ rel: "src/app/api/x/route.ts", text }])).toEqual(["src/app/api/x/route.ts"]);
  });

  it("odczyt kolejki nie jest zapisem", () => {
    expect(
      queueWritingFiles([{ rel: "src/x.ts", text: "await db.select().from(smsProviderDeletions); sql`SELECT count(*) FROM sms_provider_deletions`" }])
    ).toEqual([]);
  });
});
