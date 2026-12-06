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

/** Zmiana albo usunięcie wierszy notifications (ORM i SQL) oraz usunięcie salonu. */
const TOUCHES_NOTIFICATIONS: readonly RegExp[] = [
  /\.(delete|update)\(\s*notifications\s*\)/,
  /\b(DELETE\s+FROM|UPDATE|TRUNCATE)\s+(public\.)?"?notifications\b/i,
  /providerMessageId\s*:\s*null/,
  /provider_message_id\s*=\s*NULL/i,
  /\.delete\(\s*salons\s*\)/,
  /\bDELETE\s+FROM\s+(public\.)?"?salons\b/i,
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

/** Pliki zmieniające albo usuwające notifications. */
function touchingFiles(list: ReadonlyArray<{ rel: string; text: string }>): string[] {
  return list.filter((f) => f.rel !== QUEUE_MODULE && TOUCHES_NOTIFICATIONS.some((re) => re.test(f.text))).map((f) => f.rel);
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
    ["UPDATE SQL", 'await sql`UPDATE public.notifications SET message = 1`;'],
    ["zerowanie identyfikatora", "set({ providerMessageId: null })"],
    ["usunięcie salonu", "await db.delete(salons).where(x);"],
  ])("nowy plik (%s) bez kolejki → wykryty", (_label, text) => {
    expect(touchingFiles([{ rel: "src/lib/server/retention/retention-12m.ts", text }])).toEqual([
      "src/lib/server/retention/retention-12m.ts",
    ]);
  });

  it("odczyt notifications nie jest zmianą", () => {
    expect(touchingFiles([{ rel: "src/x.ts", text: "await tx.select().from(notifications);" }])).toEqual([]);
  });
});
