/**
 * Zdarzenia pomiaru kreatora zakładania salonu (spec kreatora 1.1, 7.3):
 * schemat treści `POST /api/onboarding/events` z zamkniętą listą kluczy
 * `props` dla każdej nazwy.
 *
 * Bez danych osobowych: żadnego e-maila, imienia, telefonu, IP, odcisku
 * przeglądarki, nazwy salonu ani treści pól — tylko nazwa zdarzenia, krok
 * i liczby albo wartości z zamkniętych list. Salon bierze trasa z sesji;
 * `salonId` w treści to 400 (schemat ścisły).
 *
 * `salon_created` i `first_online_booking` zapisuje wyłącznie serwer —
 * trasa ich nie przyjmuje.
 */
import { z } from "zod";
import {
  ONBOARDING_EVENT_STEPS,
  WIZARD_ENTRY_VALUES,
  WIZARD_SERVICES_METHODS,
} from "@/lib/onboarding/event-constants";

export { WIZARD_ENTRY_VALUES, WIZARD_SERVICES_METHODS };
export type { WizardEntry, WizardServicesMethod } from "@/lib/onboarding/event-constants";

const step = z.enum(ONBOARDING_EVENT_STEPS);

/** Górna granica liczników w `props` (więcej usług z kreatora się nie zapisze). */
const COUNT_MAX = 500;
const count = z.number().int().min(0).max(COUNT_MAX);

/** Zdarzenie bez `props` i bez kroku. */
const bare = <N extends string>(name: N) => z.object({ name: z.literal(name) }).strict();

/** Zdarzenie z krokiem i bez `props`. */
const withStep = <N extends string>(name: N) => z.object({ name: z.literal(name), step }).strict();

export const onboardingEventSchema = z.discriminatedUnion("name", [
  z
    .object({
      name: z.literal("wizard_started"),
      props: z.object({ entry: z.enum(WIZARD_ENTRY_VALUES) }).strict(),
    })
    .strict(),
  z
    .object({
      name: z.literal("wizard_step_completed"),
      step,
      props: z
        .object({ method: z.enum(WIZARD_SERVICES_METHODS).optional(), count: count.optional() })
        .strict()
        .optional(),
    })
    .strict(),
  withStep("wizard_step_skipped"),
  withStep("wizard_exited"),
  z
    .object({
      name: z.literal("wizard_resumed"),
      step: step.optional(),
    })
    .strict(),
  z
    .object({
      name: z.literal("wizard_completed"),
      props: z.object({ schedule_set: z.boolean(), services: count.optional() }).strict(),
    })
    .strict(),
  bare("link_copied"),
  bare("link_shared"),
  bare("qr_downloaded"),
  withStep("help_requested"),
]);

export type OnboardingClientEvent = z.infer<typeof onboardingEventSchema>;

/** Wiersz do zapisu (bez salonu — ten dokłada serwer z sesji). */
export interface OnboardingEventRow {
  name: OnboardingClientEvent["name"];
  step: (typeof ONBOARDING_EVENT_STEPS)[number] | null;
  props: Record<string, string | number | boolean>;
}

/** Zdarzenie po walidacji → wiersz tabeli `onboarding_events`. */
export function onboardingEventRow(event: OnboardingClientEvent): OnboardingEventRow {
  const props: Record<string, string | number | boolean> = {};
  if ("props" in event && event.props) {
    for (const [key, value] of Object.entries(event.props)) {
      if (value !== undefined) props[key] = value;
    }
  }
  return { name: event.name, step: "step" in event && event.step ? event.step : null, props };
}
