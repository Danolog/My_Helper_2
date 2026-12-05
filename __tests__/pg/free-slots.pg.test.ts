/**
 * Wolne terminy salonu (`loadFreeSlots`, `listActiveServices`) na PRAWDZIWYM
 * Postgresie, przez prawdziwe `forSalon`:
 * - godziny z grafiku minus wizyty (bez odwołanych) i nieobecności;
 * - „dowolna usługa”: najkrótsza aktywna usługa pracownika; wybrana usługa:
 *   jej długość; nieaktywny pracownik i nieaktywna usługa pominięte;
 * - rozdzielenie salonów: wizyta salonu B (nawet z pracownikiem A) nie zajmuje
 *   godzin salonu A; usługa salonu B przy salonie A → „usługa nie znaleziona”;
 *   lista usług tylko swojego salonu; nieistniejący salon → „salon”.
 *
 * Dane: konta `it-okienka-…`, salony A i B, dzień 2099-03-10 (godziny na
 * zegarze salonu). Salony usuwane w `afterAll` (kaskada).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { salonWallClockToInstant, weekdayOfDayKey } from "@/lib/salon-clock";
import {
  appointments,
  employeeServices,
  employees,
  salons,
  services,
  timeBlocks,
  user,
  workSchedules,
} from "@/lib/schema";
import { listActiveServices, loadFreeSlots } from "@/lib/server/free-slots";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const suite = h ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-okienka-a-${RUN}`;
const OWNER_B = `it-okienka-b-${RUN}`;
const DAY = "2099-03-10";
// Dzień wcześniej niż DAY — żadna godzina nie jest „przeszła”.
const NOW = new Date("2099-03-09T12:00:00Z");
const ids = {
  salonA: "",
  salonB: "",
  empA: "",
  empAInactive: "",
  empB: "",
  shortA: "",
  longA: "",
  inactiveA: "",
  serviceB: "",
};

/** Chwila `hh:mm` dnia DAY na zegarze salonu. */
function local(hhmm: string): Date {
  const [hh, mm] = hhmm.split(":").map(Number);
  return salonWallClockToInstant(DAY, hh! * 60 + mm!);
}

function times(result: Awaited<ReturnType<typeof loadFreeSlots>>): string[] {
  if (!result.found) throw new Error(`nie znaleziono: ${result.reason}`);
  return result.days[0]!.slots.map((s) => s.time);
}

suite("wolne terminy salonu — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT okienka A", email: `${OWNER_A}@example.invalid` },
      { id: OWNER_B, name: "IT okienka B", email: `${OWNER_B}@example.invalid` },
    ]);
    const [a] = await db.insert(salons).values({ name: `IT okienka A ${RUN}`, ownerId: OWNER_A }).returning({ id: salons.id });
    const [b] = await db.insert(salons).values({ name: `IT okienka B ${RUN}`, ownerId: OWNER_B }).returning({ id: salons.id });
    ids.salonA = a!.id;
    ids.salonB = b!.id;

    const emp = async (salonId: string, lastName: string, isActive = true) => {
      const [row] = await db
        .insert(employees)
        .values({ salonId, firstName: "IT", lastName, isActive })
        .returning({ id: employees.id });
      return row!.id;
    };
    ids.empA = await emp(ids.salonA, "A");
    ids.empAInactive = await emp(ids.salonA, "A nieaktywny", false);
    ids.empB = await emp(ids.salonB, "B");

    const svc = async (salonId: string, name: string, baseDuration: number, isActive = true) => {
      const [row] = await db
        .insert(services)
        .values({ salonId, name, basePrice: "100.00", baseDuration, isActive, depositRequired: false })
        .returning({ id: services.id });
      return row!.id;
    };
    ids.shortA = await svc(ids.salonA, "IT okienka krótka", 30);
    ids.longA = await svc(ids.salonA, "IT okienka długa", 90);
    ids.inactiveA = await svc(ids.salonA, "IT okienka wycofana", 15, false);
    ids.serviceB = await svc(ids.salonB, "IT okienka B", 30);

    await db.insert(employeeServices).values([
      { employeeId: ids.empA, serviceId: ids.shortA },
      { employeeId: ids.empA, serviceId: ids.longA },
      { employeeId: ids.empA, serviceId: ids.inactiveA },
      { employeeId: ids.empAInactive, serviceId: ids.shortA },
      { employeeId: ids.empB, serviceId: ids.serviceB },
    ]);
    const dayOfWeek = weekdayOfDayKey(DAY);
    await db.insert(workSchedules).values([
      { employeeId: ids.empA, dayOfWeek, startTime: "09:00", endTime: "12:00" },
      { employeeId: ids.empAInactive, dayOfWeek, startTime: "09:00", endTime: "12:00" },
      { employeeId: ids.empB, dayOfWeek, startTime: "09:00", endTime: "12:00" },
    ]);

    await db.insert(appointments).values([
      // A: 09:00–10:00 zajęte.
      { salonId: ids.salonA, employeeId: ids.empA, startTime: local("09:00"), endTime: local("10:00"), status: "scheduled" },
      // A: odwołana 10:00–10:30 nie zajmuje godziny.
      { salonId: ids.salonA, employeeId: ids.empA, startTime: local("10:00"), endTime: local("10:30"), status: "cancelled" },
      // Wiersz salonu B wskazujący pracownika A — nie może zająć godzin salonu A.
      { salonId: ids.salonB, employeeId: ids.empA, startTime: local("10:30"), endTime: local("11:00"), status: "scheduled" },
    ]);
    // A: nieobecność 11:30–12:00.
    await db
      .insert(timeBlocks)
      .values({ employeeId: ids.empA, startTime: local("11:30"), endTime: local("12:00"), blockType: "break" });
  });

  afterAll(async () => {
    if (!h) return;
    try {
      for (const s of [ids.salonA, ids.salonB]) if (s) await h.db.delete(salons).where(eq(salons.id, s));
      await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  it("dowolna usługa: najkrótsza aktywna (30 min); wizyta, nieobecność zajmują, odwołana nie", async () => {
    const result = await loadFreeSlots(ids.salonA, { days: [DAY], serviceId: null, now: NOW });
    expect(result.found && result.salon.id).toBe(ids.salonA);
    // 10:00–11:30 wolne (wizyta B nie liczy się w A), 30 min → starty 10:00–11:00.
    expect(times(result)).toEqual(["10:00", "10:15", "10:30", "10:45", "11:00"]);
    // Nieaktywny pracownik nie trafia do linku.
    if (result.found) expect(result.days[0]!.slots.every((s) => s.employeeId === ids.empA)).toBe(true);
  });

  it("wybrana usługa 90 min: mieści się tylko 10:00", async () => {
    const result = await loadFreeSlots(ids.salonA, { days: [DAY], serviceId: ids.longA, now: NOW });
    expect(result.found && result.service).toEqual({ id: ids.longA, name: "IT okienka długa", duration: 90 });
    expect(times(result)).toEqual(["10:00"]);
  });

  it("salon B: wizyta pracownika A zapisana w B nie zajmuje pracownika B", async () => {
    const result = await loadFreeSlots(ids.salonB, { days: [DAY], serviceId: null, now: NOW });
    // 09:00–12:00, 30 min → starty 09:00–11:30 co 15 minut.
    expect(times(result)).toHaveLength(11);
  });

  it("usługa innego salonu albo nieaktywna → „usługa nie znaleziona”", async () => {
    expect(await loadFreeSlots(ids.salonA, { days: [DAY], serviceId: ids.serviceB, now: NOW })).toEqual({
      found: false,
      reason: "service",
    });
    expect(await loadFreeSlots(ids.salonA, { days: [DAY], serviceId: ids.inactiveA, now: NOW })).toEqual({
      found: false,
      reason: "service",
    });
  });

  it("nieistniejący salon → „salon”", async () => {
    expect(await loadFreeSlots(randomUUID(), { days: [DAY], serviceId: null, now: NOW })).toEqual({
      found: false,
      reason: "salon",
    });
  });

  it("lista usług: tylko aktywne usługi swojego salonu, od nazwy", async () => {
    expect(await listActiveServices(ids.salonA)).toEqual([
      { id: ids.longA, name: "IT okienka długa", duration: 90 },
      { id: ids.shortA, name: "IT okienka krótka", duration: 30 },
    ]);
  });
});
