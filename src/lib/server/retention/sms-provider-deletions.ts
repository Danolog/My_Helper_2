/**
 * Kolejka usunięć danych SMS u dostawcy (tabela `sms_provider_deletions`, migracja 0029).
 *
 * Dostawca SMS (JustSend, SMSAPI) trzyma kopię numeru i treści wysłanej wiadomości
 * i usuwa ją na prośbę po identyfikatorze wiadomości (`notifications.provider_message_id`).
 * Każda droga, która usuwa albo anonimizuje wiersze `notifications`, najpierw przenosi
 * je tutaj — w TEJ SAMEJ transakcji i PRZED usunięciem albo anonimizacją:
 * - anonimizacja klienta (`anonymizeClientData`) — `queueSmsProviderDeletions`;
 * - usunięcie salonu i danych testowych (bloki SQL ze `scripts/delete-one-salon-sql.ts`
 *   i `scripts/cleanup-test-data-sql.ts`) — `smsProviderDeletionsInsertSql`;
 * - przyszłe zadanie retencji 12 miesięcy — `queueSmsProviderDeletions` ze źródłem
 *   `retention_12m` (strażnik: `__tests__/lint/sms-provider-deletions-guard.test.ts`).
 *
 * Do kolejki trafiają wszystkie wiersze z prawdziwym dostawcą, także bez identyfikatora
 * (dostawca go nie podał, np. przekroczony czas): prośba obejmuje wtedy przedział dat.
 * `simulation` i NULL nic nie wysłały, więc nie trafiają. Bez numeru, treści i klienta.
 * Ta sama wiadomość trafia raz (`ON CONFLICT (notification_id) DO NOTHING`).
 *
 * Importy względne: moduł czytają też skrypty uruchamiane przez tsx (generatory bloków SQL).
 */
import { sql } from "drizzle-orm";
import { SMS_PROVIDER_DELETION_SOURCES } from "../../schema";
import type { DbTx } from "../repository";

/** Dostawcy, którzy trzymają kopię wiadomości (lista z CHECK w 0029). */
export const SMS_PROVIDERS_WITH_COPY = ["justsend", "smsapi"] as const;

/** Droga, która dodała wiersz do kolejki (lista z CHECK w 0029). */
export type SmsProviderDeletionSource = (typeof SMS_PROVIDER_DELETION_SOURCES)[number];

function assertSource(source: string): asserts source is SmsProviderDeletionSource {
  if (!(SMS_PROVIDER_DELETION_SOURCES as readonly string[]).includes(source)) {
    throw new Error(`sms_provider_deletions: nieznane źródło ${JSON.stringify(source)}`);
  }
}

/** Początek INSERT … SELECT do warunku zakresu (alias `n` = `public.notifications`). */
function insertHead(source: SmsProviderDeletionSource): string {
  const providers = SMS_PROVIDERS_WITH_COPY.map((p) => `'${p}'`).join(", ");
  return [
    "INSERT INTO public.sms_provider_deletions (salon_id, notification_id, provider, provider_message_id, message_created_at, source)",
    `SELECT n.salon_id, n.id, n.provider, n.provider_message_id, n.created_at, '${source}'`,
    "FROM public.notifications n",
    `WHERE n.provider IN (${providers})`,
  ].join("\n");
}

const ON_CONFLICT = "ON CONFLICT (notification_id) DO NOTHING";

/**
 * Tekst SQL dla bloków PL/pgSQL (usunięcie salonu, dane testowe): INSERT … SELECT
 * z `public.notifications n` zawężony warunkiem `scope` (wyrażenie SQL po aliasie `n`).
 * Wołający wstawia go PRZED instrukcją, która usuwa albo zmienia te wiersze.
 */
export function smsProviderDeletionsInsertSql(scope: string, source: SmsProviderDeletionSource): string {
  assertSource(source);
  if (!scope.trim()) throw new Error("sms_provider_deletions: pusty warunek zakresu");
  return `${insertHead(source)}\n  AND (${scope})\n${ON_CONFLICT}`;
}

export type QueueSmsProviderDeletionsScope = {
  salonId: string;
  /** Tylko wiadomości tego klienta; bez niego cały salon. */
  clientId?: string;
  /** Tylko wiadomości utworzone przed tą chwilą (retencja). */
  createdBefore?: Date;
  source: SmsProviderDeletionSource;
};

/**
 * Przenosi do kolejki wiadomości salonu (opcjonalnie klienta, opcjonalnie starsze niż
 * `createdBefore`). Wołać w transakcji, która potem usuwa albo anonimizuje te wiersze
 * `notifications`, i przed tym zapytaniem. `tx` z `forSalon(salonId)`: RLS przepuści
 * tylko wiersze tego salonu; warunek `salon_id` jest też jawny.
 *
 * @returns liczba nowych wierszy kolejki (bez tych, które już w niej były).
 * @throws Error gdy `salonId` albo podany `clientId` jest pusty, albo źródło spoza listy.
 */
export async function queueSmsProviderDeletions(tx: DbTx, scope: QueueSmsProviderDeletionsScope): Promise<number> {
  const { salonId, clientId, createdBefore, source } = scope;
  assertSource(source);
  if (!salonId || clientId === "") {
    throw new Error("queueSmsProviderDeletions: salonId (i clientId, jeśli podany) wymagane");
  }
  const byClient = clientId === undefined ? sql`` : sql` AND n.client_id = ${clientId}`;
  const byDate = createdBefore === undefined ? sql`` : sql` AND n.created_at < ${createdBefore.toISOString()}`;
  const result: unknown = await tx.execute(
    sql`${sql.raw(insertHead(source))}\n  AND n.salon_id = ${salonId}${byClient}${byDate}\n${sql.raw(ON_CONFLICT)}\nRETURNING notification_id`
  );
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown[] } | null)?.rows;
  return rows?.length ?? 0;
}
