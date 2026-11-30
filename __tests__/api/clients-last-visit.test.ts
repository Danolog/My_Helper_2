/**
 * „Ostatnia wizyta” klientki = najpóźniejsza wizyta, która już się odbyła:
 * termin nie później niż teraz, status inny niż anulowana i nieobecność.
 *
 * Wcześniej oba miejsca liczyły MAX(start_time) ze wszystkich wizyt salonu:
 * - lista klientów (`GET /api/clients`, kolumna i filtr „Ostatnia wizyta”)
 *   pokazywała przyszłą albo anulowaną wizytę jako ostatnią;
 * - „tęsknimy” (`/api/notifications/we-miss-you`) uznawał za aktywną klientkę
 *   ze świeżo anulowaną albo nieodbytą wizytą.
 * Klientka z umówioną przyszłą wizytą nie dostaje „tęsknimy” (NOT EXISTS obok
 * warunków nieaktywności), także gdy ostatnia odbyta wizyta była dawno.
 *
 * Brama salonu to prawdziwy budowniczy zapytań drizzle (`pg-proxy`), który
 * zamiast bazy zapisuje SQL i parametry; test czyta warunek podzapytania
 * wizyt w wyrenderowanym SQL.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Captured = { sql: string; params: unknown[] };

const h = vi.hoisted(() => ({
  /** UUID v4 — „tęsknimy” odrzuca salonId spoza formatu (400). */
  salonId: "00000000-0000-4000-8000-00000000000a",
  captured: [] as Array<{ sql: string; params: unknown[] }>,
  throwingPool: (name: string) =>
    new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === "then") return undefined;
          throw new Error(`${name} użyte w trasie salonu (${String(prop)})`);
        },
      }
    ),
}));

vi.mock("@/lib/db", () => ({ db: h.throwingPool("db") }));
vi.mock("@/lib/server/repository", async () => {
  const { drizzle } = await import("drizzle-orm/pg-proxy");
  const tx = drizzle(async (sql: string, params: unknown[]) => {
    h.captured.push({ sql, params });
    return { rows: [] };
  });
  return {
    forSalon: (salonId: string) => ({
      salonId,
      raw: async (fn: (t: unknown) => unknown) => fn(tx),
    }),
  };
});
vi.mock("@/lib/auth-middleware", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/auth-middleware")>()),
  requireAuth: vi.fn().mockResolvedValue({
    session: { user: { id: "user-1" } },
    user: { id: "user-1" },
  }),
}));
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: vi.fn().mockResolvedValue({
    salonId: h.salonId,
    role: "owner",
    employeeId: null,
    userId: "user-1",
  }),
}));
// Moduł „tęsknimy” jest zamrożony (pilnuje tego frozen-routes-guard);
// tu sprawdzamy zapytanie samej trasy.
vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "clientMarketing" ? false : actual.isModuleFrozen(key),
  };
});
// Bramka CRON_SECRET zostaje prawdziwa; moduł sesji bez adaptera.
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: vi.fn() } } }));

import { GET as listClients } from "@/app/api/clients/route";
import { GET as weMissYouGet } from "@/app/api/notifications/we-miss-you/route";
import { dayAfter } from "@/lib/last-visit";
import { createMockRequest, parseResponse } from "./helpers";

const SALON = h.salonId;

const SECRET = "test-cron-secret";

/** Treść nawiasu otwartego na pozycji `open` (z uwzględnieniem zagnieżdżeń). */
function balanced(text: string, open: number): string {
  expect(text[open], `brak "(" na pozycji ${open} w: ${text}`).toBe("(");
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error(`niezamknięty nawias w: ${text}`);
}

/** Składniki AND najwyższego poziomu (nawiasy zagnieżdżone zostają w całości). */
function topLevelConjuncts(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")") depth--;
    else if (depth === 0 && text.startsWith(" and ", i)) {
      parts.push(text.slice(start, i).trim());
      start = i + 5;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** Wartość parametru $n z fragmentu dopasowanego wyrażeniem z jedną grupą (\d+). */
function paramOf(q: Captured, fragment: string, re: RegExp): unknown {
  const m = re.exec(fragment);
  expect(m, `brak ${re} w: ${fragment}`).not.toBeNull();
  return q.params[Number(m![1]) - 1];
}

/** Parametr czasu leży w przedziale wywołania trasy (to „teraz” z zapytania). */
function expectNow(value: unknown, before: Date, after: Date) {
  const at = new Date(String(value)).getTime();
  expect(at).toBeGreaterThanOrEqual(before.getTime());
  expect(at).toBeLessThanOrEqual(after.getTime());
}

/**
 * Wykluczenie anulowanych i nieobecności — niezależnie od zapisu: literały
 * w NOT IN albo parametry ($n), wielkość liter i odstępy dowolne.
 */
function expectExcludesCancelled(q: Captured, fragment: string) {
  const m = /"appointments"\."status" not in \(([^)]*)\)/i.exec(fragment);
  expect(m, `brak wykluczenia statusów w: ${fragment}`).not.toBeNull();
  const values = m![1]!.split(",").map((item) => {
    const v = item.trim();
    const param = /^\$(\d+)$/.exec(v);
    return param ? String(q.params[Number(param[1]) - 1]) : v.replace(/^'|'$/g, "");
  });
  expect(values.sort()).toEqual(["cancelled", "no_show"]);
}

/** Jawny warunek salonu na wizytach (kontrakt raw()). */
function expectSalonScope(q: Captured, fragment: string) {
  expect(paramOf(q, fragment, /"appointments"\."salon_id" = \$(\d+)/)).toBe(SALON);
}

/** Warunek WHERE podzapytania ostatniej wizyty (agregacja po kliencie). */
function lastVisitWhere(q: Captured): string {
  const m = /from "appointments" where (.+?) group by "appointments"\."client_id"/.exec(q.sql);
  expect(m, `brak podzapytania ostatniej wizyty w: ${q.sql}`).not.toBeNull();
  return m![1]!;
}

/**
 * Podzapytanie liczy tylko wizyty odbyte: start_time <= chwila zapytania
 * (parametr z przedziału wywołania) i status poza anulowaną/nieobecnością.
 */
function expectPastVisitsOnly(q: Captured, before: Date, after: Date) {
  const where = lastVisitWhere(q);
  expectNow(paramOf(q, where, /"appointments"\."start_time" <= \$(\d+)/), before, after);
  expectExcludesCancelled(q, where);
  expectSalonScope(q, where);
}

/** Zapytanie „tęsknimy” o nieaktywne klientki (jedyne czytające wizyty). */
async function captureWeMissYou() {
  const before = new Date();
  const { status } = await parseResponse(
    await weMissYouGet(
      createMockRequest(`http://localhost/api/notifications/we-miss-you?salonId=${SALON}`, {
        headers: { authorization: `Bearer ${SECRET}` },
      })
    )
  );
  const after = new Date();
  expect(status).toBe(200);
  const q = h.captured.find((c) => /from "appointments"/.test(c.sql));
  expect(q, "zapytanie nieaktywnych klientów").toBeDefined();
  return { q: q!, before, after };
}

/** Składniki AND najwyższego poziomu w WHERE zapytania o klientki. */
function outerWhereConjuncts(q: Captured): string[] {
  // WHERE poza nawiasami — podzapytania mają własne WHERE.
  let depth = 0;
  let at = -1;
  for (let i = 0; i < q.sql.length && at < 0; i++) {
    if (q.sql[i] === "(") depth++;
    else if (q.sql[i] === ")") depth--;
    else if (depth === 0 && q.sql.startsWith(" where (", i)) at = i;
  }
  expect(at, `brak WHERE zapytania o klientki w: ${q.sql}`).toBeGreaterThan(-1);
  return topLevelConjuncts(balanced(q.sql, at + " where ".length));
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = SECRET;
  h.captured.length = 0;
});

describe("ostatnia wizyta bez przyszłych, anulowanych i nieodbytych", () => {
  it("GET /api/clients: kolumna lastVisit z wizyt odbytych", async () => {
    const before = new Date();
    const { status } = await parseResponse(
      await listClients(createMockRequest("http://localhost/api/clients"))
    );
    const after = new Date();
    expect(status).toBe(200);
    expect(h.captured).toHaveLength(1);
    expectPastVisitsOnly(h.captured[0]!, before, after);
  });

  it("GET /api/clients z filtrem lastVisitTo: cały dzień, na tej samej ostatniej wizycie", async () => {
    const before = new Date();
    const { status } = await parseResponse(
      await listClients(createMockRequest("http://localhost/api/clients?lastVisitTo=2026-01-31"))
    );
    const after = new Date();
    expect(status).toBe(200);
    const q = h.captured[0]!;
    expectPastVisitsOnly(q, before, after);
    // < początek 1.02, czyli z wizytami z całego 31.01 (samo <= 31.01 to <= północ).
    const outer = outerWhereConjuncts(q);
    const filter = outer.find((c) => c.includes('"last_visit"'));
    expect(filter, outer.join(" | ")).toBeDefined();
    expect(paramOf(q, filter!, /"last_visit" < \$(\d+)/)).toBe("2026-02-01");
  });

  it("GET /api/clients z lastVisitTo innym niż data: porównanie wartości jak przyszła", async () => {
    const { status } = await parseResponse(
      await listClients(
        createMockRequest("http://localhost/api/clients?lastVisitTo=2026-01-31T12:00:00")
      )
    );
    expect(status).toBe(200);
    const q = h.captured[0]!;
    const filter = outerWhereConjuncts(q).find((c) => c.includes('"last_visit"'));
    expect(paramOf(q, filter!, /"last_visit" <= \$(\d+)/)).toBe("2026-01-31T12:00:00");
  });

  it("GET /api/notifications/we-miss-you: nieaktywność liczona od wizyt odbytych", async () => {
    const { q, before, after } = await captureWeMissYou();
    expectPastVisitsOnly(q, before, after);
  });

  it("GET /api/notifications/we-miss-you: wyklucza klientki z umówioną przyszłą wizytą w tym salonie", async () => {
    const { q, before, after } = await captureWeMissYou();
    const exclusion = outerWhereConjuncts(q).find((c) => /^not exists /i.test(c));
    expect(exclusion, `brak NOT EXISTS w: ${q.sql}`).toBeDefined();
    const sub = balanced(exclusion!, exclusion!.indexOf("("));
    expect(sub).toMatch(/from "appointments"/);
    expectSalonScope(q, sub);
    expect(sub).toContain('"appointments"."client_id" = "clients"."id"');
    expectNow(paramOf(q, sub, /"appointments"\."start_time" > \$(\d+)/), before, after);
    // Anulowana albo nieodbyta przyszła wizyta nie chroni przed „tęsknimy”.
    expectExcludesCancelled(q, sub);
  });

  // Przypadki z recenzji PR #590: przyszła rezerwacja wyklucza klientkę w obu
  // gałęziach „nieaktywności”, bo NOT EXISTS stoi obok OR, a nie w jednej gałęzi.
  it("(a) ostatnia odbyta wizyta przed progiem + przyszła rezerwacja: wykluczenie obejmuje tę gałąź", async () => {
    const { q } = await captureWeMissYou();
    const outer = outerWhereConjuncts(q);
    const branches = outer.find((c) => / or /.test(c));
    expect(branches, outer.join(" | ")).toBeDefined();
    expect(branches).toMatch(/"last_visit" IS NOT NULL/i);
    expect(branches).toMatch(/"last_visit" < \$\d+::timestamp/);
    expect(outer.some((c) => /^not exists /i.test(c))).toBe(true);
  });

  it("(b) bez odbytej wizyty, dodana przed progiem + przyszła rezerwacja: wykluczenie obejmuje tę gałąź", async () => {
    const { q } = await captureWeMissYou();
    const outer = outerWhereConjuncts(q);
    const branches = outer.find((c) => / or /.test(c));
    expect(branches, outer.join(" | ")).toBeDefined();
    expect(branches).toMatch(/"last_visit" is null/i);
    expect(branches).toMatch(/"clients"\."created_at" < \$\d+/);
    expect(outer.some((c) => /^not exists /i.test(c))).toBe(true);
    // Warunek salonu klientek też na najwyższym poziomie.
    expect(paramOf(q, outer.join(" and "), /"clients"\."salon_id" = \$(\d+)/)).toBe(SALON);
  });
});

describe("dayAfter — górna granica „ostatnia wizyta do dnia”", () => {
  it("zwykły dzień, koniec miesiąca, koniec roku, 29 lutego", () => {
    expect(dayAfter("2026-01-15")).toBe("2026-01-16");
    expect(dayAfter("2026-01-31")).toBe("2026-02-01");
    expect(dayAfter("2026-12-31")).toBe("2027-01-01");
    expect(dayAfter("2028-02-28")).toBe("2028-02-29");
    expect(dayAfter("2028-02-29")).toBe("2028-03-01");
  });

  it("inny zapis albo nieistniejąca data: null", () => {
    expect(dayAfter("2026-02-30")).toBeNull();
    expect(dayAfter("2026-13-01")).toBeNull();
    expect(dayAfter("2026-01-31T12:00:00")).toBeNull();
    expect(dayAfter("31.01.2026")).toBeNull();
    expect(dayAfter("")).toBeNull();
  });
});
