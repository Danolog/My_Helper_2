/**
 * Treść SMS do wysłania z telefonu salonu (src/lib/salon-phone-sms.ts) i link
 * `sms:`: jeden segment GSM-7 przy najdłuższych danych, tylko imię, termin,
 * nazwa salonu i link z naszej domeny (bez usługi, pracownika i marketingu),
 * termin na zegarze Warszawy, bezpieczne kodowanie treści w linku.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPhoneCancelledSms,
  buildPhoneConfirmationSms,
  buildPhoneReminderSms,
  buildPhoneRescheduledSms,
  buildSmsHref,
  PHONE_SMS_MAX_LENGTH,
  type PhoneSmsParams,
  salonLinkForSms,
} from "@/lib/salon-phone-sms";
import * as sms from "@/lib/sms";
import * as smsText from "@/lib/sms-text";

// `@/lib/sms` (regresja re-eksportów) ładuje bramę repozytorium i bazę;
// vi.mock jest wynoszone nad importy.
vi.mock("@/lib/db", () => ({ db: {} }));

/** Adres fikcyjny o długości adresu produkcyjnego (25 znaków). */
const APP_ORIGIN = "https://app.salon-test.pl";
/** Bardzo długi adres aplikacji: sam link nie mieści się z terminem. */
const LONG_APP_ORIGIN = `https://${"a".repeat(60)}.example.pl`;

const GSM7_BASIC =
  "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const nonGsm7 = (s: string) => [...s].filter((c) => !GSM7_BASIC.includes(c));

const BUILDERS = {
  buildPhoneReminderSms,
  buildPhoneConfirmationSms,
  buildPhoneCancelledSms,
  buildPhoneRescheduledSms,
} as const;
const BUILDER_ENTRIES = Object.entries(BUILDERS);

/** Najdłuższe dane: imię 30 znaków (z ogonkami), salon 40, slug 50. */
const MAX_NAME = "Żaneta-Aleksandra Wiśniewska x";
const MAX_SALON = "Studio Urody i Zdrowia Przyjaciele Ewy A";
const MAX_SLUG = "a".repeat(50);

/** Wizyta 3.12.2026 14:30 w Warszawie (CET, UTC+1). */
const WINTER_VISIT = new Date("2026-12-03T13:30:00Z");

const typical: PhoneSmsParams = {
  clientName: "Anna",
  salonName: "Salon Ewa",
  salonSlug: "salon-ewa",
  startTime: WINTER_VISIT,
};

/** Każdy dzień roku o 23:59 czasu warszawskiego (najdłuższe nazwy dni i miesięcy). */
function everyDayOf2028(): Date[] {
  const days: Date[] = [];
  for (let t = Date.UTC(2028, 0, 1, 22, 59); t < Date.UTC(2029, 0, 1); t += 86_400_000) {
    days.push(new Date(t));
  }
  return days;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP_ORIGIN);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("szablony: zwykłe dane", () => {
  it("przypomnienie", () => {
    expect(buildPhoneReminderSms(typical)).toBe(
      "Przypomnienie: Anna, wizyta w Salon Ewa: czwartek, 3 grudnia, godz. 14:30. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("potwierdzenie rezerwacji", () => {
    expect(buildPhoneConfirmationSms(typical)).toBe(
      "Potwierdzenie rezerwacji: Anna, wizyta w Salon Ewa: czwartek, 3 grudnia, godz. 14:30. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("odwołanie", () => {
    expect(buildPhoneCancelledSms(typical)).toBe(
      "Odwolanie: Anna, wizyta w Salon Ewa (czwartek, 3 grudnia, godz. 14:30) zostala odwolana. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("przeniesienie: termin z parametru to nowy termin", () => {
    expect(buildPhoneRescheduledSms({ ...typical, startTime: new Date("2026-12-04T09:00:00Z") })).toBe(
      "Zmiana terminu: Anna, wizyta w Salon Ewa - nowy termin: piatek, 4 grudnia, godz. 10:00. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });
});

describe("długość: jeden segment GSM-7 przy najdłuższych danych", () => {
  const days = everyDayOf2028();

  it.each(BUILDER_ENTRIES)("%s: ≤ 160 znaków każdego dnia roku, także przy bardzo długim adresie aplikacji", (_, build) => {
    for (const origin of [APP_ORIGIN, LONG_APP_ORIGIN]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
      for (const startTime of days) {
        const text = build({ clientName: MAX_NAME, salonName: MAX_SALON, salonSlug: MAX_SLUG, startTime });
        expect(text.length, text).toBeLessThanOrEqual(PHONE_SMS_MAX_LENGTH);
        expect(nonGsm7(text), text).toEqual([]);
      }
    }
  });

  it.each(BUILDER_ENTRIES)("%s: bez polskich znaków i znaków spoza GSM-7 (emoji, nowa linia)", (_, build) => {
    const text = build({
      clientName: "Łucja",
      salonName: "Gabinet Źródło 💇‍♀️\nUrody",
      salonSlug: "zrodlo",
      startTime: new Date("2026-08-15T10:00:00Z"),
    });
    expect(nonGsm7(text), text).toEqual([]);
    expect(text).toContain("Lucja, ");
    expect(text).toContain(" w Gabinet Zrodlo Urody");
  });

  it("za długa całość: najpierw odpada imię, nazwa salonu zostaje w całości", () => {
    const text = buildPhoneReminderSms({
      clientName: MAX_NAME,
      salonName: MAX_SALON,
      salonSlug: "salon-ewa",
      startTime: new Date("2028-10-30T22:59:00Z"),
    });
    expect(text).toBe(
      "Przypomnienie: wizyta w Studio Urody i Zdrowia Przyjaciele Ewy A: poniedzialek, 30 pazdziernika, godz. 23:59. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("dalej za długa: nazwa salonu skrócona do wolnego miejsca z „...”", () => {
    const text = buildPhoneConfirmationSms({
      clientName: MAX_NAME,
      salonName: MAX_SALON,
      salonSlug: "salon-ewa",
      startTime: new Date("2028-10-30T22:59:00Z"),
    });
    expect(text.length).toBe(PHONE_SMS_MAX_LENGTH);
    expect(text).toBe(
      "Potwierdzenie rezerwacji: wizyta w Studio Urody i Zdrowia Przyj...: poniedzialek, 30 pazdziernika, godz. 23:59. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("link nie mieści się nawet z samym terminem: treść bez linku, z imieniem i salonem", () => {
    const text = buildPhoneConfirmationSms({
      clientName: MAX_NAME,
      salonName: MAX_SALON,
      salonSlug: MAX_SLUG,
      startTime: new Date("2028-10-30T22:59:00Z"),
    });
    expect(text).toBe(
      "Potwierdzenie rezerwacji: Zaneta-Aleksandra Wisniewska x, wizyta w Studio Urody i Zdrowia Przyjaciele Ewy A: poniedzialek, 30 pazdziernika, godz. 23:59."
    );
  });
});

describe("minimalizacja treści", () => {
  it.each(BUILDER_ENTRIES)("%s: nie przyjmuje i nie wypisuje usługi ani pracownika", (_, build) => {
    // Pola spoza PhoneSmsParams (np. przekazany cały obiekt wizyty) nie trafiają do treści.
    const visit = {
      ...typical,
      serviceName: "Botoks czolo",
      employeeName: "Magdalena Nowak",
      clientLastName: "Kowalska",
    };
    const text = build(visit);
    expect(text).not.toMatch(/Botoks|Magdalena|Nowak|Kowalska/);
  });

  it.each(BUILDER_ENTRIES)("%s: bez wezwania do kolejnej rezerwacji i treści marketingowych", (_, build) => {
    const text = build(typical);
    expect(text).not.toMatch(/zarezerwuj|kolejn|promocj|rabat|zniżk|znizk|%/i);
  });

  it.each(BUILDER_ENTRIES)("%s: jedyny adres w treści to strona salonu w naszej domenie", (_, build) => {
    const text = build(typical);
    expect(text.match(/https?:\/\/\S+/g)).toEqual(["https://app.salon-test.pl/s/salon-ewa"]);
  });
});

describe("imię i nazwa salonu: reguły z sms-text", () => {
  it.each([
    ["z cyfrą", "Anna 2"],
    ["z adresem", "www.zlo.pl"],
    ["z protokołem", "Anna https://x.y"],
    ["ponad 30 znaków", "Aleksandra Konstancja Wiśniewska"],
    ["puste", ""],
    ["null", null],
  ])("imię %s → treść bez powitania", (_, clientName) => {
    expect(buildPhoneReminderSms({ ...typical, clientName })).toBe(
      "Przypomnienie: wizyta w Salon Ewa: czwartek, 3 grudnia, godz. 14:30. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it.each([
    ["wyglądająca na adres", "Uroda.com"],
    ["z www", "Salon www.uroda.pl"],
    ["pusta", ""],
    ["null", null],
  ])("nazwa salonu %s → treść bez „w <salon>”", (_, salonName) => {
    expect(buildPhoneCancelledSms({ ...typical, salonName })).toBe(
      "Odwolanie: Anna, wizyta (czwartek, 3 grudnia, godz. 14:30) zostala odwolana. Szczegoly: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("nazwa salonu ponad 40 znaków skrócona jak w sms.ts (37 + „...”)", () => {
    const text = buildPhoneReminderSms({ ...typical, clientName: null, salonName: `Salon ${"x".repeat(50)}` });
    expect(text).toContain(` w Salon ${"x".repeat(31)}...: `);
  });
});

describe("link do salonu", () => {
  it.each([
    ["brak sluga", null],
    ["pusty slug", ""],
    ["slug z wielkimi literami i spacją", "Salon Ewa"],
    ["slug z ukośnikiem", "salon/../admin"],
    ["slug zastrzeżony", "admin"],
    ["slug ponad 50 znaków", "a".repeat(51)],
  ])("%s → treść bez linku", (_, salonSlug) => {
    expect(salonLinkForSms(salonSlug)).toBeNull();
    expect(buildPhoneConfirmationSms({ ...typical, salonSlug })).toBe(
      "Potwierdzenie rezerwacji: Anna, wizyta w Salon Ewa: czwartek, 3 grudnia, godz. 14:30."
    );
  });

  it("adres z NEXT_PUBLIC_APP_URL, ukośnik na końcu adresu usunięty", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", `${APP_ORIGIN}/`);
    expect(salonLinkForSms("salon-ewa")).toBe("https://app.salon-test.pl/s/salon-ewa");
  });

  it("bez NEXT_PUBLIC_APP_URL: domyślny adres jak w env.ts", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(salonLinkForSms("salon-ewa")).toBe("http://localhost:3000/s/salon-ewa");
  });
});

describe("termin na zegarze Warszawy (niezależnie od strefy procesu)", () => {
  it("lato (CEST): 22:30Z → 00:30 następnego dnia", () => {
    expect(buildPhoneReminderSms({ ...typical, startTime: new Date("2026-07-07T22:30:00Z") })).toContain(
      ": sroda, 8 lipca, godz. 00:30."
    );
  });

  it("zima (CET): 31.12 23:30Z → 1 stycznia 00:30", () => {
    expect(buildPhoneReminderSms({ ...typical, startTime: new Date("2026-12-31T23:30:00Z") })).toContain(
      ": piatek, 1 stycznia, godz. 00:30."
    );
  });

  it("dzień zmiany czasu (29.03.2026): 01:30Z → 03:30", () => {
    expect(buildPhoneReminderSms({ ...typical, startTime: new Date("2026-03-29T01:30:00Z") })).toContain(
      ": niedziela, 29 marca, godz. 03:30."
    );
  });
});

describe("buildSmsHref", () => {
  it.each([
    ["512345678", "+48512345678"],
    ["512 345 678", "+48512345678"],
    ["+48 512-345-678", "+48512345678"],
  ])("numer %j → sms:%s?&body=…", (phone, e164) => {
    expect(buildSmsHref(phone, "Test")).toBe(`sms:${e164}?&body=Test`);
  });

  it.each([null, undefined, "", "12345", "+49123456789", "48512345678", "512345678; body=x"])(
    "zły numer %j → null",
    (phone) => {
      expect(buildSmsHref(phone, "Test")).toBeNull();
    }
  );

  it("koduje spację, &, ?, #, % i = — treść nie dodaje pól ani nie ucina linku", () => {
    const body = "a b&body=x?y#z 100%";
    const href = buildSmsHref("512345678", body);
    expect(href).toBe("sms:+48512345678?&body=a%20b%26body%3Dx%3Fy%23z%20100%25");
    expect(href?.slice("sms:+48512345678".length)).not.toContain("+");
    const query = href?.slice(href.indexOf("?") + 1) ?? "";
    expect(query.split("&")).toEqual(["", `body=${encodeURIComponent(body)}`]);
    expect(decodeURIComponent(query.slice("&body=".length))).toBe(body);
  });

  it("treść szablonu z linkiem salonu przechodzi w całości", () => {
    const body = buildPhoneReminderSms(typical);
    const href = buildSmsHref("512345678", body) ?? "";
    expect(decodeURIComponent(href.slice("sms:+48512345678?&body=".length))).toBe(body);
    expect(href).not.toContain(" ");
  });
});

describe("moduły bez zależności serwerowych (do użycia w komponencie klienta)", () => {
  const ALLOWED = new Set(["@/lib/phone", "@/lib/salon-clock", "@/lib/salon-slug", "@/lib/sms-text"]);

  it.each(["src/lib/salon-phone-sms.ts", "src/lib/sms-text.ts"])("%s importuje tylko czyste moduły", (file) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    const imports = [...source.matchAll(/^import[^;]*?from "([^"]+)";/gm)].map((m) => m[1]);
    for (const spec of imports) expect(ALLOWED.has(spec ?? ""), `${file}: ${spec}`).toBe(true);
  });
});

describe("regresja: sms.ts używa reguł z sms-text", () => {
  it("re-eksporty z @/lib/sms to te same funkcje", () => {
    expect(sms.salonNameForSms).toBe(smsText.salonNameForSms);
    expect(sms.looksLikeAddress).toBe(smsText.looksLikeAddress);
  });

  it("sms.ts nie ma już własnych kopii przeniesionych reguł", () => {
    const source = readFileSync(path.join(process.cwd(), "src/lib/sms.ts"), "utf8");
    for (const fn of ["toGsm7Basic", "clientNameForSms", "salonNameForSms", "ownerTextForSms", "looksLikeAddress"]) {
      expect(source, fn).not.toMatch(new RegExp(`function ${fn}\\(`));
    }
    expect(source).not.toMatch(/const GSM7_BASIC/);
  });
});
