/**
 * Historia importów klientek i cofnięcie paczki (spec „Przeprowadzka”, sekcja 13;
 * decyzja Ethana E-6, warunki z recenzji #689 i #691).
 *
 * Trasy `GET /api/clients/imports` i `DELETE /api/clients/imports/[id]` tylko
 * wołają ten moduł. Dane salonu wyłącznie przez `forSalon(salonId).raw` z jawnym
 * `eq(salonId)`; `salonId` zawsze z sesji.
 *
 * Prywatność: ani historia, ani wynik cofnięcia nie niosą danych klientek, tylko
 * liczby, daty, źródło i stan cofnięcia.
 */
import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import {
  aiConversations,
  appointments,
  clientConsents,
  clientImports,
  clients,
  invoices,
  loyaltyPoints,
  marketingConsents,
  notifications,
  reviews,
  slotOfferSends,
  visitPhotos,
  waitingList,
} from "@/lib/schema";
import { lockSalonImports } from "@/lib/server/client-import";
import { forSalon } from "@/lib/server/repository";

/** Ile dni od importu można go cofnąć (liczone czasem bazy). */
export const IMPORT_REVERT_WINDOW_DAYS = 7;
/** Najwięcej paczek w historii (limit dobowy to 10, więc to ponad tydzień importów). */
export const IMPORT_HISTORY_LIMIT = 100;
/** Okno cofnięcia jako literał SQL ze stałej (nie z wejścia). */
const REVERT_WINDOW = sql.raw(`interval '${IMPORT_REVERT_WINDOW_DAYS} days'`);

export const IMPORT_NOT_FOUND_CODE = "IMPORT_NOT_FOUND";
export const IMPORT_ALREADY_REVERTED_CODE = "ALREADY_REVERTED";
export const IMPORT_REVERT_EXPIRED_CODE = "REVERT_EXPIRED";

/**
 * Każda kolumna schematu z kluczem obcym do `clients.id`. Karta, na którą
 * wskazuje choć jeden wiersz z tych kolumn (wizyta, także odwołana, lista
 * oczekujących, punkty, zgody marketingowe, faktura, opinia, powiadomienie,
 * rozmowa AI), zostaje w kartotece: część kluczy ma `SET NULL`, więc bez tego
 * warunku zostałyby osierocone wizyty i faktury.
 *
 * Listy nie poprawia się ręcznie „na oko”: test-strażnik
 * `__tests__/lib/client-import-revert-references.test.ts` porównuje ją
 * z kluczami obcymi w `src/lib/schema.ts` i czerwieni się, gdy dojdzie nowa
 * tabela z kluczem do `clients` bez decyzji.
 */
export const CLIENT_REFERENCES: readonly { table: PgTable; column: AnyPgColumn }[] = [
  { table: appointments, column: appointments.clientId },
  { table: reviews, column: reviews.clientId },
  { table: notifications, column: notifications.clientId },
  { table: waitingList, column: waitingList.clientId },
  { table: loyaltyPoints, column: loyaltyPoints.clientId },
  { table: invoices, column: invoices.clientId },
  { table: aiConversations, column: aiConversations.clientId },
  { table: marketingConsents, column: marketingConsents.clientId },
  // Rejestr zgód: karta z jakimkolwiek wierszem zgody (także wycofanym) zostaje — dowód zgody.
  { table: clientConsents, column: clientConsents.clientId },
  // Zdjęcie wizyty (0036): karta ze zdjęciem zostaje; cofnięcie importu nie usuwa pośrednio obiektów zasobnika.
  { table: visitPhotos, column: visitPhotos.clientId },
  // Ślad wysyłki powiadomień o okienkach (0044): wysyłka wymaga zgody, więc karta i tak zostaje; wpis dla kompletu FK.
  { table: slotOfferSends, column: slotOfferSends.clientId },
];

/**
 * Warunek kart, które cofnięcie usuwa: karta z tej paczki i z tego salonu, bez
 * zgody na dane o zdrowiu, bez blokady (ślad dowodowy) i bez żadnego wiersza
 * w tabelach z `CLIENT_REFERENCES`. Zmiany w samej karcie (np. dopisany
 * telefon) nie chronią jej przed usunięciem — ekran to mówi.
 */
export function revertableCardsWhere(importId: string, salonId: string): SQL {
  return and(
    eq(clients.importId, importId),
    eq(clients.salonId, salonId),
    isNull(clients.healthDataConsentAt),
    isNull(clients.blockedAt),
    ...CLIENT_REFERENCES.map(
      ({ table, column }) => sql`not exists (select 1 from ${table} where ${column} = ${clients.id})`
    )
  )!;
}

export interface ClientImportHistoryItem {
  id: string;
  createdAt: Date;
  source: string;
  rowsTotal: number;
  added: number;
  duplicates: number;
  rejected: number;
  revertedAt: Date | null;
  reverted: number | null;
  /** Koniec okna cofnięcia (`createdAt` + 7 dni). */
  revertableUntil: Date;
  /** Niecofnięta i w oknie 7 dni (czas bazy). */
  canRevert: boolean;
}

/**
 * Historia paczek salonu, od najnowszej. Bez `created_by`, `reverted_by`
 * i wersji oświadczeń (dowód zostaje w bazie), bez danych klientek.
 */
export async function listClientImports(salonId: string): Promise<ClientImportHistoryItem[]> {
  return forSalon(salonId).raw((tx) =>
    tx
      .select({
        id: clientImports.id,
        createdAt: clientImports.createdAt,
        source: clientImports.source,
        rowsTotal: clientImports.rowsTotal,
        added: clientImports.addedCount,
        duplicates: clientImports.duplicateCount,
        rejected: clientImports.rejectedCount,
        revertedAt: clientImports.revertedAt,
        reverted: clientImports.revertedCount,
        revertableUntil: sql<Date>`${clientImports.createdAt} + ${REVERT_WINDOW}`.mapWith(
          clientImports.createdAt
        ),
        canRevert: sql<boolean>`(${clientImports.revertedAt} is null and ${clientImports.createdAt} > now() - ${REVERT_WINDOW})`.mapWith(
          Boolean
        ),
      })
      .from(clientImports)
      .where(eq(clientImports.salonId, salonId))
      .orderBy(desc(clientImports.createdAt))
      .limit(IMPORT_HISTORY_LIMIT)
  );
}

export type ClientImportRevertOutcome =
  | { kind: "reverted"; reverted: number; kept: number }
  | { kind: "notFound" }
  | { kind: "alreadyReverted" }
  | { kind: "expired" };

/**
 * Zapis cofnięcia nie trafił w wiersz (`reverted_at` ustawione między odczytem
 * a UPDATE). Pod blokadą salonu nie powinno się zdarzyć; rzucamy, żeby cała
 * transakcja (razem z usunięciem kart) się wycofała.
 */
export class ClientImportRevertConflict extends Error {
  constructor() {
    super("client_imports: cofnięcie bez wiersza do zapisu");
    this.name = "ClientImportRevertConflict";
  }
}

/**
 * Cofnięcie paczki w JEDNEJ transakcji `forSalon(salonId).raw`:
 * 1. blokada salonu (ta sama co import, z `lock_timeout`);
 * 2. paczka tego salonu (inaczej `notFound`), niecofnięta (`alreadyReverted`),
 *    nie starsza niż 7 dni wg czasu bazy (`expired`);
 * 3. `FOR UPDATE` na kartach paczki: równoległy zapis wizyty dla takiej karty
 *    kończy się przed nami (i jest widoczny w kroku 4) albo czeka na nasz COMMIT;
 * 4. DELETE kart spełniających `revertableCardsWhere`;
 * 5. UPDATE `client_imports` tylko trzech kolumn cofnięcia, z `reverted_at IS NULL`.
 * Odmowa (2) nic nie zapisuje. Błąd w trakcie cofa całą transakcję.
 */
export async function revertClientImport(input: {
  salonId: string;
  userId: string;
  importId: string;
}): Promise<ClientImportRevertOutcome> {
  const { salonId, userId, importId } = input;
  return forSalon(salonId).raw(async (tx): Promise<ClientImportRevertOutcome> => {
    await lockSalonImports(tx, salonId);

    const [batch] = await tx
      .select({
        id: clientImports.id,
        revertedAt: clientImports.revertedAt,
        inWindow: sql<boolean>`(${clientImports.createdAt} > now() - ${REVERT_WINDOW})`.mapWith(
          Boolean
        ),
      })
      .from(clientImports)
      .where(and(eq(clientImports.id, importId), eq(clientImports.salonId, salonId)))
      .limit(1);
    if (!batch) return { kind: "notFound" };
    if (batch.revertedAt !== null) return { kind: "alreadyReverted" };
    if (!batch.inWindow) return { kind: "expired" };

    const cards = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.importId, importId), eq(clients.salonId, salonId)))
      .for("update");

    const deleted = await tx
      .delete(clients)
      .where(revertableCardsWhere(importId, salonId))
      .returning({ id: clients.id });

    // Tylko kolumny z GRANT UPDATE (reverted_at, reverted_by, reverted_count).
    const [marked] = await tx
      .update(clientImports)
      .set({ revertedAt: sql`now()`, revertedBy: userId, revertedCount: deleted.length })
      .where(and(eq(clientImports.id, importId), eq(clientImports.salonId, salonId), isNull(clientImports.revertedAt)))
      .returning({ id: clientImports.id });
    if (!marked) throw new ClientImportRevertConflict();

    return { kind: "reverted", reverted: deleted.length, kept: cards.length - deleted.length };
  });
}
