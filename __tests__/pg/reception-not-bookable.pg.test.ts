/**
 * Recepcja nie przyjmuje rezerwacji — PRAWDZIWY Postgres, prawdziwe `forSalon`
 * (rola aplikacji, RLS salonu). Reguła obowiązuje razem z planami
 * (`PLAN_TIERS_ENFORCED`, atrapa przełącznika); przy wyłączonym przełączniku
 * zachowanie sprzed zmiany (recepcja z grafikiem i usługami rezerwowalna).
 *
 * Przypadki (przy włączonym przełączniku):
 * - `GET /api/available-slots`: recepcja z grafikiem → 404 jak nieznany
 *   pracownik; osoba przyjmująca → wolne godziny;
 * - `assertSalonRefs(…, { employeeMustTakeBookings })` (rezerwacja z panelu
 *   i online, pakiet, zadatki) → 400 dla recepcji;
 * - `loadFreeSlots` (pasek wolnych terminów, okienka): recepcja z usługą
 *   i grafikiem nie daje wolnych godzin;
 * - `GET /api/salons/[id]/services/[serviceId]` (wybór osoby w rezerwacji
 *   online): recepcja z przypisaną usługą nie jest na liście;
 * - `POST /api/services/[id]/employee-assignments`: przypisanie usługi
 *   recepcji → 400 NON_PROVIDER_SERVICES;
 * - `employeeTakesBookings` (lista oczekujących: oferta zwolnionego terminu
 *   i jej przyjęcie) przez `forSalon`: recepcja → false, osoba przyjmująca →
 *   true, osoba spoza salonu → false.
 *
 * Dane: użytkownik `it-recepcja-…`, salon testu, dzień 2099-03-10.
 * `afterAll` usuwa salon (kaskadą pracowników, usług, grafików) i użytkownika.
 * Uruchomienie: tylko CI (`pnpm test:pg`).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as availableSlots } from "@/app/api/available-slots/route";
import { GET as salonService } from "@/app/api/salons/[id]/services/[serviceId]/route";
import { POST as assignEmployee } from "@/app/api/services/[id]/employee-assignments/route";
import { weekdayOfDayKey } from "@/lib/salon-clock";
import { assertSalonRefs } from "@/lib/salon-refs";
import { employeeServices, employees, salons, services, user, workSchedules } from "@/lib/schema";
import { employeeTakesBookings } from "@/lib/server/bookable-staff";
import { loadFreeSlots } from "@/lib/server/free-slots";
import { forSalon } from "@/lib/server/repository";
import { createMockRequest, createRouteParams, parseResponse } from "../api/helpers";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const ctl = vi.hoisted(() => ({ salonId: "", userId: "", enforced: true }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return ctl.enforced;
    },
  };
});
vi.mock("@/lib/salon-write-access", () => ({
  readSalonWriteAccess: async () => ({ state: "active", mode: "full", planSlug: "basic", until: null }),
  requireWritableSalon: async () => null,
  isOnlineBookingOpen: async () => true,
  salonFullAccessEndedAt: async () => null,
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => ({ user: { id: ctl.userId }, session: { user: { id: ctl.userId } } }),
  isAuthError: () => false,
  requireCronSecret: async () => null,
}));
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: async () => ({ salonId: ctl.salonId, role: "owner", employeeId: null, userId: ctl.userId }),
  requireSalonStaff: async () => ({
    ctx: { salonId: ctl.salonId, role: "owner", employeeId: null, userId: ctl.userId },
  }),
}));
vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: async () => ctl.salonId }));
vi.mock("@/lib/rate-limit", () => {
  const ok = { success: true, remaining: 99, reset: 60_000 };
  const limiter = { check: () => ok, checkAsync: async () => ok };
  return { apiRateLimit: limiter, strictRateLimit: limiter, publicRateLimit: limiter, getClientIp: () => "127.0.0.1" };
});
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-recepcja-${RUN}`;
const DAY = "2099-03-10";
const ids = { reception: "", provider: "", service: "" };

const suite = h ? describe : describe.skip;

async function seedPerson(role: string) {
  const [row] = await h!.db
    .insert(employees)
    .values({ salonId: ctl.salonId, firstName: "IT", lastName: role, role, isActive: true })
    .returning({ id: employees.id });
  await h!.db.insert(workSchedules).values({
    employeeId: row!.id,
    dayOfWeek: weekdayOfDayKey(DAY),
    startTime: "09:00",
    endTime: "17:00",
  });
  await h!.db.insert(employeeServices).values({ employeeId: row!.id, serviceId: ids.service });
  return row!.id;
}

const slots = (employeeId: string) =>
  availableSlots(
    createMockRequest(
      `http://localhost/api/available-slots?salonId=${ctl.salonId}&employeeId=${employeeId}&date=${DAY}&duration=60`
    )
  );

suite("recepcja nie przyjmuje rezerwacji — prawdziwy Postgres", () => {
  beforeAll(async () => {
    await h!.db.insert(user).values({ id: OWNER, name: "IT recepcja", email: `${OWNER}@example.invalid` });
    const [salon] = await h!.db
      .insert(salons)
      .values({ name: `IT recepcja ${RUN}`, ownerId: OWNER })
      .returning({ id: salons.id });
    ctl.salonId = salon!.id;
    ctl.userId = OWNER;
    const [service] = await h!.db
      .insert(services)
      .values({ salonId: ctl.salonId, name: "Strzyżenie", basePrice: "50.00", baseDuration: 60, isActive: true })
      .returning({ id: services.id });
    ids.service = service!.id;
    // Stan, który panel dopuszczał dotąd: recepcja z grafikiem i przypisaną usługą.
    ids.reception = await seedPerson("reception");
    ids.provider = await seedPerson("employee");
  });

  afterAll(async () => {
    if (!h) return;
    try {
      if (ctl.salonId) {
        const staff = [ids.reception, ids.provider].filter(Boolean);
        if (staff.length > 0) {
          await h.db.delete(employeeServices).where(inArray(employeeServices.employeeId, staff));
          await h.db.delete(workSchedules).where(inArray(workSchedules.employeeId, staff));
        }
        await h.db.delete(employees).where(eq(employees.salonId, ctl.salonId));
        await h.db.delete(services).where(eq(services.salonId, ctl.salonId));
        await h.db.delete(salons).where(eq(salons.id, ctl.salonId));
      }
      await h.db.delete(user).where(eq(user.id, OWNER));
    } finally {
      await h.end();
    }
  });

  beforeEach(() => {
    ctl.enforced = true;
  });

  it("available-slots: recepcja z grafikiem → 404 jak nieznany pracownik; osoba przyjmująca → wolne godziny", async () => {
    const reception = await parseResponse(await slots(ids.reception));
    expect(reception.status).toBe(404);
    expect(reception.body).toEqual({ success: false, error: "Employee not found" });

    const provider = await parseResponse(await slots(ids.provider));
    expect(provider.status).toBe(200);
    expect((provider.body.data as { slots: unknown[] }).slots.length).toBeGreaterThan(0);
  });

  it("available-slots, przełącznik wyłączony: recepcja z grafikiem nadal ma wolne godziny (dzisiejsze zachowanie)", async () => {
    ctl.enforced = false;
    const { status, body } = await parseResponse(await slots(ids.reception));
    expect(status).toBe(200);
    expect((body.data as { slots: unknown[] }).slots.length).toBeGreaterThan(0);
  });

  it("assertSalonRefs z employeeMustTakeBookings: recepcja → 400, osoba przyjmująca → null; bez opcji (np. galeria) recepcja przechodzi", async () => {
    const refused = await assertSalonRefs(ctl.salonId, { employeeId: ids.reception, employeeMustTakeBookings: true });
    expect(refused?.status).toBe(400);
    expect(await assertSalonRefs(ctl.salonId, { employeeId: ids.provider, employeeMustTakeBookings: true })).toBeNull();
    expect(await assertSalonRefs(ctl.salonId, { employeeId: ids.reception })).toBeNull();

    ctl.enforced = false;
    expect(await assertSalonRefs(ctl.salonId, { employeeId: ids.reception, employeeMustTakeBookings: true })).toBeNull();
  });

  it("loadFreeSlots: recepcja z usługą i grafikiem nie daje wolnych godzin (przy wyłączonym przełączniku daje)", async () => {
    // Tylko recepcja aktywna: wolne godziny mogłyby pochodzić wyłącznie od niej.
    await h!.db.update(employees).set({ isActive: false }).where(eq(employees.id, ids.provider));
    try {
      const now = new Date("2099-03-09T12:00:00Z");
      const enforced = await loadFreeSlots(ctl.salonId, { days: [DAY], serviceId: ids.service, now });
      ctl.enforced = false;
      const legacy = await loadFreeSlots(ctl.salonId, { days: [DAY], serviceId: ids.service, now });
      if (!enforced.found || !legacy.found) throw new Error("salon not found");
      expect(enforced.days[0]!.slots).toEqual([]);
      expect(legacy.days[0]!.slots.length).toBeGreaterThan(0);
      expect(legacy.days[0]!.slots.every((s) => s.employeeId === ids.reception)).toBe(true);
    } finally {
      await h!.db.update(employees).set({ isActive: true }).where(eq(employees.id, ids.provider));
    }
  });

  it("salons/[id]/services/[serviceId]: recepcja z przypisaną usługą nie jest na liście osób do wyboru", async () => {
    const res = await salonService(
      createMockRequest(`http://localhost/api/salons/${ctl.salonId}/services/${ids.service}`),
      { params: Promise.resolve({ id: ctl.salonId, serviceId: ids.service }) }
    );
    const { status, body } = await parseResponse(res);
    expect(status).toBe(200);
    const listed = ((body.data as { employees: { id: string }[] }).employees ?? []).map((e) => e.id);
    expect(listed).toContain(ids.provider);
    expect(listed).not.toContain(ids.reception);
  });

  it("employee-assignments POST: usługa dla recepcji → 400 NON_PROVIDER_SERVICES, bez nowego przypisania", async () => {
    const [extra] = await h!.db
      .insert(services)
      .values({ salonId: ctl.salonId, name: "Koloryzacja", basePrice: "90.00", baseDuration: 90, isActive: true })
      .returning({ id: services.id });
    const call = (employeeId: string) =>
      assignEmployee(
        createMockRequest(`http://localhost/api/services/${extra!.id}/employee-assignments`, {
          method: "POST",
          body: { employeeId },
        }),
        createRouteParams(extra!.id)
      );
    const refused = await parseResponse(await call(ids.reception));
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("NON_PROVIDER_SERVICES");
    const rows = await h!.db
      .select({ employeeId: employeeServices.employeeId })
      .from(employeeServices)
      .where(eq(employeeServices.serviceId, extra!.id));
    expect(rows).toEqual([]);

    const ok = await call(ids.provider);
    expect(ok.status).toBe(201);
    await h!.db.delete(employeeServices).where(eq(employeeServices.serviceId, extra!.id));
  });

  it("employeeTakesBookings (lista oczekujących) przez forSalon: recepcja → false, osoba przyjmująca → true, obca osoba → false", async () => {
    const takes = (employeeId: string) =>
      forSalon(ctl.salonId).raw((tx) => employeeTakesBookings(tx, ctl.salonId, employeeId));
    expect(await takes(ids.reception)).toBe(false);
    expect(await takes(ids.provider)).toBe(true);
    expect(await takes(randomUUID())).toBe(false);
  });
});
