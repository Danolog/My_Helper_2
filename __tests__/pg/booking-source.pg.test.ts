/**
 * Źródło rezerwacji online na PRAWDZIWYM Postgresie:
 * - zapis: POST /api/appointments jako gość z `bookingSource` zapisuje źródło
 *   przy wizycie (kolumna booking_source); wartość spoza listy → wizyta bez źródła;
 * - CHECK `appointments_booking_source_valid`: wartość spoza listy wstawiona
 *   z pominięciem trasy → 23514 (baza pilnuje listy niezależnie od kodu);
 * - odczyt: raport GET /api/reports/booking-sources liczy tylko rezerwacje
 *   online swojego salonu (wizyta „z panelu” bez gościa i konta nie wchodzi);
 * - rozdzielenie salonów: raport A nie widzi rezerwacji B; właściciel A
 *   z `salonId` B → 403.
 *
 * Trasy wołane bezpośrednio; atrapy: sesja (`auth.api.getSession`, nagłówki;
 * rezerwacje jako gość — `getOptionalSession` zwraca null), limiter, SMS, logger.
 * `@/lib/db` wskazuje bazę testową; kontekst salonu i `forSalon` prawdziwe.
 *
 * Dane: konta `it-t3-src-…` (właściciele A i B), salony A i B, pracownik
 * i usługa bez zadatku w każdym, terminy w marcu 2099. Salony usuwane
 * w `afterAll` (kaskada).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as createAppointment } from "@/app/api/appointments/route";
import { GET as bookingSourcesReport } from "@/app/api/reports/booking-sources/route";
import { addDaysToDayKey, dayKeyInSalonZone } from "@/lib/salon-clock";
import { appointments, employees, salons, services, user } from "@/lib/schema";
import { at } from "./pg-dates";
import { parseResponse } from "../api/helpers";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const ctl = vi.hoisted(() => ({ userId: "" }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        ctl.userId
          ? {
              user: { id: ctl.userId, email: `${ctl.userId}@example.invalid`, name: "IT" },
              session: { id: `s-${ctl.userId}`, userId: ctl.userId },
            }
          : null,
    },
  },
}));
// Rezerwacje w tym pliku składa wyłącznie gość (rezerwacja online bez konta).
vi.mock("@/lib/session", () => ({ getOptionalSession: vi.fn(async () => null) }));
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

const suite = h ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-t3-src-a-${RUN}`;
const OWNER_B = `it-t3-src-b-${RUN}`;
const ids = { salonA: "", salonB: "", empA: "", empB: "", serviceA: "", serviceB: "" };

type Salon = "A" | "B";

function refs(salon: Salon) {
  return salon === "A"
    ? { salonId: ids.salonA, employeeId: ids.empA, serviceId: ids.serviceA }
    : { salonId: ids.salonB, employeeId: ids.empB, serviceId: ids.serviceB };
}

/** Rezerwacja online gościa przez trasę; zwraca id wizyty. */
async function bookAsGuest(salon: Salon, day: number, bookingSource: unknown): Promise<string> {
  ctl.userId = "";
  const res = await createAppointment(
    new Request("http://localhost/api/appointments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...refs(salon),
        startTime: at(day, "10:00"),
        endTime: at(day, "11:00"),
        guestName: "Gość IT",
        guestPhone: "+48000111222",
        bookingSource,
      }),
    })
  );
  const body = (await res.json()) as { error?: string; data?: { id: string } };
  expect(res.status, body.error).toBe(201);
  return body.data!.id;
}

async function storedSource(appointmentId: string): Promise<string | null> {
  const [row] = await h!.db
    .select({ bookingSource: appointments.bookingSource })
    .from(appointments)
    .where(eq(appointments.id, appointmentId));
  return row!.bookingSource;
}

async function dbError(p: Promise<unknown>): Promise<{ code?: string; constraint_name?: string }> {
  try {
    await p;
  } catch (e) {
    let cur = e as { code?: string; cause?: unknown };
    while (!cur.code && cur.cause) cur = cur.cause as typeof cur;
    return cur as { code?: string; constraint_name?: string };
  }
  throw new Error("oczekiwano odrzucenia przez bazę");
}

interface ReportBody {
  success: boolean;
  data: {
    summary: { onlineBookings: number; withSource: number; withoutSource: number };
    bySource: { source: string; count: number }[];
  };
}

/** Okres raportu wokół dzisiejszego dnia salonu (rezerwacje mają created_at = teraz). */
function report(salonId: string, from = addDaysToDayKey(dayKeyInSalonZone(new Date()), -1), to = addDaysToDayKey(dayKeyInSalonZone(new Date()), 1)) {
  return bookingSourcesReport(
    new Request(`http://localhost/api/reports/booking-sources?salonId=${salonId}&dateFrom=${from}&dateTo=${to}`)
  );
}

function counts(body: ReportBody): Record<string, number> {
  return Object.fromEntries(body.data.bySource.filter((r) => r.count > 0).map((r) => [r.source, r.count]));
}

suite("źródło rezerwacji online — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT src A", email: `${OWNER_A}@example.invalid` },
      { id: OWNER_B, name: "IT src B", email: `${OWNER_B}@example.invalid` },
    ]);
    const [a] = await db.insert(salons).values({ name: `IT src A ${RUN}`, ownerId: OWNER_A }).returning({ id: salons.id });
    const [b] = await db.insert(salons).values({ name: `IT src B ${RUN}`, ownerId: OWNER_B }).returning({ id: salons.id });
    ids.salonA = a!.id;
    ids.salonB = b!.id;
    const [ea] = await db.insert(employees).values({ salonId: ids.salonA, firstName: "IT", lastName: "A" }).returning({ id: employees.id });
    const [eb] = await db.insert(employees).values({ salonId: ids.salonB, firstName: "IT", lastName: "B" }).returning({ id: employees.id });
    ids.empA = ea!.id;
    ids.empB = eb!.id;
    const [sa] = await db
      .insert(services)
      .values({ salonId: ids.salonA, name: "IT src usługa A", basePrice: "100.00", baseDuration: 60, depositRequired: false })
      .returning({ id: services.id });
    const [sb] = await db
      .insert(services)
      .values({ salonId: ids.salonB, name: "IT src usługa B", basePrice: "100.00", baseDuration: 60, depositRequired: false })
      .returning({ id: services.id });
    ids.serviceA = sa!.id;
    ids.serviceB = sb!.id;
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

  beforeEach(() => {
    ctl.userId = "";
  });

  describe("zapis przez trasę rezerwacji", () => {
    it("gość z ?zrodlo=instagram → booking_source = instagram", async () => {
      const id = await bookAsGuest("A", 1, "instagram");
      expect(await storedSource(id)).toBe("instagram");
    });

    it("gość ze źródłem spoza listy → 201, booking_source NULL", async () => {
      const id = await bookAsGuest("A", 2, "tiktok");
      expect(await storedSource(id)).toBeNull();
    });

    it("gość w salonie B z ?zrodlo=qr → booking_source = qr", async () => {
      const id = await bookAsGuest("B", 3, "qr");
      expect(await storedSource(id)).toBe("qr");
    });
  });

  describe("CHECK appointments_booking_source_valid", () => {
    it("wartość spoza listy z pominięciem trasy → 23514, wiersz nie powstaje", async () => {
      const err = await dbError(
        h!.db.insert(appointments).values({
          ...refs("A"),
          startTime: new Date(at(4, "10:00")),
          endTime: new Date(at(4, "11:00")),
          guestName: "Gość IT",
          bookingSource: "tiktok",
        })
      );
      expect(err.code).toBe("23514");
      expect(err.constraint_name).toBe("appointments_booking_source_valid");
    });

    it("ograniczenie jest zwalidowane (NOT VALID + VALIDATE w migracji)", async () => {
      const rows = (await h!.db.execute(sql`
        select convalidated from pg_constraint
        where conrelid = 'appointments'::regclass and conname = 'appointments_booking_source_valid'
      `)) as unknown as Array<{ convalidated: boolean }>;
      expect(Array.from(rows)).toEqual([{ convalidated: true }]);
    });
  });

  describe("raport i rozdzielenie salonów", () => {
    beforeAll(async () => {
      // Wizyta „z panelu”: bez gościa, bez konta klientki, bez źródła — nie jest rezerwacją online.
      await h!.db.insert(appointments).values({
        ...refs("A"),
        startTime: new Date(at(5, "10:00")),
        endTime: new Date(at(5, "11:00")),
      });
    });

    it("raport A: instagram 1 i bez oznaczenia 1; bez wizyty z panelu i bez rezerwacji B", async () => {
      ctl.userId = OWNER_A;

      const res = await parseResponse<ReportBody>(await report(ids.salonA));

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.body.data.summary).toEqual({ onlineBookings: 2, withSource: 1, withoutSource: 1 });
      expect(counts(res.body)).toEqual({ instagram: 1, none: 1 });
    });

    it("raport B: tylko qr", async () => {
      ctl.userId = OWNER_B;

      const res = await parseResponse<ReportBody>(await report(ids.salonB));

      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(counts(res.body)).toEqual({ qr: 1 });
    });

    it("okres bez rezerwacji (rok 2000) → zera", async () => {
      ctl.userId = OWNER_A;

      const res = await parseResponse<ReportBody>(await report(ids.salonA, "2000-01-01", "2000-01-31"));

      expect(res.status).toBe(200);
      expect(res.body.data.summary.onlineBookings).toBe(0);
    });

    it("właściciel A z salonId B → 403, bez danych B", async () => {
      ctl.userId = OWNER_A;

      const res = await parseResponse<Record<string, unknown>>(await report(ids.salonB));

      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain('"qr"');
    });

    it("bez sesji → 401", async () => {
      ctl.userId = "";

      const res = await report(ids.salonA);

      expect(res.status).toBe(401);
    });
  });
});
