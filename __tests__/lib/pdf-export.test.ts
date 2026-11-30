/**
 * Generator PDF raportów (`generateReportPDF`): czcionka Noto Sans z `/fonts/`
 * rejestrowana w jsPDF, tekst z polskimi literami przekazany bez zamiany,
 * a przy nieudanym pobraniu czcionki — Helvetica, ostrzeżenie w logu, tekst
 * bez ogonków i PDF zapisany mimo to.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PDFReportOptions } from "@/lib/pdf-export";

// Moduł trzyma pobrane czcionki w pamięci między eksportami, więc każdy test
// ładuje go od nowa (`vi.resetModules`), żeby zaczynać od pustego cache.
let generateReportPDF: typeof import("@/lib/pdf-export").generateReportPDF;

const POLISH = "ąćęłńóśźż";
const POLISH_UPPER = "ĄĆĘŁŃÓŚŹŻ";

const mocks = vi.hoisted(() => {
  const calls = {
    addFileToVFS: [] as Array<[string, string]>,
    addFont: [] as Array<[string, string, string]>,
    setFont: [] as Array<[string, string]>,
    text: [] as string[],
    save: [] as string[],
  };
  class FakeJsPDF {
    internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
    addFileToVFS(name: string, data: string) {
      calls.addFileToVFS.push([name, data]);
      return this;
    }
    addFont(name: string, family: string, style: string) {
      calls.addFont.push([name, family, style]);
      return "font-id";
    }
    setFont(family: string, style: string) {
      calls.setFont.push([family, style]);
      return this;
    }
    text(value: string) {
      calls.text.push(value);
      return this;
    }
    save(name: string) {
      calls.save.push(name);
      return this;
    }
    setFontSize() { return this; }
    setTextColor() { return this; }
    setDrawColor() { return this; }
    setLineWidth() { return this; }
    setFillColor() { return this; }
    line() { return this; }
    roundedRect() { return this; }
    addPage() { return this; }
    getNumberOfPages() { return 1; }
  }
  return {
    calls,
    FakeJsPDF,
    autoTable: vi.fn(),
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    toast: { error: vi.fn(), success: vi.fn() },
  };
});

vi.mock("jspdf", () => ({ default: mocks.FakeJsPDF }));
vi.mock("jspdf-autotable", () => ({ default: mocks.autoTable }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("sonner", () => ({ toast: mocks.toast }));

/** Bajty udające plik TTF i ich base64, którego oczekuje `addFileToVFS`. */
const FONT_BYTES = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0xff, 0x10]);
const FONT_BASE64 = btoa(String.fromCharCode(...FONT_BYTES));

function fontResponse(): Response {
  return new Response(FONT_BYTES.slice().buffer, { status: 200 });
}

const OPTIONS: PDFReportOptions = {
  title: `Raport ${POLISH}`,
  subtitle: `Podtytuł ${POLISH_UPPER}`,
  summaryCards: [{ label: "Całkowity przychód", value: "120.00 zł" }],
  tables: [
    {
      title: "Przychód wg usługi",
      headers: ["Usługa", "Przychód"],
      rows: [[`Strzyżenie ${POLISH}`, "120.00 zł"]],
      footerRow: ["RAZEM", "120.00 zł"],
    },
  ],
  filename: "raport.pdf",
};

/** Pierwsze wywołanie autoTable: nagłówki, wiersze, stopka i styl czcionki. */
function autoTableOptions() {
  expect(mocks.autoTable).toHaveBeenCalledTimes(1);
  return mocks.autoTable.mock.calls[0]![1] as {
    head: string[][];
    body: string[][];
    foot?: string[][];
    styles: { font: string };
  };
}

beforeEach(async () => {
  vi.resetModules();
  ({ generateReportPDF } = await import("@/lib/pdf-export"));
  for (const list of Object.values(mocks.calls)) list.length = 0;
  mocks.autoTable.mockReset();
  mocks.logger.warn.mockReset();
  mocks.logger.error.mockReset();
  mocks.toast.error.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("generateReportPDF — czcionka z polskimi literami", () => {
  it("pobiera oba kroje z /fonts/ i rejestruje je w jsPDF jako NotoSans normal/bold", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => fontResponse());
    vi.stubGlobal("fetch", fetchMock);

    await generateReportPDF(OPTIONS);

    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      "/fonts/NotoSans-Regular.ttf",
      "/fonts/NotoSans-Bold.ttf",
    ]);
    expect(mocks.calls.addFileToVFS).toEqual([
      ["NotoSans-Regular.ttf", FONT_BASE64],
      ["NotoSans-Bold.ttf", FONT_BASE64],
    ]);
    expect(mocks.calls.addFont).toEqual([
      ["NotoSans-Regular.ttf", "NotoSans", "normal"],
      ["NotoSans-Bold.ttf", "NotoSans", "bold"],
    ]);
    expect(mocks.calls.setFont.length).toBeGreaterThan(0);
    expect(mocks.calls.setFont.every(([family]) => family === "NotoSans")).toBe(true);
    expect(autoTableOptions().styles.font).toBe("NotoSans");
    expect(mocks.logger.warn).not.toHaveBeenCalled();
    expect(mocks.calls.save).toEqual(["raport.pdf"]);
  });

  it("tekst „ąćęłńóśźż” trafia do PDF bez zamiany — tytuł, karty i tabele", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => fontResponse()));

    await generateReportPDF(OPTIONS);

    expect(mocks.calls.text).toContain(`Raport ${POLISH}`);
    expect(mocks.calls.text).toContain(`Podtytuł ${POLISH_UPPER}`);
    expect(mocks.calls.text).toContain("Całkowity przychód");
    expect(mocks.calls.text).toContain("120.00 zł");
    expect(mocks.calls.text).toContain("Przychód wg usługi");
    const table = autoTableOptions();
    expect(table.head).toEqual([["Usługa", "Przychód"]]);
    expect(table.body).toEqual([[`Strzyżenie ${POLISH}`, "120.00 zł"]]);
    expect(table.foot).toEqual([["RAZEM", "120.00 zł"]]);
  });
});

describe("generateReportPDF — nieudane pobranie czcionki", () => {
  it.each([
    ["odpowiedź 404", () => vi.fn().mockResolvedValue(new Response("", { status: 404 }))],
    ["błąd sieci", () => vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))],
  ])("%s: Helvetica, ostrzeżenie w logu, tekst bez ogonków, PDF zapisany", async (_name, makeFetch) => {
    vi.stubGlobal("fetch", makeFetch());

    await generateReportPDF(OPTIONS);

    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);
    expect(mocks.logger.warn.mock.calls[0]![0]).toMatch(/nie udało się pobrać czcionki Noto Sans/);
    expect(mocks.calls.addFileToVFS).toEqual([]);
    expect(mocks.calls.addFont).toEqual([]);
    expect(mocks.calls.setFont.every(([family]) => family === "helvetica")).toBe(true);
    expect(autoTableOptions().styles.font).toBe("helvetica");

    // Helvetica nie ma polskich liter: zamiana na litery bez ogonków zamiast krzaków
    expect(mocks.calls.text).toContain("Raport acelnoszz");
    expect(mocks.calls.text).toContain("Podtytul ACELNOSZZ");
    expect(mocks.calls.text).toContain("120.00 zl");
    const table = autoTableOptions();
    expect(table.body).toEqual([["Strzyzenie acelnoszz", "120.00 zl"]]);
    const allText = [...mocks.calls.text, ...table.head.flat(), ...table.body.flat(), ...(table.foot?.flat() ?? [])];
    expect(allText.filter((t) => /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/.test(t))).toEqual([]);

    expect(mocks.calls.save).toEqual(["raport.pdf"]);
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it("odpowiedź 200, która nie jest plikiem TTF (np. strona HTML): Helvetica, ostrzeżenie, PDF zapisany", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response("<!DOCTYPE html><html></html>", { status: 200 }))
    );

    await generateReportPDF(OPTIONS);

    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);
    expect(String((mocks.logger.warn.mock.calls[0]![1] as { error: Error }).error)).toMatch(/nie jest czcionką TrueType/);
    expect(mocks.calls.addFileToVFS).toEqual([]);
    expect(mocks.calls.addFont).toEqual([]);
    expect(mocks.calls.setFont.every(([family]) => family === "helvetica")).toBe(true);
    expect(autoTableOptions().styles.font).toBe("helvetica");
    expect(mocks.calls.text).toContain("Raport acelnoszz");
    expect(mocks.calls.save).toEqual(["raport.pdf"]);
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("plik krótszy niż sygnatura TTF też trafia na ścieżkę awaryjną", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async () => new Response(new Uint8Array([0x00, 0x01]).buffer, { status: 200 }))
    );

    await generateReportPDF(OPTIONS);

    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);
    expect(mocks.calls.addFileToVFS).toEqual([]);
    expect(mocks.calls.save).toEqual(["raport.pdf"]);
  });

  it("błąd samego generowania (jsPDF) nadal kończy się komunikatem dla użytkownika", async () => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(async () => fontResponse()));
    mocks.autoTable.mockImplementation(() => {
      throw new Error("autotable boom");
    });

    await expect(generateReportPDF(OPTIONS)).resolves.toBeUndefined();

    expect(mocks.logger.error).toHaveBeenCalledWith("PDF export failed", expect.any(Object));
    expect(mocks.toast.error).toHaveBeenCalledWith("Nie udało się wygenerować pliku PDF");
    expect(mocks.calls.save).toEqual([]);
  });
});

describe("generateReportPDF — pamięć czcionek między eksportami", () => {
  it("drugi eksport nie pobiera czcionek ponownie, ale rejestruje je w nowym dokumencie", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => fontResponse());
    vi.stubGlobal("fetch", fetchMock);

    await generateReportPDF(OPTIONS);
    await generateReportPDF(OPTIONS);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(mocks.calls.addFileToVFS).toEqual([
      ["NotoSans-Regular.ttf", FONT_BASE64],
      ["NotoSans-Bold.ttf", FONT_BASE64],
      ["NotoSans-Regular.ttf", FONT_BASE64],
      ["NotoSans-Bold.ttf", FONT_BASE64],
    ]);
    expect(mocks.calls.save).toEqual(["raport.pdf", "raport.pdf"]);
  });

  it("nieudane pobranie nie zostaje w pamięci: kolejny eksport próbuje od nowa i dostaje Noto Sans", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockImplementation(async () => fontResponse());
    vi.stubGlobal("fetch", fetchMock);

    await generateReportPDF(OPTIONS);
    expect(mocks.calls.addFileToVFS).toEqual([]);
    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);

    await generateReportPDF(OPTIONS);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(mocks.calls.addFont).toEqual([
      ["NotoSans-Regular.ttf", "NotoSans", "normal"],
      ["NotoSans-Bold.ttf", "NotoSans", "bold"],
    ]);
    expect(mocks.logger.warn).toHaveBeenCalledTimes(1);
    expect(mocks.calls.save).toEqual(["raport.pdf", "raport.pdf"]);
  });
});
