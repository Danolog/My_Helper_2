/**
 * Idempotentny seed salonu demo WYŁĄCZNIE do zrzutów ekranu strony sprzedażowej
 * (tests/marketing/screenshots.spec.ts). Zrzuty robi workflow Marketing Screenshots
 * z gałęzi feat/zrzuty-ci (push na feat/zrzuty-*); poza main, bo strażnik jobów
 * z bazą (#190/#194). Instrukcja: docs/marketing/zrzuty.md.
 *
 * Osobny od scripts/seed-test.ts: dane E2E zostają bez zmian. Tworzy salon
 * „Pracownia Urody Lena” z właścicielką (własne konto), trzema pracownicami,
 * usługami, klientkami i wizytami liczonymi od dnia uruchomienia (Europe/Warsaw):
 * dziś, pozostałe dni bieżącego tygodnia i ostatnie 30 dni (statystyki).
 *
 * Usage: pnpm exec tsx scripts/seed-demo.ts (po pnpm db:seed:test)
 * Requires: POSTGRES_URL — ten sam strażnik bazy co seed-test (./seed-host-guard).
 * Optional: DEMO_PASSWORD — hasło konta demo (domyślne tylko testowe).
 *
 * Ponowne uruchomienie nadpisuje wiersze o stałych id, a wizyty i opinie salonu
 * demo usuwa i wstawia od nowa (daty zależą od dnia uruchomienia).
 */

import { and, eq, notInArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { hashPassword } from "better-auth/crypto";
import {
  user,
  account,
  verification,
  salons,
  employees,
  services,
  serviceCategories,
  clients,
  employeeServices,
  workSchedules,
  appointments,
  reviews,
  salonSubscriptions,
} from "../src/lib/schema";
import {
  checkSeedClientOptions,
  checkSeedServerIdentity,
  checkSeedTarget,
  SEED_SERVER_PROBE_SQL,
} from "./seed-host-guard";
import { seedPlans } from "./seed-plans";
import { TEST_PHONE_NUMBERS } from "../src/lib/test-phone";
import { DEMO_OWNER_EMAIL, DEMO_SALON_ID, DEMO_SALON_NAME, demoOwnerPassword } from "./seed-demo-constants";

const LOG = "[seed-demo]";

const connectionString = process.env.POSTGRES_URL;
const target = checkSeedTarget(connectionString, { VERCEL_ENV: process.env.VERCEL_ENV });
if (!target.ok || !connectionString) {
  console.error(`${LOG} Odmowa: ${target.ok ? "POSTGRES_URL jest wymagany" : target.reason}`);
  process.exit(1);
}

// Jak w seed-test: hosty wyliczone przez sam klient postgres.js, przed pierwszym zapytaniem.
const sql = postgres(connectionString);
const clientTarget = checkSeedClientOptions(sql.options);
if (!clientTarget.ok) {
  console.error(`${LOG} Odmowa: ${clientTarget.reason}`);
  void sql.end({ timeout: 0 }).finally(() => process.exit(1));
} else {
  console.log(`${LOG} Host docelowy: ${clientTarget.hosts.join(", ")}`);
}
const db = drizzle(sql);

// ---------------------------------------------------------------------------
// Stałe identyfikatory (idempotencja). Prefiks d… odróżnia dane demo od seed-test.
// ---------------------------------------------------------------------------

/** Rodzaj wiersza → dwie cyfry szesnastkowe w ostatnim członie UUID. */
const ID_KIND = {
  employee: 0x01,
  category: 0x02,
  service: 0x03,
  employeeService: 0x04,
  schedule: 0x05,
  client: 0x06,
  appointment: 0x07,
  review: 0x08,
  subscription: 0x09,
} as const;

function demoId(kind: number, n: number): string {
  return `00000000-0000-4000-8000-d${kind.toString(16).padStart(2, "0")}${n.toString(16).padStart(9, "0")}`;
}

const OWNER_USER_ID = "demo-owner-user-id-00001";
const OWNER_ACCOUNT_ID = "demo-owner-account-00001";
const OWNER_VERIFICATION_ID = "demo-owner-email-verify-001";
const OWNER_NAME = "Lena Wiśniewska";
const SALON_SLUG = "pracownia-urody-lena";
const SUBSCRIPTION_ID = demoId(ID_KIND.subscription, 1);

const TIME_ZONE = "Europe/Warsaw";
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;

// Grafik: poniedziałek–sobota (dayOfWeek 1–6; 0 = niedziela), 9:00–18:00.
const WORK_DAYS = [1, 2, 3, 4, 5, 6] as const;
const OPENING_MINUTES = 9 * 60;
const CLOSING_MINUTES = 18 * 60;
const GAP_BETWEEN_VISITS_MINUTES = [15, 30] as const;

// Liczby wizyt (por. zadanie 3.8): dziś, każdy inny dzień tygodnia, ostatnie 30 dni.
const TODAY_VISITS = 10;
const OTHER_WEEK_DAY_VISITS = 3;
const PAST_COMPLETED_VISITS = 40;
const PAST_WINDOW_DAYS = 30;
// Wizyty dziś zaczynające się przed tą godziną są „zakończone rano”.
const MORNING_END_MINUTES = 11 * 60;

// ---------------------------------------------------------------------------
// Dane salonu (fikcyjne). Telefony z puli TEST_PHONE_NUMBERS (src/lib/test-phone.ts):
// `sendSms` blokuje je przed dostawcą, a numer +48 000 … nie należy do abonenta.
// Pula ma mniej numerów niż klientek, więc numery się powtarzają (pole bez UNIQUE).
// ---------------------------------------------------------------------------

// 704 — „telefon salonu w seedach” (opis listy w test-phone.ts).
const SALON_PHONE = TEST_PHONE_NUMBERS[4] ?? "";
// Klientki: 701–703 i 705 (bez 700 — formularze E2E — i bez 704 — salon).
const CLIENT_PHONES = TEST_PHONE_NUMBERS.filter((n) => n !== SALON_PHONE && n !== TEST_PHONE_NUMBERS[0]);

function clientPhone(index: number): string {
  const phone = CLIENT_PHONES[index % CLIENT_PHONES.length];
  if (!phone) throw new Error(`${LOG} Pusta pula TEST_PHONE_NUMBERS`);
  return phone;
}

/** E.164 "+48000600701" → "+48 000 600 701", jak numery wpisywane w panelu. */
function displayPhone(e164: string): string {
  return e164.replace(/^\+48(\d{3})(\d{3})(\d{3})$/, "+48 $1 $2 $3");
}

type CategoryKey = "hair" | "nails" | "beauty";

const CATEGORIES: { key: CategoryKey; name: string }[] = [
  { key: "hair", name: "Fryzjerstwo" },
  { key: "nails", name: "Paznokcie" },
  { key: "beauty", name: "Kosmetyka" },
];

// basePrice w złotych (numeric(10,2) w schemacie), baseDuration w minutach.
const SERVICES: { category: CategoryKey; name: string; basePrice: string; baseDuration: number }[] = [
  { category: "hair", name: "Strzyżenie damskie", basePrice: "90", baseDuration: 60 },
  { category: "hair", name: "Koloryzacja całościowa", basePrice: "220", baseDuration: 120 },
  { category: "hair", name: "Modelowanie i układanie", basePrice: "70", baseDuration: 45 },
  { category: "hair", name: "Balayage", basePrice: "380", baseDuration: 150 },
  { category: "nails", name: "Manicure hybrydowy", basePrice: "110", baseDuration: 60 },
  { category: "nails", name: "Pedicure klasyczny", basePrice: "130", baseDuration: 60 },
  { category: "nails", name: "Przedłużanie paznokci żelem", basePrice: "180", baseDuration: 90 },
  { category: "beauty", name: "Oczyszczanie wodorowe twarzy", basePrice: "190", baseDuration: 60 },
  { category: "beauty", name: "Henna brwi i rzęs", basePrice: "60", baseDuration: 30 },
  { category: "beauty", name: "Lifting rzęs", basePrice: "150", baseDuration: 60 },
];

// Każda pracownica obsługuje jedną kategorię; pierwsza to właścicielka (konto Better Auth).
const EMPLOYEES: { firstName: string; lastName: string; color: string; role: string; category: CategoryKey; isOwner: boolean }[] = [
  { firstName: "Lena", lastName: "Wiśniewska", color: "#c2410c", role: "owner", category: "hair", isOwner: true },
  { firstName: "Zofia", lastName: "Żurawska", color: "#0f766e", role: "employee", category: "nails", isOwner: false },
  { firstName: "Małgorzata", lastName: "Kołodziej", color: "#7c3aed", role: "employee", category: "beauty", isOwner: false },
];

const CLIENTS: { firstName: string; lastName: string }[] = [
  { firstName: "Agnieszka", lastName: "Dąbrowska" },
  { firstName: "Katarzyna", lastName: "Wójcik" },
  { firstName: "Magdalena", lastName: "Kamińska" },
  { firstName: "Joanna", lastName: "Zielińska" },
  { firstName: "Barbara", lastName: "Szymańska" },
  { firstName: "Ewa", lastName: "Woźniak" },
  { firstName: "Małgorzata", lastName: "Kozłowska" },
  { firstName: "Aleksandra", lastName: "Jankowska" },
  { firstName: "Monika", lastName: "Mazur" },
  { firstName: "Dorota", lastName: "Krawczyk" },
  { firstName: "Natalia", lastName: "Piotrowska" },
  { firstName: "Paulina", lastName: "Grabowska" },
  { firstName: "Weronika", lastName: "Pawłowska" },
  { firstName: "Justyna", lastName: "Michalska" },
  { firstName: "Iwona", lastName: "Król" },
  { firstName: "Łucja", lastName: "Wieczorek" },
  { firstName: "Halina", lastName: "Jabłońska" },
  { firstName: "Żaneta", lastName: "Nowakowska" },
];

const REVIEW_COMMENTS: { rating: number; comment: string }[] = [
  { rating: 5, comment: "Pani Lena wie, czego chcę, zanim to powiem. Kolor wyszedł piękny, wrócę na pewno." },
  { rating: 5, comment: "Hybryda trzyma się trzeci tydzień bez odprysku. Miła atmosfera i punktualnie." },
  { rating: 4, comment: "Bardzo przyjemny zabieg, skóra jak nowa. Polecam rezerwację online — szybko i wygodnie." },
];

const PAYMENT_METHODS = ["card", "blik", "cash"] as const;

// ---------------------------------------------------------------------------
// Daty w strefie salonu. Kolumny timestamp przechowują chwilę w UTC (jak trasy
// aplikacji), więc godzinę ścienną Warszawy przeliczamy z uwzględnieniem DST.
// ---------------------------------------------------------------------------

/** Dzień kalendarzowy bez strefy; arytmetyka na Date.UTC jest wolna od DST. */
type CalendarDay = { year: number; month: number; day: number };

function warsawToday(now: Date): CalendarDay {
  const [year, month, day] = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE })
    .format(now)
    .split("-")
    .map(Number);
  if (!year || !month || !day) throw new Error(`${LOG} Nie udało się ustalić daty w ${TIME_ZONE}`);
  return { year, month, day };
}

function addDays(d: CalendarDay, days: number): CalendarDay {
  const shifted = new Date(Date.UTC(d.year, d.month - 1, d.day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

/** 0 = niedziela … 6 = sobota (jak workSchedules.dayOfWeek). */
function dayOfWeek(d: CalendarDay): number {
  return new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
}

function sameDay(a: CalendarDay, b: CalendarDay): boolean {
  return a.year === b.year && a.month === b.month && a.day === b.day;
}

/** Przesunięcie Warszawy względem UTC w minutach w danej chwili (+60 zimą, +120 latem). */
function warsawOffsetMinutes(instant: Date): number {
  const label =
    new Intl.DateTimeFormat("en-US", { timeZone: TIME_ZONE, timeZoneName: "longOffset" })
      .formatToParts(instant)
      .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(label);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "-" ? -minutes : minutes;
}

/** Godzina ścienna w Warszawie → chwila UTC. Godziny pracy (9–18) omijają zmianę czasu w nocy. */
function warsawWallTime(d: CalendarDay, minutesFromMidnight: number): Date {
  const asIfUtc = Date.UTC(d.year, d.month - 1, d.day, 0, minutesFromMidnight);
  return new Date(asIfUtc - warsawOffsetMinutes(new Date(asIfUtc)) * 60_000);
}

// ---------------------------------------------------------------------------
// Plan wizyt: ile wizyt w który dzień i z jakim statusem.
// ---------------------------------------------------------------------------

type AppointmentStatus = "scheduled" | "confirmed" | "completed";
type DayPlan = { day: CalendarDay; count: number; statusFor: (startMinutes: number, index: number) => AppointmentStatus };

const upcomingStatus = (index: number): AppointmentStatus => (index % 2 === 0 ? "confirmed" : "scheduled");

function buildDayPlans(today: CalendarDay): DayPlan[] {
  const plans: DayPlan[] = [];
  // Poniedziałek bieżącego tygodnia (tydzień pn–nd, jak w polskim kalendarzu).
  const monday = addDays(today, -((dayOfWeek(today) + 6) % 7));

  // Ostatnie 30 dni sprzed bieżącego tygodnia, bez niedziel: same zakończone wizyty.
  const pastDays: CalendarDay[] = [];
  for (let offset = PAST_WINDOW_DAYS; offset >= 1; offset--) {
    const day = addDays(today, -offset);
    const beforeThisWeek = Date.UTC(day.year, day.month - 1, day.day) < Date.UTC(monday.year, monday.month - 1, monday.day);
    if (beforeThisWeek && dayOfWeek(day) !== 0) pastDays.push(day);
  }
  const perDay = Math.floor(PAST_COMPLETED_VISITS / pastDays.length);
  const remainder = PAST_COMPLETED_VISITS % pastDays.length;
  pastDays.forEach((day, i) => {
    plans.push({ day, count: perDay + (i < remainder ? 1 : 0), statusFor: () => "completed" });
  });

  // Bieżący tydzień pn–sb: dziś pełny dzień, pozostałe dni po kilka wizyt.
  for (let i = 0; i < WORK_DAYS.length; i++) {
    const day = addDays(monday, i);
    if (sameDay(day, today)) continue;
    const isPast = Date.UTC(day.year, day.month - 1, day.day) < Date.UTC(today.year, today.month - 1, today.day);
    plans.push({
      day,
      count: OTHER_WEEK_DAY_VISITS,
      statusFor: (_start, index) => (isPast ? "completed" : upcomingStatus(index)),
    });
  }

  plans.push({
    day: today,
    count: TODAY_VISITS,
    statusFor: (start, index) => (start < MORNING_END_MINUTES ? "completed" : upcomingStatus(index)),
  });

  return plans;
}

type PlannedAppointment = {
  id: string;
  employeeIndex: number;
  serviceIndex: number;
  clientIndex: number;
  startTime: Date;
  endTime: Date;
  status: AppointmentStatus;
  paidAmount: string | null;
  paymentMethod: (typeof PAYMENT_METHODS)[number] | null;
};

/**
 * Rozkłada wizyty dnia po pracownicach na zmianę; każda pracownica ma własny
 * kursor czasu, więc jej wizyty nie nachodzą na siebie (EXCLUDE appointments_no_overlap).
 * Wybór usługi i klientki jest deterministyczny (kolejny numer wizyty), bez losowania.
 */
function planAppointments(dayPlans: DayPlan[]): PlannedAppointment[] {
  const servicesByEmployee = EMPLOYEES.map((emp) =>
    SERVICES.map((svc, index) => ({ svc, index })).filter(({ svc }) => svc.category === emp.category),
  );
  const planned: PlannedAppointment[] = [];
  let sequence = 0;

  for (const plan of dayPlans) {
    // Przesunięcie startu o 30 min na pracownicę: kalendarz nie wygląda jak tabelka.
    const cursors = EMPLOYEES.map((_, i) => OPENING_MINUTES + i * 30);
    for (let i = 0; i < plan.count; i++) {
      const employeeIndex = i % EMPLOYEES.length;
      const options = servicesByEmployee[employeeIndex] ?? [];
      const choice = options[(sequence + i) % options.length];
      const start = cursors[employeeIndex];
      if (!choice || start === undefined) continue;
      const end = start + choice.svc.baseDuration;
      if (end > CLOSING_MINUTES) continue; // dzień pracownicy pełny — pomijamy, bez nadgodzin
      cursors[employeeIndex] = end + GAP_BETWEEN_VISITS_MINUTES[sequence % GAP_BETWEEN_VISITS_MINUTES.length]!;

      const status = plan.statusFor(start, i);
      const completed = status === "completed";
      sequence++;
      planned.push({
        id: demoId(ID_KIND.appointment, sequence),
        employeeIndex,
        serviceIndex: choice.index,
        clientIndex: (sequence * 7) % CLIENTS.length,
        startTime: warsawWallTime(plan.day, start),
        endTime: warsawWallTime(plan.day, end),
        status,
        paidAmount: completed ? choice.svc.basePrice : null,
        paymentMethod: completed ? PAYMENT_METHODS[sequence % PAYMENT_METHODS.length]! : null,
      });
    }
  }
  return planned;
}

// ---------------------------------------------------------------------------

async function seedOwner() {
  const passwordHash = await hashPassword(demoOwnerPassword());

  await db
    .insert(user)
    .values({ id: OWNER_USER_ID, name: OWNER_NAME, email: DEMO_OWNER_EMAIL, emailVerified: true, role: "owner" })
    .onConflictDoUpdate({
      target: user.id,
      set: { name: OWNER_NAME, email: DEMO_OWNER_EMAIL, emailVerified: true, role: "owner" },
    });

  await db
    .insert(account)
    .values({
      id: OWNER_ACCOUNT_ID,
      accountId: OWNER_USER_ID,
      providerId: "credential",
      userId: OWNER_USER_ID,
      password: passwordHash,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({ target: account.id, set: { password: passwordHash, updatedAt: new Date() } });

  await db
    .insert(verification)
    .values({
      id: OWNER_VERIFICATION_ID,
      identifier: DEMO_OWNER_EMAIL,
      value: "email-verified",
      expiresAt: new Date(Date.now() + ONE_YEAR_MS),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({ target: verification.id, set: { identifier: DEMO_OWNER_EMAIL, updatedAt: new Date() } });
}

async function seedSalon() {
  // settingsJson bez nadpisanych modułów: zrzuty pokazują domyślny wygląd nowego salonu.
  const row = {
    name: DEMO_SALON_NAME,
    phone: displayPhone(SALON_PHONE),
    email: "kontakt@pracownia-lena.example.com",
    // Adres jawnie fikcyjny: zrzuty trafiają na publiczną stronę, a prawdziwa
    // ulica z kodem pocztowym mogłaby wskazać istniejący lokal.
    address: "ul. Przykładowa 1, 00-000 Miasto",
    industryType: "beauty_salon",
    ownerId: OWNER_USER_ID,
    slug: SALON_SLUG,
  };
  await db
    .insert(salons)
    .values({ id: DEMO_SALON_ID, ...row })
    .onConflictDoUpdate({ target: salons.id, set: row });
}

async function seedTeamAndServices() {
  const categoryIds = new Map<CategoryKey, string>();
  for (const [i, cat] of CATEGORIES.entries()) {
    const id = demoId(ID_KIND.category, i + 1);
    categoryIds.set(cat.key, id);
    await db
      .insert(serviceCategories)
      .values({ id, salonId: DEMO_SALON_ID, name: cat.name, sortOrder: i })
      .onConflictDoUpdate({ target: serviceCategories.id, set: { salonId: DEMO_SALON_ID, name: cat.name, sortOrder: i } });
  }

  for (const [i, svc] of SERVICES.entries()) {
    const row = {
      salonId: DEMO_SALON_ID,
      categoryId: categoryIds.get(svc.category) ?? null,
      name: svc.name,
      basePrice: svc.basePrice,
      baseDuration: svc.baseDuration,
      isActive: true,
    };
    await db
      .insert(services)
      .values({ id: demoId(ID_KIND.service, i + 1), ...row })
      .onConflictDoUpdate({ target: services.id, set: row });
  }

  let employeeServiceNo = 0;
  for (const [e, emp] of EMPLOYEES.entries()) {
    const employeeId = demoId(ID_KIND.employee, e + 1);
    const row = {
      salonId: DEMO_SALON_ID,
      firstName: emp.firstName,
      lastName: emp.lastName,
      color: emp.color,
      role: emp.role,
      isActive: true,
      userId: emp.isOwner ? OWNER_USER_ID : null,
    };
    await db
      .insert(employees)
      .values({ id: employeeId, ...row })
      .onConflictDoUpdate({ target: employees.id, set: row });

    for (const [s, svc] of SERVICES.entries()) {
      if (svc.category !== emp.category) continue;
      employeeServiceNo++;
      const link = { employeeId, serviceId: demoId(ID_KIND.service, s + 1) };
      await db
        .insert(employeeServices)
        .values({ id: demoId(ID_KIND.employeeService, employeeServiceNo), ...link })
        .onConflictDoUpdate({ target: employeeServices.id, set: link });
    }

    for (const day of WORK_DAYS) {
      const schedule = { employeeId, dayOfWeek: day, startTime: "09:00", endTime: "18:00" };
      await db
        .insert(workSchedules)
        .values({ id: demoId(ID_KIND.schedule, (e + 1) * 10 + day), ...schedule })
        .onConflictDoUpdate({ target: workSchedules.id, set: schedule });
    }
  }
}

async function seedClients() {
  for (const [i, c] of CLIENTS.entries()) {
    const row = {
      salonId: DEMO_SALON_ID,
      firstName: c.firstName,
      lastName: c.lastName,
      phone: displayPhone(clientPhone(i)),
    };
    await db
      .insert(clients)
      .values({ id: demoId(ID_KIND.client, i + 1), ...row })
      .onConflictDoUpdate({ target: clients.id, set: row });
  }
}

async function seedAppointmentsAndReviews(planned: PlannedAppointment[]) {
  // Ostatnie zakończone wizyty sprzed dziś dostają opinie (wizytówka salonu).
  const todayStart = warsawWallTime(warsawToday(new Date()), 0);
  const reviewed = planned
    .filter((a) => a.status === "completed" && a.startTime < todayStart)
    .slice(-REVIEW_COMMENTS.length);

  // Wizyty zależą od dnia uruchomienia: przy ponownym seedzie stare terminy usuwamy
  // w tej samej transakcji, zamiast nadpisywać je po id (pośrednie stany łamałyby EXCLUDE).
  await db.transaction(async (tx) => {
    await tx.delete(reviews).where(eq(reviews.salonId, DEMO_SALON_ID));
    await tx.delete(appointments).where(eq(appointments.salonId, DEMO_SALON_ID));

    await tx.insert(appointments).values(
      planned.map((a) => ({
        id: a.id,
        salonId: DEMO_SALON_ID,
        clientId: demoId(ID_KIND.client, a.clientIndex + 1),
        employeeId: demoId(ID_KIND.employee, a.employeeIndex + 1),
        serviceId: demoId(ID_KIND.service, a.serviceIndex + 1),
        startTime: a.startTime,
        endTime: a.endTime,
        status: a.status,
        paidAmount: a.paidAmount,
        paymentMethod: a.paymentMethod,
      })),
    );

    if (reviewed.length > 0) {
      await tx.insert(reviews).values(
        reviewed.map((a, i) => ({
          id: demoId(ID_KIND.review, i + 1),
          salonId: DEMO_SALON_ID,
          clientId: demoId(ID_KIND.client, a.clientIndex + 1),
          employeeId: demoId(ID_KIND.employee, a.employeeIndex + 1),
          appointmentId: a.id,
          rating: REVIEW_COMMENTS[i]?.rating ?? 5,
          comment: REVIEW_COMMENTS[i]?.comment ?? null,
          status: "approved",
          createdAt: a.endTime,
        })),
      );
    }
  });

  return reviewed.length;
}

async function seedSubscription() {
  // Plany z seedPlans (idempotentnie po slug) — seed demo nie zakłada kolejności z seed-test.
  await seedPlans(db);
  const [basicPlan] = await sql<{ id: string }[]>`select id from subscription_plans where slug = 'basic' limit 1`;
  if (!basicPlan) throw new Error(`${LOG} Brak planu basic po seedPlans`);

  const row = {
    salonId: DEMO_SALON_ID,
    planId: basicPlan.id,
    stripeSubscriptionId: null,
    stripeCustomerId: null,
    status: "active",
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    canceledAt: null,
    scheduledPlanId: null,
    scheduledChangeAt: null,
  };
  // Jeden bieżący wiersz na salon (indeks częściowy): najpierw usuwamy inne wiersze salonu demo.
  await db.transaction(async (tx) => {
    await tx
      .delete(salonSubscriptions)
      .where(and(eq(salonSubscriptions.salonId, DEMO_SALON_ID), notInArray(salonSubscriptions.id, [SUBSCRIPTION_ID])));
    await tx
      .insert(salonSubscriptions)
      .values({ id: SUBSCRIPTION_ID, ...row })
      .onConflictDoUpdate({ target: salonSubscriptions.id, set: row });
  });
}

async function seed() {
  // Etap 3 strażnika, przed pierwszym zapisem (jak w seed-test).
  const [identity] = await sql.unsafe(SEED_SERVER_PROBE_SQL);
  const server = checkSeedServerIdentity(identity);
  if (!server.ok) {
    console.error(`${LOG} Odmowa: ${server.reason}`);
    await sql.end({ timeout: 0 });
    process.exit(1);
  }
  console.log(`${LOG} Baza docelowa: ${server.database}`);

  await seedOwner();
  await seedSalon();
  await seedTeamAndServices();
  await seedClients();
  await seedSubscription();

  const planned = planAppointments(buildDayPlans(warsawToday(new Date())));
  const reviewCount = await seedAppointmentsAndReviews(planned);

  const byStatus = planned.reduce<Record<string, number>>((acc, a) => {
    acc[a.status] = (acc[a.status] ?? 0) + 1;
    return acc;
  }, {});
  console.log(
    `${LOG} Salon demo: ${EMPLOYEES.length} pracownice, ${SERVICES.length} usług, ${CLIENTS.length} klientek, ` +
      `wizyty ${planned.length} (${JSON.stringify(byStatus)}), opinie ${reviewCount}, subskrypcja active`,
  );
  await sql.end();
}

if (clientTarget.ok) {
  seed().catch((err) => {
    console.error(`${LOG} Seed failed:`, err);
    process.exit(1);
  });
}
