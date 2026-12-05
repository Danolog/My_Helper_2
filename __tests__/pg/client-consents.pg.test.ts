/**
 * Rejestr zgód klienta (`client_consents`, migracja 0025) na PRAWDZIWYM Postgresie:
 * 1. zapis i wycofanie przez forSalon (rola aplikacji + RLS): drugi zapis tej samej aktywnej zgody
 *    nic nie dodaje (indeks aktywnych), ponowna zgoda po wycofaniu = nowy wiersz;
 * 2. rozdzielenie salonów: salon B nie widzi i nie wycofa zgody salonu A;
 * 3. wypisanie tokenem: wycofuje wszystkie kanały celu u klienta (źródło link), drugi raz ten sam
 *    wynik bez zmian w bazie, nieznany i źle zbudowany token → invalid;
 * 4. zgoda z rezerwacji: karta po numerze albo nowa karta, kanały sms (+ e-mail tylko zgodny z kartą);
 * 5. append-only pod rolą aplikacji: UPDATE treści dowodu i DELETE → 42501, cofnięcie wycofania
 *    (withdrawn_at = NULL bez withdrawn_source) → CHECK 23514;
 * 6. CHECK-i (23514) i unikalny token (23505) także dla roli migracji;
 * 7. usunięcie karty po wycofaniu: client_id = NULL (FK SET NULL), dowód zostaje; usunięcie karty
 *    z aktywną zgodą → 23514 (aktywna zgoda zawsze ma kartę).
 *
 * Mocki: logger. Baza, RLS, pula systemowa — prawdziwe.
 * Dane: konta `it-cc-…`; reszta kaskadą z salonów w `afterAll`.
 *
 *   pnpm test:pg (adres bazy jak w vitest.pg.config.ts)
 *
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  generateUnsubscribeToken,
  grantConsentsInTx,
  isConsentActive,
  listClientConsents,
  recordBookingSlotOffersConsent,
  withdrawByUnsubscribeToken,
  withdrawConsentsInTx,
} from "@/lib/consents/registry";
import { clientConsents, clients, salons, user } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { APP_ROLE, SALON_CONTEXT_VAR } from "../../scripts/db-rls-guard";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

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
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const suite = h ? describe : describe.skip;

type Conn = { unsafe: (query: string, params?: unknown[]) => PromiseLike<readonly unknown[]> };
type Reserved = Conn & { release: () => void };
type PgError = { code?: unknown; constraint_name?: unknown; message?: unknown };

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-cc-${RUN}-a`;
const OWNER_B = `it-cc-${RUN}-b`;
const STAFF = `it-cc-${RUN}-staff`;
const ids = { salonA: "", salonB: "" };

async function card(salonId: string, extra: { phone?: string; email?: string } = {}) {
  const [row] = await h!.db
    .insert(clients)
    .values({ salonId, firstName: "IT", lastName: "Zgoda", ...extra })
    .returning({ id: clients.id });
  return row!.id;
}

const grant = (salonId: string, clientId: string, channels: ("sms" | "email")[] = ["sms"]) =>
  forSalon(salonId).raw((tx) =>
    grantConsentsInTx(tx, salonId, {
      clientId,
      purpose: "okienka",
      channels,
      source: "rezerwacja",
      recordedBy: null,
      contentVersion: "okienka.zgoda.v1",
    })
  );

const rowsOf = (clientId: string) =>
  h!.db.select().from(clientConsents).where(eq(clientConsents.clientId, clientId));

/** Transakcja na zarezerwowanym połączeniu (rola migracji), zawsze wycofywana. */
async function inRolledBackTx(fn: (c: Conn) => Promise<void>): Promise<void> {
  const c = (await h!.observer.reserve()) as unknown as Reserved;
  try {
    await c.unsafe("BEGIN");
    await fn(c);
  } finally {
    await c.unsafe("ROLLBACK");
    c.release();
  }
}

/** Błąd polecenia w SAVEPOINT (transakcja zostaje używalna) albo null, gdy przeszło. */
async function failure(c: Conn, query: string, params?: unknown[]): Promise<PgError | null> {
  await c.unsafe("SAVEPOINT step");
  try {
    await c.unsafe(query, params);
    return null;
  } catch (e) {
    return e as PgError;
  } finally {
    await c.unsafe("ROLLBACK TO SAVEPOINT step");
  }
}

/** Polecenie pod rolą aplikacji z kontekstem salonu; efekty cofane. */
async function failureAsApp(c: Conn, salon: string, query: string, params?: unknown[]): Promise<PgError | null> {
  await c.unsafe("SAVEPOINT app");
  try {
    await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
    await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [salon]);
    await c.unsafe(query, params);
    return null;
  } catch (e) {
    return e as PgError;
  } finally {
    await c.unsafe("ROLLBACK TO SAVEPOINT app");
  }
}

/** Kod błędu Postgresa z błędu Drizzle (kod bywa w `cause`). */
function pgCode(e: unknown): string | undefined {
  let cur = e as { code?: string; cause?: unknown } | null;
  while (cur && !cur.code && cur.cause) cur = cur.cause as typeof cur;
  return cur?.code;
}

const INSERT =
  "INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, recorded_by, content_version, unsubscribe_token) " +
  "VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)";

suite("client_consents — prawdziwy Postgres (migracja 0025)", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values({ id: OWNER_A, name: "IT cc A", email: `${OWNER_A}@example.invalid` });
    await db.insert(user).values({ id: OWNER_B, name: "IT cc B", email: `${OWNER_B}@example.invalid` });
    const [a] = await db.insert(salons).values({ name: `IT cc A ${RUN}`, ownerId: OWNER_A }).returning();
    const [b] = await db.insert(salons).values({ name: `IT cc B ${RUN}`, ownerId: OWNER_B }).returning();
    ids.salonA = a!.id;
    ids.salonB = b!.id;
  });

  afterAll(async () => {
    if (!h) return;
    try {
      const salonIds = [ids.salonA, ids.salonB].filter(Boolean);
      // Kaskada z salonu zabiera zgody i karty (rola migracji omija brak DELETE roli aplikacji).
      if (salonIds.length > 0) await h.db.delete(salons).where(inArray(salons.id, salonIds));
      await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  it("1. zapis przez forSalon: dwa kanały, powtórka bez nowych wierszy, czas z bazy, token 43 znaki", async () => {
    const clientId = await card(ids.salonA, { phone: "+48500100200" });
    expect(await grant(ids.salonA, clientId, ["sms", "email"])).toEqual({ created: 2 });
    expect(await grant(ids.salonA, clientId, ["sms", "email"])).toEqual({ created: 0 });

    const rows = await rowsOf(clientId);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.salonId).toBe(ids.salonA);
      expect(r.unsubscribeToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(r.grantedAt).toBeInstanceOf(Date);
      expect(r.withdrawnAt).toBeNull();
    }
    expect(new Set(rows.map((r) => r.unsubscribeToken)).size).toBe(2);
    expect(await isConsentActive(ids.salonA, clientId, "okienka", "sms")).toBe(true);
    expect(await isConsentActive(ids.salonA, clientId, "publikacja_zdjecia", null)).toBe(false);
  });

  it("1b. wycofanie personelu: jeden raz (drugi = 0), ponowna zgoda = nowy wiersz, stary zostaje", async () => {
    const clientId = await card(ids.salonA);
    await grant(ids.salonA, clientId);
    const withdraw = () =>
      forSalon(ids.salonA).raw((tx) =>
        withdrawConsentsInTx(tx, ids.salonA, { clientId, purpose: "okienka", source: "personel", withdrawnBy: STAFF })
      );
    expect(await withdraw()).toBe(1);
    expect(await withdraw()).toBe(0);
    expect(await isConsentActive(ids.salonA, clientId, "okienka", "sms")).toBe(false);

    expect(await grant(ids.salonA, clientId)).toEqual({ created: 1 });
    const rows = await rowsOf(clientId);
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.withdrawnAt === null)).toHaveLength(1);
    const old = rows.find((r) => r.withdrawnAt !== null)!;
    expect(old.withdrawnSource).toBe("personel");
    expect(old.withdrawnBy).toBe(STAFF);
  });

  it("1c. publikacja zdjęcia: jeden wiersz bez kanału, z kontem personelu", async () => {
    const clientId = await card(ids.salonA);
    const r = await forSalon(ids.salonA).raw((tx) =>
      grantConsentsInTx(tx, ids.salonA, {
        clientId,
        purpose: "publikacja_zdjecia",
        channels: [],
        source: "personel",
        recordedBy: STAFF,
        contentVersion: "zdjecie.galeria.v1",
      })
    );
    expect(r).toEqual({ created: 1 });
    const [row] = await rowsOf(clientId);
    expect(row).toMatchObject({ purpose: "publikacja_zdjecia", channel: null, source: "personel", recordedBy: STAFF });
    expect(await isConsentActive(ids.salonA, clientId, "publikacja_zdjecia", null)).toBe(true);
  });

  it("2. rozdzielenie salonów: B nie widzi listy A, nie wycofa zgody A, nie zapisze zgody na kartę A", async () => {
    const clientId = await card(ids.salonA);
    await grant(ids.salonA, clientId);

    expect(await listClientConsents(ids.salonB, clientId)).toEqual([]);
    expect(await isConsentActive(ids.salonB, clientId, "okienka", "sms")).toBe(false);
    const withdrawn = await forSalon(ids.salonB).raw((tx) =>
      withdrawConsentsInTx(tx, ids.salonB, { clientId, purpose: "okienka", source: "personel", withdrawnBy: STAFF })
    );
    expect(withdrawn).toBe(0);
    expect(await isConsentActive(ids.salonA, clientId, "okienka", "sms")).toBe(true);
    // Zapis wiersza salonu A w kontekście B: odmowa polityki RLS (WITH CHECK).
    const denied = await forSalon(ids.salonB)
      .raw((tx) =>
        grantConsentsInTx(tx, ids.salonA, {
          clientId,
          purpose: "publikacja_zdjecia",
          channels: [],
          source: "personel",
          recordedBy: STAFF,
          contentVersion: "zdjecie.galeria.v1",
        })
      )
      .then(
        () => null,
        (e: unknown) => e
      );
    expect(pgCode(denied)).toBe("42501");
    expect(await listClientConsents(ids.salonA, clientId)).toHaveLength(1);
  });

  it("3. wypisanie tokenem: oba kanały wycofane (link), powtórka ten sam wynik, zły token → invalid", async () => {
    const clientId = await card(ids.salonA);
    await grant(ids.salonA, clientId, ["sms", "email"]);
    const [first] = await rowsOf(clientId);

    const r1 = await withdrawByUnsubscribeToken(first!.unsubscribeToken);
    expect(r1).toEqual({ status: "withdrawn", purpose: "okienka", salonName: `IT cc A ${RUN}` });
    const after = await rowsOf(clientId);
    expect(after.every((r) => r.withdrawnSource === "link" && r.withdrawnBy === null && r.withdrawnAt !== null)).toBe(true);
    const stamp = after.map((r) => r.withdrawnAt!.getTime()).sort();

    expect(await withdrawByUnsubscribeToken(first!.unsubscribeToken)).toEqual(r1);
    expect((await rowsOf(clientId)).map((r) => r.withdrawnAt!.getTime()).sort()).toEqual(stamp);

    expect(await withdrawByUnsubscribeToken(generateUnsubscribeToken())).toEqual({ status: "invalid" });
    expect(await withdrawByUnsubscribeToken("za-krotki")).toEqual({ status: "invalid" });
    expect(await withdrawByUnsubscribeToken(`${first!.unsubscribeToken.slice(0, 42)}%`)).toEqual({ status: "invalid" });
  });

  it("3b. wypisanie tokenem nie rusza innego celu ani innego klienta", async () => {
    const c1 = await card(ids.salonA);
    const c2 = await card(ids.salonA);
    await grant(ids.salonA, c1);
    await grant(ids.salonA, c2);
    await forSalon(ids.salonA).raw((tx) =>
      grantConsentsInTx(tx, ids.salonA, {
        clientId: c1,
        purpose: "publikacja_zdjecia",
        channels: [],
        source: "personel",
        recordedBy: STAFF,
        contentVersion: "zdjecie.galeria.v1",
      })
    );
    const [sms] = (await rowsOf(c1)).filter((r) => r.purpose === "okienka");
    await withdrawByUnsubscribeToken(sms!.unsubscribeToken);
    expect(await isConsentActive(ids.salonA, c1, "okienka", "sms")).toBe(false);
    expect(await isConsentActive(ids.salonA, c1, "publikacja_zdjecia", null)).toBe(true);
    expect(await isConsentActive(ids.salonA, c2, "okienka", "sms")).toBe(true);
  });

  it("4. zgoda z rezerwacji: gość z numerem karty → ta karta; nowy numer → nowa karta; e-mail tylko zgodny z kartą", async () => {
    const phone = `+4850${RUN.replace(/[^0-9]/g, "0").padEnd(7, "1").slice(0, 7)}`;
    const existing = await card(ids.salonA, { phone, email: "Karta@Example.invalid" });
    const same = await recordBookingSlotOffersConsent(ids.salonA, {
      kind: "guest",
      name: "Ala Nowak",
      phone,
      email: "karta@example.invalid",
    });
    expect(same).toMatchObject({ clientId: existing, createdCard: false, channels: ["sms", "email"], created: 2 });

    const other = await recordBookingSlotOffersConsent(ids.salonA, {
      kind: "guest",
      name: "Ola Kowalska",
      phone: "+48600999888",
      email: null,
    });
    expect(other.createdCard).toBe(true);
    expect(other.channels).toEqual(["sms"]);
    const [newCard] = await h!.db.select().from(clients).where(eq(clients.id, other.clientId));
    expect(newCard).toMatchObject({ salonId: ids.salonA, firstName: "Ola", lastName: "Kowalska", phone: "+48600999888" });

    const differentEmail = await recordBookingSlotOffersConsent(ids.salonA, {
      kind: "guest",
      name: "Ala Nowak",
      phone,
      email: "inny@example.invalid",
    });
    expect(differentEmail).toMatchObject({ clientId: existing, channels: ["sms"], created: 0 });
    // Karta salonu B z tym samym numerem nie jest brana pod uwagę w salonie A.
    const inB = await recordBookingSlotOffersConsent(ids.salonB, { kind: "guest", name: "Ala", phone, email: null });
    expect(inB.createdCard).toBe(true);
    expect(inB.clientId).not.toBe(existing);
  });

  it("5. append-only pod rolą aplikacji: UPDATE dowodu i DELETE → 42501; cofnięcie wycofania → 23514", async () => {
    const clientId = await card(ids.salonA);
    await grant(ids.salonA, clientId);
    const [row] = await rowsOf(clientId);
    const id = row!.id;
    await inRolledBackTx(async (c) => {
      for (const set of [
        "purpose = 'publikacja_zdjecia', channel = NULL",
        "channel = 'email'",
        "source = 'personel', recorded_by = 'x'",
        "content_version = 'okienka.zgoda.v2'",
        "granted_at = now() - interval '1 day'",
        "unsubscribe_token = repeat('a', 43)",
        "client_id = NULL",
        "salon_id = salon_id",
      ]) {
        const e = await failureAsApp(c, ids.salonA, `UPDATE client_consents SET ${set} WHERE id = $1::uuid`, [id]);
        expect(e?.code, set).toBe("42501");
      }
      expect((await failureAsApp(c, ids.salonA, "DELETE FROM client_consents WHERE id = $1::uuid", [id]))?.code).toBe("42501");
      expect((await failureAsApp(c, ids.salonA, "TRUNCATE client_consents"))?.code).toBe("42501");
      // Kolumny wycofania: wycofanie przechodzi; samo zerowanie withdrawn_at przy ustawionym źródle — CHECK pary.
      await c.unsafe("SAVEPOINT w");
      await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
      await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [ids.salonA]);
      await c.unsafe("UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'link' WHERE id = $1::uuid", [id]);
      const undo = await failure(c, "UPDATE client_consents SET withdrawn_at = NULL WHERE id = $1::uuid", [id]);
      expect(undo).toMatchObject({ code: "23514", constraint_name: "client_consents_withdrawal_pair" });
      await c.unsafe("ROLLBACK TO SAVEPOINT w");
    });
    const [kept] = await rowsOf(clientId);
    expect(kept).toEqual(row);
  });

  it("6. CHECK-i (23514) i unikalny token (23505) także dla roli migracji", async () => {
    const clientId = await card(ids.salonA);
    const tok = () => generateUnsubscribeToken();
    const ok = [ids.salonA, clientId, "okienka", "sms", "rezerwacja", null, "okienka.zgoda.v1"];
    const cases: Array<[string, unknown[], string]> = [
      ["cel spoza listy", [ids.salonA, clientId, "newsletter", "sms", "rezerwacja", null, "okienka.zgoda.v1", tok()], "client_consents_purpose_valid"],
      ["kanał spoza listy", [ids.salonA, clientId, "okienka", "push", "rezerwacja", null, "okienka.zgoda.v1", tok()], "client_consents_channel_valid"],
      ["okienka bez kanału", [ids.salonA, clientId, "okienka", null, "rezerwacja", null, "okienka.zgoda.v1", tok()], "client_consents_channel_by_purpose"],
      ["zdjęcie z kanałem", [ids.salonA, clientId, "publikacja_zdjecia", "sms", "personel", "x", "zdjecie.galeria.v1", tok()], "client_consents_channel_by_purpose"],
      ["źródło spoza listy", [ids.salonA, clientId, "okienka", "sms", "import", null, "okienka.zgoda.v1", tok()], "client_consents_source_valid"],
      ["personel bez konta", [ids.salonA, clientId, "okienka", "sms", "personel", null, "okienka.zgoda.v1", tok()], "client_consents_recorded_by_staff"],
      ["rezerwacja z kontem", [ids.salonA, clientId, "okienka", "sms", "rezerwacja", "x", "okienka.zgoda.v1", tok()], "client_consents_recorded_by_staff"],
      ["wersja bez formatu", [ids.salonA, clientId, "okienka", "sms", "rezerwacja", null, "v1", tok()], "client_consents_content_version_format"],
      ["token krótki", [ids.salonA, clientId, "okienka", "sms", "rezerwacja", null, "okienka.zgoda.v1", "abc"], "client_consents_token_format"],
      ["aktywna bez karty", [ids.salonA, null, "okienka", "sms", "rezerwacja", null, "okienka.zgoda.v1", tok()], "client_consents_active_has_client"],
    ];
    await inRolledBackTx(async (c) => {
      for (const [label, params, constraint] of cases) {
        expect(await failure(c, INSERT, params), label).toMatchObject({ code: "23514", constraint_name: constraint });
      }
      const token = tok();
      expect(await failure(c, INSERT, [...ok, token])).toBeNull();
      await c.unsafe(INSERT, [...ok, token]).then(
        () => expect.fail("drugi aktywny wiersz przeszedł"),
        (e: PgError) => expect(e).toMatchObject({ code: "23505", constraint_name: "client_consents_active_uq" })
      );
    });
    await inRolledBackTx(async (c) => {
      const token = tok();
      await c.unsafe(INSERT, [...ok, token]);
      // Ten sam token na innym kanale: indeks unikalny tokenu.
      expect(await failure(c, INSERT, [ids.salonA, clientId, "okienka", "email", "rezerwacja", null, "okienka.zgoda.v1", token])).toMatchObject({
        code: "23505",
        constraint_name: "client_consents_unsubscribe_token_uq",
      });
      // Wycofanie bez źródła i źródło personel bez konta.
      expect(await failure(c, "UPDATE client_consents SET withdrawn_at = now() WHERE unsubscribe_token = $1", [token])).toMatchObject({
        code: "23514",
        constraint_name: "client_consents_withdrawal_pair",
      });
      expect(
        await failure(c, "UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'personel' WHERE unsubscribe_token = $1", [token])
      ).toMatchObject({ code: "23514", constraint_name: "client_consents_withdrawn_by_staff" });
      expect(
        await failure(
          c,
          "UPDATE client_consents SET withdrawn_at = granted_at - interval '1 second', withdrawn_source = 'link' WHERE unsubscribe_token = $1",
          [token]
        )
      ).toMatchObject({ code: "23514", constraint_name: "client_consents_withdrawn_after_granted" });
    });
  });

  it("7. karta z aktywną zgodą nie znika (23514); po wycofaniu usunięcie karty zostawia dowód bez client_id", async () => {
    const clientId = await card(ids.salonA);
    await grant(ids.salonA, clientId, ["sms", "email"]);
    await inRolledBackTx(async (c) => {
      expect(await failure(c, "DELETE FROM clients WHERE id = $1::uuid", [clientId])).toMatchObject({
        code: "23514",
        constraint_name: "client_consents_active_has_client",
      });
    });

    await forSalon(ids.salonA).raw((tx) =>
      withdrawConsentsInTx(tx, ids.salonA, { clientId, source: "usuniecie_klienta", withdrawnBy: null })
    );
    const before = await rowsOf(clientId);
    expect(before).toHaveLength(2);
    await h!.db.delete(clients).where(and(eq(clients.id, clientId), eq(clients.salonId, ids.salonA)));

    const proof = await h!.db.select().from(clientConsents).where(inArray(clientConsents.id, before.map((r) => r.id)));
    expect(proof).toHaveLength(2);
    for (const r of proof) {
      expect(r.clientId).toBeNull();
      expect(r.withdrawnSource).toBe("usuniecie_klienta");
      expect(r.salonId).toBe(ids.salonA);
    }
    // Token takiej zgody: wynik jak dla wycofanej, bez błędu.
    expect(await withdrawByUnsubscribeToken(proof[0]!.unsubscribeToken)).toEqual({
      status: "withdrawn",
      purpose: "okienka",
      salonName: `IT cc A ${RUN}`,
    });
  });
});
