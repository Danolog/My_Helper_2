import { z } from "zod";
import { logger } from "@/lib/logger";
import { resolveStorageDriver } from "@/lib/storage";

/**
 * Server-side environment variables schema.
 * These variables are only available on the server.
 */
const serverEnvSchema = z.object({
  // Database
  POSTGRES_URL: z.string().url("Invalid database URL"),

  // Authentication
  BETTER_AUTH_SECRET: z
    .string()
    .min(32, "BETTER_AUTH_SECRET must be at least 32 characters"),

  // OAuth
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  // AI: projekt GCP dla Vertex AI. Opcjonalny — bez niego
  // aplikacja startuje, a funkcje AI odpowiadają AI_UNAVAILABLE (getChatModel()).
  GOOGLE_VERTEX_PROJECT: z.string().optional(),
  // Globalny dzienny sufit wywołań modelu (lib/ai/global-limit). Napis, nie
  // liczba: zła wartość daje domyślną 2000 i nie zatrzymuje startu.
  AI_GLOBAL_DAILY_REQUEST_LIMIT: z.string().optional(),
  // AI w cenie planu (lib/features.isAIInPlanOpen). Tylko dokładnie "on"
  // otwiera AI dla salonów z pełnym dostępem; inna wartość = tylko plan Pro.
  AI_IN_PLAN: z.string().optional(),
  // Kreator zakładania salonu 4.0 (lib/features.isOnboardingWizardOn). Tylko
  // dokładnie "on" włącza; brak = zachowanie panelu sprzed kreatora.
  ONBOARDING_WIZARD: z.string().optional(),
  // Pole zgody właściciela na e-maile MyHelper przy zakładaniu salonu
  // (lib/features.isOwnerMarketingConsentOn). Tylko dokładnie "on" pokazuje
  // pole i zapisuje zgodę; brak = pole ukryte, nic nie zapisujemy.
  OWNER_MARKETING_CONSENT: z.string().optional(),
  // Darmowe narzędzia bez konta (lib/features.isFreeToolsOn). Tylko dokładnie
  // "on" włącza; brak = strony /narzedzia/* odpowiadają 404.
  FREE_TOOLS: z.string().optional(),
  // Narzędzie z AI bez konta (lib/features.isFreeToolAIOn). Tylko dokładnie
  // "on" włącza; brak = strona i trasa odpowiadają 404.
  FREE_TOOL_AI: z.string().optional(),
  // Dzienny limit wywołań narzędzia z AI bez konta (lib/free-tools/ai-limit).
  // Napis, nie liczba: zła wartość daje domyślną 100 i nie zatrzymuje startu.
  FREE_TOOL_AI_DAILY_LIMIT: z.string().optional(),
  // Okienka: grafika wolnego terminu w panelu i pasek „Wolne dziś i jutro”
  // (lib/features.isSlotAnnouncementsOn). Tylko dokładnie "on" włącza; brak =
  // przycisk i pasek niewidoczne, trasy okienek odpowiadają 404.
  SLOT_ANNOUNCEMENTS: z.string().optional(),
  // Powiadomienia o okienkach: e-mail do klientek ze zgodą „okienka”
  // (lib/features.isSlotNotificationsOn). Tylko dokładnie "on" i tylko razem
  // z SLOT_ANNOUNCEMENTS; brak = przycisk niewidoczny, trasa wysyłki 404.
  SLOT_NOTIFICATIONS: z.string().optional(),
  // Rejestr zgód klienta: pole zgody na wiadomości o wolnych terminach przy
  // rezerwacji i sekcja zgód w karcie klienta (lib/features.isConsentRegistryOn).
  // Tylko dokładnie "on" włącza; brak = pole i sekcja niewidoczne, trasy 404.
  CONSENT_REGISTRY: z.string().optional(),
  // SMS o przeniesieniu wizyty (lib/appointment-reschedule-notification).
  // Tylko dokładnie "true" włącza; brak = powiadomienie wyłącznie push.
  RESCHEDULE_SMS_ENABLED: z.string().optional(),
  // SMS o odwołaniu wizyty przez salon (lib/appointment-cancellation-notification).
  // Tylko dokładnie "true" włącza; brak = powiadomienie wyłącznie push.
  CANCELLATION_SMS_ENABLED: z.string().optional(),
  // Link „Twoja wizyta” /w/<token> (lib/visit-link.isVisitLinkEnabled).
  // Tylko dokładnie "true" włącza; brak = zero tokenów, /w/* „link nie działa”,
  // SMS-y z linkiem do strony salonu jak dotąd.
  VISIT_LINK_ENABLED: z.string().optional(),
  VISIT_PHOTOS_ENABLED: z.string().optional(),

  // Storage (sterownik: lib/storage.resolveStorageDriver)
  STORAGE_DRIVER: z.string().optional(),
  GCS_BUCKET: z.string().optional(),
  GCS_PUBLIC_BASE_URL: z.string().optional(),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  // Niesekretny identyfikator store'u Blob (jest w każdym publicznym adresie);
  // pozwala przyjmować stare adresy Blob bez tokenu (C2b, usunięcie w C4)
  BLOB_STORE_ID: z.string().optional(),

  // Stripe (subscriptions + deposits)
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PRICE_BASIC: z.string().optional(),
  STRIPE_PRICE_PRO: z.string().optional(),

  // Email (Resend)
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),

  // Push notifications (VAPID keys)
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),

  // App
  NODE_ENV: z
    .enum(["development", "production", "test"])
    .default("development"),
});

/**
 * Client-side environment variables schema.
 * These variables are exposed to the browser via NEXT_PUBLIC_ prefix.
 */
const clientEnvSchema = z.object({
  NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;
export type ClientEnv = z.infer<typeof clientEnvSchema>;

/**
 * Validates and returns server-side environment variables.
 * Throws an error if validation fails.
 */
export function getServerEnv(): ServerEnv {
  const parsed = serverEnvSchema.safeParse(process.env);

  if (!parsed.success) {
    logger.error("Invalid server environment variables", {
      errors: parsed.error.flatten().fieldErrors,
    });
    throw new Error("Invalid server environment variables");
  }

  return parsed.data;
}

/**
 * Validates and returns client-side environment variables.
 * Throws an error if validation fails.
 */
export function getClientEnv(): ClientEnv {
  const parsed = clientEnvSchema.safeParse({
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
  });

  if (!parsed.success) {
    logger.error("Invalid client environment variables", {
      errors: parsed.error.flatten().fieldErrors,
    });
    throw new Error("Invalid client environment variables");
  }

  return parsed.data;
}

/**
 * Checks if required environment variables are set.
 * Logs warnings for missing optional variables.
 */
export function checkEnv(): void {
  const warnings: string[] = [];

  // Check required variables
  if (!process.env.POSTGRES_URL) {
    throw new Error("POSTGRES_URL is required");
  }

  if (!process.env.BETTER_AUTH_SECRET) {
    throw new Error("BETTER_AUTH_SECRET is required");
  }

  // Check optional variables and warn
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) {
    warnings.push("Google OAuth is not configured. Social login will be disabled.");
  }

  if (!process.env.GOOGLE_VERTEX_PROJECT) {
    warnings.push("GOOGLE_VERTEX_PROJECT is not set. AI features will return AI_UNAVAILABLE.");
  }

  try {
    if (resolveStorageDriver() === "local") {
      warnings.push("Storage driver is local. File uploads go to public/uploads (dev only).");
    }
  } catch (error) {
    warnings.push(`Storage driver is misconfigured: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!process.env.STRIPE_SECRET_KEY) {
    warnings.push("STRIPE_SECRET_KEY is not set. Subscription and payment features will not work.");
  }

  if (!process.env.RESEND_API_KEY) {
    warnings.push(
      "RESEND_API_KEY is not set. Emails (verification, password reset, newsletters, invoices) will only be logged."
    );
  }

  // Log warnings in development
  if (process.env.NODE_ENV === "development" && warnings.length > 0) {
    for (const w of warnings) {
      logger.warn(w);
    }
  }
}
