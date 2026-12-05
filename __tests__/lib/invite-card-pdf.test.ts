/**
 * Kartki do druku (PDF, spec PR-8 v2, 7 i 8 pkt 2; Mila M-3): jedna strona A4
 * z czterema kartkami A6 i liniami cięcia. Na każdej kartce tekst B, kod QR
 * o boku ok. 5 cm i link czcionką co najmniej 12 pt. Bez nazwy salonu i bez
 * danych klientek: do generatora trafia tylko adres i slug (nazwa pliku).
 * Atrapy: jsPDF, qrcode-generator, sonner, logger; czcionka z fetch.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INVITE_CARD_PDF_ERROR, INVITE_CARD_SENTENCE } from "@/lib/client-import/invite-texts";

let downloadInviteCardsPdf: typeof import("@/lib/client-import/invite-card-pdf").downloadInviteCardsPdf;
let pdf: typeof import("@/lib/client-import/invite-card-pdf");

const mocks = vi.hoisted(() => {
  type TextCall = { value: string; x: number; y: number; fontSize: number; font: [string, string]; align?: string };
  const calls = {
    ctor: [] as unknown[],
    addFileToVFS: [] as string[],
    addFont: [] as Array<[string, string, string]>,
    text: [] as TextCall[],
    rect: [] as Array<[number, number, number, number, string]>,
    line: [] as Array<{ coords: [number, number, number, number]; dash: number[] }>,
    save: [] as string[],
  };
  class FakeJsPDF {
    fontSize = 16;
    font: [string, string] = ["helvetica", "normal"];
    dash: number[] = [];
    internal = { pageSize: { getWidth: () => 210, getHeight: () => 297 } };
    constructor(options: unknown) {
      calls.ctor.push(options);
    }
    addFileToVFS(name: string) {
      calls.addFileToVFS.push(name);
      return this;
    }
    addFont(name: string, family: string, style: string) {
      calls.addFont.push([name, family, style]);
      return "font-id";
    }
    setFont(family: string, style: string) {
      this.font = [family, style];
      return this;
    }
    setFontSize(size: number) {
      this.fontSize = size;
      return this;
    }
    splitTextToSize(text: string) {
      return [text];
    }
    text(value: string | string[], x: number, y: number, options?: { align?: string }) {
      const lines = Array.isArray(value) ? value : [value];
      calls.text.push({ value: lines.join(" "), x, y, fontSize: this.fontSize, font: this.font, ...(options?.align ? { align: options.align } : {}) });
      return this;
    }
    rect(x: number, y: number, w: number, h: number, style: string) {
      calls.rect.push([x, y, w, h, style]);
      return this;
    }
    line(x1: number, y1: number, x2: number, y2: number) {
      calls.line.push({ coords: [x1, y1, x2, y2], dash: this.dash });
      return this;
    }
    setLineDashPattern(dash: number[]) {
      this.dash = dash;
      return this;
    }
    save(name: string) {
      calls.save.push(name);
      return this;
    }
    setTextColor() { return this; }
    setDrawColor() { return this; }
    setFillColor() { return this; }
    setLineWidth() { return this; }
  }
  return {
    calls,
    FakeJsPDF,
    addData: vi.fn(),
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    toast: { error: vi.fn(), success: vi.fn() },
  };
});

vi.mock("jspdf", () => ({ default: mocks.FakeJsPDF }));
vi.mock("@/lib/logger", () => ({ logger: mocks.logger }));
vi.mock("sonner", () => ({ toast: mocks.toast }));

/** Kod 21×21 modułów w szachownicę: każdy ciemny moduł to osobny prostokąt. */
const QR_MODULES = 21;
vi.mock("qrcode-generator", () => ({
  default: vi.fn(() => ({
    addData: mocks.addData,
    make: vi.fn(),
    getModuleCount: () => QR_MODULES,
    isDark: (row: number, col: number) => (row + col) % 2 === 0,
  })),
}));

const URL_ = "https://app.example.com/s/salon-anna";
const SLUG = "salon-anna";
const SALON_NAME = "Beauty Studio Demo";
const PAGE = { width: 210, height: 297 };
const CARD = { width: 105, height: 148.5 };

const FONT_BYTES = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0xff, 0x10]);

function stubFonts(ok = true) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async () =>
      ok ? new Response(FONT_BYTES.slice().buffer, { status: 200 }) : new Response("nie ma", { status: 404 })
    )
  );
}

/** Indeks kartki (0–3, wierszami) dla punktu na stronie A4. */
function cardIndex(x: number, y: number): number {
  return Math.floor(y / CARD.height) * 2 + Math.floor(x / CARD.width);
}

beforeEach(async () => {
  vi.resetModules();
  vi.unstubAllGlobals();
  pdf = await import("@/lib/client-import/invite-card-pdf");
  ({ downloadInviteCardsPdf } = pdf);
  for (const list of Object.values(mocks.calls)) list.length = 0;
  mocks.addData.mockReset();
  mocks.toast.error.mockReset();
  for (const fn of Object.values(mocks.logger)) fn.mockReset();
});

describe("downloadInviteCardsPdf — strona A4 z czterema kartkami", () => {
  it("jedna strona A4 w milimetrach, zapis pod nazwą ze slugiem", async () => {
    stubFonts();
    await expect(downloadInviteCardsPdf({ url: URL_, slug: SLUG })).resolves.toBe(true);
    expect(mocks.calls.ctor).toEqual([{ orientation: "portrait", unit: "mm", format: "a4" }]);
    expect(mocks.calls.save).toEqual([`kartki-${SLUG}.pdf`]);
    expect(mocks.toast.error).not.toHaveBeenCalled();
  });

  it("cztery kopie: na każdej kartce tekst B i link, nic więcej", async () => {
    stubFonts();
    await downloadInviteCardsPdf({ url: URL_, slug: SLUG });
    const sentences = mocks.calls.text.filter((t) => t.value === INVITE_CARD_SENTENCE);
    const links = mocks.calls.text.filter((t) => t.value === URL_);
    expect(sentences).toHaveLength(4);
    expect(links).toHaveLength(4);
    expect(mocks.calls.text).toHaveLength(8);
    expect(new Set(sentences.map((t) => cardIndex(t.x, t.y)))).toEqual(new Set([0, 1, 2, 3]));
    expect(new Set(links.map((t) => cardIndex(t.x, t.y)))).toEqual(new Set([0, 1, 2, 3]));
    for (const t of mocks.calls.text) expect(t.align).toBe("center");
  });

  it("każdy z czterech kodów koduje ten sam adres, bez ? i #", async () => {
    stubFonts();
    await downloadInviteCardsPdf({ url: URL_, slug: SLUG });
    expect(mocks.addData).toHaveBeenCalledTimes(4);
    for (const [text] of mocks.addData.mock.calls) {
      expect(text).toBe(URL_);
      expect(String(text)).not.toMatch(/[?#]/);
    }
  });

  it("kod QR ma bok ok. 5 cm i leży w całości na swojej kartce", async () => {
    stubFonts();
    await downloadInviteCardsPdf({ url: URL_, slug: SLUG });
    const byCard = new Map<number, Array<[number, number, number, number, string]>>();
    for (const r of mocks.calls.rect) {
      expect(r[4]).toBe("F");
      const idx = cardIndex(r[0], r[1]);
      byCard.set(idx, [...(byCard.get(idx) ?? []), r]);
    }
    expect([...byCard.keys()].sort()).toEqual([0, 1, 2, 3]);
    for (const [idx, rects] of byCard) {
      const minX = Math.min(...rects.map((r) => r[0]));
      const minY = Math.min(...rects.map((r) => r[1]));
      const maxX = Math.max(...rects.map((r) => r[0] + r[2]));
      const maxY = Math.max(...rects.map((r) => r[1] + r[3]));
      expect(maxX - minX).toBeCloseTo(pdf.INVITE_CARD_QR_MM, 5);
      expect(maxY - minY).toBeCloseTo(pdf.INVITE_CARD_QR_MM, 5);
      expect(pdf.INVITE_CARD_QR_MM).toBeGreaterThanOrEqual(45);
      expect(pdf.INVITE_CARD_QR_MM).toBeLessThanOrEqual(55);
      const left = (idx % 2) * CARD.width;
      const top = Math.floor(idx / 2) * CARD.height;
      expect(minX).toBeGreaterThan(left);
      expect(maxX).toBeLessThan(left + CARD.width);
      expect(minY).toBeGreaterThan(top);
      expect(maxY).toBeLessThan(top + CARD.height);
    }
  });

  it("link czcionką co najmniej 12 pt, tekst B większy od linku", async () => {
    stubFonts();
    await downloadInviteCardsPdf({ url: URL_, slug: SLUG });
    for (const t of mocks.calls.text.filter((c) => c.value === URL_)) expect(t.fontSize).toBeGreaterThanOrEqual(12);
    const linkSize = mocks.calls.text.find((c) => c.value === URL_)!.fontSize;
    for (const t of mocks.calls.text.filter((c) => c.value === INVITE_CARD_SENTENCE)) {
      expect(t.fontSize).toBeGreaterThan(linkSize);
    }
  });

  it("linie cięcia: przerywana pionowa w połowie szerokości i pozioma w połowie wysokości", async () => {
    stubFonts();
    await downloadInviteCardsPdf({ url: URL_, slug: SLUG });
    expect(mocks.calls.line).toHaveLength(2);
    expect(mocks.calls.line.map((l) => l.coords)).toEqual(
      expect.arrayContaining([
        [CARD.width, 0, CARD.width, PAGE.height],
        [0, CARD.height, PAGE.width, CARD.height],
      ])
    );
    for (const l of mocks.calls.line) expect(l.dash.length).toBeGreaterThan(0);
  });
});

describe("downloadInviteCardsPdf — polskie znaki i prywatność", () => {
  it("Noto Sans zarejestrowana, tekst B z ogonkami bez zamiany", async () => {
    stubFonts();
    await downloadInviteCardsPdf({ url: URL_, slug: SLUG });
    expect(mocks.calls.addFont.map(([, family]) => family)).toEqual(["NotoSans", "NotoSans"]);
    expect(INVITE_CARD_SENTENCE).toMatch(/[óąę]/);
    for (const t of mocks.calls.text) expect(t.font[0]).toBe("NotoSans");
    expect(mocks.calls.text.filter((t) => t.value.includes("Umów kolejną wizytę"))).toHaveLength(4);
  });

  it("brak nazwy salonu i danych spoza adresu: każdy tekst to B albo link", async () => {
    stubFonts();
    await downloadInviteCardsPdf({ url: URL_, slug: SLUG });
    for (const t of mocks.calls.text) {
      expect([INVITE_CARD_SENTENCE, URL_]).toContain(t.value);
      expect(t.value).not.toContain(SALON_NAME);
    }
  });

  it("czcionka się nie pobrała: bez kartek z krzakami — toast, brak zapisu", async () => {
    stubFonts(false);
    await expect(downloadInviteCardsPdf({ url: URL_, slug: SLUG })).resolves.toBe(false);
    expect(mocks.calls.save).toEqual([]);
    expect(mocks.toast.error).toHaveBeenCalledWith(INVITE_CARD_PDF_ERROR);
  });

  it("błąd jsPDF przy rysowaniu: toast, brak zapisu, wyjątek nie wychodzi", async () => {
    stubFonts();
    mocks.addData.mockImplementationOnce(() => {
      throw new Error("za długi adres");
    });
    await expect(downloadInviteCardsPdf({ url: URL_, slug: SLUG })).resolves.toBe(false);
    expect(mocks.calls.save).toEqual([]);
    expect(mocks.toast.error).toHaveBeenCalledWith(INVITE_CARD_PDF_ERROR);
  });
});
