import { sql } from "drizzle-orm";
import { pgTable, text, timestamp, date, boolean, index, uniqueIndex, unique, uuid, jsonb, integer, numeric, check, customType, foreignKey } from "drizzle-orm/pg-core";
// Ścieżka względna: drizzle-kit ładuje schemat bez aliasu "@/".
import { BOOKING_SOURCE_VALUES } from "./booking-source";
import {
  ALL_CONSENT_PURPOSES,
  CLIENT_CONSENT_CHANNELS,
  CLIENT_CONSENT_CONFIRMATION_VIAS,
  CLIENT_CONSENT_DECISIONS,
  CLIENT_CONSENT_PURPOSES_WITH_CHANNEL,
  CLIENT_CONSENT_SOURCES,
  CLIENT_CONSENT_WITHDRAWAL_SOURCES,
  PHOTO_CONSENT_PURPOSES,
} from "./consents/constants";
import { ONBOARDING_EVENT_NAMES, ONBOARDING_EVENT_STEPS, ONCE_PER_SALON_ONBOARDING_EVENTS } from "./onboarding/event-constants";

// IMPORTANT! ID fields should ALWAYS use UUID types, EXCEPT the BetterAuth tables.


export const user = pgTable(
  "user",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").default(false).notNull(),
    image: text("image"),
    phone: text("phone"),
    role: text("role").default("client"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("user_email_idx").on(table.email)]
);

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [
    index("session_user_id_idx").on(table.userId),
    index("session_token_idx").on(table.token),
  ]
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("account_user_id_idx").on(table.userId),
    index("account_provider_account_idx").on(table.providerId, table.accountId),
  ]
);

export const verification = pgTable("verification", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
});

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return "bytea";
  },
});

/**
 * Liczniki limitu prób logowania (tryb AUTH_RATE_LIMIT_STORE=database).
 * `key` to HMAC (32 B) — bez adresu IP i e-maila jawnym tekstem. Bez salon_id
 * i bez RLS: tabela systemowa, dostęp wyłącznie przez wyjście
 * `src/lib/server/system/auth-throttle.ts` (surowy SQL na puli systemowej);
 * rola aplikacji nie ma uprawnień (REVOKE w migracji).
 */
export const authRateLimitTable = pgTable(
  "auth_rate_limit",
  {
    key: bytea("key").primaryKey(),
    count: integer("count").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    blockedUntil: timestamp("blocked_until", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("auth_rate_limit_updated_at_idx").on(table.updatedAt)]
);

// Salons table - main business entity
export const salons = pgTable(
  "salons",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    phone: text("phone"),
    email: text("email"),
    address: text("address"),
    // Miasto i dzielnica salonu (migracja 0037), pod przyszły przewodnik po mieście.
    // Zapis po normalizacji z src/lib/salon-city.ts; null = nie podano.
    city: text("city"),
    district: text("district"),
    industryType: text("industry_type"), // e.g., 'hair_salon', 'beauty', 'medical'
    settingsJson: jsonb("settings_json").default({}),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "cascade" }),
    // Krotki adres salonu `/s/<slug>` (src/lib/salon-slug.ts). Nullable tylko
    // dla wierszy wstawianych poza aplikacja (testy pg, reczny SQL): kazda
    // sciezka zakladania salonu w kodzie nadaje slug, migracja 0018 uzupelnila
    // istniejace salony. Salon bez sluga nie ma krotkiego adresu (404).
    slug: text("slug"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    // Jedno konto = jeden salon (T3b): salon-context i get-user-salon szukaja
    // salonu po ownerId z limit(1). NULL-e (salony bez wlasciciela) sie nie
    // zderzaja. Zastapil nieunikalny salons_owner_id_idx.
    uniqueIndex("salons_owner_id_uq").on(table.ownerId),
    // Adres jest unikalny; konflikt (23505 na tym indeksie) trasa zmiany adresu
    // zamienia na 409, zakladanie salonu na kolejna probe z sufiksem.
    uniqueIndex("salons_slug_uq").on(table.slug),
    // Format i dlugosc jak SALON_SLUG_PATTERN i limity w src/lib/salon-slug.ts.
    // Slow zastrzezonych baza nie zna — pilnuje ich aplikacja.
    check(
      "salons_slug_format",
      sql`${table.slug} IS NULL OR (length(${table.slug}) BETWEEN 3 AND 50 AND ${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$')`
    ),
    // Długość jak SALON_CITY_* i SALON_DISTRICT_* w src/lib/salon-city.ts, bez białych
    // znaków na brzegach (pusty wpis i same spacje = NULL, nie napis). Dozwolone znaki
    // sprawdza aplikacja.
    check(
      "salons_city_format",
      sql`${table.city} IS NULL OR (char_length(${table.city}) BETWEEN 2 AND 60 AND ${table.city} !~ '(^[[:space:]]|[[:space:]]$)')`
    ),
    check(
      "salons_district_format",
      sql`${table.district} IS NULL OR (char_length(${table.district}) BETWEEN 2 AND 80 AND ${table.district} !~ '(^[[:space:]]|[[:space:]]$)')`
    ),
  ]
);

// Rejestr krotkich adresow salonu (migracja 0018): kazdy adres, ktory salon
// kiedykolwiek mial. retiredAt null = adres biezacy, inaczej adres dawny.
// Dawny adres zostaje przypisany do salonu: inny salon nie moze go zajac
// (wydrukowane linki nie prowadza do cudzego salonu), a `/s/<stary>`
// przekierowuje dalej do wlasciciela. Ochrona to klucz glowny na `slug` —
// zajecie adresu = INSERT wiersza, wiec ten sam adres w dwoch salonach daje
// 23505 takze przy rownoleglych transakcjach. Wlasny dawny adres salon
// odzyskuje (usuwa swoj wiersz i wstawia go od nowa jako biezacy).
export const salonSlugHistory = pgTable(
  "salon_slug_history",
  {
    slug: text("slug").primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (table) => [
    index("salon_slug_history_salon_id_idx").on(table.salonId),
    // Najwyzej jeden adres biezacy na salon.
    uniqueIndex("salon_slug_history_current_uq").on(table.salonId).where(sql`${table.retiredAt} IS NULL`),
    check(
      "salon_slug_history_slug_format",
      sql`length(${table.slug}) BETWEEN 3 AND 50 AND ${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`
    ),
  ]
);

/**
 * Historia importów listy klientów salonu (migracja 0023, przeprowadzka salonu).
 *
 * Wpis = jedna paczka importu: kto i kiedy (`created_by` = id konta, bez FK, ślad
 * rozliczalności ma przetrwać usunięcie konta, jak przy zgodach), skąd (`source`), wersja
 * oświadczeń właściciela z kroku 5 (`statement_version`) i czy złożono oświadczenie
 * o notatkach (`notes_statement`), liczby wierszy oraz cofnięcie (czas, konto, liczba kart;
 * trzy pola wyłącznie razem). Bez danych klientów: bez imion, numerów, e-maili, notatek
 * i nazwy pliku.
 *
 * `client_request_id` z ekranu potwierdzenia, unikalny w salonie: powtórzone żądanie dostaje
 * wynik pierwszego zamiast nowej paczki (idempotencja).
 *
 * Retencja: razem z salonem (ON DELETE CASCADE z `salons` i procedura usuwania salonu scripts/delete-one-salon-sql.ts,
 * `scripts/delete-one-salon-sql.ts`). Karta klienta wskazuje paczkę przez `clients.import_id`
 * (ON DELETE SET NULL: usunięcie wpisu historii zostawia kartę).
 *
 * RLS salonu (tenant_isolation), komentarz tabeli i uprawnienia roli aplikacji (SELECT, INSERT,
 * UPDATE, bez DELETE) są w migracji 0023 (Drizzle ich nie wyraża).
 */
export const CLIENT_IMPORT_SOURCES = ["csv", "xlsx", "vcf", "paste"] as const;
export const clientImports = pgTable(
  "client_imports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientRequestId: uuid("client_request_id").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    source: text("source").notNull(),
    statementVersion: text("statement_version").notNull(),
    notesStatement: boolean("notes_statement").notNull(),
    rowsTotal: integer("rows_total").notNull(),
    addedCount: integer("added_count").notNull(),
    duplicateCount: integer("duplicate_count").notNull(),
    rejectedCount: integer("rejected_count").notNull(),
    revertedAt: timestamp("reverted_at", { withTimezone: true }),
    revertedBy: text("reverted_by"),
    revertedCount: integer("reverted_count"),
  },
  (table) => [
    unique("client_imports_request_uq").on(table.salonId, table.clientRequestId),
    index("client_imports_salon_created_idx").on(table.salonId, table.createdAt),
    check("client_imports_created_by_nonempty", sql`length(${table.createdBy}) > 0`),
    check("client_imports_source_valid", sql`${table.source} IN ('csv', 'xlsx', 'vcf', 'paste')`),
    check("client_imports_statement_version_nonempty", sql`length(${table.statementVersion}) > 0`),
    check("client_imports_rows_total_range", sql`${table.rowsTotal} BETWEEN 0 AND 2000`),
    check(
      "client_imports_counts_nonnegative",
      sql`${table.addedCount} >= 0 AND ${table.duplicateCount} >= 0 AND ${table.rejectedCount} >= 0`
    ),
    check(
      "client_imports_counts",
      sql`${table.addedCount} + ${table.duplicateCount} + ${table.rejectedCount} <= ${table.rowsTotal}`
    ),
    // Cofnięcie: czas, konto i liczba kart wyłącznie razem; konto niepuste; usunięto najwyżej
    // tyle kart, ile paczka dodała.
    check(
      "client_imports_revert_triple",
      sql`(${table.revertedAt} IS NULL) = (${table.revertedBy} IS NULL) AND (${table.revertedAt} IS NULL) = (${table.revertedCount} IS NULL)`
    ),
    check("client_imports_reverted_by_nonempty", sql`${table.revertedBy} IS NULL OR length(${table.revertedBy}) > 0`),
    check(
      "client_imports_reverted_count_range",
      sql`${table.revertedCount} IS NULL OR (${table.revertedCount} >= 0 AND ${table.revertedCount} <= ${table.addedCount})`
    ),
  ]
);

// Clients table - customers who book appointments
export const clients = pgTable(
  "clients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    phone: text("phone"),
    email: text("email"),
    notes: text("notes"),
    preferences: text("preferences"),
    allergies: text("allergies"),
    // Wyraźna zgoda klienta na zapis informacji o zdrowiu (`allergies`).
    // Oba pola nadaje wyłącznie serwer (czas bazy i konto personelu z sesji);
    // NULL = brak zgody, a wtedy `allergies` musi być NULL (reguła w trasach
    // POST/PUT /api/clients). `consent_by` bez FK: dowód zgody ma przetrwać
    // usunięcie konta personelu.
    healthDataConsentAt: timestamp("health_data_consent_at", { withTimezone: true }),
    healthDataConsentBy: text("health_data_consent_by"),
    // Blokada rezerwacji online (migracja 0019, src/lib/client-block.ts).
    // NULL = klient rezerwuje online jak zwykle. `blocked_by` to 'auto' (próg
    // nieobecności z ustawień salonu) albo konto właściciela; bez FK, ślad ma
    // przetrwać usunięcie konta. Personel w panelu dodaje wizytę mimo blokady.
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    blockedBy: text("blocked_by"),
    blockNote: text("block_note"),
    favoriteEmployeeId: text("favorite_employee_id"),
    birthday: text("birthday"), // ISO date string "YYYY-MM-DD" for birthday
    requireDeposit: boolean("require_deposit").default(false),
    depositType: text("deposit_type").default("percentage"), // 'percentage' or 'fixed'
    depositValue: numeric("deposit_value", { precision: 10, scale: 2 }), // percentage value or fixed amount in PLN
    // Paczka importu, z której pochodzi karta (migracja 0023). NULL = karta dodana ręcznie
    // albo sprzed importu; usunięcie wpisu historii zeruje pole, karta zostaje.
    importId: uuid("import_id").references(() => clientImports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("clients_salon_id_idx").on(table.salonId),
    index("clients_email_idx").on(table.email),
    index("clients_phone_idx").on(table.phone),
    index("clients_birthday_idx").on(table.birthday),
    // Druga tama pod regułą tras: informacja o zdrowiu tylko przy zapisanej
    // zgodzie, a czas i konto zgody występują wyłącznie razem.
    check("clients_allergies_require_consent", sql`${table.allergies} IS NULL OR ${table.healthDataConsentAt} IS NOT NULL`),
    check("clients_health_consent_pair", sql`(${table.healthDataConsentAt} IS NULL) = (${table.healthDataConsentBy} IS NULL)`),
    // Blokada: czas i autor wyłącznie razem; notatka tylko przy blokadzie i do
    // 500 znaków (CLIENT_BLOCK_NOTE_MAX_LENGTH w src/lib/client-block.ts).
    check("clients_block_pair", sql`(${table.blockedAt} IS NULL) = (${table.blockedBy} IS NULL)`),
    check("clients_block_note_requires_block", sql`${table.blockNote} IS NULL OR ${table.blockedAt} IS NOT NULL`),
    check("clients_block_note_length", sql`${table.blockNote} IS NULL OR length(${table.blockNote}) <= 500`),
    // Sprawdzenie przy rezerwacji online czyta tylko zablokowane karty salonu.
    index("clients_salon_blocked_idx").on(table.salonId).where(sql`${table.blockedAt} IS NOT NULL`),
    // Cofnięcie importu czyta karty jednej paczki; obecne karty mają NULL, więc indeks jest pusty.
    index("clients_import_id_idx").on(table.importId).where(sql`${table.importId} IS NOT NULL`),
  ]
);

// Employees table - staff members who provide services
export const employees = pgTable(
  "employees",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => user.id, { onDelete: "set null" }),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    phone: text("phone"),
    email: text("email"),
    photoUrl: text("photo_url"),
    role: text("role").default("employee").notNull(), // 'owner', 'employee', 'receptionist'
    isActive: boolean("is_active").default(true).notNull(),
    color: text("color").default("#3b82f6"), // Color for calendar display
    commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }).default("50"), // Default commission percentage
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("employees_salon_id_idx").on(table.salonId),
    index("employees_user_id_idx").on(table.userId),
  ]
);

// Service categories
export const serviceCategories = pgTable(
  "service_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("service_categories_salon_id_idx").on(table.salonId),
  ]
);

// Services table - services offered by the salon
export const services = pgTable(
  "services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    categoryId: uuid("category_id").references(() => serviceCategories.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    description: text("description"),
    basePrice: numeric("base_price", { precision: 10, scale: 2 }).notNull(),
    baseDuration: integer("base_duration").notNull(), // Duration in minutes
    suggestedNextVisitDays: integer("suggested_next_visit_days"), // Suggested follow-up interval in days (e.g., 30 for monthly haircut)
    depositRequired: boolean("deposit_required").default(false).notNull(),
    depositPercentage: integer("deposit_percentage").default(30), // percentage of service price
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("services_salon_id_idx").on(table.salonId),
    index("services_category_id_idx").on(table.categoryId),
  ]
);

// Appointments table - bookings
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    // set null (nie cascade): usunięcie wariantu nie może kasować historii wizyt
    variantId: uuid("variant_id").references(() => serviceVariants.id, { onDelete: "set null" }),
    bookedByUserId: text("booked_by_user_id").references(() => user.id, { onDelete: "set null" }), // User account who booked (for client portal)
    startTime: timestamp("start_time").notNull(),
    endTime: timestamp("end_time").notNull(),
    status: text("status").default("scheduled").notNull(), // 'scheduled', 'confirmed', 'completed', 'cancelled', 'no_show'
    notes: text("notes"),
    depositAmount: numeric("deposit_amount", { precision: 10, scale: 2 }),
    depositPaid: boolean("deposit_paid").default(false),
    reminderSentAt: timestamp("reminder_sent_at"), // Przypomnienie dzień przed obsłużone: wysłane przez dostawcę SMS (trasa 24h) albo oznaczone „Wysłane” z telefonu salonu (lista „SMS do wysłania”); NULL = do obsłużenia
    reminder1hSentAt: timestamp("reminder_1h_sent_at"), // When the 1h SMS reminder was sent
    reminderPushSentAt: timestamp("reminder_push_sent_at"), // When the 24h push notification was sent
    reminderPush1hSentAt: timestamp("reminder_push_1h_sent_at"), // When the 1h push notification was sent
    promoCodeId: uuid("promo_code_id"), // Applied promo code (no FK to allow code deletion without affecting history)
    discountAmount: numeric("discount_amount", { precision: 10, scale: 2 }), // Discount amount applied via promo code
    guestName: text("guest_name"),
    guestPhone: text("guest_phone"),
    guestEmail: text("guest_email"),
    // Migracja 0020: płatność zapisana przy zakończeniu wizyty (bez terminala).
    // NULL w obu = wizyta bez zapisu płatności (sprzed zmiany); para pilnowana CHECK.
    paidAmount: numeric("paid_amount", { precision: 10, scale: 2 }),
    paymentMethod: text("payment_method"), // 'cash', 'card', 'blik'
    // Migracja 0024: skąd przyszła rezerwacja online (`?zrodlo=` w adresie),
    // wartość z listy w src/lib/booking-source.ts. NULL = wizyta z panelu,
    // sprzed zmiany albo online bez znacznika.
    bookingSource: text("booking_source"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("appointments_salon_id_idx").on(table.salonId),
    index("appointments_client_id_idx").on(table.clientId),
    index("appointments_employee_id_idx").on(table.employeeId),
    index("appointments_start_time_idx").on(table.startTime),
    index("appointments_status_idx").on(table.status),
    // Composite indexes for performance (CIDX-01, CIDX-02 from PERFORMANCE_REPORT.md)
    index("appointments_salon_status_start_idx").on(table.salonId, table.status, table.startTime),
    index("appointments_employee_status_start_idx").on(table.employeeId, table.status, table.startTime),
    // FK indexes (IDX-01, IDX-02 from PERFORMANCE_REPORT.md)
    index("appointments_booked_by_user_id_idx").on(table.bookedByUserId),
    index("appointments_service_id_idx").on(table.serviceId),
    index("appointments_variant_id_idx").on(table.variantId),
    // Overlap detection (kolizje wizyt) filtruje po startTime ORAZ endTime
    index("appointments_end_time_idx").on(table.endTime),
    // #171: koniec po początku — przedział pusty/odwrócony omijałby kolizję.
    // Obok niego w bazie EXCLUDE "appointments_no_overlap" (gist, tsrange '[)',
    // bez cancelled) — Drizzle nie wyraża EXCLUDE, jest tylko w drizzle/0009.
    check("appointments_end_after_start", sql`${table.endTime} > ${table.startTime}`),
    // Migracja 0019: zamknięta lista statusów. Licznik nieobecności (`no_show`)
    // decyduje o blokadzie rezerwacji online, więc liczy wartość pilnowaną przez bazę.
    check(
      "appointments_status_valid",
      sql`${table.status} IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')`
    ),
    // Migracja 0020: metoda płatności z zamkniętej listy, kwota i metoda
    // wyłącznie razem, kwota nieujemna (0 = wizyta gratis).
    check(
      "appointments_payment_method_valid",
      sql`${table.paymentMethod} IN ('cash', 'card', 'blik')`
    ),
    check(
      "appointments_payment_pair",
      sql`(${table.paidAmount} IS NULL) = (${table.paymentMethod} IS NULL)`
    ),
    check("appointments_paid_amount_nonneg", sql`${table.paidAmount} >= 0`),
    // Migracja 0024: źródło rezerwacji tylko z zamkniętej listy (nigdy dowolny
    // tekst z adresu). Lista z jednego modułu — dopisanie wartości = nowa migracja.
    check(
      "appointments_booking_source_valid",
      sql`${table.bookingSource} IN (${sql.raw(BOOKING_SOURCE_VALUES.map((v) => `'${v}'`).join(", "))})`
    ),
    // Cel złożonego FK z deposit_status_events: zdarzenie nie wskaże salonu innego
    // niż salon wizyty (id jest już unikalne, para jest potrzebna jako cel FK).
    uniqueIndex("appointments_id_salon_id_uidx").on(table.id, table.salonId),
  ]
);

/**
 * Dziennik zmian `appointments.deposit_paid` — kto (konto + rola w salonie;
 * NULL = ścieżka systemowa) i kiedy. Dla roli aplikacji tylko do dopisywania
 * (migracja odbiera UPDATE/DELETE). Bez danych klienta, kwoty i numeru.
 * Wpis dodaje tylko `recordDepositStatusEvent`; wizyta bez wpisów może mieć
 * dowolną wartość flagi. `actor_user_id` bez FK,
 * żeby historia przetrwała usunięcie konta. RLS i uprawnienia są w migracji
 * 0014 (Drizzle ich nie wyraża).
 */
export const DEPOSIT_STATUS_EVENT_SOURCES = ["manual_mark", "manual_unmark", "owner_edit", "stripe_confirmation", "refund"] as const;
export const depositStatusEvents = pgTable(
  "deposit_status_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id").notNull(),
    appointmentId: uuid("appointment_id").notNull(),
    depositPaid: boolean("deposit_paid").notNull(),
    previousDepositPaid: boolean("previous_deposit_paid").notNull(),
    source: text("source").notNull(),
    actorUserId: text("actor_user_id"),
    actorRole: text("actor_role"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      columns: [table.appointmentId, table.salonId],
      foreignColumns: [appointments.id, appointments.salonId],
      name: "deposit_status_events_appointment_salon_fk",
    }).onDelete("cascade"),
    index("deposit_status_events_appointment_created_idx").on(table.appointmentId, table.createdAt),
    index("deposit_status_events_salon_created_idx").on(table.salonId, table.createdAt),
    check("deposit_status_events_source_valid", sql`${table.source} IN ('manual_mark', 'manual_unmark', 'owner_edit', 'stripe_confirmation', 'refund')`),
    check("deposit_status_events_value_changed", sql`${table.depositPaid} <> ${table.previousDepositPaid}`),
    check("deposit_status_events_direction", sql`(${table.source} IN ('manual_mark', 'stripe_confirmation') AND ${table.depositPaid}) OR (${table.source} IN ('manual_unmark', 'refund') AND NOT ${table.depositPaid}) OR ${table.source} = 'owner_edit'`),
    check("deposit_status_events_actor", sql`(${table.source} IN ('stripe_confirmation', 'refund') AND ${table.actorUserId} IS NULL AND ${table.actorRole} IS NULL) OR (${table.source} IN ('manual_mark', 'manual_unmark') AND ${table.actorUserId} IS NOT NULL AND ${table.actorRole} IN ('owner', 'receptionist')) OR (${table.source} = 'owner_edit' AND ${table.actorUserId} IS NOT NULL AND ${table.actorRole} = 'owner')`),
  ]
);

/**
 * Linki „Twoja wizyta” (/w/<token>): klientka bez konta widzi termin i może
 * odwołać wizytę. W bazie leży tylko skrót SHA-256 tokenu (sam token zna
 * wyłącznie SMS albo ekran po rezerwacji). Ważność liczona przy odczycie:
 * min(expires_at, koniec wizyty + 24 h) i tylko przy statusie scheduled/confirmed.
 * RLS salonu i uprawnienia są w migracji 0022 (Drizzle ich nie wyraża).
 */
export const VISIT_LINK_SOURCES = ["panel", "booking"] as const;
export const VISIT_LINK_REVOKED_REASONS = [
  "cancelled",
  "completed",
  "no_show",
  "manual",
  "superseded",
] as const;
export const appointmentAccessTokens = pgTable(
  "appointment_access_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id").notNull(),
    appointmentId: uuid("appointment_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    source: text("source").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedReason: text("revoked_reason"),
  },
  (table) => [
    foreignKey({
      columns: [table.appointmentId, table.salonId],
      foreignColumns: [appointments.id, appointments.salonId],
      name: "appointment_access_tokens_appointment_salon_fk",
    }).onDelete("cascade"),
    uniqueIndex("appointment_access_tokens_token_hash_uq").on(table.tokenHash),
    index("appointment_access_tokens_appointment_idx").on(table.appointmentId, table.createdAt),
    index("appointment_access_tokens_salon_idx").on(table.salonId),
    check("appointment_access_tokens_hash_format", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    check("appointment_access_tokens_source_valid", sql`${table.source} IN ('panel', 'booking')`),
    check(
      "appointment_access_tokens_revoked_reason_valid",
      sql`(${table.revokedAt} IS NULL AND ${table.revokedReason} IS NULL) OR (${table.revokedAt} IS NOT NULL AND ${table.revokedReason} IS NOT NULL AND ${table.revokedReason} IN ('cancelled', 'completed', 'no_show', 'manual', 'superseded'))`
    ),
  ]
);

/**
 * Akceptacje regulaminu i umowy powierzenia (DPA) przez salon: dokument, wersja
 * treści, czas, konto i salon. Dowód akceptacji ma przetrwać salon i konto
 * (umowa powierzenia każe go trzymać po zakończeniu umowy), więc `salon_id`
 * i `user_id` są bez FK, a nowa wersja dokumentu to nowy wiersz, nie zmiana
 * starego. Dla roli aplikacji tylko do dopisywania (migracja odbiera
 * UPDATE/DELETE); RLS i uprawnienia są w migracji 0015 (Drizzle ich nie wyraża).
 * Wpisy z trasy dodaje tylko `recordLegalAcceptances`.
 */
// `salon_notice`: informacja salonu o danych klientów (wzór MyHelpera), `version` = id wzoru albo `withdrawn` (0039).
export const LEGAL_ACCEPTANCE_DOCUMENTS = ["terms", "dpa", "salon_notice"] as const;
// `registration`: wartość historyczna (rejestracja już jej nie wysyła), zostaje dla starych wpisów i CHECK.
// `settings`: akceptacja albo wycofanie w ustawieniach salonu (0039).
// `checkout`: zgoda na regulamin (cena, odnowienie, skutki braku płatności) przy zakupie planu (0043),
// a gdy salon nie ma DPA w bieżącej wersji i zaznaczył jej pole — także wpis `dpa` (bez migracji: CHECK-i nie wiążą pary).
export const LEGAL_ACCEPTANCE_SOURCES = ["registration", "create_salon", "email_pilot", "settings", "checkout"] as const;
export const legalAcceptances = pgTable(
  "legal_acceptances",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id").notNull(),
    userId: text("user_id").notNull(),
    document: text("document").notNull(),
    version: text("version").notNull(),
    source: text("source").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("legal_acceptances_salon_accepted_idx").on(table.salonId, table.acceptedAt),
    index("legal_acceptances_user_accepted_idx").on(table.userId, table.acceptedAt),
    check("legal_acceptances_document_valid", sql`${table.document} IN ('terms', 'dpa', 'salon_notice')`),
    check("legal_acceptances_source_valid", sql`${table.source} IN ('registration', 'create_salon', 'email_pilot', 'settings', 'checkout')`),
    check("legal_acceptances_version_nonempty", sql`length(${table.version}) BETWEEN 1 AND 64`),
    check("legal_acceptances_user_nonempty", sql`length(${table.userId}) > 0`),
  ]
);

// Time blocks - for blocking time (breaks, vacations, etc.)
export const timeBlocks = pgTable(
  "time_blocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    startTime: timestamp("start_time").notNull(),
    endTime: timestamp("end_time").notNull(),
    blockType: text("block_type").notNull(), // 'break', 'vacation', 'personal', 'other'
    reason: text("reason"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("time_blocks_employee_id_idx").on(table.employeeId),
    index("time_blocks_start_time_idx").on(table.startTime),
    // #171: jak w appointments — pusta blokada nigdy nie trafia w kolizję.
    check("time_blocks_end_after_start", sql`${table.endTime} > ${table.startTime}`),
  ]
);

// Temporary access - for granting temporary permissions to employees
export const temporaryAccess = pgTable(
  "temporary_access",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    featureName: text("feature_name").notNull(),
    grantedBy: text("granted_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("temporary_access_user_id_idx").on(table.userId),
    index("temporary_access_expires_at_idx").on(table.expiresAt),
  ]
);

// Service variants - variations of services with price/duration modifiers
export const serviceVariants = pgTable(
  "service_variants",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    priceModifier: numeric("price_modifier", { precision: 10, scale: 2 }).default("0"),
    durationModifier: integer("duration_modifier").default(0), // in minutes
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("service_variants_service_id_idx").on(table.serviceId),
  ]
);

// Employee services - junction table for which employees offer which services
export const employeeServices = pgTable(
  "employee_services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("employee_services_employee_id_idx").on(table.employeeId),
    index("employee_services_service_id_idx").on(table.serviceId),
  ]
);

// Employee service prices - custom pricing per employee per service
export const employeeServicePrices = pgTable(
  "employee_service_prices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").references(() => serviceVariants.id, { onDelete: "cascade" }),
    customPrice: numeric("custom_price", { precision: 10, scale: 2 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("employee_service_prices_employee_id_idx").on(table.employeeId),
    index("employee_service_prices_service_id_idx").on(table.serviceId),
  ]
);

// Appointment materials - products used during appointment
export const appointmentMaterials = pgTable(
  "appointment_materials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    quantityUsed: numeric("quantity_used", { precision: 10, scale: 2 }).notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("appointment_materials_appointment_id_idx").on(table.appointmentId),
    index("appointment_materials_product_id_idx").on(table.productId),
  ]
);

// Treatment history - detailed records of treatments performed
export const treatmentHistory = pgTable(
  "treatment_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    recipe: text("recipe"),
    techniques: text("techniques"),
    materialsJson: jsonb("materials_json").default([]),
    notes: text("notes"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("treatment_history_appointment_id_idx").on(table.appointmentId),
  ]
);

// Work schedules - regular working hours for employees
export const workSchedules = pgTable(
  "work_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    dayOfWeek: integer("day_of_week").notNull(), // 0=Sunday, 1=Monday, etc.
    startTime: text("start_time").notNull(), // e.g., "09:00"
    endTime: text("end_time").notNull(), // e.g., "17:00"
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("work_schedules_employee_id_idx").on(table.employeeId),
    index("work_schedules_day_of_week_idx").on(table.dayOfWeek),
  ]
);

// Zdjęcia wizyt (migracja 0036): zdjęcie pracy w PRYWATNYM magazynie
// (src/lib/storage-private.ts), bez publicznego adresu. Nazwa obiektu `<salon_id>/<uuid>.<ext>`
// (CHECK z prefiksem salonu), skrót SHA-256 bajtów po usunięciu metadanych. Deklaracje personelu
// (osoba pełnoletnia, zdjęcie bez danych o zdrowiu) parami konto + czas; status „gotowy” i dalej
// wymaga obu. Zgoda klientki i dodawanie zdjęć przychodzą osobno.
export const VISIT_PHOTO_STATUSES = ["czeka_na_zgode", "gotowy", "udostepniony", "wycofany", "wygasly"] as const;
export type VisitPhotoStatus = (typeof VISIT_PHOTO_STATUSES)[number];
export const VISIT_PHOTO_CAPTION_SOURCES = ["szablon", "ai"] as const;
/** Najdłuższy podpis (limit podpisu posta na Instagramie). */
export const VISIT_PHOTO_CAPTION_MAX = 2200;
const visitPhotoList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));

export const visitPhotos = pgTable(
  "visit_photos",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    // Wizyta i karta: NO ACTION (0036). Usunięcie wizyty albo karty ze zdjęciem → 23503, dopóki
    // repozytorium zdjęć nie usunie obiektu i wiersza; wizerunek nie zostaje bez wskazania osoby.
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "no action" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "no action" }),
    employeeId: uuid("employee_id").references(() => employees.id, { onDelete: "set null" }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    // Nazwa obiektu w prywatnym zasobniku; nigdy adres.
    objectName: text("object_name").notNull(),
    // SHA-256 (hex) zapisanych bajtów: zgoda wiąże dokładnie to zdjęcie.
    contentHash: text("content_hash").notNull(),
    adultConfirmedBy: text("adult_confirmed_by"),
    adultConfirmedAt: timestamp("adult_confirmed_at", { withTimezone: true }),
    healthConfirmedBy: text("health_confirmed_by"),
    healthConfirmedAt: timestamp("health_confirmed_at", { withTimezone: true }),
    status: text("status").default("czeka_na_zgode").notNull(),
    caption: text("caption"),
    captionSource: text("caption_source"),
    sharedAt: timestamp("shared_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    // Jednorazowy link do decyzji klienta o zdjęciu (`/zdjecie#<token>`): w bazie tylko skrót
    // SHA-256 (base64url) surowego tokenu i termin ważności; decyzja zeruje oba.
    consentTokenHash: text("consent_token_hash"),
    consentTokenExpiresAt: timestamp("consent_token_expires_at", { withTimezone: true }),
    // Skrót (SHA-256, base64url) adresu e-mail karty z chwili wstawienia zdjęcia (0040, SEC-A4b-1;
    // `consentContactHash`, bez klucza). Link decyzji powstaje tylko, gdy karta ma TEN SAM adres;
    // NULL (karta bez adresu albo zdjęcie sprzed 0040) = link nie powstaje. Rola aplikacji nie ma UPDATE.
    clientEmailHash: text("client_email_hash"),
    // Konto personelu, które wydało bieżący link decyzji i oświadczyło, że adres na karcie podała
    // klientka (0040), oraz czas tego oświadczenia z bazy. Decyzja kopiuje oba do wierszy zgody.
    consentLinkIssuedBy: text("consent_link_issued_by"),
    consentLinkAttestedAt: timestamp("consent_link_attested_at", { withTimezone: true }),
    // Numer wersji treści oświadczenia personelu przy wydaniu bieżącego linku (0041,
    // `src/lib/visit-photos/staff-statements.ts`); ustawiany razem z kontem i czasem, kopiowany
    // przy decyzji do `client_consents.link_statement_version`.
    consentLinkStatementVersion: text("consent_link_statement_version"),
  },
  (table) => [
    uniqueIndex("visit_photos_object_name_uq").on(table.objectName),
    uniqueIndex("visit_photos_consent_token_uq").on(table.consentTokenHash),
    // Cel złożonego klucza obcego gallery_photos (visit_photo_id, salon_id).
    unique("visit_photos_id_salon_uq").on(table.id, table.salonId),
    index("visit_photos_salon_status_idx").on(table.salonId, table.status),
    index("visit_photos_appointment_idx").on(table.appointmentId).where(sql`${table.appointmentId} IS NOT NULL`),
    index("visit_photos_client_idx").on(table.clientId).where(sql`${table.clientId} IS NOT NULL`),
    index("visit_photos_employee_idx").on(table.employeeId).where(sql`${table.employeeId} IS NOT NULL`),
    index("visit_photos_service_idx").on(table.serviceId).where(sql`${table.serviceId} IS NOT NULL`),
    check(
      "visit_photos_object_name_format",
      sql`${table.objectName} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.](jpg|png|webp)$' AND starts_with(${table.objectName}, ${table.salonId}::text || '/')`
    ),
    check("visit_photos_content_hash_format", sql`${table.contentHash} ~ '^[0-9a-f]{64}$'`),
    check("visit_photos_status_valid", sql`${table.status} IN (${visitPhotoList(VISIT_PHOTO_STATUSES)})`),
    check(
      "visit_photos_adult_confirmation_pair",
      sql`(${table.adultConfirmedBy} IS NULL) = (${table.adultConfirmedAt} IS NULL) AND (${table.adultConfirmedBy} IS NULL OR length(${table.adultConfirmedBy}) > 0)`
    ),
    check(
      "visit_photos_health_confirmation_pair",
      sql`(${table.healthConfirmedBy} IS NULL) = (${table.healthConfirmedAt} IS NULL) AND (${table.healthConfirmedBy} IS NULL OR length(${table.healthConfirmedBy}) > 0)`
    ),
    check(
      "visit_photos_ready_confirmed",
      sql`${table.status} IN ('czeka_na_zgode', 'wycofany', 'wygasly') OR (${table.adultConfirmedAt} IS NOT NULL AND ${table.healthConfirmedAt} IS NOT NULL)`
    ),
    check(
      "visit_photos_caption_source_valid",
      sql`${table.captionSource} IS NULL OR ${table.captionSource} IN (${visitPhotoList(VISIT_PHOTO_CAPTION_SOURCES)})`
    ),
    check(
      "visit_photos_caption_pair",
      sql`(${table.caption} IS NULL) = (${table.captionSource} IS NULL) AND (${table.caption} IS NULL OR length(${table.caption}) BETWEEN 1 AND ${sql.raw(String(VISIT_PHOTO_CAPTION_MAX))})`
    ),
    check("visit_photos_shared_status", sql`${table.status} <> 'udostepniony' OR ${table.sharedAt} IS NOT NULL`),
    // Zdjęcie zawsze wskazuje osobę: wizytę albo kartę (rola aplikacji nie ma UPDATE tych kolumn).
    check("visit_photos_subject_present", sql`${table.appointmentId} IS NOT NULL OR ${table.clientId} IS NOT NULL`),
    check(
      "visit_photos_client_email_hash_format",
      sql`${table.clientEmailHash} IS NULL OR ${table.clientEmailHash} ~ '^[A-Za-z0-9_-]{43}$'`
    ),
    check(
      "visit_photos_consent_link_issuer_pair",
      sql`(${table.consentLinkIssuedBy} IS NULL) = (${table.consentLinkAttestedAt} IS NULL) AND (${table.consentLinkIssuedBy} IS NULL OR length(${table.consentLinkIssuedBy}) > 0)`
    ),
    // 0041: wersja oświadczenia tylko przy wydanym linku, kształt numeru wersji.
    check(
      "visit_photos_consent_link_statement_version",
      sql`${table.consentLinkStatementVersion} IS NULL OR (${table.consentLinkIssuedBy} IS NOT NULL AND ${table.consentLinkStatementVersion} ~ '^[a-z0-9_.]{1,64}$')`
    ),
    check(
      "visit_photos_consent_token_pair",
      sql`(${table.consentTokenHash} IS NULL) = (${table.consentTokenExpiresAt} IS NULL) AND (${table.consentTokenHash} IS NULL OR ${table.consentTokenHash} ~ '^[A-Za-z0-9_-]{43}$')`
    ),
  ]
);

/**
 * Zdarzenia śladu zdjęć wizyt i zgód (`visit_photo_audit_events`, migracja 0041). Te same wartości
 * pilnuje CHECK `visit_photo_audit_events_event_valid`.
 */
export const VISIT_PHOTO_AUDIT_EVENTS = [
  "visit_photo.created",
  "visit_photo.read",
  "visit_photo.deleted",
  "visit_photo.public_copy_deleted",
  "visit_photo.public_copy_orphaned",
  "visit_photo.consent_link_issued",
  "visit_photo.consent_decided",
  "visit_photo.consent_withdrawn",
] as const;
export type VisitPhotoAuditEvent = (typeof VISIT_PHOTO_AUDIT_EVENTS)[number];
/** Zdarzenia, przy których personel potwierdza oświadczenie: ślad zawsze niesie numer wersji treści. */
export const VISIT_PHOTO_AUDIT_STATEMENT_EVENTS = ["visit_photo.created", "visit_photo.consent_link_issued"] as const;
/** Okres przechowywania śladu (dni); ten sam okres wymusza wyzwalacz `visit_photo_audit_events_guard`. */
export const VISIT_PHOTO_AUDIT_RETENTION_DAYS = 365;

/**
 * `visit_photo_audit_events` — trwały ślad zdjęć wizyt i zgód (migracja 0041): zdarzenie, salon,
 * id zdjęcia, konto personelu (NULL = klientka z linku albo system), powód, numer wersji
 * oświadczenia personelu (dodanie zdjęcia, wydanie linku), skrót HMAC adresu odbiorcy linku
 * i czas transakcji. Bez danych wprost identyfikujących klientkę (imienia, karty, wizyty);
 * skrót HMAC adresu odbiorcy to dane pseudonimizowane.
 *
 * Bez kluczy obcych (jak `sms_provider_deletions`): ślad przeżywa usunięcie zdjęcia, karty
 * i salonu. Rola aplikacji (ścieżki salonu) tylko dopisuje: nie zmienia, nie usuwa i nie
 * skraca śladu. UPDATE odrzucony dla każdej roli. DELETE wpisu młodszego niż 365 dni odrzucony
 * dla każdej roli. Czas wpisu dla roli aplikacji = czas transakcji. Właściciel tabel (login
 * myhelper_svc, którym dziś łączy się także proces aplikacji, w tym pula systemowa i migracje)
 * może wstawić wpis z czasem źródła, wyłączyć wyzwalacz, wyczyścić albo usunąć tabelę. Ścieżki
 * salonu (rola myhelper_app) nie mogą tego zrobić. Ta możliwość zostaje do rozdzielenia loginu
 * aplikacji od właściciela tabel (plan z PR #623). Każde jej użycie poza odtwarzaniem kopii to
 * decyzja Ethana albo Darka. Reguły pilnuje wyzwalacz
 * `visit_photo_audit_events_guard`. Starsze usuwa cron retencji
 * (`system/visit-photos-retention.ts`), który najpierw sprawdza, że wyzwalacz jest włączony.
 */
export const visitPhotoAuditEvents = pgTable(
  "visit_photo_audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id").notNull(),
    photoId: uuid("photo_id").notNull(),
    event: text("event").notNull(),
    actorUserId: text("actor_user_id"),
    reason: text("reason"),
    statementVersion: text("statement_version"),
    recipientHash: text("recipient_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("visit_photo_audit_events_salon_photo_idx").on(table.salonId, table.photoId),
    index("visit_photo_audit_events_created_idx").on(table.createdAt),
    check("visit_photo_audit_events_event_valid", sql`${table.event} IN (${visitPhotoList(VISIT_PHOTO_AUDIT_EVENTS)})`),
    check(
      "visit_photo_audit_events_actor_nonempty",
      sql`${table.actorUserId} IS NULL OR length(${table.actorUserId}) BETWEEN 1 AND 255`
    ),
    check("visit_photo_audit_events_reason_length", sql`${table.reason} IS NULL OR length(${table.reason}) BETWEEN 1 AND 200`),
    // Oświadczenie personelu: numer wersji dokładnie przy dodaniu zdjęcia i wydaniu linku.
    check(
      "visit_photo_audit_events_statement_version",
      sql`(${table.event} IN (${visitPhotoList(VISIT_PHOTO_AUDIT_STATEMENT_EVENTS)})) = (${table.statementVersion} IS NOT NULL) AND (${table.statementVersion} IS NULL OR ${table.statementVersion} ~ '^[a-z0-9_.]{1,64}$')`
    ),
    check(
      "visit_photo_audit_events_recipient_hash_format",
      sql`${table.recipientHash} IS NULL OR (${table.event} = 'visit_photo.consent_link_issued' AND ${table.recipientHash} ~ '^[A-Za-z0-9_-]{43}$')`
    ),
  ]
);

// Gallery photos - before/after photos from treatments
export const galleryPhotos = pgTable(
  "gallery_photos",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    employeeId: uuid("employee_id").references(() => employees.id, { onDelete: "set null" }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    beforePhotoUrl: text("before_photo_url"),
    afterPhotoUrl: text("after_photo_url"),
    description: text("description"),
    productsUsed: text("products_used"),
    techniques: text("techniques"),
    duration: integer("duration"), // in minutes
    showProductsToClients: boolean("show_products_to_clients").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Zdjęcie wizyty, z którego powstał wpis galerii (migracja 0036). Wpis z powiązaniem jest
    // ukryty w galerii publicznej, dopóki zgoda na galerię go nie odsłoni.
    visitPhotoId: uuid("visit_photo_id"),
  },
  (table) => [
    index("gallery_photos_salon_id_idx").on(table.salonId),
    index("gallery_photos_employee_id_idx").on(table.employeeId),
    index("gallery_photos_service_id_idx").on(table.serviceId),
    // Złożony klucz obcy: zdjęcie wizyty innego salonu → 23503; usunięcie zdjęcia wizyty usuwa wpis.
    foreignKey({
      name: "gallery_photos_visit_photo_salon_fk",
      columns: [table.visitPhotoId, table.salonId],
      foreignColumns: [visitPhotos.id, visitPhotos.salonId],
    }).onDelete("cascade"),
    uniqueIndex("gallery_photos_visit_photo_uq").on(table.visitPhotoId),
  ]
);

// Albums - photo album organization
export const albums = pgTable(
  "albums",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    category: text("category"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("albums_salon_id_idx").on(table.salonId),
  ]
);

// Photo albums - junction table for photos and albums
export const photoAlbums = pgTable(
  "photo_albums",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    photoId: uuid("photo_id")
      .notNull()
      .references(() => galleryPhotos.id, { onDelete: "cascade" }),
    albumId: uuid("album_id")
      .notNull()
      .references(() => albums.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("photo_albums_photo_id_idx").on(table.photoId),
    index("photo_albums_album_id_idx").on(table.albumId),
  ]
);

// Reviews - client reviews for salons/employees
export const reviews = pgTable(
  "reviews",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    employeeId: uuid("employee_id").references(() => employees.id, { onDelete: "set null" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    rating: integer("rating"), // 1-5, null for text-only reviews
    comment: text("comment"),
    ownerResponse: text("owner_response"), // Owner's reply to the review
    ownerResponseAt: timestamp("owner_response_at"), // When the owner responded
    status: text("status").default("pending").notNull(), // 'pending', 'approved', 'rejected'
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("reviews_salon_id_idx").on(table.salonId),
    index("reviews_client_id_idx").on(table.clientId),
    index("reviews_employee_id_idx").on(table.employeeId),
    index("reviews_status_idx").on(table.status),
    // Co najwyzej jedna opinia na wizyte. Indeks czesciowy, bo FK ma ON DELETE SET NULL:
    // po usunieciu wizyt wiele opinii moze miec appointment_id = NULL.
    // Trasa klienta zamienia naruszenie (23505) na 409.
    uniqueIndex("reviews_appointment_id_uq")
      .on(table.appointmentId)
      .where(sql`${table.appointmentId} is not null`),
  ]
);

// Notifications - SMS/email notifications
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    type: text("type").notNull(), // 'sms', 'email', 'push'
    message: text("message").notNull(),
    sentAt: timestamp("sent_at"),
    status: text("status").default("pending").notNull(), // 'pending', 'sent', 'failed'
    // Dostawca, któremu wysłaliśmy SMS albo próbowaliśmy go wysłać (kolejka usunięć, art. 15 RODO):
    // "simulation" = brak klucza poza hostingiem, nic nie wyszło. NULL: wiersze
    // sprzed 0028, inne typy i SMS, którego nie próbowaliśmy wysłać (zły numer).
    provider: text("provider", { enum: ["justsend", "smsapi", "simulation"] }),
    // Identyfikator wiadomości zwrócony przez dostawcę (JustSend usuwa po nim
    // dane); NULL, gdy odpowiedź go nie podała albo miał niebezpieczną postać.
    providerMessageId: text("provider_message_id"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("notifications_salon_id_idx").on(table.salonId),
    index("notifications_client_id_idx").on(table.clientId),
    index("notifications_status_idx").on(table.status),
    // Lista powiadomien: WHERE salonId ORDER BY createdAt DESC LIMIT/OFFSET —
    // kompozyt obsluguje sortowanie z indeksu zamiast sortu w pamieci
    index("notifications_salon_created_idx").on(table.salonId, table.createdAt),
    check(
      "notifications_provider_valid",
      sql`${table.provider} IS NULL OR ${table.provider} IN ('justsend', 'smsapi', 'simulation')`
    ),
    check(
      "notifications_provider_message_id_valid",
      sql`${table.providerMessageId} IS NULL OR (${table.provider} IN ('justsend', 'smsapi') AND ${table.providerMessageId} ~ '^[A-Za-z0-9-]{1,64}$')`
    ),
  ]
);

/**
 * Kolejka usunięć danych SMS u dostawcy (JustSend, SMSAPI): dostawca trzyma kopię
 * wiadomości i usuwa ją po identyfikatorze. Wiersz trafia tu w TEJ SAMEJ transakcji,
 * która usuwa albo anonimizuje wiersz `notifications` (usunięcie salonu, klienta,
 * danych testowych, retencja), zanim identyfikator zniknie z bazy. Bez numeru
 * telefonu, treści i klienta: tylko to, czego dostawca potrzebuje do usunięcia.
 * `salon_id` bez FK (kolejka przeżywa usunięcie salonu), potrzebny polityce RLS,
 * bo anonimizacja klienta biegnie rolą aplikacji. `provider_message_id` NULL =
 * dostawca nie podał identyfikatora (np. przekroczony czas): prośbę składamy
 * wtedy po przedziale dat (`message_created_at`). RLS i uprawnienia w migracji
 * 0029; wpisy dodaje tylko moduł `retention/sms-provider-deletions`.
 */
export const SMS_PROVIDER_DELETION_SOURCES = ["client_deleted", "salon_deleted", "test_data_deleted", "retention_12m"] as const;
export const smsProviderDeletions = pgTable(
  "sms_provider_deletions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id").notNull(),
    notificationId: uuid("notification_id").notNull(),
    provider: text("provider", { enum: ["justsend", "smsapi"] }).notNull(),
    providerMessageId: text("provider_message_id"),
    messageCreatedAt: timestamp("message_created_at").notNull(),
    source: text("source", { enum: SMS_PROVIDER_DELETION_SOURCES }).notNull(),
    queuedAt: timestamp("queued_at", { withTimezone: true }).defaultNow().notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("sms_provider_deletions_notification_id_uidx").on(table.notificationId),
    // Prośba co 4 tygodnie i alarm 31 dni: tylko wiersze bez złożonej prośby.
    index("sms_provider_deletions_pending_idx").on(table.queuedAt).where(sql`${table.requestedAt} IS NULL`),
    check("sms_provider_deletions_provider_valid", sql`${table.provider} IN ('justsend', 'smsapi')`),
    check(
      "sms_provider_deletions_message_id_valid",
      sql`${table.providerMessageId} IS NULL OR ${table.providerMessageId} ~ '^[A-Za-z0-9-]{1,64}$'`
    ),
    check(
      "sms_provider_deletions_source_valid",
      sql`${table.source} IN ('client_deleted', 'salon_deleted', 'test_data_deleted', 'retention_12m')`
    ),
    check(
      "sms_provider_deletions_confirmed_after_request",
      sql`${table.confirmedAt} IS NULL OR ${table.requestedAt} IS NOT NULL`
    ),
  ]
);

// Waiting list - clients waiting for available slots
export const waitingList = pgTable(
  "waiting_list",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    preferredEmployeeId: uuid("preferred_employee_id").references(() => employees.id, { onDelete: "set null" }),
    preferredDate: timestamp("preferred_date"),
    notifiedAt: timestamp("notified_at"),
    accepted: boolean("accepted"),
    // Offered slot details (filled when notification is sent)
    offeredStartTime: timestamp("offered_start_time"),
    offeredEndTime: timestamp("offered_end_time"),
    offeredEmployeeId: uuid("offered_employee_id").references(() => employees.id, { onDelete: "set null" }),
    // Link to the client's existing appointment that would be moved
    existingAppointmentId: uuid("existing_appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    // Acceptance token for secure accept/decline links
    acceptToken: text("accept_token"),
    // Źródło wpisu: 'client_portal' (klient sam), 'staff' (salon na prośbę klienta),
    // 'legacy' (wpisy sprzed rozróżnienia źródła).
    source: text("source").notNull().default("legacy"),
    // Moment potwierdzenia prośby klienta — wymagany dla każdego źródła poza 'legacy'.
    clientRequestConfirmedAt: timestamp("client_request_confirmed_at"),
    // Konto, które dodało wpis; po usunięciu konta wpis zostaje bez autora.
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("waiting_list_salon_id_idx").on(table.salonId),
    index("waiting_list_client_id_idx").on(table.clientId),
    index("waiting_list_service_id_idx").on(table.serviceId),
    index("waiting_list_created_by_user_id_idx").on(table.createdByUserId),
    check(
      "waiting_list_source_valid",
      sql`${table.source} IN ('client_portal', 'staff', 'legacy')`
    ),
    check(
      "waiting_list_client_request_confirmed",
      sql`${table.source} = 'legacy' OR ${table.clientRequestConfirmedAt} IS NOT NULL`
    ),
  ]
);

// Product categories - organize products by type
export const productCategories = pgTable(
  "product_categories",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    sortOrder: integer("sort_order").default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("product_categories_salon_id_idx").on(table.salonId),
  ]
);

// Products - inventory management
export const products = pgTable(
  "products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    category: text("category"),
    quantity: numeric("quantity", { precision: 10, scale: 2 }).default("0"),
    minQuantity: numeric("min_quantity", { precision: 10, scale: 2 }),
    unit: text("unit"), // e.g., 'ml', 'g', 'pcs'
    pricePerUnit: numeric("price_per_unit", { precision: 10, scale: 2 }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("products_salon_id_idx").on(table.salonId),
    index("products_category_idx").on(table.category),
  ]
);

// Product usage - track product usage per appointment
export const productUsage = pgTable(
  "product_usage",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    quantity: numeric("quantity", { precision: 10, scale: 2 }).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("product_usage_product_id_idx").on(table.productId),
    index("product_usage_appointment_id_idx").on(table.appointmentId),
  ]
);

// Service products - link products to services for automatic stock deduction on completion
export const serviceProducts = pgTable(
  "service_products",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    defaultQuantity: numeric("default_quantity", { precision: 10, scale: 2 }).notNull().default("1"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("service_products_service_id_idx").on(table.serviceId),
    index("service_products_product_id_idx").on(table.productId),
  ]
);

// Promotions - discounts and special offers
export const promotions = pgTable(
  "promotions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull(), // 'percentage', 'fixed', 'package'
    value: numeric("value", { precision: 10, scale: 2 }).notNull(),
    startDate: timestamp("start_date"),
    endDate: timestamp("end_date"),
    conditionsJson: jsonb("conditions_json").default({}),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("promotions_salon_id_idx").on(table.salonId),
    index("promotions_is_active_idx").on(table.isActive),
  ]
);

// Promo codes - discount codes for clients
export const promoCodes = pgTable(
  "promo_codes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    promotionId: uuid("promotion_id").references(() => promotions.id, { onDelete: "cascade" }),
    usageLimit: integer("usage_limit"),
    usedCount: integer("used_count").default(0),
    expiresAt: timestamp("expires_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("promo_codes_salon_id_idx").on(table.salonId),
    index("promo_codes_code_idx").on(table.code),
    index("promo_codes_promotion_id_idx").on(table.promotionId),
  ]
);

// Loyalty points - client loyalty program
export const loyaltyPoints = pgTable(
  "loyalty_points",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    points: integer("points").default(0).notNull(),
    lastUpdated: timestamp("last_updated").defaultNow().notNull(),
  },
  (table) => [
    index("loyalty_points_client_id_idx").on(table.clientId),
    index("loyalty_points_salon_id_idx").on(table.salonId),
  ]
);

// Loyalty transactions - history of points earned/spent
export const loyaltyTransactions = pgTable(
  "loyalty_transactions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    loyaltyId: uuid("loyalty_id")
      .notNull()
      .references(() => loyaltyPoints.id, { onDelete: "cascade" }),
    pointsChange: integer("points_change").notNull(),
    reason: text("reason"),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("loyalty_transactions_loyalty_id_idx").on(table.loyaltyId),
    index("loyalty_transactions_appointment_id_idx").on(table.appointmentId),
  ]
);

// Invoices - billing documents
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    invoiceNumber: text("invoice_number").notNull(),
    type: text("type").notNull(), // 'paragon', 'faktura'
    companyName: text("company_name"),
    companyNip: text("company_nip"),
    clientName: text("client_name"),
    clientAddress: text("client_address"),
    description: text("description"),
    paymentMethod: text("payment_method"),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    vatRate: numeric("vat_rate", { precision: 5, scale: 2 }),
    vatAmount: numeric("vat_amount", { precision: 10, scale: 2 }),
    netAmount: numeric("net_amount", { precision: 10, scale: 2 }),
    invoiceDataJson: jsonb("invoice_data_json"),
    issuedAt: timestamp("issued_at").defaultNow().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    emailSentAt: timestamp("email_sent_at"),
    emailSentTo: text("email_sent_to"),
  },
  (table) => [
    index("invoices_salon_id_idx").on(table.salonId),
    index("invoices_appointment_id_idx").on(table.appointmentId),
    index("invoices_client_id_idx").on(table.clientId),
    index("invoices_invoice_number_idx").on(table.invoiceNumber),
  ]
);

// Employee commissions - track employee earnings
export const employeeCommissions = pgTable(
  "employee_commissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    percentage: numeric("percentage", { precision: 5, scale: 2 }),
    paidAt: timestamp("paid_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("employee_commissions_employee_id_idx").on(table.employeeId),
    index("employee_commissions_appointment_id_idx").on(table.appointmentId),
  ]
);

// AI conversations - chat history with AI assistant
export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    channel: text("channel").notNull(), // 'voice', 'chat', 'sms'
    transcript: text("transcript"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("ai_conversations_salon_id_idx").on(table.salonId),
    index("ai_conversations_client_id_idx").on(table.clientId),
  ]
);

// AI Generated Media - tracks AI-generated images, videos, etc.
export const aiGeneratedMedia = pgTable(
  "ai_generated_media",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // 'image', 'video', 'banner'
    sourceUrl: text("source_url"), // Input image/video URL (if applicable)
    resultUrl: text("result_url"), // Generated output URL
    provider: text("provider").notNull(), // 'google_imagen', 'google_veo', 'sharp'
    prompt: text("prompt"),
    status: text("status").default("pending").notNull(), // 'pending', 'processing', 'completed', 'failed'
    taskId: text("task_id"), // External provider task ID (for async operations like Veo)
    metadata: jsonb("metadata").default({}), // Style, size, duration, resolution, etc.
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("ai_generated_media_salon_id_idx").on(table.salonId),
    index("ai_generated_media_status_idx").on(table.status),
    index("ai_generated_media_task_id_idx").on(table.taskId),
  ]
);

// Newsletters - email campaigns
export const newsletters = pgTable(
  "newsletters",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    content: text("content").notNull(),
    sentAt: timestamp("sent_at"),
    recipientsCount: integer("recipients_count").default(0),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("newsletters_salon_id_idx").on(table.salonId),
  ]
);

// Marketing consents - GDPR compliance
export const marketingConsents = pgTable(
  "marketing_consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    consentType: text("consent_type").notNull(), // 'email', 'sms', 'phone'
    grantedAt: timestamp("granted_at").defaultNow().notNull(),
    revokedAt: timestamp("revoked_at"),
  },
  (table) => [
    index("marketing_consents_client_id_idx").on(table.clientId),
    index("marketing_consents_salon_id_idx").on(table.salonId),
  ]
);

/**
 * Rejestr zgód klienta z pochodzeniem (migracja 0025): cel, kanał, źródło,
 * konto zapisującego, wersja treści, czas udzielenia i wycofania, token
 * wypisania. Wzór: zgoda na dane o zdrowiu w `clients` — czas i konto nadaje
 * wyłącznie serwer.
 *
 * Dowód zgody:
 * - wiersz po zapisie się nie zmienia poza kolumnami wycofania
 *   (`withdrawn_at`, `withdrawn_source`, `withdrawn_by`) i potwierdzenia
 *   (`confirmed_at`, `confirmed_via`), każda para ustawiana jeden raz, oraz
 *   unieważnienia tokenu potwierdzenia (`confirm_token` na NULL); rola
 *   aplikacji ma SELECT, INSERT i UPDATE tylko tych kolumn, bez DELETE, a
 *   wyzwalacze z migracji 0025 pilnują niezmienności dla każdej roli;
 * - zgoda aktywna = potwierdzona (`confirmed_at`) i niewycofana. Zgoda gościa
 *   z rezerwacji czeka na potwierdzenie właściciela numeru (wyłącznie link
 *   z SMS-a wysłanego systemowo) najwyżej 30 dni; personel i konto ze zweryfikowanym
 *   e-mailem zapisują zgodę od razu potwierdzoną (`confirmed_at = granted_at`);
 * - ponowna zgoda po wycofaniu = nowy wiersz (indeks unikalny tylko na
 *   aktywnych potwierdzonych);
 * - `recorded_by` i `withdrawn_by` bez FK: dowód przetrwa usunięcie konta;
 * - `client_id` ON DELETE SET NULL: usunięcie karty zostawia wiersz bez
 *   wskazania osoby; aktywnej zgody bez karty być nie może (CHECK), więc
 *   anonimizacja wycofuje zgody przed usunięciem karty.
 *
 * Token wypisania leży w bazie jawnie (nie skrót): wiadomość o okienku wysłana
 * później musi mieć ten sam link. Token daje wyłącznie wycofanie zgody.
 * Token potwierdzenia (tylko wiersz niepotwierdzony) idzie wyłącznie SMS-em na
 * numer zgody i daje wyłącznie potwierdzenie tego wiersza; w bazie leży tylko
 * jego skrót SHA-256 (`src/lib/consents/confirm-token.ts`).
 * Dostęp: `src/lib/consents/registry.ts` (forSalon) i wyjście systemowe
 * `resolveConsentUnsubscribeToken` (sam odczyt salonu po tokenie).
 */
const consentList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(", "));
export const clientConsents = pgTable(
  "client_consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    purpose: text("purpose").notNull(),
    channel: text("channel"),
    source: text("source").notNull(),
    recordedBy: text("recorded_by"),
    contentVersion: text("content_version").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
    withdrawnAt: timestamp("withdrawn_at", { withTimezone: true }),
    withdrawnSource: text("withdrawn_source"),
    withdrawnBy: text("withdrawn_by"),
    unsubscribeToken: text("unsubscribe_token").notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    confirmedVia: text("confirmed_via"),
    confirmToken: text("confirm_token"),
    // Wizyta, przy której rezerwacji zapisano zgodę; bez FK — dowód nie znika z wizytą.
    appointmentId: uuid("appointment_id"),
    // Skrót (SHA-256, base64url) znormalizowanego kontaktu z chwili zgody: E.164 dla SMS,
    // e-mail małymi literami (src/lib/consents/contact.ts, migracja 0027). Niezmienny jak reszta
    // dowodu; wymagany przy zapisie zgody z kanałem (wyzwalacz); NULL dla celu bez kanału
    // i dla wierszy sprzed 0027. Usunięcie karty zeruje go razem z client_id.
    contactHash: text("contact_hash"),
    // Zgoda na jedno zdjęcie wizyty: id zdjęcia i skrót SHA-256 (hex) jego bajtów z chwili zgody.
    // Bez FK: dowód zostaje po usunięciu zdjęcia (wycofanie usuwa zdjęcie, ślad zostaje tutaj).
    visitPhotoId: uuid("visit_photo_id"),
    photoHash: text("photo_hash"),
    // `udzielona` albo `odmowa` (odmowa tylko dla zgód na zdjęcie; nigdy nie jest aktywną zgodą).
    decision: text("decision").default("udzielona").notNull(),
    // Zgoda na zdjęcie z linku (0040): konto personelu, które wydało link i oświadczyło, że adres
    // na karcie podała klientka, oraz czas oświadczenia — kopia z wiersza zdjęcia przy decyzji.
    // Bez FK (jak recorded_by): dowód zostaje po usunięciu konta. Niezmienne.
    linkIssuedBy: text("link_issued_by"),
    linkAttestedAt: timestamp("link_attested_at", { withTimezone: true }),
    // Numer wersji treści tego oświadczenia (0041) — kopia z wiersza zdjęcia przy decyzji; wyzwalacz
    // sprawdza zgodność z wierszem zdjęcia. Niezmienny.
    linkStatementVersion: text("link_statement_version"),
  },
  (table) => [
    uniqueIndex("client_consents_unsubscribe_token_uq").on(table.unsubscribeToken),
    // Jedna aktywna potwierdzona zgoda na klienta, cel, kanał i kontakt; zapis drugiej to
    // brak zmiany (ON CONFLICT DO NOTHING). Cel bez kanału liczy się jako kanał '', wiersz bez
    // skrótu kontaktu jako kontakt ''. Zgoda na nowy numer po zmianie numeru na karcie to nowy
    // wiersz obok starej (ta dotyczy starego numeru i nie uprawnia do wysyłki na nowy).
    // Niepotwierdzonych może być kilka (każda rezerwacja ma własny link).
    uniqueIndex("client_consents_active_uq")
      .on(
        table.salonId,
        table.clientId,
        table.purpose,
        sql`coalesce(${table.channel}, '')`,
        sql`coalesce(${table.contactHash}, '')`
      )
      .where(sql`${table.withdrawnAt} IS NULL AND ${table.confirmedAt} IS NOT NULL AND ${table.visitPhotoId} IS NULL`),
    // Zgoda na zdjęcie: jedna niewycofana decyzja na zdjęcie i zakres (link jest jednorazowy).
    uniqueIndex("client_consents_photo_decision_uq")
      .on(table.visitPhotoId, table.purpose)
      .where(sql`${table.withdrawnAt} IS NULL AND ${table.visitPhotoId} IS NOT NULL`),
    uniqueIndex("client_consents_confirm_token_uq").on(table.confirmToken),
    index("client_consents_client_idx").on(table.clientId),
    index("client_consents_appointment_idx")
      .on(table.appointmentId)
      .where(sql`${table.appointmentId} IS NOT NULL`),
    check("client_consents_purpose_valid", sql`${table.purpose} IN (${consentList(ALL_CONSENT_PURPOSES)})`),
    check(
      "client_consents_channel_valid",
      sql`${table.channel} IS NULL OR ${table.channel} IN (${consentList(CLIENT_CONSENT_CHANNELS)})`
    ),
    check(
      "client_consents_channel_by_purpose",
      // Wyjątek (0040): decyzja klienta z linku zdjęcia ma kanał e-mail i skrót adresu odbiorcy
      // (dowód, na jaki adres poszedł link — art. 7 ust. 1 RODO). Tylko ten cel i tylko e-mail.
      sql`((${table.purpose} IN (${consentList(CLIENT_CONSENT_PURPOSES_WITH_CHANNEL)})) = (${table.channel} IS NOT NULL)) OR (${table.purpose} IN (${consentList(PHOTO_CONSENT_PURPOSES)}) AND ${table.source} = 'link_zdjecia' AND ${table.channel} = 'email')`
    ),
    check("client_consents_source_valid", sql`${table.source} IN (${consentList(CLIENT_CONSENT_SOURCES)})`),
    // Konto zapisującego wtedy i tylko wtedy, gdy zapisał personel.
    check(
      "client_consents_recorded_by_staff",
      sql`(${table.source} = 'personel') = (${table.recordedBy} IS NOT NULL AND length(${table.recordedBy}) > 0)`
    ),
    check(
      "client_consents_content_version_format",
      sql`length(${table.contentVersion}) <= 64 AND ${table.contentVersion} ~ '^[a-z0-9_-]+\\.[a-z0-9_-]+\\.v[0-9]+$'`
    ),
    check("client_consents_token_format", sql`${table.unsubscribeToken} ~ '^[A-Za-z0-9_-]{43}$'`),
    check(
      "client_consents_withdrawal_pair",
      sql`(${table.withdrawnAt} IS NULL) = (${table.withdrawnSource} IS NULL)`
    ),
    check(
      "client_consents_withdrawn_source_valid",
      sql`${table.withdrawnSource} IS NULL OR ${table.withdrawnSource} IN (${consentList(CLIENT_CONSENT_WITHDRAWAL_SOURCES)})`
    ),
    // Konto wycofującego wtedy i tylko wtedy, gdy wycofał personel.
    check(
      "client_consents_withdrawn_by_staff",
      sql`(${table.withdrawnBy} IS NULL AND ${table.withdrawnSource} IS DISTINCT FROM 'personel') OR (${table.withdrawnSource} = 'personel' AND ${table.withdrawnBy} IS NOT NULL AND length(${table.withdrawnBy}) > 0)`
    ),
    check(
      "client_consents_withdrawn_after_granted",
      sql`${table.withdrawnAt} IS NULL OR ${table.withdrawnAt} >= ${table.grantedAt}`
    ),
    // Aktywna zgoda zawsze wskazuje kartę klienta.
    check("client_consents_active_has_client", sql`${table.clientId} IS NOT NULL OR ${table.withdrawnAt} IS NOT NULL`),
    check(
      "client_consents_confirmed_via_valid",
      sql`${table.confirmedVia} IS NULL OR ${table.confirmedVia} IN (${consentList(CLIENT_CONSENT_CONFIRMATION_VIAS)})`
    ),
    // Potwierdzona przy zapisie (personel, konto ze zweryfikowanym e-mailem):
    // confirmed_at = granted_at bez confirmed_via; potwierdzona później: z confirmed_via.
    check(
      "client_consents_confirmation_shape",
      sql`(${table.confirmedAt} IS NULL AND ${table.confirmedVia} IS NULL) OR (${table.confirmedVia} IS NULL AND ${table.confirmedAt} = ${table.grantedAt}) OR (${table.confirmedVia} IS NOT NULL AND ${table.confirmedAt} >= ${table.grantedAt})`
    ),
    // Zgoda zapisana przez personel jest potwierdzona przy zapisie (odpowiedzialność salonu).
    check(
      "client_consents_staff_confirmed",
      sql`${table.source} <> 'personel' OR ${table.confirmedAt} = ${table.grantedAt}`
    ),
    check(
      "client_consents_confirm_token_format",
      sql`${table.confirmToken} IS NULL OR ${table.confirmToken} ~ '^[A-Za-z0-9_-]{43}$'`
    ),
    check(
      "client_consents_contact_hash_format",
      sql`${table.contactHash} IS NULL OR ${table.contactHash} ~ '^[A-Za-z0-9_-]{43}$'`
    ),
    // Skrót kontaktu tylko przy zgodzie z kanałem i tylko póki jest karta (po usunięciu karty
    // wiersz nie wskazuje osoby).
    check(
      "client_consents_contact_hash_scope",
      sql`${table.contactHash} IS NULL OR (${table.channel} IS NOT NULL AND ${table.clientId} IS NOT NULL)`
    ),
    check("client_consents_decision_valid", sql`${table.decision} IN (${consentList(CLIENT_CONSENT_DECISIONS)})`),
    // Cel zdjęcia wtedy i tylko wtedy, gdy wiersz wskazuje zdjęcie i skrót jego bajtów.
    check(
      "client_consents_photo_shape",
      sql`(${table.purpose} IN (${consentList(PHOTO_CONSENT_PURPOSES)})) = (${table.visitPhotoId} IS NOT NULL) AND (${table.visitPhotoId} IS NULL) = (${table.photoHash} IS NULL) AND (${table.photoHash} IS NULL OR ${table.photoHash} ~ '^[0-9a-f]{64}$')`
    ),
    check(
      "client_consents_refusal_photo_only",
      sql`${table.decision} = 'udzielona' OR ${table.purpose} IN (${consentList(PHOTO_CONSENT_PURPOSES)})`
    ),
    // Zgody na zdjęcie udziela wyłącznie klient linkiem (`link_zdjecia`); personel zapisuje tylko odmowę.
    // Link zdjęcia nie zapisuje innych celów.
    check(
      "client_consents_photo_source",
      sql`(${table.purpose} NOT IN (${consentList(PHOTO_CONSENT_PURPOSES)}) AND ${table.source} <> 'link_zdjecia') OR (${table.purpose} IN (${consentList(PHOTO_CONSENT_PURPOSES)}) AND (${table.source} = 'link_zdjecia' OR (${table.source} = 'personel' AND ${table.decision} = 'odmowa')))`
    ),
    // Konto wydającego link i czas oświadczenia (0040): parą i tylko przy decyzji z linku zdjęcia.
    check(
      "client_consents_link_issuer_pair",
      sql`(${table.linkIssuedBy} IS NULL) = (${table.linkAttestedAt} IS NULL) AND (${table.linkIssuedBy} IS NULL OR length(${table.linkIssuedBy}) > 0)`
    ),
    check("client_consents_link_issuer_scope", sql`${table.linkIssuedBy} IS NULL OR ${table.source} = 'link_zdjecia'`),
    // 0041: wersja oświadczenia tylko obok konta wydającego link, kształt numeru wersji.
    check(
      "client_consents_link_statement_version",
      sql`${table.linkStatementVersion} IS NULL OR (${table.linkIssuedBy} IS NOT NULL AND ${table.linkStatementVersion} ~ '^[a-z0-9_.]{1,64}$')`
    ),
    check(
      "client_consents_photo_withdrawal_source",
      sql`${table.withdrawnSource} IS DISTINCT FROM 'link_zdjecia' OR ${table.purpose} IN (${consentList(PHOTO_CONSENT_PURPOSES)})`
    ),
    // Decyzja o zdjęciu zapada przy zapisie (bez osobnego potwierdzenia).
    check(
      "client_consents_photo_confirmed",
      sql`${table.purpose} NOT IN (${consentList(PHOTO_CONSENT_PURPOSES)}) OR (${table.confirmedAt} IS NOT NULL AND ${table.confirmedAt} = ${table.grantedAt})`
    ),
  ]
);

/**
 * Ślad wysyłki powiadomień o okienkach (migracja 0044): jeden wiersz = jedna
 * wiadomość do jednej klientki o jednym wolnym terminie. Odpowiada na pytania
 * kto (konto personelu), kiedy, jaka treść (numer wersji szablonu, termin,
 * usługa) i na podstawie której zgody (`consent_id`, bez FK — dowód zostaje,
 * jak `client_consents.appointment_id`). Ten sam wiersz liczy limit częstotliwości:
 * najwyżej 1 na dobę salonu (`salon_day`, indeks unikalny) i 2 w tygodniu
 * kalendarzowym (`src/lib/slot-notifications/send.ts`).
 *
 * Wiersz powstaje PRZED wysyłką: nieudana wysyłka też zużywa limit (raczej
 * mniej wiadomości niż więcej). Wynik wysyłki jest w `notifications`
 * (`sendEmail`). Rola aplikacji: tylko SELECT i INSERT; wiersze usuwa kaskada
 * z salonu albo procedury usuwania salonu i danych testowych. Usunięcie karty
 * zeruje `client_id` (akcja klucza obcego), więc wiersz przestaje wskazywać osobę.
 */
export const slotOfferSends = pgTable(
  "slot_offer_sends",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    consentId: uuid("consent_id").notNull(),
    channel: text("channel").notNull(),
    slotStart: timestamp("slot_start", { withTimezone: true }).notNull(),
    serviceId: uuid("service_id"),
    // Doba salonu (YYYY-MM-DD, strefa salonu) chwili wysyłki: klucz limitu dobowego.
    salonDay: text("salon_day").notNull(),
    sentBy: text("sent_by").notNull(),
    templateVersion: text("template_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("slot_offer_sends_client_day_uq").on(table.salonId, table.clientId, table.salonDay),
    index("slot_offer_sends_client_idx").on(table.clientId),
    check("slot_offer_sends_channel_valid", sql`${table.channel} IN (${consentList(CLIENT_CONSENT_CHANNELS)})`),
    check("slot_offer_sends_salon_day_format", sql`${table.salonDay} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`),
    check("slot_offer_sends_sent_by_nonempty", sql`length(${table.sentBy}) BETWEEN 1 AND 255`),
    check(
      "slot_offer_sends_template_version_format",
      sql`length(${table.templateVersion}) <= 64 AND ${table.templateVersion} ~ '^[a-z0-9_-]+\\.[a-z0-9_-]+\\.v[0-9]+$'`
    ),
  ]
);

/**
 * Źródło rejestracji salonu (migracja 0026): parametry z adresu wejścia
 * (`ref`, `utm_*`, `code`) i kod wpisany ręcznie na ekranie zakładania
 * salonu. Jeden wiersz na salon, tylko dopisywanie; brak źródła = brak wiersza.
 * Każda wartość przechodzi ten sam filtr co w `src/lib/registration-params.ts`.
 * Retencja: razem z salonem (kaskada).
 */
const sourceValueValid = (column: unknown) =>
  sql`${column} IS NULL OR (length(${column}) BETWEEN 1 AND 64 AND ${column} ~ '^[A-Za-z0-9._-]+$')`;
export const salonSignupSources = pgTable(
  "salon_signup_sources",
  {
    salonId: uuid("salon_id")
      .primaryKey()
      .references(() => salons.id, { onDelete: "cascade" }),
    ref: text("ref"),
    utmSource: text("utm_source"),
    utmMedium: text("utm_medium"),
    utmCampaign: text("utm_campaign"),
    code: text("code"),
    codeEnteredManually: boolean("code_entered_manually").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    check("salon_signup_sources_ref_valid", sourceValueValid(table.ref)),
    check("salon_signup_sources_utm_source_valid", sourceValueValid(table.utmSource)),
    check("salon_signup_sources_utm_medium_valid", sourceValueValid(table.utmMedium)),
    check("salon_signup_sources_utm_campaign_valid", sourceValueValid(table.utmCampaign)),
    check("salon_signup_sources_code_valid", sourceValueValid(table.code)),
    check(
      "salon_signup_sources_not_empty",
      sql`${table.ref} IS NOT NULL OR ${table.utmSource} IS NOT NULL OR ${table.utmMedium} IS NOT NULL OR ${table.utmCampaign} IS NOT NULL OR ${table.code} IS NOT NULL`
    ),
  ]
);

/**
 * Zgoda właściciela salonu na e-maile marketingowe MyHelper (migracja 0026).
 * Administratorem jest MyHelper, nie salon — dlatego osobna tabela, nie
 * `client_consents` (zgody klientów salonu, administrator: salon). Bez FK na
 * salon i konto: dowód zgody przetrwa salon, usunięcie konta ustawia
 * `revoked_at`. Treść wersji: `src/lib/onboarding/owner-marketing-consent.ts`.
 * Retencja: do wycofania; potem 3 lata od końca roku wycofania.
 */
export const OWNER_MARKETING_CONSENT_SOURCES = ["create_salon"] as const;
export const ownerMarketingConsents = pgTable(
  "owner_marketing_consents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id").notNull(),
    userId: text("user_id").notNull(),
    consentTextVersion: text("consent_text_version").notNull(),
    source: text("source").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).defaultNow().notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    // Jedna aktywna zgoda na konto; powtórny zapis to ON CONFLICT DO NOTHING.
    uniqueIndex("owner_marketing_consents_active_user_uq")
      .on(table.userId)
      .where(sql`${table.revokedAt} IS NULL`),
    index("owner_marketing_consents_salon_granted_idx").on(table.salonId, table.grantedAt),
    check("owner_marketing_consents_user_nonempty", sql`length(${table.userId}) > 0`),
    check("owner_marketing_consents_version_valid", sql`length(${table.consentTextVersion}) BETWEEN 1 AND 64`),
    check("owner_marketing_consents_source_valid", sql`${table.source} IN ('create_salon')`),
    check(
      "owner_marketing_consents_revoked_after_granted",
      sql`${table.revokedAt} IS NULL OR ${table.revokedAt} >= ${table.grantedAt}`
    ),
  ]
);

/**
 * Zdarzenia pomiaru kreatora zakładania salonu (migracja 0026). Bez danych
 * osobowych: nazwa zdarzenia, krok i zamknięta lista kluczy `props` (Zod w
 * `src/lib/onboarding/events.ts`). Retencja 24 miesiące od `created_at`
 * (wcześniej razem z salonem).
 */
export const onboardingEvents = pgTable(
  "onboarding_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    step: text("step"),
    props: jsonb("props").default({}).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("onboarding_events_salon_created_idx").on(table.salonId, table.createdAt),
    index("onboarding_events_name_created_idx").on(table.name, table.createdAt),
    uniqueIndex("onboarding_events_once_per_salon_uq")
      .on(table.salonId, table.name)
      .where(sql`${table.name} IN (${consentList(ONCE_PER_SALON_ONBOARDING_EVENTS)})`),
    check("onboarding_events_name_valid", sql`${table.name} IN (${consentList(ONBOARDING_EVENT_NAMES)})`),
    check(
      "onboarding_events_step_valid",
      sql`${table.step} IS NULL OR ${table.step} IN (${consentList(ONBOARDING_EVENT_STEPS)})`
    ),
    check(
      "onboarding_events_props_shape",
      sql`jsonb_typeof(${table.props}) = 'object' AND pg_column_size(${table.props}) <= 512`
    ),
  ]
);

/**
 * Bony podarunkowe salonu (migracja 0030, PR bony 1a: model danych bez sprzedaży).
 *
 * Stroną sprzedaży bonu jest salon, MyHelper prowadzi tylko rejestr (ocena prawna, sekcja 3.2
 * dokumentu „Społeczność — prawo”). Kwoty w groszach (integer); cena bonu brutto wpisywana przez
 * salon (07.12, migracja 0035) + stawka VAT; netto i VAT z brutto liczy `src/lib/vouchers/money.ts`.
 *
 * `voucher_definitions` — oferta bonów salonu (co salon sprzedaje): bon na kwotę albo na usługę,
 * cena brutto, stawka VAT, ważność w miesiącach (co najmniej 12, warunek prawny), aktywna.
 * Definicji się nie usuwa (wyłączenie = is_active false): rola aplikacji bez DELETE.
 * `service_id` tylko przy bonie na usługę; usunięcie usługi zeruje pole (definicja zostaje
 * jako wpis historii, a panel pokazuje ją jako bez usługi).
 *
 * `vouchers` — sprzedany (zamówiony) bon. Kod bonu NIGDY jawnie: tylko skrót SHA-256
 * (`code_hash`, base64url, 43 znaki; `src/lib/vouchers/code.ts`). Przy bonie zapisane są
 * stawka VAT i rodzaj bonu pod VAT z chwili sprzedaży (`vat_rate`, `vat_kind`), kwota netto,
 * wartość początkowa i saldo brutto (CHECK 0 <= saldo <= wartość początkowa), dane kupującej,
 * imię obdarowanej, dedykacja, stan i znaczniki czasu (zamówienie, oznaczenie wpłaty z autorem,
 * ważność). Rola aplikacji: SELECT, INSERT i UPDATE tylko kolumn stanu, salda, oznaczenia wpłaty
 * i ważności, a od 0031 także danych kupującej i obdarowanej (poprawka i anonimizacja) oraz
 * rodzaju pod VAT (korekta tylko ze zdarzeniem w `voucher_events`); bez DELETE. Przejścia stanów,
 * jednorazowe oznaczenie wpłaty i ważność tylko na później pilnuje wyzwalacz `vouchers_guard`.
 *
 * `voucher_redemptions` — wykorzystania bonu (bon, wizyta opcjonalnie, kwota, kto, kiedy).
 * Tylko do dopisywania (SELECT, INSERT). Klucz obcy (voucher_id, salon_id) → vouchers (id, salon_id):
 * wykorzystanie zawsze w salonie bonu. W 1a tylko schemat, bez logiki.
 *
 * RLS salonu (tenant_isolation), uprawnienia roli aplikacji i komentarze tabel są w migracji 0030
 * (Drizzle ich nie wyraża). Retencja: razem z salonem (ON DELETE CASCADE + procedura usuwania
 * salonu, `scripts/delete-one-salon-sql.ts`). Dozwolone wartości kolumn tekstowych (rodzaj, stawka,
 * rodzaj pod VAT, stan) i granice liczb: `src/lib/vouchers/constants.ts` (te same co w CHECK-ach).
 */
export const voucherDefinitions = pgTable(
  "voucher_definitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    // Cena brutto (dla kupującej) w groszach; do 0035 kolumna net_amount_gr z ceną netto.
    grossAmountGr: integer("gross_amount_gr").notNull(),
    vatRate: text("vat_rate").notNull(),
    validityMonths: integer("validity_months").notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    // Cel złożonego klucza obcego (definition_id, salon_id) z vouchers (migracja 0031).
    unique("voucher_definitions_id_salon_uq").on(table.id, table.salonId),
    index("voucher_definitions_salon_idx").on(table.salonId),
    index("voucher_definitions_service_idx").on(table.serviceId).where(sql`${table.serviceId} IS NOT NULL`),
    check("voucher_definitions_kind_valid", sql`${table.kind} IN ('amount', 'service')`),
    // Usługa tylko przy bonie na usługę (przy bonie na usługę może zniknąć z usunięciem usługi).
    check("voucher_definitions_service_by_kind", sql`${table.kind} = 'service' OR ${table.serviceId} IS NULL`),
    check("voucher_definitions_name_length", sql`length(${table.name}) BETWEEN 1 AND 80`),
    // Od 1 grosza do 100 000 zł brutto.
    check("voucher_definitions_gross_amount_range", sql`${table.grossAmountGr} BETWEEN 1 AND 10000000`),
    check("voucher_definitions_vat_rate_valid", sql`${table.vatRate} IN ('23', '8', '5', '0', 'zw')`),
    // Co najmniej 12 miesięcy (warunek prawny), najwyżej 5 lat.
    check("voucher_definitions_validity_range", sql`${table.validityMonths} BETWEEN 12 AND 60`),
    check("voucher_definitions_created_by_nonempty", sql`length(${table.createdBy}) > 0`),
  ]
);

export const vouchers = pgTable(
  "vouchers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    // Klucz obcy (definition_id, salon_id) niżej: definicja zawsze z salonu bonu.
    definitionId: uuid("definition_id"),
    kind: text("kind").notNull(),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    // Nazwa bonu z chwili sprzedaży (na PDF i w rejestrze), niezależna od późniejszej edycji definicji.
    title: text("title").notNull(),
    codeHash: text("code_hash").notNull(),
    vatKind: text("vat_kind").notNull(),
    vatRate: text("vat_rate").notNull(),
    netValueGr: integer("net_value_gr").notNull(),
    initialValueGr: integer("initial_value_gr").notNull(),
    balanceGr: integer("balance_gr").notNull(),
    buyerName: text("buyer_name").notNull(),
    buyerEmail: text("buyer_email").notNull(),
    recipientName: text("recipient_name"),
    dedication: text("dedication"),
    status: text("status").default("pending_payment").notNull(),
    orderedAt: timestamp("ordered_at", { withTimezone: true }).defaultNow().notNull(),
    paymentMarkedAt: timestamp("payment_marked_at", { withTimezone: true }),
    paymentMarkedBy: text("payment_marked_by"),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    // Ważność z definicji z chwili sprzedaży (12..60 miesięcy), liczona od oznaczenia wpłaty
    // (migracja 0031); późniejsza edycja albo usunięcie definicji jej nie zmienia.
    validityMonths: integer("validity_months").notNull(),
  },
  (table) => [
    // Złożony klucz obcy (migracja 0031): definicja innego salonu → 23503. W migracji
    // ON DELETE SET NULL (definition_id) z listą kolumn (PG 15+): usunięcie definicji zeruje
    // tylko definition_id, salon_id zostaje. Drizzle nie wyraża listy kolumn akcji.
    foreignKey({
      name: "vouchers_definition_salon_fk",
      columns: [table.definitionId, table.salonId],
      foreignColumns: [voucherDefinitions.id, voucherDefinitions.salonId],
    }).onDelete("set null"),
    uniqueIndex("vouchers_code_hash_uq").on(table.codeHash),
    // Cel klucza obcego (voucher_id, salon_id) z voucher_redemptions.
    unique("vouchers_id_salon_uq").on(table.id, table.salonId),
    index("vouchers_salon_status_idx").on(table.salonId, table.status),
    index("vouchers_salon_ordered_idx").on(table.salonId, table.orderedAt),
    index("vouchers_definition_idx").on(table.definitionId).where(sql`${table.definitionId} IS NOT NULL`),
    index("vouchers_service_idx").on(table.serviceId).where(sql`${table.serviceId} IS NOT NULL`),
    check("vouchers_kind_valid", sql`${table.kind} IN ('amount', 'service')`),
    check("vouchers_service_by_kind", sql`${table.kind} = 'service' OR ${table.serviceId} IS NULL`),
    check("vouchers_title_length", sql`length(${table.title}) BETWEEN 1 AND 80`),
    check("vouchers_validity_range", sql`${table.validityMonths} BETWEEN 12 AND 60`),
    // Skrót SHA-256 w base64url (43 znaki), jak skróty tokenów w client_consents.
    check("vouchers_code_hash_format", sql`${table.codeHash} ~ '^[A-Za-z0-9_-]{43}$'`),
    check("vouchers_vat_kind_valid", sql`${table.vatKind} IN ('single_purpose', 'multi_purpose')`),
    check("vouchers_vat_rate_valid", sql`${table.vatRate} IN ('23', '8', '5', '0', 'zw')`),
    check("vouchers_net_value_range", sql`${table.netValueGr} BETWEEN 1 AND 10000000`),
    check("vouchers_initial_value_range", sql`${table.initialValueGr} >= ${table.netValueGr} AND ${table.initialValueGr} <= 20000000`),
    // Saldo nigdy ujemne i nigdy większe niż wartość początkowa.
    check("vouchers_balance_range", sql`${table.balanceGr} >= 0 AND ${table.balanceGr} <= ${table.initialValueGr}`),
    check("vouchers_buyer_name_length", sql`length(${table.buyerName}) BETWEEN 1 AND 120`),
    check("vouchers_buyer_email_length", sql`length(${table.buyerEmail}) BETWEEN 3 AND 254`),
    // Obdarowana: tylko imię (ocena prawna, dane obdarowanej).
    check("vouchers_recipient_name_length", sql`${table.recipientName} IS NULL OR length(${table.recipientName}) BETWEEN 1 AND 60`),
    check("vouchers_dedication_length", sql`${table.dedication} IS NULL OR length(${table.dedication}) BETWEEN 1 AND 300`),
    check(
      "vouchers_status_valid",
      sql`${table.status} IN ('pending_payment', 'active', 'used', 'expired', 'cancelled')`
    ),
    // Oznaczenie wpłaty: czas i konto wyłącznie razem; konto niepuste.
    check(
      "vouchers_payment_mark_pair",
      sql`(${table.paymentMarkedAt} IS NULL) = (${table.paymentMarkedBy} IS NULL) AND (${table.paymentMarkedBy} IS NULL OR length(${table.paymentMarkedBy}) > 0)`
    ),
    // Bon trafia do kupującej dopiero po oznaczeniu wpłaty: aktywny, wykorzystany i przeterminowany
    // mają oznaczenie i datę ważności.
    check(
      "vouchers_paid_states",
      sql`${table.status} NOT IN ('active', 'used', 'expired') OR (${table.paymentMarkedAt} IS NOT NULL AND ${table.validUntil} IS NOT NULL)`
    ),
    check(
      "vouchers_valid_until_after_payment",
      sql`${table.validUntil} IS NULL OR ${table.paymentMarkedAt} IS NULL OR ${table.validUntil} > ${table.paymentMarkedAt}`
    ),
  ]
);

export const voucherRedemptions = pgTable(
  "voucher_redemptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    voucherId: uuid("voucher_id").notNull(),
    // Klucz obcy (appointment_id, salon_id) niżej: wizyta zawsze z salonu wykorzystania.
    appointmentId: uuid("appointment_id"),
    amountGr: integer("amount_gr").notNull(),
    redeemedBy: text("redeemed_by").notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "voucher_redemptions_voucher_salon_fk",
      columns: [table.voucherId, table.salonId],
      foreignColumns: [vouchers.id, vouchers.salonId],
    }).onDelete("cascade"),
    // Złożony klucz obcy (migracja 0031): wizyta innego salonu → 23503. W migracji
    // ON DELETE SET NULL (appointment_id): wykorzystanie zostaje w historii bonu bez wizyty.
    foreignKey({
      name: "voucher_redemptions_appointment_salon_fk",
      columns: [table.appointmentId, table.salonId],
      foreignColumns: [appointments.id, appointments.salonId],
    }).onDelete("set null"),
    index("voucher_redemptions_voucher_idx").on(table.voucherId),
    index("voucher_redemptions_salon_redeemed_idx").on(table.salonId, table.redeemedAt),
    index("voucher_redemptions_appointment_idx").on(table.appointmentId).where(sql`${table.appointmentId} IS NOT NULL`),
    check("voucher_redemptions_amount_range", sql`${table.amountGr} BETWEEN 1 AND 20000000`),
    check("voucher_redemptions_redeemed_by_nonempty", sql`length(${table.redeemedBy}) > 0`),
  ]
);

/**
 * `voucher_events` — ślad audytowy bonu (migracja 0031): rodzaj zdarzenia, poprzednia i nowa
 * wartość (stan, data ważności albo rodzaj pod VAT; nigdy dane kupującej), kto (personel z id
 * konta, kupująca z formularza albo system) i kiedy (`created_at` = czas transakcji, wymusza
 * wyzwalacz). Tylko do dopisywania: rola aplikacji SELECT, INSERT; UPDATE i DELETE odrzuca też
 * wyzwalacz `voucher_events_guard` (poza kaskadą z salonu i procedurami usuwania). Zdarzenie
 * zapisuje ta sama transakcja co zmianę bonu (`src/lib/server/vouchers.ts`).
 */
export const voucherEvents = pgTable(
  "voucher_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    voucherId: uuid("voucher_id").notNull(),
    kind: text("kind").notNull(),
    previousValue: text("previous_value"),
    newValue: text("new_value"),
    actorKind: text("actor_kind").notNull(),
    actorUserId: text("actor_user_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "voucher_events_voucher_salon_fk",
      columns: [table.voucherId, table.salonId],
      foreignColumns: [vouchers.id, vouchers.salonId],
    }).onDelete("cascade"),
    index("voucher_events_voucher_created_idx").on(table.voucherId, table.createdAt),
    index("voucher_events_salon_created_idx").on(table.salonId, table.createdAt),
    check(
      "voucher_events_kind_valid",
      sql`${table.kind} IN ('issued', 'payment_marked', 'validity_extended', 'vat_kind_corrected', 'cancelled', 'code_reissued', 'code_sent', 'redeemed')`
    ),
    check("voucher_events_actor_kind_valid", sql`${table.actorKind} IN ('staff', 'buyer', 'system')`),
    // Konto tylko przy personelu i zawsze przy personelu.
    check(
      "voucher_events_actor_user",
      sql`(${table.actorKind} = 'staff') = (${table.actorUserId} IS NOT NULL AND length(${table.actorUserId}) > 0)`
    ),
    check(
      "voucher_events_values_length",
      sql`(${table.previousValue} IS NULL OR length(${table.previousValue}) BETWEEN 1 AND 64) AND (${table.newValue} IS NULL OR length(${table.newValue}) BETWEEN 1 AND 64)`
    ),
    // Kształt wartości dla każdego rodzaju zdarzenia (opis w nagłówkach migracji 0031, 0033 i 0034).
    check(
      "voucher_events_shape",
      sql`(${table.kind} = 'issued' AND ${table.previousValue} IS NULL AND ${table.newValue} = 'pending_payment')
        OR (${table.kind} = 'payment_marked' AND ${table.actorKind} = 'staff' AND ${table.previousValue} = 'pending_payment' AND ${table.newValue} IS NOT NULL)
        OR (${table.kind} = 'validity_extended' AND ${table.actorKind} = 'staff' AND ${table.previousValue} IS NOT NULL AND ${table.newValue} IS NOT NULL)
        OR (${table.kind} = 'vat_kind_corrected' AND ${table.actorKind} = 'staff' AND ${table.previousValue} IN ('single_purpose', 'multi_purpose') AND ${table.newValue} IN ('single_purpose', 'multi_purpose') AND ${table.previousValue} <> ${table.newValue})
        OR (${table.kind} = 'cancelled' AND ${table.previousValue} IN ('pending_payment', 'active') AND ${table.newValue} = 'cancelled')
        OR (${table.kind} = 'code_reissued' AND ${table.actorKind} = 'staff' AND ${table.previousValue} IS NULL AND ${table.newValue} IS NULL)
        OR (${table.kind} = 'code_sent' AND ${table.previousValue} IS NULL AND ${table.newValue} IS NULL)
        OR (${table.kind} = 'redeemed' AND ${table.actorKind} = 'staff' AND CASE WHEN ${table.previousValue} ~ '^[0-9]{1,9}$' AND ${table.newValue} ~ '^[0-9]{1,9}$' THEN ${table.newValue}::integer < ${table.previousValue}::integer ELSE false END)`
    ),
  ]
);

// Favorite salons - client's favorite salons
export const favoriteSalons = pgTable(
  "favorite_salons",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    clientUserId: text("client_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("favorite_salons_client_user_id_idx").on(table.clientUserId),
    index("favorite_salons_salon_id_idx").on(table.salonId),
  ]
);

// Subscription plans - pricing plans (Basic, Pro)
export const subscriptionPlans = pgTable(
  "subscription_plans",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(), // 'basic', 'pro'
    priceMonthly: numeric("price_monthly", { precision: 10, scale: 2 }).notNull(),
    stripePriceId: text("stripe_price_id"),
    featuresJson: jsonb("features_json").default([]),
    isActive: boolean("is_active").default(true).notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("subscription_plans_slug_idx").on(table.slug),
  ]
);

// Salon subscriptions - active subscriptions for salons
export const salonSubscriptions = pgTable(
  "salon_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: "restrict" }),
    stripeSubscriptionId: text("stripe_subscription_id"),
    stripeCustomerId: text("stripe_customer_id"),
    status: text("status").default("active").notNull(), // 'active', 'past_due', 'canceled', 'trialing'
    trialEndsAt: timestamp("trial_ends_at"),
    currentPeriodStart: timestamp("current_period_start"),
    currentPeriodEnd: timestamp("current_period_end"),
    canceledAt: timestamp("canceled_at"),
    scheduledPlanId: uuid("scheduled_plan_id"), // Plan to switch to at period end (for downgrades)
    scheduledChangeAt: timestamp("scheduled_change_at"), // When the scheduled plan change takes effect
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // Pilotaż salonu (POST /api/admin/salon-pilot): koniec pilotażu; null = bez
    // pilotażu. Działa tylko na wierszu trialing (resolveSalonAccess).
    pilotEndsAt: timestamp("pilot_ends_at"),
    // Ślad ostatniego włączenia: kiedy, kto (id konta administratora, bez
    // e-maila) i dzień, w którym salon zaakceptował warunki pilotażu e-mailem
    // (admin włącza pilotaż dopiero po akceptacji). Wyłączenie ich nie czyści.
    pilotSetAt: timestamp("pilot_set_at"),
    pilotSetBy: text("pilot_set_by").references(() => user.id, { onDelete: "set null" }),
    pilotAcceptedOn: date("pilot_accepted_on", { mode: "string" }),
  },
  (table) => [
    index("salon_subscriptions_salon_id_idx").on(table.salonId),
    index("salon_subscriptions_plan_id_idx").on(table.planId),
    index("salon_subscriptions_status_idx").on(table.status),
    // Co najwyzej jeden biezacy wiersz (trialing/active) na salon (T3b).
    // Historia (canceled, past_due) moze miec wiele wierszy.
    uniqueIndex("salon_subscriptions_salon_current_uq")
      .on(table.salonId)
      .where(sql`${table.status} in ('trialing', 'active')`),
    // Pilotaż tylko z datą włączenia i akceptacji salonu. Bez pilot_set_by:
    // FK z ON DELETE SET NULL (usunięcie konta administratora) nie może łamać CHECK-u.
    check(
      "salon_subscriptions_pilot_audit",
      sql`${table.pilotEndsAt} IS NULL OR (${table.pilotSetAt} IS NOT NULL AND ${table.pilotAcceptedOn} IS NOT NULL)`
    ),
  ]
);

// Subscription payments - payment history
export const subscriptionPayments = pgTable(
  "subscription_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subscriptionId: uuid("subscription_id")
      .notNull()
      .references(() => salonSubscriptions.id, { onDelete: "cascade" }),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    currency: text("currency").default("PLN").notNull(),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    status: text("status").notNull(), // 'succeeded', 'pending', 'failed'
    paidAt: timestamp("paid_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("subscription_payments_subscription_id_idx").on(table.subscriptionId),
    index("subscription_payments_salon_id_idx").on(table.salonId),
    index("subscription_payments_status_idx").on(table.status),
    // Stripe dostarcza webhooki at-least-once — UNIQUE deduplikuje retry (NULL-e nie koliduja):
    // invoice.payment_failed: ON CONFLICT DO NOTHING; invoice.paid: ON CONFLICT DO UPDATE
    // tylko failed → succeeded (succeeded nigdy nie wraca do failed)
    uniqueIndex("subscription_payments_stripe_pi_uq").on(table.stripePaymentIntentId),
  ]
);

// Deposit payments - track deposit payments for appointments
export const depositPayments = pgTable(
  "deposit_payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    currency: text("currency").default("PLN").notNull(),
    paymentMethod: text("payment_method").notNull(), // 'stripe', 'blik'
    blikPhoneNumber: text("blik_phone_number"), // Phone number for Blik P2P payments
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    stripeRefundId: text("stripe_refund_id"), // Stripe refund ID when refund is processed
    status: text("status").default("pending").notNull(), // 'pending', 'succeeded', 'failed', 'refunded'
    paidAt: timestamp("paid_at"),
    refundedAt: timestamp("refunded_at"), // When refund was processed
    refundReason: text("refund_reason"), // Why the refund was issued
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("deposit_payments_appointment_id_idx").on(table.appointmentId),
    index("deposit_payments_salon_id_idx").on(table.salonId),
    index("deposit_payments_status_idx").on(table.status),
  ]
);

// Fiscal receipts - track printed fiscal receipts for appointments
export const fiscalReceipts = pgTable(
  "fiscal_receipts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    appointmentId: uuid("appointment_id")
      .notNull()
      .references(() => appointments.id, { onDelete: "cascade" }),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    receiptNumber: text("receipt_number").notNull(), // Sequential receipt number
    nip: text("nip"), // Tax ID printed on receipt
    clientName: text("client_name"),
    employeeName: text("employee_name"),
    serviceName: text("service_name"),
    servicePrice: numeric("service_price", { precision: 10, scale: 2 }).notNull(),
    materialsCost: numeric("materials_cost", { precision: 10, scale: 2 }).default("0"),
    totalAmount: numeric("total_amount", { precision: 10, scale: 2 }).notNull(),
    vatRate: numeric("vat_rate", { precision: 5, scale: 2 }).default("23"), // Default 23% VAT for Poland
    vatAmount: numeric("vat_amount", { precision: 10, scale: 2 }),
    netAmount: numeric("net_amount", { precision: 10, scale: 2 }),
    paymentMethod: text("payment_method").default("cash"), // cash, card, transfer
    printerModel: text("printer_model"),
    printedAt: timestamp("printed_at").defaultNow().notNull(),
    printStatus: text("print_status").default("sent").notNull(), // sent, confirmed, error
    receiptDataJson: jsonb("receipt_data_json"), // Full receipt content for reprinting
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("fiscal_receipts_appointment_id_idx").on(table.appointmentId),
    index("fiscal_receipts_salon_id_idx").on(table.salonId),
    index("fiscal_receipts_receipt_number_idx").on(table.receiptNumber),
  ]
);

// Push notification subscriptions
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(), // Public key for encryption
    auth: text("auth").notNull(), // Auth secret for encryption
    userAgent: text("user_agent"), // Browser user agent for identification
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("push_subscriptions_user_id_idx").on(table.userId),
    index("push_subscriptions_endpoint_idx").on(table.endpoint),
  ]
);

// Scheduled posts - content publication scheduling
export const scheduledPosts = pgTable(
  "scheduled_posts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    salonId: uuid("salon_id")
      .notNull()
      .references(() => salons.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(), // 'instagram', 'facebook', 'tiktok'
    postType: text("post_type").notNull(), // 'promotion', 'service_highlight', etc.
    content: text("content").notNull(), // The generated post text
    hashtags: jsonb("hashtags").default([]), // Array of hashtags
    tone: text("tone"), // 'professional', 'casual', etc.
    status: text("status").default("scheduled").notNull(), // 'scheduled', 'published', 'cancelled', 'failed'
    scheduledAt: timestamp("scheduled_at").notNull(), // When the post should be published
    publishedAt: timestamp("published_at"), // When the post was actually published
    cancelledAt: timestamp("cancelled_at"), // When the post was cancelled
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  },
  (table) => [
    index("scheduled_posts_salon_id_idx").on(table.salonId),
    index("scheduled_posts_status_idx").on(table.status),
    index("scheduled_posts_scheduled_at_idx").on(table.scheduledAt),
  ]
);
