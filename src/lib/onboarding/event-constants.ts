/**
 * Zdarzenia pomiaru kreatora zakładania salonu (tabela `onboarding_events`).
 * Czyste stałe bez zależności: importuje je schemat bazy (ścieżką względną,
 * drizzle-kit nie zna aliasu "@/"), trasa zdarzeń i klient kreatora.
 *
 * Lista nazw jest zamknięta: CHECK w bazie i schemat Zod trasy biorą ją stąd.
 * Para zdarzeń zdjęcia cennika (`price_photo_read`, `price_photo_accepted`)
 * odpadła razem z drogą „zdjęcie” — nowa nazwa wymaga nowej migracji.
 */

export const ONBOARDING_EVENT_NAMES = [
  "salon_created",
  "wizard_started",
  "wizard_step_completed",
  "wizard_step_skipped",
  "wizard_exited",
  "wizard_resumed",
  "wizard_completed",
  "link_copied",
  "link_shared",
  "qr_downloaded",
  "help_requested",
  "first_online_booking",
] as const;

export type OnboardingEventName = (typeof ONBOARDING_EVENT_NAMES)[number];

/** Zdarzenia zapisywane wyłącznie przez serwer; trasa zdarzeń ich nie przyjmuje. */
export const SERVER_ONLY_ONBOARDING_EVENTS = ["salon_created", "first_online_booking"] as const;

/** Zdarzenia zapisywane najwyżej raz na salon (indeks unikalny częściowy). */
export const ONCE_PER_SALON_ONBOARDING_EVENTS = SERVER_ONLY_ONBOARDING_EVENTS;

/** Kroki kreatora w kolumnie `step`. */
export const ONBOARDING_EVENT_STEPS = ["salon", "godziny", "uslugi"] as const; // polish-diacritics-ignore

export type OnboardingEventStep = (typeof ONBOARDING_EVENT_STEPS)[number];

/** Skąd właściciel wszedł do kreatora (`props.entry` zdarzenia `wizard_started`). */
export const WIZARD_ENTRY_VALUES = ["po_zalozeniu", "przekierowanie", "reczne"] as const;

export type WizardEntry = (typeof WIZARD_ENTRY_VALUES)[number];

/**
 * Droga dodania usług (`props.method` przy kroku „uslugi”); „zdjęcie” poza 4.0.
 * `cennik` — usługi przeniesione z darmowego generatora cennika. Metoda żyje
 * tylko w `props` (jsonb, CHECK bazy sprawdza sam kształt i rozmiar), więc
 * nowa wartość nie wymaga migracji — wystarczy schemat Zod trasy zdarzeń.
 */
export const WIZARD_SERVICES_METHODS = ["lista", "recznie", "cennik"] as const;

export type WizardServicesMethod = (typeof WIZARD_SERVICES_METHODS)[number];

/** Największy rozmiar `props` w bajtach (`pg_column_size`). */
export const ONBOARDING_EVENT_PROPS_MAX_BYTES = 512;
