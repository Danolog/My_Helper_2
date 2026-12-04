// @vitest-environment node
/**
 * Link „Twoja wizyta” — moduł serwerowy `src/lib/visit-link.ts`:
 * - token: 128 bitów, base64url, 22 znaki, bez id wizyty; w bazie tylko skrót SHA-256;
 * - ważność liczona przy odczycie: min(wydanie + 90 dni, koniec wizyty + 24 h),
 *   tylko status scheduled/confirmed, unieważniony = nie działa;
 * - flaga VISIT_LINK_ENABLED domyślnie wyłączona: zero zapytań przy wydaniu
 *   i automatycznym unieważnieniu; ręczne unieważnienie działa zawsze;
 * - limit 5 aktywnych na wizytę (szósty unieważnia najstarszy);
 * - sposób B: punkt zapisu, błąd wydania nie wychodzi poza funkcję.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const logger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger }));

import {
  VISIT_LINK_AFTER_VISIT_MS,
  VISIT_LINK_MAX_ACTIVE,
  VISIT_LINK_MAX_TTL_MS,
  generateVisitToken,
  hashVisitToken,
  isVisitLinkEnabled,
  isVisitLinkUsable,
  isVisitTokenFormat,
  isVisitCancellableAt,
  issueBookingVisitLinkInTx,
  issueVisitTokenInTx,
  logVisitLinkEvent,
  revokeVisitTokensInTx,
  revokeVisitTokensManuallyInTx,
  visitLinkEffectiveExpiry,
  visitLinkUrl,
} from "@/lib/visit-link";
import type { DbTx } from "@/lib/server/repository";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const SALON = "11111111-1111-4111-8111-111111111111";
const APPT = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-10T10:00:00.000Z");
const HOUR = 60 * 60_000;

/** Atrapa łańcucha zapytań Drizzle: każda metoda zwraca łańcuch, await daje wynik. */
function chain(result: unknown, log: Array<[string, unknown[]]>) {
  const target: Record<string, unknown> = {};
  const proxy: unknown = new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") return (res: (v: unknown) => void, rej: (e: unknown) => void) => Promise.resolve(result).then(res, rej);
      return (...args: unknown[]) => {
        log.push([prop, args]);
        return proxy;
      };
    },
  });
  return proxy;
}

/** tx z kolejką wyników (po jednym na zapytanie) i dziennikiem wywołań. */
function fakeTx(results: unknown[]) {
  const log: Array<[string, unknown[]]> = [];
  const queue = [...results];
  const next = (kind: string) => (...args: unknown[]) => {
    log.push([kind, args]);
    return chain(queue.shift(), log);
  };
  const tx = {
    select: vi.fn(next("select")),
    insert: vi.fn(next("insert")),
    update: vi.fn(next("update")),
    delete: vi.fn(next("delete")),
    execute: vi.fn(next("execute")),
    transaction: vi.fn(async (fn: (sp: unknown) => unknown) => fn(tx)),
  };
  return { tx: tx as unknown as DbTx & typeof tx, log, queue };
}

const queryCount = (t: ReturnType<typeof fakeTx>["tx"]) =>
  t.select.mock.calls.length + t.insert.mock.calls.length + t.update.mock.calls.length + t.delete.mock.calls.length;

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

describe("flaga VISIT_LINK_ENABLED", () => {
  it.each([[undefined], [""], ["1"], ["TRUE"], ["yes"], [" true"]])("%j → wyłączona", (value) => {
    if (value === undefined) vi.stubEnv("VISIT_LINK_ENABLED", undefined as unknown as string);
    else vi.stubEnv("VISIT_LINK_ENABLED", value);
    expect(isVisitLinkEnabled()).toBe(false);
  });
  it("dokładnie \"true\" → włączona", () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    expect(isVisitLinkEnabled()).toBe(true);
  });
});

describe("token i skrót", () => {
  it("22 znaki base64url, unikalne, bez id wizyty", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const t = generateVisitToken();
      expect(t).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(Buffer.from(t, "base64url")).toHaveLength(16);
      expect(t).not.toContain(APPT.slice(0, 8));
      seen.add(t);
    }
    expect(seen.size).toBe(500);
  });

  it("skrót: SHA-256 hex (64 znaki), deterministyczny, różny od tokenu", () => {
    const t = generateVisitToken();
    const h = hashVisitToken(t);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashVisitToken(t)).toBe(h);
    expect(h).not.toContain(t);
  });

  it.each([
    ["AbCdEfGhIjKlMnOpQr_-12", true],
    ["AbCdEfGhIjKlMnOpQr_-1", false],
    ["AbCdEfGhIjKlMnOpQr_-123", false],
    ["AbCdEfGhIjKlMnOpQr_+12", false],
    ["AbCdEfGhIjKlMnOpQr/-12", false],
    ["AbCdEfGhIjKlMnOpQr.-12", false],
    ["", false],
    [null, false],
    [123, false],
    [APPT, false],
  ] as const)("kształt %j → %s", (value, ok) => {
    expect(isVisitTokenFormat(value)).toBe(ok);
  });

  it("adres linku: NEXT_PUBLIC_APP_URL + /w/<token>; zły token albo adres spoza https → null", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.pl/");
    expect(visitLinkUrl("AbCdEfGhIjKlMnOpQr_-12")).toBe("https://app.example.pl/w/AbCdEfGhIjKlMnOpQr_-12");
    expect(visitLinkUrl("zly")).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "ftp://app.example.pl");
    expect(visitLinkUrl("AbCdEfGhIjKlMnOpQr_-12")).toBeNull();
  });
});

describe("ważność liczona przy odczycie", () => {
  const start = new Date(NOW.getTime() + 2 * HOUR);
  const end = new Date(NOW.getTime() + 3 * HOUR);
  const issued = new Date(NOW.getTime() - HOUR);
  const expiresAt = new Date(issued.getTime() + VISIT_LINK_MAX_TTL_MS);
  const base = { expiresAt, revokedAt: null, appointmentStatus: "scheduled", appointmentEnd: end };

  it("koniec ważności = koniec wizyty + 24 h (przed 90 dniami)", () => {
    expect(visitLinkEffectiveExpiry(expiresAt, end).getTime()).toBe(end.getTime() + VISIT_LINK_AFTER_VISIT_MS);
  });

  it("wizyta za 120 dni → granica 90 dni od wydania", () => {
    const far = new Date(NOW.getTime() + 120 * 24 * HOUR);
    expect(visitLinkEffectiveExpiry(expiresAt, far)).toEqual(expiresAt);
  });

  it.each([
    ["scheduled, przed końcem + 24 h", {}, NOW, true],
    ["confirmed", { appointmentStatus: "confirmed" }, NOW, true],
    ["cancelled", { appointmentStatus: "cancelled" }, NOW, false],
    ["completed", { appointmentStatus: "completed" }, NOW, false],
    ["no_show", { appointmentStatus: "no_show" }, NOW, false],
    ["unieważniony", { revokedAt: NOW }, NOW, false],
    ["dokładnie koniec + 24 h", {}, new Date(end.getTime() + VISIT_LINK_AFTER_VISIT_MS), false],
    ["minutę przed końcem + 24 h", {}, new Date(end.getTime() + VISIT_LINK_AFTER_VISIT_MS - 60_000), true],
    ["po 90 dniach od wydania", { appointmentEnd: new Date(NOW.getTime() + 200 * 24 * HOUR) }, new Date(expiresAt.getTime() + 1), false],
  ] as const)("%s → %s", (_n, patch, at, ok) => {
    expect(isVisitLinkUsable({ ...base, ...patch }, at)).toBe(ok);
  });

  it("wizyta przeniesiona: ważność liczona od nowego końca", () => {
    const moved = new Date(NOW.getTime() + 10 * 24 * HOUR);
    const at = new Date(end.getTime() + 2 * VISIT_LINK_AFTER_VISIT_MS);
    expect(isVisitLinkUsable({ ...base, appointmentEnd: end }, at)).toBe(false);
    expect(isVisitLinkUsable({ ...base, appointmentEnd: moved }, at)).toBe(true);
  });

  it("odwołanie możliwe tylko przed rozpoczęciem", () => {
    expect(isVisitCancellableAt(start, NOW)).toBe(true);
    expect(isVisitCancellableAt(start, start)).toBe(false);
    expect(isVisitCancellableAt(start, end)).toBe(false);
  });
});

describe("issueVisitTokenInTx", () => {
  it("flaga wyłączona → null i zero zapytań", async () => {
    const f = fakeTx([]);
    expect(await issueVisitTokenInTx(f.tx, { salonId: SALON, appointmentId: APPT, source: "panel", now: NOW })).toBeNull();
    expect(queryCount(f.tx)).toBe(0);
  });

  it("flaga włączona: zapis skrótu (nie tokenu), ważność 90 dni, źródło, adres z tokenem", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.pl");
    const f = fakeTx([[{ status: "scheduled" }], [{ id: "tok-1" }], [{ id: "tok-1" }]]);
    const issued = await issueVisitTokenInTx(f.tx, { salonId: SALON, appointmentId: APPT, source: "panel", now: NOW });
    expect(issued).not.toBeNull();
    expect(issued!.url).toBe(`https://app.example.pl/w/${issued!.token}`);
    const values = f.log.find(([m]) => m === "values")![1][0] as Record<string, unknown>;
    expect(values).toMatchObject({ salonId: SALON, appointmentId: APPT, source: "panel" });
    expect(values.tokenHash).toBe(hashVisitToken(issued!.token));
    expect(JSON.stringify(values)).not.toContain(issued!.token);
    expect((values.expiresAt as Date).getTime()).toBe(NOW.getTime() + VISIT_LINK_MAX_TTL_MS);
    // Blokada wiersza wizyty przed wydaniem.
    expect(f.log.some(([m, a]) => m === "for" && a[0] === "update")).toBe(true);
    // Bez nadwyżki — bez unieważniania.
    expect(f.tx.update).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "completed", "no_show", "in_progress"])("wizyta %s → null, bez zapisu", async (status) => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const f = fakeTx([[{ status }]]);
    expect(await issueVisitTokenInTx(f.tx, { salonId: SALON, appointmentId: APPT, source: "panel", now: NOW })).toBeNull();
    expect(f.tx.insert).not.toHaveBeenCalled();
  });

  it("wizyta spoza salonu (brak wiersza) → null", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const f = fakeTx([[]]);
    expect(await issueVisitTokenInTx(f.tx, { salonId: SALON, appointmentId: APPT, source: "booking", now: NOW })).toBeNull();
    expect(f.tx.insert).not.toHaveBeenCalled();
  });

  it(`szósty aktywny token unieważnia najstarszy (limit ${VISIT_LINK_MAX_ACTIVE}), powód superseded`, async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const active = ["old-1", "old-2", "old-3", "old-4", "old-5", "new"].map((id) => ({ id }));
    const f = fakeTx([[{ status: "confirmed" }], [{ id: "new" }], active, []]);
    await issueVisitTokenInTx(f.tx, { salonId: SALON, appointmentId: APPT, source: "panel", now: NOW });
    expect(f.tx.update).toHaveBeenCalledTimes(1);
    const set = f.log.find(([m]) => m === "set")![1][0];
    expect(set).toEqual({ revokedAt: NOW, revokedReason: "superseded" });
  });
});

describe("issueVisitTokenInTx — limit liczy tylko linki z panelu", () => {
  it("source booking: bez odczytu aktywnych i bez unieważniania (link z rezerwacji nigdy nie wypiera)", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const f = fakeTx([[{ status: "scheduled" }], [{ id: "tok-b" }]]);
    const issued = await issueVisitTokenInTx(f.tx, { salonId: SALON, appointmentId: APPT, source: "booking", now: NOW });
    expect(issued?.tokenId).toBe("tok-b");
    // Jedyny select to blokada wizyty; brak zapytania o aktywne tokeny.
    expect(f.tx.select).toHaveBeenCalledTimes(1);
    expect(f.tx.insert).toHaveBeenCalledTimes(1);
    expect(f.tx.update).not.toHaveBeenCalled();
  });

  it("source panel: odczyt aktywnych i UPDATE superseded filtrują po source = panel", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const active = ["p1", "p2", "p3", "p4", "p5", "p6"].map((id) => ({ id }));
    const f = fakeTx([[{ status: "scheduled" }], [{ id: "p6" }], active, []]);
    await issueVisitTokenInTx(f.tx, { salonId: SALON, appointmentId: APPT, source: "panel", now: NOW });
    const wheres = f.log.filter(([m]) => m === "where").map(([, a]) => a[0]);
    // where #1 = blokada wizyty; #2 = aktywne panelu; #3 = UPDATE superseded.
    const dialect = new PgDialect();
    const sqlOf = (w: unknown) => dialect.sqlToQuery(w as SQL);
    for (const w of wheres.slice(1, 3)) {
      const q = sqlOf(w);
      expect(q.sql).toContain('"source" = $');
      expect(q.params).toContain("panel");
    }
  });
});

describe("issueBookingVisitLinkInTx (sposób B)", () => {
  it("flaga wyłączona → null (odpowiedź bez pola), bez punktu zapisu", async () => {
    const f = fakeTx([]);
    expect(await issueBookingVisitLinkInTx(f.tx, { salonId: SALON, appointmentId: APPT })).toBeNull();
    expect(f.tx.transaction).not.toHaveBeenCalled();
    expect(queryCount(f.tx)).toBe(0);
  });

  it("flaga włączona → punkt zapisu, źródło booking, adres", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.pl");
    const f = fakeTx([[{ status: "scheduled" }], [{ id: "tok-b" }], [{ id: "tok-b" }]]);
    const r = await issueBookingVisitLinkInTx(f.tx, { salonId: SALON, appointmentId: APPT });
    expect(f.tx.transaction).toHaveBeenCalledTimes(1);
    expect(r?.tokenId).toBe("tok-b");
    expect(r?.url).toMatch(/^https:\/\/app\.example\.pl\/w\/[A-Za-z0-9_-]{22}$/);
    const values = f.log.find(([m]) => m === "values")![1][0] as Record<string, unknown>;
    expect(values.source).toBe("booking");
  });

  it("błąd wydania → { url: null } bez rzucenia (rezerwacja zostaje), log bez treści błędu", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const f = fakeTx([]);
    f.tx.transaction.mockRejectedValueOnce(new Error("23505 duplicate token_hash secret-detail"));
    await expect(issueBookingVisitLinkInTx(f.tx, { salonId: SALON, appointmentId: APPT })).resolves.toEqual({
      url: null,
      tokenId: null,
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("secret-detail");
  });
});

describe("unieważnienie", () => {
  it("automatyczne przy wyłączonej fladze → 0 i zero zapytań", async () => {
    const f = fakeTx([]);
    expect(await revokeVisitTokensInTx(f.tx, SALON, APPT, "cancelled", NOW)).toBe(0);
    expect(queryCount(f.tx)).toBe(0);
  });

  it("automatyczne przy włączonej fladze → UPDATE z powodem i liczba", async () => {
    vi.stubEnv("VISIT_LINK_ENABLED", "true");
    const f = fakeTx([[{ id: "a" }, { id: "b" }]]);
    expect(await revokeVisitTokensInTx(f.tx, SALON, APPT, "completed", NOW)).toBe(2);
    expect(f.log.find(([m]) => m === "set")![1][0]).toEqual({ revokedAt: NOW, revokedReason: "completed" });
  });

  it("ręczne działa także przy wyłączonej fladze (powód manual)", async () => {
    const f = fakeTx([[{ id: "a" }]]);
    expect(await revokeVisitTokensManuallyInTx(f.tx, SALON, APPT, NOW)).toBe(1);
    expect(f.log.find(([m]) => m === "set")![1][0]).toEqual({ revokedAt: NOW, revokedReason: "manual" });
  });
});

describe("log zdarzeń", () => {
  it("tylko zdarzenie i pola z listy — bez tokenu, skrótu, IP i telefonu", () => {
    const token = generateVisitToken();
    logVisitLinkEvent("view", { appointmentId: APPT, salonId: SALON, tokenId: "tok-1" });
    logVisitLinkEvent("invalid", { count: 1 });
    const logged = JSON.stringify(logger.info.mock.calls);
    expect(logged).toContain('"event":"view"');
    expect(logged).not.toContain(token);
    expect(logged).not.toContain(hashVisitToken(token));
    expect(logger.info.mock.calls[1]![1]).toEqual({ event: "invalid", count: 1 });
  });
});
