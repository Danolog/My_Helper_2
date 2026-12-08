/**
 * Blok usunięcia danych testowych (`infra/db/cleanup/*.sql`, źródło
 * `scripts/cleanup-test-data-sql.ts`) na PRAWDZIWYM Postgresie, plik po pliku, tak jak
 * uruchamia go właściciel (cały tekst jednym zapytaniem, protokół prosty).
 *
 * Baza: własna baza testu `it_cleanup_<los>` po migracjach (`drizzle-kit migrate`, jak
 * w testach przełączenia), bo blok usuwa wszystko poza salonem demo, a pos_dev po seedzie
 * musi zostać nietknięta dla E2E. Fixture: salon demo z `writeDemoSalon` + dwa salony
 * testowe z wierszami w KAŻDEJ tabeli do usunięcia, konta (właściciel, personel, klient
 * portalu z ulubionym salonem demo i rezerwacją), rezerwacja gościa, dostęp tymczasowy
 * nadany kontu demo przez konto testowe.
 *
 * Przypadki:
 * - próba: wynik z liczbami, baza bez zmian;
 * - sam blok DO bez BEGIN (zaznaczony fragment, autocommit) i DO w transakcji bez znacznika
 *   `SET LOCAL mh.cleanup_tx`: odmowa w obu wariantach, baza bez zmian;
 * - odmowy przed usunięciem (brak salonu demo, obcy właściciel demo, salonów ponad limit,
 *   kont poza demo ponad limit, tabela spoza listy, wyzwalacz) i rozbieżność po usunięciu (wiersz demo zmieniony przez
 *   SET NULL): wyjątek, baza bez zmian;
 * - tabela tymczasowa innej sesji (pg_temp_N) nie jest odmową inwentarza;
 * - produkcja: zera poza demo w każdej tabeli (sprawdzone niezależnym odciskiem seeda demo),
 *   odczyt 1a, demo i konto demo nietknięte, ponowne uruchomienie usuwa 0.
 *
 * Bazę tworzy i usuwa sam test przez pulę zweryfikowaną w `pg-harness.ts`; pos_dev nie jest
 * czytana ani zmieniana. Uruchamiany tylko w CI (`pnpm test:pg`).
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/lib/schema";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";
import { createIntegrationDb, HARNESS_GUARD_CONTEXT, INTEGRATION_URL } from "./pg-harness";
import {
  CLEANUP_ORDER,
  CLEANUP_SCOPES,
  CLEANUP_SQL_FILES,
  MAX_USERS_OUTSIDE_DEMO,
  TX_MARKER_REFUSAL,
} from "../../scripts/cleanup-test-data-sql";
import { DEMO_OWNER_USER_ID, DEMO_OWNER_VERIFICATION_ID, DEMO_SALON_ID } from "../../scripts/seed-demo-constants";
import { buildDemoSalonData } from "../../scripts/seed-demo-data";
import { fingerprintOtherRows } from "../../scripts/seed-demo-prod-guard";
import { writeDemoSalon } from "../../scripts/seed-demo-write";
import { seedPlans } from "../../scripts/seed-plans";
import { checkSeedClientOptions, checkSeedTarget } from "../../scripts/seed-host-guard";

type Sql = ReturnType<typeof postgres>;
type Harness = NonNullable<Awaited<ReturnType<typeof createIntegrationDb>>>;
type Db = PostgresJsDatabase<typeof schema>;

const ROOT = process.cwd();
const DB = `it_cleanup_${randomBytes(4).toString("hex")}`;
const RUN = randomBytes(3).toString("hex");
const REHEARSAL = readFileSync(join(ROOT, CLEANUP_SQL_FILES.rehearsal), "utf8");
const PRODUCTION = readFileSync(join(ROOT, CLEANUP_SQL_FILES.production), "utf8");
const DEMO_REF = new Date("2026-12-02T11:30:00Z");
const DEMO_SESSION_ID = `it-cleanup-${RUN}-demo-session`;
/** Wyjątek tabel wyłączonych z usuwania (zostają w całości). */
const KEPT = CLEANUP_ORDER.filter((table) => CLEANUP_SCOPES[table]!.kind === "keep");
/** Kolejka usunięć u dostawcy SMS: tabela `keep`, do której blok dopisuje przed usunięciem. */
const QUEUE = "sms_provider_deletions";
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

type Summary = Record<string, number | string>;
type ReportRow = { tabela: string; do_usuniecia: number; usuniete: number; zostaje_przed: number; zostaje_po: number };

/**
 * Cały plik jednym zapytaniem na NOWYM połączeniu (jak Cloud SQL Studio: sesja na jedno
 * uruchomienie). Błąd przerywa resztę instrukcji, a zamknięcie połączenia wycofuje transakcję.
 */
async function runBlock(text: string): Promise<{ summary: Summary; report: ReportRow[] }> {
  const c = await ownClient();
  try {
    const raw = (await c.unsafe(text).simple()) as unknown as Array<Array<Record<string, unknown>>>;
    const sets = raw.filter((set) => Array.isArray(set) && set.length > 0);
    const summaryRow = sets.find((set) => "wariant" in set[0]!)?.[0];
    const reportRows = sets.find((set) => "tabela" in set[0]!) ?? [];
    const summary: Summary = {};
    for (const [k, v] of Object.entries(summaryRow ?? {})) summary[k] = k === "wariant" ? String(v) : Number(v);
    const report = reportRows.map((r) => ({
      tabela: String(r.tabela),
      do_usuniecia: Number(r.do_usuniecia),
      usuniete: Number(r.usuniete),
      zostaje_przed: Number(r.zostaje_przed),
      zostaje_po: Number(r.zostaje_po),
    }));
    return { summary, report };
  } finally {
    await c.end({ timeout: 5 });
  }
}

/** Sam blok `DO $cleanup$ … $cleanup$;` z pliku, bez BEGIN i SET LOCAL (jak zaznaczony fragment). */
function doBlockOnly(text: string): string {
  const start = text.indexOf("DO $cleanup$");
  const end = text.indexOf("$cleanup$;", start + "DO $cleanup$".length) + "$cleanup$;".length;
  if (start < 0 || end < start) throw new Error("[cleanup-test] brak bloku DO w pliku");
  return text.slice(start, end);
}

/** Liczba i skrót treści WSZYSTKICH wierszy każdej tabeli z listy bloku. */
async function fullFingerprint(sql: Sql): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const table of CLEANUP_ORDER) {
    const [row] = await sql.unsafe(
      `select count(*)::int as n, coalesce(md5(string_agg(md5(t::text), ',' order by md5(t::text))), '') as h from public."${table}" t`,
    );
    out[table] = `${row!.n}:${row!.h}`;
  }
  return out;
}

/** Liczba wierszy do usunięcia w każdej tabeli (warunki z CLEANUP_SCOPES, tabele wyłączone = 0). */
async function toDeleteCounts(sql: Sql): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of CLEANUP_ORDER) {
    const scope = CLEANUP_SCOPES[table]!;
    if (scope.kind === "keep") {
      out[table] = 0;
      continue;
    }
    const [row] = await sql.unsafe(`select count(*)::int as n from public."${table}" t where ${scope.where}`);
    out[table] = Number(row!.n);
  }
  return out;
}

/** Odczyt kontrolny z procedury 1a (docs/procedura-zaproszenia-salonu.md), dosłownie. */
async function readout1a(sql: Sql) {
  const [row] = await sql.unsafe(`
    WITH demo AS (SELECT '${DEMO_SALON_ID}'::uuid AS id)
    SELECT
      (SELECT count(*) FROM salons            WHERE id       <> (SELECT id FROM demo))::int AS salony,
      (SELECT count(*) FROM appointments      WHERE salon_id <> (SELECT id FROM demo))::int AS wizyty,
      (SELECT count(*) FROM clients           WHERE salon_id <> (SELECT id FROM demo))::int AS klienci,
      (SELECT count(*) FROM legal_acceptances WHERE salon_id <> (SELECT id FROM demo))::int AS akceptacje,
      (SELECT count(*) FROM salons            WHERE id        = (SELECT id FROM demo))::int AS salon_demo`);
  return row;
}

const HOUR = 3_600_000;
const userEmail = (id: string) => `${id}@example.invalid`;

/** Konto testowe z sesją, kontem logowania, subskrypcją push i wierszem weryfikacji. */
async function insertAccount(db: Db, id: string) {
  await db.insert(schema.user).values({ id, name: `IT cleanup ${id}`, email: userEmail(id) });
  await db.insert(schema.session).values({ id: `${id}-s`, userId: id, token: `${id}-t`, expiresAt: new Date(Date.now() + HOUR) });
  await db.insert(schema.account).values({ id: `${id}-a`, accountId: id, providerId: "credential", userId: id });
  await db
    .insert(schema.pushSubscriptions)
    .values({ userId: id, endpoint: `https://push.invalid/${id}`, p256dh: "it-p256dh", auth: "it-auth" });
  await db.insert(schema.verification).values({ id: `${id}-v`, identifier: `it-cleanup-${id}`, value: "it", expiresAt: new Date(Date.now() + HOUR) });
}

/** Salon testowy z wierszem w każdej tabeli salonowej i każdej tabeli łączącej. */
async function insertTestSalon(db: Db, k: number, portalUserId: string, basicPlanId: string) {
  const owner = `it-cleanup-${RUN}-owner-${k}`;
  const staff = `it-cleanup-${RUN}-staff-${k}`;
  await insertAccount(db, owner);
  await insertAccount(db, staff);
  await db.insert(schema.temporaryAccess).values({ userId: staff, featureName: "it", grantedBy: owner, expiresAt: new Date(Date.now() + HOUR) });

  const [salon] = await db.insert(schema.salons).values({ name: `IT cleanup ${k}`, ownerId: owner, slug: `it-cleanup-${RUN}-${k}` }).returning();
  const salonId = salon!.id;
  await db.insert(schema.salonSlugHistory).values({ slug: `it-cleanup-${RUN}-${k}-old`, salonId, retiredAt: new Date() });
  await db.insert(schema.legalAcceptances).values({ salonId, userId: owner, document: "terms", version: "1", source: "registration" });
  const [sub] = await db.insert(schema.salonSubscriptions).values({ salonId, planId: basicPlanId, status: "trialing" }).returning();
  await db.insert(schema.subscriptionPayments).values({ subscriptionId: sub!.id, salonId, amount: "49.00", status: "succeeded" });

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
  const blockStart = new Date(Date.UTC(2099, 1, k, 8));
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
  const start = new Date(Date.UTC(2099, 0, k, 9));
  const [visit] = await db
    .insert(schema.appointments)
    .values({ salonId, clientId: client!.id, employeeId: staffEmp!.id, serviceId: service!.id, variantId: variant!.id, startTime: start, endTime: new Date(start.getTime() + HOUR), status: "completed" })
    .returning();
  // Rezerwacja gościa złożona przez klienta portalu (konto testowe spoza salonu).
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
  await db.insert(schema.appointmentAccessTokens).values({
    appointmentId: visit!.id,
    salonId,
    tokenHash: randomBytes(32).toString("hex"),
    source: "panel",
    expiresAt: new Date(Date.now() + HOUR),
  });
  await db.insert(schema.employeeCommissions).values({ employeeId: staffEmp!.id, appointmentId: visit!.id, amount: "10.00" });
  await db.insert(schema.depositPayments).values({ appointmentId: visit!.id, salonId, amount: "20.00", paymentMethod: "blik" });
  await db
    .insert(schema.depositStatusEvents)
    .values({ salonId, appointmentId: visit!.id, depositPaid: true, previousDepositPaid: false, source: "stripe_confirmation" });
  await db
    .insert(schema.fiscalReceipts)
    .values({ appointmentId: visit!.id, salonId, receiptNumber: `IT-${RUN}-${k}`, servicePrice: "100.00", totalAmount: "100.00" });
  await db
    .insert(schema.invoices)
    .values({ salonId, appointmentId: visit!.id, clientId: client!.id, invoiceNumber: `IT-${RUN}-${k}`, type: "paragon", amount: "100.00" });
  await db.insert(schema.reviews).values({ salonId, clientId: client!.id, employeeId: staffEmp!.id, appointmentId: visit!.id, rating: 5 });
  await db.insert(schema.waitingList).values({ salonId, clientId: client!.id, serviceId: service!.id, source: "legacy", createdByUserId: owner });
  const [loyalty] = await db.insert(schema.loyaltyPoints).values({ salonId, clientId: client!.id, points: 10 }).returning();
  await db.insert(schema.loyaltyTransactions).values({ loyaltyId: loyalty!.id, pointsChange: 10, appointmentId: visit!.id });
  await db.insert(schema.marketingConsents).values({ salonId, clientId: client!.id, consentType: "sms" });
  // Rejestr zgód (0025): blok usuwa go w transakcji z mh.cleanup_tx, którą przepuszcza wyzwalacz DELETE.
  const [slotConsent] = await db.insert(schema.clientConsents).values({
    salonId,
    clientId: client!.id,
    purpose: "okienka",
    channel: "sms",
    source: "rezerwacja",
    contentVersion: "okienka.zgoda.v1",
    unsubscribeToken: randomBytes(32).toString("base64url"),
    // 0027: zgoda z kanałem wymaga skrótu kontaktu (wyzwalacz); kształt jak CHECK client_consents_contact_hash_format.
    contactHash: randomBytes(32).toString("base64url"),
  }).returning({ id: schema.clientConsents.id });
  // Ślad wysyłki powiadomienia o okienku (0044).
  await db.insert(schema.slotOfferSends).values({
    salonId,
    clientId: client!.id,
    consentId: slotConsent!.id,
    channel: "email",
    slotStart: new Date(Date.UTC(2099, 0, 1, 13)),
    serviceId: service!.id,
    salonDay: "2099-01-01",
    sentBy: owner,
    templateVersion: "okienka.email.v1",
  });
  // Źródło rejestracji, zdarzenie kreatora i zgoda właściciela na e-maile (0026).
  await db.insert(schema.salonSignupSources).values({ salonId, ref: `it-cleanup-${k}` });
  await db.insert(schema.onboardingEvents).values({ salonId, name: "salon_created" });
  await db
    .insert(schema.ownerMarketingConsents)
    .values({ salonId, userId: owner, consentTextVersion: "wlasciciel.marketing.v1", source: "create_salon" });
  // SMS u dostawcy: z identyfikatorem i bez (przekroczony czas); oba trafiają do kolejki usunięć.
  await db.insert(schema.notifications).values([
    { salonId, clientId: client!.id, type: "sms", message: "IT", provider: "justsend", providerMessageId: `it-${RUN}-${k}` },
    { salonId, clientId: client!.id, type: "sms", message: "IT", provider: "justsend" },
  ]);
  await db.insert(schema.aiConversations).values({ salonId, clientId: client!.id, channel: "chat" });
  await db.insert(schema.aiGeneratedMedia).values({ salonId, type: "image", provider: "it" });
  await db.insert(schema.newsletters).values({ salonId, subject: "IT", content: "IT" });
  const [promotion] = await db.insert(schema.promotions).values({ salonId, name: "IT", type: "percentage", value: "10" }).returning();
  await db.insert(schema.promoCodes).values({ salonId, code: `IT${RUN}${k}`, promotionId: promotion!.id });
  const [photo] = await db.insert(schema.galleryPhotos).values({ salonId, employeeId: staffEmp!.id, serviceId: service!.id }).returning();
  const [album] = await db.insert(schema.albums).values({ salonId, name: "IT" }).returning();
  await db.insert(schema.photoAlbums).values({ photoId: photo!.id, albumId: album!.id });
  // Zdjęcie wizyty (0036) z wpisem galerii, który na nie wskazuje (złożony klucz obcy z salonem).
  // 0038: wpis galerii ze zdjęciem wizyty wymaga aktywnej zgody klienta na galerię dla tego zdjęcia
  // i skrótu (wyzwalacz MHC03) oraz kopii publicznej z folderu salonu.
  const photoHash = "0".repeat(64);
  const photoEmailHash = randomBytes(32).toString("base64url");
  const [visitPhoto] = await db
    .insert(schema.visitPhotos)
    .values({
      salonId,
      clientId: client!.id,
      employeeId: staffEmp!.id,
      objectName: `${salonId}/${randomUUID()}.jpg`,
      contentHash: photoHash,
      // 0040: skrót adresu karty i wydany link, które decyzja z linku kopiuje (wyzwalacz MHC01).
      clientEmailHash: photoEmailHash,
      consentLinkIssuedBy: "it-cleanup-issuer",
      consentLinkAttestedAt: sql`now()`,
      // 0041: wersja oświadczenia o adresie z wydania linku (decyzja ją kopiuje).
      consentLinkStatementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION,
    })
    .returning();
  await db.insert(schema.clientConsents).values({
    salonId,
    clientId: client!.id,
    purpose: "zdjecie_galeria",
    source: "link_zdjecia",
    contentVersion: "zdjecie_galeria.link.v1",
    unsubscribeToken: randomBytes(32).toString("base64url"),
    // CHECK client_consents_photo_confirmed: decyzja potwierdzona przy zapisie.
    grantedAt: sql`now()`,
    confirmedAt: sql`now()`,
    visitPhotoId: visitPhoto!.id,
    photoHash,
    channel: "email",
    contactHash: photoEmailHash,
    linkIssuedBy: "it-cleanup-issuer",
    linkStatementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION,
    linkAttestedAt: sql`(SELECT ${schema.visitPhotos.consentLinkAttestedAt} FROM ${schema.visitPhotos} WHERE ${schema.visitPhotos.id} = ${visitPhoto!.id})`,
  });
  await db
    .insert(schema.galleryPhotos)
    .values({ salonId, visitPhotoId: visitPhoto!.id, afterPhotoUrl: `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg` });
  await db.insert(schema.scheduledPosts).values({ salonId, platform: "instagram", postType: "post", content: "IT", scheduledAt: new Date(Date.UTC(2099, 0, 1)) });
  await db.insert(schema.favoriteSalons).values({ clientUserId: portalUserId, salonId });
  return salonId;
}

describe.skipIf(!INTEGRATION_URL)("blok usunięcia danych testowych na prawdziwym Postgresie", () => {
  let h: Harness;
  let observer: Sql;
  let db: Db;
  let expected: Record<string, number> = {};
  let demoKeep: Record<string, number> = {};

  beforeAll(async () => {
    const harness = await createIntegrationDb();
    if (!harness) throw new Error("brak INTEGRATION_POSTGRES_URL");
    h = harness;
    await h.observer.unsafe(`CREATE DATABASE ${DB}`);
    migrate();
    observer = await ownClient();
    db = drizzle(observer, { schema });

    await seedPlans(db);
    await writeDemoSalon(db, buildDemoSalonData(DEMO_REF), { passwordHash: "it-cleanup-not-a-real-hash" });
    await db.insert(schema.session).values({ id: DEMO_SESSION_ID, userId: DEMO_OWNER_USER_ID, token: DEMO_SESSION_ID, expiresAt: new Date(Date.now() + HOUR) });

    const [basic] = await db.select({ id: schema.subscriptionPlans.id }).from(schema.subscriptionPlans).where(eq(schema.subscriptionPlans.slug, "basic"));
    const portal = `it-cleanup-${RUN}-portal`;
    await insertAccount(db, portal);
    await insertTestSalon(db, 1, portal, basic!.id);
    await insertTestSalon(db, 2, portal, basic!.id);
    // Wiersze testowe przy salonie i koncie demo: ulubiony salon demo klienta portalu
    // i dostęp nadany kontu demo przez konto testowe — należą do kont testowych.
    await db.insert(schema.favoriteSalons).values({ clientUserId: portal, salonId: DEMO_SALON_ID });
    await db
      .insert(schema.temporaryAccess)
      .values({ userId: DEMO_OWNER_USER_ID, featureName: "it", grantedBy: `it-cleanup-${RUN}-owner-1`, expiresAt: new Date(Date.now() + HOUR) });
    await db.insert(schema.authRateLimitTable).values({ key: Buffer.from(RUN), count: 1, windowStart: new Date() });

    expected = await toDeleteCounts(observer);
    const [demo] = await observer.unsafe(`
      select (select count(*) from clients where salon_id = '${DEMO_SALON_ID}')::int as clients,
             (select count(*) from appointments where salon_id = '${DEMO_SALON_ID}')::int as appointments`);
    demoKeep = { clients: Number(demo!.clients), appointments: Number(demo!.appointments) };
  }, 240_000);

  afterAll(async () => {
    await observer?.end({ timeout: 5 });
    if (h) {
      if (DB.startsWith("it_cleanup_")) await h.observer.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await h.end();
    }
  }, 60_000);

  it("fixture: wiersz do usunięcia w każdej tabeli bloku, demo z danymi, dwa salony testowe", async () => {
    const empty = CLEANUP_ORDER.filter((table) => !KEPT.includes(table) && expected[table]! < 1);
    expect(empty).toEqual([]);
    expect(expected.salons).toBe(2);
    expect(demoKeep.clients).toBeGreaterThan(100);
    expect(demoKeep.appointments).toBeGreaterThan(1000);
    // Klienci: dwie karty na salon testowy (zwykła i z paczki importu 0023), razem 4.
    expect(await readout1a(observer)).toEqual({ salony: 2, wizyty: 4, klienci: 4, akceptacje: 2, salon_demo: 1 });
    // Portal + właściciel i personel każdego salonu testowego; poniżej limitu kont bloku.
    expect(expected.user).toBe(5);
    expect(expected.user).toBeLessThanOrEqual(MAX_USERS_OUTSIDE_DEMO);
  });

  it("próba: liczby jak przed blokiem, odczyt 1a w transakcji = zera, baza bez zmian", async () => {
    const before = await fullFingerprint(observer);
    const { summary, report } = await runBlock(REHEARSAL);
    expect(summary).toMatchObject({
      wariant: "PRÓBA",
      salony_poza_demo_przed: 2,
      konta_poza_demo_przed: expected.user,
      po_salony: 0,
      po_wizyty: 0,
      po_klienci: 0,
      po_akceptacje: 0,
      po_salon_demo: 1,
      po_konto_demo: 1,
      tabele: CLEANUP_ORDER.length,
      // Kolejka usunięć u dostawcy SMS: po dwa SMS-y z dostawcą w każdym z dwóch salonów testowych.
      kolejka_sms_dostawcy: 4,
    });
    expect(report.map((r) => r.tabela)).toEqual([...CLEANUP_ORDER]);
    for (const row of report) {
      expect(row.do_usuniecia, row.tabela).toBe(expected[row.tabela]);
      expect(row.usuniete, row.tabela).toBe(expected[row.tabela]);
      expect(row.zostaje_po, row.tabela).toBe(row.zostaje_przed);
    }
    expect(summary.usuniete_razem).toBe(Object.values(expected).reduce((a, b) => a + b, 0));
    expect(await fullFingerprint(observer)).toEqual(before);
  });

  it.each([
    ["próba", "rehearsal"],
    ["produkcja", "production"],
  ] as const)("%s: sam blok DO bez BEGIN (zaznaczony fragment, autocommit): odmowa, baza bez zmian", async (_label, variant) => {
    const before = await fullFingerprint(observer);
    await expect(runBlock(doBlockOnly(variant === "rehearsal" ? REHEARSAL : PRODUCTION))).rejects.toThrow(TX_MARKER_REFUSAL);
    expect(await fullFingerprint(observer)).toEqual(before);
  });

  it("produkcja: DO w transakcji, ale bez SET LOCAL znacznika: odmowa, COMMIT nie zapisuje zmian", async () => {
    const before = await fullFingerprint(observer);
    await expect(runBlock(`BEGIN;\n${doBlockOnly(PRODUCTION)}\nCOMMIT;\n`)).rejects.toThrow(TX_MARKER_REFUSAL);
    expect(await fullFingerprint(observer)).toEqual(before);
  });

  it("brak salonu demo (inne id w bloku): odmowa przed usunięciem, baza bez zmian", async () => {
    const before = await fullFingerprint(observer);
    const tampered = PRODUCTION.replaceAll(DEMO_SALON_ID, randomUUID());
    await expect(runBlock(tampered)).rejects.toThrow(/salon demo nie istnieje albo nie należy do konta demo/);
    expect(await fullFingerprint(observer)).toEqual(before);
  });

  it("salon demo należy do innego konta: odmowa, baza bez zmian", async () => {
    const stranger = `it-cleanup-${RUN}-stranger`;
    await db.insert(schema.user).values({ id: stranger, name: "IT obcy", email: userEmail(stranger) });
    await db.update(schema.salons).set({ ownerId: stranger }).where(eq(schema.salons.id, DEMO_SALON_ID));
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(PRODUCTION)).rejects.toThrow(/salon demo nie istnieje albo nie należy do konta demo/);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await db.update(schema.salons).set({ ownerId: DEMO_OWNER_USER_ID }).where(eq(schema.salons.id, DEMO_SALON_ID));
      await db.delete(schema.user).where(eq(schema.user.id, stranger));
    }
  });

  it("salonów poza demo więcej niż limit: odmowa (możliwe prawdziwe salony), baza bez zmian", async () => {
    const [extra] = await db.insert(schema.salons).values({ name: "IT trzeci salon" }).returning();
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(PRODUCTION)).rejects.toThrow(/salonów poza demo jest 3, limit bloku to 2/);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await db.delete(schema.salons).where(eq(schema.salons.id, extra!.id));
    }
  });

  it("kont poza demo więcej niż limit: odmowa (możliwe prawdziwe konta), baza bez zmian", async () => {
    const [row] = await observer.unsafe(`select count(*)::int as n from "user" where id <> '${DEMO_OWNER_USER_ID}'`);
    const extra = Array.from(
      { length: MAX_USERS_OUTSIDE_DEMO - Number(row!.n) + 1 },
      (_, i) => `it-cleanup-${RUN}-extra-${i}`,
    );
    expect(extra.length).toBeGreaterThan(0);
    await db.insert(schema.user).values(extra.map((id) => ({ id, name: `IT cleanup ${id}`, email: userEmail(id) })));
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(PRODUCTION)).rejects.toThrow(
        `kont poza demo jest ${MAX_USERS_OUTSIDE_DEMO + 1}, limit bloku to ${MAX_USERS_OUTSIDE_DEMO}`,
      );
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await db.delete(schema.user).where(inArray(schema.user.id, extra));
    }
  });

  it("tabela tymczasowa innej sesji (pg_temp_N): nie jest tabelą spoza listy, próba przechodzi", async () => {
    const other = await ownClient();
    try {
      await other.unsafe(`CREATE TEMP TABLE it_cleanup_tmp_${RUN} (id int)`);
      const before = await fullFingerprint(observer);
      const { summary } = await runBlock(REHEARSAL);
      expect(summary).toMatchObject({ wariant: "PRÓBA", salony_poza_demo_przed: 2, po_salony: 0 });
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await other.end({ timeout: 5 });
    }
  });

  it("tabela spoza listy bloku: odmowa z nazwą, baza bez zmian", async () => {
    const probe = `it_cleanup_probe_${RUN}`;
    await observer.unsafe(`CREATE TABLE public.${probe} (id int)`);
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(PRODUCTION)).rejects.toThrow(`tabele spoza listy bloku: public.${probe}`);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await observer.unsafe(`DROP TABLE IF EXISTS public.${probe}`);
    }
  });

  it("wyzwalacz użytkownika: odmowa z nazwą, baza bez zmian", async () => {
    const fn = `it_cleanup_noop_fn_${RUN}`;
    const trigger = `it_cleanup_noop_trg_${RUN}`;
    await observer.unsafe(`CREATE FUNCTION public.${fn}() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RETURN NULL; END $fn$`);
    await observer.unsafe(`CREATE TRIGGER ${trigger} AFTER TRUNCATE ON public.auth_rate_limit FOR EACH STATEMENT EXECUTE FUNCTION public.${fn}()`);
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(PRODUCTION)).rejects.toThrow(`public.auth_rate_limit.${trigger}`);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await observer.unsafe(`DROP TRIGGER IF EXISTS ${trigger} ON public.auth_rate_limit`);
      await observer.unsafe(`DROP FUNCTION IF EXISTS public.${fn}()`);
    }
  });

  it("wiersz demo zmieniony przez kaskadę (SET NULL po koncie testowym): rozbieżność, ROLLBACK całości", async () => {
    const [visit] = await observer.unsafe(
      `select id, booked_by_user_id from appointments where salon_id = '${DEMO_SALON_ID}' order by id limit 1`,
    );
    await db
      .update(schema.appointments)
      .set({ bookedByUserId: `it-cleanup-${RUN}-portal` })
      .where(eq(schema.appointments.id, String(visit!.id)));
    try {
      const before = await fullFingerprint(observer);
      await expect(runBlock(PRODUCTION)).rejects.toThrow(/appointments: wiersze, które zostają \(demo albo tabela wyłączona\), zmieniły się/);
      expect(await fullFingerprint(observer)).toEqual(before);
    } finally {
      await db
        .update(schema.appointments)
        .set({ bookedByUserId: (visit!.booked_by_user_id as string | null) ?? null })
        .where(eq(schema.appointments.id, String(visit!.id)));
    }
  });

  it("produkcja: zera poza demo w każdej tabeli, odczyt 1a, demo i konto demo nietknięte", async () => {
    const keptBefore = await fullFingerprint(observer);
    const demoBefore = await fingerprintDemo(observer);
    const { summary, report } = await runBlock(PRODUCTION);
    expect(summary).toMatchObject({
      wariant: "PRODUKCJA",
      salony_poza_demo_przed: 2,
      konta_poza_demo_przed: expected.user,
      po_salony: 0,
      po_salon_demo: 1,
      po_konto_demo: 1,
      kolejka_sms_dostawcy: 4,
    });
    for (const row of report) expect(row.usuniete, row.tabela).toBe(expected[row.tabela]);

    // Niezależnie od warunków bloku: odcisk seeda demo (wiersze spoza demo) jest pusty
    // w każdej tabeli poza wyłączonymi.
    const others = await fingerprintOtherRows(db);
    for (const [table, { n }] of Object.entries(others)) {
      if (table === QUEUE) continue;
      expect(n, table).toBe(KEPT.includes(table) ? Number(keptBefore[table]!.split(":")[0]) : 0);
    }
    for (const table of KEPT.filter((t) => t !== QUEUE)) expect((await fullFingerprint(observer))[table], table).toBe(keptBefore[table]);
    // Kolejka: przed blokiem pusta, po nim identyfikatory SMS-ów salonów testowych (bez numeru i treści).
    expect(keptBefore[QUEUE]).toBe("0:");
    const queued = await observer.unsafe(
      "select provider_message_id, source from sms_provider_deletions order by provider_message_id nulls last",
    );
    expect(queued.map((r) => ({ ...r }))).toEqual([
      { provider_message_id: `it-${RUN}-1`, source: "test_data_deleted" },
      { provider_message_id: `it-${RUN}-2`, source: "test_data_deleted" },
      { provider_message_id: null, source: "test_data_deleted" },
      { provider_message_id: null, source: "test_data_deleted" },
    ]);

    expect(await readout1a(observer)).toEqual({ salony: 0, wizyty: 0, klienci: 0, akceptacje: 0, salon_demo: 1 });
    expect(await fingerprintDemo(observer)).toEqual(demoBefore);
    const [left] = await observer.unsafe(`
      select (select count(*) from "user")::int as users,
             (select count(*) from "user" where id = '${DEMO_OWNER_USER_ID}')::int as demo_user,
             (select count(*) from account where user_id = '${DEMO_OWNER_USER_ID}')::int as demo_account,
             (select count(*) from verification where id = '${DEMO_OWNER_VERIFICATION_ID}')::int as demo_verification,
             (select count(*) from session where id = '${DEMO_SESSION_ID}')::int as demo_session,
             (select count(*) from favorite_salons)::int as favorites,
             (select count(*) from temporary_access)::int as temporary_access`);
    expect(left).toEqual({ users: 1, demo_user: 1, demo_account: 1, demo_verification: 1, demo_session: 1, favorites: 0, temporary_access: 0 });
  });

  it("ponowne uruchomienie po usunięciu: 0 usuniętych, próba też zielona", async () => {
    const before = await fullFingerprint(observer);
    for (const text of [PRODUCTION, REHEARSAL]) {
      const { summary, report } = await runBlock(text);
      expect(summary).toMatchObject({ salony_poza_demo_przed: 0, konta_poza_demo_przed: 0, usuniete_razem: 0, po_salon_demo: 1 });
      expect(report.every((row) => row.usuniete === 0 && row.do_usuniecia === 0)).toBe(true);
    }
    expect(await fullFingerprint(observer)).toEqual(before);
  });
});

/** Liczba i skrót wierszy salonu demo i konta demo w tabelach, które je mają wprost. */
async function fingerprintDemo(sql: Sql): Promise<Record<string, string>> {
  const scoped: Array<[table: string, where: string]> = [
    ["salons", `id = '${DEMO_SALON_ID}'`],
    ["user", `id = '${DEMO_OWNER_USER_ID}'`],
    ["account", `user_id = '${DEMO_OWNER_USER_ID}'`],
    ["clients", `salon_id = '${DEMO_SALON_ID}'`],
    ["employees", `salon_id = '${DEMO_SALON_ID}'`],
    ["services", `salon_id = '${DEMO_SALON_ID}'`],
    ["appointments", `salon_id = '${DEMO_SALON_ID}'`],
    ["reviews", `salon_id = '${DEMO_SALON_ID}'`],
    ["products", `salon_id = '${DEMO_SALON_ID}'`],
    ["promotions", `salon_id = '${DEMO_SALON_ID}'`],
    ["salon_subscriptions", `salon_id = '${DEMO_SALON_ID}'`],
  ];
  const out: Record<string, string> = {};
  for (const [table, where] of scoped) {
    const [row] = await sql.unsafe(
      `select count(*)::int as n, coalesce(md5(string_agg(md5(t::text), ',' order by md5(t::text))), '') as h from public."${table}" t where ${where}`,
    );
    out[table] = `${row!.n}:${row!.h}`;
  }
  return out;
}
