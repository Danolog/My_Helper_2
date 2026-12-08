/**
 * Rejestr zgód klienta (`client_consents`, migracja 0025) na PRAWDZIWYM Postgresie:
 * 1. zapis i wycofanie przez forSalon (rola aplikacji + RLS): drugi zapis tej samej aktywnej zgody
 *    nic nie dodaje (indeks aktywnych), ponowna zgoda po wycofaniu = nowy wiersz;
 * 2. rozdzielenie salonów: salon B nie widzi i nie wycofa zgody salonu A;
 * 3. wypisanie tokenem: wycofuje wszystkie kanały celu u klienta (źródło link), drugi raz ten sam
 *    wynik bez zmian w bazie, nieznany i źle zbudowany token → invalid;
 * 4. zgoda z rezerwacji: gość → karta po numerze albo nowa karta, kanał sms, NIEPOTWIERDZONA
 *    (nieaktywna); konto ze zweryfikowanym e-mailem → email, potwierdzona od razu;
 * 5. append-only pod rolą aplikacji: UPDATE treści dowodu i DELETE → 42501, cofnięcie wycofania
 *    (withdrawn_at = NULL bez withdrawn_source) → CHECK 23514;
 * 6. CHECK-i (23514) i unikalny token (23505) także dla roli migracji;
 * 7. usunięcie karty po wycofaniu: client_id = NULL (FK SET NULL, przez wyzwalacz), dowód zostaje;
 *    usunięcie karty z aktywną zgodą → 23514 (aktywna zgoda zawsze ma kartę);
 * 8. wyzwalacze niezmienności (rola migracji, właściciel tabeli): każda zakazana zmiana → MHC01,
 *    DELETE poza kaskadą i procedurami → MHC02; wyzwalacze istnieją i są włączone; reguły zapisu
 *    (INSERT) → MHC01 dla roli aplikacji, właściciel tabeli wstawia wiersz w stanie ze źródła (0042);
 * 10. (0027) zgoda związana z kontaktem: skrót numeru z chwili zgody, zmiana numeru na karcie
 *    odbiera prawo wysyłki, zgoda na nowy numer to nowy wiersz; skrót niezmienny, zerowany
 *    razem z client_id po usunięciu karty (8b), wymagany przy zgodzie z kanałem (8);
 * 9. podwójne potwierdzenie: link (idempotentny), wygaśnięcie po 30 dniach, zgoda już aktywna na
 *    ten kanał; wypisanie (POST) idempotentne także dla niepotwierdzonej; token potwierdzenia
 *    w bazie tylko jako skrót, unieważniony token nie działa; 'twoja_wizyta' poza CHECK.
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
import { hashConfirmToken } from "@/lib/consents/confirm-token";
import { consentContactHash } from "@/lib/consents/contact";
import {
  checkConfirmToken,
  checkUnsubscribeToken,
  confirmByToken,
  generateConfirmToken,
  generateUnsubscribeToken,
  grantConsentsInTx,
  isConsentActive,
  isConsentSendableToCard,
  listClientConsents,
  recordBookingSlotOffersConsent,
  revokeConsentConfirmTokens,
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

/**
 * Aktywna (potwierdzona, niewycofana) zgoda „okienka” na kanał, z listy karty.
 * `isConsentActive` przyjmuje tylko cele bez kanału (o wysyłce decyduje
 * `isConsentSendableToCard`), więc stan wiersza czytamy tak jak karta klienta.
 */
async function isSlotConsentActive(salonId: string, clientId: string, channel: "sms" | "email"): Promise<boolean> {
  return (await listClientConsents(salonId, clientId)).some(
    (e) => e.purpose === "okienka" && e.channel === channel && e.confirmedAt !== null && e.withdrawnAt === null
  );
}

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

/** Kontakt zgody w helperze `grant` (0027: skrót kontaktu wymagany dla zgody z kanałem). */
const GRANT_CONTACT = { phone: "+48500100200", email: "it-cc-zgoda@example.invalid" };
/** Stały poprawny skrót kontaktu do wierszy wstawianych wprost SQL-em. */
const HASH = consentContactHash("sms", GRANT_CONTACT.phone)!;

const grant = (salonId: string, clientId: string, channels: ("sms" | "email")[] = ["sms"], confirmed = true) =>
  forSalon(salonId)
    .raw((tx) =>
      grantConsentsInTx(tx, salonId, {
        clientId,
        purpose: "okienka",
        channels,
        source: "rezerwacja",
        recordedBy: null,
        contentVersion: "okienka.zgoda.v1",
        confirmed,
        contact: GRANT_CONTACT,
      })
    )
    .then((r) => ({ created: r.created }));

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

/** Wiersz potwierdzony przy zapisie (confirmed_at = granted_at = now() transakcji). */
const INSERT =
  "INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, recorded_by, content_version, unsubscribe_token, confirmed_at, contact_hash) " +
  `VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, now(), CASE WHEN $4::text IS NULL THEN NULL ELSE '${HASH}' END)`;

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
    expect(await isSlotConsentActive(ids.salonA, clientId, "sms")).toBe(true);
    expect(await isConsentActive(ids.salonA, clientId, "publikacja_zdjecia")).toBe(false);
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
    expect(await isSlotConsentActive(ids.salonA, clientId, "sms")).toBe(false);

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
        confirmed: true,
        contact: { phone: null, email: null },
      })
    );
    expect(r.created).toBe(1);
    const [row] = await rowsOf(clientId);
    expect(row!.confirmedAt?.getTime()).toBe(row!.grantedAt.getTime());
    expect(row!.confirmToken).toBeNull();
    expect(row).toMatchObject({ purpose: "publikacja_zdjecia", channel: null, source: "personel", recordedBy: STAFF });
    expect(await isConsentActive(ids.salonA, clientId, "publikacja_zdjecia")).toBe(true);
  });

  it("2. rozdzielenie salonów: B nie widzi listy A, nie wycofa zgody A, nie zapisze zgody na kartę A", async () => {
    const clientId = await card(ids.salonA);
    await grant(ids.salonA, clientId);

    expect(await listClientConsents(ids.salonB, clientId)).toEqual([]);
    expect(await isSlotConsentActive(ids.salonB, clientId, "sms")).toBe(false);
    const withdrawn = await forSalon(ids.salonB).raw((tx) =>
      withdrawConsentsInTx(tx, ids.salonB, { clientId, purpose: "okienka", source: "personel", withdrawnBy: STAFF })
    );
    expect(withdrawn).toBe(0);
    expect(await isSlotConsentActive(ids.salonA, clientId, "sms")).toBe(true);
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
          confirmed: true,
          contact: { phone: null, email: null },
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
        confirmed: true,
        contact: { phone: null, email: null },
      })
    );
    const [sms] = (await rowsOf(c1)).filter((r) => r.purpose === "okienka");
    await withdrawByUnsubscribeToken(sms!.unsubscribeToken);
    expect(await isSlotConsentActive(ids.salonA, c1, "sms")).toBe(false);
    expect(await isConsentActive(ids.salonA, c1, "publikacja_zdjecia")).toBe(true);
    expect(await isSlotConsentActive(ids.salonA, c2, "sms")).toBe(true);
  });

  it("4. zgoda z rezerwacji: gość → karta po numerze albo nowa, sms niepotwierdzona; konto → email potwierdzona", async () => {
    const phone = `+4850${RUN.replace(/[^0-9]/g, "0").padEnd(7, "1").slice(0, 7)}`;
    const existing = await card(ids.salonA, { phone, email: "Karta@Example.invalid" });
    const appt = randomUUID();
    const same = await recordBookingSlotOffersConsent(ids.salonA, { kind: "guest", name: "Ala Nowak", phone }, appt);
    expect(same).toMatchObject({ clientId: existing, createdCard: false, channels: ["sms"], created: 1, pendingConfirmation: true });
    const raw = same.smsConfirm!.token;
    expect(raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const [row] = await rowsOf(existing);
    expect(row).toMatchObject({ id: same.smsConfirm!.consentId, confirmedAt: null, confirmedVia: null, appointmentId: appt });
    // 0027: zgoda wiąże numer z formularza (skrót E.164), nie kartę.
    expect(row!.contactHash).toBe(consentContactHash("sms", phone));
    // W bazie tylko skrót: surowego tokenu nie ma w żadnej kolumnie wiersza.
    expect(row!.confirmToken).toBe(hashConfirmToken(raw));
    expect(JSON.stringify(row)).not.toContain(raw);
    // Karta klienta (lista dla personelu) nie niesie żadnego tokenu.
    const listed = await listClientConsents(ids.salonA, existing);
    expect(JSON.stringify(listed)).not.toContain(raw);
    expect(JSON.stringify(listed)).not.toContain(row!.confirmToken!);
    // Niepotwierdzona nie uprawnia do wysyłki.
    expect(await isSlotConsentActive(ids.salonA, existing, "sms")).toBe(false);

    const other = await recordBookingSlotOffersConsent(ids.salonA, { kind: "guest", name: "Ola Kowalska", phone: "+48600999888" }, randomUUID());
    expect(other.createdCard).toBe(true);
    const [newCard] = await h!.db.select().from(clients).where(eq(clients.id, other.clientId));
    expect(newCard).toMatchObject({ salonId: ids.salonA, firstName: "Ola", lastName: "Kowalska", phone: "+48600999888", email: null });

    // Karta salonu B z tym samym numerem nie jest brana pod uwagę w salonie A.
    const inB = await recordBookingSlotOffersConsent(ids.salonB, { kind: "guest", name: "Ala", phone }, randomUUID());
    expect(inB.createdCard).toBe(true);
    expect(inB.clientId).not.toBe(existing);

    const email = `it-cc-${RUN}-konto@example.invalid`;
    const account = await recordBookingSlotOffersConsent(ids.salonA, { kind: "account", name: "Ewa", verifiedEmail: email }, randomUUID());
    expect(account).toMatchObject({ channels: ["email"], created: 1, pendingConfirmation: false, smsConfirm: null });
    expect(await isSlotConsentActive(ids.salonA, account.clientId, "email")).toBe(true);
    const [accountRow] = await rowsOf(account.clientId);
    expect(accountRow!.contactHash).toBe(consentContactHash("email", email.toUpperCase()));
    expect(await isConsentSendableToCard(ids.salonA, account.clientId, "okienka", "email")).toBe(true);
  });

  it("5. append-only pod rolą aplikacji: UPDATE dowodu i DELETE → 42501; cofnięcie wycofania → MHC01 (wyzwalacz)", async () => {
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
        "contact_hash = NULL",
        "salon_id = salon_id",
      ]) {
        const e = await failureAsApp(c, ids.salonA, `UPDATE client_consents SET ${set} WHERE id = $1::uuid`, [id]);
        expect(e?.code, set).toBe("42501");
      }
      expect((await failureAsApp(c, ids.salonA, "DELETE FROM client_consents WHERE id = $1::uuid", [id]))?.code).toBe("42501");
      expect((await failureAsApp(c, ids.salonA, "TRUNCATE client_consents"))?.code).toBe("42501");
      // Kolumny wycofania: wycofanie przechodzi; cofnięcie wycofania zatrzymuje wyzwalacz BEFORE UPDATE
      // („wycofanie jest ostateczne”), zanim Postgres sprawdzi CHECK pary (ten sprawdza test 6).
      await c.unsafe("SAVEPOINT w");
      await c.unsafe(`SET LOCAL ROLE ${APP_ROLE}`);
      await c.unsafe(`SELECT set_config('${SALON_CONTEXT_VAR}', $1, true)`, [ids.salonA]);
      await c.unsafe("UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'link' WHERE id = $1::uuid", [id]);
      const undo = await failure(c, "UPDATE client_consents SET withdrawn_at = NULL WHERE id = $1::uuid", [id]);
      expect(undo).toMatchObject({ code: "MHC01", message: "client_consents: wycofanie jest ostateczne" });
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
      // Cel spoza listy bez kanału: z kanałem pierwszy (Postgres sprawdza CHECK-i w kolejności nazw) padłby channel_by_purpose.
      ["cel spoza listy", [ids.salonA, clientId, "newsletter", null, "rezerwacja", null, "okienka.zgoda.v1", tok()], "client_consents_purpose_valid"],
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
      // failure() wycofuje swój savepoint, więc pierwszy wiersz zapisujemy wprost; drugi z innym
      // tokenem, żeby zadziałał indeks aktywnej zgody, a nie indeks tokenu.
      expect(await failure(c, INSERT, [...ok, tok()])).toBeNull();
      await c.unsafe(INSERT, [...ok, tok()]);
      await c.unsafe(INSERT, [...ok, tok()]).then(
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
      // Wycofanie przed udzieleniem: UPDATE zatrzymuje wyzwalacz (czas z bazy, test 8), więc CHECK przy INSERT.
      expect(
        await failure(
          c,
          "INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token, withdrawn_at, withdrawn_source, contact_hash) " +
            "VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3, now() - interval '1 second', 'link', $4)",
          [ids.salonA, clientId, tok(), HASH]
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

  it("8. wyzwalacze: każda zakazana zmiana → MHC01 także dla właściciela tabeli; DELETE → MHC02", async () => {
    const clientId = await card(ids.salonA);
    const other = await card(ids.salonA);
    await grant(ids.salonA, clientId);
    const [row] = await rowsOf(clientId);
    const id = row!.id;
    const upd = (c: Conn, set: string) => failure(c, `UPDATE client_consents SET ${set} WHERE id = $1::uuid`, [id]);

    await inRolledBackTx(async (c) => {
      // Treść dowodu na aktywnym wierszu.
      for (const set of [
        "content_version = 'okienka.zgoda.v2'",
        "granted_at = granted_at - interval '1 day', confirmed_at = confirmed_at - interval '1 day'",
        "channel = 'email'",
        "source = 'personel', recorded_by = 'x'",
        "unsubscribe_token = repeat('a', 43)",
        "confirm_token = repeat('a', 43)",
        "appointment_id = gen_random_uuid()",
        `client_id = '${other}'::uuid`,
        "confirmed_at = confirmed_at + interval '1 day', confirmed_via = 'link'",
        "confirmed_at = NULL",
        // 0027: skrót kontaktu niezmienny (ani inna wartość, ani wyzerowanie przy istniejącej karcie).
        "contact_hash = repeat('b', 43)",
        "contact_hash = NULL",
      ]) {
        expect((await upd(c, set))?.code, set).toBe("MHC01");
      }
      // Wycofanie z czasem spoza transakcji (przeszłość, przyszłość) → MHC01.
      for (const set of [
        "withdrawn_at = now() - interval '1 hour', withdrawn_source = 'link'",
        "withdrawn_at = now() + interval '1 day', withdrawn_source = 'link'",
      ]) {
        expect((await upd(c, set))?.code, set).toBe("MHC01");
      }
      // Wycofanie przechodzi; potem wszystko w wycofaniu zamrożone.
      await c.unsafe("UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'link' WHERE id = $1::uuid", [id]);
      for (const set of [
        "withdrawn_at = NULL, withdrawn_source = NULL",
        "withdrawn_source = 'personel', withdrawn_by = 'x'",
        "withdrawn_source = 'usuniecie_klienta'",
        "withdrawn_at = withdrawn_at + interval '1 day'",
      ]) {
        expect((await upd(c, set))?.code, set).toBe("MHC01");
      }
      expect((await failure(c, "DELETE FROM client_consents WHERE id = $1::uuid", [id]))?.code).toBe("MHC02");
      // Procedury usuwania (znacznik transakcji) przechodzą.
      await c.unsafe("SAVEPOINT marker");
      await c.unsafe("SET LOCAL mh.cleanup_tx = 'on'");
      expect(await failure(c, "DELETE FROM client_consents WHERE id = $1::uuid", [id])).toBeNull();
      await c.unsafe("ROLLBACK TO SAVEPOINT marker");
    });

    // Niepotwierdzony wiersz: potwierdzenie wycofanego albo po 30 dniach → MHC01.
    const pendingCard = await card(ids.salonA);
    await grant(ids.salonA, pendingCard, ["sms"], false);
    const [pending] = await rowsOf(pendingCard);
    await inRolledBackTx(async (c) => {
      const confirm = "UPDATE client_consents SET confirmed_at = now(), confirmed_via = 'link' WHERE id = $1::uuid";
      expect(
        (await failure(c, "UPDATE client_consents SET confirmed_at = now(), confirmed_via = 'link', withdrawn_at = now(), withdrawn_source = 'link' WHERE id = $1::uuid", [pending!.id]))?.code
      ).toBe("MHC01");
      // Potwierdzenie bez sposobu albo z czasem innym niż now() transakcji → MHC01 (udawanie zgody
      // potwierdzonej przy zapisie albo data z przyszłości).
      for (const set of [
        "confirmed_at = granted_at",
        "confirmed_at = now()",
        "confirmed_at = now() + interval '1 day', confirmed_via = 'link'",
        "confirmed_at = now() - interval '1 second', confirmed_via = 'link'",
        "confirmed_via = 'link'",
      ]) {
        expect((await failure(c, `UPDATE client_consents SET ${set} WHERE id = $1::uuid`, [pending!.id]))?.code, set).toBe("MHC01");
      }
      // Sposób potwierdzenia spoza listy: strona „Twoja wizyta” niczego nie potwierdza (CHECK po wyzwalaczu).
      expect(
        await failure(c, "UPDATE client_consents SET confirmed_at = now(), confirmed_via = 'twoja_wizyta' WHERE id = $1::uuid", [pending!.id])
      ).toMatchObject({ code: "23514", constraint_name: "client_consents_confirmed_via_valid" });
      // Token potwierdzenia: nowa wartość → MHC01; unieważnienie (NULL) przechodzi, także pod rolą aplikacji.
      expect(
        (await failure(c, "UPDATE client_consents SET confirm_token = $2 WHERE id = $1::uuid", [pending!.id, generateConfirmToken()]))?.code
      ).toBe("MHC01");
      expect(await failureAsApp(c, ids.salonA, "UPDATE client_consents SET confirm_token = NULL WHERE id = $1::uuid", [pending!.id])).toBeNull();
      // Poprawne potwierdzenie (now(), link) przechodzi.
      expect(await failure(c, confirm, [pending!.id])).toBeNull();
      await c.unsafe("UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'link' WHERE id = $1::uuid", [pending!.id]);
      expect((await failure(c, confirm, [pending!.id]))?.code).toBe("MHC01");
    });
    // INSERT gotowego dowodu kliknięcia (confirmed_via) → MHC01 dla roli aplikacji.
    // 0027: zgoda z kanałem bez skrótu kontaktu → MHC01 dla roli aplikacji.
    // 0042: właściciel tabeli wstawia wiersz w stanie ze źródła (odtwarzanie kopii): przechodzi.
    await inRolledBackTx(async (c) => {
      const insertNoContact =
        "INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token) " +
        "VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3)";
      expect(await failureAsApp(c, ids.salonA, insertNoContact, [ids.salonA, pendingCard, generateUnsubscribeToken()])).toMatchObject({
        code: "MHC01",
        message: "client_consents: zgoda z kanałem wymaga skrótu kontaktu",
      });
      expect(await failure(c, insertNoContact, [ids.salonA, pendingCard, generateUnsubscribeToken()])).toBeNull();
      // Skrót przy celu bez kanału i skrót złego kształtu: CHECK-i 0027.
      expect(
        await failure(
          c,
          "INSERT INTO client_consents (salon_id, client_id, purpose, source, recorded_by, content_version, unsubscribe_token, confirmed_at, contact_hash) " +
            "VALUES ($1::uuid, $2::uuid, 'publikacja_zdjecia', 'personel', 'x', 'zdjecie.galeria.v1', $3, now(), $4)",
          [ids.salonA, pendingCard, generateUnsubscribeToken(), HASH]
        )
      ).toMatchObject({ code: "23514", constraint_name: "client_consents_contact_hash_scope" });
      expect(
        await failure(
          c,
          "INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token, contact_hash) " +
            "VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3, '+48500100200')",
          [ids.salonA, pendingCard, generateUnsubscribeToken()]
        )
      ).toMatchObject({ code: "23514", constraint_name: "client_consents_contact_hash_format" });
    });
    await inRolledBackTx(async (c) => {
      const insertConfirmed =
        "INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token, confirmed_at, confirmed_via) " +
        "VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3, now(), 'link')";
      expect((await failureAsApp(c, ids.salonA, insertConfirmed, [ids.salonA, pendingCard, generateUnsubscribeToken()]))?.code).toBe("MHC01");
      expect(await failure(c, insertConfirmed, [ids.salonA, pendingCard, generateUnsubscribeToken()])).toBeNull();
    });
    await inRolledBackTx(async (c) => {
      const token = generateUnsubscribeToken();
      await c.unsafe(
        "INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token, granted_at, confirm_token, contact_hash) " +
          "VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3, now() - interval '31 days', $4, $5)",
        [ids.salonA, pendingCard, token, generateConfirmToken(), HASH]
      );
      expect(
        (await failure(c, "UPDATE client_consents SET confirmed_at = now(), confirmed_via = 'link' WHERE unsubscribe_token = $1", [token]))?.code
      ).toBe("MHC01");
    });
  });

  it("8b. usunięcie karty po wycofaniu: wyzwalacz przepuszcza client_id = NULL i zeruje skrót kontaktu", async () => {
    const clientId = await card(ids.salonA);
    await grant(ids.salonA, clientId);
    await forSalon(ids.salonA).raw((tx) =>
      withdrawConsentsInTx(tx, ids.salonA, { clientId, source: "usuniecie_klienta", withdrawnBy: null })
    );
    const [before] = await rowsOf(clientId);
    await h!.db.delete(clients).where(eq(clients.id, clientId));
    expect(before!.contactHash).toBe(HASH);
    const [after] = await h!.db.select().from(clientConsents).where(eq(clientConsents.id, before!.id));
    expect(after).toEqual({ ...before, clientId: null, contactHash: null });
  });

  it("8c. wyzwalacze istnieją i są włączone (blok DO jak w migracji)", async () => {
    await inRolledBackTx(async (c) => {
      expect(
        await failure(
          c,
          `DO $check$
          BEGIN
            IF (SELECT count(*) FROM pg_trigger tg JOIN pg_class cl ON cl.oid = tg.tgrelid
                 WHERE cl.relname = 'client_consents' AND NOT tg.tgisinternal AND tg.tgenabled = 'O'
                   AND tg.tgname IN ('client_consents_guard_update', 'client_consents_guard_delete')) <> 2 THEN
              RAISE EXCEPTION 'brak wyzwalaczy client_consents';
            END IF;
          END
          $check$`
        )
      ).toBeNull();
    });
  });

  it("9. potwierdzenie linkiem: pending → aktywna, powtórka bez zmian; wypisanie POST idempotentne", async () => {
    const clientId = await card(ids.salonA, { phone: "+48600111222" });
    const appt = randomUUID();
    const booking = await recordBookingSlotOffersConsent(ids.salonA, { kind: "guest", name: "Iza", phone: "+48600111222" }, appt);
    const token = booking.smsConfirm!.token;
    expect(booking.clientId).toBe(clientId);
    // Skrót tokenu z bazy nie jest linkiem: kto czyta tabelę, nie potwierdzi zgody.
    const [stored] = await rowsOf(clientId);
    expect(await checkConfirmToken(stored!.confirmToken!)).toEqual({ status: "invalid" });
    expect(await confirmByToken(stored!.confirmToken!)).toEqual({ status: "invalid" });

    expect(await checkConfirmToken(token)).toEqual({ status: "pending", salonName: `IT cc A ${RUN}` });
    expect((await rowsOf(clientId))[0]!.confirmedAt).toBeNull();

    expect(await confirmByToken(token)).toEqual({ status: "confirmed", salonName: `IT cc A ${RUN}` });
    const [confirmed] = await rowsOf(clientId);
    expect(confirmed).toMatchObject({ confirmedVia: "link" });
    expect(confirmed!.confirmedAt).toBeInstanceOf(Date);
    expect(await isSlotConsentActive(ids.salonA, clientId, "sms")).toBe(true);

    expect((await confirmByToken(token)).status).toBe("confirmed");
    expect(await rowsOf(clientId)).toEqual([confirmed]);

    // GET wypisania nic nie zmienia; POST wycofuje raz.
    expect((await checkUnsubscribeToken(confirmed!.unsubscribeToken)).status).toBe("active");
    expect(await rowsOf(clientId)).toEqual([confirmed]);
    const r1 = await withdrawByUnsubscribeToken(confirmed!.unsubscribeToken);
    const [withdrawn] = await rowsOf(clientId);
    expect(withdrawn).toMatchObject({ withdrawnSource: "link" });
    expect(await withdrawByUnsubscribeToken(confirmed!.unsubscribeToken)).toEqual(r1);
    expect(await rowsOf(clientId)).toEqual([withdrawn]);
    expect((await checkUnsubscribeToken(confirmed!.unsubscribeToken)).status).toBe("withdrawn");
    // Wycofanej nie da się już potwierdzić.
    expect((await confirmByToken(token)).status).toBe("withdrawn");
    expect(await confirmByToken(generateConfirmToken())).toEqual({ status: "invalid" });
  });

  it("9b. unieważniony token (SMS nie wyszedł): link nie działa, zgoda czeka i wygasa; drugi raz 0", async () => {
    const booking = await recordBookingSlotOffersConsent(ids.salonA, { kind: "guest", name: "Ula", phone: "+48600333444" }, randomUUID());
    const { consentId, token } = booking.smsConfirm!;
    expect(await checkConfirmToken(token)).toMatchObject({ status: "pending" });

    // Salon B nie unieważni tokenu salonu A (RLS i warunek salonu).
    expect(await revokeConsentConfirmTokens(ids.salonB, [consentId])).toBe(0);
    expect(await revokeConsentConfirmTokens(ids.salonA, [consentId])).toBe(1);
    expect(await revokeConsentConfirmTokens(ids.salonA, [consentId])).toBe(0);

    const [row] = await h!.db.select().from(clientConsents).where(eq(clientConsents.id, consentId));
    expect(row).toMatchObject({ confirmToken: null, confirmedAt: null, withdrawnAt: null });
    expect(await checkConfirmToken(token)).toEqual({ status: "invalid" });
    expect(await confirmByToken(token)).toEqual({ status: "invalid" });
    expect(await isSlotConsentActive(ids.salonA, booking.clientId, "sms")).toBe(false);
  });

  it("9c. wygasła po 30 dniach i zgoda już aktywna: bez zmian w wierszu", async () => {
    const clientId = await card(ids.salonA);
    const token = generateConfirmToken();
    await h!.db.insert(clientConsents).values({
      salonId: ids.salonA,
      clientId,
      purpose: "okienka",
      channel: "sms",
      source: "rezerwacja",
      contentVersion: "okienka.zgoda.v1",
      unsubscribeToken: generateUnsubscribeToken(),
      grantedAt: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000),
      confirmToken: hashConfirmToken(token),
      contactHash: HASH,
    });
    const [old] = await rowsOf(clientId);
    expect((await checkConfirmToken(token)).status).toBe("expired");
    expect((await confirmByToken(token)).status).toBe("expired");
    expect(await rowsOf(clientId)).toEqual([old]);

    // Personel zapisał już aktywną zgodę: potwierdzenie nowej daje "confirmed", wiersz zostaje niepotwierdzony.
    await forSalon(ids.salonA).raw((tx) =>
      grantConsentsInTx(tx, ids.salonA, {
        clientId,
        purpose: "okienka",
        channels: ["sms"],
        source: "personel",
        recordedBy: STAFF,
        contentVersion: "okienka.zgoda.v1",
        confirmed: true,
        contact: GRANT_CONTACT,
      })
    );
    const pending = await forSalon(ids.salonA).raw((tx) =>
      grantConsentsInTx(tx, ids.salonA, {
        clientId,
        purpose: "okienka",
        channels: ["sms"],
        source: "rezerwacja",
        recordedBy: null,
        contentVersion: "okienka.zgoda.v1",
        confirmed: false,
        contact: GRANT_CONTACT,
      })
    );
    expect(pending.created).toBe(1);
    const fresh = pending.rows[0]!;
    expect((await confirmByToken(fresh.confirmToken)).status).toBe("confirmed");
    const [again] = await h!.db.select().from(clientConsents).where(eq(clientConsents.id, fresh.id));
    expect(again!.confirmedAt).toBeNull();
  });

  it("10. zmiana numeru na karcie: stara zgoda nie uprawnia do wysyłki na nowy numer; zgoda na nowy numer = nowy wiersz", async () => {
    const clientId = await card(ids.salonA, { phone: "600 700 800" });
    const staffGrant = (phone: string) =>
      forSalon(ids.salonA).raw((tx) =>
        grantConsentsInTx(tx, ids.salonA, {
          clientId,
          purpose: "okienka",
          channels: ["sms"],
          source: "personel",
          recordedBy: STAFF,
          contentVersion: "okienka.personel.v1",
          confirmed: true,
          contact: { phone, email: null },
        })
      );
    expect((await staffGrant("600 700 800")).created).toBe(1);
    // Inna postać tego samego numeru na karcie: ten sam E.164, wysyłka dozwolona.
    expect(await isConsentSendableToCard(ids.salonA, clientId, "okienka", "sms")).toBe(true);
    await h!.db.update(clients).set({ phone: "+48 600-700-800" }).where(eq(clients.id, clientId));
    expect(await isConsentSendableToCard(ids.salonA, clientId, "okienka", "sms")).toBe(true);

    // Personel zmienia numer: zgoda zostaje aktywna (dowód dla starego numeru), ale nie uprawnia do wysyłki.
    await h!.db.update(clients).set({ phone: "+48600700801" }).where(eq(clients.id, clientId));
    expect(await isSlotConsentActive(ids.salonA, clientId, "sms")).toBe(true);
    expect(await isConsentSendableToCard(ids.salonA, clientId, "okienka", "sms")).toBe(false);
    expect(await isConsentSendableToCard(ids.salonA, clientId, "okienka", "email")).toBe(false);

    // Zgoda na nowy numer: nowy wiersz obok starego (indeks aktywnych z kontaktem), powtórka bez zmian.
    expect((await staffGrant("+48600700801")).created).toBe(1);
    expect((await staffGrant("600700801")).created).toBe(0);
    expect(await isConsentSendableToCard(ids.salonA, clientId, "okienka", "sms")).toBe(true);
    const rows = await rowsOf(clientId);
    expect(rows.map((r) => r.contactHash).sort()).toEqual(
      [consentContactHash("sms", "+48600700800"), consentContactHash("sms", "+48600700801")].sort()
    );

    // Salon B nie sprawdzi zgody karty salonu A.
    expect(await isConsentSendableToCard(ids.salonB, clientId, "okienka", "sms")).toBe(false);
    // Wycofanie: brak wysyłki także na zgodny numer.
    await forSalon(ids.salonA).raw((tx) =>
      withdrawConsentsInTx(tx, ids.salonA, { clientId, purpose: "okienka", source: "personel", withdrawnBy: STAFF })
    );
    expect(await isConsentSendableToCard(ids.salonA, clientId, "okienka", "sms")).toBe(false);
  });
});
