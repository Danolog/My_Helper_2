/**
 * Bon opłacony (ze zdarzeniami) i zgoda po zmianie (potwierdzona linkiem, potem wycofana) dla
 * testu kopii (`cutover-copy`, migracja 0042).
 *
 * Wiersze powstają w źródle zwykłą drogą (INSERT oczekującego bonu i zgody, potem UPDATE oznaczenia
 * wpłaty, potwierdzenia i wycofania, zdarzenia z czasem transakcji). Odtworzenie ich jednym INSERT
 * (COPY pg_restore --data-only) rolą spoza właściciela tabel daje MHV01 (bon nie oczekujący),
 * MHV06 (zdarzenie z czasem źródła) i MHC01 (zgoda z gotowym potwierdzeniem); kopia z nimi dowodzi,
 * że ścieżka odtwarzania (właściciel tabel) przenosi je w stanie ze źródła.
 * Własny salon testu; usuwa go `deleteRestoreRows` (kaskada).
 */
import { randomBytes } from "node:crypto";
import type postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

export type RestoreRows = { userId: string; salonId: string; voucherId: string; consentId: string };

const token43 = () => randomBytes(32).toString("base64url");

/** Czas w mikrosekundach epoki (tekst): niezależny od strefy sesji. */
const US = (col: string) => `(extract(epoch from ${col}) * 1000000)::bigint::text`;

export async function insertRestoreRows(sql: Sql, tag: string): Promise<RestoreRows> {
  const userId = `${tag}-restore`;
  return sql.begin(async (tx) => {
    await tx.unsafe(`INSERT INTO "user" (id, name, email) VALUES ($1, 'IT kopia', $2)`, [userId, `${userId}@example.invalid`]);
    const [salon] = await tx.unsafe(`INSERT INTO salons (name, owner_id) VALUES ($1, $2) RETURNING id::text AS id`, [`IT kopia ${tag}`, userId]);
    const salonId = String(salon!.id);
    const [client] = await tx.unsafe(
      `INSERT INTO clients (salon_id, first_name, last_name) VALUES ($1::uuid, 'Anna', 'Testowa') RETURNING id::text AS id`,
      [salonId],
    );
    const [voucher] = await tx.unsafe(
      `INSERT INTO vouchers (salon_id, kind, title, code_hash, vat_kind, vat_rate, net_value_gr, initial_value_gr, balance_gr,
                             buyer_name, buyer_email, validity_months)
       VALUES ($1::uuid, 'amount', 'Bon 200 zł', $2, 'multi_purpose', '23', 16260, 20000, 20000, 'Anna', 'kupujaca@example.invalid', 12)
       RETURNING id::text AS id`,
      [salonId, token43()],
    );
    const voucherId = String(voucher!.id);
    const event = (kind: string, prev: string | null, next: string) =>
      tx.unsafe(
        `INSERT INTO voucher_events (salon_id, voucher_id, kind, previous_value, new_value, actor_kind, actor_user_id)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'staff', $6)`,
        [salonId, voucherId, kind, prev, next, userId],
      );
    await event("issued", null, "pending_payment");
    await tx.unsafe(
      `UPDATE vouchers SET status = 'active', payment_marked_at = now(), payment_marked_by = $2, valid_until = now() + interval '12 months'
       WHERE id = $1::uuid`,
      [voucherId, userId],
    );
    await event("payment_marked", "pending_payment", "active");
    const [consent] = await tx.unsafe(
      `INSERT INTO client_consents (salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token, confirm_token, contact_hash)
       VALUES ($1::uuid, $2::uuid, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1', $3, $4, $5)
       RETURNING id::text AS id`,
      [salonId, String(client!.id), token43(), token43(), token43()],
    );
    const consentId = String(consent!.id);
    await tx.unsafe(`UPDATE client_consents SET confirmed_at = now(), confirmed_via = 'link', confirm_token = NULL WHERE id = $1::uuid`, [consentId]);
    await tx.unsafe(`UPDATE client_consents SET withdrawn_at = now(), withdrawn_source = 'link' WHERE id = $1::uuid`, [consentId]);
    return { userId, salonId, voucherId, consentId };
  });
}

/** Stan bonu, jego zdarzeń i zgody (porównywany między źródłem a celem kopii). */
export async function readRestoreRows(sql: Sql, rows: RestoreRows) {
  const vouchers = await sql.unsafe(
    `SELECT status, balance_gr, ${US("payment_marked_at")} AS paid_us, ${US("valid_until")} AS valid_us
     FROM public.vouchers WHERE id = $1::uuid`,
    [rows.voucherId],
  );
  const events = await sql.unsafe(
    `SELECT kind, ${US("created_at")} AS us FROM public.voucher_events WHERE voucher_id = $1::uuid ORDER BY created_at, kind`,
    [rows.voucherId],
  );
  const consents = await sql.unsafe(
    `SELECT confirmed_via, ${US("confirmed_at")} AS confirmed_us, withdrawn_source, ${US("withdrawn_at")} AS withdrawn_us, contact_hash IS NOT NULL AS has_contact
     FROM public.client_consents WHERE id = $1::uuid`,
    [rows.consentId],
  );
  return { vouchers: [...vouchers], events: [...events], consents: [...consents] };
}

/** Usuwa salon testu (kaskada: bon, zdarzenia, karta, zgoda) i konto. */
export async function deleteRestoreRows(sql: Sql, rows: RestoreRows): Promise<void> {
  await sql.unsafe(`DELETE FROM public.salons WHERE id = $1::uuid`, [rows.salonId]);
  await sql.unsafe(`DELETE FROM public."user" WHERE id = $1`, [rows.userId]);
}
