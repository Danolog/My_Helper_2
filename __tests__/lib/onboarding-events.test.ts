/**
 * Zdarzenia pomiaru kreatora (`src/lib/onboarding/events.ts`, spec 7.3):
 * zamknięta lista nazw i kluczy `props`, brak `salonId` i danych osobowych;
 * zamiana na wiersz tabeli. Rejestr treści zgody marketingowej (7.2, 1.7).
 * Wysyłka z przeglądarki (`track-event.ts`): bez wpływu na interfejs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ONBOARDING_EVENT_NAMES, SERVER_ONLY_ONBOARDING_EVENTS } from "@/lib/onboarding/event-constants";
import { onboardingEventRow, onboardingEventSchema } from "@/lib/onboarding/events";
import {
  OWNER_MARKETING_CONSENT_CURRENT_VERSION,
  OWNER_MARKETING_CONSENT_TEXTS,
  OWNER_MARKETING_CONSENT_V1,
  isKnownOwnerMarketingConsentVersion,
  ownerMarketingConsentText,
} from "@/lib/onboarding/owner-marketing-consent";

const mutationFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api-client", () => ({ mutationFetch }));

afterEach(() => {
  mutationFetch.mockReset();
});

describe("onboardingEventSchema — przyjmuje", () => {
  it.each([
    [{ name: "wizard_started", props: { entry: "po_zalozeniu" } }],
    [{ name: "wizard_step_completed", step: "godziny" }],
    [{ name: "wizard_step_completed", step: "uslugi", props: { method: "lista", count: 4 } }],
    [{ name: "wizard_step_skipped", step: "godziny" }],
    [{ name: "wizard_exited", step: "uslugi" }],
    [{ name: "wizard_resumed" }],
    [{ name: "wizard_resumed", step: "uslugi" }],
    [{ name: "wizard_completed", props: { schedule_set: false } }],
    [{ name: "wizard_completed", props: { schedule_set: true, services: 3 } }],
    [{ name: "link_copied" }],
    [{ name: "link_shared" }],
    [{ name: "qr_downloaded" }],
    [{ name: "help_requested", step: "salon" }],
  ])("%j", (event) => {
    expect(onboardingEventSchema.safeParse(event).success).toBe(true);
  });
});

describe("onboardingEventSchema — odrzuca", () => {
  it.each([
    ["salonId w treści", { name: "link_copied", salonId: "11111111-1111-4111-8111-111111111111" }],
    ["nieznana nazwa", { name: "page_view" }],
    ["salon_created (tylko serwer)", { name: "salon_created", props: { has_source: false } }],
    ["first_online_booking (tylko serwer)", { name: "first_online_booking" }],
    ["klucz props spoza listy", { name: "wizard_started", props: { entry: "reczne", email: "a@b.pl" } }],
    ["wartość entry spoza listy", { name: "wizard_started", props: { entry: "google" } }],
    ["props przy zdarzeniu bez props", { name: "link_copied", props: { url: "https://x" } }],
    ["krok spoza listy", { name: "wizard_exited", step: "zdjecie" }],
    ["brak kroku", { name: "wizard_step_skipped" }],
    ["metoda „zdjęcie” (wycięta)", { name: "wizard_step_completed", step: "uslugi", props: { method: "zdjecie" } }],
    ["liczba ujemna", { name: "wizard_completed", props: { schedule_set: true, services: -1 } }],
    ["liczba ułamkowa", { name: "wizard_completed", props: { schedule_set: true, services: 1.5 } }],
    ["liczba ponad limit", { name: "wizard_completed", props: { schedule_set: true, services: 501 } }],
    ["imię w props", { name: "wizard_completed", props: { schedule_set: true, name: "Anna" } }],
    ["nie obiekt", "link_copied"],
  ])("%s", (_n, event) => {
    expect(onboardingEventSchema.safeParse(event).success).toBe(false);
  });

  it("każda nazwa z listy klienta jest w liście bazy; zdarzenia serwera nie przechodzą", () => {
    for (const name of ONBOARDING_EVENT_NAMES) {
      const serverOnly = (SERVER_ONLY_ONBOARDING_EVENTS as readonly string[]).includes(name);
      if (serverOnly) expect(onboardingEventSchema.safeParse({ name }).success).toBe(false);
    }
  });
});

describe("metoda kroku „uslugi”", () => {
  it.each(["lista", "recznie", "cennik"])("„%s” przechodzi (props w jsonb, bez CHECK na wartość)", (method) => {
    expect(
      onboardingEventSchema.safeParse({ name: "wizard_step_completed", step: "uslugi", props: { method, count: 3 } }).success
    ).toBe(true);
  });

  it("nieznana metoda jest odrzucana", () => {
    expect(
      onboardingEventSchema.safeParse({ name: "wizard_step_completed", step: "uslugi", props: { method: "zdjecie", count: 1 } })
        .success
    ).toBe(false);
  });
});

describe("onboardingEventRow", () => {
  it("krok i props → wiersz; brak kroku → null; brak props → {}", () => {
    expect(onboardingEventRow({ name: "wizard_step_completed", step: "uslugi", props: { method: "recznie", count: 2 } })).toEqual({
      name: "wizard_step_completed",
      step: "uslugi",
      props: { method: "recznie", count: 2 },
    });
    expect(onboardingEventRow({ name: "link_copied" })).toEqual({ name: "link_copied", step: null, props: {} });
    expect(onboardingEventRow({ name: "wizard_resumed" })).toEqual({ name: "wizard_resumed", step: null, props: {} });
  });
});

describe("rejestr treści zgody marketingowej (1.7)", () => {
  it("wersja bieżąca = v1, treść dosłownie z decyzji właściciela", () => {
    expect(OWNER_MARKETING_CONSENT_CURRENT_VERSION).toBe(OWNER_MARKETING_CONSENT_V1);
    expect(ownerMarketingConsentText(OWNER_MARKETING_CONSENT_V1)).toBe(
      "Chcę dostawać od MyHelper e-mailem porady, nowości i oferty dotyczące MyHelper. Zgodę mogę wycofać w każdej chwili."
    );
  });

  it("zdanie o wycofaniu w każdej wersji (RODO art. 7 ust. 3)", () => {
    for (const text of Object.values(OWNER_MARKETING_CONSENT_TEXTS)) {
      expect(text).toContain("Zgodę mogę wycofać w każdej chwili.");
    }
  });

  it("numer wersji ≤ 64 znaki (CHECK w bazie)", () => {
    for (const version of Object.keys(OWNER_MARKETING_CONSENT_TEXTS)) expect(version.length).toBeLessThanOrEqual(64);
  });

  it.each([["wlasciciel.marketing.v2"], ["toString"], ["__proto__"], [""], [1]])("nieznana wersja %j → nie z rejestru", (version) => {
    expect(isKnownOwnerMarketingConsentVersion(version)).toBe(false);
  });
});

describe("trackOnboardingEvent", () => {
  it("POST na trasę zdarzeń, keepalive, treść = zdarzenie", async () => {
    mutationFetch.mockResolvedValue(new Response(null, { status: 204 }));
    const { trackOnboardingEvent, ONBOARDING_EVENTS_PATH } = await import("@/lib/onboarding/track-event");

    trackOnboardingEvent({ name: "link_copied" });

    expect(mutationFetch).toHaveBeenCalledWith(
      ONBOARDING_EVENTS_PATH,
      expect.objectContaining({ method: "POST", keepalive: true, body: JSON.stringify({ name: "link_copied" }) })
    );
  });

  it("błąd sieci (odrzucona obietnica) i błąd synchroniczny nie wychodzą poza funkcję", async () => {
    const { trackOnboardingEvent } = await import("@/lib/onboarding/track-event");
    mutationFetch.mockRejectedValueOnce(new Error("offline"));
    expect(() => trackOnboardingEvent({ name: "qr_downloaded" })).not.toThrow();
    mutationFetch.mockImplementationOnce(() => {
      throw new Error("sync");
    });
    expect(() => trackOnboardingEvent({ name: "qr_downloaded" })).not.toThrow();
    await Promise.resolve();
  });
});
