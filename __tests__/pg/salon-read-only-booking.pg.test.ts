/**
 * Tryb tylko do odczytu salonu (decyzja D2, scenariusz 4.1 z 03.12) na
 * PRAWDZIWYM Postgresie: po końcu okresu próbnego POST /api/appointments
 * odmawia (403 SALON_READ_ONLY) personelowi i gościowi, a w trwającym okresie
 * próbnym tworzy wizytę.
 *
 * Prawdziwe: bramka `requireWritableSalon` (ten plik wygrywa z atrapą
 * „pełny dostęp” z `setup-salon-write-access.ts`), odczyt subskrypcji
 * `getSalonAccess` przez forSalon (rola aplikacji + RLS), trasa i baza.
 * Mocki: sesja i kontekst salonu (sterowane per test), limiter, SMS, logger.
 *
 * Dane: użytkownik `it-t3-ro-…`, plan o slugu `it-t3-ro-…`, salon
 * z jednym wierszem `salon_subscriptions` (`trialing`), pracownik, klient,
 * usługa bez zadatku. Koniec okresu próbnego test przesuwa UPDATE-em
 * `trial_ends_at`. Sprzątanie: salon (kaskada), plan, użytkownik.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=postgresql://…@localhost:5432/pos_dev pnpm test:pg`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { POST as createAppointment } from "@/app/api/appointments/route";
import { SALON_READ_ONLY_CODE } from "@/lib/salon-read-only";
import {
  appointments,
  clients,
  employees,
  salonSubscriptions,
  salons,
  services,
  subscriptionPlans,
  user,
} from "@/lib/schema";
import { at } from "./pg-dates";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

const session = vi.hoisted(() => ({
  userId: null as string | null,
  staffCtx: null as null | { salonId: string; role: "owner"; employeeId: null; userId: string },
}));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
// Prawdziwa bramka zamiast atrapy z setup-salon-write-access.ts.
vi.mock("@/lib/salon-write-access", async () => vi.importActual("@/lib/salon-write-access"));
vi.mock("@/lib/session", () => ({
  getOptionalSession: vi.fn(async () =>
    session.userId ? { user: { id: session.userId, name: "IT", email: `${session.userId}@example.invalid` } } : null
  ),
}));
vi.mock("@/lib/salon-context", async (orig) => ({
  ...(await orig<typeof import("@/lib/salon-context")>()),
  getSalonContext: async () => session.staffCtx,
}));
vi.mock("@/lib/rate-limit", () => {
  const ok = { success: true, remaining: 99, reset: 60_000 };
  const limiter = { check: () => ok, checkAsync: async () => ok };
  return { strictRateLimit: limiter, apiRateLimit: limiter, getClientIp: () => "127.0.0.1" };
});
vi.mock("@/lib/sms", () => ({
  sendBookingConfirmationSms: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const DAY_MS = 24 * 60 * 60 * 1000;
const RUN = randomUUID().slice(0, 8);
const OWNER_ID = `it-t3-ro-${RUN}`;
const PLAN_SLUG = `it-t3-ro-${RUN}`;
let salonId = "";
let planId = "";
let employeeId = "";
let clientId = "";
let serviceId = "";

const asOwner = () => {
  session.userId = OWNER_ID;
  session.staffCtx = { salonId, role: "owner", employeeId: null, userId: OWNER_ID };
};
const asGuest = () => {
  session.userId = null;
  session.staffCtx = null;
};

async function setTrialEnd(trialEndsAt: Date) {
  await h!.db.update(salonSubscriptions).set({ trialEndsAt }).where(eq(salonSubscriptions.salonId, salonId));
}

async function post(body: Record<string, unknown>) {
  const res = await createAppointment(
    new Request("http://localhost/api/appointments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ salonId, employeeId, serviceId, ...body }),
    })
  );
  return { status: res.status, body: (await res.json()) as { error?: string; code?: string; data?: { id: string } } };
}

async function appointmentCount() {
  const rows = await h!.db.select({ id: appointments.id }).from(appointments).where(eq(appointments.salonId, salonId));
  return rows.length;
}

const suite = h ? describe : describe.skip;

suite("D2: salon tylko do odczytu po okresie próbnym, prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values({ id: OWNER_ID, name: "IT T3 ro", email: `${OWNER_ID}@example.invalid` });
    const [plan] = await db
      .insert(subscriptionPlans)
      .values({ name: "IT T3 ro", slug: PLAN_SLUG, priceMonthly: "49.00" })
      .returning();
    planId = plan!.id;
    const [salon] = await db.insert(salons).values({ name: `IT T3 ro ${RUN}`, ownerId: OWNER_ID }).returning();
    salonId = salon!.id;
    await db.insert(salonSubscriptions).values({
      salonId,
      planId,
      status: "trialing",
      trialEndsAt: new Date(Date.now() + 7 * DAY_MS),
    });
    const [emp] = await db.insert(employees).values({ salonId, firstName: "IT", lastName: "Pracownik" }).returning();
    employeeId = emp!.id;
    const [client] = await db.insert(clients).values({ salonId, firstName: "IT", lastName: "Klient" }).returning();
    clientId = client!.id;
    const [svc] = await db
      .insert(services)
      .values({ salonId, name: "IT Usługa 60", basePrice: "100.00", baseDuration: 60, depositRequired: false })
      .returning();
    serviceId = svc!.id;
  });

  afterAll(async () => {
    if (!h) return;
    try {
      // Salon kaskadą zabiera subskrypcję i wizyty; plan (restrict) i użytkownik potem.
      if (salonId) await h.db.delete(salons).where(eq(salons.id, salonId));
      if (planId) await h.db.delete(subscriptionPlans).where(eq(subscriptionPlans.id, planId));
      await h.db.delete(user).where(eq(user.id, OWNER_ID));
    } finally {
      await h.end();
    }
  });

  it("trwający okres próbny: właściciel tworzy wizytę → 201", async () => {
    asOwner();
    const res = await post({ clientId, startTime: at(1, "10:00"), endTime: at(1, "11:00") });
    expect(res.status, res.body.error).toBe(201);
  });

  it("po końcu okresu próbnego: właściciel → 403 SALON_READ_ONLY, wizyta nie powstaje", async () => {
    await setTrialEnd(new Date(Date.now() - 60 * 1000));
    asOwner();
    const before = await appointmentCount();

    const res = await post({ clientId, startTime: at(2, "10:00"), endTime: at(2, "11:00") });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe(SALON_READ_ONLY_CODE);
    expect(await appointmentCount()).toBe(before);
  });

  it("po końcu okresu próbnego: gość (rezerwacja online) → 403 SALON_READ_ONLY, wizyta nie powstaje", async () => {
    await setTrialEnd(new Date(Date.now() - 60 * 1000));
    asGuest();
    const before = await appointmentCount();

    const res = await post({
      guestName: "Gość IT",
      guestPhone: "+48000111222",
      startTime: at(3, "10:00"),
      endTime: at(3, "11:00"),
    });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe(SALON_READ_ONLY_CODE);
    expect(await appointmentCount()).toBe(before);
  });

  it("przedłużony okres próbny: zapis znów działa → 201", async () => {
    await setTrialEnd(new Date(Date.now() + 7 * DAY_MS));
    asOwner();
    const res = await post({ clientId, startTime: at(4, "10:00"), endTime: at(4, "11:00") });
    expect(res.status, res.body.error).toBe(201);
  });
});
