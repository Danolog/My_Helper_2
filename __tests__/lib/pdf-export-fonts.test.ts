/**
 * Prawdziwe pliki czcionek z `public/fonts/` i prawdziwy jsPDF (bez atrap):
 * sumy sha256 plików (podmiana pliku nie przejdzie po cichu), base64 liczone
 * porcjami równe `Buffer.toString("base64")` dla plików > 32 768 bajtów oraz
 * PDF z osadzoną czcionką i mapą „ł” → glif.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const FONTS_DIR = path.resolve(__dirname, "../../public/fonts");

/** Sumy z opisu PR #570 (pobranie z repozytorium Noto Sans). */
const FONT_SHA256: Record<string, string> = {
  "NotoSans-Regular.ttf": "f3961a9cde016d41a4879aecda1474d3a36d6bf54fa0e4643de029cc2248b0e8",
  "NotoSans-Bold.ttf": "87cb2d84472a7d66da659ee47b6cdb9552326e8c128245231f191b6ac72529d9",
  "OFL.txt": "cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a",
};

/** Granica porcji w `arrayBufferToBase64` (`src/lib/pdf-export.ts`). */
const BASE64_CHUNK_SIZE = 0x8000;

const captured = vi.hoisted(() => ({
  vfs: [] as Array<[string, string]>,
  output: [] as string[],
}));

// Prawdziwy jsPDF; podmieniony tylko zapis pliku (w testach nie ma pobierania),
// a VFS jest podglądany, żeby porównać base64.
vi.mock("jspdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("jspdf")>();
  const RealJsPDF = actual.default;
  class CapturingJsPDF extends RealJsPDF {
    constructor(...args: ConstructorParameters<typeof RealJsPDF>) {
      super(...args);
      const addFileToVFS = this.addFileToVFS.bind(this);
      this.addFileToVFS = (name: string, data: string) => {
        captured.vfs.push([name, data]);
        return addFileToVFS(name, data);
      };
      this.save = ((() => {
        captured.output.push(this.output());
        return this;
      }) as unknown) as typeof this.save;
    }
  }
  return { ...actual, default: CapturingJsPDF };
});

const mocks = vi.hoisted(() => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("sonner", () => ({ toast: mocks.toast }));

function readFont(fileName: string): Buffer {
  return readFileSync(path.join(FONTS_DIR, fileName));
}

beforeEach(() => {
  captured.vfs.length = 0;
  captured.output.length = 0;
  mocks.logger.warn.mockReset();
  mocks.logger.error.mockReset();
  mocks.toast.error.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("public/fonts — pliki czcionek", () => {
  it.each(Object.entries(FONT_SHA256))("%s ma sumę sha256 z opisu PR", (fileName, sha256) => {
    expect(createHash("sha256").update(readFont(fileName)).digest("hex")).toBe(sha256);
  });
});

describe("generateReportPDF — prawdziwy jsPDF i prawdziwe pliki TTF", () => {
  it("base64 z porcji równe Buffer.toString, PDF z osadzoną czcionką i literą „ł”", async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      const bytes = readFont(path.basename(url));
      return new Response(new Uint8Array(bytes), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const { generateReportPDF } = await import("@/lib/pdf-export");
    await generateReportPDF({
      title: "Raport zażółć gęślą jaźń",
      tables: [{ title: "Usługi", headers: ["Usługa", "Kwota"], rows: [["Strzyżenie", "120,00 zł"]] }],
      filename: "raport.pdf",
    });

    expect(mocks.logger.warn).not.toHaveBeenCalled();
    expect(mocks.logger.error).not.toHaveBeenCalled();
    expect(mocks.toast.error).not.toHaveBeenCalled();

    expect(captured.vfs.map(([name]) => name)).toEqual(["NotoSans-Regular.ttf", "NotoSans-Bold.ttf"]);
    for (const [name, base64] of captured.vfs) {
      const bytes = readFont(name);
      // Kilka porcji: błąd na granicy porcji zmieniłby wynik.
      expect(bytes.length).toBeGreaterThan(BASE64_CHUNK_SIZE * 2);
      expect(base64).toBe(bytes.toString("base64"));
    }

    // jsPDF nie rzuca przy złej czcionce, tylko pisze do konsoli (PubSub Error).
    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/PubSub/);

    expect(captured.output).toHaveLength(1);
    const pdf = captured.output[0]!;
    expect(pdf.match(/\/FontFile2/g)).toHaveLength(2);
    expect(pdf).toMatch(/\/ToUnicode/);
    expect(pdf.toLowerCase()).toContain("<0142>");
  });
});
