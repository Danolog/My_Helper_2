// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PHOTO_RECIPIENT_STATEMENT,
  PHOTO_RECIPIENT_STATEMENT_VERSION,
  PHOTO_UPLOAD_STATEMENTS,
  PHOTO_UPLOAD_STATEMENTS_VERSION,
  STATEMENT_VERSION_PATTERN,
} from "@/lib/visit-photos/staff-statements";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/**
 * Skrót treści każdej wersji. Zmiana tekstu bez nowego numeru wersji czerwieni ten test:
 * ślad zapisuje tylko numer, więc ten sam numer musi zawsze znaczyć ten sam tekst.
 * Nowa treść → nowy numer i nowy wpis tutaj (stary wpis zostaje w historii gita).
 */
const PINNED: Record<string, string> = {
  "zdjecie.dodanie.v1": "2ecaf863d9a4e140320a0c27057e5b8aa61a05db965d54940979e2333324433b",
  "zdjecie.adres.v1": "afd56db8ec6a1e11cf90a53677626d0b473329b94219edfc6fd3fdf6ac7e1f73",
};

describe("oświadczenia personelu przy zdjęciu wizyty", () => {
  it("treść oświadczeń przy dodaniu zdjęcia przypięta do numeru wersji", () => {
    expect(PHOTO_UPLOAD_STATEMENTS_VERSION).toBe("zdjecie.dodanie.v1");
    expect(sha256(JSON.stringify(PHOTO_UPLOAD_STATEMENTS))).toBe(PINNED[PHOTO_UPLOAD_STATEMENTS_VERSION]);
  });

  it("treść oświadczenia o adresie przypięta do numeru wersji", () => {
    expect(PHOTO_RECIPIENT_STATEMENT_VERSION).toBe("zdjecie.adres.v1");
    expect(sha256(PHOTO_RECIPIENT_STATEMENT)).toBe(PINNED[PHOTO_RECIPIENT_STATEMENT_VERSION]);
  });

  it("numery wersji różne i pasują do wzorca CHECK-ów migracji", () => {
    expect(PHOTO_UPLOAD_STATEMENTS_VERSION).not.toBe(PHOTO_RECIPIENT_STATEMENT_VERSION);
    for (const v of [PHOTO_UPLOAD_STATEMENTS_VERSION, PHOTO_RECIPIENT_STATEMENT_VERSION]) {
      expect(v).toMatch(STATEMENT_VERSION_PATTERN);
    }
  });

  it("wzorzec w kodzie = wzorzec w CHECK-ach migracji 0041", () => {
    const sql = readFileSync(join(process.cwd(), "drizzle/0041_visit_photo_audit.sql"), "utf8");
    const patterns = [...sql.matchAll(/statement_version" ~ '([^']+)'/g)].map((m) => m[1]);
    expect(patterns.length).toBeGreaterThanOrEqual(3);
    for (const p of patterns) expect(p).toBe(STATEMENT_VERSION_PATTERN.source);
  });

  it.each(["", "Zdjecie.v1", "zdjecie v1", "x".repeat(65), "zdjęcie.v1"])("wzorzec odrzuca %j", (bad) => {
    expect(bad).not.toMatch(STATEMENT_VERSION_PATTERN);
  });

  it("treści niepuste, bez znaczników i podwójnych spacji", () => {
    for (const text of [...Object.values(PHOTO_UPLOAD_STATEMENTS), PHOTO_RECIPIENT_STATEMENT]) {
      expect(text.trim().length).toBeGreaterThan(20);
      expect(text).not.toMatch(/[{}]|\s{2}/);
    }
  });
});
