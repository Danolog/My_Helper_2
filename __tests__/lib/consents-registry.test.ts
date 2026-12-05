// @vitest-environment node
/**
 * Rejestr zgód (`src/lib/consents/registry.ts`) bez bazy: transakcja salonu to
 * budowniczy drizzle `pg-proxy`, który zapisuje renderowany SQL z parametrami.
 * Zachowanie na prawdziwym Postgresie (RLS, CHECK, uprawnienia kolumn, indeks
 * aktywnych zgód): `__tests__/pg/client-consents.pg.test.ts`.
 */
import { drizzle } from "drizzle-orm/pg-proxy";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DbTx } from "@/lib/server/repository";

const h = vi.hoisted(() => ({
  captured: [] as Array<{ sql: string; params: unknown[] }>,
  rows: [] as Array<[RegExp, unknown[][]]>,
  salons: [] as string[],
  resolve: vi.fn(),
}));

vi.mock("@/lib/server/repository", async () => {
  const { drizzle: proxy } = await import("drizzle-orm/pg-proxy");
  const tx = proxy(async (sql: string, params: unknown[]) => {
    h.captured.push({ sql, params });
    const hit = h.rows.find(([re]) => re.test(sql));
    if (hit) h.rows.splice(h.rows.indexOf(hit), 1);
    return { rows: hit ? hit[1] : [] };
  });
  return {
    forSalon: (salonId: string) => {
      h.salons.push(salonId);
      return { raw: (fn: (t: unknown) => unknown) => fn(tx) };
    },
  };
});
vi.mock("@/lib/server/system", () => ({ resolveConsentUnsubscribeToken: h.resolve }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const {
  generateUnsubscribeToken,
  grantConsentsInTx,
  isConsentActive,
  recordBookingSlotOffersConsent,
  withdrawByUnsubscribeToken,
  withdrawConsentsInTx,
} = await import("@/lib/consents/registry");

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TOKEN = "A".repeat(43);

function recordingTx(): DbTx {
  return drizzle(async (sql: string, params: unknown[]) => {
    h.captured.push({ sql, params });
    const hit = h.rows.find(([re]) => re.test(sql));
    if (hit) h.rows.splice(h.rows.indexOf(hit), 1);
    return { rows: hit ? hit[1] : [] };
  }) as unknown as DbTx;
}

const inserts = () => h.captured.filter((q) => q.sql.startsWith('insert into "client_consents"'));
const updates = () => h.captured.filter((q) => q.sql.startsWith('update "client_consents"'));

beforeEach(() => {
  h.captured.length = 0;
  h.rows.length = 0;
  h.salons.length = 0;
  h.resolve.mockReset();
});

describe("generateUnsubscribeToken", () => {
  it("43 znaki base64url, za każdym razem inny", () => {
    const tokens = new Set(Array.from({ length: 50 }, generateUnsubscribeToken));
    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("grantConsentsInTx", () => {
  it("wiersz na kanał, czas z bazy (bez granted_at w INSERT), ON CONFLICT DO NOTHING, osobny token na wiersz", async () => {
    await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "okienka",
      channels: ["sms", "email", "sms"],
      source: "rezerwacja",
      recordedBy: null,
      contentVersion: "okienka.zgoda.v1",
    });
    const [insert] = inserts();
    expect(insert?.sql).toContain("on conflict do nothing");
    // granted_at = default (now() w bazie); żadna data z aplikacji w parametrach.
    expect(insert?.sql).toMatch(/\$7, default, default, default, default, \$8\)/);
    expect(insert?.params.some((p) => p instanceof Date)).toBe(false);
    expect(insert?.params).toEqual(expect.arrayContaining([SALON, CLIENT, "okienka", "sms", "email", "rezerwacja"]));
    const tokens = insert!.params.filter((p) => typeof p === "string" && /^[A-Za-z0-9_-]{43}$/.test(p));
    expect(new Set(tokens).size).toBe(2);
  });

  it("cel bez kanału: jeden wiersz z channel NULL", async () => {
    await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "publikacja_zdjecia",
      channels: [],
      source: "personel",
      recordedBy: "user-1",
      contentVersion: "zdjecie.galeria.v1",
    });
    expect(inserts()).toHaveLength(1);
    expect(inserts()[0]!.params).toEqual(expect.arrayContaining(["publikacja_zdjecia", "user-1"]));
  });

  it.each([
    ["cel z kanałem bez kanałów", { purpose: "okienka", channels: [], source: "rezerwacja", recordedBy: null }],
    ["cel bez kanału z kanałem", { purpose: "publikacja_zdjecia", channels: ["sms"], source: "personel", recordedBy: "u" }],
    ["personel bez konta", { purpose: "okienka", channels: ["sms"], source: "personel", recordedBy: null }],
    ["rezerwacja z kontem", { purpose: "okienka", channels: ["sms"], source: "rezerwacja", recordedBy: "u" }],
  ] as const)("%s → błąd przed zapytaniem", async (_label, input) => {
    await expect(
      grantConsentsInTx(recordingTx(), SALON, { clientId: CLIENT, contentVersion: "okienka.zgoda.v1", ...input, channels: [...input.channels] })
    ).rejects.toThrow();
    expect(h.captured).toEqual([]);
  });
});

describe("withdrawConsentsInTx", () => {
  it("tylko kolumny wycofania, now() z bazy, warunki salonu, klienta, celu i aktywności", async () => {
    h.rows.push([/^update "client_consents"/, [["a"], ["b"]]]);
    const n = await withdrawConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "okienka",
      source: "link",
      withdrawnBy: null,
    });
    expect(n).toBe(2);
    const [update] = updates();
    expect(update?.sql).toMatch(/^update "client_consents" set "withdrawn_at" = now\(\), "withdrawn_source" = \$1, "withdrawn_by" = \$2 where/);
    expect(update?.sql).toContain('"client_consents"."salon_id" = $');
    expect(update?.sql).toContain('"client_consents"."client_id" = $');
    expect(update?.sql).toContain('"client_consents"."purpose" = $');
    expect(update?.sql).toContain('"client_consents"."withdrawn_at" is null');
    expect(update?.params).toEqual(["link", null, SALON, CLIENT, "okienka"]);
  });

  it("personel bez konta → błąd przed zapytaniem", async () => {
    await expect(
      withdrawConsentsInTx(recordingTx(), SALON, { clientId: CLIENT, source: "personel", withdrawnBy: null })
    ).rejects.toThrow();
    expect(h.captured).toEqual([]);
  });
});

describe("isConsentActive", () => {
  it("kanał NULL → warunek is null; przez forSalon(salon)", async () => {
    await isConsentActive(SALON, CLIENT, "publikacja_zdjecia", null);
    expect(h.salons).toEqual([SALON]);
    expect(h.captured[0]!.sql).toContain('"client_consents"."channel" is null');
    expect(h.captured[0]!.sql).toContain('"client_consents"."withdrawn_at" is null');
  });

  it("aktywna → true, brak → false", async () => {
    h.rows.push([/from "client_consents"/, [["x"]]]);
    expect(await isConsentActive(SALON, CLIENT, "okienka", "sms")).toBe(true);
    expect(await isConsentActive(SALON, CLIENT, "okienka", "sms")).toBe(false);
  });
});

describe("withdrawByUnsubscribeToken", () => {
  it.each([undefined, 7, "", "krotki", "A".repeat(44), "A".repeat(42) + "="])(
    "token %j o złym kształcie → invalid bez odczytu",
    async (token) => {
      expect(await withdrawByUnsubscribeToken(token)).toEqual({ status: "invalid" });
      expect(h.resolve).not.toHaveBeenCalled();
      expect(h.salons).toEqual([]);
    }
  );

  it("nieznany token → invalid, bez transakcji salonu", async () => {
    h.resolve.mockResolvedValue(null);
    expect(await withdrawByUnsubscribeToken(TOKEN)).toEqual({ status: "invalid" });
    expect(h.salons).toEqual([]);
  });

  it("ważny token → wycofanie wszystkich kanałów celu w salonie z wyniku; wynik bez danych klienta", async () => {
    h.resolve.mockResolvedValue({ consentId: "c1", salonId: SALON, clientId: CLIENT, purpose: "okienka", withdrawnAt: null });
    h.rows.push([/^select "name" from "salons"/, [["Salon Ania"]]]);

    const result = await withdrawByUnsubscribeToken(TOKEN);

    expect(result).toEqual({ status: "withdrawn", purpose: "okienka", salonName: "Salon Ania" });
    expect(h.salons).toEqual([SALON]);
    expect(updates()[0]!.params).toEqual(["link", null, SALON, CLIENT, "okienka"]);
  });

  it("karta usunięta (client_id NULL) → ten sam wynik, bez UPDATE (zgoda już wycofana)", async () => {
    h.resolve.mockResolvedValue({ consentId: "c1", salonId: SALON, clientId: null, purpose: "okienka", withdrawnAt: new Date() });
    const result = await withdrawByUnsubscribeToken(TOKEN);
    expect(result.status).toBe("withdrawn");
    expect(updates()).toEqual([]);
  });
});

describe("recordBookingSlotOffersConsent", () => {
  it("gość bez karty → nowa karta (imię, nazwisko, telefon, e-mail) i zgoda sms + email", async () => {
    h.rows.push([/^insert into "clients"/, [["new-card"]]]);
    const result = await recordBookingSlotOffersConsent(SALON, {
      kind: "guest",
      name: "  Jan   Maria Kowalski ",
      phone: "+48600100200",
      email: "jan@example.invalid",
    });
    expect(result).toMatchObject({ clientId: "new-card", channels: ["sms", "email"], createdCard: true });
    const cardInsert = h.captured.find((q) => q.sql.startsWith('insert into "clients"'));
    expect(cardInsert?.params).toEqual(expect.arrayContaining([SALON, "Jan", "Maria Kowalski", "+48600100200", "jan@example.invalid"]));
    expect(inserts()[0]!.params).toEqual(expect.arrayContaining(["new-card", "okienka.zgoda.v1", "rezerwacja"]));
    expect(h.salons).toEqual([SALON]);
  });

  it("gość z istniejącą kartą o innym e-mailu → bez nowej karty, tylko sms", async () => {
    h.rows.push([/^select "id", "email" from "clients"/, [["old-card", "inna@example.invalid"]]]);
    const result = await recordBookingSlotOffersConsent(SALON, {
      kind: "guest",
      name: "Jan",
      phone: "+48600100200",
      email: "jan@example.invalid",
    });
    expect(result).toMatchObject({ clientId: "old-card", channels: ["sms"], createdCard: false });
    expect(h.captured.some((q) => q.sql.startsWith('insert into "clients"'))).toBe(false);
  });

  it("gość z kartą o tym samym e-mailu (wielkość liter, spacje) → sms + email", async () => {
    h.rows.push([/^select "id", "email" from "clients"/, [["old-card", " JAN@example.invalid "]]]);
    const result = await recordBookingSlotOffersConsent(SALON, {
      kind: "guest",
      name: "Jan",
      phone: "+48600100200",
      email: "jan@example.invalid",
    });
    expect(result.channels).toEqual(["sms", "email"]);
  });

  it("dopasowanie karty: zapytanie z warunkiem salonu, najstarsza karta", async () => {
    h.rows.push([/^insert into "clients"/, [["new-card"]]]);
    await recordBookingSlotOffersConsent(SALON, { kind: "guest", name: "Jan", phone: "+48600100200", email: null });
    const select = h.captured.find((q) => q.sql.startsWith('select "id", "email" from "clients"'));
    expect(select?.sql).toContain('"clients"."salon_id" = $1');
    expect(select?.sql).toMatch(/order by "clients"\."created_at" asc, "clients"\."id" asc limit/);
    expect(select?.params[0]).toBe(SALON);
  });

  it("zalogowany klient → karta po e-mailu konta, kanał email", async () => {
    h.rows.push([/^select "id", "email" from "clients"/, [["acc-card", "anna@example.invalid"]]]);
    const result = await recordBookingSlotOffersConsent(SALON, {
      kind: "account",
      name: "Anna",
      verifiedEmail: "anna@example.invalid",
    });
    expect(result).toMatchObject({ clientId: "acc-card", channels: ["email"], createdCard: false });
  });
});
