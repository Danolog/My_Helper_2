/**
 * Rabat pilotażowy (kupon 50% na 6 opłat) na PRAWDZIWYM Postgresie.
 *
 * Prawo do rabatu liczy `pilotDiscountFor` z wierszy subskrypcji salonu,
 * a te same wiersze czyta `GET /api/subscriptions/current` (pole
 * `pilotDiscount`) i trasa zakupu (kupon w sesji Checkout). Atrapa nie złapie
 * pominięcia kolumny `pilot_set_at` albo `pilot_ends_at` w odczycie
 * repozytorium salonu ani wierszy innych statusów niewidocznych pod RLS.
 *
 * Sprawdza: pilotaż trwa → rabat; 30. dzień po końcu → rabat, 31. → brak;
 * pilotaż + wcześniejszy anulowany wiersz z prawdziwą subskrypcją Stripe →
 * brak (rabat raz na salon); salon bez pilotażu → brak.
 *
 * Atrapy: sesja właściciela, logger. Baza z `INTEGRATION_POSTGRES_URL` +
 * ochrona hosta (`pg-harness.ts`); własne wiersze z prefiksem `it-pdisc-`,
 * sprzątane w `afterAll`.
 *
 * Uruchomienie (tylko CI albo lokalny Docker): `pnpm test:pg -- __tests__/pg/pilot-discount.pg.test.ts`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GET as currentSubscription } from "@/app/api/subscriptions/current/route";
import { addDaysToDayKey, dayKeyInSalonZone, salonDayEnd } from "@/lib/salon-clock";
import { salonSubscriptions, salons, subscriptionPlans, user } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { pilotDiscountFor } from "@/lib/subscription-predicates";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const session = vi.hoisted(() => ({ salonId: "" }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => ({ user: { id: "it-pdisc-owner" } }),
  isAuthError: () => false,
}));
vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: async () => session.salonId }));

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-pdisc-${RUN}`;
const DAY_MS = 86_400_000;
let salonId = "";
let basicPlanId = "";
let createdBasicPlan = false;

/** Koniec dnia (Warszawa) `days` dni przed dzisiejszym. */
function dayEndAgo(days: number): Date {
  return salonDayEnd(addDaysToDayKey(dayKeyInSalonZone(new Date()), -days));
}

async function insertRow(values: Partial<typeof salonSubscriptions.$inferInsert>) {
  await h!.db.insert(salonSubscriptions).values({ salonId, planId: basicPlanId, status: "trialing", ...values });
}

function pilot(endsAt: Date) {
  return {
    pilotEndsAt: endsAt,
    pilotSetAt: new Date(endsAt.getTime() - 60 * DAY_MS),
    pilotAcceptedOn: dayKeyInSalonZone(new Date(endsAt.getTime() - 61 * DAY_MS)),
  };
}

/** Prawo do rabatu z wierszy przeczytanych przez repozytorium salonu i z odpowiedzi /current. */
async function discountEverywhere() {
  const now = new Date();
  const rows = await forSalon(salonId).raw((tx) =>
    tx.select().from(salonSubscriptions).where(eq(salonSubscriptions.salonId, salonId))
  );
  const res = await currentSubscription();
  const body = (await res.json()) as { pilotDiscount: { eligible: boolean } };
  return { fromRows: pilotDiscountFor(rows, now).eligible, current: body.pilotDiscount.eligible };
}

const suite = h ? describe : describe.skip;

suite("rabat pilotażowy — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values({ id: OWNER, name: "IT pdisc", email: `${OWNER}@example.invalid` });
    const [s] = await db.insert(salons).values({ name: `IT pdisc ${RUN}`, ownerId: OWNER }).returning();
    salonId = s!.id;
    session.salonId = salonId;
    const [basic] = await db.select().from(subscriptionPlans).where(eq(subscriptionPlans.slug, "basic"));
    if (basic) {
      basicPlanId = basic.id;
    } else {
      const [created] = await db
        .insert(subscriptionPlans)
        .values({ name: "Basic", slug: "basic", priceMonthly: "49.00" })
        .returning();
      basicPlanId = created!.id;
      createdBasicPlan = true;
    }
  });

  afterEach(async () => {
    await h!.db.delete(salonSubscriptions).where(eq(salonSubscriptions.salonId, salonId));
  });

  afterAll(async () => {
    if (!h) return;
    const db = h.db;
    if (salonId) await db.delete(salons).where(eq(salons.id, salonId));
    if (createdBasicPlan) await db.delete(subscriptionPlans).where(eq(subscriptionPlans.id, basicPlanId));
    await db.delete(user).where(eq(user.id, OWNER));
    await h.end();
  });

  it("pilotaż trwa → rabat (odczyt repozytorium = /current)", async () => {
    const end = new Date(Date.now() + 20 * DAY_MS);
    await insertRow({ trialEndsAt: end, ...pilot(end) });
    expect(await discountEverywhere()).toEqual({ fromRows: true, current: true });
  });

  it("30. dzień po końcu pilotażu (okres próbny wygasł) → rabat; 31. → brak", async () => {
    const end30 = dayEndAgo(30);
    await insertRow({ trialEndsAt: end30, ...pilot(end30) });
    expect(await discountEverywhere()).toEqual({ fromRows: true, current: true });

    await h!.db.delete(salonSubscriptions).where(eq(salonSubscriptions.salonId, salonId));
    const end31 = dayEndAgo(31);
    await insertRow({ trialEndsAt: end31, ...pilot(end31) });
    expect(await discountEverywhere()).toEqual({ fromRows: false, current: false });
  });

  it("pilotaż + wcześniejszy anulowany wiersz z prawdziwą subskrypcją Stripe → brak rabatu (drugi zakup)", async () => {
    await insertRow({
      status: "canceled",
      stripeSubscriptionId: `sub_itpdisc${RUN}`,
      currentPeriodEnd: new Date(Date.now() - 5 * DAY_MS),
      createdAt: new Date(Date.now() - 90 * DAY_MS),
    });
    const end = new Date(Date.now() + 10 * DAY_MS);
    await insertRow({ trialEndsAt: end, ...pilot(end) });
    expect(await discountEverywhere()).toEqual({ fromRows: false, current: false });
  });

  it("salon bez pilotażu → brak rabatu", async () => {
    await insertRow({ trialEndsAt: new Date(Date.now() + 10 * DAY_MS) });
    expect(await discountEverywhere()).toEqual({ fromRows: false, current: false });
  });
});
