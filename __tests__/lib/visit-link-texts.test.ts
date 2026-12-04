// @vitest-environment node
/**
 * Link „Twoja wizyta” poza modułem tokenu:
 * - token z adresu `/w/<token>` nie trafia do logu (treść wpisu, błąd
 *   w kontekście, komunikat i stos błędu) — zamiana na `/w/[token]`;
 * - SMS z telefonu salonu: „Twoja wizyta: <link>” w potwierdzeniu,
 *   przypomnieniu i zmianie terminu, ≤ 200 znaków; bez linku albo przy złym
 *   adresie treść identyczna jak przed funkcją (flaga wyłączona = brak linku);
 *   odwołanie przez salon zawsze z linkiem do strony salonu;
 * - ekran po rezerwacji: `toBookingVisitLink` przyjmuje tylko adres /w/<22 znaki>.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redactVisitLinkPaths, toSafeErrorMeta, VISIT_LINK_PATH_REDACTED } from "@/lib/safe-error";
import {
  PHONE_SMS_MAX_LENGTH,
  buildPhoneCancelledSms,
  buildPhoneConfirmationSms,
  buildPhoneReminderSms,
  buildPhoneRescheduledSms,
  visitLinkForSms,
} from "@/lib/salon-phone-sms";
import { toBookingVisitLink } from "@/app/(client)/salons/[id]/book/_types";

const TOKEN = "AbCdEfGhIjKlMnOpQr_-12";
const ORIGIN = "https://app.example.pl";
const LINK = `${ORIGIN}/w/${TOKEN}`;

beforeEach(() => vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("redakcja ścieżki /w/<token>", () => {
  it.each([
    [`GET /w/${TOKEN} 500`, `GET ${VISIT_LINK_PATH_REDACTED} 500`],
    [`fetch ${LINK}?a=1 failed`, `fetch ${ORIGIN}${VISIT_LINK_PATH_REDACTED}?a=1 failed`],
    [`url="${LINK}"`, `url="${ORIGIN}${VISIT_LINK_PATH_REDACTED}"`],
    [`(/w/${TOKEN})`, `(${VISIT_LINK_PATH_REDACTED})`],
    [`/w/${TOKEN}`, VISIT_LINK_PATH_REDACTED],
  ])("%s", (input, expected) => {
    expect(redactVisitLinkPaths(input)).toBe(expected);
  });

  it.each([["/api/w/cancel"], ["/dashboard/w"], ["salon w/ obsługą"], ["/sw/abc"], ["https://app.example.pl/s/salon-ewa"]])(
    "bez zmian: %s",
    (input) => {
      expect(redactVisitLinkPaths(input)).toBe(input);
    }
  );

  it("toSafeErrorMeta(Error): komunikat i stos bez tokenu", () => {
    const err = new Error(`render failed for /w/${TOKEN}`);
    err.stack = `Error: render failed for /w/${TOKEN}\n    at page (${LINK})`;
    const safe = toSafeErrorMeta(err);
    expect(JSON.stringify(safe)).not.toContain(TOKEN);
  });

  it("toSafeErrorMeta: napis z adresem bez tokenu", () => {
    expect(JSON.stringify(toSafeErrorMeta(`x ${LINK}`))).not.toContain(TOKEN);
  });

  it("logger: treść wpisu i błąd w kontekście bez tokenu", async () => {
    const out: string[] = [];
    for (const k of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, k).mockImplementation((...args: unknown[]) => {
        out.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
      });
    }
    const { logger } = await vi.importActual<typeof import("@/lib/logger")>("@/lib/logger");
    logger.error(`[Page] failed /w/${TOKEN}`, { error: new Error(`boom ${LINK}`) });
    logger.warn(`fetch ${LINK}`);
    expect(out.length).toBeGreaterThan(0);
    expect(out.join("\n")).not.toContain(TOKEN);
    expect(out.join("\n")).toContain(VISIT_LINK_PATH_REDACTED);
  });
});

describe("SMS z telefonu salonu — „Twoja wizyta”", () => {
  const base = {
    clientName: "Aleksandra Konstantynopolitańczykiewicz",
    salonName: "Studio Urody i Zdrowia Najpiękniejsza Ty",
    salonSlug: "studio-urody-i-zdrowia-najpiekniejsza-ty-szczecin",
    startTime: new Date("2026-12-10T09:30:00.000Z"),
  };

  it.each([
    ["potwierdzenie", buildPhoneConfirmationSms],
    ["przypomnienie", buildPhoneReminderSms],
    ["zmiana terminu", buildPhoneRescheduledSms],
  ] as const)("%s: link wizyty zamiast strony salonu, ≤ %s znaków", (_n, build) => {
    const text = build({ ...base, visitLink: LINK });
    expect(text).toContain(`Twoja wizyta: ${LINK}`);
    expect(text).not.toContain("/s/");
    expect(text.length).toBeLessThanOrEqual(PHONE_SMS_MAX_LENGTH);
  });

  it.each([
    ["potwierdzenie", buildPhoneConfirmationSms],
    ["przypomnienie", buildPhoneReminderSms],
    ["zmiana terminu", buildPhoneRescheduledSms],
    ["odwołanie", buildPhoneCancelledSms],
  ] as const)("%s: bez linku wizyty (flaga wyłączona) albo z null — treść identyczna jak dziś", (_n, build) => {
    const today = build(base);
    expect(build({ ...base, visitLink: null })).toBe(today);
    expect(today).not.toContain("Twoja wizyta");
  });

  it("odwołanie przez salon: link wizyty ignorowany (strona salonu)", () => {
    const text = buildPhoneCancelledSms({ ...base, visitLink: LINK });
    expect(text).not.toContain(TOKEN);
    expect(text).toBe(buildPhoneCancelledSms(base));
  });

  it.each([
    ["obca domena", `https://evil.example/w/${TOKEN}`],
    ["zły token", `${ORIGIN}/w/krotki`],
    ["token za długi", `${ORIGIN}/w/${TOKEN}x`],
    ["inna ścieżka", `${ORIGIN}/s/${TOKEN}`],
    ["zapytanie", `${LINK}?x=1`],
  ])("zły adres (%s) → treść jak bez linku", (_n, bad) => {
    expect(visitLinkForSms(bad)).toBeNull();
    expect(buildPhoneConfirmationSms({ ...base, visitLink: bad })).toBe(buildPhoneConfirmationSms(base));
  });

  it("adres aplikacji bez https → bez linku wizyty", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.pl");
    expect(visitLinkForSms("http://app.example.pl/w/" + TOKEN)).toBeNull();
  });
});

describe("toBookingVisitLink (ekran po rezerwacji)", () => {
  it.each([
    [{ success: true }, null],
    [null, null],
    ["x", null],
    [{ visitLink: LINK }, { url: LINK }],
    [{ visitLink: null }, { url: null }],
    [{ visitLink: "javascript:alert(1)//w/" + TOKEN }, { url: null }],
    [{ visitLink: `${ORIGIN}/w/krotki` }, { url: null }],
    [{ visitLink: 42 }, { url: null }],
  ] as const)("%j → %j", (json, expected) => {
    expect(toBookingVisitLink(json)).toEqual(expected);
  });
});
