/**
 * Server-side validation utilities using Zod 4.
 *
 * Provides structured validation for API endpoints with detailed error responses.
 * Returns field-level error messages in Polish for consistency with the UI.
 */
import { z } from "zod";
import {
  PUSH_ENDPOINT_MAX_LENGTH,
  isValidP256dh,
  isValidPushAuth,
  isValidPushEndpoint,
} from "@/lib/push-subscription";
import { COMPLETE_MESSAGES } from "@/lib/appointment-completion";
import { APPOINTMENT_NOTES_MAX_LENGTH } from "@/lib/appointment-limits";
import { bookingSourceField } from "@/lib/booking-source";
import { CLIENT_BLOCK_NOTE_MAX_LENGTH } from "@/lib/client-block";
import { salonPrivacyNoticeUrlError } from "@/lib/consents/salon-notice";
import { normalizePolishPhoneNumber } from "@/lib/phone";
import { PLANS_ON_SALE } from "@/lib/plan-catalog";
import { isValidRegistrationParam } from "@/lib/registration-params";
import { salonCityField, salonDistrictField } from "@/lib/salon-city";
import {
  SALON_ADDRESS_MAX_LENGTH,
  SALON_PHONE_INVALID_MESSAGE,
  SALON_PHONE_MAX_LENGTH,
} from "@/lib/salon-contact-fields";
import { SALON_INDUSTRY_INVALID_MESSAGE, SALON_INDUSTRY_TYPES } from "@/lib/salon-industry";
import { SALON_NAME_INVALID_MESSAGE, isValidSalonName } from "@/lib/salon-name";
import { SALON_NIP_INVALID_MESSAGE, parseSalonNip } from "@/lib/salon-nip";
import { SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE, parseSalonSellerLegalName } from "@/lib/salon-seller-legal-name";
import { SMS_MODES } from "@/lib/salon-phone-sms";
import { salonSlugProblem, salonSlugProblemMessage } from "@/lib/salon-slug";
import { isOwnUploadUrl } from "@/lib/upload-url";

// ==========================================
// Validation Helper
// ==========================================

/**
 * Validate request body against a Zod schema.
 * Returns null if valid, or a structured error response if invalid.
 */
export function validateBody<T extends z.ZodType>(
  schema: T,
  data: unknown
): ValidationErrorBody | null {
  const result = schema.safeParse(data);
  if (result.success) return null;
  return toValidationError(result.error);
}

export type ValidationErrorBody = { success: false; error: string; details: Record<string, string> };

function toValidationError(error: z.ZodError): ValidationErrorBody {
  const details: Record<string, string> = {};
  for (const issue of error.issues) {
    const path = issue.path.join(".") || "_root";
    // Only keep the first error per field
    if (!details[path]) {
      details[path] = issue.message;
    }
  }

  return {
    success: false,
    error: "Validation failed",
    details,
  };
}

/**
 * Jak validateBody, ale przy sukcesie zwraca SPARSOWANE dane (po transformacjach
 * schematu: null -> undefined, normalizacja telefonu). Trasa, której schemat
 * normalizuje wejście, musi czytać `data`, nie surowe body — inaczej
 * normalizacja nie dochodzi do logiki i zapisu.
 */
export function parseBody<T extends z.ZodType>(
  schema: T,
  data: unknown
): { ok: true; data: z.output<T> } | { ok: false; error: ValidationErrorBody } {
  const result = schema.safeParse(data);
  if (result.success) return { ok: true, data: result.data };
  return { ok: false, error: toValidationError(result.error) };
}

// ==========================================
// Reusable field schemas (Zod 4 compatible)
// ==========================================

const emailField = z
  .string()
  .email("Wprowadz poprawny adres email")
  .optional()
  .nullable()
  .or(z.literal(""));

const phoneField = z
  .string()
  .optional()
  .nullable()
  .or(z.literal(""))
  .refine(
    (val) => {
      if (!val || !val.trim()) return true;
      const trimmed = val.trim();
      if (/[^0-9\s+\-().]/.test(trimmed)) return false;
      const digits = trimmed.replace(/\D/g, "");
      return digits.length >= 7 && digits.length <= 15;
    },
    { message: "Numer telefonu musi miec 7-15 cyfr i zawierac tylko cyfry, spacje, +, -, (, )" }
  );

const requiredString = (fieldName: string) =>
  z
    .string({ message: `${fieldName} jest wymagane` })
    .min(1, `${fieldName} jest wymagane`)
    // UAT X-4: gorny limit dlugosci — bez tego np. imie 300 znakow przechodzilo
    .max(200, `${fieldName} jest zbyt dlugie (max 200 znakow)`);

/**
 * Parse a value to a positive number (> 0) with custom error messages.
 */
const positiveNumberField = (fieldName: string) =>
  z.preprocess(
    (val) => {
      if (typeof val === "number") return val;
      if (typeof val === "string" && val.trim() !== "") return Number(val);
      return undefined;
    },
    z.number({ message: `${fieldName} musi byc liczba` })
      .positive(`${fieldName} musi byc wieksza od 0`)
  );

/**
 * Kwota pieniezna: nieujemna i miesci sie w kolumnie numeric(10,2)
 * (max 99 999 999.99). Bez gornego limitu przepelnienie leci jako 500 z DB
 * (UAT C3).
 */
const priceField = (fieldName: string) =>
  z.preprocess(
    (val) => {
      if (typeof val === "number") return val;
      if (typeof val === "string" && val.trim() !== "") return Number(val);
      return undefined;
    },
    z
      .number({ message: `${fieldName} musi byc liczba` })
      .nonnegative(`${fieldName} nie może być ujemna`)
      .max(99999999.99, `${fieldName} jest zbyt duza (max 99 999 999.99)`)
  );

// ==========================================
// API Schemas
// ==========================================

/** Górny limit jawnych przypisań pracowników w żądaniu utworzenia usługi. */
const MAX_SERVICE_EMPLOYEE_IDS = 100;

export const createServiceSchema = z.object({
  salonId: requiredString("Salon ID"),
  categoryId: z.string().nullable().optional(),
  name: requiredString("Nazwa"),
  description: z.string().nullable().optional(),
  basePrice: priceField("Cena"),
  baseDuration: positiveNumberField("Czas trwania"),
  // Jawne przypisania pracowników. Podane (także puste) wyłączają automatyczne
  // przypisanie do jedynego pracownika salonu.
  employeeIds: z
    .array(z.string().uuid("Nieprawidłowy identyfikator pracownika"))
    .max(MAX_SERVICE_EMPLOYEE_IDS, "Za dużo pracowników")
    .optional(),
});

export const createClientSchema = z.object({
  salonId: requiredString("Salon ID"),
  firstName: requiredString("Imie"),
  lastName: requiredString("Nazwisko"),
  phone: phoneField,
  email: emailField,
  notes: z.string().nullable().optional(),
  preferences: z.string().nullable().optional(),
  allergies: z.string().nullable().optional(),
  // Zgoda na zapis informacji o zdrowiu. Czas i konto zgody nadaje serwer;
  // pola healthDataConsentAt/By przysłane w body trasa ignoruje (nie czyta ich).
  healthDataConsent: z.boolean().optional(),
  favoriteEmployeeId: z.string().nullable().optional(),
  requireDeposit: z.boolean().optional(),
  depositType: z.enum(["percentage", "fixed"]).optional(),
  depositValue: z.string().nullable().optional(),
});

// userId celowo NIE jest przyjmowany z body — łączenie konta wyłącznie przez
// PUT /api/employees/[id]/link-account (Faza 3, walidacje cross-tenant).
export const createEmployeeSchema = z.object({
  salonId: requiredString("Salon ID"),
  firstName: requiredString("Imie"),
  lastName: requiredString("Nazwisko"),
  phone: phoneField,
  email: emailField,
  photoUrl: z.string().url("Nieprawidłowy URL zdjęcia").nullable().optional().or(z.literal("")),
  role: z.string().optional(),
  color: z.string().optional(),
});

// PUT /api/employees/[id]/link-account — email konta do podpięcia,
// null = odłączenie konta od pracownika.
export const linkEmployeeAccountSchema = z.object({
  email: z
    .string({ message: "Adres e-mail jest wymagany" })
    .email("Wprowadz poprawny adres email")
    .nullable(),
});

export const createProductSchema = z.object({
  salonId: requiredString("Salon ID"),
  name: requiredString("Nazwa"),
  category: z.string().nullable().optional(),
  quantity: z.union([
    z.string().refine(
      (val) => {
        if (!val || val === "") return true;
        const num = parseFloat(val);
        return !isNaN(num) && num >= 0;
      },
      { message: "Ilość musi być prawidłową liczbą nieujemną" }
    ),
    z.number().nonnegative("Ilość musi być prawidłową liczbą nieujemną"),
  ]).optional().nullable(),
  minQuantity: z.union([
    z.string().refine(
      (val) => {
        if (!val || val === "") return true;
        const num = parseFloat(val);
        return !isNaN(num) && num >= 0;
      },
      { message: "Minimalny stan musi byc prawidlowa liczba nieujemna" }
    ),
    z.number().nonnegative("Minimalny stan musi byc prawidlowa liczba nieujemna"),
  ]).optional().nullable(),
  unit: z.string().nullable().optional(),
  pricePerUnit: z.union([
    z.string().refine(
      (val) => {
        if (!val || val === "") return true;
        const num = parseFloat(val);
        return !isNaN(num) && num >= 0;
      },
      { message: "Cena musi byc prawidlowa liczba nieujemna" }
    ),
    z.number().nonnegative("Cena musi byc prawidlowa liczba nieujemna"),
  ]).optional().nullable(),
});

/**
 * Pole opcjonalne tolerujące każdego klienta: null, "" i same spacje znaczą "brak pola"
 * i wychodzą ze schematu jako undefined (dalsza logika nie widzi null).
 * Formularz portalu wysyła clientId: null, variantId: null (usługa bez
 * wariantu) i guestEmail: null (gość bez e-maila) — sam .optional()
 * odrzucał je 400 "Validation failed" (P0 od a00d059).
 */
function absentAsUndefined<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (v) => (v === null || (typeof v === "string" && v.trim() === "") ? undefined : v),
    schema.optional()
  );
}

/**
 * Telefon PL: spacje, myślniki i nawiasy zdejmowane PRZED walidacją, zapis
 * w E.164 przez normalizePolishPhoneNumber (ta sama funkcja co wysyłka SMS):
 * "+48 123 456 789" -> "+48123456789", "123-456-789" -> "+48123456789".
 * Audyt bezpieczeństwa N1 / #64 pkt 4.
 */
function normalizedPlPhone(message: string) {
  return absentAsUndefined(
    z.preprocess(
      (v) => (typeof v === "string" ? v.replace(/[\s\-()]/g, "") : v),
      z.string().transform((v, ctx) => {
        const e164 = normalizePolishPhoneNumber(v);
        if (!e164) {
          ctx.addIssue({ code: "custom", message });
          return z.NEVER;
        }
        return e164;
      })
    )
  );
}

/**
 * Data-czas ISO 8601 (np. z toISOString() frontu): kształt sprawdzany
 * regexem, bo Date.parse jest pobłażliwy ("jutro o 10" -> rok 2010), a potem
 * Date.parse odrzuca nieistniejące wartości (miesiąc 13, godzina 99).
 * Strefa (`Z` albo `±hh:mm`) jest WYMAGANA: wartość bez strefy Date.parse
 * czyta w strefie serwera (UTC na Vercelu), więc "10:00" z Polski byłoby
 * zapisane godzinę lub dwie później (recenzja, przegląd #71). Wszyscy nadawcy
 * wysyłają toISOString(), czyli `Z`.
 *
 * Godzina 00–23, minuty i sekundy 00–59 w samym regexie: Date.parse przyjmuje
 * "T24:00" jako północ następnego dnia. Dzień kalendarza sprawdza
 * isRealCalendarDate (#95).
 */
const ISO_DATE_TIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Date.parse nie odrzuca nieistniejącego dnia, tylko go przewija:
 * "2026-02-30" => 2 marca, "2026-04-31" => 1 maja (#95). Dzień, miesiąc i rok
 * z napisu muszą przetrwać złożenie daty w UTC. Strefa nie ma tu znaczenia:
 * sprawdzamy kalendarzową część napisu, nie chwilę po przeliczeniu offsetu.
 */
function isRealCalendarDate(year: number, month: number, day: number): boolean {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isIsoDateTime(v: string): boolean {
  const m = ISO_DATE_TIME_RE.exec(v);
  if (!m || Number.isNaN(Date.parse(v))) return false;
  return isRealCalendarDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

const NOTES_TOO_LONG = `Uwagi mogą mieć maks. ${APPOINTMENT_NOTES_MAX_LENGTH} znaków`;

function isoDateString(field: string) {
  return z
    .string({ message: `${field} jest wymagane` })
    .min(1, `${field} jest wymagane`)
    .refine(
      (v) => isIsoDateTime(v),
      `${field}: nieprawidłowy format daty`
    );
}

const GUEST_NAME_TOO_SHORT = "Imię i nazwisko musi mieć min. 2 znaki (jedna litera to za mało)";

/** Pola gościa wspólne dla create-session i /api/appointments. */
const guestFields = {
  guestName: absentAsUndefined(
    z
      .string()
      .trim()
      .min(2, GUEST_NAME_TOO_SHORT)
      .max(200, "Imię i nazwisko może mieć maks. 200 znaków")
  ),
  guestPhone: normalizedPlPhone("Podaj prawidłowy numer telefonu (9 cyfr, opcjonalnie +48)"),
  guestEmail: absentAsUndefined(
    z.string().trim().max(254, "Adres e-mail jest zbyt długi").email("Podaj prawidłowy adres e-mail")
  ),
};



export const createAppointmentSchema = z.object({
  salonId: requiredString("Salon ID"),
  clientId: z.string().nullable().optional(),
  employeeId: requiredString("Pracownik"),
  serviceId: z.string().nullable().optional(),
  // #66 (P3 z audytu bezpieczeństwa z #67): ISO 8601 jak w create-session — sam Date.parse
  // przyjmował np. "jutro o 10" (parsuje się jako rok 2010). Front portalu
  // i panelu wysyła toISOString().
  startTime: isoDateString("Czas rozpoczecia"),
  endTime: isoDateString("Czas zakonczenia"),
  // #66: limit jak w create-session; null/""/same spacje = brak uwag.
  notes: absentAsUndefined(z.string().max(APPOINTMENT_NOTES_MAX_LENGTH, NOTES_TOO_LONG)),
  depositAmount: z.string().nullable().optional(),
  bookedByUserId: z.string().nullable().optional(),
  promoCodeId: z.string().nullable().optional(),
  discountAmount: z.union([z.string(), z.number()]).nullable().optional(),
  // #63/#64: trasa czyta parsed.data — pola gościa i wariant muszą być
  // w schemacie (inaczej Zod je zdejmuje). Telefon zapisywany w E.164.
  variantId: absentAsUndefined(z.string().uuid("variantId musi byc poprawnym UUID")),
  // Źródło rezerwacji online (`?zrodlo=` z adresu portalu). Wartość spoza
  // listy = null, bez 400; trasa zapisuje je tylko przy rezerwacji spoza panelu.
  bookingSource: bookingSourceField,
  // Zgoda na wiadomości o wolnych terminach z pola przy rezerwacji online
  // (rejestr zgód, flaga CONSENT_REGISTRY). Tylko `true` coś zapisuje; trasa
  // ignoruje pole przy wizycie z panelu i przy wyłączonej fladze.
  slotOffersConsent: z.boolean().optional(),
  ...guestFields,
}).refine(
  (data) => {
    if (!data.startTime || !data.endTime) return true;
    const start = new Date(data.startTime);
    const end = new Date(data.endTime);
    return end > start;
  },
  { message: "Czas zakończenia musi być później niż czas rozpoczęcia", path: ["endTime"] }
);

export const createPromotionSchema = z.object({
  salonId: requiredString("Salon ID"),
  name: requiredString("Nazwa"),
  type: z.enum(["percentage", "fixed", "package", "buy2get1", "happy_hours", "first_visit"], {
    message: "Nieprawidlowy typ promocji",
  }),
  value: z.preprocess(
    (val) => {
      if (typeof val === "number") return val;
      if (typeof val === "string" && val.trim() !== "") return Number(val);
      return undefined;
    },
    z.number({ message: "Wartość musi być liczbą" })
  ),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
  conditionsJson: z.any().optional(),
  isActive: z.boolean().optional(),
  applicableServiceIds: z.array(z.string()).optional(),
}).refine(
  // UAT X-3: data konca nie moze byc wczesniejsza niz rozpoczecia
  (data) => {
    if (!data.startDate || !data.endDate) return true;
    const start = new Date(data.startDate);
    const end = new Date(data.endDate);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return true;
    return end >= start;
  },
  { message: "Data zakończenia nie może być wcześniejsza niż rozpoczęcia", path: ["endDate"] }
);

// ==========================================
// Update Schemas (for PUT/PATCH endpoints)
// All fields are optional since updates are partial.
// ==========================================

/**
 * Schema for PUT /api/appointments/[id] — reschedule or update an appointment.
 * All fields are optional; only provided fields are applied.
 */
export const updateAppointmentSchema = z.object({
  // #95: ta sama reguła co POST i create-session — ISO ze strefą. Luźne
  // new Date() czytało "2026-04-01T10:00" w strefie serwera (UTC na Vercelu),
  // więc przesunięcie wizyty zapisywało godzinę lub dwie później.
  startTime: isoDateString("Czas rozpoczecia").optional(),
  endTime: isoDateString("Czas zakonczenia").optional(),
  employeeId: z.string().optional(),
  clientId: z.string().nullable().optional(),
  serviceId: z.string().nullable().optional(),
  // PUT: null, "" i same spacje = wyczyść notatki (null), brak pola = bez zmian
  // (undefined). Inaczej niż w POST, gdzie brak uwag to undefined: tu null jest
  // poleceniem (edit-appointment-dialog wysyła `notes.trim() || null`).
  notes: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? null : v),
    z.string().max(APPOINTMENT_NOTES_MAX_LENGTH, NOTES_TOO_LONG).nullable().optional()
  ),
  status: z.enum(["scheduled", "confirmed", "completed", "cancelled", "no_show"], {
    message: "Nieprawidlowy status wizyty",
  }).optional(),
  depositAmount: z.string().nullable().optional(),
  depositPaid: z.boolean().optional(),
  // Okno przeniesienia w kalendarzu: true = po zapisie nowego terminu klient
  // dostaje SMS/push. Brak pola = bez powiadomienia (dialog edycji, notatki).
  // Tylko boolean — "true" jako tekst to 400, nie ciche pominięcie.
  notifyClient: z.boolean({ message: "Pole notifyClient musi być wartością logiczną" }).optional(),
});

/** Metody płatności przy zakończeniu wizyty — ta sama lista co CHECK `appointments_payment_method_valid`. */
export const APPOINTMENT_PAYMENT_METHODS = ["cash", "card", "blik"] as const;

/**
 * Kwota zapłacona w złotych: do 8 cyfr przed kropką i najwyżej 2 po niej, czyli
 * 0 … 99 999 999,99 — zakres `numeric(10,2)`. Bez znaku: kwota ujemna nie pasuje.
 */
const PAID_AMOUNT_PATTERN = /^\d{1,8}(\.\d{1,2})?$/;

/** Pole pominięte w body (undefined) albo wysłane jako null — w obu przypadkach brak wartości. */
const isMissingInput = (input: unknown): boolean => input === undefined || input === null;

/**
 * Kwota zapłacona: tekst albo liczba, wynik zawsze tekstem dla kolumny numeric.
 * Bez parseFloat — wartość nie przechodzi przez liczbę zmiennoprzecinkową.
 * Liczba z JSON zamieniana na tekst przez String(); zapis wykładniczy (1e21),
 * NaN i Infinity nie pasują do wzorca i dają 400. Brak pola i null mają własny
 * tekst — po nim trasa rozpoznaje brak kwoty i oddaje osobny kod.
 */
const paidAmountField = z
  .union([z.string(), z.number()], {
    error: (issue) =>
      isMissingInput(issue.input) ? COMPLETE_MESSAGES.paidAmountRequired : "Kwota musi być liczbą.",
  })
  .transform((val) => (typeof val === "number" ? String(val) : val.trim()))
  .superRefine((val, ctx) => {
    if (val.startsWith("-")) {
      ctx.addIssue({ code: "custom", message: "Kwota nie może być ujemna." });
      return;
    }
    if (/^\d+\.\d{3,}$/.test(val)) {
      ctx.addIssue({ code: "custom", message: "Kwota może mieć najwyżej 2 miejsca po przecinku." });
      return;
    }
    if (!PAID_AMOUNT_PATTERN.test(val)) {
      ctx.addIssue({
        code: "custom",
        message: "Kwota musi być liczbą od 0 do 99 999 999,99.",
      });
    }
  });

/**
 * Prowizja przy zakończeniu wizyty: liczba skończona od 0 do 100, wynik jako
 * number. Tekst nie-liczbowy („abc”), pusty, NaN i Infinity dają 400 —
 * bez tego `parseFloat` dawał NaN, a kolumna `numeric(5,2)` przyjmuje 'NaN'
 * (zapis z 200), wartość ponad 100 przepełniała kolumnę (500), a ujemna
 * zapisywała się z 200.
 */
const COMMISSION_PERCENTAGE_MESSAGE = "Prowizja musi być liczbą od 0 do 100.";
const commissionPercentageField = z
  .union([z.string(), z.number()], { message: COMMISSION_PERCENTAGE_MESSAGE })
  .transform((val, ctx) => {
    const num =
      typeof val === "number" ? val : val.trim() === "" ? Number.NaN : Number(val.trim());
    if (!Number.isFinite(num) || num < 0 || num > 100) {
      ctx.addIssue({ code: "custom", message: COMMISSION_PERCENTAGE_MESSAGE });
      return z.NEVER;
    }
    return num;
  });

/**
 * Schema for POST /api/appointments/[id]/complete — complete an appointment.
 *
 * `paidAmount` i `paymentMethod` są wymagane: wizyty nie da się zakończyć bez
 * kwoty zapłaconej przez klienta i metody płatności (bez wartości domyślnej).
 * Brak pola i null dają tekst z `COMPLETE_MESSAGES`, po którym trasa oddaje
 * kod `PAID_AMOUNT_REQUIRED` albo `PAYMENT_METHOD_REQUIRED`. Para w bazie
 * pilnowana dodatkowo przez CHECK `appointments_payment_pair`.
 */
export const completeAppointmentSchema = z.object({
  recipe: z.string().nullable().optional(),
  techniques: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  commissionPercentage: commissionPercentageField.nullable().optional(),
  paidAmount: paidAmountField,
  paymentMethod: z.enum(APPOINTMENT_PAYMENT_METHODS, {
    error: (issue) =>
      isMissingInput(issue.input)
        ? COMPLETE_MESSAGES.paymentMethodRequired
        : "Wybierz metodę płatności: gotówka, karta albo BLIK.",
  }),
});

/**
 * Schema for POST /api/appointments/[id]/materials — add material to an appointment.
 */
export const addAppointmentMaterialSchema = z.object({
  productId: requiredString("Produkt"),
  quantityUsed: z.union([
    z.string().refine(
      (val) => {
        const num = parseFloat(val);
        return !isNaN(num) && num > 0;
      },
      { message: "Ilość musi być większa od 0" }
    ),
    z.number().positive("Ilość musi być większa od 0"),
  ]),
  notes: z.string().nullable().optional(),
});

/**
 * Schema for PUT /api/clients/[id] — update a client.
 * All fields are optional since updates are partial.
 */
export const updateClientSchema = z.object({
  firstName: z.string().min(1, "Imie jest wymagane").optional(),
  lastName: z.string().min(1, "Nazwisko jest wymagane").optional(),
  phone: phoneField,
  email: emailField,
  notes: z.string().nullable().optional(),
  preferences: z.string().nullable().optional(),
  allergies: z.string().nullable().optional(),
  // true = zaznacz zgodę (czas i konto nadaje serwer), false = cofnij zgodę
  // (serwer zeruje allergies), brak = bez zmiany zgody.
  healthDataConsent: z.boolean().optional(),
  favoriteEmployeeId: z.string().nullable().optional(),
  requireDeposit: z.boolean().optional(),
  depositType: z.enum(["percentage", "fixed"]).optional(),
  depositValue: z.string().nullable().optional(),
});

/**
 * Schema for PUT /api/employees/[id] — update an employee.
 */
export const updateEmployeeSchema = z.object({
  firstName: z.string().min(1, "Imie jest wymagane").optional(),
  lastName: z.string().min(1, "Nazwisko jest wymagane").optional(),
  phone: phoneField,
  email: emailField,
  role: z.string().optional(),
  isActive: z.boolean().optional(),
  serviceIds: z.array(z.string()).optional(),
});

/**
 * Schema for PUT /api/services/[id] — update a service.
 * All fields are optional since updates are partial.
 */
export const updateServiceSchema = z.object({
  name: z.string().min(1, "Nazwa jest wymagana").optional(),
  description: z.string().nullable().optional(),
  // Ten sam priceField co przy tworzeniu: bez ceny ujemnej, 'NaN', 'Infinity'
  // i ponad zakres numeric(10,2). Wcześniej każdy tekst przechodził do zapisu.
  basePrice: priceField("Cena").optional(),
  baseDuration: z.union([z.string(), z.number()]).optional(),
  isActive: z.boolean().optional(),
  categoryId: z.string().nullable().optional(),
  depositRequired: z.boolean().optional(),
  depositPercentage: z.union([z.string(), z.number()]).optional(),
});

/**
 * Schema for PUT /api/products/[id] — update a product.
 * All fields are optional since updates are partial.
 */
export const updateProductSchema = z.object({
  name: z.string().min(1, "Nazwa jest wymagana").optional(),
  category: z.string().nullable().optional(),
  quantity: z.union([
    z.string().refine(
      (val) => {
        if (!val || val === "") return true;
        const num = parseFloat(val);
        return !isNaN(num) && num >= 0;
      },
      { message: "Ilość musi być prawidłową liczbą nieujemną" }
    ),
    z.number().nonnegative("Ilość musi być prawidłową liczbą nieujemną"),
  ]).optional().nullable(),
  minQuantity: z.union([
    z.string().refine(
      (val) => {
        if (!val || val === "") return true;
        const num = parseFloat(val);
        return !isNaN(num) && num >= 0;
      },
      { message: "Minimalny stan musi byc prawidlowa liczba nieujemna" }
    ),
    z.number().nonnegative("Minimalny stan musi byc prawidlowa liczba nieujemna"),
  ]).optional().nullable(),
  unit: z.string().nullable().optional(),
  pricePerUnit: z.union([
    z.string().refine(
      (val) => {
        if (!val || val === "") return true;
        const num = parseFloat(val);
        return !isNaN(num) && num >= 0;
      },
      { message: "Cena musi byc prawidlowa liczba nieujemna" }
    ),
    z.number().nonnegative("Cena musi byc prawidlowa liczba nieujemna"),
  ]).optional().nullable(),
});

/**
 * Nazwa salonu: jedna reguła dla zakładania salonu (ekran 1 kreatora,
 * POST /api/register-subscription) i zmiany danych (PUT /api/salons/[id]) —
 * `isValidSalonName` z @/lib/salon-name (2–80 znaków po przycięciu; same
 * spacje = brak nazwy). Wynik przycięty.
 */
const salonNameField = z
  .string({ message: SALON_NAME_INVALID_MESSAGE })
  .refine(isValidSalonName, SALON_NAME_INVALID_MESSAGE)
  .transform((name) => name.trim());

/** Branża salonu z jednej listy (@/lib/salon-industry); null = „Inne” / brak. */
const salonIndustryField = z
  .enum(SALON_INDUSTRY_TYPES, { message: SALON_INDUSTRY_INVALID_MESSAGE })
  .nullable()
  .optional();

/**
 * Schema for PUT /api/salons/[id] — update salon basic data.
 */
export const updateSalonSchema = z.object({
  name: salonNameField,
  phone: z.string().max(20).nullable().optional(),
  email: z.string().max(100).nullable().optional(),
  address: z.string().max(200).nullable().optional(),
  /**
   * Miasto i dzielnica salonu (kolumny city, district). Pominięte = bez zmian; null albo
   * pusty napis = null; inny napis po normalizacji z src/lib/salon-city.ts (w `data`
   * wartość gotowa do zapisu).
   */
  city: salonCityField,
  district: salonDistrictField,
  industryType: salonIndustryField,
  /**
   * Adres informacji salonu o przetwarzaniu danych (klauzula RODO,
   * `settingsJson.privacyNoticeUrl`). Pominięty = bez zmian; null albo pusty
   * napis = usunięcie; inny napis musi przejść parseSalonPrivacyNoticeUrl
   * (ta sama reguła, którą czyta strona rezerwacji). Adres strony informacji
   * przygotowanej przez MyHelper (`/salons/<id>/klauzula`) dostaje osobny komunikat:
   * hostowanej informacji nie zapisujemy jako własnego adresu.
   */
  privacyNoticeUrl: z
    .string()
    .nullable()
    .optional()
    .superRefine((value, ctx) => {
      const message = salonPrivacyNoticeUrlError(value);
      if (message) ctx.addIssue({ code: "custom", message });
    }),
  /**
   * NIP salonu (`settingsJson.nip`, dane sprzedawcy bonów podarunkowych). Pominięty = bez
   * zmian; null albo pusty napis = usunięcie; inny napis musi przejść parseSalonNip
   * (suma kontrolna; kreski, spacje i przedrostek „PL” dozwolone, zapis to 10 cyfr).
   */
  nip: z
    .string()
    .nullable()
    .optional()
    .refine((value) => value == null || value.trim() === "" || parseSalonNip(value) !== null, {
      message: SALON_NIP_INVALID_MESSAGE,
    }),
  /**
   * Pełna nazwa firmy salonu (`settingsJson.sellerLegalName`, sprzedawca bonów i administrator
   * w informacji hostowanej). Pominięta = bez zmian; null albo pusty napis = usunięcie; inny
   * napis musi przejść `isValidSalonLegalName` (3–200 znaków, jedna linia, co najmniej jedna litera).
   */
  sellerLegalName: z
    .string()
    .nullable()
    .optional()
    .refine((value) => value == null || value.trim() === "" || parseSalonSellerLegalName(value) !== null, {
      message: SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE,
    }),
});

/**
 * Schema for PUT /api/salons/[id]/slug — krótki adres salonu `/s/<slug>`.
 * Spacje na brzegach i wielkie litery są poprawiane (czytać `data` z parseBody);
 * reszta reguł (format, długość, słowa zastrzeżone) z src/lib/salon-slug.ts.
 * Zajętość sprawdza baza (indeks salons_slug_uq → 409 w trasie).
 */
export const updateSalonSlugSchema = z.object({
  slug: z
    .string({ message: "Adres jest wymagany" })
    .trim()
    .toLowerCase()
    .superRefine((value, ctx) => {
      const problem = salonSlugProblem(value);
      if (problem) ctx.addIssue({ code: "custom", message: salonSlugProblemMessage(problem) });
    }),
});

/**
 * Schema for PUT /api/promotions/[id] — update a promotion.
 * All fields are optional since updates are partial.
 */
export const updatePromotionSchema = z.object({
  name: z.string().min(1, "Nazwa jest wymagana").optional(),
  type: z.enum(["percentage", "fixed", "package", "buy2get1", "happy_hours", "first_visit"], {
    message: "Nieprawidlowy typ promocji",
  }).optional(),
  value: z.union([z.string(), z.number()]).optional(),
  startDate: z.string().nullable().optional(),
  endDate: z.string().nullable().optional(),
  conditionsJson: z.any().optional(),
  isActive: z.boolean().optional(),
  applicableServiceIds: z.array(z.string()).optional(),
}).refine(
  // UAT X-3: data konca nie moze byc wczesniejsza niz rozpoczecia
  (data) => {
    if (!data.startDate || !data.endDate) return true;
    const start = new Date(data.startDate);
    const end = new Date(data.endDate);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return true;
    return end >= start;
  },
  { message: "Data zakończenia nie może być wcześniejsza niż rozpoczęcia", path: ["endDate"] }
);

/**
 * Schema for POST /api/promo-codes — create a promo code.
 */
export const createPromoCodeSchema = z.object({
  salonId: requiredString("Salon ID"),
  code: z.string().optional(),
  promotionId: z.string().nullable().optional(),
  usageLimit: z.number().int().nonnegative("Limit użycia nie może być ujemny").nullable().optional(),
  expiresAt: z.string().nullable().optional(),
});

/**
 * Schema for POST /api/waiting-list — add a client to the waiting list.
 *
 * Personel dodaje wpis tylko na prośbę klienta: `clientRequestConfirmed`
 * musi być dokładnie `true`. Schemat ścisły — źródło wpisu, czas potwierdzenia
 * i autora ustawia serwer, więc takie pola w treści są odrzucane.
 */
export const createWaitingListSchema = z.strictObject({
  clientId: requiredString("Klient"),
  serviceId: z.string().nullable().optional(),
  preferredEmployeeId: z.string().nullable().optional(),
  preferredDate: z.string().nullable().optional(),
  clientRequestConfirmed: z.literal(true, {
    message: "Potwierdź, że klient sam poprosił o zapis na listę oczekujących.",
  }),
});

/**
 * Schema for PUT /api/waiting-list/[id] — update a waiting list entry.
 */
export const updateWaitingListSchema = z.object({
  accepted: z.boolean().optional(),
  serviceId: z.string().nullable().optional(),
  preferredEmployeeId: z.string().nullable().optional(),
  preferredDate: z.string().nullable().optional(),
});

/**
 * Schema for PATCH /api/reviews/[id]/respond — owner response to a review.
 */
export const reviewRespondSchema = z.object({
  response: z.string().min(1, "Odpowiedź nie może być pusta").max(2000, "Odpowiedź nie może być dłuższa niż 2000 znaków"),
});

/**
 * Schema for PATCH /api/reviews/[id]/moderate — approve or reject a review.
 */
export const reviewModerateSchema = z.object({
  action: z.enum(["approve", "reject"], {
    message: "Akcja musi byc 'approve' lub 'reject'",
  }),
});

export const birthdaySettingsSchema = z.object({
  enabled: z.boolean().optional(),
  giftType: z.enum(["discount", "product"]).optional(),
  discountPercentage: z.number().min(0).max(100).optional(),
  productName: z.string().optional(),
  customMessage: z.string().optional(),
  autoSend: z.boolean().optional(),
});

const rewardTierSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1, "Nazwa nagrody jest wymagana"),
  pointsRequired: z.number().int().positive("Wymagane punkty musza byc wieksze od 0"),
  rewardType: z.enum(["discount", "free_service", "product"]),
  rewardValue: z.number().positive("Wartość nagrody musi być większa od 0"),
  description: z.string().optional().default(""),
});

export const loyaltySettingsSchema = z.object({
  enabled: z.boolean().optional(),
  pointsPerCurrencyUnit: z.number().int().min(1).max(100).optional(),
  currencyUnit: z.number().int().min(1).max(100).optional(),
  pointsExpiryDays: z.number().int().min(30).max(3650).nullable().optional(),
  rewardTiers: z.array(rewardTierSchema).optional(),
});

// Tryb SMS do klientów (Ustawienia -> Powiadomienia). Tylko wartości z SMS_MODES;
// czy salon może wybrać "provider", sprawdza trasa (lista operatora).
export const smsModeSchema = z.enum(SMS_MODES, {
  error: "Nieznany tryb SMS",
});

export const notificationTypeSettingsSchema = z.object({
  smsReminders: z.boolean().optional(),
  pushReminders: z.boolean().optional(),
  birthdayNotifications: z.boolean().optional(),
  weMissYouNotifications: z.boolean().optional(),
  paymentConfirmations: z.boolean().optional(),
  // Osobny klucz settings_json.smsMode — trasa zapisuje go tylko, gdy podany.
  smsMode: smsModeSchema.optional(),
});

// Feature flags per salon (Ustawienia -> Moduły): mapa klucz modułu -> bool.
// Nieznane/hardOff klucze odfiltrowuje trasa (jedno źródło prawdy: features.ts).
export const salonModulesSchema = z.object({
  modules: z.record(z.string(), z.boolean()),
});

/**
 * Prefiksy (dwie pierwsze cyfry numeru krajowego) zakresów sieci ruchomych
 * w planie numeracji krajowej PL (rozporządzenie w sprawie planu numeracji
 * krajowej; przydziały prowadzi UKE): 45, 50, 51, 53, 57, 60, 66, 69, 72, 73,
 * 78, 79, 88. Źródło: wiedza o krajowym planie
 * numeracji bez dostępu do rejestru UKE — przy zmianie przydziałów UKE lista
 * do aktualizacji. Reguła „pierwsza cyfra 4–8” przepuszczała stacjonarne
 * (58, 61, 71, 81), dlatego lista zamknięta.
 */
export const POLISH_MOBILE_PREFIXES: readonly string[] = Object.freeze([
  "45", "50", "51", "53", "57", "60", "66", "69", "72", "73", "78", "79", "88",
]);

/** Czy numer w E.164 (+48 + 9 cyfr) należy do zakresu komórkowego. */
export function isPolishMobileNumber(e164: string): boolean {
  if (!/^\+48\d{9}$/.test(e164)) return false;
  return POLISH_MOBILE_PREFIXES.includes(e164.slice(3, 5));
}

const BLIK_PHONE_FORMAT_MESSAGE = "Podaj prawidlowy numer telefonu (9 cyfr, opcjonalnie +48)";
const BLIK_PHONE_MOBILE_MESSAGE = "Numer BLIK musi byc numerem komorkowym";
// Pole jest potwierdzeniem włączenia funkcji, nie zgodą — teksty dla
// użytkownika nie używają słowa „zgoda” (nazwy w kodzie zostają).
const BLIK_CONSENT_MESSAGE = "Zaznacz potwierdzenie, aby włączyć wpłaty BLIK na ten numer";
const BLIK_CONSENT_VERSION_MESSAGE = "Brak wersji treści potwierdzenia. Odśwież stronę";

/**
 * Numer BLIK salonu: ta sama normalizacja co `guestPhone` (spacje, myślniki,
 * nawiasy zdejmowane, zapis E.164 przez normalizePolishPhoneNumber), potem
 * zakres komórkowy. Pusty napis = null (wyłączenie zadatków BLIK).
 * Komunikaty błędów są stałe — numer nie trafia do odpowiedzi ani logów.
 */
const blikPhoneField = z.preprocess(
  (v) => {
    if (typeof v !== "string") return v;
    const stripped = v.replace(/[\s\-()]/g, "");
    return stripped === "" ? null : stripped;
  },
  z.union([
    z.null(),
    z.string().transform((v, ctx) => {
      const e164 = normalizePolishPhoneNumber(v);
      if (!e164) {
        ctx.addIssue({ code: "custom", message: BLIK_PHONE_FORMAT_MESSAGE });
        return z.NEVER;
      }
      if (!isPolishMobileNumber(e164)) {
        ctx.addIssue({ code: "custom", message: BLIK_PHONE_MOBILE_MESSAGE });
        return z.NEVER;
      }
      return e164;
    }),
  ])
);

/**
 * PUT /api/salon/blik-deposit. `blikPhone` wymagany (null czyści numer —
 * brak klucza nie może przypadkiem skasować ustawienia). Numer wymaga
 * `consent: true` (RODO: zgoda właściciela na pokazanie numeru klientom)
 * i `consentVersion` — wersji treści zgody, którą właściciel przeczytał
 * (trasa porównuje ją z bieżącą). Data i zapisywana wersja zgody NIE
 * pochodzą z body — nadaje je serwer; nieznane klucze (np. `blikConsentAt`,
 * `blikConsentVersion`) schemat pomija (strip), żądanie przechodzi.
 * `blikPhone: null` nie wymaga ani zgody, ani wersji.
 */
export const blikDepositSettingsSchema = z
  .object({
    blikPhone: blikPhoneField,
    consent: z.boolean().optional(),
    consentVersion: z.string().max(32).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.blikPhone !== null && v.consent !== true) {
      ctx.addIssue({ code: "custom", path: ["consent"], message: BLIK_CONSENT_MESSAGE });
    }
    if (v.blikPhone !== null && v.consentVersion === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["consentVersion"],
        message: BLIK_CONSENT_VERSION_MESSAGE,
      });
    }
  });

export const weMissYouSettingsSchema = z.object({
  enabled: z.boolean().optional(),
  inactiveDays: z.number().int().min(1).max(365).optional(),
  customMessage: z.string().min(1).optional(),
  includeBookingLink: z.boolean().optional(),
  autoSend: z.boolean().optional(),
});

/**
 * Próg automatycznej blokady rezerwacji online: liczba nieobecności (1–3)
 * albo null (wyłączona). Strict: literówka w kluczu to 400, a nie cichy zapis.
 */
export const noShowSettingsSchema = z
  .object({
    // Lista jak NO_SHOW_AUTO_BLOCK_THRESHOLDS w src/lib/client-block.ts
    // (test schematu pilnuje zgodności).
    noShowAutoBlockThreshold: z.union([z.null(), z.literal(1), z.literal(2), z.literal(3)], {
      message: "Próg musi być pusty albo równy 1, 2 lub 3",
    }),
  })
  .strict();

/**
 * Notatka do ręcznej blokady rezerwacji online (opcjonalna). Same spacje
 * i pusty tekst = brak notatki. Ciało żądania może być puste (`{}`).
 */
export const clientBlockSchema = z
  .object({
    note: absentAsUndefined(
      z
        .string()
        .trim()
        .max(CLIENT_BLOCK_NOTE_MAX_LENGTH, `Notatka może mieć maks. ${CLIENT_BLOCK_NOTE_MAX_LENGTH} znaków`)
    ),
  })
  .strict();

// ==========================================
// Service Sub-resource Schemas
// ==========================================

export const createServiceCategorySchema = z.object({
  salonId: requiredString("Salon ID"),
  name: requiredString("Nazwa kategorii"),
  description: z.string().nullable().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
});

export const updateServiceCategorySchema = z.object({
  name: z.string().min(1, "Nazwa kategorii jest wymagana").optional(),
  description: z.string().nullable().optional(),
  sortOrder: z.number().int().nonnegative().optional(),
});

export const employeeAssignmentSchema = z.object({
  employeeId: requiredString("Pracownik"),
});

export const employeePriceSchema = z.object({
  employeeId: requiredString("Pracownik"),
  variantId: z.string().nullable().optional(),
  // Liczba skończona, nieujemna, w zakresie numeric(10,2) — jak cena usługi.
  // Wcześniej parseFloat przepuszczał 'Infinity' (i tekst w rodzaju „12abc”).
  customPrice: priceField("Cena"),
});

export const serviceProductLinkSchema = z.object({
  productId: requiredString("Produkt"),
  defaultQuantity: z.union([z.string(), z.number()]).optional(),
});

export const createServiceVariantSchema = z.object({
  name: requiredString("Nazwa wariantu"),
  priceModifier: z.union([z.string(), z.number()]).optional(),
  durationModifier: z.union([z.string(), z.number()]).optional(),
});

export const updateServiceVariantSchema = z.object({
  name: z.string().min(1, "Nazwa wariantu jest wymagana").optional(),
  priceModifier: z.union([z.string(), z.number()]).optional(),
  durationModifier: z.union([z.string(), z.number()]).optional(),
});

// ==========================================
// Appointment Sub-resource Schemas
// ==========================================

export const treatmentSchema = z.object({
  recipe: z.string().nullable().optional(),
  techniques: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  materialsJson: z.any().optional(),
});

// Kontrakt = body z invoice-dialog.tsx: { type, clientName, clientAddress,
// companyName, companyNip, companyAddress, paymentMethod }; pola drugiego typu
// dokumentu przychodzą jako null. Wymagalność pól zależną od typu (imię klienta
// dla paragonu, nazwa i NIP firmy dla faktury) sprawdza trasa własnymi
// komunikatami 400, więc tu pola są nullable/optional. type i paymentMethod
// bez null: trasa podstawia domyślne wartości tylko dla braku klucza.
// .strict(): pole spoza kontraktu (np. dawne buyerName/items) => 400.
export const INVOICE_TYPES = ["paragon", "faktura"] as const;
export const INVOICE_PAYMENT_METHODS = ["cash", "card", "transfer"] as const;

export const invoiceSchema = z
  .object({
    type: z
      .enum(INVOICE_TYPES, { message: "Typ faktury musi byc 'paragon' lub 'faktura'" })
      .optional(),
    clientName: z.string().nullable().optional(),
    clientAddress: z.string().nullable().optional(),
    companyName: z.string().nullable().optional(),
    companyNip: z.string().nullable().optional(),
    companyAddress: z.string().nullable().optional(),
    paymentMethod: z
      .enum(INVOICE_PAYMENT_METHODS, {
        message: "Metoda platnosci musi byc 'cash', 'card' lub 'transfer'",
      })
      .optional(),
  })
  .strict();

export const bookPackageSchema = z.object({
  salonId: requiredString("Salon ID"),
  clientId: requiredString("Klient"),
  employeeId: requiredString("Pracownik"),
  serviceId: requiredString("Usługa"),
  dates: z.array(z.string()).min(1, "Wymagana co najmniej jedna data"),
  notes: z.string().nullable().optional(),
});

// ==========================================
// Client Sub-resource Schemas
// ==========================================

// Zgody marketingowe RODO (P2, audyt bezpieczeństwa). Kontrakt = body z client-consents-card.tsx:
// { consents: { email|sms|phone: boolean } } (UI wysyła jeden typ na żądanie).
// Wartość wyłącznie boolean — bez koercji: "false" jako tekst to błąd, nie zgoda.
// .strict() na obu poziomach: nieznany typ zgody albo pole spoza kontraktu => 400.
export const CONSENT_TYPES = ["email", "sms", "phone"] as const;
export type ConsentType = (typeof CONSENT_TYPES)[number];

export const clientConsentsSchema = z
  .object({
    consents: z
      .object({
        email: z.boolean().optional(),
        sms: z.boolean().optional(),
        phone: z.boolean().optional(),
      })
      .strict()
      .refine((c) => Object.keys(c).length > 0, {
        message: "Podaj co najmniej jeden typ zgody",
      }),
  })
  .strict();

// Kontrakt = body z client-loyalty-tab.tsx: { rewardTierId, salonId }.
// Punkty do odjęcia liczy trasa z progu nagrody (pointsRequired) — klient ich
// nie podaje. salonId ignorowany: trasa bierze salon z sesji.
export const loyaltyRedeemSchema = z.object({
  rewardTierId: requiredString("Nagroda"),
  salonId: z.string().nullable().optional(),
});

// Kontrakt = body z use-appointment-detail.ts: comment to trim() || null.
export const clientReviewSchema = z.object({
  rating: z.number().int().min(1).max(5, "Ocena musi byc od 1 do 5"),
  comment: z.string().max(2000).nullable().optional(),
});

export const clientWaitingListSchema = z.object({
  salonId: requiredString("Salon ID"),
  serviceId: z.string().nullable().optional(),
  preferredEmployeeId: z.string().nullable().optional(),
  preferredDate: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
});

// ==========================================
// Product Category Schemas
// ==========================================

export const createProductCategorySchema = z.object({
  salonId: requiredString("Salon ID"),
  name: requiredString("Nazwa kategorii"),
});

export const updateProductCategorySchema = z.object({
  name: z.string().min(1, "Nazwa kategorii jest wymagana").optional(),
});

// ==========================================
// Album & Gallery Schemas
// ==========================================

export const createAlbumSchema = z.object({
  salonId: requiredString("Salon ID"),
  name: requiredString("Nazwa albumu"),
  description: z.string().nullable().optional(),
});

export const updateAlbumSchema = z.object({
  name: z.string().min(1, "Nazwa albumu jest wymagana").optional(),
  description: z.string().nullable().optional(),
});

export const albumPhotosSchema = z.object({
  photoIds: z.array(z.string()).min(1, "Wymagane co najmniej jedno zdjęcie"),
});

// Id pracownika/uslugi: kolumny uuid w bazie (defaultRandom = v4), wiec smiec
// dalby 500. Od #33 id z seeda tez sa v4 (00000000-0000-4000-8000-...), wiec
// scisly z.uuid() (wersja + wariant RFC) — jak reszta schematow tras.
const uuidId = z.uuid("Nieprawidlowy identyfikator");
const optionalUuidId = uuidId.nullable().optional();

// Adres zdjęcia: wyłącznie to, co zwrócił nasz upload galerii (lib/upload-url).
const galleryUploadUrl = z
  .string()
  .refine((url) => isOwnUploadUrl(url, { folder: "gallery" }).ok, "Adres zdjęcia musi pochodzić z uploadu galerii")
  .nullable()
  .optional();

// Kontrakt = body z src/components/gallery/photo-upload-dialog.tsx.
export const createGalleryPhotoSchema = z
  .object({
    salonId: requiredString("Salon ID"),
    employeeId: optionalUuidId,
    serviceId: optionalUuidId,
    beforePhotoUrl: galleryUploadUrl,
    afterPhotoUrl: galleryUploadUrl,
    description: z.string().max(2000).nullable().optional(),
    productsUsed: z.string().max(1000).nullable().optional(),
    techniques: z.string().max(1000).nullable().optional(),
    duration: z.number().int().min(0).max(1440, "Czas trwania maksymalnie 1440 minut").nullable().optional(),
  })
  .refine((d) => Boolean(d.beforePhotoUrl || d.afterPhotoUrl), {
    message: "Wymagane co najmniej jedno zdjęcie (przed lub po)",
    path: ["afterPhotoUrl"],
  });

// Kontrakt PATCH /api/gallery/[id] = body z src/components/gallery/
// photo-edit-dialog.tsx (pola formularza) i photo-link-dialog.tsx (jedno z
// beforePhotoUrl/afterPhotoUrl). .strict(): pole spoza kontraktu (salonId, id,
// stare title/tags) to 400, nie ciche pominięcie. Adresy zdjęć — ta sama
// allowlista co w POST (inaczej POST z dobrym adresem + PATCH z dowolnym
// omijał ją). Przynależność employeeId/serviceId do salonu sprawdza trasa
// (assertSalonRefs), bo schemat nie zna salonu sesji.
export const updateGalleryPhotoSchema = z
  .object({
    description: z.string().max(2000).nullable().optional(),
    techniques: z.string().max(1000).nullable().optional(),
    productsUsed: z.string().max(1000).nullable().optional(),
    employeeId: optionalUuidId,
    serviceId: optionalUuidId,
    duration: z.number().int().min(0).max(1440, "Czas trwania maksymalnie 1440 minut").nullable().optional(),
    showProductsToClients: z.boolean().optional(),
    beforePhotoUrl: galleryUploadUrl,
    afterPhotoUrl: galleryUploadUrl,
  })
  .strict()
  .refine((d) => Object.values(d).some((v) => v !== undefined), {
    message: "Brak pol do aktualizacji",
    path: ["_root"],
  });

// ==========================================
// Payment & Subscription Schemas
// ==========================================

export const depositCreateSessionSchema = z.object({
  salonId: z.string().uuid("salonId musi byc poprawnym UUID"),
  employeeId: z.string().uuid("employeeId musi byc poprawnym UUID"),
  serviceId: absentAsUndefined(z.string().uuid("serviceId musi byc poprawnym UUID")),
  variantId: absentAsUndefined(z.string().uuid("variantId musi byc poprawnym UUID")),
  clientId: absentAsUndefined(z.string().uuid("clientId musi byc poprawnym UUID")),
  startTime: isoDateString("startTime"),
  endTime: isoDateString("endTime"),
  depositAmount: z.preprocess(
    (v) => (typeof v === "string" ? parseFloat(v) : v),
    z.number().positive("Kwota zadatku musi byc wieksza od 0")
  ),
  paymentMethod: absentAsUndefined(
    z.enum(["stripe", "blik"], { message: "paymentMethod musi byc 'stripe' lub 'blik'" })
  ),
  blikPhoneNumber: normalizedPlPhone("Nieprawidlowy numer telefonu BLIK (9 cyfr)"),
  ...guestFields,
  notes: absentAsUndefined(z.string().max(APPOINTMENT_NOTES_MAX_LENGTH, NOTES_TOO_LONG)),
}).refine((d) => Date.parse(d.endTime) > Date.parse(d.startTime), {
  message: "Czas zakończenia musi być późniejszy niż czas rozpoczęcia",
  path: ["endTime"],
});

// Rezerwacja z zadatkiem płatnym BLIK-iem na telefon salonu
// (POST /api/deposits/blik-booking). Pola rezerwacji, kwoty i gościa jak w
// depositCreateSessionSchema, bez metody płatności i numeru BLIK: numer
// odbiorcy podaje serwer (ustawienia salonu), a klient płaci w swoim banku.
// Usługa jest wymagana, bo kwota zadatku wynika z usługi.
export const blikBookingSchema = z.object({
  salonId: z.string().uuid("salonId musi byc poprawnym UUID"),
  employeeId: z.string().uuid("employeeId musi byc poprawnym UUID"),
  serviceId: z.string().uuid("serviceId musi byc poprawnym UUID"),
  variantId: absentAsUndefined(z.string().uuid("variantId musi byc poprawnym UUID")),
  clientId: absentAsUndefined(z.string().uuid("clientId musi byc poprawnym UUID")),
  startTime: isoDateString("startTime"),
  endTime: isoDateString("endTime"),
  depositAmount: z.preprocess(
    (v) => (typeof v === "string" ? parseFloat(v) : v),
    z.number().positive("Kwota zadatku musi byc wieksza od 0")
  ),
  ...guestFields,
  notes: absentAsUndefined(z.string().max(APPOINTMENT_NOTES_MAX_LENGTH, NOTES_TOO_LONG)),
}).refine((d) => Date.parse(d.endTime) > Date.parse(d.startTime), {
  message: "Czas zakończenia musi być późniejszy niż czas rozpoczęcia",
  path: ["endTime"],
});

export const depositConfirmSchema = z.object({
  depositPaymentId: z.string().uuid("Nieprawidlowy identyfikator platnosci zadatku"),
  sessionId: requiredString("ID sesji"),
});

// Kontrakt = body z UI: src/app/(site)/pricing/_components/PricingPlans.tsx oraz
// src/app/dashboard/subscription/_hooks/use-subscription-data.ts → { planSlug }.
// Salon wylacznie z sesji (getUserSalonId), wiec salonId nie jest czescia body.
// Dozwolone wartosci planSlug to elementy PLANS_ON_SALE z @/lib/plan-catalog;
// trasa i tak sprawdza w bazie, czy plan jest aktywny.
export const CHECKOUT_PLAN_SLUGS = PLANS_ON_SALE;
export type CheckoutPlanSlug = (typeof CHECKOUT_PLAN_SLUGS)[number];

export const subscriptionCheckoutSchema = z.object({
  planSlug: z.enum(CHECKOUT_PLAN_SLUGS, {
    message: `planSlug musi byc jednym z: ${CHECKOUT_PLAN_SLUGS.join(", ")}`,
  }),
});

export const subscriptionConfirmSchema = z.object({
  sessionId: requiredString("ID sesji"),
});

// ==========================================
// Other Schemas
// ==========================================

export const commissionRateSchema = z.object({
  employeeId: requiredString("Pracownik"),
  commissionRate: z.union([
    z.string().refine((v) => !isNaN(parseFloat(v)) && parseFloat(v) >= 0 && parseFloat(v) <= 100, { message: COMMISSION_PERCENTAGE_MESSAGE }),
    z.number().min(0, COMMISSION_PERCENTAGE_MESSAGE).max(100, COMMISSION_PERCENTAGE_MESSAGE),
  ]),
});

export const favoriteSalonSchema = z.object({
  salonId: requiredString("Salon ID"),
});

export const updatePromoCodeSchema = z.object({
  code: z.string().optional(),
  promotionId: z.string().nullable().optional(),
  usageLimit: z.number().int().nonnegative().nullable().optional(),
  expiresAt: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
});

// Salon trasa bierze z sesji (requireSalonStaff). salonId z body jest tylko
// porównywany z salonem sesji (inny => 403); brak albo null = salon sesji.
export const validatePromoCodeSchema = z.object({
  code: requiredString("Kod promocyjny"),
  salonId: z.string().nullable().optional(),
  serviceId: z.string().optional(),
});

// ==========================================
// Subscription Schemas (additional)
// ==========================================

export const downgradeSubscriptionSchema = z.object({
  targetPlanSlug: z.string().min(1, "targetPlanSlug is required"),
});

// ==========================================
// Client Portal Schemas (additional)
// ==========================================

export const clientWaitingListResponseSchema = z.object({
  accepted: z.boolean({ message: "Pole 'accepted' jest wymagane i musi być wartością logiczną (true/false)" }),
});

// Konto bierze trasa z sesji. `email` zostaje opcjonalne tylko dla zgodnosci
// ze starszymi klientami (UI go wysyla), trasa go IGNORUJE.
// Dozwolone wartosci planSlug to elementy PLANS_ON_SALE z @/lib/plan-catalog.
// Akceptacja regulaminu i umowy powierzenia: dwie wersje w osobnych polach i
// zrodlo (formularz rejestracji albo zakladanie salonu z panelu). Tu tylko ksztalt;
// czy akceptacja obowiazuje i czy wersje sa biezace, rozstrzyga
// checkLegalAcceptance z @/lib/legal/acceptance.
const legalVersionField = z.string().min(1).max(64).optional();

/** Pusty napis po przycięciu = brak wartości (null). */
const blankToNull = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
};

export { SALON_ADDRESS_MAX_LENGTH, SALON_PHONE_INVALID_MESSAGE, SALON_PHONE_MAX_LENGTH };

/**
 * Jedna wartość źródła rejestracji (spec kreatora 1.1, 7.1, E1): wzór
 * z `@/lib/registration-params`; wartość spoza wzoru odrzucona po cichu
 * (`undefined`), nie 400.
 */
const registrationParamField = z
  .unknown()
  .transform((value) => (isValidRegistrationParam(value) ? value : undefined))
  .optional();

/**
 * Pole `source` zakładania salonu: parametry z adresu i kod wpisany ręcznie.
 * Odporne (E1): śmieci (zły typ, złe wartości, nieznane klucze) dają
 * `undefined` albo pomijają pojedyncze pole — salon powstaje, wiersza
 * źródła nie ma.
 */
const registrationSourceField = z
  .object({
    ref: registrationParamField,
    utm_source: registrationParamField,
    utm_medium: registrationParamField,
    utm_campaign: registrationParamField,
    code: registrationParamField,
    codeEnteredManually: z.boolean().optional().catch(undefined),
  })
  .optional()
  .catch(undefined);

export const registerSubscriptionSchema = z.object({
  // Plan okresu próbnego ustawia serwer (SOLD_PLAN_SLUG, spec kreatora 1.1 B1).
  // Pole zostaje opcjonalne dla starej karty przeglądarki: kształt sprawdzony,
  // wartość IGNOROWANA przez trasę — "pro" nie daje Pro.
  planSlug: z
    .enum(PLANS_ON_SALE, {
      message: `planSlug musi byc jednym z: ${PLANS_ON_SALE.join(", ")}`,
    })
    .optional(),
  // Nazwa salonu podana przez właściciela: tytuł wizytówki i źródło adresu
  // /s/<slug>. Imię i nazwisko konta nie może tu trafić.
  salonName: salonNameField,
  // Ekran 1 kreatora: branża, telefon i adres w tym samym INSERT salons.
  // Telefon w schemacie opcjonalny (wymagalność pilnuje interfejs), ale
  // podany musi mieć format @/lib/phone i najwyżej 20 znaków po przycięciu.
  industryType: salonIndustryField,
  phone: z
    .string({ message: SALON_PHONE_INVALID_MESSAGE })
    .nullable()
    .optional()
    .transform(blankToNull)
    .refine((phone) => phone === null || phone.length <= SALON_PHONE_MAX_LENGTH, {
      message: `Telefon może mieć najwyżej ${SALON_PHONE_MAX_LENGTH} znaków`,
    })
    .refine((phone) => phone === null || normalizePolishPhoneNumber(phone) !== null, {
      message: SALON_PHONE_INVALID_MESSAGE,
    }),
  address: z
    .string()
    .nullable()
    .optional()
    .transform(blankToNull)
    .refine((address) => address === null || address.length <= SALON_ADDRESS_MAX_LENGTH, {
      message: `Adres może mieć najwyżej ${SALON_ADDRESS_MAX_LENGTH} znaków`,
    }),
  // Miasto salonu (nieobowiązkowe w kreatorze), ta sama reguła co w ustawieniach salonu.
  city: salonCityField,
  email: z.string().optional(),
  termsVersion: legalVersionField,
  dpaVersion: legalVersionField,
  acceptanceSource: z.enum(["registration", "create_salon"]).optional(),
  // Źródło rejestracji (7.1) — odporne, nigdy 400.
  source: registrationSourceField,
  // Zgoda marketingowa właściciela (7.2): zaznaczone pole i numer wersji treści
  // z rejestru. Trasa zapisuje zgodę tylko przy włączonej fladze
  // OWNER_MARKETING_CONSENT i znanym numerze wersji.
  marketingConsent: z.boolean().optional(),
  marketingConsentVersion: z.string().max(64).optional(),
});

export const sendInvoiceEmailSchema = z.object({
  email: z.string().email("Nieprawidlowy format adresu email").optional(),
});

// Endpoint: https + allowlista hostów usług push (lib/push-subscription.ts).
// Bez niej web-push robił POST na dowolny host:port z bazy (SSRF, P1).
export const pushSubscribeSchema = z.object({
  endpoint: z
    .string({ message: "Endpoint jest wymagane" })
    .min(1, "Endpoint jest wymagane")
    .max(PUSH_ENDPOINT_MAX_LENGTH, "Endpoint jest zbyt dlugi")
    .refine(isValidPushEndpoint, "Nieobsługiwany adres usługi push"),
  keys: z.object({
    p256dh: requiredString("Klucz p256dh").refine(isValidP256dh, "Nieprawidlowy klucz p256dh"),
    auth: requiredString("Klucz auth").refine(isValidPushAuth, "Nieprawidlowy klucz auth"),
  }),
  salonId: z.string().optional(),
});

// Bez allowlisty: usunięcie własnego wiersza jest nieszkodliwe (także starego,
// nieważnego). Limit długości jak przy subscribe — inaczej długi endpoint
// WNS/APNs dałoby się zapisać, ale nie wypisać.
export const pushUnsubscribeSchema = z.object({
  endpoint: z
    .string({ message: "Endpoint jest wymagane" })
    .min(1, "Endpoint jest wymagane")
    .max(PUSH_ENDPOINT_MAX_LENGTH, "Endpoint jest zbyt dlugi"),
});

export const temporaryAccessSchema = z.object({
  userId: requiredString("Użytkownik"),
  featureName: requiredString("Funkcja"),
  durationMinutes: z.number().int().positive().optional(),
});

// Kontrakt = body z block-time-dialog.tsx i use-schedule-data.ts. Salon
// trasa bierze z sesji (getSalonContext), wiec salonId nie jest czescia body.
const isoDateTime = (fieldName: string) =>
  requiredString(fieldName).refine(
    (v) => !Number.isNaN(Date.parse(v)),
    `${fieldName}: nieprawidlowa data`
  );

export const createTimeBlockSchema = z.object({
  employeeId: uuidId,
  startTime: isoDateTime("Czas rozpoczecia"),
  endTime: isoDateTime("Czas zakonczenia"),
  blockType: z.enum(["break", "vacation", "personal", "holiday", "other"], {
    message: "Nieprawidlowy typ blokady",
  }),
  reason: z.string().max(500).nullable().optional(),
});

export const createWorkScheduleSchema = z.object({
  employeeId: requiredString("Pracownik"),
  schedules: z.array(z.object({
    dayOfWeek: z.number().int().min(0).max(6, "Dzień tygodnia musi być 0-6"),
    startTime: z.string().optional(),
    endTime: z.string().optional(),
    isDayOff: z.boolean().optional(),
  })),
});

// ==========================================
// Subscription Mutation Schemas
// ==========================================

export const cancelSubscriptionSchema = z.object({
  reason: z.string().max(500).optional(),
  immediate: z.boolean().default(false),
});

export const renewSubscriptionSchema = z.object({
  planId: z.string().uuid(),
});

// ==========================================
// Client Action Schemas
// ==========================================

export const clientCancelSchema = z.object({
  reason: z.string().max(500).optional(),
});

export const sendReminderSchema = z.object({
  appointmentId: z.string().uuid(),
  type: z.enum(["sms", "push", "email"]).default("push"),
});

// ==========================================
// Notification Cron Schemas
// ==========================================

/**
 * Schema for POST /api/notifications/birthday — send birthday notifications.
 * Only salonId is required; other fields override saved salon settings.
 */
export const birthdayNotificationSchema = z.object({
  salonId: z.string().uuid("Nieprawidlowy salonId"),
  birthdayDiscount: z.number().min(0).max(100).optional(),
  customMessage: z.string().max(500).optional(),
  giftType: z.enum(["discount", "product"]).optional(),
  productName: z.string().max(200).optional(),
});

/**
 * Schema for POST /api/notifications/low-stock — create a low-stock notification.
 */
export const lowStockNotificationSchema = z.object({
  salonId: z.string().uuid("Nieprawidlowy salonId"),
  productId: z.string().uuid("Nieprawidlowy productId"),
  productName: z.string().min(1, "Nazwa produktu jest wymagana").max(200),
  quantity: z.union([z.string(), z.number()]).optional(),
  minQuantity: z.union([z.string(), z.number()]).optional(),
  unit: z.string().max(50).optional(),
});

/**
 * Schema for POST /api/notifications/we-miss-you — send re-engagement notifications.
 * Only salonId is required; notification settings come from salon's settingsJson.
 */
export const weMissYouNotificationSchema = z.object({
  salonId: z.string().uuid("Nieprawidlowy salonId"),
});

// ==========================================
// UUID Param Validation Helper
// ==========================================

// Definicja w `@/lib/uuid` (bez zależności serwerowych, do kodu klienckiego).
export { isValidUuid } from "@/lib/uuid";/** Body żądania, którego nie da się odczytać jako JSON (pusty, ucięty, nie-JSON). */
export const INVALID_JSON_BODY: ValidationErrorBody = {
  success: false,
  error: "Validation failed",
  details: { _root: "Niepoprawny format danych" },
};

/**
 * Odczyt body jako JSON i walidacja schematem (jak parseBody). Niepoprawny JSON
 * daje błąd walidacji (400), a nie wyjątek z request.json(), który trasa
 * zamieniłaby w 500. Zły typ (np. tablica, liczba w miejscu napisu) odrzuca schemat.
 */
export async function parseJsonBody<T extends z.ZodType>(
  request: Request,
  schema: T
): Promise<{ ok: true; data: z.output<T> } | { ok: false; error: ValidationErrorBody }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, error: INVALID_JSON_BODY };
  }
  return parseBody(schema, body);
}


