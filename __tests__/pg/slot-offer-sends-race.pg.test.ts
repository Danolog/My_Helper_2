/**
 * Wyścig dwóch wysyłek powiadomień o okienku tej samej doby na PRAWDZIWYM Postgresie:
 * limit 1 wiadomości na dobę salonu do jednej karty pilnuje
 * indeks unikalny `slot_offer_sends_client_day_uq` (salon_id, client_id, salon_day), nie
 * odczyt licznika. Licznik tygodnia czytany w READ COMMITTED nie widzi niezatwierdzonego
 * wiersza drugiej transakcji — rozstrzyga dopiero zapis śladu.
 *
 * Przypadki (`notifySlotOffer` pod rolą aplikacji przez `forSalon`):
 * 1. obserwator trzyma niezatwierdzony ślad tej doby; wysyłka staje na indeksie (bariera:
 *    `pg_blocking_pids`, bez uśpień na czas); obserwator zatwierdza → wysyłka liczy limit,
 *    bez e-maila, jeden ślad;
 * 2. to samo, ale obserwator wycofuje → wysyłka zapisuje ślad i wysyła jeden e-mail;
 * 3. dwie wysyłki naraz (`Promise.all`) → razem jeden ślad i jeden e-mail.
 *
 * Atrapy: `sendEmail` (licznik wywołań), moduły salonu (lista oczekujących włączona),
 * godziny ciszy (wyłączone), logger. Baza, RLS, zgoda i `forSalon` prawdziwe.
 * Dane: konto `it-sor-…`, salon, karta z adresem, wpis listy oczekujących, potwierdzona
 * zgoda „okienka” na e-mail. Salon usuwany w `afterAll` (kaskada).
 *
 *   pnpm test:pg (adres bazy jak w vitest.pg.config.ts)
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { grantConsentsInTx } from "@/lib/consents/registry";
import { dayKeyInSalonZone } from "@/lib/salon-clock";
import { clients, salons, slotOfferSends, user, waitingList } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { SLOT_OFFER_EMAIL_TEMPLATE_VERSION } from "@/lib/slot-notifications/constants";
import { notifySlotOffer, type NotifySlotOfferResult } from "@/lib/slot-notifications/send";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

const m = vi.hoisted(() => ({ sendEmail: vi.fn() }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/server/system/db-system", () => ({
  get dbSystem() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: m.sendEmail,
}));
vi.mock("@/lib/server/modules", () => ({
  getSalonModules: vi.fn(async () => ({ waitingList: true, favoriteSalons: false })),
}));
vi.mock("@/lib/waiting-list", () => ({ isWaitingListSmsQuietTime: () => false }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const suite = h ? describe : describe.skip;

type Reserved = {
  unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly Record<string, unknown>[]>;
  release: () => void;
};

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-sor-${RUN}`;
const EMAIL = `it-sor-${RUN}@example.invalid`;
const ids = { salon: "", client: "", consent: "" };

/** Chwila startu żądania w godzinach pracy (11:00 w Warszawie); doba salonu z niej. */
const NOW = new Date("2097-06-05T09:00:00Z");
const SALON_DAY = dayKeyInSalonZone(NOW);
const BARRIER_TIMEOUT_MS = 10_000;

function notify(): Promise<NotifySlotOfferResult> {
  return notifySlotOffer({
    salon: { id: ids.salon, name: `IT sor ${RUN}`, slug: null },
    slot: { date: SALON_DAY, time: "14:00", serviceId: null, employeeId: null },
    serviceName: null,
    sentBy: OWNER,
    now: NOW,
  });
}

const tracesOfDay = () =>
  h!.db.select({ id: slotOfferSends.id }).from(slotOfferSends).where(eq(slotOfferSends.salonId, ids.salon));

/**
 * Czeka, aż jakaś sesja stoi za blokadą transakcji `pid` (wysyłka na indeksie dobowym).
 * Wysyłka zakończona przed barierą przerywa test jej wynikiem.
 */
async function waitUntilBlockedBy(pid: number, pending: Promise<unknown>): Promise<void> {
  let settled: unknown = null;
  void pending.then((r) => (settled = r ?? "settled"), (e) => (settled = e));
  const deadline = Date.now() + BARRIER_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (settled !== null) throw new Error(`Wysyłka skończyła się przed barierą: ${JSON.stringify(settled)}`);
    const rows = (await h!.observer.unsafe(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))",
      [pid]
    )) as unknown as Array<{ n: number }>;
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Wysyłka nie stanęła na indeksie dobowym w wyznaczonym czasie");
}

/** Obserwator (rola migracji) z niezatwierdzonym śladem tej doby; zwraca połączenie i pid. */
async function holdTraceOfDay(): Promise<{ c: Reserved; pid: number }> {
  const c = (await h!.observer.reserve()) as unknown as Reserved;
  await c.unsafe("BEGIN");
  await c.unsafe(
    `INSERT INTO slot_offer_sends (salon_id, client_id, consent_id, channel, slot_start, salon_day, sent_by, template_version)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'email', $4::timestamptz, $5, $6, $7)`,
    [ids.salon, ids.client, ids.consent, NOW.toISOString(), SALON_DAY, OWNER, SLOT_OFFER_EMAIL_TEMPLATE_VERSION]
  );
  const [row] = await c.unsafe("SELECT pg_backend_pid() AS pid");
  return { c, pid: Number((row as { pid: number }).pid) };
}

suite("slot_offer_sends — wyścig wysyłek tej samej doby (indeks dobowy)", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values({ id: OWNER, name: "IT sor", email: `${OWNER}-owner@example.invalid` });
    const [salon] = await db.insert(salons).values({ name: `IT sor ${RUN}`, ownerId: OWNER }).returning();
    ids.salon = salon!.id;
    const [card] = await db
      .insert(clients)
      .values({ salonId: ids.salon, firstName: "IT", lastName: "Okienko", email: EMAIL })
      .returning({ id: clients.id });
    ids.client = card!.id;
    await db.insert(waitingList).values({ salonId: ids.salon, clientId: ids.client, source: "legacy" });
    const granted = await forSalon(ids.salon).raw((tx) =>
      grantConsentsInTx(tx, ids.salon, {
        clientId: ids.client,
        purpose: "okienka",
        channels: ["email"],
        source: "rezerwacja",
        recordedBy: null,
        contentVersion: "okienka.zgoda.v1",
        confirmed: true,
        contact: { phone: null, email: EMAIL },
      })
    );
    expect(granted.created).toBeGreaterThan(0);
    const consents = (await h!.observer.unsafe(
      "SELECT id FROM client_consents WHERE salon_id = $1::uuid AND client_id = $2::uuid AND channel = 'email'",
      [ids.salon, ids.client]
    )) as unknown as Array<{ id: string }>;
    expect(consents).toHaveLength(1);
    ids.consent = consents[0]!.id;
  });

  beforeEach(async () => {
    m.sendEmail.mockReset();
    m.sendEmail.mockResolvedValue({ success: true, notificationId: "n1" });
    // Rola migracji usuwa ślady poprzedniego przypadku (rola aplikacji nie ma DELETE).
    await h!.observer.unsafe("DELETE FROM slot_offer_sends WHERE salon_id = $1::uuid", [ids.salon]);
  });

  afterAll(async () => {
    if (!h) return;
    try {
      if (ids.salon) await h.db.delete(salons).where(eq(salons.id, ids.salon));
      await h.db.delete(user).where(eq(user.id, OWNER));
    } finally {
      await h.end();
    }
  });

  it("ślad tej doby zatwierdzony w trakcie → wysyłka czeka na indeks, liczy limit, bez e-maila", async () => {
    const { c, pid } = await holdTraceOfDay();
    let pending: Promise<NotifySlotOfferResult> | null = null;
    try {
      pending = notify();
      await waitUntilBlockedBy(pid, pending);
      await c.unsafe("COMMIT");
    } finally {
      if (!pending) await c.unsafe("ROLLBACK");
      c.release();
    }
    const result = await pending!;
    expect(result).toMatchObject({ candidates: 1, sent: 0, skippedLimit: 1, skippedNoConsent: 0 });
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(await tracesOfDay()).toHaveLength(1);
  });

  it("ślad tej doby wycofany w trakcie → wysyłka zapisuje własny ślad i wysyła jeden e-mail", async () => {
    const { c, pid } = await holdTraceOfDay();
    let pending: Promise<NotifySlotOfferResult> | null = null;
    try {
      pending = notify();
      await waitUntilBlockedBy(pid, pending);
    } finally {
      await c.unsafe("ROLLBACK");
      c.release();
    }
    const result = await pending!;
    expect(result).toMatchObject({ candidates: 1, sent: 1, skippedLimit: 0 });
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
    expect(m.sendEmail.mock.calls[0]![0]).toMatchObject({ to: EMAIL, salonId: ids.salon, clientId: ids.client });
    expect(await tracesOfDay()).toHaveLength(1);
  });

  it("dwie wysyłki naraz → razem jeden ślad i jeden e-mail", async () => {
    const results = await Promise.all([notify(), notify()]);
    expect(results.reduce((sum, r) => sum + r.sent, 0)).toBe(1);
    expect(results.reduce((sum, r) => sum + r.skippedLimit, 0)).toBe(1);
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
    expect(await tracesOfDay()).toHaveLength(1);
  });
});
