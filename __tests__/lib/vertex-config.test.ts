// @vitest-environment node
/**
 * checkVertexConfig() — wspólna kontrola konfiguracji Vertex AI dla
 * getChatModel() i diagnostyki. Identyfikatory projektu fikcyjne.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkVertexConfig, GCP_PROJECT_ID_PATTERN } from "@/lib/ai/vertex-config";

const PROJECT = "example-project-1";

describe("checkVertexConfig", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("poprawny projekt, bez klucza w pliku => ok z projektem", () => {
    expect(checkVertexConfig({ GOOGLE_VERTEX_PROJECT: PROJECT })).toEqual({ ok: true, project: PROJECT });
  });

  it("brak projektu => missing_project", () => {
    expect(checkVertexConfig({})).toEqual({ ok: false, reason: "missing_project" });
  });

  it("pusty projekt => missing_project", () => {
    expect(checkVertexConfig({ GOOGLE_VERTEX_PROJECT: "" })).toEqual({ ok: false, reason: "missing_project" });
  });

  it.each([
    ["wielkie litery", "Example-Project-1"],
    ["za krótki", "abc"],
    ["łącznik na końcu", "example-project-"],
    ["cyfra na początku", "1example-project"],
    ["ukośnik w środku", "example/project"],
    ["znak zapytania", "example-project?x=1"],
    ["za długi (31 znaków)", "a".repeat(31)],
  ])("projekt spoza formatu (%s) => invalid_project", (_name, project) => {
    expect(checkVertexConfig({ GOOGLE_VERTEX_PROJECT: project })).toEqual({
      ok: false,
      reason: "invalid_project",
    });
  });

  it("granice długości: 6 i 30 znaków przechodzą", () => {
    expect(checkVertexConfig({ GOOGLE_VERTEX_PROJECT: "abcdef" }).ok).toBe(true);
    expect(checkVertexConfig({ GOOGLE_VERTEX_PROJECT: "a".repeat(30) }).ok).toBe(true);
  });

  it.each([["GOOGLE_APPLICATION_CREDENTIALS"], ["google_application_credentials"]])(
    "ustawione %s => key_file_credentials mimo poprawnego projektu",
    (name) => {
      expect(checkVertexConfig({ [name]: "/tmp/key.json", GOOGLE_VERTEX_PROJECT: PROJECT })).toEqual({
        ok: false,
        reason: "key_file_credentials",
      });
    },
  );

  it("kolejność: klucz w pliku wygrywa z brakiem projektu i ze złym formatem", () => {
    expect(checkVertexConfig({ GOOGLE_APPLICATION_CREDENTIALS: "/tmp/key.json" })).toEqual({
      ok: false,
      reason: "key_file_credentials",
    });
    expect(
      checkVertexConfig({ GOOGLE_APPLICATION_CREDENTIALS: "/tmp/key.json", GOOGLE_VERTEX_PROJECT: "Bad/Project" }),
    ).toEqual({ ok: false, reason: "key_file_credentials" });
  });

  it("pusty napis w zmiennej klucza nie wyłącza AI", () => {
    expect(
      checkVertexConfig({ GOOGLE_APPLICATION_CREDENTIALS: "", GOOGLE_VERTEX_PROJECT: PROJECT }),
    ).toEqual({ ok: true, project: PROJECT });
  });

  it("wynik odmowy nie zawiera wartości projektu", () => {
    const result = checkVertexConfig({ GOOGLE_VERTEX_PROJECT: "Marker-Project-7731" });
    expect(JSON.stringify(result)).not.toContain("Marker-Project-7731");
  });

  it("bez argumentu czyta process.env", () => {
    vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS", undefined);
    vi.stubEnv("google_application_credentials", undefined);
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", PROJECT);
    expect(checkVertexConfig()).toEqual({ ok: true, project: PROJECT });
    vi.stubEnv("GOOGLE_VERTEX_PROJECT", "");
    expect(checkVertexConfig()).toEqual({ ok: false, reason: "missing_project" });
  });

  it("wzorzec jest zakotwiczony na obu końcach", () => {
    expect(GCP_PROJECT_ID_PATTERN.source.startsWith("^")).toBe(true);
    expect(GCP_PROJECT_ID_PATTERN.source.endsWith("$")).toBe(true);
  });
});

describe("vertex-config.ts: moduł bez importów", () => {
  const SOURCE = readFileSync(join(process.cwd(), "src/lib/ai/vertex-config.ts"), "utf8");

  /**
   * Import statyczny (na początku linii), dynamiczny, `require` i re-eksport
   * z innego modułu. Słowo „importów” w komentarzu nie jest importem.
   */
  const ANY_IMPORT =
    /^\s*import[\s{*"'`]|\bimport\s*\(|\brequire\s*\(|^\s*export\s[^;]*\bfrom\s*["'`]/m;

  it("kontrola: wzorzec łapie każdą postać importu i pomija komentarz", () => {
    expect(ANY_IMPORT.test(`import { x } from "y";`)).toBe(true);
    expect(ANY_IMPORT.test(`import type { X } from "y";`)).toBe(true);
    expect(ANY_IMPORT.test(`import "y";`)).toBe(true);
    expect(ANY_IMPORT.test(`import * as y from "y";`)).toBe(true);
    expect(ANY_IMPORT.test(`const x = 1;\nimport { y } from "y";`)).toBe(true);
    expect(ANY_IMPORT.test(`const m = await import("y");`)).toBe(true);
    expect(ANY_IMPORT.test(`const m = require("y");`)).toBe(true);
    expect(ANY_IMPORT.test(`export { x } from "y";`)).toBe(true);
    expect(ANY_IMPORT.test(`export const x = 1;`)).toBe(false);
    expect(ANY_IMPORT.test(` * Moduł celowo bez importów.`)).toBe(false);
  });

  it("w pliku nie ma ani jednego importu", () => {
    expect(SOURCE).not.toMatch(ANY_IMPORT);
  });
});
