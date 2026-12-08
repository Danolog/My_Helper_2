/**
 * Adres kopii publicznej zdjęcia wizyty (A3, migracja 0038) — jeden wzorzec dla aplikacji i bazy:
 * - przyjmuje dokładnie trzy prefiksy (dysk, GCS z domyślnym hostem, Blob) + folder salonu;
 * - odrzuca adres z obcym początkiem (inny host, ścieżka przed folderem, własny host GCS),
 *   cudzy salon, podfolder, query, sufiks Blob poza Blob, wielkie litery, id salonu nie-UUID;
 * - migracje 0038 i 0045 (ostatnia definicja funkcji wyzwalacza) zawierają DOKŁADNIE wyrażenie SQL
 *   zbudowane z tego samego wzorca.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isAnyVisitPhotoCopyUrl, isVisitPhotoCopyUrl, shouldBypassImageOptimizer, visitPhotoCopyUrlSqlExpression } from "@/lib/visit-photos/public-copy-url";

const SALON = "7d1e2f3a-4b5c-4d6e-8f70-1a2b3c4d5e6f";
const OTHER = "0a0b0c0d-1e1f-4a2b-9c3d-4e5f6a7b8c9d";
const ID = "3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b";
const GCS = "https://storage.googleapis.com/mh-media";
const BLOB = "https://abc123xyz.public.blob.vercel-storage.com";

describe("isVisitPhotoCopyUrl — zakotwiczony wzorzec kopii", () => {
  it.each([
    [`/uploads/zdjecia-wizyt/${SALON}/${ID}.jpg`],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID}.png`],
    [`${BLOB}/zdjecia-wizyt/${SALON}/${ID}.webp`],
    [`${BLOB}/zdjecia-wizyt/${SALON}/${ID}-Ab12.jpg`],
  ])("przyjmuje %s", (url) => {
    expect(isVisitPhotoCopyUrl(url, SALON)).toBe(true);
  });

  it.each([
    [`https://evil.example/zdjecia-wizyt/${SALON}/${ID}.jpg`, "obcy host"],
    [`https://evil.example/b/zdjecia-wizyt/${SALON}/${ID}.jpg`, "obcy host z segmentem jak zasobnik"],
    [`https://evil.example/${GCS}/zdjecia-wizyt/${SALON}/${ID}.jpg`, "nasz prefiks w ścieżce obcego hosta"],
    [`https://cdn.example/mh-media/zdjecia-wizyt/${SALON}/${ID}.jpg`, "własny host GCS_PUBLIC_BASE_URL"],
    [`x/uploads/zdjecia-wizyt/${SALON}/${ID}.jpg`, "dowolny początek przed /uploads/"],
    [`/uploads/x/zdjecia-wizyt/${SALON}/${ID}.jpg`, "ścieżka przed folderem"],
    [`http://storage.googleapis.com/mh-media/zdjecia-wizyt/${SALON}/${ID}.jpg`, "http"],
    [`https://storage.googleapis.com.evil.example/mh-media/zdjecia-wizyt/${SALON}/${ID}.jpg`, "host z doklejką"],
    [`https://storage.googleapis.com/a/b/zdjecia-wizyt/${SALON}/${ID}.jpg`, "dwa segmenty zasobnika"],
    [`https://evil.public.blob.vercel-storage.com.evil.example/zdjecia-wizyt/${SALON}/${ID}.jpg`, "host Blob z doklejką"],
    [`${GCS}/zdjecia-wizyt/${OTHER}/${ID}.jpg`, "cudzy salon"],
    [`${GCS}/zdjecia-wizyt/${SALON}/x/${ID}.jpg`, "podfolder"],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID}.jpg?x=1`, "query"],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID}-Ab12.jpg`, "sufiks Blob w GCS"],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID}.gif`, "gif"],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID.toUpperCase()}.jpg`, "wielkie litery (operator ~ rozróżnia)"],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID}.jpg\n`, "znak nowej linii na końcu"],
  ])("odrzuca %s (%s)", (url) => {
    expect(isVisitPhotoCopyUrl(url, SALON)).toBe(false);
  });

  it("id salonu nie-UUID albo wielkimi literami (wstrzyknięcie regexu) i nie-string → false", () => {
    const url = `${GCS}/zdjecia-wizyt/${SALON}/${ID}.jpg`;
    expect(isVisitPhotoCopyUrl(url, ".*")).toBe(false);
    expect(isVisitPhotoCopyUrl(url, SALON.toUpperCase())).toBe(false);
    expect(isVisitPhotoCopyUrl(null, SALON)).toBe(false);
    expect(isVisitPhotoCopyUrl(42, SALON)).toBe(false);
  });
});

describe("visitPhotoCopyUrlSqlExpression — ten sam wzorzec w migracjach 0038 i 0045", () => {
  const expr = visitPhotoCopyUrlSqlExpression("NEW.salon_id::text");

  it("wyrażenie jest zakotwiczone i wstawia id salonu w każdym prefiksie", () => {
    expect(expr.startsWith("('^(")).toBe(true);
    expect(expr.endsWith(")$')")).toBe(true);
    expect(expr.split(" || NEW.salon_id::text || ")).toHaveLength(4);
  });

  it.each([["drizzle/0038_visit_photo_consents.sql"], ["drizzle/0045_restore_visit_photo_guards.sql"]])(
    "wyzwalacz gallery_photos_consent_guard używa dokładnie tego wyrażenia (%s)",
    (migration) => {
      const sql = readFileSync(join(process.cwd(), migration), "utf8");
      expect(sql).toContain(`NEW.after_photo_url !~ ${expr} THEN`);
    },
  );

  it("wartość po podstawieniu id salonu działa jak wzorzec aplikacji", () => {
    // Złożenie literałów SQL tak, jak zrobi to Postgres (|| na tekstach), i porównanie z JS.
    const pattern = expr
      .slice(1, -1)
      .split(" || NEW.salon_id::text || ")
      .map((lit) => lit.slice(1, -1).replaceAll("''", "'"))
      .join(SALON);
    const re = new RegExp(pattern);
    for (const url of [`${GCS}/zdjecia-wizyt/${SALON}/${ID}.jpg`, `https://evil.example/zdjecia-wizyt/${SALON}/${ID}.jpg`]) {
      expect(re.test(url)).toBe(isVisitPhotoCopyUrl(url, SALON));
    }
  });
});

describe("shouldBypassImageOptimizer — kopie zdjęć wizyt omijają /_next/image", () => {
  it.each([
    [`/uploads/zdjecia-wizyt/${SALON}/${ID}.jpg`],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID}.png`],
    [`${GCS}/zdjecia-wizyt/${OTHER}/${ID}.webp`],
    [`${BLOB}/zdjecia-wizyt/${SALON}/${ID}-Ab12.jpg`],
  ])("kopia %s jest wyświetlana bez optymalizatora", (url) => {
    expect(shouldBypassImageOptimizer(url)).toBe(true);
    expect(isAnyVisitPhotoCopyUrl(url)).toBe(true);
  });

  it.each([
    [`${GCS}/gallery/${SALON}/${ID}.jpg`, "zwykłe zdjęcie galerii (GCS)"],
    [`/uploads/gallery/${ID}.jpg`, "zwykłe zdjęcie galerii (dysk)"],
    [`${BLOB}/gallery/${ID}.jpg`, "zwykłe zdjęcie galerii (Blob)"],
    [`https://evil.example/zdjecia-wizyt/${SALON}/${ID}.jpg`, "obcy host"],
    [`${GCS}/zdjecia-wizyt/${SALON}/${ID}.jpg?x=1`, "query"],
    [`${GCS}/zdjecia-wizyt/not-a-uuid/${ID}.jpg`, "salon nie-UUID"],
    ["", "pusty adres"],
  ])("%s (%s) zostaje optymalizowane", (url) => {
    expect(shouldBypassImageOptimizer(url)).toBe(false);
  });

  it("null i undefined (brak zdjęcia) nie omijają optymalizatora ani nie rzucają", () => {
    expect(shouldBypassImageOptimizer(null)).toBe(false);
    expect(shouldBypassImageOptimizer(undefined)).toBe(false);
  });
});
