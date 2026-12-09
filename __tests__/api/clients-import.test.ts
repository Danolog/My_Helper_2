/**
 * POST /api/clients/import i GET /api/clients/import/keys — kontrakt (spec
 * „Przeprowadzka”, sekcja 10; decyzje Ethana E-2…E-7, „Duplikaty bez kontaktu”).
 *
 * Prawdziwa bramka sesji (requireSalonStaff) i prawdziwe forSalon; mockowane
 * krawędzie z salon-staff-harness (sesja, baza). Kolejność txRows:
 * - transakcja umowy powierzenia: [wpis dpa];
 * - transakcja importu: [poprzednia paczka] → [liczba importów z 24 h]
 *   → [karty kartoteki] → [INSERT client_imports RETURNING] → [INSERT clients]…
 * Blokada doradcza i kontekst RLS idą przez tx.execute (txExecute).
 *
 * Dane klientek w fixture są zmyślone; adresy tylko w domenie example.com.
 */
import { NextResponse } from "next/server";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/clients/import/route";
import { GET } from "@/app/api/clients/import/keys/route";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { clientImports, clients } from "@/lib/schema";
import { IMPORT_LIMITS } from "@/lib/client-import/normalize";
import { IMPORT_STATEMENT_VERSION, SUBMIT_ERROR_TEXTS } from "@/lib/client-import/review-texts";
import { IMPORT_BODY_MAX_BYTES, readImportBody } from "@/lib/server/client-import";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import { SALON_A } from "./salon-staff-harness";

const h = await vi.hoisted(async () => {
  const m = (await import("./salon-staff-harness")).createSalonStaffMocks();
  const state = { failWith: null as unknown, transactions: 0, insertTables: [] as unknown[], executed: [] as unknown[] };
  type Tx = Parameters<Parameters<typeof m.db.transaction>[0]>[0];
  const db = {
    transaction: (fn: (tx: Tx) => unknown) => {
      state.transactions += 1;
      if (state.failWith && state.transactions > 1) return Promise.reject(state.failWith);
      return Promise.resolve(
        m.db.transaction((tx) =>
          fn({
            ...tx,
            insert: (table: unknown) => {
              state.insertTables.push(table);
              return tx.insert();
            },
            execute: (q: unknown) => {
              state.executed.push(q);
              return tx.execute(q as never);
            },
          } as Tx)
        )
      );
    },
  };
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { m, state, db, logger };
});

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: h.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: h.m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: h.m.hasTemporaryAccess }));
vi.mock("@/lib/logger", () => ({ logger: h.logger }));
// Trasy importu odpowiadają 404 MODULE_DISABLED przy wyłączonej fladze
// (clients-import-flag-gate.test.ts); kontrakt tras sprawdzamy przy włączonej.
vi.mock("@/lib/server/client-import-flag", () => ({ isClientImportEnabled: () => true }));

const { m } = h;
const CURRENT_DPA = LEGAL_DOCUMENTS.dpa.version as string;
const OLD_DPA = "2020-01-01";
const REQUEST_ID = "5f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f";
const IMPORT_ID = "9a9a9a9a-1b1b-4c2c-8d3d-4e4e4e4e4e4e";

/** Fikcyjne dane klientek: żaden z tych napisów nie może trafić do logu ani odpowiedzi błędu. */
const PII = {
  first: "Bożenna",
  last: "Wiśniewska-Testowa",
  phone: "601 702 803",
  phoneE164: "+48601702803",
  email: "bozenna.testowa@example.com",
  note: "Woli poranne terminy, kawa czarna",
  healthNote: "uczulona na lateks",
  contactlessFirst: "Zofia",
  contactlessLast: "Nowakowska",
};
const PII_VALUES = Object.values(PII);

type ClientRow = {
  firstName: string;
  lastName?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
};

function body(clientsList: ClientRow[], over: Record<string, unknown> = {}) {
  return {
    clientRequestId: REQUEST_ID,
    source: "csv",
    rowsTotal: clientsList.length,
    statementVersion: IMPORT_STATEMENT_VERSION,
    notesStatement: false,
    clients: clientsList,
    ...over,
  };
}

function post(payload: unknown, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost/api/clients/import", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    })
  );
}

/** Właścicielka z akceptacją DPA; dalej kolejka transakcji importu. */
function ownerWithDpa() {
  m.asOwnerOf(SALON_A, "owner-a");
  m.txRows.push([{ version: CURRENT_DPA }]);
}

/** Transakcja importu: brak poprzedniej paczki, liczba importów z 24 h, karty kartoteki, id paczki. */
function importTx(existing: unknown[] = [], recent = 0) {
  m.txRows.push([], [{ n: recent, retryAfter: recent > 0 ? "3600" : null }], existing, [{ id: IMPORT_ID }]);
}

function importRow() {
  const i = h.state.insertTables.indexOf(clientImports);
  return i === -1 ? undefined : (m.insertedValues[i] as Record<string, unknown>);
}

function insertedClients(): Record<string, unknown>[] {
  return h.state.insertTables.flatMap((t, i) =>
    t === clients ? (m.insertedValues[i] as Record<string, unknown>[]) : []
  );
}

type ConsoleSpy = { mock: { calls: unknown[][] }; mockRestore: () => void };

/** Wszystko, co trafiło do loggera i console.* w teście. */
function loggedText(spies: ConsoleSpy[]): string {
  const calls = [
    ...h.logger.info.mock.calls,
    ...h.logger.warn.mock.calls,
    ...h.logger.error.mock.calls,
    ...h.logger.debug.mock.calls,
    ...spies.flatMap((s) => s.mock.calls),
  ];
  return JSON.stringify(calls);
}

let consoleSpies: ConsoleSpy[] = [];

beforeEach(() => {
  m.reset();
  h.state.failWith = null;
  h.state.transactions = 0;
  h.state.insertTables.length = 0;
  h.state.executed.length = 0;
  vi.clearAllMocks();
  m.hasTemporaryAccess.mockResolvedValue(false);
  consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map((k) =>
    (vi.spyOn(console, k).mockImplementation(() => undefined) as unknown as ConsoleSpy)
  );
});

afterEach(() => {
  // Siatka prywatności na KAŻDĄ ścieżkę tego pliku (sukces, walidacja, błąd transakcji).
  const text = loggedText(consoleSpies);
  for (const s of consoleSpies) s.mockRestore();
  for (const v of PII_VALUES) expect(text).not.toContain(v);
});

describe("POST /api/clients/import — 200", () => {
  it("nowy import: paczka z salonu sesji, karty z import_id tej paczki, tylko pięć pól", async () => {
    ownerWithDpa();
    importTx();

    const res = await post(
      body(
        [
          { firstName: PII.first, lastName: PII.last, phone: PII.phone, email: PII.email, notes: PII.note },
          { firstName: "Ala", lastName: null, phone: null, email: "Ala@Example.com", notes: null },
        ],
        { notesStatement: true, rowsTotal: 5 }
      )
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: {
        importId: IMPORT_ID,
        added: 2,
        duplicates: 0,
        duplicateByName: 0,
        rejected: 0,
        notesSkipped: 0,
        rejectedRows: [],
        replayed: false,
        revertedAt: null,
      },
    });
    expect(importRow()).toEqual({
      salonId: SALON_A,
      clientRequestId: REQUEST_ID,
      createdBy: "owner-a",
      source: "csv",
      statementVersion: "oswiadczenia-2026-12-04",
      notesStatement: true,
      rowsTotal: 5,
      addedCount: 2,
      duplicateCount: 0,
      rejectedCount: 0,
    });
    expect(insertedClients()).toEqual([
      {
        salonId: SALON_A,
        firstName: PII.first,
        lastName: PII.last,
        phone: PII.phoneE164,
        email: PII.email,
        notes: PII.note,
        importId: IMPORT_ID,
      },
      { salonId: SALON_A, firstName: "Ala", lastName: "", phone: null, email: "ala@example.com", notes: null, importId: IMPORT_ID },
    ]);
    // Kontekst RLS transakcji DPA i importu oraz klucz blokady doradczej — zawsze salon z sesji.
    expect(m.rlsSalonIds()).toEqual([SALON_A, SALON_A, SALON_A]);
  });

  it("blokada doradcza salonu: pierwsza instrukcja transakcji importu po kontekście RLS", async () => {
    ownerWithDpa();
    importTx();
    expect((await post(body([{ firstName: "Ala", phone: "600700800" }]))).status).toBe(200);

    const texts = h.state.executed.map((q) =>
      ((q as { queryChunks?: unknown[] }).queryChunks ?? [])
        .map((c) =>
          typeof c === "object" && c !== null && "value" in c
            ? (c as { value: string[] }).value.join("")
            : String(c)
        )
        .join("")
    );
    const lockAt = texts.findIndex((t) => t.includes("pg_advisory_xact_lock(hashtext('client-import:' ||"));
    // Przed blokadą tylko kontekst RLS (rola + salon) dwóch transakcji: DPA i importu,
    // oraz lock_timeout tej transakcji tuż przed blokadą (recenzja #691, pkt 2).
    expect(lockAt).toBe(5);
    expect(texts[4]).toBe("set local lock_timeout = '5s'");
  });

  it("idempotencja: ten sam clientRequestId → 200 z wynikiem pierwszej paczki, nic nie zapisane", async () => {
    ownerWithDpa();
    m.txRows.push([{ id: IMPORT_ID, addedCount: 7, duplicateCount: 2, rejectedCount: 1 }]);

    const res = await post(body([{ firstName: "Ala", phone: "600700800" }]));

    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      importId: IMPORT_ID,
      added: 7,
      duplicates: 2,
      duplicateByName: null,
      rejected: 1,
      notesSkipped: null,
      rejectedRows: [],
      replayed: true,
      revertedAt: null,
    });
    expect(h.state.insertTables).toEqual([]);
  });

  it("powtórka paczki już cofniętej → 200 z revertedAt (ekran nie pokaże „dodano N”), nic nie zapisane", async () => {
    ownerWithDpa();
    const revertedAt = new Date("2026-12-03T10:00:00.000Z");
    m.txRows.push([{ id: IMPORT_ID, addedCount: 7, duplicateCount: 2, rejectedCount: 1, revertedAt }]);

    const res = await post(body([{ firstName: "Ala", phone: "600700800" }]));

    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ replayed: true, added: 7, revertedAt: revertedAt.toISOString() });
    expect(h.state.insertTables).toEqual([]);
  });

  it("ponowny import tego samego pliku → 0 dodanych (telefon i e-mail już w kartotece)", async () => {
    ownerWithDpa();
    importTx([
      { firstName: PII.first, lastName: PII.last, phone: PII.phone, email: null },
      { firstName: "Ala", lastName: "", phone: null, email: "ALA@example.com" },
    ]);

    const res = await post(
      body([
        { firstName: PII.first, lastName: PII.last, phone: PII.phoneE164 },
        { firstName: "Ala", email: "ala@example.com" },
      ])
    );

    const data = (await res.json()).data;
    expect(data).toMatchObject({ added: 0, duplicates: 2, duplicateByName: 0, rejected: 0 });
    expect(importRow()).toMatchObject({ addedCount: 0, duplicateCount: 2, rejectedCount: 0 });
    expect(insertedClients()).toEqual([]);
  });

  it("wiersz bez kontaktu = karta bez kontaktu o tym samym imieniu → duplicateByName (wielkość liter, spacje, ogonki)", async () => {
    ownerWithDpa();
    importTx([
      { firstName: PII.contactlessFirst, lastName: PII.contactlessLast, phone: null, email: null },
      // Nieczytelny telefon i pusty e-mail = karta bez kontaktu.
      { firstName: "Łucja", lastName: "Kot", phone: "brak", email: "  " },
    ]);

    const res = await post(
      body([
        { firstName: "  zofia ", lastName: "NOWAKOWSKA" },
        { firstName: "Lucja", lastName: "kot" },
        { firstName: "Inna", lastName: "Osoba" },
      ])
    );

    expect((await res.json()).data).toMatchObject({ added: 1, duplicates: 2, duplicateByName: 2 });
    expect(importRow()).toMatchObject({ addedCount: 1, duplicateCount: 2 });
    expect(insertedClients().map((c) => c.firstName)).toEqual(["Inna"]);
  });

  it("karta z telefonem NIE blokuje wiersza bez kontaktu o tym samym imieniu", async () => {
    ownerWithDpa();
    importTx([{ firstName: PII.contactlessFirst, lastName: PII.contactlessLast, phone: "600700800", email: null }]);

    const res = await post(body([{ firstName: PII.contactlessFirst, lastName: PII.contactlessLast }]));

    expect((await res.json()).data).toMatchObject({ added: 1, duplicates: 0, duplicateByName: 0 });
  });

  it("wiersz Z telefonem nie jest porównywany po imieniu z kartą bez kontaktu", async () => {
    ownerWithDpa();
    importTx([{ firstName: PII.contactlessFirst, lastName: PII.contactlessLast, phone: null, email: null }]);

    const res = await post(
      body([{ firstName: PII.contactlessFirst, lastName: PII.contactlessLast, phone: "600700800" }])
    );

    expect((await res.json()).data).toMatchObject({ added: 1, duplicateByName: 0 });
  });

  it("dwa wiersze bez kontaktu o tym samym imieniu w pliku (pusta kartoteka) → oba dodane", async () => {
    ownerWithDpa();
    importTx();
    const res = await post(body([{ firstName: "Anna" }, { firstName: "anna" }]));
    expect((await res.json()).data).toMatchObject({ added: 2, duplicates: 0, duplicateByName: 0 });
  });

  it("notatka o zdrowiu → karta dodana bez notatki, notesSkipped (filtr na serwerze)", async () => {
    ownerWithDpa();
    importTx();

    const res = await post(
      body([{ firstName: PII.first, phone: PII.phone, notes: PII.healthNote }], { notesStatement: true })
    );

    expect((await res.json()).data).toMatchObject({ added: 1, notesSkipped: 1 });
    expect(insertedClients()[0]).toMatchObject({ notes: null });
  });

  it("wiersz bez imienia albo z nieczytelnym telefonem bez e-maila → odrzucony, numer wiersza i kod bez wartości", async () => {
    ownerWithDpa();
    importTx();

    const res = await post(
      body([
        { firstName: "Ala", phone: "600700800" },
        { firstName: "   ", lastName: PII.last, phone: PII.phone },
        { firstName: PII.first, phone: "12345" },
      ])
    );

    const json = await res.json();
    expect(json.data).toMatchObject({
      added: 1,
      rejected: 2,
      rejectedRows: [
        { row: 2, code: "missingFirstName" },
        { row: 3, code: "unreadablePhone" },
      ],
    });
    const text = JSON.stringify(json);
    for (const v of PII_VALUES) expect(text).not.toContain(v);
  });

  it("karty powyżej 500 idą partiami po 500, wszystkie z import_id tej paczki", async () => {
    ownerWithDpa();
    importTx();
    const rows = Array.from({ length: 1201 }, (_, i) => ({ firstName: `K${i}`, email: `k${i}@example.com` }));

    const res = await post(body(rows));

    expect((await res.json()).data.added).toBe(1201);
    const batches = h.state.insertTables
      .map((t, i) => (t === clients ? (m.insertedValues[i] as unknown[]).length : null))
      .filter((n) => n !== null);
    expect(batches).toEqual([500, 500, 201]);
    expect(new Set(insertedClients().map((c) => c.importId))).toEqual(new Set([IMPORT_ID]));
    expect(new Set(insertedClients().map((c) => c.salonId))).toEqual(new Set([SALON_A]));
  });

  it("brzeg 4 MB: 2000 wierszy z polami na limicie (ASCII) mieści się w limicie treści", async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({
      firstName: "A".repeat(200),
      lastName: "B".repeat(200),
      phone: "+48 600 700 800",
      email: `${String(i).padStart(4, "0")}${"x".repeat(200)}@example.com`,
      notes: "n".repeat(1000),
    }));
    const size = new TextEncoder().encode(JSON.stringify(body(rows, { notesStatement: true }))).byteLength;
    expect(size).toBeLessThanOrEqual(IMPORT_BODY_MAX_BYTES);

    ownerWithDpa();
    importTx();
    const res = await post(body(rows, { notesStatement: true }));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/clients/import — 401 / 403", () => {
  it("bez sesji → 401, bez odczytu bazy", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await post(body([{ firstName: "Ala" }]));
    expect(res.status).toBe(401);
    expect(h.state.transactions).toBe(0);
  });

  it.each(["receptionist", "employee"] as const)("%s → 403, nic nie zapisane", async (role) => {
    m.asStaffOf(SALON_A, role);
    const res = await post(body([{ firstName: "Ala" }]));
    expect(res.status).toBe(403);
    expect(h.state.transactions).toBe(0);
  });

  it("pracownik z grantem temporary_access też 403 (import tylko właścicielka)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    m.hasTemporaryAccess.mockResolvedValue(true);
    expect((await post(body([{ firstName: "Ala" }]))).status).toBe(403);
  });

  it("tryb tylko do odczytu → 403 SALON_READ_ONLY przed DPA i przed czytaniem treści", async () => {
    m.asOwnerOf(SALON_A);
    vi.mocked(requireWritableSalon).mockResolvedValueOnce(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 }) as never
    );
    const res = await post(body([{ firstName: "Ala" }]));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("SALON_READ_ONLY");
    expect(vi.mocked(requireWritableSalon)).toHaveBeenCalledWith(SALON_A);
    expect(h.state.transactions).toBe(0);
  });

  it("bez akceptacji umowy powierzenia → 403 DPA_REQUIRED, także dla treści z nieznanym polem", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    const res = await post(body([{ firstName: PII.first, allergies: "x" } as ClientRow]));
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.code).toBe("DPA_REQUIRED");
    // Ten sam tekst co ekran (recenzja #697, Leo N-9).
    expect(json.error).toBe(SUBMIT_ERROR_TEXTS.DPA_REQUIRED);
    expect(json.dpaState).toBe("missing");
    expect(h.state.transactions).toBe(1);
    expect(h.state.insertTables).toEqual([]);
  });

  it("tylko stara wersja umowy powierzenia → 403 DPA_REQUIRED z informacją o zmianie umowy", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ version: OLD_DPA }]);
    const res = await post(body([{ firstName: PII.first }]));
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.code).toBe("DPA_REQUIRED");
    expect(json.error).toBe(SUBMIT_ERROR_TEXTS.DPA_CHANGED);
    expect(json.error).not.toBe(SUBMIT_ERROR_TEXTS.DPA_REQUIRED);
    expect(json.dpaState).toBe("outdated");
    expect(h.state.transactions).toBe(1);
    expect(h.state.insertTables).toEqual([]);
  });

  it("stara i bieżąca wersja umowy powierzenia → import przechodzi", async () => {
    m.asOwnerOf(SALON_A, "owner-a");
    m.txRows.push([{ version: OLD_DPA }, { version: CURRENT_DPA }]);
    importTx();
    const res = await post(body([{ firstName: PII.first, phone: PII.phone }]));
    expect(res.status).toBe(200);
  });

  it("bieżąca wersja umowy powierzenia → import przechodzi", async () => {
    ownerWithDpa();
    importTx();
    const res = await post(body([{ firstName: PII.first, phone: PII.phone }]));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/clients/import — 400 (nic nie zapisane, bez wartości w odpowiedzi)", () => {
  async function expect400(payload: unknown) {
    ownerWithDpa();
    const res = await post(payload);
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.code).toBe("INVALID_IMPORT");
    const text = JSON.stringify(json);
    for (const v of PII_VALUES) expect(text).not.toContain(v);
    expect(h.state.transactions).toBe(1); // tylko odczyt DPA
    expect(h.state.insertTables).toEqual([]);
    return json as { issues: { row: number | null; field: string | null; code: string }[] };
  }

  it.each([
    ["allergies", { allergies: PII.healthNote }],
    ["healthDataConsentAt", { healthDataConsentAt: "2026-12-04T10:00:00Z" }],
    ["healthDataConsentBy", { healthDataConsentBy: "owner-a" }],
    ["birthday", { birthday: "1990-01-01" }],
    ["preferences", { preferences: PII.note }],
    ["marketingConsent", { marketingConsent: true }],
    ["salonId", { salonId: SALON_A }],
  ])("pole %s w wierszu → 400 UNKNOWN_FIELD z numerem wiersza, bez nazwy i wartości", async (_k, extra) => {
    const json = await expect400(body([{ firstName: "Ala" }, { firstName: PII.first, ...extra } as ClientRow]));
    expect(json.issues).toEqual([{ row: 2, field: null, code: "UNKNOWN_FIELD" }]);
  });

  it("salonId na najwyższym poziomie → 400 UNKNOWN_FIELD (nigdy import do innego salonu)", async () => {
    const json = await expect400(body([{ firstName: "Ala" }], { salonId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }));
    expect(json.issues).toEqual([{ row: null, field: null, code: "UNKNOWN_FIELD" }]);
  });

  it("2001 wierszy → 400 TOO_MANY_ROWS", async () => {
    const rows = Array.from({ length: 2001 }, () => ({ firstName: "Ala" }));
    const json = await expect400(body(rows, { rowsTotal: 2000 }));
    expect(json.issues).toEqual([{ row: null, field: "clients", code: "TOO_MANY_ROWS" }]);
  });

  it("notatka 1001 znaków → 400 TOO_LONG (nie obcięcie)", async () => {
    const json = await expect400(body([{ firstName: "Ala", notes: "a".repeat(1001) }], { notesStatement: true }));
    expect(json.issues).toEqual([{ row: 1, field: "notes", code: "TOO_LONG" }]);
  });

  it("imię 201 znaków → 400 TOO_LONG", async () => {
    const json = await expect400(body([{ firstName: "a".repeat(201) }]));
    expect(json.issues).toEqual([{ row: 1, field: "firstName", code: "TOO_LONG" }]);
  });

  it("notatki bez oświadczenia → 400 NOTES_WITHOUT_STATEMENT", async () => {
    const json = await expect400(body([{ firstName: "Ala" }, { firstName: PII.first, notes: PII.note }]));
    expect(json.issues).toEqual([{ row: 2, field: "notes", code: "NOTES_WITHOUT_STATEMENT" }]);
  });

  it.each([
    ["clientRequestId nie uuid", { clientRequestId: "abc" }, "clientRequestId"],
    ["źródło spoza listy", { source: "pdf" }, "source"],
    ["pusta wersja oświadczeń", { statementVersion: "  " }, "statementVersion"],
    ["rowsTotal ponad 2000", { rowsTotal: 2001 }, "rowsTotal"],
  ])("%s → 400 z nazwą pola meta", async (_l, over, field) => {
    const json = await expect400(body([{ firstName: "Ala" }], over));
    expect(json.issues[0]?.field).toBe(field);
  });

  it("wersja oświadczeń inna niż stała ekranu → 400 (ślad ma wskazywać pokazane brzmienie)", async () => {
    const json = await expect400(body([{ firstName: "Ala" }], { statementVersion: "oswiadczenia-2020-01-01" }));
    expect(json.issues).toEqual([{ row: null, field: "statementVersion", code: "INVALID" }]);
  });

  it.each(["firstName", "lastName", "phone", "email", "notes"] as const)(
    "bajt NUL w polu %s → 400 INVALID z numerem wiersza, bez wartości (nie 500 z bazy)",
    async (field) => {
      const nul = String.fromCharCode(0);
      const bad: ClientRow = { firstName: PII.first, [field]: `${field === "firstName" ? PII.first : PII.note}${nul}x` };
      const json = await expect400(body([{ firstName: "Ala" }, bad], { notesStatement: true }));
      expect(json.issues).toEqual([{ row: 2, field, code: "INVALID" }]);
    }
  );

  it("rowsTotal mniejszy niż liczba wierszy → 400", async () => {
    const json = await expect400(body([{ firstName: "Ala" }, { firstName: "Ola" }], { rowsTotal: 1 }));
    expect(json.issues).toEqual([{ row: null, field: "rowsTotal", code: "ROWS_TOTAL_TOO_SMALL" }]);
  });

  it("pusta lista → 400", async () => {
    await expect400(body([]));
  });

  it("nieprawidłowy JSON → 400", async () => {
    await expect400(`{"clients": [{"firstName": "${PII.first}"`);
  });
});

describe("POST /api/clients/import — 413", () => {
  it("zadeklarowany Content-Length ponad 4 MB → tooLarge bez czytania treści", async () => {
    const stub = {
      headers: new Headers({ "content-length": String(IMPORT_BODY_MAX_BYTES + 1) }),
      get body(): never {
        throw new Error("treść nie powinna być czytana");
      },
    } as unknown as Request;
    expect(await readImportBody(stub)).toEqual({ ok: false, reason: "tooLarge" });
  });

  it("treść dokładnie na limicie → czytana; bajt ponad → tooLarge", async () => {
    const at = new Request("http://localhost", { method: "POST", body: JSON.stringify("x".repeat(98)) });
    expect(await readImportBody(at, 100)).toEqual({ ok: true, body: "x".repeat(98) });
    const over = new Request("http://localhost", { method: "POST", body: JSON.stringify("x".repeat(99)) });
    expect(await readImportBody(over, 100)).toEqual({ ok: false, reason: "tooLarge" });
  });

  it("treść ponad 4 MB bez prawdziwego nagłówka → 413", async () => {
    ownerWithDpa();
    const rows = Array.from({ length: 1900 }, () => ({ firstName: "ż".repeat(200), notes: "ż".repeat(1000) }));
    const res = await post(body(rows, { notesStatement: true }));
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe("PAYLOAD_TOO_LARGE");
    expect(h.state.insertTables).toEqual([]);
  });
});

describe("POST /api/clients/import — 409 / 429 / 500", () => {
  const fullSalon = () =>
    Array.from({ length: 1999 }, (_, i) => ({ firstName: `E${i}`, lastName: "", phone: null, email: `e${i}@example.com` }));

  it("limit 2000 kart po imporcie → 409 CLIENT_LIMIT, nic nie zapisane", async () => {
    ownerWithDpa();
    importTx(fullSalon());

    const res = await post(body([{ firstName: "Ala", phone: "600700800" }, { firstName: "Ola", phone: "600700801" }]));

    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe("CLIENT_LIMIT");
    // Jeden tekst z ekranem, liczba ze stałej (recenzja #694, Leo).
    expect(json.error).toBe(SUBMIT_ERROR_TEXTS.CLIENT_LIMIT);
    expect(json.error).toContain(`ponad ${IMPORT_LIMITS.salonMaxClients} klientek`);
    expect(h.state.insertTables).toEqual([]);
  });

  it("limit liczony z kart faktycznie dodawanych: duplikat nie zużywa miejsca", async () => {
    ownerWithDpa();
    importTx(fullSalon());

    const res = await post(body([{ firstName: "Ala", phone: "600700800" }, { firstName: "E1", email: "e1@example.com" }]));

    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ added: 1, duplicates: 1 });
  });

  it("jedenasty import w dobie → 429 z Retry-After, nic nie zapisane", async () => {
    ownerWithDpa();
    m.txRows.push([], [{ n: 10, retryAfter: "3600" }]);

    const res = await post(body([{ firstName: "Ala" }]));

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("3600");
    const json = await res.json();
    expect(json.code).toBe("IMPORT_DAILY_LIMIT");
    // Okno kroczące 24 h: bez „dzisiaj/jutro”, liczba ze stałej (recenzja #694, Leo).
    expect(json.error).toBe(SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT);
    expect(json.error).not.toMatch(/dzisiaj|dziś|jutro/i);
    expect(json.error).toContain(`${IMPORT_LIMITS.dailyImports} importów`);
    expect(h.state.insertTables).toEqual([]);
  });

  it.each([
    ["lock_timeout (55P03)", "55P03"],
    ["zakleszczenie (40P01)", "40P01"],
  ])("blokada salonu zajęta: %s → 409 IMPORT_BUSY z Retry-After, bez treści wierszy", async (_name, code) => {
    ownerWithDpa();
    h.state.failWith = Object.assign(new Error(`canceling statement due to lock timeout ${PII.first}`), { code });

    const res = await post(body([{ firstName: PII.first, phone: PII.phone }]));

    expect(res.status).toBe(409);
    expect(res.headers.get("Retry-After")).toBe("5");
    const json = await res.json();
    expect(json.code).toBe("IMPORT_BUSY");
    for (const v of PII_VALUES) expect(JSON.stringify(json)).not.toContain(v);
    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.logger.info).toHaveBeenCalledWith("[ClientImport API] Salon import lock busy", {
      salonId: SALON_A,
      errorName: "Error",
      errorCode: code,
    });
  });

  it("lock_timeout opakowany przez Drizzle (cause) → też 409 IMPORT_BUSY", async () => {
    ownerWithDpa();
    h.state.failWith = Object.assign(new Error("Failed query"), { cause: Object.assign(new Error("lock"), { code: "55P03" }) });
    const res = await post(body([{ firstName: "Ala", phone: "600700800" }]));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("IMPORT_BUSY");
  });

  it("błąd transakcji → 500 bez treści wierszy, log tylko z salonId i tożsamością błędu", async () => {
    ownerWithDpa();
    h.state.failWith = Object.assign(
      new Error(`insert into clients params: ${PII.first},${PII.phoneE164},${PII.email},${PII.note}`),
      { code: "23514" }
    );

    const res = await post(
      body([{ firstName: PII.first, phone: PII.phone, email: PII.email, notes: PII.note }], { notesStatement: true })
    );

    expect(res.status).toBe(500);
    const text = JSON.stringify(await res.json());
    for (const v of PII_VALUES) expect(text).not.toContain(v);
    expect(h.logger.error).toHaveBeenCalledWith("[ClientImport API] POST Error", {
      salonId: SALON_A,
      errorName: "Error",
      errorCode: "23514",
    });
  });
});

describe("POST /api/clients/import — logi", () => {
  it("sukces: log z id salonu, id paczki i liczbami", async () => {
    ownerWithDpa();
    importTx();
    await post(body([{ firstName: PII.first, phone: PII.phone, email: PII.email }]));
    expect(h.logger.info).toHaveBeenCalledWith("[ClientImport API] Import saved", {
      salonId: SALON_A,
      importId: IMPORT_ID,
      replayed: false,
      addedCount: 1,
      duplicateCount: 0,
      duplicateByNameCount: 0,
      rejectedCount: 0,
      notesSkippedCount: 0,
    });
  });

  it("walidacja: log z numerem wiersza, polem i kodem", async () => {
    ownerWithDpa();
    await post(body([{ firstName: PII.first, allergies: PII.healthNote } as ClientRow]));
    expect(h.logger.info).toHaveBeenCalledWith("[ClientImport API] Validation failed", {
      salonId: SALON_A,
      issueCount: 1,
      row: 1,
      field: null,
      code: "UNKNOWN_FIELD",
    });
  });
});

describe("GET /api/clients/import/keys", () => {
  it("200: tylko znormalizowane klucze telefonu i e-maila, bez imion i id kart", async () => {
    ownerWithDpa();
    m.txRows.push([
      { id: "card-1", firstName: PII.first, lastName: PII.last, phone: PII.phone, email: "  Bozenna.Testowa@EXAMPLE.com " },
      { id: "card-2", firstName: PII.contactlessFirst, lastName: PII.contactlessLast, phone: null, email: null },
      { id: "card-3", firstName: "Ala", lastName: "", phone: "brak", email: null },
    ]);

    const res = await GET();

    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = await res.json();
    expect(json).toEqual({ success: true, data: { phones: [PII.phoneE164], emails: [PII.email] } });
    const text = JSON.stringify(json);
    for (const v of [PII.first, PII.last, PII.contactlessFirst, "card-1", "card-2"]) expect(text).not.toContain(v);
    expect(m.rlsSalonIds()).toEqual([SALON_A, SALON_A]);
    expect(h.logger.info).toHaveBeenCalledWith("[ClientImport API] Keys read", {
      salonId: SALON_A,
      phoneKeyCount: 1,
      emailKeyCount: 1,
    });
  });

  it("bez sesji → 401", async () => {
    m.getSession.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
  });

  it.each(["receptionist", "employee"] as const)("%s → 403", async (role) => {
    m.asStaffOf(SALON_A, role);
    expect((await GET()).status).toBe(403);
    expect(h.state.transactions).toBe(0);
  });

  it("bez akceptacji DPA → 403 DPA_REQUIRED, kartoteka nieczytana", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);
    const res = await GET();
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.code).toBe("DPA_REQUIRED");
    expect(json.error).toBe(SUBMIT_ERROR_TEXTS.DPA_REQUIRED);
    expect(json.dpaState).toBe("missing");
    expect(h.state.transactions).toBe(1);
  });

  it("tylko stara wersja DPA → 403 DPA_REQUIRED z informacją o zmianie umowy, kartoteka nieczytana", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ version: OLD_DPA }]);
    const res = await GET();
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.code).toBe("DPA_REQUIRED");
    expect(json.error).toBe(SUBMIT_ERROR_TEXTS.DPA_CHANGED);
    expect(json.dpaState).toBe("outdated");
    expect(h.state.transactions).toBe(1);
  });

  it("tryb tylko do odczytu → 403 SALON_READ_ONLY", async () => {
    m.asOwnerOf(SALON_A);
    vi.mocked(requireWritableSalon).mockResolvedValueOnce(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 }) as never
    );
    const res = await GET();
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("SALON_READ_ONLY");
    expect(h.state.transactions).toBe(0);
  });

  it("błąd bazy → 500, odpowiedź i log bez kluczy", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ version: CURRENT_DPA }]);
    h.state.failWith = new Error(`select params: ${PII.phoneE164}`);
    const res = await GET();
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain(PII.phoneE164);
  });
});
