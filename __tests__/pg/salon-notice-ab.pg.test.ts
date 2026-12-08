/**
 * Informacja salonu hostowana przez MyHelpera na PRAWDZIWYM Postgresie — salony A i B (PR #789).
 *
 * Salon A zaakceptował informację (settingsJson.hostedNotice) i ma komplet danych sprzedaży bonów
 * bez własnego adresu klauzuli. Salon B ma te same dane, ale bez akceptacji.
 *
 * Dowody:
 * 1. resolveSalonPrivacyNotice: A → pełny adres https `/salons/<A>/klauzula` (źródło hosted),
 *    B → null; adres A nie zawiera id B i odwrotnie.
 * 2. Strona /salons/<id>/klauzula: A → treść z danymi A (bez danych B), B → 404 (notFound),
 *    bez żadnego HTML; dane A nie wyciekają w odpowiedzi dla id B.
 * 3. Bony: voucherSaleState(B) = seller_data_missing (brak klauzuli), voucherSaleOffer(B) też;
 *    voucherSaleOffer(A).seller.privacyNoticeUrl = pełny adres hostowany A.
 * 4. Odczyt nic nie zapisuje: ustawienia A i B po wszystkich odczytach bez zmian.
 * 5. Salon A tylko do odczytu (recenzja Ryana #789): zamówienie i oferta bonu A dają
 *    seller_data_missing, a lista kontrolna panelu pokazuje brak klauzuli.
 *
 * Bony czytają dostęp salonu w swojej transakcji z prawdziwej tabeli subskrypcji (recenzja Leo
 * #791): salon A ma okres próbny w toku, a w teście 5 okres próbny po terminie.
 *
 * Mocki: logger, next/navigation (notFound rzuca jak w Next), dostęp salonu dla resolvera i strony
 * (pełny, poza salonami z `access.readOnlySalons`).
 * Baza, RLS, kontekst salonu (forSalon) — prawdziwe.
 * Dane: użytkownicy it-klz3-…; salony sprzątane w afterAll.
 * Uruchomienie: pnpm test:pg (adres bazy jak w vitest.pg.config.ts); wymaga bazy po db:migrate.
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CURRENT_SALON_NOTICE_TEMPLATE } from "@/lib/legal/salon-notice";
import { salonSubscriptions, salons, subscriptionPlans, user } from "@/lib/schema";
import { VOUCHER_BLIK_CONSENT_VERSION } from "@/lib/vouchers/sale-texts";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const nav = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("next/navigation", () => ({ notFound: nav.notFound }));
const access = vi.hoisted(() => ({ readOnlySalons: new Set<string>() }));
// Ta atrapa wygrywa z setup-salon-write-access.ts: test 5 steruje trybem tylko do odczytu.
vi.mock("@/lib/salon-write-access", () => ({
  requireWritableSalon: vi.fn(async () => null),
  isOnlineBookingOpen: vi.fn(async (salonId: string) => !access.readOnlySalons.has(salonId)),
  salonFullAccessEndedAt: vi.fn(async () => null),
  readSalonWriteAccess: vi.fn(async (salonId: string) => ({ mode: access.readOnlySalons.has(salonId) ? "read_only" : "full" })),
}));

const { resolveSalonPrivacyNotice } = await import("@/lib/server/salon-privacy-notice");
const { voucherSaleOffer, voucherSaleReadiness, voucherSaleState } = await import("@/lib/server/vouchers");
const { forSalon } = await import("@/lib/server/repository");
const Page = (await import("@/app/(client)/salons/[id]/klauzula/page")).default;

const ORIGIN = "https://app.example.invalid";
const RUN = randomUUID().slice(0, 8);
const OWNER_A = "it-klz3-a-" + RUN;
const OWNER_B = "it-klz3-b-" + RUN;
const ids = { salonA: "", salonB: "", planId: "" };
const DAY_MS = 24 * 60 * 60 * 1000;

/** Koniec okresu próbnego salonu A (dostęp czytany przez bony w ich transakcji). */
async function setTrialEndA(trialEndsAt: Date): Promise<void> {
  await h!.db.update(salonSubscriptions).set({ trialEndsAt }).where(eq(salonSubscriptions.salonId, ids.salonA));
}

const LEGAL_A = "Anna Kowalska Studio Ania";
const LEGAL_B = "Beata Nowak Salon Beata";
const ADDRESS_A = "ul. Testowa 1, 00-001 Warszawa";
const ADDRESS_B = "ul. Próbna 2, 00-002 Kraków";

/** Komplet danych sprzedaży bonów bez klauzuli (NIP z poprawną sumą kontrolną, dane fikcyjne). */
function saleSettings(legalName: string): Record<string, unknown> {
  return {
    modules: { giftVouchers: true },
    nip: "1234563218",
    sellerLegalName: legalName,
    vouchers: { blikPhone: "+48500600700", blikConsentAt: "2026-12-07T10:00:00.000Z", blikConsentVersion: VOUCHER_BLIK_CONSENT_VERSION },
  };
}

const SETTINGS_B = saleSettings(LEGAL_B);
let SETTINGS_A: Record<string, unknown> = {};

async function settingsOf(salonId: string): Promise<unknown> {
  const [row] = await h!.db.select({ s: salons.settingsJson }).from(salons).where(eq(salons.id, salonId));
  return row?.s ?? null;
}

/** Strona jak w Next: HTML albo "404" (notFound). */
async function renderPage(salonId: string): Promise<{ status: 200; html: string } | { status: 404 }> {
  try {
    const element = await Page({ params: Promise.resolve({ id: salonId }) });
    return { status: 200, html: renderToStaticMarkup(element) };
  } catch (e) {
    if (e instanceof Error && e.message === "NEXT_NOT_FOUND") return { status: 404 };
    throw e;
  }
}

const suite = h ? describe : describe.skip;

suite("informacja salonu hostowana: resolver, strona i bony — salony A i B na prawdziwym Postgresie", () => {
  beforeAll(async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT klz3 A", email: OWNER_A + "@example.invalid" },
      { id: OWNER_B, name: "IT klz3 B", email: OWNER_B + "@example.invalid" },
    ]);
    const [a] = await db
      .insert(salons)
      .values({ name: "IT klz3 A " + RUN, email: "a-" + RUN + "@example.invalid", address: ADDRESS_A, ownerId: OWNER_A })
      .returning();
    const [b] = await db
      .insert(salons)
      .values({ name: "IT klz3 B " + RUN, email: "b-" + RUN + "@example.invalid", address: ADDRESS_B, ownerId: OWNER_B })
      .returning();
    ids.salonA = a!.id;
    ids.salonB = b!.id;
    SETTINGS_A = {
      ...saleSettings(LEGAL_A),
      hostedNotice: { templateId: CURRENT_SALON_NOTICE_TEMPLATE, acceptedAt: "2026-12-01T10:00:00.000Z", acceptedBy: OWNER_A },
    };
    await db.update(salons).set({ settingsJson: SETTINGS_A }).where(eq(salons.id, ids.salonA));
    await db.update(salons).set({ settingsJson: SETTINGS_B }).where(eq(salons.id, ids.salonB));
    const [plan] = await db
      .insert(subscriptionPlans)
      .values({ name: "IT klz3", slug: "it-klz3-" + RUN, priceMonthly: "49.00" })
      .returning();
    ids.planId = plan!.id;
    await db.insert(salonSubscriptions).values({
      salonId: ids.salonA,
      planId: ids.planId,
      status: "trialing",
      trialEndsAt: new Date(Date.now() + 7 * DAY_MS),
    });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    if (!h) return;
    try {
      const salonIds = [ids.salonA, ids.salonB].filter(Boolean);
      // Salon kaskadą zabiera subskrypcję; plan (restrict) potem.
      if (salonIds.length > 0) await h.db.delete(salons).where(inArray(salons.id, salonIds));
      if (ids.planId) await h.db.delete(subscriptionPlans).where(eq(subscriptionPlans.id, ids.planId));
      await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  it("resolver: A → pełny adres hostowany A, B → null", async () => {
    const a = await resolveSalonPrivacyNotice(ids.salonA);
    expect(a).toEqual({ url: ORIGIN + "/salons/" + ids.salonA + "/klauzula", source: "hosted" });
    expect(a!.url).not.toContain(ids.salonB);

    expect(await resolveSalonPrivacyNotice(ids.salonB)).toBeNull();
  });

  it("strona: A → treść z danymi A, B → 404 bez HTML i bez danych A", async () => {
    const a = await renderPage(ids.salonA);
    expect(a.status).toBe(200);
    if (a.status !== 200) return;
    expect(a.html).toContain(LEGAL_A);
    expect(a.html).toContain("a-" + RUN + "@example.invalid");
    expect(a.html).not.toContain(LEGAL_B);
    expect(a.html).not.toContain("b-" + RUN + "@example.invalid");
    expect(a.html).not.toContain(ids.salonB);

    nav.notFound.mockClear();
    const b = await renderPage(ids.salonB);
    expect(b).toEqual({ status: 404 });
    expect(nav.notFound).toHaveBeenCalledTimes(1);
  });

  it("bony: B → seller_data_missing, oferta A z pełnym adresem hostowanym A", async () => {
    const stateB = await forSalon(ids.salonB).raw((tx) => voucherSaleState(tx, ids.salonB));
    expect(stateB).toEqual({ ok: false, reason: "seller_data_missing" });
    expect(await voucherSaleOffer(ids.salonB)).toEqual({ ok: false, reason: "seller_data_missing" });

    const offerA = await voucherSaleOffer(ids.salonA);
    expect(offerA.ok).toBe(true);
    if (!offerA.ok) return;
    expect(offerA.seller.privacyNoticeUrl).toBe(ORIGIN + "/salons/" + ids.salonA + "/klauzula");
    expect(offerA.seller.address).toBe(ADDRESS_A);
  });

  it("A tylko do odczytu: bez adresu hostowanego, sprzedaż bonów A stoi, panel pokazuje brak klauzuli", async () => {
    access.readOnlySalons.add(ids.salonA);
    await setTrialEndA(new Date(Date.now() - DAY_MS));
    try {
      const stateA = await forSalon(ids.salonA).raw((tx) => voucherSaleState(tx, ids.salonA));
      expect(stateA).toEqual({ ok: false, reason: "seller_data_missing" });
      expect(await voucherSaleOffer(ids.salonA)).toEqual({ ok: false, reason: "seller_data_missing" });
      expect(await voucherSaleReadiness(ids.salonA)).toMatchObject({ found: true, missing: expect.arrayContaining(["privacy_notice"]) });
      expect(await resolveSalonPrivacyNotice(ids.salonA)).toBeNull();
    } finally {
      access.readOnlySalons.delete(ids.salonA);
      await setTrialEndA(new Date(Date.now() + 7 * DAY_MS));
    }
    expect(await voucherSaleOffer(ids.salonA)).toMatchObject({ ok: true });
    expect(await resolveSalonPrivacyNotice(ids.salonA)).toEqual({
      url: ORIGIN + "/salons/" + ids.salonA + "/klauzula",
      source: "hosted",
    });
  });

  it("odczyty nic nie zapisują: ustawienia A i B bez zmian, bez privacyNoticeUrl", async () => {
    expect(await settingsOf(ids.salonA)).toEqual(SETTINGS_A);
    expect(await settingsOf(ids.salonB)).toEqual(SETTINGS_B);
    expect(await settingsOf(ids.salonA)).not.toHaveProperty("privacyNoticeUrl");
  });
});
