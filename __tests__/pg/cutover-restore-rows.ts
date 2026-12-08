/**
 * Bon opłacony (ze zdarzeniami) i zgoda po zmianie (potwierdzona linkiem, potem wycofana) dla
 * testu kopii (`cutover-copy`, migracja 0042); od 0045 także zdjęcie wizyty udostępnione z aktywnymi
 * zgodami na social i galerię oraz wpis galerii ze zdjęcia.
 *
 * Wiersze powstają w źródle zwykłą drogą (INSERT oczekującego bonu i zgody, potem UPDATE oznaczenia
 * wpłaty, potwierdzenia i wycofania, zdarzenia z czasem transakcji). Odtworzenie ich jednym INSERT
 * (COPY pg_restore --data-only) rolą spoza właściciela tabel daje MHV01 (bon nie oczekujący),
 * MHV06 (zdarzenie z czasem źródła) i MHC01 (zgoda z gotowym potwierdzeniem); kopia z nimi dowodzi,
 * że ścieżka odtwarzania (właściciel tabel) przenosi je w stanie ze źródła. Zdjęcie udostępnione
 * i wpis galerii wstawione rolą spoza właściciela tabel przed swoimi zgodami dają MHC03; kopia
 * z nimi dowodzi, że odtworzenie nie zależy od kolejności tabel w strumieniu.
 * Własny salon testu; usuwa go `deleteRestoreRows` (kaskada).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";
import type postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

export type RestoreRows = { userId: string; salonId: string; voucherId: string; consentId: string; photoId: string };

const token43 = () => randomBytes(32).toString("base64url");
/** SHA-256 (hex) bajtów zdjęcia; ten sam w wierszu zdjęcia i w zgodach. */
const PHOTO_HASH = "0123456789abcdef".repeat(4);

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
    const photoId = await insertSharedPhoto(tx, salonId, String(client!.id), userId);
    return { userId, salonId, voucherId, consentId, photoId };
  });
}

/**
 * Zdjęcie wizyty zwykłą drogą aplikacji: wiersz z wydaniem linku (0040, 0041), decyzje klientki
 * z linku na social i galerię (dowód przepisany z wiersza zdjęcia), potem deklaracje personelu
 * i udostępnienie, na końcu wpis galerii z kopią z folderu salonu.
 */
async function insertSharedPhoto(tx: Pick<Sql, "unsafe">, salonId: string, clientId: string, userId: string): Promise<string> {
  const [photo] = await tx.unsafe(
    `INSERT INTO visit_photos (salon_id, client_id, object_name, content_hash, client_email_hash, consent_link_issued_by,
                               consent_link_attested_at, consent_link_statement_version)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, now(), $7)
     RETURNING id::text AS id`,
    [salonId, clientId, `${salonId}/${randomUUID()}.jpg`, PHOTO_HASH, token43(), userId, PHOTO_RECIPIENT_STATEMENT_VERSION],
  );
  const photoId = String(photo!.id);
  for (const purpose of ["zdjecie_social", "zdjecie_galeria"]) {
    await tx.unsafe(
      `INSERT INTO client_consents (salon_id, client_id, purpose, source, content_version, unsubscribe_token, confirmed_at, visit_photo_id,
                                    photo_hash, channel, contact_hash, link_issued_by, link_attested_at, link_statement_version)
       SELECT $1::uuid, $2::uuid, $3, 'link_zdjecia', $3 || '.link.v1', $4, now(), vp.id, vp.content_hash,
              'email', vp.client_email_hash, vp.consent_link_issued_by, vp.consent_link_attested_at, vp.consent_link_statement_version
       FROM visit_photos vp WHERE vp.id = $5::uuid`,
      [salonId, clientId, purpose, token43(), photoId],
    );
  }
  await tx.unsafe(
    `UPDATE visit_photos SET adult_confirmed_by = $2, adult_confirmed_at = now(), health_confirmed_by = $2, health_confirmed_at = now(),
       status = 'udostepniony', shared_at = now()
     WHERE id = $1::uuid`,
    [photoId, userId],
  );
  await tx.unsafe(`INSERT INTO gallery_photos (salon_id, visit_photo_id, after_photo_url) VALUES ($1::uuid, $2::uuid, $3)`, [
    salonId,
    photoId,
    `/uploads/zdjecia-wizyt/${salonId}/${randomUUID()}.jpg`,
  ]);
  return photoId;
}

/** Stan bonu, jego zdarzeń, zgody, zdjęcia, jego zgód i wpisu galerii (porównywany między źródłem a celem kopii). */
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
  const photos = await sql.unsafe(
    `SELECT status, content_hash, ${US("shared_at")} AS shared_us FROM public.visit_photos WHERE id = $1::uuid`,
    [rows.photoId],
  );
  const photoConsents = await sql.unsafe(
    `SELECT purpose, decision, photo_hash, ${US("confirmed_at")} AS confirmed_us, withdrawn_at IS NULL AS active
     FROM public.client_consents WHERE visit_photo_id = $1::uuid ORDER BY purpose`,
    [rows.photoId],
  );
  const gallery = await sql.unsafe(`SELECT after_photo_url FROM public.gallery_photos WHERE visit_photo_id = $1::uuid`, [rows.photoId]);
  return {
    vouchers: [...vouchers],
    events: [...events],
    consents: [...consents],
    photos: [...photos],
    photoConsents: [...photoConsents],
    gallery: [...gallery],
  };
}

/** Usuwa salon testu (kaskada: bon, zdarzenia, karta, zgody, zdjęcie, wpis galerii) i konto. */
export async function deleteRestoreRows(sql: Sql, rows: RestoreRows): Promise<void> {
  await sql.unsafe(`DELETE FROM public.salons WHERE id = $1::uuid`, [rows.salonId]);
  await sql.unsafe(`DELETE FROM public."user" WHERE id = $1`, [rows.userId]);
}
