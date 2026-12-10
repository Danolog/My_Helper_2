/**
 * Lista oczekujących a osoby, które nie przyjmują klientów (recepcja). Przy
 * włączonym przełączniku planów (`PLAN_TIERS_ENFORCED`) recepcja nie dostaje
 * wizyt (`src/lib/server/bookable-staff.ts`), więc:
 * - zwolniony termin recepcji nie wysyła ofert z listy oczekujących;
 * - przyjęcie oferty z wykonawcą, który nie przyjmuje klientów (recepcja albo
 *   osoba usunięta z salonu), kończy się odmową bez zapisu.
 * Przy wyłączonym przełączniku rola nie jest czytana (zachowanie sprzed planów).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { acceptEarlierSlot, notifyWaitingList } from "@/lib/waiting-list";
import { createChainMock } from "../api/helpers";

const h = vi.hoisted(() => ({
  select: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
  calc: vi.fn(),
  takesBookings: vi.fn(),
  flags: { enforced: true },
}));

vi.mock("@/lib/plan-access", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/plan-access")>();
  return {
    ...actual,
    get PLAN_TIERS_ENFORCED() {
      return h.flags.enforced;
    },
  };
});
// Rola wykonawcy: odczyt w bazie podmieniony; reguła przełącznika zostaje prawdziwa.
vi.mock("@/lib/server/bookable-staff", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/server/bookable-staff")>()),
  employeeTakesBookings: (...a: unknown[]) => h.takesBookings(...a),
}));
vi.mock("@/lib/db", () => ({
  db: {
    select: (...a: unknown[]) => h.select(...a),
    insert: (...a: unknown[]) => h.insert(...a),
    update: (...a: unknown[]) => h.update(...a),
  },
}));
vi.mock("@/lib/server/system", () => ({
  resolveWaitingListToken: async (token: string) =>
    token === "tok" ? { waitingListId: "wl-1", salonId: "salon-1" } : null,
}));
vi.mock("@/lib/server/repository", async () => {
  const { db } = await import("@/lib/db");
  return {
    forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => unknown) => fn(db) }),
  };
});
vi.mock("@/lib/push", () => ({ sendPushNotification: vi.fn() }));
vi.mock("@/lib/sms", async (importOriginal) => ({
  SMS_TIME_ZONE: (await importOriginal<typeof import("@/lib/sms")>()).SMS_TIME_ZONE,
  sendSms: vi.fn(),
}));
vi.mock("@/lib/deposit-calculation", () => ({ calculateExpectedDeposit: (...a: unknown[]) => h.calc(...a) }));
vi.mock("@/lib/server/modules", async () => {
  const { resolveModules } = await vi.importActual<typeof import("@/lib/features")>("@/lib/features");
  return { getSalonModules: async () => resolveModules({ modules: { waitingList: true } }) };
});

const START = new Date(Date.now() + 2 * 86_400_000);
const END = new Date(START.getTime() + 3_600_000);
const REFUSAL = { success: false, message: "Proponowany termin nie jest juz dostepny" };

function entry(extra: Record<string, unknown> = {}) {
  return {
    id: "wl-1",
    salonId: "salon-1",
    clientId: "client-1",
    serviceId: "service-1",
    preferredEmployeeId: null,
    offeredEmployeeId: "e-off",
    existingAppointmentId: null,
    acceptToken: "tok",
    accepted: null,
    offeredStartTime: START,
    offeredEndTime: END,
    ...extra,
  };
}

const FREED_SLOT = {
  salonId: "salon-1",
  serviceId: "service-1",
  employeeId: "e-freed",
  startTime: START,
  endTime: END,
  serviceName: "Strzyżenie",
  employeeName: "Recepcja",
  salonName: "Salon",
};

beforeEach(() => {
  vi.clearAllMocks();
  h.flags.enforced = true;
  h.select.mockReset();
  h.insert.mockReset();
  h.update.mockReset();
  h.takesBookings.mockReset();
  h.select.mockReturnValue(createChainMock([]));
  h.insert.mockReturnValue(createChainMock([{ id: "apt-new" }]));
  h.update.mockReturnValue(createChainMock([]));
  h.calc.mockResolvedValue({ ok: true, required: false, amount: 0, serviceName: "X" });
});

describe("acceptEarlierSlot — wykonawca oferty musi przyjmować klientów", () => {
  it("przełącznik włączony, wykonawca to recepcja → odmowa bez zapisu, wpis bez zmian", async () => {
    h.select.mockReturnValueOnce(createChainMock([entry()]));
    h.takesBookings.mockResolvedValue(false);

    expect(await acceptEarlierSlot("wl-1", "tok")).toEqual(REFUSAL);
    expect(h.takesBookings).toHaveBeenCalledWith(expect.anything(), "salon-1", "e-off");
    expect(h.select).toHaveBeenCalledTimes(1); // tylko wpis: bez sprawdzania kolizji
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
    expect(h.calc).not.toHaveBeenCalled();
  });

  it("przełącznik włączony, przeniesienie istniejącej wizyty do recepcji → odmowa bez zapisu", async () => {
    h.select.mockReturnValueOnce(createChainMock([entry({ existingAppointmentId: "apt-old" })]));
    h.takesBookings.mockResolvedValue(false);

    expect(await acceptEarlierSlot("wl-1", "tok")).toEqual(REFUSAL);
    expect(h.insert).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("przełącznik włączony, wykonawca przyjmuje klientów → nowa wizyta u niego", async () => {
    h.select.mockReturnValueOnce(createChainMock([entry()]));
    h.takesBookings.mockResolvedValue(true);

    const res = await acceptEarlierSlot("wl-1", "tok");

    expect(res.success).toBe(true);
    const values = (h.insert.mock.results[0]!.value as { values: ReturnType<typeof vi.fn> }).values;
    expect(values.mock.calls[0]![0]).toMatchObject({ employeeId: "e-off" });
  });

  it("przełącznik wyłączony: roli nie czytamy, wizyta powstaje jak dotąd", async () => {
    h.flags.enforced = false;
    h.select.mockReturnValueOnce(createChainMock([entry()]));

    const res = await acceptEarlierSlot("wl-1", "tok");

    expect(res.success).toBe(true);
    expect(h.takesBookings).not.toHaveBeenCalled();
  });

  it("odmowa po braku wykonawcy (pusta oferta) ma pierwszeństwo — bez odczytu roli", async () => {
    h.select.mockReturnValueOnce(createChainMock([entry({ offeredEmployeeId: null })]));

    expect(await acceptEarlierSlot("wl-1", "tok")).toEqual(REFUSAL);
    expect(h.takesBookings).not.toHaveBeenCalled();
  });
});

describe("notifyWaitingList — zwolniony termin osoby, która nie przyjmuje klientów", () => {
  it("przełącznik włączony, termin recepcji → brak ofert, bez odczytu wpisów i bez zapisu", async () => {
    h.takesBookings.mockResolvedValue(false);

    const result = await notifyWaitingList(FREED_SLOT);

    expect(result).toEqual({ notified: 0, smsCount: 0, pushCount: 0, errors: 0 });
    expect(h.takesBookings).toHaveBeenCalledWith(expect.anything(), "salon-1", "e-freed");
    expect(h.select).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("przełącznik włączony, termin osoby przyjmującej klientów → wpisy są czytane", async () => {
    h.takesBookings.mockResolvedValue(true);

    await notifyWaitingList(FREED_SLOT);

    expect(h.select).toHaveBeenCalled();
  });

  it("przełącznik wyłączony: roli nie czytamy, wpisy są czytane jak dotąd", async () => {
    h.flags.enforced = false;

    await notifyWaitingList(FREED_SLOT);

    expect(h.takesBookings).not.toHaveBeenCalled();
    expect(h.select).toHaveBeenCalled();
  });

  it("błąd odczytu roli → brak ofert, wynik z błędem, bez wyjątku", async () => {
    h.takesBookings.mockRejectedValue(new Error("db down"));

    const result = await notifyWaitingList(FREED_SLOT);

    expect(result.notified).toBe(0);
    expect(result.errors).toBe(1);
    expect(h.select).not.toHaveBeenCalled();
  });
});
