/**
 * Kryterium 19: portal klientki nie pokazuje notatek, alergii ani preferencji
 * z karty salonu, notatki o blokadzie ani notatek personelu do wizyty — na
 * PRAWDZIWYM Postgresie (mocki nie złapią joinu ani pełnego wiersza).
 *
 * Dane: salon A i salon B, konto klientki (zweryfikowany e-mail) i jej dwie
 * karty z tym samym e-mailem. Każde pole karty i notatki personelu mają
 * wartownika `SENTINEL_…`:
 * - karta A: notatki, preferencje, alergie (ze zgodą na dane o zdrowiu);
 * - karta B (salon B): inne wartowniki tych pól oraz blokada rezerwacji online
 *   z notatką `SENTINEL_BLOCK_19`. Blokada jest na karcie B, bo zablokowana
 *   karta A zatrzymałaby zapis na listę oczekujących w A (przypadek 4 → 403);
 *   odmowę z blokadą sprawdza osobny przypadek w salonie B;
 * - wizyty klientki (booked_by_user_id) z `appointments.notes` personelu,
 *   historia zabiegu z notatką, recepturą i technikami, wpisy listy oczekujących.
 *
 * Dowody (każda odpowiedź: oczekiwany status, `JSON.stringify(body)` bez
 * `SENTINEL_` i żaden obiekt w odpowiedzi bez kluczy pól karty):
 * 1. GET /api/client/appointments — 200, lista obejmuje wizyty z A i B.
 * 2. GET /api/client/appointments/[id] — 200, brak klucza `treatment`.
 * 3. GET /api/client/waiting-list — 200, wpisy z A i B.
 * 4. POST /api/client/waiting-list (istniejąca karta A) — 201, dokładne pola
 *    wpisu, bez nowej karty; salon B z zablokowaną kartą — 403 bez notatki blokady.
 * 5. POST /api/client/waiting-list/[id] (odrzucenie) i DELETE — 200, dokładne pola.
 * 6. GET /api/clients/deposit-settings — 200, tylko pola zadatku.
 * 7. GET/POST /api/client/appointments/[id]/review — 200, dokładne pola opinii.
 * 8. GET/POST /api/client/appointments/[id]/cancel — 200.
 * 9. Trasy panelu z danymi karty (GET /api/appointments, GET /api/clients/[id])
 *    dla konta klientki — 404 bez wartowników; bez sesji — 401 (też trasy portalu).
 *    Kontrola fałszywej zieleni: właściciel A dostaje z GET /api/clients/[id]
 *    wartownika alergii, a w bazie są wszystkie wartowniki.
 * 10. Karta B i wizyta B (inny salon, ten sam e-mail) są w zakresie odpowiedzi
 *    1 i 3, a ich wartowników nie ma w żadnej odpowiedzi.
 *
 * Mocki: sesja Better Auth (`@/lib/auth` + `next/headers`; `requireAuth`
 * i `getSalonContext` prawdziwe), powiadomienie listy oczekujących (licznik),
 * logger, zamrożenie modułu opinii (odmrożony na czas testu, jak w
 * client-review-unique). Baza, RLS (forSalon), odczyt systemowy — prawdziwe.
 *
 * Dane: użytkownicy `it-t3-k19-…`, e-maile `@example.com`; reszta kaskadą
 * z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/portal-client-card-fields.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate` (RLS i rola `myhelper_app`).
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as panelAppointments from "@/app/api/appointments/route";
import * as clientAppointment from "@/app/api/client/appointments/[id]/route";
import * as clientCancel from "@/app/api/client/appointments/[id]/cancel/route";
import * as clientReview from "@/app/api/client/appointments/[id]/review/route";
import * as clientAppointments from "@/app/api/client/appointments/route";
import * as clientWaitingEntry from "@/app/api/client/waiting-list/[id]/route";
import * as clientWaitingList from "@/app/api/client/waiting-list/route";
import * as panelClient from "@/app/api/clients/[id]/route";
import * as depositSettings from "@/app/api/clients/deposit-settings/route";
import {
  appointments,
  clients,
  employees,
  salons,
  services,
  treatmentHistory,
  user,
  waitingList,
} from "@/lib/schema";
import { createMockRequest, createRouteParams, parseResponse } from "../api/helpers";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

type SessionUser = { id: string; name: string; email: string; emailVerified: boolean };
/** `user` — konto sesji (null = brak sesji); `notify` — licznik powiadomień listy oczekujących. */
const ctl = vi.hoisted(() => ({ user: null as SessionUser | null, notify: 0 }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
// Pula systemowa jawnie na tę samą bazę (kontekst salonu, odczyt wizyty do anulowania).
vi.mock("@/lib/server/system/db-system", () => ({
  get dbSystem() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
// Sesja Better Auth: `requireAuth` i `getSalonContext` zostają prawdziwe.
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  auth: {
    api: {
      getSession: async () =>
        ctl.user ? { user: ctl.user, session: { id: `s-${ctl.user.id}`, userId: ctl.user.id } } : null,
    },
  },
}));
vi.mock("@/lib/waiting-list", async (orig) => {
  const real = await orig<typeof import("@/lib/waiting-list")>();
  return {
    ...real,
    notifyWaitingList: async () => {
      ctl.notify++;
      return { notified: 0, smsCount: 0, pushCount: 0, errors: 0 };
    },
  };
});
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
// Moduł opinii jest zamrożony; test sprawdza trasę na czas po odmrożeniu.
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "reviews" ? false : actual.isModuleFrozen(key),
  };
});

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-t3-k19-oa-${RUN}`;
const OWNER_B = `it-t3-k19-ob-${RUN}`;
const CLIENT_USER = `it-t3-k19-c-${RUN}`;
const USERS = [OWNER_A, OWNER_B, CLIENT_USER];
const CLIENT_EMAIL = `klientka-k19-${RUN}@example.com`;

const CLIENT_SESSION: SessionUser = { id: CLIENT_USER, name: "Klientka Testowa", email: CLIENT_EMAIL, emailVerified: true };
const OWNER_A_SESSION: SessionUser = {
  id: OWNER_A,
  name: "Właściciel A",
  email: `${OWNER_A}@example.com`,
  emailVerified: true,
};

const SENTINEL = "SENTINEL_";
/** Klucze pól karty i notatek personelu, których nie ma żaden obiekt odpowiedzi portalu. */
const CARD_KEYS = [
  "notes",
  "preferences",
  "allergies",
  "healthDataConsentAt",
  "healthDataConsentBy",
  "blockNote",
  "blockedBy",
  "blockedAt",
  "recipe",
  "techniques",
  "materialsJson",
];
/** Pola wpisu listy oczekujących w odpowiedzi portalu (bez clientId, acceptToken, createdByUserId). */
const WAITING_ENTRY_KEYS = [
  "accepted",
  "createdAt",
  "existingAppointmentId",
  "id",
  "notifiedAt",
  "offeredEndTime",
  "offeredStartTime",
  "preferredDate",
  "preferredEmployeeId",
  "salonId",
  "serviceId",
];
/** Pola opinii w odpowiedzi portalu (te, które renderuje sekcja opinii). */
const REVIEW_KEYS = ["comment", "createdAt", "id", "rating", "status"];

const ids = {
  salonA: "",
  salonB: "",
  empA: "",
  empB: "",
  svcA: "",
  svcB: "",
  cardA: "",
  cardB: "",
  /** Przyszła wizyta w A z notatką personelu i historią zabiegu (1, 2). */
  upcomingA: "",
  /** Zakończona wizyta w A z historią zabiegu (2, 7). */
  completedA: "",
  /** Przyszła wizyta w B (1, 10). */
  upcomingB: "",
  /** Przyszła wizyta w A do anulowania (8). */
  toCancel: "",
  /** Powiadomiony wpis w A bez tokenu — odrzucenie ścieżką zapisu trasy (5). */
  entryDecline: "",
  /** Wpis w A do usunięcia (5). */
  entryDelete: "",
  /** Wpis w B (3, 10). */
  entryB: "",
};

const HOUR = 60 * 60 * 1000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);

function as(sessionUser: SessionUser | null) {
  ctl.user = sessionUser;
}

/** Wszystkie klucze obiektów w odpowiedzi (rekurencyjnie, także w tablicach). */
function allKeys(value: unknown, acc: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const v of value) allKeys(v, acc);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      acc.add(k);
      allKeys(v, acc);
    }
  }
  return acc;
}

/** Odpowiedź bez wartowników i bez kluczy pól karty. */
function expectNoCardFields(body: unknown) {
  const text = JSON.stringify(body);
  expect(text, text).not.toContain(SENTINEL);
  const keys = allKeys(body);
  expect(CARD_KEYS.filter((k) => keys.has(k)), text).toEqual([]);
}

type Body = Record<string, unknown>;
const call = async (res: Response | Promise<Response>) => parseResponse<Body>(await res);

const get = (url: string) => createMockRequest(url);
const postJson = (url: string, body: unknown) => createMockRequest(url, { method: "POST", body });

const BASE = "http://localhost/api";

async function insertAppointment(values: {
  salonId: string;
  employeeId: string;
  serviceId: string;
  clientId: string;
  hours: number;
  status?: string;
  notes: string;
}): Promise<string> {
  const start = inHours(values.hours);
  const [row] = await h!.db
    .insert(appointments)
    .values({
      salonId: values.salonId,
      employeeId: values.employeeId,
      serviceId: values.serviceId,
      clientId: values.clientId,
      bookedByUserId: CLIENT_USER,
      startTime: start,
      endTime: new Date(start.getTime() + HOUR),
      status: values.status ?? "scheduled",
      notes: values.notes,
    })
    .returning({ id: appointments.id });
  return row!.id;
}

const suite = h ? describe : describe.skip;

suite("kryterium 19: portal klientki bez pól karty salonu, salony A i B, prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT T3 k19 A", email: OWNER_A_SESSION.email, emailVerified: true },
      { id: OWNER_B, name: "IT T3 k19 B", email: `${OWNER_B}@example.com`, emailVerified: true },
      { id: CLIENT_USER, name: CLIENT_SESSION.name, email: CLIENT_EMAIL, emailVerified: true },
    ]);
    const [a] = await db
      .insert(salons)
      .values({ name: `IT T3 k19 A ${RUN}`, ownerId: OWNER_A, phone: "+48600100200" })
      .returning({ id: salons.id });
    const [b] = await db
      .insert(salons)
      .values({ name: `IT T3 k19 B ${RUN}`, ownerId: OWNER_B, phone: "+48600100300" })
      .returning({ id: salons.id });
    ids.salonA = a!.id;
    ids.salonB = b!.id;
    const [ea] = await db.insert(employees).values({ salonId: ids.salonA, firstName: "Ola", lastName: "A" }).returning({ id: employees.id });
    const [eb] = await db.insert(employees).values({ salonId: ids.salonB, firstName: "Ewa", lastName: "B" }).returning({ id: employees.id });
    ids.empA = ea!.id;
    ids.empB = eb!.id;
    const [sa] = await db
      .insert(services)
      .values({ salonId: ids.salonA, name: "IT Usługa A", basePrice: "100.00", baseDuration: 60 })
      .returning({ id: services.id });
    const [sb] = await db
      .insert(services)
      .values({ salonId: ids.salonB, name: "IT Usługa B", basePrice: "80.00", baseDuration: 60 })
      .returning({ id: services.id });
    ids.svcA = sa!.id;
    ids.svcB = sb!.id;

    const consentAt = new Date();
    const [ca] = await db
      .insert(clients)
      .values({
        salonId: ids.salonA,
        firstName: "Klientka",
        lastName: "A",
        email: CLIENT_EMAIL,
        notes: "SENTINEL_NOTES_19",
        preferences: "SENTINEL_PREF_19",
        allergies: "SENTINEL_ALLERGY_19",
        healthDataConsentAt: consentAt,
        healthDataConsentBy: OWNER_A,
      })
      .returning({ id: clients.id });
    const [cb] = await db
      .insert(clients)
      .values({
        salonId: ids.salonB,
        firstName: "Klientka",
        lastName: "B",
        email: CLIENT_EMAIL,
        notes: "SENTINEL_NOTES_19B",
        preferences: "SENTINEL_PREF_19B",
        allergies: "SENTINEL_ALLERGY_19B",
        healthDataConsentAt: consentAt,
        healthDataConsentBy: OWNER_B,
        blockedAt: consentAt,
        blockedBy: OWNER_B,
        blockNote: "SENTINEL_BLOCK_19",
      })
      .returning({ id: clients.id });
    ids.cardA = ca!.id;
    ids.cardB = cb!.id;

    const inA = { salonId: ids.salonA, employeeId: ids.empA, serviceId: ids.svcA, clientId: ids.cardA };
    const inB = { salonId: ids.salonB, employeeId: ids.empB, serviceId: ids.svcB, clientId: ids.cardB };
    ids.upcomingA = await insertAppointment({ ...inA, hours: 72, notes: "SENTINEL_STAFF_19" });
    ids.completedA = await insertAppointment({ ...inA, hours: -48, status: "completed", notes: "SENTINEL_STAFF_19" });
    ids.upcomingB = await insertAppointment({ ...inB, hours: 74, notes: "SENTINEL_STAFF_19B" });
    ids.toCancel = await insertAppointment({ ...inA, hours: 76, notes: "SENTINEL_STAFF_19" });

    await db.insert(treatmentHistory).values(
      [ids.upcomingA, ids.completedA].map((appointmentId) => ({
        appointmentId,
        notes: "SENTINEL_TREAT_19",
        recipe: "SENTINEL_RECIPE_19",
        techniques: "SENTINEL_TECH_19",
        materialsJson: [{ name: "SENTINEL_MATERIAL_19" }],
      }))
    );

    const entries = await db
      .insert(waitingList)
      .values([
        { salonId: ids.salonA, clientId: ids.cardA, serviceId: ids.svcA, notifiedAt: new Date() },
        { salonId: ids.salonA, clientId: ids.cardA, serviceId: ids.svcA },
        { salonId: ids.salonB, clientId: ids.cardB, serviceId: ids.svcB },
      ])
      .returning({ id: waitingList.id });
    ids.entryDecline = entries[0]!.id;
    ids.entryDelete = entries[1]!.id;
    ids.entryB = entries[2]!.id;
  });

  afterAll(async () => {
    if (!h) return;
    try {
      for (const id of [ids.salonA, ids.salonB]) if (id) await h.db.delete(salons).where(eq(salons.id, id));
      await h.db.delete(user).where(inArray(user.id, USERS));
    } finally {
      await h.end();
    }
  });

  beforeEach(() => {
    as(CLIENT_SESSION);
    ctl.notify = 0;
  });

  it("kontrola: wartowniki są w bazie (karty, wizyty, historia zabiegu)", async () => {
    const cards = await h!.db
      .select({ notes: clients.notes, preferences: clients.preferences, allergies: clients.allergies, blockNote: clients.blockNote })
      .from(clients)
      .where(inArray(clients.id, [ids.cardA, ids.cardB]));
    expect(JSON.stringify(cards)).toContain("SENTINEL_ALLERGY_19");
    expect(JSON.stringify(cards)).toContain("SENTINEL_BLOCK_19");
    const treatments = await h!.db
      .select({ notes: treatmentHistory.notes })
      .from(treatmentHistory)
      .where(inArray(treatmentHistory.appointmentId, [ids.upcomingA, ids.completedA]));
    expect(treatments).toEqual([{ notes: "SENTINEL_TREAT_19" }, { notes: "SENTINEL_TREAT_19" }]);
  });

  it("1 + 10: GET /api/client/appointments — 200, wizyty z A i B, bez pól karty", async () => {
    const { status, body } = await call(clientAppointments.GET());
    expect(status, JSON.stringify(body)).toBe(200);
    const listed = (body.data as { id: string }[]).map((r) => r.id);
    expect(listed).toEqual(expect.arrayContaining([ids.upcomingA, ids.completedA, ids.upcomingB, ids.toCancel]));
    expectNoCardFields(body);
  });

  it("2: GET /api/client/appointments/[id] — 200, bez treatment, bez notatek personelu", async () => {
    for (const id of [ids.upcomingA, ids.completedA, ids.upcomingB]) {
      const { status, body } = await call(clientAppointment.GET(get(`${BASE}/client/appointments/${id}`), createRouteParams(id)));
      expect(status, JSON.stringify(body)).toBe(200);
      expect(body.data).not.toHaveProperty("treatment");
      expectNoCardFields(body);
    }
  });

  it("3 + 10: GET /api/client/waiting-list — 200, wpisy z A i B, bez pól karty", async () => {
    const { status, body } = await call(clientWaitingList.GET());
    expect(status, JSON.stringify(body)).toBe(200);
    const listed = (body.data as { id: string }[]).map((r) => r.id);
    expect(listed).toEqual(expect.arrayContaining([ids.entryDecline, ids.entryDelete, ids.entryB]));
    expectNoCardFields(body);
  });

  it("6: GET /api/clients/deposit-settings — 200, tylko pola zadatku (A i B)", async () => {
    for (const salonId of [ids.salonA, ids.salonB]) {
      const { status, body } = await call(
        depositSettings.GET(get(`${BASE}/clients/deposit-settings?salonId=${salonId}`))
      );
      expect(status, JSON.stringify(body)).toBe(200);
      expect(Object.keys(body.data as Body).sort()).toEqual(["depositType", "depositValue", "found", "requireDeposit"]);
      expect((body.data as Body).found).toBe(true);
      expectNoCardFields(body);
    }
  });

  it("9: trasy panelu z danymi karty dla konta klientki — 404 bez wartowników", async () => {
    const list = await call(panelAppointments.GET(get(`${BASE}/appointments`)));
    expect(list.status, JSON.stringify(list.body)).toBe(404);
    expectNoCardFields(list.body);
    for (const id of [ids.cardA, ids.cardB]) {
      const card = await call(panelClient.GET(get(`${BASE}/clients/${id}`), createRouteParams(id)));
      expect(card.status, JSON.stringify(card.body)).toBe(404);
      expectNoCardFields(card.body);
    }
  });

  it("9 (kontrola fałszywej zieleni): właściciel A widzi kartę A z wartownikiem alergii", async () => {
    as(OWNER_A_SESSION);
    const { status, body } = await call(panelClient.GET(get(`${BASE}/clients/${ids.cardA}`), createRouteParams(ids.cardA)));
    expect(status, JSON.stringify(body)).toBe(200);
    expect(JSON.stringify(body)).toContain("SENTINEL_ALLERGY_19");
  });

  it("9: bez sesji — 401 w trasach portalu i panelu, bez wartowników", async () => {
    as(null);
    const responses = await Promise.all([
      call(clientAppointments.GET()),
      call(clientAppointment.GET(get(`${BASE}/client/appointments/${ids.upcomingA}`), createRouteParams(ids.upcomingA))),
      call(clientWaitingList.GET()),
      call(depositSettings.GET(get(`${BASE}/clients/deposit-settings?salonId=${ids.salonA}`))),
      call(clientReview.GET(get(`${BASE}/client/appointments/${ids.completedA}/review`), createRouteParams(ids.completedA))),
      call(clientCancel.GET(get(`${BASE}/client/appointments/${ids.upcomingA}/cancel`), createRouteParams(ids.upcomingA))),
      call(panelAppointments.GET(get(`${BASE}/appointments`))),
      call(panelClient.GET(get(`${BASE}/clients/${ids.cardA}`), createRouteParams(ids.cardA))),
    ]);
    for (const { status, body } of responses) {
      expect(status, JSON.stringify(body)).toBe(401);
      expectNoCardFields(body);
    }
  });

  it("4: POST /api/client/waiting-list w A (istniejąca karta) — 201, dokładne pola wpisu, bez nowej karty", async () => {
    const { status, body } = await call(
      clientWaitingList.POST(postJson(`${BASE}/client/waiting-list`, { salonId: ids.salonA, serviceId: ids.svcA }))
    );
    expect(status, JSON.stringify(body)).toBe(201);
    expect(Object.keys(body.data as Body).sort()).toEqual(WAITING_ENTRY_KEYS);
    expectNoCardFields(body);
    const cardsA = await h!.db
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.salonId, ids.salonA), eq(clients.email, CLIENT_EMAIL)));
    expect(cardsA).toEqual([{ id: ids.cardA }]);
  });

  it("4: POST /api/client/waiting-list w B (karta zablokowana) — 403 bez notatki blokady i bez wpisu", async () => {
    const before = await h!.db.select({ id: waitingList.id }).from(waitingList).where(eq(waitingList.salonId, ids.salonB));
    const { status, body } = await call(
      clientWaitingList.POST(postJson(`${BASE}/client/waiting-list`, { salonId: ids.salonB }))
    );
    expect(status, JSON.stringify(body)).toBe(403);
    expect(body.code).toBe("ONLINE_BOOKING_UNAVAILABLE");
    expectNoCardFields(body);
    const after = await h!.db.select({ id: waitingList.id }).from(waitingList).where(eq(waitingList.salonId, ids.salonB));
    expect(after).toHaveLength(before.length);
  });

  it("5: POST /api/client/waiting-list/[id] (odrzucenie) — 200, dokładne pola wpisu", async () => {
    const { status, body } = await call(
      clientWaitingEntry.POST(
        postJson(`${BASE}/client/waiting-list/${ids.entryDecline}`, { accepted: false }),
        createRouteParams(ids.entryDecline)
      )
    );
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.success).toBe(true);
    expect(Object.keys(body.data as Body).sort()).toEqual(WAITING_ENTRY_KEYS);
    expect((body.data as Body).accepted).toBe(false);
    expectNoCardFields(body);
  });

  it("5: DELETE /api/client/waiting-list/[id] — 200, dokładne pola wpisu", async () => {
    const { status, body } = await call(
      clientWaitingEntry.DELETE(
        createMockRequest(`${BASE}/client/waiting-list/${ids.entryDelete}`, { method: "DELETE" }),
        createRouteParams(ids.entryDelete)
      )
    );
    expect(status, JSON.stringify(body)).toBe(200);
    expect(Object.keys(body.data as Body).sort()).toEqual(WAITING_ENTRY_KEYS);
    expect((body.data as Body).id).toBe(ids.entryDelete);
    expectNoCardFields(body);
  });

  it("7: GET/POST /api/client/appointments/[id]/review — 200, dokładne pola opinii", async () => {
    const url = `${BASE}/client/appointments/${ids.completedA}/review`;
    const empty = await call(clientReview.GET(get(url), createRouteParams(ids.completedA)));
    expect(empty.status, JSON.stringify(empty.body)).toBe(200);
    expect(empty.body.data).toBeNull();

    const created = await call(
      clientReview.POST(postJson(url, { rating: 5, comment: "Bardzo dobrze" }), createRouteParams(ids.completedA))
    );
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(Object.keys(created.body.data as Body).sort()).toEqual(REVIEW_KEYS);
    expectNoCardFields(created.body);

    const read = await call(clientReview.GET(get(url), createRouteParams(ids.completedA)));
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(Object.keys(read.body.data as Body).sort()).toEqual(REVIEW_KEYS);
    expect(read.body.data).toMatchObject({ rating: 5, comment: "Bardzo dobrze", status: "pending" });
    expectNoCardFields(read.body);
  });

  it("8: GET/POST /api/client/appointments/[id]/cancel — 200, bez pól karty", async () => {
    const url = `${BASE}/client/appointments/${ids.toCancel}/cancel`;
    const info = await call(clientCancel.GET(get(url), createRouteParams(ids.toCancel)));
    expect(info.status, JSON.stringify(info.body)).toBe(200);
    expectNoCardFields(info.body);

    const cancelled = await call(
      clientCancel.POST(createMockRequest(url, { method: "POST" }), createRouteParams(ids.toCancel))
    );
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect((cancelled.body.data as Body).status).toBe("cancelled");
    expectNoCardFields(cancelled.body);
  });

  it("1 + 2 po zapisach: odczyty portalu nadal bez pól karty", async () => {
    const list = await call(clientAppointments.GET());
    expect(list.status).toBe(200);
    expectNoCardFields(list.body);
    const waiting = await call(clientWaitingList.GET());
    expect(waiting.status).toBe(200);
    expectNoCardFields(waiting.body);
  });
});
