// @vitest-environment node
/**
 * Zależności z wymuszoną wersją (pnpm.overrides) i pakiety zewnętrzne serwera.
 *
 * `unzipper` (zależność exceljs) bez górnej granicy mógłby po cichu przejść na
 * wersję główną z innym API, więc override ma trzymać się linii 0.12.
 * `exceljs` musi zostać poza paczką serwera (serverExternalPackages), bo
 * bundlowanie go z unzipperem psuje budowę.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";

const root = join(__dirname, "..", "..");

describe("override unzipper", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    pnpm?: { overrides?: Record<string, string> };
  };

  it("ma górną granicę (linia 0.12), nie samo >=", () => {
    const range = pkg.pnpm?.overrides?.unzipper ?? "";
    expect(range).toMatch(/^\^0\.12\.\d+$/);
  });

  it("lockfile rozwiązuje unzipper w linii 0.12", () => {
    const lock = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
    expect(lock).toMatch(/^ {2}unzipper@0\.12\.\d+:/m);
    expect(lock).not.toMatch(/^ {2}unzipper@(?!0\.12\.)\d/m);
  });
});

describe("next.config serverExternalPackages", () => {
  it("zawiera exceljs i sharp", () => {
    expect(nextConfig.serverExternalPackages).toEqual(
      expect.arrayContaining(["exceljs", "sharp"]),
    );
  });
});
