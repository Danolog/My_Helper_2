/**
 * Wyłączenie dziennika powiadomień (`recordNotification: false` w `sendEmail`)
 * wolno tylko w wysyłce newslettera (recenzja CRCO, LOW-R10): tam każda wysyłka
 * ma własny dziennik (newsletter + odbiorcy), a wpis na odbiorcę zalałby tabelę
 * `notifications`. Każde inne miejsce traciłoby ślad wysyłki do klientki salonu
 * (także salonu demo, w którym wysyłki są pomijane, ale nadal odnotowywane).
 *
 * Test czyta `src/**\/*.ts(x)` jako tekst, bez komentarzy (opis opcji w
 * `src/lib/email.ts` nie jest użyciem).
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(process.cwd(), "src");
const ALLOWED = ["src/app/api/newsletters/[id]/send/route.ts"];
const OPT_OUT = /recordNotification\s*:\s*false\b/;

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listSources(full));
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Bez komentarzy `//` i `/* … *\/`; napisy zostają (`"//"` w adresie to nie komentarz). */
function stripComments(source: string): string {
  return source.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (_match, literal: string | undefined) =>
    literal ?? " ",
  );
}

describe("recordNotification: false tylko w wysyłce newslettera (LOW-R10)", () => {
  const users = listSources(SRC)
    .filter((file) => OPT_OUT.test(stripComments(readFileSync(file, "utf8"))))
    .map((file) => relative(process.cwd(), file).split(sep).join("/"))
    .sort();

  it("wyłączenie dziennika występuje wyłącznie w dozwolonej trasie", () => {
    expect(users, "Nowe wyłączenie dziennika powiadomień: uzasadnij w recenzji i dopisz do ALLOWED").toEqual(ALLOWED);
  });

  it("komentarz z opcją nie jest użyciem, kod jest", () => {
    expect(OPT_OUT.test(stripComments("/** recordNotification: false */ send({});"))).toBe(false);
    expect(OPT_OUT.test(stripComments("// recordNotification: false\nsend({});"))).toBe(false);
    expect(OPT_OUT.test(stripComments('send({ to: "a//b", recordNotification: false });'))).toBe(true);
  });
});
