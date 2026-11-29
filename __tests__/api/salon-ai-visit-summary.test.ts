/**
 * GET/PUT /api/salon/ai-visit-summary — opcja podsumowania wizyty (AI) salonu.
 *
 * Przez prawdziwą bramkę (requireSalonStaff) i prawdziwe forSalon —
 * mockowane tylko krawędzie z salon-staff-harness (sesja, pule bazy).
 * Argument `set(...)` UPDATE jest przechwytywany i renderowany dialektem
 * Postgresa: tak sprawdzamy, że zapis to jeden atomowy `jsonb_set` na
 * kluczu `aiVisitSummary` z historią dopisywaną w tym samym UPDATE (bez
 * odczytu i zapisu całego settingsJson). Wynik tego SQL na prawdziwej bazie
 * (historia, limit, inne klucze) sprawdza
 * `__tests__/pg/salon-ai-visit-summary.pg.test.ts`.
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET, PUT } from "@/app/api/salon/ai-visit-summary/route";
import {
  AI_VISIT_SUMMARY_HISTORY_LIMIT,
  AI_VISIT_SUMMARY_KEY,
  AI_VISIT_SUMMARY_NOTICE_OUTDATED,
  AI_VISIT_SUMMARY_NOTICE_VERSION,
} from "@/lib/ai/visit-summary-option";
import { SALON_A } from "./salon-staff-harness";
import type { SQL } from "drizzle-orm";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  /** Argumenty każdego tx.update(...).set(x). */
  const setArgs: Record<string, unknown>[] = [];
  const state = { failDb: false };

  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) => {
      if (state.failDb) return Promise.reject(new Error("connection refused"));
      return m.db.transaction((tx) =>
        fn({
          ...tx,
          update: () => {
            const chain = tx.update();
            chain.set = (v: Record<string, unknown>) => {
              setArgs.push(v);
              return chain;
            };
            return chain;
          },
        })
      );
    },
  };

  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { m, setArgs, state, db, logger };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));

const { m } = h;
const dialect = new PgDialect();
const FIXED_NOW = new Date("2026-11-29T18:00:00.000Z");
const OWNER_ID = "owner-a";

function put(body: unknown) {
  return PUT(
    new Request("http://localhost/api/salon/ai-visit-summary", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

/** SQL wartości `settingsJson` z ostatniego UPDATE: tekst i parametry. */
function lastSettingsWrite() {
  const arg = h.setArgs.at(-1);
  expect(arg, "brak tx.update().set()").toBeDefined();
  expect(Object.keys(arg!)).toEqual(["settingsJson"]);
  return dialect.sqlToQuery(arg!.settingsJson as SQL);
}

/** Wpis zmiany z parametrów zapisu (ten sam JSON idzie jako stan i jako wpis historii). */
function writtenChange(): Record<string, unknown> {
  const { params } = lastSettingsWrite();
  const json = params.filter((p): p is string => typeof p === "string" && p.startsWith("{"));
  expect(new Set(json).size, "jeden wpis zmiany w zapisie").toBe(1);
  return JSON.parse(json[0]!) as Record<string, unknown>;
}

function loggedText(): string {
  return JSON.stringify(
    [h.logger.info, h.logger.warn, h.logger.error, h.logger.debug].flatMap((fn) => fn.mock.calls)
  );
}

const ENABLE = { enabled: true, noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION };

beforeEach(() => {
  m.reset();
  h.setArgs.length = 0;
  h.state.failDb = false;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("GET /api/salon/ai-visit-summary", () => {
  it("200: włączona przy bieżącej wersji — enabled, current, changedAt; bez historii i bez id użytkownika", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([
      {
        option: {
          enabled: true,
          noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
          changedAt: FIXED_NOW.toISOString(),
          changedBy: OWNER_ID,
          history: [{ enabled: true, changedBy: OWNER_ID }],
        },
      },
    ]);

    const res = await GET();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { enabled: true, current: true, storedEnabled: true, changedAt: FIXED_NOW.toISOString() },
    });
    expect(JSON.stringify(body)).not.toContain(OWNER_ID);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("200: brak klucza → wyłączona", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ option: null }]);

    expect((await (await GET()).json()).data).toEqual({
      enabled: false,
      current: false,
      storedEnabled: false,
      changedAt: null,
    });
  });

  it("200: starsza wersja ostrzeżenia → enabled false, current false, storedEnabled z zapisu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([
      { option: { enabled: true, noticeVersion: "2026-01-01", changedAt: FIXED_NOW.toISOString() } },
    ]);

    const data = (await (await GET()).json()).data;
    expect(data.enabled).toBe(false);
    expect(data.current).toBe(false);
    // Karta odróżnia włączenie przy starszej treści od ręcznego wyłączenia.
    expect(data.storedEnabled).toBe(true);
  });

  it("401 bez sesji", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)(
    "200 dla roli %s: tylko { enabled } — bez daty, wersji, historii i changedBy",
    async (role) => {
      m.asStaffOf(SALON_A, role);
      m.txRows.push([
        {
          option: {
            enabled: true,
            noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
            changedAt: FIXED_NOW.toISOString(),
            changedBy: OWNER_ID,
            history: [{ enabled: true, changedBy: OWNER_ID }],
          },
        },
      ]);

      const res = await GET();
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body).toEqual({ success: true, data: { enabled: true } });
      expect(Object.keys(body.data)).toEqual(["enabled"]);
      const text = JSON.stringify(body);
      for (const hidden of [
        OWNER_ID,
        AI_VISIT_SUMMARY_NOTICE_VERSION,
        FIXED_NOW.toISOString(),
        "history",
        "current",
        "storedEnabled",
        "changedAt",
        "noticeVersion",
      ]) {
        expect(text).not.toContain(hidden);
      }
      // Odczyt w kontekście salonu z sesji pracownika.
      expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
    }
  );

  it.each([
    ["wyłączona", { enabled: false, noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION }],
    ["przy starszej wersji ostrzeżenia", { enabled: true, noticeVersion: "2026-01-01" }],
    ["bez klucza", null],
  ])("200 dla recepcji: opcja %s → { enabled: false }", async (_label, option) => {
    m.asStaffOf(SALON_A, "receptionist");
    m.txRows.push([{ option }]);

    expect((await (await GET()).json()).data).toEqual({ enabled: false });
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await GET()).status).toBe(404);
  });

  it("404: wiersz salonu nie istnieje", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await GET()).status).toBe(404);
  });

  it("500: błąd bazy", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await GET();
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
  });
});

describe("PUT /api/salon/ai-visit-summary", () => {
  it("200: włączenie przy bieżącej wersji — stan i data z serwera, changedBy z sesji", async () => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
    m.asOwnerOf(SALON_A, OWNER_ID);
    m.txRows.push([{ id: SALON_A }]);

    const res = await put(ENABLE);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({
      success: true,
      data: { enabled: true, current: true, storedEnabled: true, changedAt: FIXED_NOW.toISOString() },
    });
    expect(writtenChange()).toEqual({
      enabled: true,
      noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
      changedAt: FIXED_NOW.toISOString(),
      changedBy: OWNER_ID,
    });
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("changedBy, changedAt i wersja z serwera, nawet przy podrobionych polach w body", async () => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
    m.asOwnerOf(SALON_A, OWNER_ID);
    m.txRows.push([{ id: SALON_A }]);

    const res = await put({
      ...ENABLE,
      changedBy: "attacker-user",
      changedAt: "2020-01-01T00:00:00.000Z",
      history: [],
      salonId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });

    expect(res.status).toBe(200);
    const change = writtenChange();
    expect(change.changedBy).toBe(OWNER_ID);
    expect(change.changedAt).toBe(FIXED_NOW.toISOString());
    expect(JSON.stringify(lastSettingsWrite().params)).not.toContain("attacker-user");
    expect(JSON.stringify(lastSettingsWrite().params)).not.toContain("2020-01-01");
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("200: wyłączenie bez wersji w body — wpis z enabled false", async () => {
    vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
    m.asOwnerOf(SALON_A, OWNER_ID);
    m.txRows.push([{ id: SALON_A }]);

    const res = await put({ enabled: false });

    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      enabled: false,
      current: true,
      storedEnabled: false,
      changedAt: FIXED_NOW.toISOString(),
    });
    expect(writtenChange()).toEqual({
      enabled: false,
      noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
      changedAt: FIXED_NOW.toISOString(),
      changedBy: OWNER_ID,
    });
  });

  it("200: wyłączenie działa także ze starszą wersją w body", async () => {
    m.asOwnerOf(SALON_A, OWNER_ID);
    m.txRows.push([{ id: SALON_A }]);

    expect((await put({ enabled: false, noticeVersion: "2026-01-01" })).status).toBe(200);
    expect(writtenChange().enabled).toBe(false);
  });

  it.each([
    ["wyłączenie ze starszą wersją", false, "2026-01-01"],
    ["włączenie z bieżącą wersją", true, AI_VISIT_SUMMARY_NOTICE_VERSION],
  ])(
    "%s i podrobionymi changedBy/changedAt → zapis z bieżącą wersją, changedBy z sesji, changedAt serwera",
    async (_label, enabled, noticeVersion) => {
      vi.useFakeTimers({ now: FIXED_NOW, toFake: ["Date"] });
      m.asOwnerOf(SALON_A, OWNER_ID);
      m.txRows.push([{ id: SALON_A }]);

      const res = await put({
        enabled,
        noticeVersion,
        changedBy: "attacker-user",
        changedAt: "2020-01-01T00:00:00.000Z",
      });

      expect(res.status).toBe(200);
      // Dokładnie wartości przekazane do zapisu (parametr wpisu w UPDATE).
      expect(writtenChange()).toEqual({
        enabled,
        noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
        changedAt: FIXED_NOW.toISOString(),
        changedBy: OWNER_ID,
      });
      const params = JSON.stringify(lastSettingsWrite().params);
      for (const forged of ["attacker-user", "2020-01-01", "2026-01-01"]) {
        expect(params).not.toContain(forged);
      }
    }
  );

  it("zapis atomowy: jeden jsonb_set na kluczu aiVisitSummary, historia dopisywana w SQL z limitem", async () => {
    m.asOwnerOf(SALON_A, OWNER_ID);
    m.txRows.push([{ id: SALON_A }]);

    expect((await put(ENABLE)).status).toBe(200);

    expect(h.setArgs).toHaveLength(1);
    const write = lastSettingsWrite();
    // Nowa wartość budowana z bieżącej kolumny w tym samym UPDATE.
    // Ścieżka jsonb_set i odczyt historii: klucz jako parametr, nie literał w SQL.
    expect(write.sql).toMatch(
      /^jsonb_set\(coalesce\("salons"\."settings_json", '\{\}'::jsonb\), array\[\$\d+::text\], /
    );
    expect(write.sql).not.toContain(AI_VISIT_SUMMARY_KEY);
    expect(write.params).toContain(AI_VISIT_SUMMARY_KEY);
    // Historia: poprzednia tablica (obcy kształt → pusta) || nowy wpis, ostatnie N.
    expect(write.sql).toMatch(/"salons"\."settings_json" -> \$\d+::text -> 'history'/);
    expect(write.sql).toContain("jsonb_typeof(");
    expect(write.sql).toContain("jsonb_build_array(");
    expect(write.sql).toContain("with ordinality");
    expect(write.sql).toContain("jsonb_agg(");
    expect(write.sql).toContain("jsonb_build_object('history', ");
    expect(write.params).toContain(AI_VISIT_SUMMARY_HISTORY_LIMIT);
    // Żadnego parametru z całym obiektem ustawień (np. inne klucze settingsJson).
    for (const p of write.params) {
      if (typeof p === "string" && p.startsWith("{")) {
        expect(Object.keys(JSON.parse(p)).sort()).toEqual(
          ["changedAt", "changedBy", "enabled", "noticeVersion"].sort()
        );
      }
    }

    // UPDATE zawężony do salonu z sesji.
    const update = m.writes.find((w) => w.op === "update");
    const where = dialect.sqlToQuery(update!.where as SQL);
    expect(where.sql).toBe('"salons"."id" = $1');
    expect(where.params).toEqual([SALON_A]);
  });

  it("log: tylko salonId, enabled i noticeVersion — bez id użytkownika", async () => {
    m.asOwnerOf(SALON_A, OWNER_ID);
    m.txRows.push([{ id: SALON_A }]);

    expect((await put(ENABLE)).status).toBe(200);

    expect(h.logger.info).toHaveBeenCalledWith(expect.any(String), {
      salonId: SALON_A,
      enabled: true,
      noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION,
    });
    expect(loggedText()).not.toContain(OWNER_ID);
  });

  it.each([
    ["starsza wersja", "2026-01-01"],
    ["pusty napis", ""],
  ])("409 NOTICE_OUTDATED: włączenie — %s; bez zapisu", async (_label, noticeVersion) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: SALON_A }]);

    const res = await put({ enabled: true, noticeVersion });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body).toMatchObject({ success: false, code: AI_VISIT_SUMMARY_NOTICE_OUTDATED });
    expect(typeof body.error).toBe("string");
    expect(h.setArgs).toEqual([]);
    expect(m.writes.filter((w) => w.op === "update")).toEqual([]);
  });

  it.each([
    ["brak enabled", { noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION }],
    ["enabled jako napis", { enabled: "true", noticeVersion: AI_VISIT_SUMMARY_NOTICE_VERSION }],
    ["włączenie bez wersji", { enabled: true }],
    ["wersja jako liczba", { enabled: true, noticeVersion: 20261129 }],
    ["wersja dłuższa niż 32 znaki", { enabled: true, noticeVersion: "x".repeat(33) }],
    ["tablica zamiast obiektu", [true]],
  ])("400: %s — bez zapisu", async (_label, body) => {
    m.asOwnerOf(SALON_A);

    const res = await put(body);

    expect(res.status).toBe(400);
    expect(h.setArgs).toEqual([]);
  });

  it("400: body nie jest JSON-em", async () => {
    m.asOwnerOf(SALON_A);
    expect((await put("{nie-json")).status).toBe(400);
    expect(h.setArgs).toEqual([]);
  });

  it("401 bez sesji", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await put(ENABLE)).status).toBe(401);
    expect(h.setArgs).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)("403 dla roli %s — brak zapisu", async (role) => {
    m.asStaffOf(SALON_A, role);
    m.txRows.push([{ id: SALON_A }]);

    const res = await put(ENABLE);

    expect(res.status).toBe(403);
    expect(h.setArgs).toEqual([]);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("403 dla recepcji także z grantem temporary_access (trasa tylko dla właściciela)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    m.hasTemporaryAccess.mockResolvedValue(true);

    expect((await put(ENABLE)).status).toBe(403);
    expect(h.setArgs).toEqual([]);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    expect((await put(ENABLE)).status).toBe(404);
    expect(h.setArgs).toEqual([]);
  });

  it("404: UPDATE nie trafił w żaden wiersz salonu", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await put(ENABLE)).status).toBe(404);
  });

  it("500: błąd bazy — ogólny komunikat", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;

    const res = await put(ENABLE);

    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
    expect(h.logger.error).toHaveBeenCalled();
  });
});
