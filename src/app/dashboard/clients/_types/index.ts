/** Wiersz z GET /api/clients (LIST_CLIENT_COLUMNS w trasie + lastVisit). */
export interface Client {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  allergies: string | null;
  favoriteEmployeeId: string | null;
  createdAt: string;
  lastVisit: string | null;
}

export interface ClientFiltersState {
  dateAddedFrom: string;
  dateAddedTo: string;
  lastVisitFrom: string;
  lastVisitTo: string;
  hasAllergies: boolean;
}

export const EMPTY_FILTERS: ClientFiltersState = {
  dateAddedFrom: "",
  dateAddedTo: "",
  lastVisitFrom: "",
  lastVisitTo: "",
  hasAllergies: false,
};
