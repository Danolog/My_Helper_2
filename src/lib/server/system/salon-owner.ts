/**
 * Wyjście systemowe: adres e-mail właściciela salonu do powiadomień o planie
 * (dziś: nieudana płatność za plan z webhooka Stripe, bez sesji użytkownika).
 *
 * Dlaczego pula systemowa, a nie `forSalon`: adres jest w tabeli Better Auth
 * `user` (bez `salon_id`) — to dane konta właściciela, nie dane salonu.
 *
 * Co czyta: wyłącznie kolumnę `email` konta wskazanego w `salons.owner_id`
 * jednego salonu. `salonId` ma pochodzić z wiersza subskrypcji odczytanego
 * pod blokadą (podpisane zdarzenie Stripe), nigdy z treści żądania.
 *
 * Błąd bazy propaguje do wołającego.
 */
import { eq } from "drizzle-orm";
import { salons, user } from "@/lib/schema";
import { dbSystem } from "./db-system";

/** E-mail właściciela salonu albo null (salon bez właściciela, brak konta, pusty adres). */
export async function findSalonOwnerEmail(salonId: string): Promise<string | null> {
  const [row] = await dbSystem
    .select({ email: user.email })
    .from(salons)
    .innerJoin(user, eq(user.id, salons.ownerId))
    .where(eq(salons.id, salonId))
    .limit(1);
  const email = row?.email?.trim();
  return email ? email : null;
}
