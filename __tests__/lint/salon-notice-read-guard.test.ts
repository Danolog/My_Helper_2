// @vitest-environment node
// Strażnik odczytu informacji salonu o przetwarzaniu danych.
//
// 1. Stan akceptacji informacji hostowanej (`settingsJson.hostedNotice`) czyta wyłącznie
//    `readHostedNoticeAcceptance` (src/lib/legal/salon-notice/hosted.ts). Po wycofaniu klucz
//    istnieje z wartością null, więc `'hostedNotice' in settings` albo własne parsowanie
//    pokazałyby informację wycofaną. Stała `SALON_HOSTED_NOTICE_KEY` i identyfikator
//    `hostedNotice` mogą stać tylko w czytniku i trasie zapisu.
// 2. Adres informacji wybiera wyłącznie `src/lib/server/salon-privacy-notice.ts` (własny,
//    potem hostowany). Kto czyta `privacyNoticeUrl` sam (`SALON_PRIVACY_NOTICE_KEY`), gubi
//    adres hostowany. Poza resolverem tylko definicja i zapis właściciela (PUT
//    /api/salons/[id]). Walidacja wpisu (`parseSalonPrivacyNoticeUrl` w panelu i schemacie)
//    niczego nie czyta z ustawień, więc jej nie ograniczamy.
//
// Skan tekstu plików .ts i .tsx w src (komentarze też się liczą). Testy poza zakresem.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");

interface Rule {
  name: string;
  pattern: RegExp;
  allowed: string[];
}

export const RULES: Rule[] = [
  {
    name: "stan akceptacji informacji hostowanej",
    pattern: /(?<![\w$])(?:SALON_HOSTED_NOTICE_KEY|hostedNotice)(?![\w$])/,
    allowed: ["src/lib/legal/salon-notice/hosted.ts", "src/app/api/salon/hosted-notice/route.ts"],
  },
  {
    name: "własny adres informacji salonu",
    pattern: /(?<![\w$])SALON_PRIVACY_NOTICE_KEY(?![\w$])/,
    allowed: [
      "src/lib/consents/salon-notice.ts",
      "src/lib/server/salon-privacy-notice.ts",
      "src/app/api/salons/[id]/route.ts",
    ],
  },
];

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

export function filesMatching(files: Array<{ file: string; text: string }>, pattern: RegExp): string[] {
  return files.filter((f) => pattern.test(f.text)).map((f) => f.file);
}

const files = walk(path.join(ROOT, "src")).map((abs) => ({
  file: path.relative(ROOT, abs).split(path.sep).join("/"),
  text: fs.readFileSync(abs, "utf8"),
}));

describe("odczyt informacji salonu tylko przez wspólne funkcje", () => {
  for (const rule of RULES) {
    it(`${rule.name}: tylko w plikach z listy`, () => {
      const outside = filesMatching(files, rule.pattern).filter((f) => !rule.allowed.includes(f));
      expect(outside, "użyj readHostedNoticeAcceptance / resolveSalonPrivacyNotice").toEqual([]);
    });

    it(`${rule.name}: lista nie gnije (każdy plik istnieje i używa wzorca)`, () => {
      const matched = new Set(filesMatching(files, rule.pattern));
      expect(rule.allowed.filter((f) => !matched.has(f))).toEqual([]);
    });
  }

  it("bony biorą adres z resolvera", () => {
    const vouchers = files.find((f) => f.file === "src/lib/server/vouchers.ts");
    expect(vouchers?.text).toContain("resolveNoticeFromRow(");
  });
});

describe("wzorce strażnika", () => {
  const [hosted, own] = RULES;

  it.each([
    ["settings.hostedNotice != null", true],
    ["'hostedNotice' in settings", true],
    ["sql`'{hostedNotice}'`", true],
    ["SALON_HOSTED_NOTICE_KEY", true],
    ["readHostedNoticeAcceptance(settings)", false],
    ["buildHostedSalonNotice(id, row)", false],
    ["/api/salon/hosted-notice", false],
  ])("hostedNotice: %s → %s", (text, hit) => {
    expect(hosted!.pattern.test(text)).toBe(hit);
  });

  it.each([
    ["settings[SALON_PRIVACY_NOTICE_KEY]", true],
    ["parseSalonPrivacyNoticeUrl(x)", false],
    ["readSalonPrivacyNoticeUrl(id)", false],
    ["resolveNoticeFromRow(id, row)", false],
  ])("privacyNoticeUrl: %s → %s", (text, hit) => {
    expect(own!.pattern.test(text)).toBe(hit);
  });
});
