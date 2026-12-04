// @vitest-environment node
/**
 * Flaga importu klientek (decyzja Ethana 2026-12-04, wariant C, warunki 1–4):
 * przełącznik `CLIENT_IMPORT_E2E` działa tylko jako dokładnie "1" i tylko
 * poza hostingiem. Na Cloud Run (`K_SERVICE`) i Vercelu (`VERCEL=1`) flaga jest
 * false niezależnie od zmiennej — także na produkcji bez zmiennej (warunek 7
 * po stronie serwera; smoke przeglądarkowy na produkcji to osobny test).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isClientImportEnabled } from "@/lib/server/client-import-flag";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isClientImportEnabled — przełącznik tylko poza hostingiem", () => {
  it("warunek 1: brak CLIENT_IMPORT_E2E → false", () => {
    expect(isClientImportEnabled({})).toBe(false);
  });

  it("warunek 2: CLIENT_IMPORT_E2E=1 na Cloud Run (K_SERVICE) → false", () => {
    expect(isClientImportEnabled({ CLIENT_IMPORT_E2E: "1", K_SERVICE: "my-helper" })).toBe(false);
  });

  it("warunek 3: CLIENT_IMPORT_E2E=1 na Vercelu (VERCEL=1) → false", () => {
    expect(isClientImportEnabled({ CLIENT_IMPORT_E2E: "1", VERCEL: "1" })).toBe(false);
  });

  it.each(["true", "yes", " 1", "1 ", "", "0", "on", "TRUE", "01"])(
    'warunek 4: CLIENT_IMPORT_E2E=%j poza hostingiem → false (tylko dokładnie "1")',
    (value) => {
      expect(isClientImportEnabled({ CLIENT_IMPORT_E2E: value })).toBe(false);
    }
  );

  it('warunek 4: CLIENT_IMPORT_E2E="1" poza hostingiem (serwer E2E w CI, dev) → true', () => {
    expect(isClientImportEnabled({ CLIENT_IMPORT_E2E: "1" })).toBe(true);
  });

  it("NODE_ENV nie jest kryterium: production bez hostingu z przełącznikiem → true, z hostingiem → false", () => {
    expect(isClientImportEnabled({ CLIENT_IMPORT_E2E: "1", NODE_ENV: "production" })).toBe(true);
    expect(
      isClientImportEnabled({ CLIENT_IMPORT_E2E: "1", NODE_ENV: "production", K_SERVICE: "my-helper" })
    ).toBe(false);
  });

  it("produkcja Cloud Run bez zmiennej → false", () => {
    expect(isClientImportEnabled({ K_SERVICE: "my-helper", NODE_ENV: "production" })).toBe(false);
  });

  it("domyślnie czyta process.env serwera", () => {
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("K_SERVICE", undefined);
    vi.stubEnv("CLIENT_IMPORT_E2E", undefined);
    expect(isClientImportEnabled()).toBe(false);
    vi.stubEnv("CLIENT_IMPORT_E2E", "1");
    expect(isClientImportEnabled()).toBe(true);
    vi.stubEnv("K_SERVICE", "my-helper");
    expect(isClientImportEnabled()).toBe(false);
  });
});
