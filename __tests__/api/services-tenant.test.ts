/**
 * POST /api/services — izolacja salonu (P1 z przeglądu bezpieczeństwa).
 *
 * Przed naprawą forSalon(body.salonId): dowolne zalogowane konto tworzyło
 * usługę (z ceną) w cudzym salonie, widoczną w jego portalu rezerwacji.
 * Teraz salon z sesji; tworzenie usług wyłącznie właściciel.
 *
 * GET /api/services — izolacja salonu (#73). Przed naprawą salonId z query szedł
 * prosto do forSalon(), więc dowolne zalogowane konto czytało pełną listę usług
 * cudzego salonu (z nieaktywnymi). Teraz salon z sesji, query tylko porównywane.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextResponse } from "next/server";
import { GET, POST } from "@/app/api/services/route";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { SALON_A, SALON_B } from "./salon-staff-harness";

const m = await vi.hoisted(async () =>
  (await import("./salon-staff-harness")).createSalonStaffMocks()
);

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));

function create(body: Record<string, unknown>) {
  return POST(
    new Request("http://localhost/api/services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

const service = (salonId: string) => ({
  salonId,
  name: "Strzyżenie",
  basePrice: 1,
  baseDuration: 30,
});

describe("POST /api/services — izolacja salonu", () => {
  beforeEach(() => m.reset());

  it("owner salonu A nie tworzy usługi w salonie B (403, brak insertu i RLS)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: "s-new", salonId: SALON_B }]);

    const res = await create(service(SALON_B));

    expect(res.status).toBe(403);
    expect(m.insertedValues).toEqual([]);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("właściciel tworzy usługę we własnym salonie", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ id: "s-new", salonId: SALON_A }]);

    const res = await create(service(SALON_A));

    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([expect.objectContaining({ salonId: SALON_A })]);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("recepcja własnego salonu => 403 (tylko właściciel)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    const res = await create(service(SALON_A));
    expect(res.status).toBe(403);
    expect(m.insertedValues).toEqual([]);
  });

  it("pracownik z grantem => 403 (grant nie otwiera tworzenia usług)", async () => {
    m.asStaffOf(SALON_A, "employee");
    m.hasTemporaryAccess.mockResolvedValue(true);
    const res = await create(service(SALON_A));
    expect(res.status).toBe(403);
    expect(m.insertedValues).toEqual([]);
  });

  it("konto bez salonu => 404, brak insertu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    const res = await create(service(SALON_B));
    expect(res.status).toBe(404);
    expect(m.insertedValues).toEqual([]);
  });

  it("bez sesji => 401", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await create(service(SALON_A));
    expect(res.status).toBe(401);
  });
});

function list(query = "") {
  return GET(new Request(`http://localhost/api/services${query}`));
}

describe("GET /api/services — izolacja salonu (#73)", () => {
  beforeEach(() => m.reset());

  it("klient portalu (konto bez salonu) nie czyta usług salonu B: 404, bez zapytania o usługi", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    m.txRows.push([{ service: { id: "s-b", salonId: SALON_B, isActive: false }, category: null }]);

    const res = await list(`?salonId=${SALON_B}`);

    expect(res.status).toBe(404);
    expect(m.rlsSalonIds()).toEqual([]);
    expect(m.txRows).toHaveLength(1);
  });

  it("właściciel salonu A z salonId=B => 403, bez zapytania o usługi", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ service: { id: "s-b", salonId: SALON_B }, category: null }]);

    const res = await list(`?salonId=${SALON_B}&activeOnly=true`);

    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
    expect(m.txRows).toHaveLength(1);
  });

  it.each(["", `?salonId=${SALON_A}`, `?salonId=${SALON_A}&activeOnly=true`])(
    "właściciel czyta własny salon (%s) => 200, kontekst RLS tylko A",
    async (query) => {
      m.asOwnerOf(SALON_A);
      m.txRows.push([{ service: { id: "s-a", salonId: SALON_A }, category: null }]);

      const res = await list(query);
      const body = await res.json();

      expect(res.status).toBe(200);
      expect(body.data).toEqual([expect.objectContaining({ id: "s-a" })]);
      expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
    }
  );

  it.each(["receptionist", "employee"] as const)(
    "%s własnego salonu czyta listę bez salonId w query (podgląd kalendarza)",
    async (role) => {
      m.asStaffOf(SALON_A, role);
      m.txRows.push([]);
      const res = await list();
      expect(res.status).toBe(200);
      expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
    }
  );

  it("pracownik salonu A z salonId=B => 403", async () => {
    m.asStaffOf(SALON_A, "employee");
    const res = await list(`?salonId=${SALON_B}`);
    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it.each(["null", "undefined", "abc", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa"])(
    "salonId=%s => 400 (wcześniej 500 z 22P02), bez kontekstu i zapytania",
    async (salonId) => {
      m.asOwnerOf(SALON_A);
      const res = await list(`?salonId=${salonId}&activeOnly=true`);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ success: false, error: "Invalid salon ID format" });
      expect(m.rlsSalonIds()).toEqual([]);
    }
  );

  it("bez sesji => 401", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await list(`?salonId=${SALON_A}`);
    expect(res.status).toBe(401);
    expect(m.rlsSalonIds()).toEqual([]);
  });
});

// Usługa nieprzypisana do jedynego pracownika była niewidoczna w rezerwacji
// online (test na prod 03.12). Salon z jedną osobą wykonującą usługi dostaje
// przypisanie automatycznie; jawne przypisania z żądania wygrywają.
describe("POST /api/services — przypisanie pracowników", () => {
  const EMP_1 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const EMP_2 = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const FOREIGN_EMP = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const NEW_SERVICE = { id: "s-new", salonId: SALON_A };

  beforeEach(() => {
    m.reset();
    m.asOwnerOf(SALON_A);
  });

  it("jeden aktywny pracownik => usługa przypisana do niego w tej samej transakcji", async () => {
    m.txRows.push([NEW_SERVICE], [{ id: EMP_1 }]);

    const res = await create(service(SALON_A));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([
      expect.objectContaining({ salonId: SALON_A, name: "Strzyżenie" }),
      [{ employeeId: EMP_1, serviceId: "s-new" }],
    ]);
    expect(body.data).toMatchObject({ id: "s-new", assignedEmployeeIds: [EMP_1] });
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it('stylistka i recepcja "reception" => usługa trafia do stylistki', async () => {
    // Zapytanie o wykonawców wyklucza recepcję (osobny test niżej), więc baza
    // zwraca samą stylistkę.
    m.txRows.push([NEW_SERVICE], [{ id: EMP_1 }]);

    const res = await create(service(SALON_A));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(m.insertedValues[1]).toEqual([{ employeeId: EMP_1, serviceId: "s-new" }]);
    expect(body.data.assignedEmployeeIds).toEqual([EMP_1]);
  });

  it("brak aktywnych pracowników => usługa bez przypisań", async () => {
    m.txRows.push([NEW_SERVICE], []);

    const res = await create(service(SALON_A));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(m.insertedValues).toHaveLength(1);
    expect(body.data.assignedEmployeeIds).toEqual([]);
  });

  it("dwóch lub więcej pracowników => bez automatycznego przypisania", async () => {
    m.txRows.push([NEW_SERVICE], [{ id: EMP_1 }, { id: EMP_2 }]);

    const res = await create(service(SALON_A));

    expect(res.status).toBe(201);
    expect(m.insertedValues).toHaveLength(1);
  });

  it("jawne przypisania => dokładnie podani pracownicy, bez zapytania o jedynego pracownika", async () => {
    m.txRows.push(
      [{ id: EMP_1 }, { id: EMP_2 }], // pracownicy z żądania należą do salonu
      [NEW_SERVICE],
      [], // wynik insertu przypisań
      [{ id: "nie-powinno-byc-czytane" }],
    );

    const res = await create({ ...service(SALON_A), employeeIds: [EMP_1, EMP_2, EMP_1] });
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([
      expect.objectContaining({ salonId: SALON_A }),
      [
        { employeeId: EMP_1, serviceId: "s-new" },
        { employeeId: EMP_2, serviceId: "s-new" },
      ],
    ]);
    expect(body.data.assignedEmployeeIds).toEqual([EMP_1, EMP_2]);
    expect(m.txRows).toHaveLength(1);
  });

  it("jawnie pusta lista => bez przypisań, nawet gdy salon ma jednego pracownika", async () => {
    m.txRows.push([NEW_SERVICE], [{ id: EMP_1 }]);

    const res = await create({ ...service(SALON_A), employeeIds: [] });

    expect(res.status).toBe(201);
    expect(m.insertedValues).toHaveLength(1);
    expect(m.txRows).toHaveLength(1);
  });

  it("pracownik spoza salonu w przypisaniach => 400, bez zapisu usługi", async () => {
    m.txRows.push([{ id: EMP_1 }], [NEW_SERVICE]);

    const res = await create({ ...service(SALON_A), employeeIds: [EMP_1, FOREIGN_EMP] });

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ success: false, error: "Employee not found" });
    expect(m.insertedValues).toEqual([]);
  });

  it("nieprawidłowy identyfikator pracownika => 400 z walidacji, bez transakcji", async () => {
    const res = await create({ ...service(SALON_A), employeeIds: ["abc"] });

    expect(res.status).toBe(400);
    expect(m.insertedValues).toEqual([]);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("ścieżka kreatora: cena „120,50” bez normalizacji => 400 z walidacji, bez transakcji", async () => {
    // Kreator wysyła cenę po parseWizardPrice; ten test pilnuje, że trasa
    // nie przyjmuje przecinka (Number("120,50") → NaN), więc normalizacja jest potrzebna.
    const res = await create({ ...service(SALON_A), basePrice: "120,50" });

    expect(res.status).toBe(400);
    expect(m.insertedValues).toEqual([]);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("salon tylko do odczytu => 403 z bramki, bez zapisu usługi i przypisania", async () => {
    vi.mocked(requireWritableSalon).mockResolvedValueOnce(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 }) as never,
    );
    m.txRows.push([NEW_SERVICE], [{ id: EMP_1 }]);

    const res = await create(service(SALON_A));

    expect(res.status).toBe(403);
    expect(m.insertedValues).toEqual([]);
  });

  it("błąd bazy w transakcji => 500", async () => {
    const original = m.db.transaction;
    m.db.transaction = () => Promise.reject(new Error("DB down"));
    try {
      const res = await create(service(SALON_A));
      expect(res.status).toBe(500);
    } finally {
      m.db.transaction = original;
    }
  });
});

describe("GET /api/services — liczba przypisanych pracowników", () => {
  beforeEach(() => m.reset());

  it("każda usługa dostaje assignedEmployeeCount (0, gdy nikt jej nie wykonuje)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push(
      [
        { service: { id: "s-a", salonId: SALON_A, isActive: true }, category: null },
        { service: { id: "s-b", salonId: SALON_A, isActive: true }, category: null },
      ],
      [{ serviceId: "s-a", count: 2 }],
    );

    const res = await list();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toEqual([
      expect.objectContaining({ id: "s-a", assignedEmployeeCount: 2 }),
      expect.objectContaining({ id: "s-b", assignedEmployeeCount: 0 }),
    ]);
  });
});
