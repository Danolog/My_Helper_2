// @vitest-environment node
/**
 * Strona `/salons/[id]/klauzula` (`src/app/(client)/salons/[id]/klauzula/page.tsx`) razem
 * z prawdziwym resolverem treści (`buildHostedSalonNotice`). Atrapy: forSalon (jeden wiersz
 * salonu w pamięci), stan dostępu salonu i `next/navigation` (notFound rzuca jak w Next).
 *
 * Sprawdza: treść (200) z datą wersji, ostatnią zmianą danych i linkiem z samego wzoru;
 * noindex; jedna odpowiedź 404 dla złego id, salonu demo, braku salonu, braku akceptacji,
 * wycofania, wersji spoza rejestru, braku danych i salonu tylko do odczytu.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  salons: [] as string[],
  accessMode: "full" as string,
}));

const nav = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: nav.notFound }));

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => {
    h.salons.push(salonId);
    return {
      raw: async (fn: (tx: unknown) => unknown) =>
        fn({
          select: () => ({ from: () => ({ where: () => ({ limit: async () => h.rows }) }) }),
        }),
    };
  },
}));

vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: async () => ({ mode: h.accessMode }),
}));

const { CURRENT_SALON_NOTICE_TEMPLATE } = await import("@/lib/legal/salon-notice");
const { DEMO_SALON_ID } = await import("@/lib/demo-salon");
const pageModule = await import("@/app/(client)/salons/[id]/klauzula/page");
const Page = pageModule.default;

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function salonRow(settings: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  return {
    name: "Studio Ania",
    email: "kontakt@salon.example",
    address: "https://zly.example/x",
    phone: null,
    settingsJson: {
      sellerLegalName: "Anna Kowalska Studio Ania",
      hostedNotice: {
        templateId: CURRENT_SALON_NOTICE_TEMPLATE,
        acceptedAt: "2026-12-05T10:00:00.000Z",
        acceptedBy: "owner-1",
      },
      ...settings,
    },
    updatedAt: new Date("2026-12-06T09:00:00.000Z"),
    ...over,
  };
}

async function render(id: string): Promise<string> {
  const element = await Page({ params: Promise.resolve({ id }) });
  return renderToStaticMarkup(element);
}

beforeEach(() => {
  h.rows = [salonRow()];
  h.salons = [];
  h.accessMode = "full";
  nav.notFound.mockClear();
});

describe("strona informacji hostowanej salonu", () => {
  it("200: treść salonu, data wersji, ostatnia zmiana danych", async () => {
    const html = await render(SALON);
    expect(html).toContain("Studio Ania");
    expect(html).toContain("Anna Kowalska Studio Ania");
    expect(html).toContain("05.12.2026");
    expect(html).toContain("Ostatnia zmiana danych salonu: 06.12.2026");
    expect(h.salons).toEqual([SALON]);
    expect(nav.notFound).not.toHaveBeenCalled();
  });

  it("link do listy podprocesorów ze wzoru jest klikalny, bez kropki końca zdania", async () => {
    const html = await render(SALON);
    expect(html).toMatch(/<a [^>]*href="https:\/\/[^"]+\/podprocesorzy"/);
  });

  it("adres wpisany przez salon zostaje tekstem (bez linku)", async () => {
    const html = await render(SALON);
    expect(html).toContain("https://zly.example/x");
    expect(html).not.toContain('href="https://zly.example');
  });

  it("metadane: noindex, nofollow, nocache; strona dynamiczna", () => {
    expect(pageModule.metadata.robots).toMatchObject({ index: false, follow: false, nocache: true });
    expect(pageModule.dynamic).toBe("force-dynamic");
  });

  it.each([
    ["zły identyfikator", "nie-uuid", () => {}],
    ["salon demo", DEMO_SALON_ID, () => {}],
    [
      "brak salonu",
      SALON,
      () => {
        h.rows = [];
      },
    ],
    [
      "brak akceptacji",
      SALON,
      () => {
        h.rows = [salonRow({ hostedNotice: undefined })];
      },
    ],
    [
      "wycofanie (JSON null)",
      SALON,
      () => {
        h.rows = [salonRow({ hostedNotice: null })];
      },
    ],
    [
      "wersja spoza rejestru",
      SALON,
      () => {
        h.rows = [
          salonRow({
            hostedNotice: { templateId: "klauzula-salonu.v999", acceptedAt: "2026-12-05T10:00:00.000Z", acceptedBy: "o" },
          }),
        ];
      },
    ],
    [
      "brak pełnej nazwy firmy (buildSalonNotice = null)",
      SALON,
      () => {
        h.rows = [salonRow({ sellerLegalName: undefined })];
      },
    ],
    [
      "brak e-maila salonu",
      SALON,
      () => {
        h.rows = [salonRow({}, { email: null })];
      },
    ],
    [
      "salon tylko do odczytu",
      SALON,
      () => {
        h.accessMode = "read_only";
      },
    ],
  ])("404: %s", async (_label, id, arrange) => {
    arrange();
    await expect(render(id)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(nav.notFound).toHaveBeenCalledTimes(1);
  });

  it("zły identyfikator i salon demo nie czytają bazy", async () => {
    await expect(render("nie-uuid")).rejects.toThrow("NEXT_NOT_FOUND");
    await expect(render(DEMO_SALON_ID)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(h.salons).toEqual([]);
  });
});
