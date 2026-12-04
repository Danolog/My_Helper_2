export interface Employee {
  id: string;
  salonId: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  photoUrl: string | null;
  role: string;
  isActive: boolean;
  color: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Client {
  id: string;
  salonId: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  preferences: string | null;
  allergies: string | null;
  favoriteEmployeeId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Service {
  id: string;
  salonId: string;
  categoryId: string | null;
  name: string;
  description: string | null;
  basePrice: string;
  baseDuration: number;
  suggestedNextVisitDays: number | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Appointment {
  id: string;
  salonId: string;
  clientId: string | null;
  employeeId: string;
  serviceId: string | null;
  startTime: Date;
  endTime: Date;
  status: "scheduled" | "confirmed" | "completed" | "cancelled" | "no_show";
  notes: string | null;
  depositAmount: string | null;
  depositPaid: boolean;
  /** Rabat z kodu promocyjnego (numeric jako tekst); lista wizyt zwraca go z wierszem. */
  discountAmount?: string | null;
  /**
   * Gość bez konta (rezerwacja bez kartoteki klienta). Lista wizyt zwraca samo
   * imię; telefon i e-mail gościa są tylko w szczegółach wizyty (/api/appointments/[id]).
   */
  guestName?: string | null;
  createdAt: Date;
  updatedAt: Date;
  client?: AppointmentListClient | null;
  employee?: AppointmentListEmployee | null;
  service?: AppointmentListService | null;
}

/**
 * Pola klienta, pracownika i usługi w liście wizyt (GET /api/appointments) —
 * dokładnie lista kolumn trasy. Bez kontaktów, notatek, urodzin, blokady,
 * prowizji: tych danych lista nie wysyła.
 */
export type AppointmentListClient = Pick<Client, "id" | "firstName" | "lastName" | "allergies" | "preferences">;
export type AppointmentListEmployee = Pick<Employee, "id" | "firstName" | "lastName" | "color" | "isActive">;
export type AppointmentListService = Pick<
  Service,
  "id" | "name" | "basePrice" | "baseDuration" | "suggestedNextVisitDays"
>;

export interface CalendarEvent {
  id: string;
  title: string;
  start: Date;
  end: Date;
  employeeId: string;
  employeeColor: string;
  appointment: Appointment;
}

export interface TimeSlot {
  time: Date;
  displayTime: string;
}

export interface WorkSchedule {
  id: string;
  employeeId: string;
  dayOfWeek: number; // 0=Sunday, 1=Monday, etc.
  startTime: string; // e.g., "09:00"
  endTime: string; // e.g., "17:00"
  createdAt: Date;
}

export interface TimeBlock {
  id: string;
  employeeId: string;
  startTime: Date;
  endTime: Date;
  blockType: "break" | "vacation" | "personal" | "holiday" | "other";
  reason: string | null;
  createdAt: Date;
  employee?: Employee | null;
}

export type CalendarView = "day" | "week" | "month";
