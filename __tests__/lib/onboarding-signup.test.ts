/**
 * Zapisy kreatora po stronie serwera (`src/lib/server/onboarding-signup.ts`):
 * źródło, zgoda i `salon_created` w transakcji zakładania salonu; zdarzenia
 * z sesji przez `forSalon`; `first_online_booking` bez wpływu na rezerwację.
 * Salon demo nic nie zapisuje.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  inserts: [] as { table: string; values: unknown; onConflict: boolean }[],
  selectRows: [] as unknown[],
  forSalonIds: [] as string[],
  failInsert: null as Error | null,
  warn: vi.fn(),
  demo: new Set<string>(),
}));

function fakeTx() {
  return {
    insert: (table: { _table: string }) => {
      const entry = { table: table._table, values: undefined as unknown, onConflict: false };
      const chain = {
        values: (v: unknown) => {
          entry.values = v;
          h.inserts.push(entry);
          return chain;
        },
        onConflictDoNothing: () => {
          entry.onConflict = true;
          return chain;
        },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
          h.failInsert ? Promise.reject(h.failInsert).then(resolve, reject) : Promise.resolve([]).then(resolve, reject),
      };
      return chain;
    },
    select: () => {
      const chain: Record<string, unknown> = {};
      for (const m of ["from", "where", "limit"]) chain[m] = () => chain;
      chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve(h.selectRows).then(resolve);
      return chain;
    },
  };
}

vi.mock("@/lib/schema", () => {
  const table = (name: string) =>
    new Proxy({}, { get: (_t, col) => (col === "_table" ? name : `${name}.${String(col)}`) });
  return {
    onboardingEvents: table("onboardingEvents"),
    ownerMarketingConsents: table("ownerMarketingConsents"),
    salonSignupSources: table("salonSignupSources"),
    salons: table("salons"),
  };
});
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => {
    h.forSalonIds.push(salonId);
    return { raw: (fn: (tx: unknown) => unknown) => fn(fakeTx()) };
  },
}));
vi.mock("@/lib/demo-salon", () => ({ isDemoSalon: (id: string) => h.demo.has(id) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: h.warn, error: vi.fn(), info: vi.fn() } }));

import {
  recordFirstOnlineBooking,
  recordOnboardingEvent,
  recordSignupInTx,
  signupSourceValues,
} from "@/lib/server/onboarding-signup";

const SALON = "11111111-1111-4111-8111-111111111111";
const DEMO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

beforeEach(() => {
  h.inserts.length = 0;
  h.selectRows = [];
  h.forSalonIds.length = 0;
  h.failInsert = null;
  h.demo = new Set([DEMO]);
  h.warn.mockReset();
});

describe("signupSourceValues", () => {
  it("brak albo same śmieci → null (brak wiersza)", () => {
    expect(signupSourceValues(undefined)).toBeNull();
    expect(signupSourceValues({})).toBeNull();
    expect(signupSourceValues({ ref: "<x>", code: "a b" })).toBeNull();
  });

  it("mapuje klucze na kolumny; flaga ręcznego wpisu tylko przy kodzie", () => {
    expect(signupSourceValues({ utm_source: "fb", codeEnteredManually: true })).toEqual({
      ref: null,
      utmSource: "fb",
      utmMedium: null,
      utmCampaign: null,
      code: null,
      codeEnteredManually: false,
    });
    expect(signupSourceValues({ code: "K1", codeEnteredManually: true })).toMatchObject({ code: "K1", codeEnteredManually: true });
  });
});

describe("recordSignupInTx", () => {
  const base = { salonId: SALON, userId: "user-a", salonCreated: true, source: undefined, marketingConsentVersion: null };

  it("nowy salon bez źródła i zgody → tylko salon_created (brak), ON CONFLICT DO NOTHING", async () => {
    await recordSignupInTx(fakeTx() as never, base);
    expect(h.inserts).toEqual([
      {
        table: "onboardingEvents",
        values: { salonId: SALON, name: "salon_created", props: { has_source: false, source_kind: "brak" } },
        onConflict: true,
      },
    ]);
  });

  it("nowy salon ze źródłem i zgodą → źródło, salon_created, zgoda (bez IP)", async () => {
    await recordSignupInTx(fakeTx() as never, {
      ...base,
      source: { utm_campaign: "zima" },
      marketingConsentVersion: "wlasciciel.marketing.v1",
    });
    expect(h.inserts.map((i) => i.table)).toEqual(["salonSignupSources", "onboardingEvents", "ownerMarketingConsents"]);
    expect(h.inserts[1]?.values).toMatchObject({ props: { has_source: true, source_kind: "utm" } });
    expect(h.inserts[2]).toEqual({
      table: "ownerMarketingConsents",
      values: { salonId: SALON, userId: "user-a", consentTextVersion: "wlasciciel.marketing.v1", source: "create_salon" },
      onConflict: true,
    });
    expect(JSON.stringify(h.inserts)).not.toMatch(/ip/i);
  });

  it("salon istniał → ani źródła, ani salon_created; zgoda nadal zapisana", async () => {
    await recordSignupInTx(fakeTx() as never, {
      ...base,
      salonCreated: false,
      source: { ref: "p" },
      marketingConsentVersion: "wlasciciel.marketing.v1",
    });
    expect(h.inserts.map((i) => i.table)).toEqual(["ownerMarketingConsents"]);
  });

  it("błąd zapisu przechodzi do wołającego (transakcja zostanie wycofana)", async () => {
    h.failInsert = new Error("db down");
    await expect(recordSignupInTx(fakeTx() as never, base)).rejects.toThrow("db down");
  });
});

describe("recordOnboardingEvent", () => {
  it("zapis przez forSalon z salonem z sesji → true", async () => {
    const ok = await recordOnboardingEvent(SALON, { name: "link_copied", step: null, props: {} });
    expect(ok).toBe(true);
    expect(h.forSalonIds).toEqual([SALON]);
    expect(h.inserts).toEqual([
      { table: "onboardingEvents", values: { salonId: SALON, name: "link_copied", step: null, props: {} }, onConflict: false },
    ]);
  });

  it("salon demo → false, bez zapisu i bez forSalon", async () => {
    const ok = await recordOnboardingEvent(DEMO, { name: "link_copied", step: null, props: {} });
    expect(ok).toBe(false);
    expect(h.forSalonIds).toEqual([]);
    expect(h.inserts).toEqual([]);
  });

  it("błąd bazy przechodzi do trasy (500)", async () => {
    h.failInsert = new Error("db down");
    await expect(recordOnboardingEvent(SALON, { name: "qr_downloaded", step: null, props: {} })).rejects.toThrow();
  });
});

describe("recordFirstOnlineBooking", () => {
  it("liczba dni od założenia salonu, raz na salon (ON CONFLICT DO NOTHING)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
    h.selectRows = [{ createdAt: new Date("2026-12-07T13:00:00Z") }];

    await recordFirstOnlineBooking(SALON);

    expect(h.forSalonIds).toEqual([SALON]);
    expect(h.inserts).toEqual([
      {
        table: "onboardingEvents",
        values: { salonId: SALON, name: "first_online_booking", props: { days_since_created: 2 } },
        onConflict: true,
      },
    ]);
    vi.useRealTimers();
  });

  it("salon niewidoczny → bez zapisu", async () => {
    await recordFirstOnlineBooking(SALON);
    expect(h.inserts).toEqual([]);
  });

  it("salon demo albo pusty id → nic", async () => {
    await recordFirstOnlineBooking(DEMO);
    await recordFirstOnlineBooking("");
    expect(h.forSalonIds).toEqual([]);
  });

  it("błąd bazy → nie rzuca; ostrzeżenie z id salonu i tożsamością błędu, bez treści", async () => {
    h.selectRows = [{ createdAt: new Date() }];
    h.failInsert = new Error("secret detail +48600100200");

    await expect(recordFirstOnlineBooking(SALON)).resolves.toBeUndefined();

    expect(h.warn).toHaveBeenCalledTimes(1);
    expect(h.warn.mock.calls[0]?.[1]).toMatchObject({ salonId: SALON });
    expect(JSON.stringify(h.warn.mock.calls)).not.toContain("600100200");
  });
});
