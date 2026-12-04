import { describe, expect, it, vi } from "vitest";
import { detectColumns } from "@/lib/client-import/columns";
import {
  ImportReadError,
  READER_LIMITS,
  decodeText,
  detectImportFormat,
  readImportFile,
  readPastedText,
  type ImportFileLike,
} from "@/lib/client-import/readers";
import { readCsvBytes } from "@/lib/client-import/readers/csv";

const utf8 = (s: string) => new TextEncoder().encode(s);

// Windows-1250 dla polskich liter (reszta ASCII) — tak zapisuje polski Excel „CSV”.
const CP1250: Record<string, number> = {
  ą: 0xb9, ć: 0xe6, ę: 0xea, ł: 0xb3, ń: 0xf1, ó: 0xf3, ś: 0x9c, ź: 0x9f, ż: 0xbf,
  Ą: 0xa5, Ć: 0xc6, Ę: 0xca, Ł: 0xa3, Ń: 0xd1, Ó: 0xd3, Ś: 0x8c, Ź: 0x8f, Ż: 0xaf,
};
function cp1250(s: string): Uint8Array {
  return new Uint8Array([...s].map((ch) => CP1250[ch] ?? ch.charCodeAt(0)));
}
function utf16le(s: string, bom = true): Uint8Array {
  const out: number[] = bom ? [0xff, 0xfe] : [];
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    out.push(c & 0xff, c >> 8);
  }
  return new Uint8Array(out);
}
function fileLike(name: string, bytes: Uint8Array, size = bytes.length): ImportFileLike & { arrayBuffer: ReturnType<typeof vi.fn> } {
  return {
    name,
    size,
    arrayBuffer: vi.fn(async () => bytes.slice().buffer as ArrayBuffer),
  };
}
async function codeOf(p: Promise<unknown> | (() => unknown)): Promise<string | undefined> {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(ImportReadError);
    // Komunikat = sam kod, bez wartości z pliku.
    expect((e as ImportReadError).message).toBe((e as ImportReadError).code);
    return (e as ImportReadError).code;
  }
  return undefined;
}

const POLISH = "Imię;Nazwisko;Telefon\r\nŻaneta;Łęcka-Źdźbło;600 700 800\r\nAgnieszka;Śląska;\r\n";

describe("decodeText", () => {
  it("UTF-8 z BOM: BOM zdjęty, polskie znaki poprawne", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("Żółć")]);
    expect(decodeText(bytes)).toBe("Żółć");
  });

  it("UTF-8 bez BOM", () => {
    expect(decodeText(utf8("Łucja Ćwik"))).toBe("Łucja Ćwik");
  });

  it("nie-UTF-8 → Windows-1250 (polski Excel)", () => {
    expect(decodeText(cp1250("Żaneta Łęcka-Źdźbło, ąćęłńóśźż"))).toBe("Żaneta Łęcka-Źdźbło, ąćęłńóśźż");
  });

  it("UTF-16LE z BOM FF FE (Excel „Tekst Unicode”)", () => {
    expect(decodeText(utf16le("Imię\tTelefon\r\nŚwiętosława\t600700800"))).toBe(
      "Imię\tTelefon\r\nŚwiętosława\t600700800"
    );
  });

  it("UTF-16LE bez BOM rozpoznany po zerach", () => {
    expect(decodeText(utf16le("Imię\tNazwisko\r\nAnna\tNowak", false))).toBe("Imię\tNazwisko\r\nAnna\tNowak");
  });

  it("UTF-16BE z BOM FE FF", () => {
    const le = utf16le("Ola", false);
    const be = new Uint8Array([0xfe, 0xff]);
    const swapped = new Uint8Array(le.length);
    for (let i = 0; i < le.length; i += 2) {
      swapped[i] = le[i + 1] ?? 0;
      swapped[i + 1] = le[i] ?? 0;
    }
    expect(decodeText(new Uint8Array([...be, ...swapped]))).toBe("Ola");
  });
});

describe("CSV (papaparse)", () => {
  it("średnik + BOM UTF-8 → nagłówki i wiersze, rozpoznane przez detectColumns", () => {
    const t = readCsvBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(POLISH)]));
    expect(t.headers).toEqual(["Imię", "Nazwisko", "Telefon"]);
    expect(t.rows).toEqual([
      ["Żaneta", "Łęcka-Źdźbło", "600 700 800"],
      ["Agnieszka", "Śląska", ""],
    ]);
    expect(detectColumns(t.headers, t.rows).map((m) => m.field)).toEqual(["firstName", "lastName", "phone"]);
  });

  it("Windows-1250 z polskimi znakami", () => {
    const t = readCsvBytes(cp1250(POLISH));
    expect(t.headers[0]).toBe("Imię");
    expect(t.rows[0]).toEqual(["Żaneta", "Łęcka-Źdźbło", "600 700 800"]);
  });

  it("UTF-16LE z tabulatorem", () => {
    const t = readCsvBytes(utf16le("Imię\tNazwisko\r\nŚwiętosława\tGórska\r\n"));
    expect(t).toEqual({ headers: ["Imię", "Nazwisko"], rows: [["Świętosława", "Górska"]] });
  });

  it("przecinek, cudzysłowy, przecinek i nowa linia w polu; puste wiersze pominięte", () => {
    const csv = 'Imię,Notatki\n"Ania","lubi kawę, \nbez cukru"\n\n,\nOla,"mówi ""cześć"""\n';
    const t = readCsvBytes(utf8(csv));
    expect(t.rows).toEqual([
      ["Ania", "lubi kawę, \nbez cukru"],
      ["Ola", 'mówi "cześć"'],
    ]);
  });

  it("krótszy wiersz dopełniony pustymi, dłuższy poszerza nagłówki", () => {
    const t = readCsvBytes(utf8("A;B;C\n1\n1;2;3;4\n"));
    expect(t.headers).toEqual(["A", "B", "C", ""]);
    expect(t.rows).toEqual([
      ["1", "", "", ""],
      ["1", "2", "3", "4"],
    ]);
  });

  it("dokładnie 2000 wierszy przechodzi, 2001 → TOO_MANY_ROWS", async () => {
    const body = (n: number) => "Imię\n" + Array.from({ length: n }, (_, i) => `K${i}`).join("\n");
    expect(readCsvBytes(utf8(body(READER_LIMITS.maxRows))).rows).toHaveLength(2000);
    expect(await codeOf(() => readCsvBytes(utf8(body(READER_LIMITS.maxRows + 1))))).toBe("TOO_MANY_ROWS");
  });

  it("za dużo kolumn → TOO_MANY_COLUMNS", async () => {
    const header = Array.from({ length: READER_LIMITS.maxColumns + 1 }, (_, i) => `k${i}`).join(";");
    expect(await codeOf(() => readCsvBytes(utf8(`${header}\n1\n`)))).toBe("TOO_MANY_COLUMNS");
  });

  it("pusty plik i same puste linie → EMPTY_FILE", async () => {
    expect(await codeOf(() => readCsvBytes(new Uint8Array()))).toBe("EMPTY_FILE");
    expect(await codeOf(() => readCsvBytes(utf8("\n\n  \n")))).toBe("EMPTY_FILE");
  });

  it("puste linie w środku nie zużywają limitu: 1990 wierszy + 20 pustych linii (\\n i ;;)", () => {
    const lines: string[] = ["Imię;Telefon"];
    for (let i = 0; i < 1990; i += 1) {
      lines.push(`K${i};${600000000 + i}`);
      if (i % 100 === 99) lines.push("", ";;");
    }
    const t = readCsvBytes(utf8(lines.join("\n")));
    expect(t.rows).toHaveLength(1990);
    expect(t.rows[1989]).toEqual(["K1989", String(600000000 + 1989)]);
  });

  it("2001 wierszy i pusta linia na początku danych → TOO_MANY_ROWS", async () => {
    const body = "Imię\n\n" + Array.from({ length: 2001 }, (_, i) => `K${i}`).join("\n");
    expect(await codeOf(() => readCsvBytes(utf8(body)))).toBe("TOO_MANY_ROWS");
  });

  it("niezamknięty cudzysłów → CSV_MALFORMED, bez wartości z pliku w komunikacie", async () => {
    const e = await (async () => {
      try {
        readCsvBytes(utf8('Imię;Telefon\n"Sekretna Anna;600700800\nOla;500600700\n'));
      } catch (err) {
        return err as ImportReadError;
      }
      return undefined;
    })();
    expect(e).toBeInstanceOf(ImportReadError);
    expect(e?.code).toBe("CSV_MALFORMED");
    expect(e?.message).toBe("CSV_MALFORMED");
    expect(e?.message).not.toContain("Sekretna");
  });

  it("UTF-16LE bez BOM nie jest wykrywany na zwykłym ASCII/UTF-8 (cyfry, krótki plik)", () => {
    expect(decodeText(utf8("1;2\n3;4"))).toBe("1;2\n3;4");
    const t = readCsvBytes(utf8("Imię;Telefon\nAnna;600700800\nŁucja;500600700\n"));
    expect(t.rows).toEqual([
      ["Anna", "600700800"],
      ["Łucja", "500600700"],
    ]);
  });

  it("bajty ponad 5 MB → FILE_TOO_LARGE", async () => {
    const big = new Uint8Array(READER_LIMITS.maxTabularBytes + 1).fill(0x41);
    expect(await codeOf(() => readCsvBytes(big))).toBe("FILE_TOO_LARGE");
  });
});

describe("Wklej", () => {
  it("tabulator z arkusza, z nagłówkami", () => {
    const t = readPastedText("Imię i nazwisko\tTelefon\nAnia Nowak\t600 700 800\n");
    expect(t).toEqual({ headers: ["Imię i nazwisko", "Telefon"], rows: [["Ania Nowak", "600 700 800"]] });
  });

  it("bez nagłówków → Kolumna 1…N, pierwsza linia jest danymi", () => {
    const t = readPastedText("Ania;600700800\nOla;500600700", { hasHeader: false });
    expect(t.headers).toEqual(["Kolumna 1", "Kolumna 2"]);
    expect(t.rows).toHaveLength(2);
  });

  it("2001 wierszy bez nagłówków i pusta linia na początku → TOO_MANY_ROWS", async () => {
    const body = "\n" + Array.from({ length: 2001 }, (_, i) => `K${i}`).join("\n");
    expect(await codeOf(() => readPastedText(body, { hasHeader: false }))).toBe("TOO_MANY_ROWS");
  });

  it("jedna kolumna (lista imion) — separator domyślny nie psuje danych", () => {
    expect(readPastedText("Ania\nOla", { hasHeader: false }).rows).toEqual([["Ania"], ["Ola"]]);
  });

  it("tekst ponad limit → FILE_TOO_LARGE", async () => {
    expect(await codeOf(() => readPastedText("a".repeat(READER_LIMITS.maxTabularBytes + 1)))).toBe("FILE_TOO_LARGE");
  });
});

describe("readImportFile", () => {
  it("format po rozszerzeniu; .xls i nieznane → osobne kody", async () => {
    expect(detectImportFormat("Klientki.CSV")).toBe("csv");
    expect(detectImportFormat("eksport.txt")).toBe("csv");
    expect(detectImportFormat("a.xlsx")).toBe("xlsx");
    expect(detectImportFormat("kontakty.vcf")).toBe("vcf");
    expect(await codeOf(() => detectImportFormat("stary.xls"))).toBe("XLS_NOT_SUPPORTED");
    expect(await codeOf(() => detectImportFormat("foto.jpg"))).toBe("UNSUPPORTED_FORMAT");
    expect(await codeOf(() => detectImportFormat("bez-rozszerzenia"))).toBe("UNSUPPORTED_FORMAT");
  });

  it("CSV: wynik z source", async () => {
    const t = await readImportFile(fileLike("k.csv", cp1250(POLISH)));
    expect(t.source).toBe("csv");
    expect(t.rows[1]).toEqual(["Agnieszka", "Śląska", ""]);
  });

  it("CSV ponad 5 MB → FILE_TOO_LARGE, pliku nie czytamy do pamięci", async () => {
    const f = fileLike("k.csv", new Uint8Array(1), READER_LIMITS.maxTabularBytes + 1);
    expect(await codeOf(readImportFile(f))).toBe("FILE_TOO_LARGE");
    expect(f.arrayBuffer).not.toHaveBeenCalled();
  });

  it("XLSX ponad 5 MB → FILE_TOO_LARGE przed parsowaniem", async () => {
    const f = fileLike("k.xlsx", new Uint8Array(1), READER_LIMITS.maxTabularBytes + 1);
    expect(await codeOf(readImportFile(f))).toBe("FILE_TOO_LARGE");
    expect(f.arrayBuffer).not.toHaveBeenCalled();
  });

  it("vCard: 25 MB przechodzi limit rozmiaru, 25 MB + 1 nie", async () => {
    const vcf = utf8("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ania\r\nEND:VCARD\r\n");
    const ok = fileLike("k.vcf", vcf, READER_LIMITS.maxVCardBytes);
    expect((await readImportFile(ok)).rows).toEqual([["Ania", "", "", ""]]);
    const tooBig = fileLike("k.vcf", vcf, READER_LIMITS.maxVCardBytes + 1);
    expect(await codeOf(readImportFile(tooBig))).toBe("FILE_TOO_LARGE");
    expect(tooBig.arrayBuffer).not.toHaveBeenCalled();
  });

  it("pusty plik → EMPTY_FILE", async () => {
    expect(await codeOf(readImportFile(fileLike("k.csv", new Uint8Array())))).toBe("EMPTY_FILE");
  });
});
