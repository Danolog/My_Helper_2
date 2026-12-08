/**
 * „Mam bon” (publiczny podgląd salda) na PRAWDZIWYM Postgresie, przez trasę
 * POST /api/salons/[id]/vouchers/check:
 * 1. bon własnego salonu: saldo brutto, ważność, stan; odpowiedź bez imienia obdarowanej, danych
 *    kupującej, dedykacji, id bonu i kodu; saldo bez zmian (podgląd nic nie zapisuje);
 * 2. izolacja: kod bonu salonu B w salonie A → ta sama odpowiedź 404 co nieznany kod;
 * 3. moduł bonów wyłączony → 403, także dla kodu istniejącego bonu tego salonu;
 * 4. limit równoległy: 3 × limit równoległych prób z jednego adresu → do bazy dochodzi dokładnie
 *    limit, reszta 429; 3 × próg z różnych adresów w jednym salonie → dokładnie próg. Licznik salonu
 *    ma w teście próg wstrzyknięty przez fabrykę (50), bo produkcyjne 1000 × 3 transakcji w CI
 *    byłoby wolne i niestabilne; stałą produkcyjną pilnuje test jednostkowy.
 *
 * Mocki: logger, dostęp salonu (sprzedaż w przygotowaniu danych). Baza, RLS i rola aplikacji —
 * prawdziwe. Liczniki w pamięci procesu (Upstash wyłączony w teście).
 * Dane: użytkownicy `it-mambon-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/vouchers-balance-check.pg.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
const SALON_TEST_LIMIT = vi.hoisted(() => 50);
vi.mock("@/lib/server/voucher-code-attempts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/server/voucher-code-attempts")>();
  return { ...actual, consumePublicVoucherCheckSalonAttempt: actual.createPublicVoucherCheckSalonLimiter(SALON_TEST_LIMIT) };
});
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async () => true),
  salonFullAccessEndedAt: vi.fn(async () => null),
  readSalonWriteAccess: vi.fn(async () => ({ mode: "full" })),
}));

import { POST } from "@/app/api/salons/[id]/vouchers/check/route";
import { salons, user, voucherDefinitions, voucherEvents, vouchers } from "@/lib/schema";
import {
  VOUCHER_PUBLIC_CHECK_IP_LIMIT,
  resetVoucherCodeAttemptsForTests,
} from "@/lib/server/voucher-code-attempts";
import { issueVoucher, markVoucherPayment } from "@/lib/server/vouchers";

const RUN = randomUUID().slice(0, 8);
const OWNERS = ["a", "b", "c"].map((s) => `it-mambon-${RUN}-${s}`);
const [OWNER_A, OWNER_B, OWNER_C] = OWNERS as [string, string, string];
const ids = { salonA: "", salonB: "", salonC: "", defA: "", defB: "" };

/** Unikalny niepowtarzalny kod w poprawnym formacie, którego nie ma żaden bon (losowy, 80 bitów). */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function unknownCode(): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += ALPHABET[Math.floor(Math.random() * 32)];
  return s;
}

const SALE_READY = {
  address: "ul. Testowa 1, 00-001 Warszawa",
  email: "salon@example.invalid",
  settingsJson: {
    modules: { giftVouchers: true },
    nip: "1234563218",
    sellerLegalName: "Anna Testowa Salon Testowy",
    privacyNoticeUrl: "https://example.invalid/rodo",
    vouchers: { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: "2026-12-07" },
  },
};

let ipCounter = Math.floor(Math.random() * 60_000);
/** Kolejny unikalny adres z 198.18.0.0/15 (zakres testowy RFC 2544). */
function nextIp(): string {
  const n = ipCounter++ % 131_072;
  return `198.${18 + (n >> 16)}.${(n >> 8) & 255}.${n & 255}`;
}

const check = (salonId: string, code: string, ip = nextIp()) =>
  POST(
    new Request(`http://localhost/api/salons/${salonId}/vouchers/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ code }),
    }),
    { params: Promise.resolve({ id: salonId }) }
  );

/** Opłacony bon salonu (200 zł brutto) z imieniem obdarowanej i dedykacją. */
async function paid(salonId: string, definitionId: string, ownerId: string) {
  const actor = { kind: "staff", userId: ownerId } as const;
  const r = await issueVoucher(salonId, {
    definitionId,
    buyerName: "Anna Kupująca",
    buyerEmail: `kupujaca-${randomUUID().slice(0, 8)}@example.invalid`,
    recipientName: "Obdarowana Ola",
    dedication: "Sto lat od Ani",
    actor,
  });
  if (!r.ok) throw new Error(`issueVoucher: ${r.error}`);
  const m = await markVoucherPayment(salonId, r.voucherId, actor);
  if (!m.ok) throw new Error(`markVoucherPayment: ${m.error}`);
  return { voucherId: r.voucherId, code: m.code };
}

const suite = h ? describe : describe.skip;

suite("„mam bon” — publiczny podgląd salda na prawdziwej bazie", () => {
  beforeAll(async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    vi.stubEnv("VERCEL", "");
    const db = h!.db;
    for (const id of OWNERS) await db.insert(user).values({ id, name: "IT mam bon", email: `${id}@example.invalid` });
    const salon = async (name: string, ownerId: string) =>
      (await db.insert(salons).values({ name: `IT mambon ${name} ${RUN}`, ownerId, ...SALE_READY }).returning())[0]!.id;
    ids.salonA = await salon("A", OWNER_A);
    ids.salonB = await salon("B", OWNER_B);
    ids.salonC = await salon("C", OWNER_C);
    const def = async (salonId: string, createdBy: string) =>
      (
        await db
          .insert(voucherDefinitions)
          .values({ salonId, kind: "amount", name: "Bon 200 zł", grossAmountGr: 20000, vatRate: "23", validityMonths: 12, createdBy })
          .returning()
      )[0]!.id;
    ids.defA = await def(ids.salonA, OWNER_A);
    ids.defB = await def(ids.salonB, OWNER_B);
  });

  beforeEach(() => resetVoucherCodeAttemptsForTests());

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!h) return;
    const all = [ids.salonA, ids.salonB, ids.salonC].filter(Boolean);
    if (all.length > 0) await h.db.delete(salons).where(inArray(salons.id, all));
    await h.db.delete(user).where(inArray(user.id, OWNERS));
    await h.end();
  });

  it("1. bon własnego salonu: saldo brutto, ważność, stan; bez danych osób i kodu; nic nie zapisuje", async () => {
    const { voucherId, code } = await paid(ids.salonA, ids.defA, OWNER_A);
    const eventsBefore = await h!.db.select({ id: voucherEvents.id }).from(voucherEvents).where(eq(voucherEvents.voucherId, voucherId));

    const res = await check(ids.salonA, code.toLowerCase());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.usable).toBe(true);
    expect(body.data.voucher).toMatchObject({ title: expect.any(String), kind: "amount", status: "active", balanceGr: 20000, serviceName: null });
    expect(Object.keys(body.data.voucher).sort()).toEqual(["balanceGr", "kind", "serviceName", "status", "title", "validUntil"]);
    const text = JSON.stringify(body);
    for (const secret of ["Obdarowana", "Ola", "Kupująca", "kupujaca-", "Sto lat", voucherId, code, code.replace(/-/g, "")]) {
      expect(text).not.toContain(secret);
    }

    const [after] = await h!.db.select({ balanceGr: vouchers.balanceGr, status: vouchers.status }).from(vouchers).where(eq(vouchers.id, voucherId));
    expect(after).toEqual({ balanceGr: 20000, status: "active" });
    const eventsAfter = await h!.db.select({ id: voucherEvents.id }).from(voucherEvents).where(eq(voucherEvents.voucherId, voucherId));
    expect(eventsAfter).toHaveLength(eventsBefore.length);
  });

  it("2. izolacja: bon salonu B w salonie A = ta sama odpowiedź 404 co nieznany kod", async () => {
    const { code } = await paid(ids.salonB, ids.defB, OWNER_B);
    const foreign = await check(ids.salonA, code);
    const unknown = await check(ids.salonA, unknownCode());
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(await foreign.json()).toEqual(await unknown.json());
    // W swoim salonie ten sam kod działa.
    expect((await check(ids.salonB, code)).status).toBe(200);
  });

  it("3. moduł bonów wyłączony → 403 także dla istniejącego bonu salonu", async () => {
    const { code } = await paid(ids.salonA, ids.defA, OWNER_A);
    await h!.db
      .update(salons)
      .set({ settingsJson: { ...SALE_READY.settingsJson, modules: { giftVouchers: false } } })
      .where(eq(salons.id, ids.salonA));
    try {
      const res = await check(ids.salonA, code);
      expect(res.status).toBe(403);
      expect(JSON.stringify(await res.json())).not.toContain("balanceGr");
    } finally {
      await h!.db.update(salons).set({ settingsJson: SALE_READY.settingsJson }).where(eq(salons.id, ids.salonA));
    }
  });

  it("4a. limit równoległy na adres: 3 × limit prób naraz → dokładnie limit odpowiedzi z bazy, reszta 429", async () => {
    const { code } = await paid(ids.salonA, ids.defA, OWNER_A);
    const ip = nextIp();
    const total = VOUCHER_PUBLIC_CHECK_IP_LIMIT * 3;
    const res = await Promise.all(Array.from({ length: total }, (_, i) => check(ids.salonA, i % 2 ? code : unknownCode(), ip)));
    const statuses = res.map((r) => r.status);
    expect(statuses.filter((s) => s !== 429)).toHaveLength(VOUCHER_PUBLIC_CHECK_IP_LIMIT);
    expect(statuses.filter((s) => s === 429)).toHaveLength(total - VOUCHER_PUBLIC_CHECK_IP_LIMIT);
    for (const r of res.filter((x) => x.status === 429)) expect(Number(r.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    // Udany podgląd też zużywa limit: kolejna próba z tego adresu z poprawnym kodem → 429.
    expect((await check(ids.salonA, code, ip)).status).toBe(429);
  });

  it("4b. limit równoległy na salon: 3 × limit prób z różnych adresów → dokładnie limit salonu", async () => {
    const total = SALON_TEST_LIMIT * 3;
    const res = await Promise.all(Array.from({ length: total }, () => check(ids.salonC, unknownCode())));
    const statuses = res.map((r) => r.status);
    expect(statuses.filter((s) => s === 404)).toHaveLength(SALON_TEST_LIMIT);
    expect(statuses.filter((s) => s === 429)).toHaveLength(total - SALON_TEST_LIMIT);
    // Inny salon ma własny licznik.
    expect((await check(ids.salonA, unknownCode())).status).toBe(404);
  });
});
