/**
 * Migracja 0021 (`drizzle/0021_notifications_cancel_pending_failed.sql`) na
 * PRAWDZIWYM Postgresie: stare wiersze 'pending' z DELETE /api/appointments/[id]
 * (sprzed #608) → 'failed'; wszystko inne bez zmian.
 *
 * Dowody:
 * a) Oba szablony starego kodu (Feature #62 i #98, wszystkie warianty zadatku,
 *    z telefonem salonu i bez) → 'failed'; treść i sent_at bez zmian.
 *    Dane jak z prawdziwych generatorów (oba formaty daty z ICU), także nazwy
 *    z nową linią, cudzysłowem, nawiasem i dwukropkiem oraz kwoty 0.50–99999999.99.
 * b) Nietknięte: te same treści z innym typem, statusem albo wypełnionym sent_at,
 *    'pending' z innych starych źródeł (zwrot zadatku z refund.ts w obu wersjach,
 *    asystent głosowy), treść szablonu z dopiskiem (także po nowej linii)
 *    i przedrostkiem, push/email/system 'pending'.
 * c) Idempotencja: drugi przebieg nic nie zmienia.
 *
 * CI stosuje 0021 w `pnpm db:migrate` na pustej tabeli; test wstawia własne
 * wiersze i wykonuje ten sam plik SQL jeszcze raz (jako właściciel bazy, jak migrator).
 * Dane: użytkownik `it-t3-notifmig-…`; powiadomienia kaskadą z salonu w `afterAll`.
 * Uruchomienie: `INTEGRATION_POSTGRES_URL=<lokalna baza testowa> pnpm test:pg -- __tests__/pg/notifications-cancel-pending-failed.pg.test.ts`.
 * Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { notifications, salons, user } from "@/lib/schema";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

const MIGRATION_SQL = fs.readFileSync(
  path.resolve(__dirname, "../../drizzle/0021_notifications_cancel_pending_failed.sql"),
  "utf8"
);

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-t3-notifmig-o-${RUN}`;

/**
 * Szablon Feature #62 (08.02–15.11.2026, eefa73c5^:src/app/api/appointments/[id]/route.ts:398-413),
 * odtworzony 1:1. Klient = `${firstName} ${lastName}`, usługa = nazwa albo „Wizyta”, kwota =
 * parseFloat(depositAmount).toFixed(2), bez usuwania polskich liter. Data z
 * toLocaleDateString("pl-PL", { weekday, day, month: "long", year, hour, minute }) bez timeZone,
 * czyli w strefie serwera (UTC). Format zależy od wersji ICU w Node: Node 22.22 (ICU 78)
 * daje „środa, 9 grudnia 2026 13:30”; wariant z „o” przed godziną podaje recenzja dla innej wersji ICU.
 * Wersji Node na produkcji w tym okresie nie odtworzymy, więc test ma oba.
 */
function v1(client: string, service: string, date: string, tail = ""): string {
  return `Szanowny/a ${client}, Twoja wizyta "${service}" zaplanowana na ${date} zostala anulowana.${tail}`;
}
const v1Refund = (amount: string) => ` Zadatek w kwocie ${amount} PLN zostanie zwrocony.`;
const v1Forfeit = (amount: string) =>
  ` Zadatek w kwocie ${amount} PLN nie podlega zwrotowi (anulacja mniej niz 24h przed wizyta).`;

const DATE_AT = "środa, 9 grudnia 2026 o 13:30";
const DATE_ICU78 = "środa, 9 grudnia 2026 13:30";
const DATE_DST = "niedziela, 25 października 2026 o 00:30";

/**
 * Szablon #98 (15.11–01.12.2026, buildSalonCancellationSms z 7a15a189^:src/lib/salon-cancellation.ts).
 * Cały tekst przechodził przez toGsm7Text (bez polskich liter i akcentów), więc argumenty niżej
 * są już po tej zamianie. Salon = nazwa albo „Salon”, usługa = nazwa albo „Wizyta”, telefon po
 * trim() z „: ” albo pusty, data z formatSmsDate („d miesiąca rrrr”, Europe/Warsaw, ASCII).
 */
function v2(salon: string, service: string, date: string, tail: string): string {
  return `${salon}: Twoja wizyta ${service} ${date} zostala odwolana przez salon.${tail}`;
}
const v2Online = (amount: string) => ` Zadatek ${amount} PLN wroci w calosci w ciagu 5-10 dni roboczych.`;
const v2Manual = (amount: string, phone = "") => ` W sprawie zwrotu zadatku ${amount} PLN skontaktuj sie z salonem${phone}.`;
const v2None = (phone = "") => ` W sprawie nowego terminu skontaktuj sie z salonem${phone}.`;

const V1 = v1("Anna Nowak", "Strzyżenie", DATE_AT);
const V2_NONE = v2("Studio Ania", "Manicure", "9 grudnia 2026", v2None());
const V2_ONLINE = v2("Studio Ania", "Manicure", "9 grudnia 2026", v2Online("50.00"));

/** Nazwy z trudnymi znakami: nowa linia, cudzysłów, nawias, dwukropek, kropka. */
const CLIENT_NEWLINE = "Anna\nNowak";
const CLIENT_COLON = "Ewa: Kowalska-Wiśniewska (VIP)";
const SERVICE_QUOTED = 'Koloryzacja "Ombre" (długie) 2.0';
const SERVICE_QUOTED_GSM = 'Koloryzacja "Ombre" (dlugie) 2.0';
const SALON_COLON_GSM = "Studio: Piekno & Co. (Szczecin)";
const SALON_NEWLINE_GSM = "Gabinet\nZdrowa Skora";

/** Inne stare źródła 'pending' typu 'sms' (kod usunięty 15.11.2026) — decyzja: zostają pending. */
const refundSms = (client: string, amount: string, service: string, date: string, link = "") =>
  `Szanowny/a ${client}, informujemy o zwrocie zadatku ${amount} PLN za anulowana wizyte "${service}" zaplanowana na ${date}. Zwrot zostanie przetworzony w ciagu 5-10 dni roboczych.${link}`;
const REFUND_LINK = " Zarezerwuj nowy termin: https://example.invalid/salons/00000000-0000-4000-8000-000000000000/book";
const voiceSms = (client: string, service: string, date: string, tail = "") =>
  `Szanowny/a ${client}, Twoja wizyta "${service}" zaplanowana na ${date} zostala anulowana przez asystenta glosowego.${tail}`;

type Seed = { key: string; type: string; message: string; status: string; sentAt?: Date };

const CHANGED: Seed[] = [
  // Szablon 1: warianty zadatku, oba formaty daty, różne kwoty.
  { key: "v1", type: "sms", message: V1, status: "pending" },
  { key: "v1-icu78-date", type: "sms", message: v1("Anna Nowak", "Strzyżenie", DATE_ICU78), status: "pending" },
  { key: "v1-refund", type: "sms", message: v1("Anna Nowak", "Strzyżenie", DATE_AT, v1Refund("50.00")), status: "pending" },
  { key: "v1-refund-cents", type: "sms", message: v1("Anna Nowak", "Wizyta", DATE_DST, v1Refund("0.50")), status: "pending" },
  { key: "v1-forfeit", type: "sms", message: v1("Anna Nowak", "Strzyżenie", DATE_ICU78, v1Forfeit("1234.57")), status: "pending" },
  // Szablon 1: trudne znaki w nazwach klienta i usługi.
  { key: "v1-client-newline", type: "sms", message: v1(CLIENT_NEWLINE, "Strzyżenie", DATE_AT), status: "pending" },
  { key: "v1-client-colon", type: "sms", message: v1(CLIENT_COLON, SERVICE_QUOTED, DATE_AT, v1Forfeit("30.00")), status: "pending" },
  { key: "v1-service-quoted", type: "sms", message: v1("Anna Nowak", SERVICE_QUOTED, DATE_ICU78, v1Refund("99999999.99")), status: "pending" },
  { key: "v1-no-last-name", type: "sms", message: v1("Anna ", "Strzyżenie", DATE_AT), status: "pending" },
  // Szablon 2: wszystkie warianty, z telefonem i bez.
  { key: "v2-none", type: "sms", message: V2_NONE, status: "pending" },
  { key: "v2-none-phone", type: "sms", message: v2("Studio Ania", "Manicure", "9 grudnia 2026", v2None(": +48 000 600 701")), status: "pending" },
  { key: "v2-online", type: "sms", message: V2_ONLINE, status: "pending" },
  { key: "v2-manual", type: "sms", message: v2("Studio Ania", "Manicure", "1 pazdziernika 2026", v2Manual("30.00", ": 000600702")), status: "pending" },
  { key: "v2-manual-no-phone", type: "sms", message: v2("Salon", "Wizyta", "30 wrzesnia 2026", v2Manual("0.50")), status: "pending" },
  // Szablon 2: trudne znaki w nazwach salonu i usługi oraz w telefonie.
  { key: "v2-salon-colon", type: "sms", message: v2(SALON_COLON_GSM, SERVICE_QUOTED_GSM, "25 pazdziernika 2026", v2Online("1234.57")), status: "pending" },
  { key: "v2-salon-newline", type: "sms", message: v2(SALON_NEWLINE_GSM, "Peeling: \"kawowy\"", "9 grudnia 2026", v2None()), status: "pending" },
  { key: "v2-phone-trailing-dot", type: "sms", message: v2("Studio Ania", "Manicure", "9 grudnia 2026", v2None(": 000 600 703.")), status: "pending" },
  { key: "v2-phone-newline", type: "sms", message: v2("Studio Ania", "Manicure", "9 grudnia 2026", v2Manual("50.00", ": 000 600 704\nwew. 12")), status: "pending" },
];

const SENT_AT = new Date("2026-11-20T10:00:00.000Z");

const UNCHANGED: Seed[] = [
  { key: "sent", type: "sms", message: V2_NONE, status: "sent", sentAt: SENT_AT },
  { key: "pending-with-sent-at", type: "sms", message: V2_ONLINE, status: "pending", sentAt: SENT_AT },
  { key: "push-same-text", type: "push", message: V2_NONE, status: "pending" },
  { key: "email-same-text", type: "email", message: V1, status: "pending" },
  // SMS o zwrocie (refund.ts, obie wersje) i asystent głosowy — poza zakresem 0021.
  { key: "refund-sms", type: "sms", message: refundSms("Anna Nowak", "50.00", "Strzyżenie", DATE_AT), status: "pending" },
  { key: "refund-sms-link", type: "sms", message: refundSms(CLIENT_NEWLINE, "0.00", SERVICE_QUOTED, DATE_ICU78, REFUND_LINK), status: "pending" },
  { key: "voice-sms", type: "sms", message: voiceSms("Anna Nowak", "Strzyżenie", DATE_AT, v1Refund("50.00")), status: "pending" },
  { key: "voice-sms-plain", type: "sms", message: voiceSms(CLIENT_COLON, SERVICE_QUOTED, DATE_ICU78), status: "pending" },
  // Dopisek, przedrostek, dopisek po nowej linii: ^…$ kotwiczą cały tekst.
  { key: "suffix", type: "sms", message: `${V2_NONE} Zarezerwuj: https://example.invalid`, status: "pending" },
  { key: "prefix", type: "sms", message: `Przypomnienie. ${V1}`, status: "pending" },
  { key: "suffix-after-newline-v1", type: "sms", message: `${V1}\nOdpowiedz TAK`, status: "pending" },
  { key: "suffix-after-newline-v2", type: "sms", message: `${V2_ONLINE}\nStudio Ania`, status: "pending" },
  { key: "v1-bad-amount", type: "sms", message: v1("Anna Nowak", "Strzyżenie", DATE_AT, v1Refund("50")), status: "pending" },
  { key: "v2-polish-letters", type: "sms", message: v2("Studio Ania", "Manicure", "9 grudnia 2026", v2None()).replace("odwolana", "odwołana"), status: "pending" },
  { key: "system", type: "system", message: "Niski stan magazynowy", status: "pending" },
];

const ids = { salon: "" };
const rowIds = new Map<string, string>();

/** Instrukcje pliku jak u migratora: podział po statement-breakpoint, jedna transakcja (SET LOCAL). */
async function runMigration(): Promise<void> {
  const statements = MIGRATION_SQL.split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter(Boolean);
  await h!.db.transaction(async (tx) => {
    for (const statement of statements) await tx.execute(sql.raw(statement));
  });
}

async function rowsByKey(): Promise<Map<string, { status: string; message: string; sentAt: Date | null }>> {
  const rows = await h!.db
    .select({ id: notifications.id, status: notifications.status, message: notifications.message, sentAt: notifications.sentAt })
    .from(notifications)
    .where(inArray(notifications.id, [...rowIds.values()]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Map<string, { status: string; message: string; sentAt: Date | null }>();
  for (const [key, id] of rowIds) {
    const row = byId.get(id);
    if (!row) throw new Error(`brak wiersza testu: ${key}`);
    out.set(key, { status: row.status, message: row.message, sentAt: row.sentAt });
  }
  return out;
}

const suite = h ? describe : describe.skip;

suite("migracja 0021: stare powiadomienia o odwołaniu pending → failed, prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values({ id: OWNER, name: `IT T3 notifmig ${RUN}`, email: `${OWNER}@example.invalid`, emailVerified: true });
    const [s] = await db.insert(salons).values({ name: `IT T3 notifmig ${RUN}`, ownerId: OWNER }).returning({ id: salons.id });
    ids.salon = s!.id;

    for (const seed of [...CHANGED, ...UNCHANGED]) {
      const [row] = await db
        .insert(notifications)
        .values({
          salonId: ids.salon,
          clientId: null,
          type: seed.type,
          message: seed.message,
          status: seed.status,
          sentAt: seed.sentAt ?? null,
        })
        .returning({ id: notifications.id });
      rowIds.set(seed.key, row!.id);
    }

    await runMigration();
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

  it.each(CHANGED.map((s) => [s.key, s] as const))("a) %s → failed, treść i sent_at bez zmian", async (key, seed) => {
    const row = (await rowsByKey()).get(key)!;
    expect(row.status).toBe("failed");
    expect(row.message).toBe(seed.message);
    expect(row.sentAt).toBeNull();
  });

  it.each(UNCHANGED.map((s) => [s.key, s] as const))("b) %s → bez zmian", async (key, seed) => {
    const row = (await rowsByKey()).get(key)!;
    expect(row.status).toBe(seed.status);
    expect(row.message).toBe(seed.message);
    expect(row.sentAt?.getTime() ?? null).toBe(seed.sentAt?.getTime() ?? null);
  });

  it("c) drugi przebieg niczego nie zmienia (idempotencja)", async () => {
    const before = await rowsByKey();
    await runMigration();
    expect(await rowsByKey()).toEqual(before);
  });
});
