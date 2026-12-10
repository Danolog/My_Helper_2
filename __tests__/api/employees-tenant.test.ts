/**
 * POST /api/employees — izolacja salonu (P1 z przeglądu bezpieczeństwa).
 *
 * Przed naprawą trasa brała salonId z body i wołała forSalon(body.salonId):
 * każde zalogowane konto (także salonu A albo klient) dodawało pracownika
 * do salonu B. Teraz salon z sesji (requireSalonStaff), body.salonId tylko
 * porównywany; dodawanie pracowników wyłącznie właściciel (salons.ownerId).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "@/app/api/employees/route";
import { SALON_A, SALON_B } from "./salon-staff-harness";

// Test sprawdza logikę trasy, nie plan: salon z zakresem Pro (przełącznik planów
// wyłączony w atrapie). Zakres Basic sprawdzają testy bramek planu.
vi.mock("@/lib/plan-access", async (importOriginal) =>
  (await import("../helpers/plan-tiers-off")).planAccessWithTiersOff(importOriginal),
);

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
    new Request("http://localhost/api/employees", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

const employee = (salonId: string) => ({ salonId, firstName: "Anna", lastName: "Nowak" });

describe("POST /api/employees — izolacja salonu", () => {
  beforeEach(() => m.reset());

  it("owner salonu A nie dodaje pracownika w salonie B (403, brak insertu i RLS)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([], [{ id: "e-new", salonId: SALON_B }]);

    const res = await create(employee(SALON_B));

    expect(res.status).toBe(403);
    expect(m.insertedValues).toEqual([]);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("właściciel dodaje pracownika we własnym salonie (insert i RLS z salonem sesji)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([], [{ id: "e-new", salonId: SALON_A }]);

    const res = await create(employee(SALON_A));

    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([expect.objectContaining({ salonId: SALON_A })]);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("recepcja własnego salonu => 403 (tylko właściciel)", async () => {
    m.asStaffOf(SALON_A, "receptionist");
    const res = await create(employee(SALON_A));
    expect(res.status).toBe(403);
    expect(m.insertedValues).toEqual([]);
  });

  it("pracownik własnego salonu => 403 nawet z dowolnym grantem", async () => {
    m.asStaffOf(SALON_A, "employee");
    m.hasTemporaryAccess.mockResolvedValue(true);
    const res = await create(employee(SALON_A));
    expect(res.status).toBe(403);
    expect(m.insertedValues).toEqual([]);
  });

  it("konto bez salonu (np. klient) => 404, brak insertu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);
    const res = await create(employee(SALON_B));
    expect(res.status).toBe(404);
    expect(m.insertedValues).toEqual([]);
  });

  it("bez sesji => 401", async () => {
    m.getSession.mockResolvedValue(null);
    const res = await create(employee(SALON_A));
    expect(res.status).toBe(401);
  });
});

// Salon, który dodał usługi przed pierwszym pracownikiem, miał je niewidoczne
// w rezerwacji online. Pierwsza osoba wykonująca usługi przejmuje usługi bez
// przypisań; kolejni pracownicy i recepcja niczego nie zmieniają.
describe("POST /api/employees — usługi bez przypisań", () => {
  const NEW_EMPLOYEE = { id: "e-new", salonId: SALON_A, role: "employee" };

  beforeEach(() => {
    m.reset();
    m.asOwnerOf(SALON_A);
  });

  it("pierwszy pracownik => przejmuje wszystkie usługi bez przypisań", async () => {
    m.txRows.push(
      [], // kolory istniejących pracowników
      [NEW_EMPLOYEE],
      [{ id: "e-new" }], // jedyny aktywny wykonawca to nowa osoba
      [{ id: "s-1" }, { id: "s-2" }], // usługi bez przypisań
    );

    const res = await create(employee(SALON_A));

    expect(res.status).toBe(201);
    expect(m.insertedValues).toEqual([
      expect.objectContaining({ salonId: SALON_A, firstName: "Anna" }),
      [
        { employeeId: "e-new", serviceId: "s-1" },
        { employeeId: "e-new", serviceId: "s-2" },
      ],
    ]);
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("pierwszy pracownik, wszystkie usługi przypisane => bez dodatkowego zapisu", async () => {
    m.txRows.push([], [NEW_EMPLOYEE], [{ id: "e-new" }], []);

    const res = await create(employee(SALON_A));

    expect(res.status).toBe(201);
    expect(m.insertedValues).toHaveLength(1);
  });

  it("kolejny pracownik => usługi bez zmian", async () => {
    m.txRows.push([], [NEW_EMPLOYEE], [{ id: "e-old" }, { id: "e-new" }], [{ id: "s-1" }]);

    const res = await create(employee(SALON_A));

    expect(res.status).toBe(201);
    expect(m.insertedValues).toHaveLength(1);
    // Zapytanie o usługi bez przypisań w ogóle nie poszło.
    expect(m.txRows).toEqual([[{ id: "s-1" }]]);
  });

  it("recepcja => bez przypisań i bez zapytania o wykonawców", async () => {
    m.txRows.push([], [{ ...NEW_EMPLOYEE, role: "receptionist" }], [{ id: "e-new" }], [{ id: "s-1" }]);

    const res = await create({ ...employee(SALON_A), role: "receptionist" });

    expect(res.status).toBe(201);
    expect(m.insertedValues).toHaveLength(1);
    expect(m.txRows).toHaveLength(2);
  });

  it('recepcja zapisana jako "reception" (formularz) => bez przypisań i bez zapytania o wykonawców', async () => {
    m.txRows.push([], [{ ...NEW_EMPLOYEE, role: "reception" }], [{ id: "e-new" }], [{ id: "s-1" }]);

    const res = await create({ ...employee(SALON_A), role: "reception" });

    expect(res.status).toBe(201);
    expect(m.insertedValues).toHaveLength(1);
    expect(m.txRows).toHaveLength(2);
  });
});
