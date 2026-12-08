// @vitest-environment node
/**
 * Adres informacji salonu (`src/lib/server/salon-privacy-notice.ts`): walidacja własnego adresu
 * (`src/lib/consents/salon-notice.ts`), wybór własny > hostowany > null, treść hostowana
 * z wiersza salonu (data akceptacji jako napis ISO) i odczyt przez forSalon.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  salons: [] as string[],
  error: null as Error | null,
  queries: [] as Array<{ where: unknown; limit: number }>,
  accessMode: "full" as string,
  accessCalls: [] as string[],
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

vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: async (salonId: string) => {
    h.accessCalls.push(salonId);
    return { mode: h.accessMode };
  },
}));

const {
  isHostedSalonNoticePath,
  parseSalonPrivacyNoticeUrl,
  SALON_PRIVACY_NOTICE_KEY,
  SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE,
  SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE,
  salonPrivacyNoticeUrlError,
} = await import("@/lib/consents/salon-notice");
const { buildSalonNotice, CURRENT_SALON_NOTICE_TEMPLATE } = await import("@/lib/legal/salon-notice");
const { DEMO_SALON_ID } = await import("@/lib/demo-salon");
const notice = await import("@/lib/server/salon-privacy-notice");
const {
  buildHostedSalonNotice,
  hostedSalonNoticeUrl,
  readSalonPrivacyNoticeUrl,
  resolveNoticeFromRow,
  resolveSalonPrivacyNotice,
  salonNoticeModules,
} = notice;

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ORIGIN = "https://app.example.invalid";
const HOSTED_URL = `${ORIGIN}/salons/${SALON}/klauzula`;
const OWN_URL = "https://salon.example/klauzula";
const ACCEPTED_AT = "2026-12-05T10:00:00.000Z";

const acceptance = (over: Record<string, unknown> = {}) => ({
  templateId: CURRENT_SALON_NOTICE_TEMPLATE,
  acceptedAt: ACCEPTED_AT,
  acceptedBy: "owner-1",
  ...over,
});

function salonRow(settings: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
  return {
    name: "Studio Ania",
    email: "kontakt@salon.example",
    address: "ul. Prosta 1, 70-001 Szczecin",
    phone: "+48500600700",
    settingsJson: { sellerLegalName: "Anna Kowalska Studio Ania", hostedNotice: acceptance(), ...settings },
    updatedAt: new Date("2026-12-06T09:00:00.000Z"),
    ...over,
  };
}

beforeEach(() => {
  h.rows = [];
  h.salons = [];
  h.error = null;
  h.queries = [];
  h.accessMode = "full";
  h.accessCalls = [];
  vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
  vi.stubEnv("CONSENT_REGISTRY", "");
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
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

describe("isHostedSalonNoticePath (reguła adresu strony MyHelpera)", () => {
  it.each([
    ["/salons/abc/klauzula"],
    [`/salons/${SALON}/klauzula`],
    ["/salons/abc/klauzula/"],
    ["/salons/abc/klauzula///"],
    ["/SALONS/abc/KLAUZULA"],
    ["//salons//abc//klauzula"],
    ["/salons/abc/%6Blauzula"],
    ["/salons%2Fabc/klauzula"],
  ])("%s → tak", (path) => {
    expect(isHostedSalonNoticePath(path)).toBe(true);
  });

  it.each([
    ["/salons/abc/klauzula-rodo"],
    ["/salons/abc/klauzula/wersja"],
    ["/salons/klauzula"],
    ["/salons//klauzula"],
    ["/salons/a/b/klauzula"],
    ["/pl/salons/abc/klauzula"],
    ["/klauzula"],
    ["/"],
    ["/salons/abc/%E0%A4%A"],
  ])("%s → nie", (path) => {
    expect(isHostedSalonNoticePath(path)).toBe(false);
  });
});

describe("salonPrivacyNoticeUrlError (komunikat panelu i PUT)", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["pusty (usunięcie)", ""],
    ["same spacje (usunięcie)", "   "],
    ["poprawny własny adres", OWN_URL],
    ["ścieżka podobna, ale inna", "https://salon.example/salons/abc/klauzula-rodo"],
  ])("%s → null", (_label, value) => {
    expect(salonPrivacyNoticeUrlError(value)).toBeNull();
  });

  it.each([
    ["nasza domena", HOSTED_URL],
    ["obca domena, ta sama ścieżka", "https://inna.example/salons/xyz/klauzula/"],
    ["wielkie litery i spacje", `  ${ORIGIN}/Salons/${SALON}/Klauzula  `],
  ])("adres strony MyHelpera (%s) → komunikat o klauzuli MyHelpera", (_label, value) => {
    expect(salonPrivacyNoticeUrlError(value)).toBe(SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE);
  });

  it.each([
    ["http", "http://salon.example/klauzula"],
    ["http do strony MyHelpera", `http://app.example.invalid/salons/${SALON}/klauzula`],
    ["nie adres", "salon.example"],
    ["javascript", "javascript:alert(1)"],
    ["dane logowania", "https://user:pass@salon.example/klauzula"],
  ])("%s → komunikat ogólny", (_label, value) => {
    expect(salonPrivacyNoticeUrlError(value)).toBe(SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE);
  });
});

describe("buildHostedSalonNotice", () => {
  it("data akceptacji jako napis ISO zamienia się w Date: treść ma datę wersji", () => {
    const built = buildHostedSalonNotice(SALON, salonRow());
    expect(built).not.toBeNull();
    expect(built!.templateId).toBe(CURRENT_SALON_NOTICE_TEMPLATE);
    expect(built!.intro.join(" ")).toContain("05.12.2026");
  });

  it("bez konwersji (napis ISO wprost do buildSalonNotice) treści nie ma — dlatego konwersja", () => {
    const row = salonRow();
    const raw = buildSalonNotice(
      CURRENT_SALON_NOTICE_TEMPLATE,
      {
        legalName: "Anna Kowalska Studio Ania",
        salonName: row.name,
        email: row.email,
        acceptedAt: ACCEPTED_AT as unknown as Date,
      },
      { freeSlots: false, vouchers: false, visitPhotos: false }
    );
    expect(raw).toBeNull();
  });

  it.each([
    ["brak klucza akceptacji", { hostedNotice: undefined }],
    ["wycofanie (JSON null)", { hostedNotice: null }],
    ["obcy kształt", { hostedNotice: { templateId: CURRENT_SALON_NOTICE_TEMPLATE } }],
    ["zła data", { hostedNotice: acceptance({ acceptedAt: "wczoraj" }) }],
    ["wersja spoza rejestru", { hostedNotice: acceptance({ templateId: "klauzula-salonu.v999" }) }],
    ["pełna nazwa firmy usunięta po akceptacji", { sellerLegalName: undefined }],
  ])("%s → null", (_label, settings) => {
    expect(buildHostedSalonNotice(SALON, salonRow(settings))).toBeNull();
  });

  it("e-mail usunięty po akceptacji → null", () => {
    expect(buildHostedSalonNotice(SALON, salonRow({}, { email: null }))).toBeNull();
  });

  it("salon demo → null mimo akceptacji", () => {
    expect(buildHostedSalonNotice(DEMO_SALON_ID, salonRow())).toBeNull();
  });

  it("sekcja bonów tylko przy włączonym module salonu", () => {
    const withVouchers = buildHostedSalonNotice(SALON, salonRow({ modules: { giftVouchers: true } }));
    const without = buildHostedSalonNotice(SALON, salonRow({ modules: { giftVouchers: false } }));
    expect(JSON.stringify(withVouchers)).not.toEqual(JSON.stringify(without));
  });
});

describe("salonNoticeModules", () => {
  it("wolne terminy i zdjęcia z flag, bony z modułu salonu", () => {
    expect(salonNoticeModules({ modules: { giftVouchers: true } })).toEqual({
      freeSlots: false,
      vouchers: true,
      visitPhotos: false,
    });
    vi.stubEnv("CONSENT_REGISTRY", "on");
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
    expect(salonNoticeModules({ modules: { giftVouchers: false } })).toEqual({
      freeSlots: true,
      vouchers: false,
      visitPhotos: true,
    });
  });
});

describe("resolveNoticeFromRow", () => {
  it("własny adres ma pierwszeństwo przed hostowanym", () => {
    expect(resolveNoticeFromRow(SALON, salonRow({ [SALON_PRIVACY_NOTICE_KEY]: OWN_URL }))).toEqual({
      url: OWN_URL,
      source: "own",
    });
  });

  it("bez własnego adresu: pełny adres strony hostowanej", () => {
    expect(resolveNoticeFromRow(SALON, salonRow())).toEqual({ url: HOSTED_URL, source: "hosted" });
  });

  it("własny adres nie-https nie liczy się; zostaje hostowany", () => {
    expect(resolveNoticeFromRow(SALON, salonRow({ [SALON_PRIVACY_NOTICE_KEY]: "http://salon.example" }))).toEqual({
      url: HOSTED_URL,
      source: "hosted",
    });
  });

  it("własny adres zostaje także bez akceptacji i w salonie demo", () => {
    const own = { [SALON_PRIVACY_NOTICE_KEY]: OWN_URL, hostedNotice: null };
    expect(resolveNoticeFromRow(SALON, salonRow(own))?.source).toBe("own");
    expect(resolveNoticeFromRow(DEMO_SALON_ID, salonRow(own))?.source).toBe("own");
  });

  it("brak obu → null", () => {
    expect(resolveNoticeFromRow(SALON, salonRow({ hostedNotice: null }))).toBeNull();
    expect(resolveNoticeFromRow(DEMO_SALON_ID, salonRow())).toBeNull();
  });

  it("adres aplikacji nie-https poza localhost → null", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.invalid");
    expect(hostedSalonNoticeUrl(SALON)).toBeNull();
    expect(resolveNoticeFromRow(SALON, salonRow())).toBeNull();
  });

  it("nie zmienia wiersza (adres hostowany nie trafia do privacyNoticeUrl)", () => {
    const row = salonRow();
    const before = JSON.stringify(row.settingsJson);
    resolveNoticeFromRow(SALON, row);
    expect(JSON.stringify(row.settingsJson)).toBe(before);
    expect(row.settingsJson).not.toHaveProperty(SALON_PRIVACY_NOTICE_KEY);
  });
});

describe("resolveSalonPrivacyNotice / readSalonPrivacyNoticeUrl", () => {
  it("jeden wiersz salonu przez forSalon(salonId)", async () => {
    h.rows = [salonRow({ [SALON_PRIVACY_NOTICE_KEY]: OWN_URL })];
    expect(await readSalonPrivacyNoticeUrl(SALON)).toBe(OWN_URL);
    expect(h.salons).toEqual([SALON]);
    expect(h.queries).toHaveLength(1);
    expect(h.queries[0]!.limit).toBe(1);
    expect(h.queries[0]!.where).toBeDefined();
    expect(h.accessCalls).toEqual([]);
  });

  it("hostowany przy pełnym dostępie", async () => {
    h.rows = [salonRow()];
    expect(await resolveSalonPrivacyNotice(SALON)).toEqual({ url: HOSTED_URL, source: "hosted" });
    expect(h.accessCalls).toEqual([SALON]);
  });

  it("salon tylko do odczytu: hostowany → null, własny zostaje", async () => {
    h.accessMode = "read_only";
    h.rows = [salonRow()];
    expect(await readSalonPrivacyNoticeUrl(SALON)).toBeNull();
    h.rows = [salonRow({ [SALON_PRIVACY_NOTICE_KEY]: OWN_URL })];
    expect(await readSalonPrivacyNoticeUrl(SALON)).toBe(OWN_URL);
  });

  it("brak salonu → null", async () => {
    expect(await resolveSalonPrivacyNotice(SALON)).toBeNull();
  });

  it("błąd bazy wychodzi wyjątkiem (decyduje wywołujący)", async () => {
    h.error = new Error("db down");
    await expect(readSalonPrivacyNoticeUrl(SALON)).rejects.toThrow("db down");
  });
});

