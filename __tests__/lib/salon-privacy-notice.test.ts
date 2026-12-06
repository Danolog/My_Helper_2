// @vitest-environment node
/**
 * Klauzula salonu przy polu zgody (W3): walidacja adresu (`src/lib/consents/salon-notice.ts`)
 * i odczyt z `salons.settingsJson` przez forSalon (`src/lib/server/salon-privacy-notice.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Array<{ url: unknown }>,
  salons: [] as string[],
  error: null as Error | null,
  queries: [] as Array<{ where: unknown; limit: number }>,
}));

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => {
    h.salons.push(salonId);
    return {
      raw: async (fn: (tx: unknown) => unknown) => {
        if (h.error) throw h.error;
        const query = { where: undefined as unknown, limit: 0 };
        const tx = {
          select: () => ({
            from: () => ({
              where: (w: unknown) => {
                query.where = w;
                return {
                  limit: async (n: number) => {
                    query.limit = n;
                    h.queries.push(query);
                    return h.rows;
                  },
                };
              },
            }),
          }),
        };
        return fn(tx);
      },
    };
  },
}));

const { parseSalonPrivacyNoticeUrl, SALON_PRIVACY_NOTICE_KEY } = await import("@/lib/consents/salon-notice");
const { readSalonPrivacyNoticeUrl } = await import("@/lib/server/salon-privacy-notice");

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

beforeEach(() => {
  h.rows = [];
  h.salons = [];
  h.error = null;
  h.queries = [];
});

describe("parseSalonPrivacyNoticeUrl", () => {
  it("klucz w settingsJson", () => {
    expect(SALON_PRIVACY_NOTICE_KEY).toBe("privacyNoticeUrl");
  });

  it.each([
    ["https://salon.example/klauzula", "https://salon.example/klauzula"],
    ["  https://salon.example/klauzula?v=2  ", "https://salon.example/klauzula?v=2"],
    ["https://salon.example", "https://salon.example/"],
  ])("%s → %s", (raw, url) => {
    expect(parseSalonPrivacyNoticeUrl(raw)).toBe(url);
  });

  it.each([
    ["brak", undefined],
    ["null", null],
    ["liczba", 42],
    ["obiekt", { url: "https://salon.example" }],
    ["pusty", "  "],
    ["http", "http://salon.example/klauzula"],
    ["javascript", "javascript:alert(1)"],
    ["data", "data:text/html,<b>x</b>"],
    ["ścieżka względna", "/privacy"],
    ["dane logowania w adresie", "https://user:pass@salon.example/klauzula"],
    ["za długi", "https://salon.example/" + "a".repeat(2100)],
  ])("%s → null", (_label, raw) => {
    expect(parseSalonPrivacyNoticeUrl(raw)).toBeNull();
  });
});

describe("readSalonPrivacyNoticeUrl", () => {
  it("adres z settingsJson salonu, przez forSalon(salonId), jeden wiersz", async () => {
    h.rows = [{ url: "https://salon.example/klauzula" }];
    expect(await readSalonPrivacyNoticeUrl(SALON)).toBe("https://salon.example/klauzula");
    expect(h.salons).toEqual([SALON]);
    expect(h.queries).toHaveLength(1);
    expect(h.queries[0]!.limit).toBe(1);
    expect(h.queries[0]!.where).toBeDefined();
  });

  it("brak salonu → null", async () => {
    expect(await readSalonPrivacyNoticeUrl(SALON)).toBeNull();
  });

  it.each([[null], ["http://salon.example/klauzula"], ["javascript:alert(1)"]])("wartość %s → null", async (url) => {
    h.rows = [{ url }];
    expect(await readSalonPrivacyNoticeUrl(SALON)).toBeNull();
  });

  it("błąd bazy wychodzi wyjątkiem (decyduje wywołujący)", async () => {
    h.error = new Error("db down");
    await expect(readSalonPrivacyNoticeUrl(SALON)).rejects.toThrow("db down");
  });
});
