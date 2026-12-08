/**
 * Wiersz śladu zdjęć (`visit_photo_audit_events`, migracja 0041) dla testów kopii
 * (`cutover-copy`, `cutover-copy-reverse`, `cutover-compare`).
 *
 * Czas wpisu 2 dni przed transakcją kopii: odtworzenie takiego wiersza rolą spoza właściciela
 * tabeli daje MHA01 (wyzwalacz `visit_photo_audit_events_guard`), więc kopia z tym wierszem
 * dowodzi, że ścieżka odtwarzania (właściciel tabel) przenosi ślad z czasem źródła.
 * Wstawia go właściciel tabel (rola testu). Wiersza młodszego niż 365 dni nie da się usunąć:
 * zostaje w bazie CI (efemerycznej), jak wiersze z visit-photo-audit.pg.test.ts.
 */
import { randomUUID } from "node:crypto";
import type postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

/** Czas wpisu w mikrosekundach epoki (tekst): niezależny od strefy sesji. */
export type AuditRowState = { n: number; us: string | null };

export async function insertOldAuditRow(sql: Sql, actor: string): Promise<{ id: string; us: string }> {
  const id = randomUUID();
  const rows = await sql.unsafe(
    `INSERT INTO public.visit_photo_audit_events (id, salon_id, photo_id, event, actor_user_id, created_at)
     VALUES ($1::uuid, $2::uuid, $3::uuid, 'visit_photo.read', $4, now() - interval '2 days')
     RETURNING (extract(epoch from created_at) * 1000000)::bigint::text AS us`,
    [id, randomUUID(), randomUUID(), actor],
  );
  const us = rows[0]?.us;
  if (typeof us !== "string") throw new Error("brak wiersza śladu po INSERT");
  return { id, us };
}

export async function readAuditRow(sql: Sql, id: string): Promise<AuditRowState> {
  const rows = await sql.unsafe(
    `SELECT count(*)::int AS n, max((extract(epoch from created_at) * 1000000)::bigint)::text AS us
     FROM public.visit_photo_audit_events WHERE id = $1::uuid`,
    [id],
  );
  return { n: Number(rows[0]?.n), us: (rows[0]?.us as string | null | undefined) ?? null };
}

export async function countAuditRows(sql: Sql): Promise<number> {
  const rows = await sql.unsafe(`SELECT count(*)::int AS n FROM public.visit_photo_audit_events`);
  return Number(rows[0]?.n);
}
