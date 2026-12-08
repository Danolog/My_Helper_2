/**
 * POST/DELETE /api/salon/hosted-notice — akceptacja i wycofanie informacji salonu
 * o danych klientów (wzór MyHelpera).
 *
 * Przez prawdziwą bramkę (requireSalonStaff) i prawdziwe forSalon; atrapy tylko na
 * krawędziach (sesja, pule bazy z salon-staff-harness, tryb tylko do odczytu, logger).
 * Argument set(...) UPDATE renderowany dialektem Postgresa: zapis to jeden
 * jsonb_set na kluczu hostedNotice. Rozdzielenie salonów na prawdziwej bazie:
 * __tests__/pg/salon-hosted-notice.pg.test.ts.
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, POST } from "@/app/api/salon/hosted-notice/route";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { CURRENT_SALON_NOTICE_TEMPLATE, OPERATOR_EMAIL_DOMAINS } from "@/lib/legal/salon-notice";
import { SALON_A, SALON_B } from "./salon-staff-harness";
import type { SQL } from "drizzle-orm";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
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
  const requireWritableSalon = vi.fn();
  return { m, setArgs, state, db, logger, requireWritableSalon };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
vi.mock("@/lib/salon-write-access", () => ({ requireWritableSalon: h.requireWritableSalon }));

const { m } = h;
const dialect = new PgDialect();

const ACCEPTED_AT = new Date("2026-12-07T10:00:00.000Z");
const VALID_SETTINGS = { sellerLegalName: "Anna Kowalska Studio Ania", nip: "1234563218" };
const VALID_SALON = { name: "Studio Ania", email: "kontakt@studio-ania.pl", settingsJson: VALID_SETTINGS };

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/salon/hosted-notice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

const accept = () => post({ templateId: CURRENT_SALON_NOTICE_TEMPLATE });

/** Wartość settingsJson z ostatniego UPDATE: tekst SQL i parametry. */
function lastSettingsWrite() {
  const arg = h.setArgs.at(-1);
  expect(arg, "brak tx.update().set()").toBeDefined();
  expect(Object.keys(arg!)).toEqual(["settingsJson"]);
  return dialect.sqlToQuery(arg!.settingsJson as SQL);
}

function expectNoWrites() {
  expect(m.insertedValues).toEqual([]);
  expect(h.setArgs).toEqual([]);
  expect(m.writes).toEqual([]);
}

function readOnly() {
  return NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 });
}

beforeEach(() => {
  m.reset();
  h.setArgs.length = 0;
  h.state.failDb = false;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
  h.requireWritableSalon.mockResolvedValue(null);
});

describe("POST /api/salon/hosted-notice — bramki", () => {
  it("401: bez sesji, bez zapytań trasy", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await accept()).status).toBe(401);
    expectNoWrites();
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(["receptionist", "employee"] as const)("403: %s salonu nie akceptuje", async (role) => {
    m.asStaffOf(SALON_A, role);
    expect((await accept()).status).toBe(403);
    expectNoWrites();
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("404: konto bez salonu", async () => {
    m.signIn("no-salon");
    m.ctxRows.push([], []);
    expect((await accept()).status).toBe(404);
    expectNoWrites();
  });

  it("409 DEMO_SALON: salon demonstracyjny, przed bramką zapisu i bazą", async () => {
    m.asOwnerOf(DEMO_SALON_ID);
    const res = await accept();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: "DEMO_SALON" });
    expect(h.requireWritableSalon).not.toHaveBeenCalled();
    expect(m.rlsSalonIds()).toEqual([]);
    expectNoWrites();
  });

  it("403 SALON_READ_ONLY: salon bez pełnego dostępu", async () => {
    m.asOwnerOf(SALON_A);
    h.requireWritableSalon.mockResolvedValue(readOnly());
    const res = await accept();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("SALON_READ_ONLY");
    expect(h.requireWritableSalon).toHaveBeenCalledWith(SALON_A);
    expectNoWrites();
  });
});

describe("POST /api/salon/hosted-notice — walidacja", () => {
  it.each([
    ["nie-JSON", "{"],
    ["brak templateId", {}],
    ["pusty templateId", { templateId: "  " }],
    ["templateId nie napis", { templateId: 1 }],
    ["za długi templateId", { templateId: "x".repeat(65) }],
    ["obce pole (salonId z body)", { templateId: CURRENT_SALON_NOTICE_TEMPLATE, salonId: SALON_B }],
  ])("400: %s", async (_label, body) => {
    m.asOwnerOf(SALON_A);
    expect((await post(body)).status).toBe(400);
    expectNoWrites();
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("409 SALON_NOTICE_TEMPLATE_STALE: inna wersja wzoru niż bieżąca", async () => {
    m.asOwnerOf(SALON_A);
    const res = await post({ templateId: "klauzula-salonu.v0" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      success: false,
      code: "SALON_NOTICE_TEMPLATE_STALE",
      currentTemplateId: CURRENT_SALON_NOTICE_TEMPLATE,
    });
    expectNoWrites();
  });
});

describe("POST /api/salon/hosted-notice — dane salonu", () => {
  it.each([
    ["brak pełnej nazwy firmy", { ...VALID_SALON, settingsJson: {} }, ["legalName"]],
    ["settingsJson null", { ...VALID_SALON, settingsJson: null }, ["legalName"]],
    ["nazwa firmy bez litery", { ...VALID_SALON, settingsJson: { sellerLegalName: "123" } }, ["legalName"]],
    ["brak e-maila", { ...VALID_SALON, email: null }, ["email"]],
    ["e-mail operatora", { ...VALID_SALON, email: `biuro@${OPERATOR_EMAIL_DOMAINS[0]}` }, ["email", "operator"]],
    ["wszystko puste", { name: " ", email: "", settingsJson: {} }, ["legalName", "salonName", "email"]],
  ])("409 SALON_NOTICE_DATA_MISSING: %s", async (_label, row, missing) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([row]);
    const res = await accept();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: "SALON_NOTICE_DATA_MISSING", missing });
    expectNoWrites();
  });

  it("404: wiersz salonu nie istnieje w transakcji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await accept()).status).toBe(404);
    expectNoWrites();
  });
});

describe("POST /api/salon/hosted-notice — zapis", () => {
  it("200: wiersz historii i stan w settingsJson w jednej transakcji salonu z sesji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([VALID_SALON], [{ acceptedAt: ACCEPTED_AT }], []);

    const res = await accept();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: {
        accepted: true,
        templateId: CURRENT_SALON_NOTICE_TEMPLATE,
        acceptedAt: ACCEPTED_AT.toISOString(),
      },
    });

    expect(m.insertedValues).toEqual([
      {
        salonId: SALON_A,
        userId: "owner-a",
        document: "salon_notice",
        version: CURRENT_SALON_NOTICE_TEMPLATE,
        source: "settings",
      },
    ]);
    const write = lastSettingsWrite();
    expect(write.sql).toContain(`jsonb_set(coalesce("salons"."settings_json", '{}'::jsonb), '{hostedNotice}',`);
    expect(JSON.parse(write.params[0] as string)).toEqual({
      templateId: CURRENT_SALON_NOTICE_TEMPLATE,
      acceptedAt: ACCEPTED_AT.toISOString(),
      acceptedBy: "owner-a",
    });
    // Jedna transakcja, kontekst RLS tylko salonu z sesji.
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("200 bez nowego wiersza: bieżąca wersja już zaakceptowana (ponowienie)", async () => {
    m.asOwnerOf(SALON_A);
    const existing = {
      templateId: CURRENT_SALON_NOTICE_TEMPLATE,
      acceptedAt: "2026-12-01T09:00:00.000Z",
      acceptedBy: "owner-a",
    };
    m.txRows.push([{ ...VALID_SALON, settingsJson: { ...VALID_SETTINGS, hostedNotice: existing } }]);

    const res = await accept();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      accepted: true,
      templateId: existing.templateId,
      acceptedAt: existing.acceptedAt,
    });
    expectNoWrites();
  });

  it("200: obcy kształt hostedNotice w ustawieniach, zapisuje bieżącą wersję", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push(
      [{ ...VALID_SALON, settingsJson: { ...VALID_SETTINGS, hostedNotice: { templateId: "stara" } } }],
      [{ acceptedAt: ACCEPTED_AT }],
      []
    );
    expect((await accept()).status).toBe(200);
    expect(m.insertedValues).toHaveLength(1);
    expect(JSON.parse(lastSettingsWrite().params[0] as string).templateId).toBe(CURRENT_SALON_NOTICE_TEMPLATE);
  });

  it("500: błąd bazy, stała odpowiedź bez szczegółów", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await accept();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ success: false, error: "Nie udało się zapisać akceptacji informacji o danych" });
    expect(h.logger.error).toHaveBeenCalled();
  });
});

describe("DELETE /api/salon/hosted-notice", () => {
  const ACCEPTED_SETTINGS = {
    ...VALID_SETTINGS,
    hostedNotice: {
      templateId: CURRENT_SALON_NOTICE_TEMPLATE,
      acceptedAt: "2026-12-01T09:00:00.000Z",
      acceptedBy: "owner-a",
    },
  };

  it("200: dopisuje wiersz withdrawn i zeruje hostedNotice", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ ...VALID_SALON, settingsJson: ACCEPTED_SETTINGS }], [{ acceptedAt: ACCEPTED_AT }], []);

    const res = await DELETE();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { accepted: false } });
    expect(m.insertedValues).toEqual([
      { salonId: SALON_A, userId: "owner-a", document: "salon_notice", version: "withdrawn", source: "settings" },
    ]);
    const write = lastSettingsWrite();
    expect(write.sql).toContain("'{hostedNotice}'");
    expect(write.params).toEqual(["null"]);
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("200 bez zapisu: brak akceptacji", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ ...VALID_SALON, settingsJson: { ...VALID_SETTINGS, hostedNotice: null } }]);
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ accepted: false });
    expectNoWrites();
  });

  it.each([
    ["obcy kształt", { templateId: "stara" }],
    ["zła data", { templateId: CURRENT_SALON_NOTICE_TEMPLATE, acceptedAt: "wczoraj", acceptedBy: "owner-a" }],
    ["napis", "tak"],
    ["tablica", []],
  ])("200: uszkodzony hostedNotice (%s) zerowany bez wiersza historii", async (_label, value) => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ ...VALID_SALON, settingsJson: { ...VALID_SETTINGS, hostedNotice: value } }], []);
    const res = await DELETE();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ accepted: false });
    expect(m.insertedValues).toEqual([]);
    const write = lastSettingsWrite();
    expect(write.sql).toContain("'{hostedNotice}'");
    expect(write.params).toEqual(["null"]);
    expect(m.rlsSalonIds()).toEqual([SALON_A]);
  });

  it("200 bez zapisu: brak klucza hostedNotice", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ ...VALID_SALON, settingsJson: VALID_SETTINGS }]);
    expect((await DELETE()).status).toBe(200);
    expectNoWrites();
  });

  it("401: bez sesji", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await DELETE()).status).toBe(401);
    expectNoWrites();
  });

  it("403: recepcja", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    expect((await DELETE()).status).toBe(403);
    expectNoWrites();
  });

  it("403 SALON_READ_ONLY", async () => {
    m.asOwnerOf(SALON_A);
    h.requireWritableSalon.mockResolvedValue(readOnly());
    expect((await DELETE()).status).toBe(403);
    expectNoWrites();
  });

  it("409 DEMO_SALON", async () => {
    m.asOwnerOf(DEMO_SALON_ID);
    const res = await DELETE();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("DEMO_SALON");
    expectNoWrites();
  });

  it("404: wiersz salonu nie istnieje", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    expect((await DELETE()).status).toBe(404);
    expectNoWrites();
  });

  it("500: błąd bazy", async () => {
    m.asOwnerOf(SALON_A);
    h.state.failDb = true;
    const res = await DELETE();
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe("Nie udało się wycofać akceptacji informacji o danych");
  });
});
