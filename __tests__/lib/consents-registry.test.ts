// @vitest-environment node
/**
 * Rejestr zgód (`src/lib/consents/registry.ts`) bez bazy: transakcja salonu to
 * budowniczy drizzle `pg-proxy`, który zapisuje renderowany SQL z parametrami.
 * Zachowanie na prawdziwym Postgresie (RLS, CHECK, uprawnienia kolumn, indeks
 * aktywnych zgód): `__tests__/pg/client-consents.pg.test.ts`.
 */
import { drizzle } from "drizzle-orm/pg-proxy";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DbTx } from "@/lib/server/repository";

const h = vi.hoisted(() => ({
  captured: [] as Array<{ sql: string; params: unknown[] }>,
  rows: [] as Array<[RegExp, unknown[][]]>,
  salons: [] as string[],
  resolve: vi.fn(),
  resolveConfirm: vi.fn(),
}));

vi.mock("@/lib/server/repository", async () => {
  const { drizzle: proxy } = await import("drizzle-orm/pg-proxy");
  const tx = proxy(async (sql: string, params: unknown[]) => {
    h.captured.push({ sql, params });
    const hit = h.rows.find(([re]) => re.test(sql));
    if (hit) h.rows.splice(h.rows.indexOf(hit), 1);
    return { rows: hit ? hit[1] : [] };
  });
  // SAVEPOINT (tx.transaction) w proxy: to samo połączenie, zapytania lądują w tym samym zapisie.
  Object.assign(tx, { transaction: (fn: (t: unknown) => unknown) => fn(tx) });
  return {
    forSalon: (salonId: string) => {
      h.salons.push(salonId);
      return { raw: (fn: (t: unknown) => unknown) => fn(tx) };
    },
  };
});
vi.mock("@/lib/server/system", () => ({
  resolveConsentUnsubscribeToken: h.resolve,
  resolveConsentConfirmToken: h.resolveConfirm,
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const {
  checkConfirmToken,
  checkUnsubscribeToken,
  confirmByToken,
  generateConfirmToken,
  generateUnsubscribeToken,
  grantConsentsInTx,
  findSendableConsent,
  isConsentActive,
  isConsentSendableToCard,
  listClientConsents,
  recordBookingSlotOffersConsent,
  revokeConsentConfirmTokens,
  withdrawByOneClickToken,
  withdrawByUnsubscribeToken,
  withdrawConsentsInTx,
} = await import("@/lib/consents/registry");
const { issueOneClickToken } = await import("@/lib/consents/one-click-token");
const { clientConsentStatus } = await import("@/lib/consents/constants");
const { hashConfirmToken } = await import("@/lib/consents/confirm-token");
const { consentContactHash } = await import("@/lib/consents/contact");

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/** Sekret podpisu tokenu jednego kliknięcia: losowy na przebieg, bez literału w repo. */
const ONE_CLICK_SECRET = randomBytes(32).toString("hex");
const CLIENT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TOKEN = "A".repeat(43);
/** Kontakt zgody (0027): numer i adres z chwili zgody. */
const CONTACT = { phone: "+48600100200", email: "anna@example.invalid" };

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
  h.resolveConfirm.mockReset();
});

describe("generateUnsubscribeToken", () => {
  it("43 znaki base64url, za każdym razem inny", () => {
    const tokens = new Set(Array.from({ length: 50 }, generateUnsubscribeToken));
    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe("grantConsentsInTx", () => {
  it("niepotwierdzona: wiersz na kanał, czas z bazy, ON CONFLICT DO NOTHING, osobne tokeny wypisania i potwierdzenia", async () => {
    await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "okienka",
      channels: ["sms", "email", "sms"],
      source: "rezerwacja",
      recordedBy: null,
      contentVersion: "okienka.zgoda.v1",
      confirmed: false,
      contact: CONTACT,
      appointmentId: "appt-1",
    });
    const [insert] = inserts();
    expect(insert?.sql).toContain("on conflict do nothing");
    // granted_at = now() w bazie; confirmed_at NULL; żadna data z aplikacji w parametrach.
    expect(insert?.sql).toContain("now()");
    expect(insert?.params.some((p) => p instanceof Date)).toBe(false);
    expect(insert?.params).toEqual(expect.arrayContaining([SALON, CLIENT, "okienka", "sms", "email", "rezerwacja", "appt-1"]));
    // 2 wiersze × (token wypisania + token potwierdzenia), wszystkie różne; skróty kontaktu (0027) osobno.
    const contactHashes = [consentContactHash("sms", CONTACT.phone), consentContactHash("email", CONTACT.email)];
    expect(insert!.params).toEqual(expect.arrayContaining(contactHashes));
    const tokens = insert!.params.filter(
      (p) => typeof p === "string" && /^[A-Za-z0-9_-]{43}$/.test(p) && !contactHashes.includes(p)
    );
    expect(new Set(tokens).size).toBe(4);
  });

  it("niepotwierdzona: wynik niesie surowy token kanału, w INSERT tylko jego skrót", async () => {
    h.rows.push([/^insert into "client_consents"/, [["row-sms", "sms"], ["row-email", "email"]]]);
    const result = await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "okienka",
      channels: ["sms", "email"],
      source: "rezerwacja",
      recordedBy: null,
      contentVersion: "okienka.zgoda.v1",
      confirmed: false,
      contact: CONTACT,
    });
    const [insert] = inserts();
    expect(result.rows).toHaveLength(2);
    for (const row of result.rows) {
      expect(row.confirmToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(insert!.params).not.toContain(row.confirmToken);
      expect(insert!.params).toContain(hashConfirmToken(row.confirmToken!));
    }
    expect(result.rows[0]!.confirmToken).not.toBe(result.rows[1]!.confirmToken);
  });

  it("potwierdzona przy zapisie: confirmed_at = now() jak granted_at, bez tokenu potwierdzenia", async () => {
    await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "okienka",
      channels: ["sms"],
      source: "personel",
      recordedBy: "user-1",
      contentVersion: "okienka.zgoda.v1",
      confirmed: true,
      contact: CONTACT,
    });
    const [insert] = inserts();
    expect(insert!.sql.match(/now\(\)/g)).toHaveLength(2);
    // Token wypisania + skrót numeru (0027); tokenu potwierdzenia brak.
    const smsHash = consentContactHash("sms", CONTACT.phone);
    const tokens = insert!.params.filter((p) => typeof p === "string" && /^[A-Za-z0-9_-]{43}$/.test(p) && p !== smsHash);
    expect(tokens).toHaveLength(1);
    expect(insert!.params).toContain(smsHash);
  });

  it("cel bez kanału: jeden wiersz z channel NULL", async () => {
    await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "publikacja_zdjecia",
      channels: [],
      source: "personel",
      recordedBy: "user-1",
      contentVersion: "zdjecie.galeria.v1",
      confirmed: true,
      contact: CONTACT,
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
      grantConsentsInTx(recordingTx(), SALON, {
        clientId: CLIENT,
        contentVersion: "okienka.zgoda.v1",
        confirmed: true,
        contact: CONTACT,
        ...input,
        channels: [...input.channels],
      })
    ).rejects.toThrow();
    expect(h.captured).toEqual([]);
  });

  it("personel bez potwierdzenia → błąd przed zapytaniem", async () => {
    await expect(
      grantConsentsInTx(recordingTx(), SALON, {
        clientId: CLIENT,
        purpose: "okienka",
        channels: ["sms"],
        source: "personel",
        recordedBy: "u",
        contentVersion: "okienka.zgoda.v1",
        confirmed: false,
        contact: CONTACT,
      })
    ).rejects.toThrow();
    expect(h.captured).toEqual([]);
  });
it("skrót kontaktu z chwili zgody: SMS z numeru (E.164), e-mail małymi literami; bez jawnego kontaktu w INSERT", async () => {
    await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "okienka",
      channels: ["sms", "email"],
      source: "personel",
      recordedBy: "user-1",
      contentVersion: "okienka.personel.v1",
      confirmed: true,
      contact: { phone: "600 100 200", email: " Anna@Example.INVALID " },
    });
    const [insert] = inserts();
    expect(insert!.sql).toContain('"contact_hash"');
    expect(insert!.params).toEqual(
      expect.arrayContaining([consentContactHash("sms", "+48600100200"), consentContactHash("email", "anna@example.invalid")])
    );
    expect(insert!.params.some((p) => typeof p === "string" && /600|anna/i.test(p))).toBe(false);
  });

  it("cel bez kanału: contact_hash NULL także przy kontakcie na karcie", async () => {
    await grantConsentsInTx(recordingTx(), SALON, {
      clientId: CLIENT,
      purpose: "publikacja_zdjecia",
      channels: [],
      source: "personel",
      recordedBy: "user-1",
      contentVersion: "zdjecie.galeria.v1",
      confirmed: true,
      contact: CONTACT,
    });
    expect(inserts()[0]!.params).not.toContain(consentContactHash("sms", CONTACT.phone));
  });

  it.each([
    ["sms bez numeru", ["sms"], { phone: null, email: "a@example.invalid" }],
    ["sms z numerem nie do rozpoznania", ["sms"], { phone: "12-34", email: null }],
    ["email bez adresu", ["email"], { phone: "+48600100200", email: "  " }],
    ["drugi kanał bez kontaktu", ["sms", "email"], { phone: "+48600100200", email: null }],
  ] as const)("%s → błąd przed zapytaniem", async (_label, channels, contact) => {
    await expect(
      grantConsentsInTx(recordingTx(), SALON, {
        clientId: CLIENT,
        purpose: "okienka",
        channels: [...channels],
        source: "personel",
        recordedBy: "u",
        contentVersion: "okienka.personel.v1",
        confirmed: true,
        contact,
      })
    ).rejects.toThrow(/brak poprawnego kontaktu/);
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
    await isConsentActive(SALON, CLIENT, "publikacja_zdjecia");
    expect(h.salons).toEqual([SALON]);
    expect(h.captured[0]!.sql).toContain('"client_consents"."channel" is null');
    expect(h.captured[0]!.sql).toContain('"client_consents"."withdrawn_at" is null');
    // Niepotwierdzona zgoda nie uprawnia do wysyłki.
    expect(h.captured[0]!.sql).toContain('"client_consents"."confirmed_at" is not null');
  });

  it("aktywna → true, brak → false", async () => {
    h.rows.push([/from "client_consents"/, [["x"]]]);
    expect(await isConsentActive(SALON, CLIENT, "publikacja_zdjecia")).toBe(true);
    expect(await isConsentActive(SALON, CLIENT, "publikacja_zdjecia")).toBe(false);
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

describe("withdrawByOneClickToken (nagłówek List-Unsubscribe)", () => {
  const CONSENT_ID = "0e0e0e0e-0000-4000-8000-00000000000e";

  beforeEach(() => vi.stubEnv("BETTER_AUTH_SECRET", ONE_CLICK_SECRET));
  afterEach(() => vi.unstubAllEnvs());

  it.each([undefined, "", TOKEN, `o1.${"A".repeat(64)}`])("token %j bez ważnego podpisu → invalid bez transakcji", async (token) => {
    expect(await withdrawByOneClickToken(token)).toEqual({ status: "invalid" });
    expect(h.salons).toEqual([]);
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("ważny token → odczyt zgody w salonie z tokenu (bez wyjścia systemowego) i wycofanie celu", async () => {
    h.rows.push([/^select "client_id", "purpose" from "client_consents"/, [[CLIENT, "okienka"]]]);
    h.rows.push([/^select "name" from "salons"/, [["Salon Ania"]]]);

    const result = await withdrawByOneClickToken(issueOneClickToken(SALON, CONSENT_ID));

    expect(result).toEqual({ status: "withdrawn", purpose: "okienka", salonName: "Salon Ania" });
    expect(h.salons).toEqual([SALON]);
    expect(h.resolve).not.toHaveBeenCalled();
    expect(h.captured[0]!.params).toEqual([SALON, CONSENT_ID, 1]);
    expect(updates()[0]!.params).toEqual(["link", null, SALON, CLIENT, "okienka"]);
  });

  it("zgody nie ma w salonie z tokenu → invalid, bez UPDATE", async () => {
    expect(await withdrawByOneClickToken(issueOneClickToken(SALON, CONSENT_ID))).toEqual({ status: "invalid" });
    expect(updates()).toEqual([]);
  });

  it("zgoda na zdjęcie → invalid, bez UPDATE", async () => {
    h.rows.push([/^select "client_id", "purpose" from "client_consents"/, [[CLIENT, "zdjecie_karta"]]]);
    expect(await withdrawByOneClickToken(issueOneClickToken(SALON, CONSENT_ID))).toEqual({ status: "invalid" });
    expect(updates()).toEqual([]);
  });

  it("karta usunięta (client_id NULL) → withdrawn, bez UPDATE", async () => {
    h.rows.push([/^select "client_id", "purpose" from "client_consents"/, [[null, "okienka"]]]);
    expect((await withdrawByOneClickToken(issueOneClickToken(SALON, CONSENT_ID))).status).toBe("withdrawn");
    expect(updates()).toEqual([]);
  });
});

describe("checkUnsubscribeToken (GET /wypisz)", () => {
  it.each([undefined, "", "krotki", "A".repeat(44)])("token %j o złym kształcie → invalid bez odczytu", async (token) => {
    expect(await checkUnsubscribeToken(token)).toEqual({ status: "invalid" });
    expect(h.resolve).not.toHaveBeenCalled();
  });

  it("aktywna zgoda → active z nazwą salonu, bez żadnego UPDATE", async () => {
    h.resolve.mockResolvedValue({ consentId: "c1", salonId: SALON, clientId: CLIENT, purpose: "okienka", withdrawnAt: null });
    h.rows.push([/^select "name" from "salons"/, [["Salon Ania"]]]);
    expect(await checkUnsubscribeToken(TOKEN)).toEqual({ status: "active", purpose: "okienka", salonName: "Salon Ania" });
    expect(h.captured.every((q) => q.sql.startsWith("select"))).toBe(true);
  });

  it("wycofana zgoda → withdrawn od razu", async () => {
    h.resolve.mockResolvedValue({ consentId: "c1", salonId: SALON, clientId: null, purpose: "okienka", withdrawnAt: new Date() });
    expect((await checkUnsubscribeToken(TOKEN)).status).toBe("withdrawn");
    expect(updates()).toEqual([]);
  });

  it("nieznany token → invalid", async () => {
    h.resolve.mockResolvedValue(null);
    expect(await checkUnsubscribeToken(TOKEN)).toEqual({ status: "invalid" });
  });
});

describe("potwierdzenie tokenem", () => {
  const NOW = new Date("2026-12-05T12:00:00Z");
  const row = (over: Record<string, unknown> = {}) => [
    "c1",
    CLIENT,
    "okienka",
    "sms",
    new Date("2026-12-01T12:00:00Z").toISOString(),
    null,
    null,
    ...Object.values(over),
  ];

  it("generateConfirmToken: 43 znaki base64url", () => {
    expect(generateConfirmToken()).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it.each([undefined, "", "A".repeat(42)])("zły kształt %j → invalid bez odczytu", async (token) => {
    expect(await checkConfirmToken(token)).toEqual({ status: "invalid" });
    expect(await confirmByToken(token)).toEqual({ status: "invalid" });
    expect(h.resolveConfirm).not.toHaveBeenCalled();
  });

  it("nieznany token → invalid bez transakcji salonu", async () => {
    h.resolveConfirm.mockResolvedValue(null);
    expect(await confirmByToken(TOKEN, NOW)).toEqual({ status: "invalid" });
    expect(h.salons).toEqual([]);
  });

  it("checkConfirmToken: sam odczyt, stan pending", async () => {
    h.resolveConfirm.mockResolvedValue({ consentId: "c1", salonId: SALON });
    h.rows.push([/from "client_consents" where .*"id" = /, [row()]]);
    h.rows.push([/^select "name" from "salons"/, [["Salon Ania"]]]);
    expect(await checkConfirmToken(TOKEN, NOW)).toEqual({ status: "pending", salonName: "Salon Ania" });
    expect(updates()).toEqual([]);
  });

  it("confirmByToken: UPDATE tylko confirmed_at = now() i confirmed_via = link, z warunkiem niepotwierdzonej i niewygasłej", async () => {
    h.resolveConfirm.mockResolvedValue({ consentId: "c1", salonId: SALON });
    h.rows.push([/for update$/, [row()]]);
    h.rows.push([/^update "client_consents"/, [["c1"]]]);
    h.rows.push([/^select "name" from "salons"/, [["Salon Ania"]]]);
    expect(await confirmByToken(TOKEN, NOW)).toEqual({ status: "confirmed", salonName: "Salon Ania" });
    const [update] = updates();
    expect(update?.sql).toMatch(/^update "client_consents" set "confirmed_at" = now\(\), "confirmed_via" = \$1 where/);
    expect(update?.sql).toContain('"client_consents"."confirmed_at" is null');
    expect(update?.sql).toContain('"client_consents"."withdrawn_at" is null');
    expect(update?.sql).toContain('"client_consents"."granted_at" > $');
    expect(update?.params[0]).toBe("link");
    expect(h.salons).toEqual([SALON]);
  });

  it("wygasła po 30 dniach → expired bez UPDATE", async () => {
    h.resolveConfirm.mockResolvedValue({ consentId: "c1", salonId: SALON });
    const old = row();
    old[4] = new Date("2026-10-01T12:00:00Z").toISOString();
    h.rows.push([/for update$/, [old]]);
    expect((await confirmByToken(TOKEN, NOW)).status).toBe("expired");
    expect(updates()).toEqual([]);
  });

  it("wycofana → withdrawn bez UPDATE", async () => {
    h.resolveConfirm.mockResolvedValue({ consentId: "c1", salonId: SALON });
    const withdrawn = row();
    withdrawn[6] = NOW.toISOString();
    h.rows.push([/for update$/, [withdrawn]]);
    expect((await confirmByToken(TOKEN, NOW)).status).toBe("withdrawn");
    expect(updates()).toEqual([]);
  });

  it("już potwierdzona → confirmed bez UPDATE (idempotentne)", async () => {
    h.resolveConfirm.mockResolvedValue({ consentId: "c1", salonId: SALON });
    const done = row();
    done[5] = NOW.toISOString();
    h.rows.push([/for update$/, [done]]);
    expect((await confirmByToken(TOKEN, NOW)).status).toBe("confirmed");
    expect(updates()).toEqual([]);
  });
});

describe("revokeConsentConfirmTokens", () => {
  it("UPDATE tylko confirm_token = NULL, w salonie, po id, tylko gdy token jest", async () => {
    h.rows.push([/^update "client_consents"/, [["c1"]]]);
    expect(await revokeConsentConfirmTokens(SALON, ["c1"])).toBe(1);
    const [update] = updates();
    expect(update!.sql).toMatch(/^update "client_consents" set "confirm_token" = \$1 where/);
    expect(update!.sql).not.toMatch(/confirmed_at|withdrawn_at/);
    expect(update!.sql).toContain('"client_consents"."confirm_token" is not null');
    expect(update!.params).toEqual([null, SALON, "c1"]);
    expect(h.salons).toEqual([SALON]);
  });

  it("pusta lista → bez zapytania", async () => {
    expect(await revokeConsentConfirmTokens(SALON, [])).toBe(0);
    expect(h.captured).toEqual([]);
  });
});

describe("listClientConsents (karta klienta)", () => {
  it("nie czyta tokenów: ani potwierdzenia, ani wypisania; karta i zgody z warunkiem salonu", async () => {
    await listClientConsents(SALON, CLIENT);
    expect(h.captured).toHaveLength(2);
    for (const q of h.captured) {
      expect(q.sql).not.toContain("confirm_token");
      expect(q.sql).not.toContain("unsubscribe_token");
      expect(q.sql).toMatch(/"(clients|client_consents)"\."salon_id" = \$1/);
    }
    expect(h.salons).toEqual([SALON]);
  });

  it("contactMatchesCard: zgodny kontakt → true, numer zmieniony → false, cel bez kanału → null; skrót nie wychodzi", async () => {
    const hash = consentContactHash("sms", "+48600100200");
    const g = new Date("2026-12-01T12:00:00Z");
    h.rows.push([/^select "phone", "email" from "clients"/, [["+48600100201", null]]]);
    h.rows.push([
      /from "client_consents"/,
      [
        ["c-old", "okienka", "sms", hash, "rezerwacja", "okienka.zgoda.v1", g, g, "sms", null, null],
        ["c-new", "okienka", "sms", consentContactHash("sms", "+48600100201"), "personel", "okienka.personel.v1", g, g, null, null, null],
        ["c-photo", "publikacja_zdjecia", null, null, "personel", "x.v1", g, null, null, null, null],
      ],
    ]);
    const entries = await listClientConsents(SALON, CLIENT);
    expect(entries.map((e) => [e.id, e.contactMatchesCard])).toEqual([
      ["c-old", false],
      ["c-new", true],
      ["c-photo", null],
    ]);
    expect(entries[0]).not.toHaveProperty("contactHash");
  });

  it("brak karty → zgody z kanałem bez zgodności (false)", async () => {
    const g = new Date("2026-12-01T12:00:00Z");
    h.rows.push([/from "client_consents"/, [["c1", "okienka", "email", "h".repeat(43), "rezerwacja", "v1", g, g, null, null, null]]]);
    expect((await listClientConsents(SALON, CLIENT))[0]!.contactMatchesCard).toBe(false);
  });
});

describe("clientConsentStatus", () => {
  const NOW = new Date("2026-12-05T12:00:00Z");
  const granted = new Date("2026-12-01T12:00:00Z");
  it.each([
    ["aktywna", { grantedAt: granted, confirmedAt: granted, withdrawnAt: null }],
    ["niepotwierdzona", { grantedAt: granted, confirmedAt: null, withdrawnAt: null }],
    ["wygasla", { grantedAt: new Date("2026-11-01T12:00:00Z"), confirmedAt: null, withdrawnAt: null }],
    ["wycofana", { grantedAt: granted, confirmedAt: null, withdrawnAt: NOW }],
    ["wycofana", { grantedAt: granted, confirmedAt: granted, withdrawnAt: NOW }],
  ] as const)("%s", (expected, entry) => {
    expect(clientConsentStatus(entry, NOW)).toBe(expected);
  });
});

describe("recordBookingSlotOffersConsent", () => {
  it("gość bez karty → nowa karta (imię, nazwisko, telefon), zgoda sms NIEPOTWIERDZONA; w bazie skrót, wołający dostaje surowy token", async () => {
    h.rows.push([/^insert into "clients"/, [["new-card"]]]);
    h.rows.push([/^insert into "client_consents"/, [["row-1", "sms"]]]);
    const result = await recordBookingSlotOffersConsent(
      SALON,
      { kind: "guest", name: "  Jan   Maria Kowalski ", phone: "+48600100200" },
      "appt-1"
    );
    expect(result).toEqual({
      clientId: "new-card",
      channels: ["sms"],
      createdCard: true,
      created: 1,
      pendingConfirmation: true,
      smsConfirm: { consentId: "row-1", token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) },
    });
    const raw = result.smsConfirm!.token;
    // W zapisie tylko skrót tokenu: surowego tokenu nie ma w parametrach INSERT-u.
    expect(inserts()[0]!.params).not.toContain(raw);
    expect(inserts()[0]!.params).toContain(hashConfirmToken(raw));
    // RETURNING nie czyta kolumny tokenu.
    expect(inserts()[0]!.sql).not.toMatch(/returning[^]*"confirm_token"/);
    const cardInsert = h.captured.find((q) => q.sql.startsWith('insert into "clients"'));
    expect(cardInsert?.params).toEqual(expect.arrayContaining([SALON, "Jan", "Maria Kowalski", "+48600100200"]));
    expect(inserts()[0]!.params).toEqual(expect.arrayContaining(["new-card", "okienka.zgoda.v1", "rezerwacja", "appt-1"]));
    // Skrót numeru z formularza (0027), nie z karty.
    expect(inserts()[0]!.params).toContain(consentContactHash("sms", "+48600100200"));
    // Jeden now() (granted_at); confirmed_at NULL.
    expect(inserts()[0]!.sql.match(/now\(\)/g)).toHaveLength(1);
    expect(h.salons).toEqual([SALON]);
  });

  it("gość z istniejącą kartą → bez nowej karty, bez odczytu danych karty poza id", async () => {
    h.rows.push([/^select "id" from "clients"/, [["old-card"]]]);
    const result = await recordBookingSlotOffersConsent(SALON, { kind: "guest", name: "Jan", phone: "+48600100200" }, "appt-1");
    expect(result).toMatchObject({ clientId: "old-card", channels: ["sms"], createdCard: false });
    expect(h.captured.some((q) => q.sql.startsWith('insert into "clients"'))).toBe(false);
  });

  it("dopasowanie karty: zapytanie z warunkiem salonu, najstarsza karta", async () => {
    h.rows.push([/^insert into "clients"/, [["new-card"]]]);
    await recordBookingSlotOffersConsent(SALON, { kind: "guest", name: "Jan", phone: "+48600100200" }, "appt-1");
    const select = h.captured.find((q) => q.sql.startsWith('select "id" from "clients"'));
    expect(select?.sql).toContain('"clients"."salon_id" = $1');
    expect(select?.sql).toMatch(/order by "clients"\."created_at" asc, "clients"\."id" asc limit/);
    expect(select?.params[0]).toBe(SALON);
  });

  it("zalogowany klient → karta po e-mailu konta, kanał email, potwierdzona od razu", async () => {
    h.rows.push([/^select "id" from "clients"/, [["acc-card"]]]);
    h.rows.push([/^insert into "client_consents"/, [["row-1", "email", null]]]);
    const result = await recordBookingSlotOffersConsent(
      SALON,
      { kind: "account", name: "Anna", verifiedEmail: "anna@example.invalid" },
      "appt-1"
    );
    expect(result).toMatchObject({
      clientId: "acc-card",
      channels: ["email"],
      createdCard: false,
      pendingConfirmation: false,
      smsConfirm: null,
    });
    expect(inserts()[0]!.sql.match(/now\(\)/g)).toHaveLength(2);
    // Skrót zweryfikowanego e-maila konta (0027).
    expect(inserts()[0]!.params).toContain(consentContactHash("email", "anna@example.invalid"));
  });
});

describe("isConsentSendableToCard / findSendableConsent", () => {
  const SMS_HASH = consentContactHash("sms", "+48600100200");
  const TOKEN = "T".repeat(43);
  const CONSENT_SELECT = /^select "id", "channel", "contact_hash", "unsubscribe_token" from "client_consents"/;

  it("aktywna zgoda na numer, który karta ma teraz (inna postać zapisu) → true; zapytania z warunkiem salonu, najnowsza pierwsza", async () => {
    h.rows.push([/^select "phone", "email" from "clients"/, [["600-100-200", null]]]);
    h.rows.push([CONSENT_SELECT, [["c1", "sms", SMS_HASH, TOKEN]]]);
    expect(await isConsentSendableToCard(SALON, CLIENT, "okienka", "sms")).toBe(true);
    const consentSelect = h.captured.find((q) => CONSENT_SELECT.test(q.sql));
    expect(consentSelect!.sql).toContain('"client_consents"."salon_id" = $1');
    expect(consentSelect!.sql).toContain('"client_consents"."confirmed_at" is not null');
    expect(consentSelect!.sql).toContain('"client_consents"."withdrawn_at" is null');
    expect(consentSelect!.sql).toMatch(/order by "client_consents"\."granted_at" desc/);
    expect(h.salons).toEqual([SALON]);
  });

  it("findSendableConsent: id zgody, token wypisania i kontakt z karty; pierwszy wiersz zgodny z kartą", async () => {
    h.rows.push([/^select "phone", "email" from "clients"/, [[null, " Anna@Example.invalid "]]]);
    h.rows.push([
      CONSENT_SELECT,
      [
        ["c-stary-adres", "email", consentContactHash("email", "inna@example.invalid"), "A".repeat(43)],
        ["c-dobry", "email", consentContactHash("email", "anna@example.invalid"), TOKEN],
      ],
    ]);
    expect(await findSendableConsent(SALON, CLIENT, "okienka", "email")).toEqual({
      consentId: "c-dobry",
      unsubscribeToken: TOKEN,
      contact: "Anna@Example.invalid",
    });
  });

  it.each([
    ["numer na karcie zmieniony po zgodzie", [["+48600100201", null]], [["c1", "sms", SMS_HASH, TOKEN]]],
    ["wiersz bez skrótu (sprzed 0027)", [["+48600100200", null]], [["c1", "sms", null, TOKEN]]],
    ["brak aktywnej zgody", [["+48600100200", null]], []],
    ["karta bez numeru", [[null, "anna@example.invalid"]], [["c1", "sms", SMS_HASH, TOKEN]]],
    ["brak karty w salonie", [], [["c1", "sms", SMS_HASH, TOKEN]]],
  ] as const)("%s → false / null", async (_label, cardRows, consentRows) => {
    for (let i = 0; i < 2; i++) {
      h.rows.push([/^select "phone", "email" from "clients"/, cardRows.map((r) => [...r])]);
      h.rows.push([CONSENT_SELECT, consentRows.map((r) => [...r])]);
    }
    expect(await isConsentSendableToCard(SALON, CLIENT, "okienka", "sms")).toBe(false);
    expect(await findSendableConsent(SALON, CLIENT, "okienka", "sms")).toBeNull();
  });
});
