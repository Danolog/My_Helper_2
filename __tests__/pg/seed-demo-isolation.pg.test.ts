/**
 * Seed salonu demo (`writeDemoSalon` z danymi `buildDemoSalonData`) na PRAWDZIWYM Postgresie.
 *
 * Kontrakt: zapis dotyka wyłącznie wierszy salonu `DEMO_SALON_ID` i konta właścicielki demo.
 * Odcisk (liczba wierszy + skrót treści) wszystkich innych wierszy KAŻDEJ tabeli schematu
 * (`fingerprintOtherRows` z scripts/seed-demo-prod-guard.ts — ten sam, którego używa Job
 * produkcyjny) jest identyczny przed i po dwóch zapisach z różnych dni.
 * Ścieżka produkcyjna (`runIsolatedDemoWrite`): zgoda dla czystego zapisu (inwentarz bazy =
 * zakresy odcisku), odmowa i ROLLBACK przy tabeli spoza listy, przy wyzwalaczu użytkownika,
 * przy cudzym właścicielu salonu demo, przy koncie demo z innym salonem i przy zapisie,
 * który zmienia cudzy wiersz.
 * Przy okazji: ponowny zapis jest idempotentny, a wiersze zależne od wizyt demo
 * (materiały, zadatki) nie blokują usunięcia wizyt — kaskada (recenzja #589, L4).
 *
 * Dane: salon kontrolny `it-t3-demo-…` (prefiks z notatki sprzątania w pg-harness.ts)
 * obok salonów z seed-test. `afterAll` usuwa salon kontrolny, a salon i konto demo tylko
 * wtedy, gdy nie istniały przed testem.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=postgresql://…@localhost:5432/pos_dev pnpm test:pg`.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  account,
  appointmentMaterials,
  appointments,
  clients,
  depositPayments,
  depositStatusEvents,
  employees,
  invoices,
  loyaltyPoints,
  notifications,
  products,
  promotions,
  reviews,
  salonSubscriptions,
  salons,
  subscriptionPlans,
  user,
  verification,
  waitingList,
} from "@/lib/schema";
import {
  DEMO_OWNER_USER_ID,
  DEMO_OWNER_VERIFICATION_ID,
  DEMO_SALON_ID,
} from "../../scripts/seed-demo-constants";
import { buildDemoSalonData } from "../../scripts/seed-demo-data";
import { fingerprintOtherRows, runIsolatedDemoWrite } from "../../scripts/seed-demo-prod-guard";
import { writeDemoSalon, writeDemoSalonInTx } from "../../scripts/seed-demo-write";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

const RUN = randomUUID().slice(0, 8);
const CONTROL_USER = `it-t3-demo-${RUN}`;
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_REF = new Date("2026-12-02T11:30:00Z");
// Hasło nie jest tu sprawdzane; seed zapisuje gotowy skrót, więc wystarczy dowolny napis.
const OWNER = { passwordHash: "it-t3-demo-not-a-real-hash" };

/** Odcisk wierszy spoza demo w każdej tabeli schematu (ten sam co w Jobie produkcyjnym). */
function fingerprint() {
  return fingerprintOtherRows(h!.db);
}

async function demoCount(table: typeof clients | typeof appointments | typeof reviews | typeof products | typeof promotions | typeof employees) {
  const rows = await h!.db.select({ id: table.id }).from(table).where(eq(table.salonId, DEMO_SALON_ID));
  return rows.length;
}

let demoExistedBefore = false;
let controlSalonId = "";
let before: Awaited<ReturnType<typeof fingerprint>> = {};

beforeAll(async () => {
  if (!h) return;
  const existing = await h.db.select({ id: salons.id }).from(salons).where(eq(salons.id, DEMO_SALON_ID));
  demoExistedBefore = existing.length > 0;

  // Salon kontrolny z klientką, pracownicą i wizytą — „inny salon z danymi” niezależnie od seeda CI.
  await h.db.insert(user).values({ id: CONTROL_USER, name: "IT T3 demo", email: `${CONTROL_USER}@example.invalid` });
  const [salon] = await h.db.insert(salons).values({ name: `IT T3 demo ${RUN}`, ownerId: CONTROL_USER }).returning();
  controlSalonId = salon!.id;
  const [emp] = await h.db.insert(employees).values({ salonId: salon!.id, firstName: "IT", lastName: "Kontrolna" }).returning();
  const [client] = await h.db
    .insert(clients)
    // Numer z puli testowej (706 — wolne dla seed-test i E2E w src/lib/test-phone.ts), jak każdy
    // telefon w testach: SMS na niego nie wychodzi, a salon demo używa 710 i 720–899.
    .values({ salonId: salon!.id, firstName: "IT", lastName: "Kontrolna", phone: "+48000600706" })
    .returning();
  const start = new Date(Date.UTC(2099, 0, 5, 9));
  const [appt] = await h.db.insert(appointments).values({
    salonId: salon!.id,
    employeeId: emp!.id,
    clientId: client!.id,
    startTime: start,
    endTime: new Date(start.getTime() + 3_600_000),
    status: "scheduled",
  }).returning();
  // Wiersze salonu kontrolnego w tabelach wskazanych w recenzji: lista oczekujących, powiadomienia,
  // punkty lojalnościowe, faktury, historia zadatku — ich odcisk też musi zostać bez zmian.
  await h.db.insert(waitingList).values({ salonId: salon!.id, clientId: client!.id, preferredDate: start });
  await h.db.insert(notifications).values({ salonId: salon!.id, clientId: client!.id, type: "sms", message: "IT T3 demo" });
  await h.db.insert(loyaltyPoints).values({ salonId: salon!.id, clientId: client!.id, points: 10 });
  await h.db.insert(invoices).values({
    salonId: salon!.id,
    appointmentId: appt!.id,
    clientId: client!.id,
    invoiceNumber: `IT-T3-${RUN}`,
    type: "paragon",
    amount: "100.00",
  });
  await h.db.insert(depositStatusEvents).values({
    salonId: salon!.id,
    appointmentId: appt!.id,
    depositPaid: true,
    previousDepositPaid: false,
    source: "stripe_confirmation",
  });

  before = await fingerprint();
});

afterAll(async () => {
  if (!h) return;
  try {
    await h.db.delete(salons).where(eq(salons.ownerId, CONTROL_USER));
    await h.db.delete(user).where(eq(user.id, CONTROL_USER));
    if (!demoExistedBefore) {
      await h.db.delete(salons).where(eq(salons.id, DEMO_SALON_ID));
      await h.db.delete(account).where(eq(account.userId, DEMO_OWNER_USER_ID));
      await h.db.delete(verification).where(eq(verification.id, DEMO_OWNER_VERIFICATION_ID));
      await h.db.delete(user).where(eq(user.id, DEMO_OWNER_USER_ID));
    }
  } finally {
    await h.end();
  }
});

describe.skipIf(!h)("seed demo (pg): nie zmienia innych salonów", () => {
  it("dwa zapisy z różnych dni + powtórka: demo kompletne, wiersze zależne nie blokują, inne salony bez zmian", async () => {
    const first = buildDemoSalonData(FIRST_REF);
    await writeDemoSalon(h!.db, first, OWNER);

    expect(await demoCount(clients)).toBe(first.clients.length);
    expect(await demoCount(employees)).toBe(first.employees.length);
    expect(await demoCount(appointments)).toBe(first.appointments.length);
    expect(await demoCount(reviews)).toBe(first.reviews.length);
    expect(await demoCount(products)).toBe(first.products.length);
    expect(await demoCount(promotions)).toBe(first.promotions.length);

    // L4 (#589): wiersze zależne od wizyty demo — materiały i zadatek — nie mogą zatrzymać
    // ponownego zapisu (FK do appointments mają kaskadę albo SET NULL).
    const completed = first.appointments.find((a) => a.status === "completed")!;
    await h!.db
      .insert(appointmentMaterials)
      .values({ appointmentId: completed.id, productId: first.products[0]!.id, quantityUsed: "1" });
    await h!.db
      .insert(depositPayments)
      .values({ appointmentId: completed.id, salonId: DEMO_SALON_ID, amount: "50.00", paymentMethod: "stripe" });

    // Odświeżenie następnego dnia: inne terminy, te same stałe id katalogu i klientek.
    const second = buildDemoSalonData(new Date(FIRST_REF.getTime() + DAY_MS));
    await writeDemoSalon(h!.db, second, OWNER);
    await writeDemoSalon(h!.db, second, OWNER); // idempotencja

    expect(await demoCount(clients)).toBe(second.clients.length);
    expect(await demoCount(appointments)).toBe(second.appointments.length);
    expect(await demoCount(reviews)).toBe(second.reviews.length);
    const leftovers = await h!.db
      .select({ id: appointmentMaterials.id })
      .from(appointmentMaterials)
      .where(eq(appointmentMaterials.appointmentId, completed.id));
    expect(leftovers).toEqual([]);

    // Pro active bez Stripe, jeden bieżący wiersz.
    const subs = await h!.db
      .select({ status: salonSubscriptions.status, slug: subscriptionPlans.slug, stripe: salonSubscriptions.stripeSubscriptionId })
      .from(salonSubscriptions)
      .innerJoin(subscriptionPlans, eq(subscriptionPlans.id, salonSubscriptions.planId))
      .where(and(eq(salonSubscriptions.salonId, DEMO_SALON_ID), inArray(salonSubscriptions.status, ["active", "trialing"])));
    expect(subs).toEqual([{ status: "active", slug: "pro", stripe: null }]);

    // Klientki bez e-maili.
    const withEmail = (await h!.db.select({ email: clients.email }).from(clients).where(eq(clients.salonId, DEMO_SALON_ID))).filter(
      (c) => c.email !== null,
    );
    expect(withEmail).toEqual([]);

    expect(await fingerprint()).toEqual(before);
  });

  it("kolizja stałego id z wierszem innego salonu: zapis odmawia, wiersz zostaje w swoim salonie", async () => {
    // Klientka salonu kontrolnego o id, którego seed demo jeszcze nie używa; potem dane demo
    // z dodatkową klientką o tym samym id. Bez setWhere upsert przeniósłby ją do demo.
    const collidingId = randomUUID();
    await h!.db
      .insert(clients)
      .values({ id: collidingId, salonId: controlSalonId, firstName: "IT", lastName: "Kolizja", phone: "+48000600707" });
    const beforeCollision = await fingerprint();

    const data = buildDemoSalonData(FIRST_REF);
    const template = data.clients[0]!;
    const tampered = {
      ...data,
      clients: [...data.clients, { ...template, row: { ...template.row, id: collidingId, phone: "+48 000 600 899" } }],
    };
    await expect(writeDemoSalon(h!.db, tampered, OWNER)).rejects.toThrow(/należy do innego salonu/);

    const [row] = await h!.db.select({ salonId: clients.salonId, lastName: clients.lastName }).from(clients).where(eq(clients.id, collidingId));
    expect(row).toEqual({ salonId: controlSalonId, lastName: "Kolizja" });
    // Rollback całej transakcji: inne salony bez zmian, a demo nie zostało w stanie pośrednim.
    expect(await fingerprint()).toEqual(beforeCollision);
    expect(await demoCount(clients)).toBe(data.clients.length);
  });
  it("ścieżka produkcyjna (runIsolatedDemoWrite): czysty zapis przechodzi, inne salony bez zmian", async () => {
    const beforeRun = await fingerprint();
    const data = buildDemoSalonData(FIRST_REF);
    const { result, checkedTables, fingerprintMs } = await runIsolatedDemoWrite(h!.db, (tx) => writeDemoSalonInTx(tx, data, OWNER));
    expect(result.appointments).toBe(data.appointments.length);
    expect(checkedTables).toBe(Object.keys(beforeRun).length);
    expect(fingerprintMs).toBeGreaterThanOrEqual(0);
    expect(await fingerprint()).toEqual(beforeRun);
  });

  it("tabela spoza listy kontroli: odmowa z nazwą przed zapisem, baza bez zmian", async () => {
    const probe = `it_t3_extra_probe_${RUN}`;
    await h!.observer.unsafe(`CREATE TABLE public.${probe} (id int)`);
    try {
      const beforeRun = await fingerprint();
      const write = vi.fn(async () => 0);
      await expect(runIsolatedDemoWrite(h!.db, write)).rejects.toThrow(`tabele spoza kontroli odcisku: public.${probe}`);
      expect(write).not.toHaveBeenCalled();
      expect(await fingerprint()).toEqual(beforeRun);
    } finally {
      await h!.observer.unsafe(`DROP TABLE IF EXISTS public.${probe}`);
    }
  });

  it("wyzwalacz użytkownika: odmowa z nazwą przed zapisem, baza bez zmian", async () => {
    // Wyzwalacz na TRUNCATE z funkcją bez efektów: nie dotyka wierszy innych testów.
    const fn = `it_t3_noop_fn_${RUN}`;
    const trigger = `it_t3_noop_trg_${RUN}`;
    await h!.observer.unsafe(`CREATE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RETURN NULL; END $fn$`);
    await h!.observer.unsafe(
      `CREATE TRIGGER ${trigger} AFTER TRUNCATE ON public.auth_rate_limit FOR EACH STATEMENT EXECUTE FUNCTION public.${fn}()`,
    );
    try {
      const beforeRun = await fingerprint();
      const write = vi.fn(async () => 0);
      await expect(runIsolatedDemoWrite(h!.db, write)).rejects.toThrow(`public.auth_rate_limit.${trigger}`);
      expect(write).not.toHaveBeenCalled();
      expect(await fingerprint()).toEqual(beforeRun);
    } finally {
      await h!.observer.unsafe(`DROP TRIGGER IF EXISTS ${trigger} ON public.auth_rate_limit`);
      await h!.observer.unsafe(`DROP FUNCTION IF EXISTS public.${fn}()`);
    }
  });

  it("zapis, który zmienia cudzy wiersz: odcisk się różni, ROLLBACK całości", async () => {
    const beforeRun = await fingerprint();
    const data = buildDemoSalonData(FIRST_REF);
    await expect(
      runIsolatedDemoWrite(h!.db, async (tx) => {
        const counts = await writeDemoSalonInTx(tx, data, OWNER);
        // Udawany błąd zapisu: dotyka salonu kontrolnego.
        await tx.update(notifications).set({ message: "zmienione" }).where(eq(notifications.salonId, controlSalonId));
        return counts;
      }),
    ).rejects.toThrow(/notifications.*ROLLBACK/);
    expect(await fingerprint()).toEqual(beforeRun);
    const [note] = await h!.db.select({ message: notifications.message }).from(notifications).where(eq(notifications.salonId, controlSalonId));
    expect(note).toEqual({ message: "IT T3 demo" });
  });

  it("salon demo należy do innego konta: odmowa przed zapisem (#655 pkt 4)", async () => {
    // Jedno konto = jeden salon (salons_owner_id_uq): obcy właściciel to osobne konto bez salonu.
    const stranger = `${CONTROL_USER}-obcy`;
    await h!.db.insert(user).values({ id: stranger, name: "IT T3 obcy", email: `${stranger}@example.invalid` });
    await h!.db.update(salons).set({ ownerId: stranger }).where(eq(salons.id, DEMO_SALON_ID));
    try {
      const beforeRun = await fingerprint();
      const write = vi.fn(async () => 0);
      await expect(runIsolatedDemoWrite(h!.db, write)).rejects.toThrow(/nie należy do konta demo/);
      expect(write).not.toHaveBeenCalled();
      expect(await fingerprint()).toEqual(beforeRun);
    } finally {
      await h!.db.update(salons).set({ ownerId: DEMO_OWNER_USER_ID }).where(eq(salons.id, DEMO_SALON_ID));
      await h!.db.delete(user).where(eq(user.id, stranger));
    }
  });

  it("konto demo w personelu innego salonu: odmowa przed zapisem, a sam zapis też odmawia", async () => {
    const [staff] = await h!.db
      .insert(employees)
      .values({ salonId: controlSalonId, userId: DEMO_OWNER_USER_ID, firstName: "IT", lastName: "Demo w obcym" })
      .returning();
    try {
      const beforeRun = await fingerprint();
      const write = vi.fn(async () => 0);
      await expect(runIsolatedDemoWrite(h!.db, write)).rejects.toThrow(/inny salon/);
      expect(write).not.toHaveBeenCalled();
      // Drugi zamek: upsert konta w writeDemoSalon (setWhere) też nie nadpisze takiego konta.
      await expect(writeDemoSalon(h!.db, buildDemoSalonData(FIRST_REF), OWNER)).rejects.toThrow(/ma dane innego salonu/);
      expect(await fingerprint()).toEqual(beforeRun);
    } finally {
      await h!.db.delete(employees).where(eq(employees.id, staff!.id));
    }
  });
});
