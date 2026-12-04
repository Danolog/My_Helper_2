import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { detectColumns } from "@/lib/client-import/columns";
import { ImportReadError, READER_LIMITS, readImportFile } from "@/lib/client-import/readers";
import { cellValueToText, checkXlsxContainer, readXlsxBytes } from "@/lib/client-import/readers/xlsx";

async function toBytes(wb: ExcelJS.Workbook): Promise<Uint8Array> {
  return new Uint8Array(await wb.xlsx.writeBuffer());
}

async function codeOf(fn: () => unknown): Promise<string | undefined> {
  try {
    await fn();
  } catch (e) {
    expect(e).toBeInstanceOf(ImportReadError);
    expect((e as ImportReadError).message).toBe((e as ImportReadError).code);
    return (e as ImportReadError).code;
  }
  return undefined;
}

async function sampleWorkbook(): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Klientki");
  ws.addRow(["Imię", "Nazwisko", "Telefon", "E-mail", "Saldo", "Ostatnia wizyta"]);
  ws.addRow(["Żaneta", "Łęcka", "0048600700800", "zaneta@example.com", 1234.5, new Date(Date.UTC(2024, 0, 15))]);
  ws.addRow([]); // pusty wiersz w środku — pomijany
  const r = ws.addRow(["Ola", "Nowak", 600700800, null, 0.1 + 0.2, null]);
  r.getCell(5).value = { formula: "0.1+0.2", result: 0.30000000000000004 };
  const z = ws.addRow(["Ewa", { richText: [{ text: "Kowal" }, { text: "ska" }] }, 48600700800, null, null, null]);
  z.getCell(3).numFmt = "0000000000000";
  z.getCell(4).value = { text: "ewa@example.com", hyperlink: "mailto:ewa@example.com" };
  const f = ws.addRow(["Iga", null, null, null, null, null]);
  f.getCell(2).value = { formula: "A6&\"ska\"", result: "Igowska" };
  wb.addWorksheet("Inne").addRow(["Nazwa", "Numer"]);
  return toBytes(wb);
}

describe("XLSX przez exceljs", () => {
  it("pierwszy arkusz, wartości jako tekst, zera wiodące i liczby bez straty", async () => {
    const t = await readXlsxBytes(await sampleWorkbook());
    expect(t.sheetNames).toEqual(["Klientki", "Inne"]);
    expect(t.sheetIndex).toBe(0);
    expect(t.headers).toEqual(["Imię", "Nazwisko", "Telefon", "E-mail", "Saldo", "Ostatnia wizyta"]);
    expect(t.rows).toEqual([
      ["Żaneta", "Łęcka", "0048600700800", "zaneta@example.com", "1234.5", "2024-01-15"],
      ["Ola", "Nowak", "600700800", "", "0.3", ""],
      ["Ewa", "Kowalska", "0048600700800", "ewa@example.com", "", ""],
      ["Iga", "Igowska", "", "", "", ""],
    ]);
    expect(detectColumns(t.headers, t.rows).slice(0, 4).map((m) => m.field)).toEqual([
      "firstName",
      "lastName",
      "phone",
      "email",
    ]);
  });

  it("formuła → zapisany wynik, nigdy treść formuły", async () => {
    const t = await readXlsxBytes(await sampleWorkbook());
    expect(JSON.stringify(t)).not.toContain("0.1+0.2");
    expect(JSON.stringify(t)).not.toContain("A6&");
  });

  it("wybór arkusza (sheetIndex)", async () => {
    const t = await readXlsxBytes(await sampleWorkbook(), { sheetIndex: 1 });
    expect(t.headers).toEqual(["Nazwa", "Numer"]);
    expect(t.rows).toEqual([]);
  });

  it("sheetIndex poza zakresem → UNREADABLE_FILE", async () => {
    const bytes = await sampleWorkbook();
    expect(await codeOf(() => readXlsxBytes(bytes, { sheetIndex: 5 }))).toBe("UNREADABLE_FILE");
    expect(await codeOf(() => readXlsxBytes(bytes, { sheetIndex: -1 }))).toBe("UNREADABLE_FILE");
  });

  it("readImportFile ładuje XLSX (dynamiczny import exceljs)", async () => {
    const bytes = await sampleWorkbook();
    const t = await readImportFile({ name: "Eksport.XLSX", size: bytes.length, arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer });
    expect(t.source).toBe("xlsx");
    expect(t.rows).toHaveLength(4);
  });

  it("2000 wierszy danych przechodzi, 2001 → TOO_MANY_ROWS", async () => {
    const build = async (n: number) => {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("A");
      ws.addRow(["Imię"]);
      for (let i = 0; i < n; i += 1) ws.addRow([`K${i}`]);
      return toBytes(wb);
    };
    expect((await readXlsxBytes(await build(READER_LIMITS.maxRows))).rows).toHaveLength(2000);
    const tooMany = await build(READER_LIMITS.maxRows + 1);
    expect(await codeOf(() => readXlsxBytes(tooMany))).toBe("TOO_MANY_ROWS");
  });

  it("komórka za kolumną limitu → TOO_MANY_COLUMNS", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("A");
    ws.addRow(["Imię"]);
    ws.getCell(2, READER_LIMITS.maxColumns + 1).value = "x";
    const bytes = await toBytes(wb);
    expect(await codeOf(() => readXlsxBytes(bytes))).toBe("TOO_MANY_COLUMNS");
  });

  it("pusty arkusz → EMPTY_FILE", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("A");
    const bytes = await toBytes(wb);
    expect(await codeOf(() => readXlsxBytes(bytes))).toBe("EMPTY_FILE");
  });

  it("ponad 5 MB → FILE_TOO_LARGE przed rozpakowaniem", async () => {
    const big = new Uint8Array(READER_LIMITS.maxTabularBytes + 1);
    big[0] = 0x50;
    big[1] = 0x4b;
    expect(await codeOf(() => readXlsxBytes(big))).toBe("FILE_TOO_LARGE");
  });
});

/** Minimalny ZIP: jeden wpis w katalogu centralnym z podanymi rozmiarami. */
function fakeZip(entries: { size: number; compressed?: number }[], opts: { entryCountOverride?: number } = {}): Uint8Array {
  const parts: number[] = [0x50, 0x4b, 0x03, 0x04, ...new Array(26).fill(0)];
  const cdOffset = parts.length;
  const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
  const le16 = (n: number) => [n & 0xff, (n >>> 8) & 0xff];
  for (const e of entries) {
    const h = new Array(46).fill(0);
    h.splice(0, 4, ...le32(0x02014b50));
    h.splice(20, 4, ...le32(e.compressed ?? 100));
    h.splice(24, 4, ...le32(e.size));
    parts.push(...h);
  }
  const eocd = new Array(22).fill(0);
  eocd.splice(0, 4, ...le32(0x06054b50));
  const count = opts.entryCountOverride ?? entries.length;
  eocd.splice(8, 2, ...le16(count));
  eocd.splice(10, 2, ...le16(count));
  eocd.splice(16, 4, ...le32(cdOffset));
  parts.push(...eocd);
  return new Uint8Array(parts);
}

describe("ochrona przed spreparowanym XLSX (przed exceljs)", () => {
  it("prawdziwy plik z exceljs przechodzi kontrolę kontenera", async () => {
    expect(() => checkXlsxContainer(new Uint8Array(0))).toThrow(ImportReadError);
    const bytes = await sampleWorkbook();
    expect(() => checkXlsxContainer(bytes)).not.toThrow();
  });

  it("„bomba zip”: suma po rozpakowaniu ponad limit → XLSX_TOO_LARGE_UNPACKED", async () => {
    const half = Math.floor(READER_LIMITS.maxXlsxUnpackedBytes / 2) + 1;
    expect(await codeOf(() => checkXlsxContainer(fakeZip([{ size: half }, { size: half }])))).toBe("XLSX_TOO_LARGE_UNPACKED");
    expect(await codeOf(() => readXlsxBytes(fakeZip([{ size: READER_LIMITS.maxXlsxUnpackedBytes + 1 }])))).toBe(
      "XLSX_TOO_LARGE_UNPACKED"
    );
  });

  it("ZIP64 (rozmiar 0xFFFFFFFF) i za dużo wpisów → XLSX_TOO_LARGE_UNPACKED", async () => {
    expect(await codeOf(() => checkXlsxContainer(fakeZip([{ size: 0xffffffff }])))).toBe("XLSX_TOO_LARGE_UNPACKED");
    expect(
      await codeOf(() => checkXlsxContainer(fakeZip([], { entryCountOverride: READER_LIMITS.maxXlsxEntries + 1 })))
    ).toBe("XLSX_TOO_LARGE_UNPACKED");
  });

  it("katalog centralny wskazuje poza plik → UNREADABLE_FILE", async () => {
    expect(await codeOf(() => checkXlsxContainer(fakeZip([], { entryCountOverride: 3 })))).toBe("UNREADABLE_FILE");
  });

  it("stary .xls / XLSX z hasłem (OLE) → XLS_NOT_SUPPORTED; nie-ZIP → UNREADABLE_FILE", async () => {
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(40).fill(0)]);
    expect(await codeOf(() => readXlsxBytes(ole))).toBe("XLS_NOT_SUPPORTED");
    expect(await codeOf(() => readXlsxBytes(new TextEncoder().encode("Imię;Telefon\nAnia;600700800\n")))).toBe(
      "UNREADABLE_FILE"
    );
  });

  it("uszkodzony ZIP z poprawnym katalogiem → UNREADABLE_FILE (bez komunikatu biblioteki)", async () => {
    expect(await codeOf(() => readXlsxBytes(fakeZip([{ size: 10 }])))).toBe("UNREADABLE_FILE");
  });
});

describe("cellValueToText", () => {
  it("typy wartości", () => {
    expect(cellValueToText(null)).toBe("");
    expect(cellValueToText(undefined)).toBe("");
    expect(cellValueToText(true)).toBe("TRUE");
    expect(cellValueToText(600700800)).toBe("600700800");
    expect(cellValueToText(600700800, "000000000000")).toBe("000600700800");
    expect(cellValueToText(12.5, "0")).toBe("12.5");
    expect(cellValueToText(1e22)).toBe("10000000000000000000000");
    expect(cellValueToText(Number.NaN)).toBe("");
    expect(cellValueToText(new Date(Date.UTC(2024, 4, 3, 14, 30)))).toBe("2024-05-03 14:30");
    expect(cellValueToText(new Date(Number.NaN))).toBe("");
    expect(cellValueToText({ error: "#N/A" } as never)).toBe("");
    expect(cellValueToText({ formula: "A1" } as never)).toBe("");
    expect(cellValueToText({ sharedFormula: "A1", result: 7 } as never)).toBe("7");
  });
});
