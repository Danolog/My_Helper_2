/**
 * Link „Twoja wizyta” (migracja 0022, `appointment_access_tokens`) na PRAWDZIWYM Postgresie:
 * 1. wydanie przez forSalon(A) (rola aplikacji + RLS): w bazie tylko skrót SHA-256, nie token;
 *    resolveVisitToken (pula systemowa) zwraca salon A; forSalon(B) wiersza nie widzi;
 * 2. strona: lookupVisitLink → podgląd; drugi salon nie może unieważnić tokenu A;
 * 3. odwołanie z linku: status cancelled, wszystkie tokeny wizyty unieważnione (cancelled),
 *    powiadomienie salonu ze źródłem; drugie odwołanie tym samym tokenem → invalid;
 * 4. szósty token unieważnia najstarszy (superseded); CHECK skrótu i powodu; unikalny skrót;
 * 5. rola aplikacji nie ma DELETE (42501), kaskada z usuniętej wizyty zabiera tokeny;
 * 6. retencja cleanupVisitLinkTokens: kasuje unieważniony > 30 dni, zostawia aktywny.
 *
 * Mocki: logger, push, lista oczekujących. Baza, RLS, pula systemowa — prawdziwe.
 * Dane: użytkownik `it-t3-vlink-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=postgresql://…@localhost:5432/pos_dev pnpm test:pg -- __tests__/pg/visit-link-tokens.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { appointmentAccessTokens, appointments, employees, notifications, salons, user } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { cleanupVisitLinkTokens, resolveVisitToken } from "@/lib/server/system";
import { hashVisitToken, issueVisitTokenInTx, revokeVisitTokensManuallyInTx } from "@/lib/visit-link";
import { cancelVisitByToken, lookupVisitLink } from "@/lib/visit-link-view";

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
vi.mock("@/lib/push", () => ({ sendPushNotification: vi.fn(async () => undefined) }));
vi.mock("@/lib/waiting-list", () => ({
  notifyWaitingList: vi.fn(async () => ({ notified: 0, smsCount: 0, pushCount: 0, errors: 0 })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-t3-vlink-${RUN}`;
const OWNER_B = `it-t3-vlink-${RUN}-b`;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const ids = { salonA: "", salonB: "", empA: "", empB: "" };

async function appointment(salonId: string, employeeId: string, startInHours: number, status = "scheduled") {
  const start = new Date(Date.now() + startInHours * HOUR);
  const [row] = await h!.db
    .insert(appointments)
    .values({ salonId, employeeId, startTime: start, endTime: new Date(start.getTime() + HOUR), status, guestName: "IT Gość" })
    .returning({ id: appointments.id });
  return row!.id;
}

const issue = (salonId: string, appointmentId: string, source: "panel" | "booking" = "panel") =>
  forSalon(salonId).raw((tx) => issueVisitTokenInTx(tx, { salonId, appointmentId, source }));

const tokensOf = (appointmentId: string) =>
  h!.db.select().from(appointmentAccessTokens).where(eq(appointmentAccessTokens.appointmentId, appointmentId));

const suite = h ? describe : describe.skip;

suite("appointment_access_tokens — prawdziwy Postgres (migracja 0022)", () => {
  beforeAll(async () => {
    process.env.VISIT_LINK_ENABLED = "true";
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.pl";
    const db = h!.db;
    await db.insert(user).values({ id: OWNER, name: "IT vlink", email: `${OWNER}@example.invalid` });
    await db.insert(user).values({ id: OWNER_B, name: "IT vlink B", email: `${OWNER_B}@example.invalid` });
    const [a] = await db.insert(salons).values({ name: `IT T3 vlink A ${RUN}`, ownerId: OWNER }).returning();
    const [b] = await db.insert(salons).values({ name: `IT T3 vlink B ${RUN}`, ownerId: OWNER_B }).returning();
    ids.salonA = a!.id;
    ids.salonB = b!.id;
    ids.empA = (await db.insert(employees).values({ salonId: ids.salonA, firstName: "IT", lastName: "A" }).returning())[0]!.id;
    ids.empB = (await db.insert(employees).values({ salonId: ids.salonB, firstName: "IT", lastName: "B" }).returning())[0]!.id;
  });

  afterAll(async () => {
    delete process.env.VISIT_LINK_ENABLED;
    if (!h) return;
    try {
      for (const id of [ids.salonA, ids.salonB]) if (id) await h.db.delete(salons).where(eq(salons.id, id));
      await h.db.delete(user).where(inArray(user.id, [OWNER, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  it("1. wydanie: w bazie tylko skrót; resolve → salon A; salon B wiersza nie widzi", async () => {
    const appt = await appointment(ids.salonA, ids.empA, 48);
    const issued = await issue(ids.salonA, appt);
    expect(issued?.token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const [row] = await tokensOf(appt);
    expect(row!.tokenHash).toBe(hashVisitToken(issued!.token));
    expect(JSON.stringify(row)).not.toContain(issued!.token);
    expect(await resolveVisitToken(row!.tokenHash)).toMatchObject({ salonId: ids.salonA, appointmentId: appt, source: "panel" });

    const seenByB = await forSalon(ids.salonB).raw((tx) =>
      tx.select({ id: appointmentAccessTokens.id }).from(appointmentAccessTokens).where(eq(appointmentAccessTokens.id, row!.id))
    );
    expect(seenByB).toEqual([]);
    // Wydanie w kontekście B dla wizyty A: wizyta niewidoczna → null, bez wiersza.
    expect(await issue(ids.salonB, appt)).toBeNull();
    expect(await tokensOf(appt)).toHaveLength(1);
  });

  it("2. podgląd działa; unieważnienie z salonu B nie rusza tokenu A", async () => {
    const appt = await appointment(ids.salonA, ids.empA, 50);
    const issued = await issue(ids.salonA, appt, "booking");
    const view = await lookupVisitLink(issued!.token);
    expect(view.kind).toBe("ok");
    const revokedByB = await forSalon(ids.salonB).raw((tx) => revokeVisitTokensManuallyInTx(tx, ids.salonB, appt));
    expect(revokedByB).toBe(0);
    expect((await tokensOf(appt))[0]!.revokedAt).toBeNull();
  });

  it("3. odwołanie z linku: status, unieważnienie wszystkich, powiadomienie ze źródłem; drugi raz → invalid", async () => {
    const appt = await appointment(ids.salonA, ids.empA, 52);
    const first = await issue(ids.salonA, appt, "booking");
    await issue(ids.salonA, appt, "panel");

    expect(await cancelVisitByToken(first!.token)).toMatchObject({ kind: "cancelled", appointmentId: appt });
    const [a] = await h!.db.select({ status: appointments.status }).from(appointments).where(eq(appointments.id, appt));
    expect(a!.status).toBe("cancelled");
    const tokens = await tokensOf(appt);
    expect(tokens).toHaveLength(2);
    expect(tokens.every((t) => t.revokedReason === "cancelled" && t.revokedAt)).toBe(true);
    const notes = await h!.db
      .select({ message: notifications.message, type: notifications.type })
      .from(notifications)
      .where(and(eq(notifications.salonId, ids.salonA), sql`${notifications.message} like '%odwołano przez link z rezerwacji online%'`));
    expect(notes.length).toBeGreaterThanOrEqual(1);

    expect(await cancelVisitByToken(first!.token)).toEqual({ kind: "invalid" });
    expect((await lookupVisitLink(first!.token)).kind).toBe("invalid");
  });

  it("3b. wizyta już się zaczęła → started, bez zmiany statusu", async () => {
    const appt = await appointment(ids.salonA, ids.empA, -0.5);
    const issued = await issue(ids.salonA, appt);
    expect(await cancelVisitByToken(issued!.token)).toEqual({ kind: "started" });
    const [a] = await h!.db.select({ status: appointments.status }).from(appointments).where(eq(appointments.id, appt));
    expect(a!.status).toBe("scheduled");
  });

  it("4. szósty token unieważnia najstarszy (superseded); CHECK i unikalność skrótu", async () => {
    const appt = await appointment(ids.salonA, ids.empA, 54);
    for (let i = 0; i < 6; i++) await issue(ids.salonA, appt);
    const rows = await tokensOf(appt);
    expect(rows).toHaveLength(6);
    expect(rows.filter((r) => r.revokedAt === null)).toHaveLength(5);
    expect(rows.filter((r) => r.revokedReason === "superseded")).toHaveLength(1);

    const base = { salonId: ids.salonA, appointmentId: appt, source: "panel", expiresAt: new Date(Date.now() + DAY) };
    await expect(h!.db.insert(appointmentAccessTokens).values({ ...base, tokenHash: "nie-hex" })).rejects.toThrow();
    await expect(
      h!.db.insert(appointmentAccessTokens).values({ ...base, tokenHash: rows[0]!.tokenHash })
    ).rejects.toThrow();
    await expect(
      h!.db.insert(appointmentAccessTokens).values({ ...base, tokenHash: "a".repeat(64), revokedAt: new Date() })
    ).rejects.toThrow();
    await expect(
      h!.db.insert(appointmentAccessTokens).values({ ...base, tokenHash: "c".repeat(64), revokedReason: "manual" })
    ).rejects.toThrow();
    await expect(
      h!.db
        .insert(appointmentAccessTokens)
        .values({ ...base, tokenHash: "d".repeat(64), revokedAt: new Date(), revokedReason: "inny" })
    ).rejects.toThrow();
    // Wiersz wskazujący wizytę A z salonem B łamie złożony klucz obcy.
    await expect(
      h!.db.insert(appointmentAccessTokens).values({ ...base, salonId: ids.salonB, tokenHash: "b".repeat(64) })
    ).rejects.toThrow();
  });

  it("5. rola aplikacji bez DELETE; kaskada z wizyty zabiera tokeny", async () => {
    const appt = await appointment(ids.salonA, ids.empA, 56);
    await issue(ids.salonA, appt);
    const err = await forSalon(ids.salonA)
      .raw((tx) => tx.delete(appointmentAccessTokens).where(eq(appointmentAccessTokens.appointmentId, appt)))
      .then(() => null, (e: unknown) => e as { code?: string; cause?: { code?: string } });
    expect(err?.cause?.code ?? err?.code).toBe("42501");
    expect(await tokensOf(appt)).toHaveLength(1);

    await h!.db.delete(appointments).where(eq(appointments.id, appt));
    expect(await tokensOf(appt)).toHaveLength(0);
  });

  it("6. retencja: unieważniony > 30 dni znika, aktywny zostaje", async () => {
    const appt = await appointment(ids.salonA, ids.empA, 58);
    const keep = await issue(ids.salonA, appt);
    const old = await issue(ids.salonA, appt);
    const oldDate = new Date(Date.now() - 31 * DAY);
    await h!.db
      .update(appointmentAccessTokens)
      .set({ revokedAt: oldDate, revokedReason: "manual" })
      .where(eq(appointmentAccessTokens.id, old!.tokenId));

    const result = await cleanupVisitLinkTokens();
    expect(result.complete).toBe(true);
    const left = await h!.db
      .select({ id: appointmentAccessTokens.id })
      .from(appointmentAccessTokens)
      .where(inArray(appointmentAccessTokens.id, [keep!.tokenId, old!.tokenId]));
    expect(left.map((r) => r.id)).toEqual([keep!.tokenId]);
  });
});
