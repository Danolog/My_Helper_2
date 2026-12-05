import { waitingList } from "@/lib/schema";

/**
 * Pola wpisu listy oczekujących, które trasy portalu klientki
 * (`/api/client/waiting-list`, `/api/client/waiting-list/[id]`) zwracają po
 * zapisie, odrzuceniu i usunięciu wpisu (`.returning(...)`).
 *
 * Jawna lista zamiast całego wiersza: nowa kolumna tabeli (np. notatka
 * personelu do wpisu) nie trafi do klientki bez decyzji. Poza listą celowo:
 * `clientId` (id karty salonu), `acceptToken` (sekret linku akceptacji),
 * `offeredEmployeeId`, `source`, `clientRequestConfirmedAt`,
 * `createdByUserId` (konto personelu). Kryterium 19, uwaga U1 raportu Ryana.
 */
export const PORTAL_WAITING_LIST_COLUMNS = {
  id: waitingList.id,
  salonId: waitingList.salonId,
  serviceId: waitingList.serviceId,
  preferredEmployeeId: waitingList.preferredEmployeeId,
  preferredDate: waitingList.preferredDate,
  notifiedAt: waitingList.notifiedAt,
  accepted: waitingList.accepted,
  offeredStartTime: waitingList.offeredStartTime,
  offeredEndTime: waitingList.offeredEndTime,
  existingAppointmentId: waitingList.existingAppointmentId,
  createdAt: waitingList.createdAt,
};
