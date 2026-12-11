/**
 * Blok usunięcia jednego salonu (`infra/db/cleanup/delete-one-salon.*.sql`, źródło
 * `scripts/delete-one-salon-sql.ts`) na PRAWDZIWYM Postgresie, cały plik jednym zapytaniem,
 * tak jak uruchamia go właściciel, po wpisaniu id salonu i konta właściciela w dwie stałe.
 *
 * Baza: własna baza testu `it_delsalon_<los>` po migracjach (`drizzle-kit migrate`). Fixture:
 * salon demo z `writeDemoSalon`, salon A do usunięcia (wiersz w każdej tabeli salonu, faktura,
 * subskrypcja z płatnością, akceptacja), salon B (ten sam zestaw, nie może się zmienić),
 * salon C z fakturą, ale bez płatności abonamentu (wiersz salonu znika w całości). Konta:
 * właściciel i personel A (do usunięcia, także weryfikacja e-maila zapisana wielkimi
 * literami), pracownica A z ulubionym salonem B (zostaje), klientka portalu z wizytami
 * w A i B (zostaje, znika jej ulubiony salon A).
 *
 * Przypadki: próba (liczby, baza bez zmian), odmowy (znaczniki niepodmienione, salon demo,
 * obcy właściciel, paragon fiskalny, subskrypcja Stripe, blok bez transakcji pliku),
 * rozbieżność (SET NULL w wierszu salonu B) i produkcja (C, potem A: zera, faktury usunięte,
 * salon bez danych tylko przy płatnościach, B i demo bez zmian, konta według reguły,
 * ponowne uruchomienie odmawia).
 *
 * Bazę tworzy i usuwa sam test przez pulę zweryfikowaną w `pg-harness.ts`. Tylko CI
 * (`pnpm test:pg`).
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/schema";
import { createIntegrationDb, HARNESS_GUARD_CONTEXT, INTEGRATION_URL } from "./pg-harness";
import {
  DELETE_SALON_ORDER,
  DELETE_SALON_SQL_FILES,
  OWNER_ID_PLACEHOLDER,
  RETAINED_SALON_NAME,
  SALON_ID_PLACEHOLDER,
  STRIPE_REFUSAL,
  TX_MARKER_REFUSAL,
} from "../../scripts/delete-one-salon-sql";
import { DEMO_OWNER_USER_ID, DEMO_SALON_ID } from "../../scripts/seed-demo-constants";
import { buildDemoSalonData } from "../../scripts/seed-demo-data";
import { writeDemoSalon } from "../../scripts/seed-demo-write";
import { seedPlans } from "../../scripts/seed-plans";
import { checkSeedClientOptions, checkSeedTarget } from "../../scripts/seed-host-guard";

type Sql = ReturnType<typeof postgres>;
type Harness = NonNullable<Awaited<ReturnType<typeof createIntegrationDb>>>;
type Db = PostgresJsDatabase<typeof schema>;

const ROOT = process.cwd();
const DB = `it_delsalon_${randomBytes(4).toString("hex")}`;
const RUN = randomBytes(3).toString("hex");
const REHEARSAL = readFileSync(join(ROOT, DELETE_SALON_SQL_FILES.rehearsal), "utf8");
const PRODUCTION = readFileSync(join(ROOT, DELETE_SALON_SQL_FILES.production), "utf8");
const DEMO_REF = new Date("2026-12-02T11:30:00Z");
const HOUR = 3_600_000;
const base = INTEGRATION_URL ? new URL(INTEGRATION_URL) : null;

function urlFor(db: string): string {
  const u = new URL(base!.toString());
  u.pathname = `/${db}`;
  return u.toString();
}

/** Klient do bazy testu: te same etapy guardu co harness + sonda tożsamości serwera. */
async function ownClient(): Promise<Sql> {
  const url = urlFor(DB);
  const target = checkSeedTarget(url, { VERCEL_ENV: process.env.VERCEL_ENV }, HARNESS_GUARD_CONTEXT);
  if (!target.ok) throw new Error(`Odmowa: ${target.reason}`);
  const sql = postgres(url, { prepare: false, max: 1, connect_timeout: 5, onnotice: () => {} });
  const opts = checkSeedClientOptions(sql.options, HARNESS_GUARD_CONTEXT);
  if (!opts.ok) {
    await sql.end({ timeout: 0 });
    throw new Error(`Odmowa: ${opts.reason}`);
  }
  const [row] = await sql.unsafe(
    "select current_database() as database, (select count(*) from pg_settings where name like 'neon.%')::int as neon",
  );
  if (row?.database !== DB || row?.neon !== 0) {
    await sql.end({ timeout: 0 });
    throw new Error("Odmowa: nieoczekiwana tożsamość serwera");
  }
  return sql;
}

function migrate() {
  const r = spawnSync("pnpm", ["exec", "drizzle-kit", "migrate"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, POSTGRES_URL: urlFor(DB) },
    timeout: 120_000,
  });
  if (r.status !== 0) throw new Error(`drizzle-kit migrate (${DB}) kod ${r.status}`);
}

/** Plik z wpisanymi id (jak edycja dwóch linii w Studio). Każdy znacznik stoi w pliku raz. */
function withIds(text: string, salonId: string, ownerId: string): string {
  return text.replace(`'${SALON_ID_PLACEHOLDER}'`, `'${salonId}'`).replace(`'${OWNER_ID_PLACEHOLDER}'`, `'${ownerId}'`);
}

type Summary = Record<string, number | string>;
type ReportRow = Record<string, number | string>;

/** Cały plik jednym zapytaniem na NOWYM połączeniu (jak sesja Cloud SQL Studio). */
async function runBlock(text: string): Promise<{ summary: Summary; report: ReportRow[] }> {
  const c = await ownClient();
  try {
    const raw = (await c.unsafe(text).simple()) as unknown as Array<Array<Record<string, unknown>>>;
    const sets = raw.filter((set) => Array.isArray(set) && set.length > 0);
    const summaryRow = sets.find((set) => "wariant" in set[0]!)?.[0] ?? {};
    const reportRows = sets.find((set) => "tabela" in set[0]!) ?? [];
    const summary: Summary = {};
    for (const [k, v] of Object.entries(summaryRow)) summary[k] = k === "wariant" ? String(v) : Number(v);
    const report = reportRows.map((r) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k === "tabela" ? String(v) : Number(v)])),
    );
    return { summary, report };
  } finally {
    await c.end({ timeout: 5 });
  }
}

/** Sam blok `DO $delete_salon$ … $delete_salon$;` z pliku, bez BEGIN i SET LOCAL. */
function doBlockOnly(text: string): string {
  const start = text.indexOf("DO $delete_salon$");
  const end = text.indexOf("$delete_salon$;", start + "DO $delete_salon$".length) + "$delete_salon$;".length;
  if (start < 0 || end < start) throw new Error("[delete-one-salon-test] brak bloku DO w pliku");
  return text.slice(start, end);
}

/** Liczba i skrót treści WSZYSTKICH wierszy każdej tabeli z listy bloku. */
async function fullFingerprint(sql: Sql): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of DELETE_SALON_ORDER) {
    const [row] = await sql.unsafe(
      `select count(*)::int as n, coalesce(md5(string_agg(md5(t::text), ',' order by md5(t::text))), '') as h from public."${table}" t`,
    );
    out[table] = `${row!.n}:${row!.h}`;
  }
  return out;
}

/** Liczba i skrót wierszy jednego salonu w tabelach z salon_id (salon B i demo nie mogą się zmienić). */
async function salonFingerprint(sql: Sql, salonId: string): Promise<Record<string, string>> {
  const [{ tables }] = (await sql.unsafe(
    "select array_agg(table_name::text order by table_name) as tables from information_schema.columns where table_schema = 'public' and column_name = 'salon_id'",
  )) as unknown as [{ tables: string[] }];
  const out: Record<string, string> = {};
  for (const table of [...tables, "salons"]) {
    const column = table === "salons" ? "id" : "salon_id";
    const [row] = await sql.unsafe(
      `select count(*)::int as n, coalesce(md5(string_agg(md5(t::text), ',' order by md5(t::text))), '') as h from public."${table}" t where t.${column} = $1`,
      [salonId],
    );
    out[table] = `${row!.n}:${row!.h}`;
  }
  return out;
}

const userEmail = (id: string) => `${id}@example.invalid`;

/**
 * Konto testowe z sesją, kontem logowania, subskrypcją push i dwoma wierszami weryfikacji
 * e-maila (adres jak w koncie i zapisany wielkimi literami).
 */
async function insertAccount(db: Db, id: string) {
  await db.insert(schema.user).values({ id, name: `IT delsalon ${id}`, email: userEmail(id) });
  await db.insert(schema.session).values({ id: `${id}-s`, userId: id, token: `${id}-t`, expiresAt: new Date(Date.now() + HOUR) });
  await db.insert(schema.account).values({ id: `${id}-a`, accountId: id, providerId: "credential", userId: id });
  await db.insert(schema.pushSubscriptions).values({ userId: id, endpoint: `https://push.invalid/${id}`, p256dh: "it-p256dh", auth: "it-auth" });
  await db.insert(schema.verification).values([
    { id: `${id}-v`, identifier: userEmail(id), value: "it", expiresAt: new Date(Date.now() + HOUR) },
    { id: `${id}-vu`, identifier: userEmail(id).toUpperCase(), value: "it", expiresAt: new Date(Date.now() + HOUR) },
  ]);
}

interface SalonFixture {
  salonId: string;
  owner: string;
  staff: string;
}

/**
 * Salon z wierszem w każdej tabeli salonu, także z fakturą. `payments`: subskrypcja
 * z płatnością abonamentu (salon zostaje bez danych); bez niej wiersz salonu znika.
 */
async function insertSalon(db: Db, key: string, portalUserId: string, basicPlanId: string, payments: boolean): Promise<SalonFixture> {
  const owner = `it-delsalon-${RUN}-owner-${key}`;
  const staff = `it-delsalon-${RUN}-staff-${key}`;
  await insertAccount(db, owner);
  await insertAccount(db, staff);
  await db.insert(schema.temporaryAccess).values({ userId: staff, featureName: "it", grantedBy: owner, expiresAt: new Date(Date.now() + HOUR) });

  const [salon] = await db
    .insert(schema.salons)
    .values({ name: `IT delsalon ${key}`, ownerId: owner, slug: `it-delsalon-${RUN}-${key}`, phone: "+48000600710", address: "IT 1", industryType: "beauty" })
    .returning();
  const salonId = salon!.id;
  await db.insert(schema.salonSlugHistory).values({ slug: `it-delsalon-${RUN}-${key}-old`, salonId, retiredAt: new Date() });
  await db.insert(schema.legalAcceptances).values({ salonId, userId: owner, document: "terms", version: "1", source: "registration" });
  const [sub] = await db.insert(schema.salonSubscriptions).values({ salonId, planId: basicPlanId, status: "active" }).returning();
  if (payments) {
    await db.insert(schema.subscriptionPayments).values({ subscriptionId: sub!.id, salonId, amount: "49.00", status: "succeeded" });
  }

  const [category] = await db.insert(schema.serviceCategories).values({ salonId, name: "IT" }).returning();
  const [service] = await db
    .insert(schema.services)
    .values({ salonId, categoryId: category!.id, name: "IT usługa", basePrice: "100.00", baseDuration: 60 })
    .returning();
  const [variant] = await db.insert(schema.serviceVariants).values({ serviceId: service!.id, name: "IT wariant" }).returning();
  const [ownerEmp] = await db.insert(schema.employees).values({ salonId, userId: owner, firstName: "IT", lastName: "Właścicielka" }).returning();
  const [staffEmp] = await db.insert(schema.employees).values({ salonId, userId: staff, firstName: "IT", lastName: "Personel" }).returning();
  await db.insert(schema.employeeServices).values({ employeeId: staffEmp!.id, serviceId: service!.id });
  await db.insert(schema.employeeServicePrices).values({ employeeId: staffEmp!.id, serviceId: service!.id, variantId: variant!.id, customPrice: "90.00" });
  await db.insert(schema.workSchedules).values({ employeeId: staffEmp!.id, dayOfWeek: 1, startTime: "09:00", endTime: "17:00" });
  const blockStart = new Date(Date.UTC(2099, 1, 1, 8));
  await db.insert(schema.timeBlocks).values({ employeeId: staffEmp!.id, startTime: blockStart, endTime: new Date(blockStart.getTime() + HOUR), blockType: "break" });

  const [productCategory] = await db.insert(schema.productCategories).values({ salonId, name: "IT" }).returning();
  const [product] = await db.insert(schema.products).values({ salonId, name: "IT produkt", category: productCategory!.name }).returning();
  await db.insert(schema.serviceProducts).values({ serviceId: service!.id, productId: product!.id });

  // Telefon z puli testowej (src/lib/test-phone.ts), jak w innych testach pg.
  const [client] = await db.insert(schema.clients).values({ salonId, firstName: "IT", lastName: "Klientka", phone: "+48000600708" }).returning();
  // Paczka importu (0023) i karta z niej: blok usuwa kartę przed paczką (clients.import_id → client_imports).
  const [clientImport] = await db
    .insert(schema.clientImports)
    .values({
      salonId,
      clientRequestId: randomUUID(),
      createdBy: owner,
      source: "csv",
      statementVersion: "oswiadczenia-2026-12-04",
      notesStatement: false,
      rowsTotal: 2,
      addedCount: 1,
      duplicateCount: 1,
      rejectedCount: 0,
    })
    .returning();
  await db.insert(schema.clients).values({ salonId, firstName: "IT", lastName: "Import", importId: clientImport!.id });
  const start = new Date(Date.UTC(2099, 0, 1, 9));
  const [visit] = await db
    .insert(schema.appointments)
    .values({ salonId, clientId: client!.id, employeeId: staffEmp!.id, serviceId: service!.id, variantId: variant!.id, startTime: start, endTime: new Date(start.getTime() + HOUR), status: "completed" })
    .returning();
  // Rezerwacja klientki portalu (konto spoza salonu, zostaje).
  await db.insert(schema.appointments).values({
    salonId,
    employeeId: ownerEmp!.id,
    serviceId: service!.id,
    bookedByUserId: portalUserId,
    guestName: "IT Gość",
    guestPhone: "+48000600709",
    startTime: start,
    endTime: new Date(start.getTime() + HOUR),
    status: "scheduled",
  });

  await db.insert(schema.appointmentMaterials).values({ appointmentId: visit!.id, productId: product!.id, quantityUsed: "1" });
  await db.insert(schema.productUsage).values({ productId: product!.id, appointmentId: visit!.id, quantity: "1" });
  await db.insert(schema.treatmentHistory).values({ appointmentId: visit!.id, notes: "IT" });
  // Bony podarunkowe (0030/0031): definicja, opłacony bon, zdarzenie i wykorzystanie przy wizycie; blok usuwa wykorzystanie → zdarzenia → bon → definicję.
  const [voucherDef] = await db
    .insert(schema.voucherDefinitions)
    .values({ salonId, kind: "service", serviceId: service!.id, name: "IT bon", grossAmountGr: 12300, vatRate: "23", validityMonths: 12, createdBy: owner })
    .returning();
  const [voucher] = await db
    .insert(schema.vouchers)
    .values({
      salonId,
      definitionId: voucherDef!.id,
      kind: "service",
      serviceId: service!.id,
      title: "IT bon",
      codeHash: (randomUUID() + randomUUID()).replace(/-/g, "").slice(0, 43),
      vatKind: "single_purpose",
      vatRate: "23",
      netValueGr: 10000,
      initialValueGr: 12300,
      balanceGr: 12300,
      buyerName: "IT Kupująca",
      buyerEmail: "it-bon@example.invalid",
      recipientName: "IT",
      validityMonths: 12,
    })
    .returning();
  // Od 0031 bon powstaje jako oczekujący (vouchers_guard); wpłata oznaczana raz, czasem transakcji.
  await db
    .update(schema.vouchers)
    .set({ status: "active", paymentMarkedAt: sql`now()`, paymentMarkedBy: owner, validUntil: sql`now() + interval '12 months'` })
    .where(eq(schema.vouchers.id, voucher!.id));
  // Od 0034 saldo zmienia tylko wykorzystanie: wiersz, zdarzenie redeemed i UPDATE w jednej transakcji.
  await db.transaction(async (tx) => {
    await tx.insert(schema.voucherRedemptions).values({ salonId, voucherId: voucher!.id, appointmentId: visit!.id, amountGr: 10000, redeemedBy: owner });
    await tx.insert(schema.voucherEvents).values({ salonId, voucherId: voucher!.id, kind: "redeemed", previousValue: "12300", newValue: "2300", actorKind: "staff", actorUserId: owner });
    await tx.update(schema.vouchers).set({ balanceGr: 2300 }).where(eq(schema.vouchers.id, voucher!.id));
  });
  // Ślad audytowy bonu (0031): blok usuwa go przed bonem.
  await db.insert(schema.voucherEvents).values({
    salonId,
    voucherId: voucher!.id,
    kind: "issued",
    newValue: "pending_payment",
    actorKind: "system",
  });
  await db.insert(schema.employeeCommissions).values({ employeeId: staffEmp!.id, appointmentId: visit!.id, amount: "10.00" });
  await db.insert(schema.depositPayments).values({ appointmentId: visit!.id, salonId, amount: "20.00", paymentMethod: "blik" });
  await db
    .insert(schema.depositStatusEvents)
    .values({ salonId, appointmentId: visit!.id, depositPaid: true, previousDepositPaid: false, source: "stripe_confirmation" });
  await db.insert(schema.invoices).values({
    salonId,
    appointmentId: visit!.id,
    clientId: client!.id,
    invoiceNumber: `IT-${RUN}-${key}`,
    type: "paragon",
    amount: "100.00",
    emailSentTo: userEmail(`client-${key}`),
  });
  await db.insert(schema.reviews).values({ salonId, clientId: client!.id, employeeId: staffEmp!.id, appointmentId: visit!.id, rating: 5 });
  await db.insert(schema.waitingList).values({ salonId, clientId: client!.id, serviceId: service!.id, source: "legacy", createdByUserId: owner });
  const [loyalty] = await db.insert(schema.loyaltyPoints).values({ salonId, clientId: client!.id, points: 10 }).returning();
  await db.insert(schema.loyaltyTransactions).values({ loyaltyId: loyalty!.id, pointsChange: 10, appointmentId: visit!.id });
  await db.insert(schema.marketingConsents).values({ salonId, clientId: client!.id, consentType: "sms" });
  // SMS u dostawcy: z identyfikatorem i bez (przekroczony czas); oba trafiają do kolejki usunięć.
  await db.insert(schema.notifications).values([
    { salonId, clientId: client!.id, type: "sms", message: "IT", provider: "justsend", providerMessageId: `it-${RUN}-${key}` },
    { salonId, clientId: client!.id, type: "sms", message: "IT", provider: "justsend" },
    { salonId, clientId: client!.id, type: "sms", message: "IT", provider: "simulation" },
  ]);
  await db.insert(schema.aiConversations).values({ salonId, clientId: client!.id, channel: "chat" });
  await db.insert(schema.aiGeneratedMedia).values({ salonId, type: "image", provider: "it" });
  await db.insert(schema.newsletters).values({ salonId, subject: "IT", content: "IT" });
  const [promotion] = await db.insert(schema.promotions).values({ salonId, name: "IT", type: "percentage", value: "10" }).returning();
  await db.insert(schema.promoCodes).values({ salonId, code: `IT${RUN}${key}`, promotionId: promotion!.id });
  const [photo] = await db.insert(schema.galleryPhotos).values({ salonId, employeeId: staffEmp!.id, serviceId: service!.id }).returning();
  const [album] = await db.insert(schema.albums).values({ salonId, name: "IT" }).returning();
  await db.insert(schema.photoAlbums).values({ photoId: photo!.id, albumId: album!.id });
  await db.insert(schema.scheduledPosts).values({ salonId, platform: "instagram", postType: "post", content: "IT", scheduledAt: new Date(Date.UTC(2099, 0, 1)) });
  await db.insert(schema.favoriteSalons).values({ clientUserId: portalUserId, salonId });
  return { salonId, owner, staff };
}

describe.skipIf(!INTEGRATION_URL)("blok usunięcia jednego salonu na prawdziwym Postgresie", () => {
  let h: Harness;
  let observer: Sql;
  let db: Db;
  let A: SalonFixture;
  let B: SalonFixture;
  let C: SalonFixture;
  let portal: string;
  let sharedStaff: string;
  let pilotAdmin: string;
  let fileA: { rehearsal: string; production: string };

  beforeAll(async () => {
    const harness = await createIntegrationDb();
    if (!harness) throw new Error("brak INTEGRATION_POSTGRES_URL");
    h = harness;
    await h.observer.unsafe(`CREATE DATABASE ${DB}`);
    migrate();
    observer = await ownClient();
    db = drizzle(observer, { schema });

    await seedPlans(db);
    await writeDemoSalon(db, buildDemoSalonData(DEMO_REF), { passwordHash: "it-delsalon-not-a-real-hash" });
    const [basic] = await db.select({ id: schema.subscriptionPlans.id }).from(schema.subscriptionPlans).where(eq(schema.subscriptionPlans.slug, "basic"));

    portal = `it-delsalon-${RUN}-portal`;
    await insertAccount(db, portal);
    A = await insertSalon(db, "a", portal, basic!.id, true);
    B = await insertSalon(db, "b", portal, basic!.id, true);
    C = await insertSalon(db, "c", portal, basic!.id, false);
    // Pracownica salonu A, która ma salon B w ulubionych: ślad poza A, konto zostaje.
    sharedStaff = `it-delsalon-${RUN}-shared`;
    await insertAccount(db, sharedStaff);
    await db.insert(schema.employees).values({ salonId: A.salonId, userId: sharedStaff, firstName: "IT", lastName: "Wspólna" });
    await db.insert(schema.favoriteSalons).values({ clientUserId: sharedStaff, salonId: B.salonId });
    // Pracownica salonu A z kontem administratora, które włączyło pilotaż salonom A i B
    // (salon_subscriptions.pilot_set_by): ślad poza A, konto zostaje. Zachowana subskrypcja A
    // traci pilot_set_by jawnie w bloku (konto nie jest usuwane, więc nie robi tego SET NULL).
    pilotAdmin = `it-delsalon-${RUN}-pilot-admin`;
    await insertAccount(db, pilotAdmin);
    await db.insert(schema.employees).values({ salonId: A.salonId, userId: pilotAdmin, firstName: "IT", lastName: "Administratorka" });
    for (const salonId of [A.salonId, B.salonId]) {
      await db
        .update(schema.salonSubscriptions)
        .set({ pilotEndsAt: new Date(Date.UTC(2099, 0, 1)), pilotSetAt: new Date(), pilotSetBy: pilotAdmin, pilotAcceptedOn: "2026-12-01" })
        .where(eq(schema.salonSubscriptions.salonId, salonId));
    }

    fileA = { rehearsal: withIds(REHEARSAL, A.salonId, A.owner), production: withIds(PRODUCTION, A.salonId, A.owner) };
  }, 240_000);

  afterAll(async () => {
    await observer?.end({ timeout: 5 });
    if (h) {
      if (DB.startsWith("it_delsalon_")) await h.observer.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await h.end();
    }
  }, 60_000);

  it("próba: konta według reguły, liczby na tabelę, baza bez zmian", async () => {
    const before = await fullFingerprint(observer);
    const { summary, report } = await runBlock(fileA.rehearsal);
    expect(summary).toMatchObject({
      wariant: "PRÓBA",
      konta_kandydaci: 4,
      konta_do_usuniecia: 2,
      konta_zachowane: 2,
      salon_zachowany_bez_danych: 1,
      zachowane_platnosci_subskrypcji: 1,
      po_wizyty: 0,
      po_faktury: 0,
      po_klienci: 0,
      po_pracownicy: 0,
      po_adresy: 0,
      po_konta: 0,
      po_salon_demo: 1,
      tabele: DELETE_SALON_ORDER.length,
      // Kolejka usunięć u dostawcy SMS: dwa SMS-y z dostawcą (z identyfikatorem i bez), bez symulacji.
      kolejka_sms_dostawcy: 2,
    });
    expect(summary.czas_bloku_s).toBeGreaterThanOrEqual(0);
    expect(report.map((r) => r.tabela)).toEqual([...DELETE_SALON_ORDER]);
    for (const row of report) {
      expect(row.usuniete, String(row.tabela)).toBe(row.do_usuniecia);
      expect(row.zanonimizowane, String(row.tabela)).toBe(row.do_anonimizacji);
      expect(row.inne_po, String(row.tabela)).toBe(row.inne_przed);
    }
    const byTable = Object.fromEntries(report.map((r) => [r.tabela, r]));
    expect(byTable.salons).toMatchObject({ do_usuniecia: 0, do_anonimizacji: 1 });
    expect(byTable.invoices).toMatchObject({ do_usuniecia: 1, do_anonimizacji: 0 });
    expect(byTable.salon_subscriptions).toMatchObject({ do_usuniecia: 0, do_anonimizacji: 1 });
    expect(byTable.user).toMatchObject({ do_usuniecia: 2 });
    // Po dwa wiersze weryfikacji na usuwane konto (adres w obu wielkościach liter).
    expect(byTable.verification).toMatchObject({ do_usuniecia: 4 });
    expect(byTable.appointments).toMatchObject({ do_usuniecia: 2 });
    // Ulubione: tylko salon A klientki portalu (ulubiony salon B pracownicy zostaje).
    expect(byTable.favorite_salons).toMatchObject({ do_usuniecia: 1 });
    expect(byTable.legal_acceptances).toMatchObject({ do_usuniecia: 0, do_anonimizacji: 0 });
    expect(await fullFingerprint(observer)).toEqual(before);
  });

  it.each([
    ["znaczniki niepodmienione", () => PRODUCTION, /salon_input to nie id salonu/],
    ["salon demo", () => withIds(PRODUCTION, DEMO_SALON_ID, DEMO_OWNER_USER_ID), /salon demo i konto demo nie są usuwane/],
    ["salon z kontem innego salonu", () => withIds(PRODUCTION, A.salonId, B.owner), /nie należy do tego konta/],
    ["blok DO bez transakcji pliku", () => doBlockOnly(fileA.production), TX_MARKER_REFUSAL],
  ])("odmowa (%s): baza bez zmian", async (_label, text, error) => {
    const before = await fullFingerprint(observer);
    await expect(runBlock(text())).rejects.toThrow(error);
    expect(await fullFingerprint(observer)).toEqual(before);
  });

  it("paragon fiskalny salonu: odmowa przed zmianą, baza bez zmian", async () => {
    const [visit] = await observer.unsafe("select id from appointments where salon_id = $1 and client_id is not null limit 1", [A.salonId]);
    const [receipt] = await db
      .insert(schema.fiscalReceipts)
      .values({ appointmentId: String(visit!.id), salonId: A.salonId, receiptNumber: `IT-${RUN}-fr`, servicePrice: "100.00", totalAmount: "100.00" })
      .returning();
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(fileA.production)).rejects.toThrow(/salon ma paragony fiskalne/);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await db.delete(schema.fiscalReceipts).where(eq(schema.fiscalReceipts.id, receipt!.id));
    }
  });

  it.each([
    ["identyfikator subskrypcji", { stripeSubscriptionId: `sub_it_${RUN}` }],
    ["identyfikator klienta", { stripeCustomerId: `cus_it_${RUN}` }],
  ] as const)("subskrypcja Stripe salonu (%s): odmowa przed zmianą, baza bez zmian", async (_label, stripe) => {
    await db.update(schema.salonSubscriptions).set(stripe).where(eq(schema.salonSubscriptions.salonId, A.salonId));
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(fileA.production)).rejects.toThrow(STRIPE_REFUSAL);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await db
        .update(schema.salonSubscriptions)
        .set({ stripeSubscriptionId: null, stripeCustomerId: null })
        .where(eq(schema.salonSubscriptions.salonId, A.salonId));
    }
  });

  it("wiersz salonu B zmieniony przez SET NULL (faktura B z kartą klienta A): rozbieżność, ROLLBACK", async () => {
    const [clientA] = await observer.unsafe("select id from clients where salon_id = $1 limit 1", [A.salonId]);
    const [invoiceB] = await observer.unsafe("select id, client_id from invoices where salon_id = $1 limit 1", [B.salonId]);
    await db.update(schema.invoices).set({ clientId: String(clientA!.id) }).where(eq(schema.invoices.id, String(invoiceB!.id)));
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(fileA.production)).rejects.toThrow(/invoices: wiersze innych salonów i kont zmieniły się/);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await db.update(schema.invoices).set({ clientId: String(invoiceB!.client_id) }).where(eq(schema.invoices.id, String(invoiceB!.id)));
    }
  });

  it("produkcja, salon z fakturą bez płatności abonamentu (C): wiersz salonu i faktura znikają, A, B i demo bez zmian", async () => {
    const others = await Promise.all([A.salonId, B.salonId, DEMO_SALON_ID].map((id) => salonFingerprint(observer, id)));
    const { summary } = await runBlock(withIds(PRODUCTION, C.salonId, C.owner));
    expect(summary).toMatchObject({ wariant: "PRODUKCJA", konta_do_usuniecia: 2, salon_zachowany_bez_danych: 0, po_faktury: 0, po_salon_demo: 1 });
    expect(await Promise.all([A.salonId, B.salonId, DEMO_SALON_ID].map((id) => salonFingerprint(observer, id)))).toEqual(others);
    const [left] = await observer.unsafe(
      `select (select count(*) from salons where id = $1)::int as salon,
              (select count(*) from salon_subscriptions where salon_id = $1)::int as subscriptions,
              (select count(*) from invoices where salon_id = $1)::int as invoices,
              (select count(*) from legal_acceptances where salon_id = $1)::int as acceptances,
              (select count(*) from "user" where id in ($2, $3))::int as users`,
      [C.salonId, C.owner, C.staff],
    );
    expect(left).toEqual({ salon: 0, subscriptions: 0, invoices: 0, acceptances: 1, users: 0 });
  });

  it("produkcja, salon z płatnością abonamentu (A): salon bez danych, faktury usunięte, płatność zostaje, konta według reguły", async () => {
    const othersBefore = await Promise.all([B.salonId, DEMO_SALON_ID].map((id) => salonFingerprint(observer, id)));
    const { summary, report } = await runBlock(fileA.production);
    expect(summary).toMatchObject({ wariant: "PRODUKCJA", konta_do_usuniecia: 2, konta_zachowane: 2, salon_zachowany_bez_danych: 1, po_konta: 0, po_faktury: 0, kolejka_sms_dostawcy: 2 });
    // Identyfikator SMS-a jest w kolejce, choć notifications salonu już nie ma.
    const queued = await observer.unsafe(
      "select provider, provider_message_id, source from sms_provider_deletions where salon_id = $1 order by provider_message_id nulls last",
      [A.salonId],
    );
    expect(queued.map((r) => ({ ...r }))).toEqual([
      { provider: "justsend", provider_message_id: `it-${RUN}-a`, source: "salon_deleted" },
      { provider: "justsend", provider_message_id: null, source: "salon_deleted" },
    ]);
    const [notificationsLeft] = await observer.unsafe("select count(*)::int as n from notifications where salon_id = $1", [A.salonId]);
    expect(notificationsLeft).toEqual({ n: 0 });
    for (const row of report) expect(row.inne_po, String(row.tabela)).toBe(row.inne_przed);
    expect(await Promise.all([B.salonId, DEMO_SALON_ID].map((id) => salonFingerprint(observer, id)))).toEqual(othersBefore);

    const [salon] = await observer.unsafe(
      "select name, phone, email, address, industry_type, owner_id, slug, settings_json from salons where id = $1",
      [A.salonId],
    );
    expect(salon).toEqual({ name: RETAINED_SALON_NAME, phone: null, email: null, address: null, industry_type: null, owner_id: null, slug: null, settings_json: {} });
    const [docs] = await observer.unsafe(
      `select (select count(*) from invoices where salon_id = $1)::int as invoices,
              (select count(*) from subscription_payments where salon_id = $1)::int as payments,
              (select count(*) from salon_subscriptions where salon_id = $1 and status = 'canceled' and canceled_at is not null)::int as subscriptions,
              (select count(*) from legal_acceptances where salon_id = $1)::int as acceptances,
              (select count(*) from salon_slug_history where salon_id = $1)::int as slugs,
              (select count(*) from appointments where salon_id = $1)::int as appointments,
              (select count(*) from favorite_salons where salon_id = $1)::int as favorites`,
      [A.salonId],
    );
    expect(docs).toEqual({ invoices: 0, payments: 1, subscriptions: 1, acceptances: 1, slugs: 0, appointments: 0, favorites: 0 });

    const [accounts] = await observer.unsafe(
      `select (select count(*) from "user" where id in ($1, $2))::int as deleted_left,
              (select count(*) from session where user_id in ($1, $2))::int as sessions_left,
              (select count(*) from verification where lower(identifier) in (lower($5), lower($6)))::int as verification_left,
              (select count(*) from temporary_access where granted_by in ($1, $2) or user_id in ($1, $2))::int as access_left,
              (select count(*) from favorite_salons where client_user_id = $1)::int as owner_favorites,
              (select count(*) from "user" where id in ($3, $4))::int as kept,
              (select count(*) from favorite_salons where client_user_id = $3 and salon_id = $7)::int as shared_favorite_b,
              (select count(*) from favorite_salons where client_user_id = $4)::int as portal_favorites`,
      [A.owner, A.staff, sharedStaff, portal, userEmail(A.owner), userEmail(A.staff), B.salonId],
    );
    expect(accounts).toEqual({
      deleted_left: 0,
      sessions_left: 0,
      verification_left: 0,
      access_left: 0,
      owner_favorites: 0,
      kept: 2,
      shared_favorite_b: 1,
      // Klientka portalu: zostaje ulubiony salon B (A i C usunięte).
      portal_favorites: 1,
    });

    // Pilotaż: konto, które włączyło pilotaż salonowi B, zostaje; zachowana subskrypcja A
    // ma pilot_set_by wyczyszczone przez blok, subskrypcja B bez zmian.
    const [pilot] = await observer.unsafe(
      `select (select count(*) from "user" where id = $1)::int as admin_kept,
              (select count(*) from salon_subscriptions where salon_id = $2 and pilot_set_by is null)::int as a_cleared,
              (select count(*) from salon_subscriptions where salon_id = $2)::int as a_rows,
              (select count(*) from salon_subscriptions where salon_id = $3 and pilot_set_by = $1)::int as b_kept`,
      [pilotAdmin, A.salonId, B.salonId],
    );
    expect(pilot).toEqual({ admin_kept: 1, a_cleared: 1, a_rows: 1, b_kept: 1 });
  });

  it("ponowne uruchomienie po usunięciu: odmowa (salon nie ma już właściciela), baza bez zmian", async () => {
    const before = await fullFingerprint(observer);
    for (const text of [fileA.production, fileA.rehearsal]) {
      await expect(runBlock(text)).rejects.toThrow(/salon o tym id nie istnieje albo nie należy do tego konta/);
    }
    expect(await fullFingerprint(observer)).toEqual(before);
  });
});