/**
 * Treść SMS do wysłania z telefonu salonu (src/lib/salon-phone-sms.ts) i link
 * `sms:`: najwyżej PHONE_SMS_MAX_LENGTH znaków przy najdłuższych danych,
 * zamknięty alfabet (podstawowa tabela GSM-7 + polskie litery i „”–; emoji,
 * nowe linie i znaki niewidoczne usuwane), tylko imię, termin, nazwa salonu
 * w cudzysłowie i link z naszej domeny podpisany „Strona salonu” (tylko
 * https:// albo http:// na localhost; bez usługi, pracownika i marketingu),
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
  DEFAULT_SMS_MODE,
  parseSmsMode,
  resolveSmsMode,
  PHONE_SMS_MAX_LENGTH,
  type PhoneSmsParams,
  salonLinkForSms,
  SMS_MODES,
} from "@/lib/salon-phone-sms";
import * as sms from "@/lib/sms";
import * as smsText from "@/lib/sms-text";

// `@/lib/sms` (regresja re-eksportów) ładuje bramę repozytorium i bazę;
// vi.mock jest wynoszone nad importy.
vi.mock("@/lib/db", () => ({ db: {} }));

/** Adres fikcyjny o długości adresu produkcyjnego (25 znaków). */
const APP_ORIGIN = "https://app.salon-test.pl";
/**
 * Adres aplikacji dłuższy o 21 znaków: przy najdłuższym terminie i salonie
 * 40 znaków nazwa salonu musi zostać skrócona, żeby link się zmieścił.
 */
const MEDIUM_APP_ORIGIN = `https://app-${"a".repeat(20)}.salon-test.pl`;
/** Bardzo długi adres aplikacji: link ze slugiem 50 znaków nie mieści się nawet z samym terminem. */
const LONG_APP_ORIGIN = `https://${"a".repeat(60)}.example.pl`;

const GSM7_BASIC =
  "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
/** Alfabet SMS z telefonu salonu: GSM-7 + polskie litery, cudzysłowy „” i półpauza. */
const PHONE_SMS_ALPHABET = `${GSM7_BASIC}ąćęłńóśźżĄĆĘŁŃÓŚŹŻ„”–`;
const outsideAlphabet = (s: string) => [...s].filter((c) => !PHONE_SMS_ALPHABET.includes(c));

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
      "Przypomnienie: Anna, wizyta w salonie „Salon Ewa”: czwartek, 3 grudnia, godz. 14:30. Strona salonu: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("potwierdzenie rezerwacji", () => {
    expect(buildPhoneConfirmationSms(typical)).toBe(
      "Potwierdzenie rezerwacji: Anna, wizyta w salonie „Salon Ewa”: czwartek, 3 grudnia, godz. 14:30. Strona salonu: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("odwołanie", () => {
    expect(buildPhoneCancelledSms(typical)).toBe(
      "Odwołanie: Anna, wizyta w salonie „Salon Ewa” (czwartek, 3 grudnia, godz. 14:30) została odwołana. Strona salonu: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("przeniesienie: termin z parametru to nowy termin", () => {
    expect(buildPhoneRescheduledSms({ ...typical, startTime: new Date("2026-12-04T09:00:00Z") })).toBe(
      "Zmiana terminu: Anna, wizyta w salonie „Salon Ewa” – nowy termin: piątek, 4 grudnia, godz. 10:00. Strona salonu: https://app.salon-test.pl/s/salon-ewa"
    );
  });
});

describe("długość: najwyżej PHONE_SMS_MAX_LENGTH znaków przy najdłuższych danych", () => {
  const days = everyDayOf2028();

  it("limit treści to 200 znaków", () => {
    expect(PHONE_SMS_MAX_LENGTH).toBe(200);
  });

  it.each(BUILDER_ENTRIES)("%s: ≤ 200 znaków każdego dnia roku, także przy bardzo długim adresie aplikacji", (_, build) => {
    for (const origin of [APP_ORIGIN, MEDIUM_APP_ORIGIN, LONG_APP_ORIGIN]) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
      for (const startTime of days) {
        const text = build({ clientName: MAX_NAME, salonName: MAX_SALON, salonSlug: MAX_SLUG, startTime });
        expect(text.length, text).toBeLessThanOrEqual(PHONE_SMS_MAX_LENGTH);
        expect(outsideAlphabet(text), text).toEqual([]);
      }
    }
  });

  it.each(BUILDER_ENTRIES)("%s: polskie znaki zostają, emoji i nowa linia znikają", (_, build) => {
    const text = build({
      clientName: "Łucja",
      salonName: "Gabinet Źródło 💇‍♀️\nUrody",
      salonSlug: "zrodlo",
      startTime: new Date("2026-08-15T10:00:00Z"),
    });
    expect(outsideAlphabet(text), text).toEqual([]);
    expect(text).toContain("Łucja, ");
    expect(text).toContain(" w salonie „Gabinet Źródło Urody”");
    expect(text).toContain("sobota, 15 sierpnia, godz. 12:00");
  });

  it("za długa całość: najpierw odpada imię, nazwa salonu zostaje w całości", () => {
    const text = buildPhoneReminderSms({
      clientName: MAX_NAME,
      salonName: MAX_SALON,
      salonSlug: "salon-ewa",
      startTime: new Date("2028-10-30T22:59:00Z"),
    });
    expect(text).toBe(
      "Przypomnienie: wizyta w salonie „Studio Urody i Zdrowia Przyjaciele Ewy A”: poniedziałek, 30 października, godz. 23:59. Strona salonu: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("dalej za długa: nazwa salonu skrócona do wolnego miejsca z „...”", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", MEDIUM_APP_ORIGIN);
    const text = buildPhoneConfirmationSms({
      clientName: MAX_NAME,
      salonName: MAX_SALON,
      salonSlug: "salon-ewa",
      startTime: new Date("2028-10-30T22:59:00Z"),
    });
    expect(text.length).toBe(PHONE_SMS_MAX_LENGTH);
    expect(text).toBe(
      "Potwierdzenie rezerwacji: wizyta w salonie „Studio Urody i Zdrowia Przyjaciel...”: poniedziałek, 30 października, godz. 23:59. Strona salonu: https://app-aaaaaaaaaaaaaaaaaaaa.salon-test.pl/s/salon-ewa"
    );
  });

  it("link nie mieści się nawet z samym terminem: treść bez linku, z imieniem i salonem", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", LONG_APP_ORIGIN);
    const text = buildPhoneConfirmationSms({
      clientName: MAX_NAME,
      salonName: MAX_SALON,
      salonSlug: MAX_SLUG,
      startTime: new Date("2028-10-30T22:59:00Z"),
    });
    expect(text).toBe(
      "Potwierdzenie rezerwacji: Żaneta-Aleksandra Wiśniewska x, wizyta w salonie „Studio Urody i Zdrowia Przyjaciele Ewy A”: poniedziałek, 30 października, godz. 23:59."
    );
  });
});

describe("skracanie nazwy salonu: najkrótszy sensowny fragment (≥ 10 znaków z „...”)", () => {
  /** 40 znaków, bez spacji przy 7. znaku — ucięcie nie skraca fragmentu przez trimEnd. */
  const SALON_40 = "Kosmetologia Estetyczna Premium Warszawa";
  /** Najdłuższy termin w roku (poniedziałek, październik, 23:59). */
  const LONG_WHEN = new Date("2028-10-30T22:59:00Z");
  const originWithPad = (pad: number) => `https://${"a".repeat(pad)}.pl`;

  /** Miejsce na nazwę salonu przy danym adresie aplikacji (jak liczy fitToSegment). */
  function roomForSalon(origin: string): { room: number; withoutSalon: string } {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    const withoutSalon = buildPhoneConfirmationSms({
      clientName: null,
      salonName: null,
      salonSlug: "salon-ewa",
      startTime: LONG_WHEN,
    });
    return {
      room: PHONE_SMS_MAX_LENGTH - withoutSalon.length - " w salonie „".length - "”".length,
      withoutSalon,
    };
  }

  /** Adres aplikacji, przy którym na nazwę zostaje dokładnie `room` znaków. */
  function originForRoom(room: number): string {
    for (let pad = 1; pad < 150; pad++) {
      const origin = originWithPad(pad);
      if (roomForSalon(origin).room === room) return origin;
    }
    throw new Error(`brak adresu dla miejsca ${room}`);
  }

  const build = () =>
    buildPhoneConfirmationSms({
      clientName: MAX_NAME,
      salonName: SALON_40,
      salonSlug: "salon-ewa",
      startTime: LONG_WHEN,
    });

  it("miejsce 10: nazwa skrócona do 10 znaków razem z „...”, link zostaje", () => {
    const origin = originForRoom(10);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    const text = build();
    expect(text).toContain(" w salonie „Kosmeto...”: ");
    expect(text).toContain(`${origin}/s/salon-ewa`);
    expect(text.length).toBe(PHONE_SMS_MAX_LENGTH);
  });

  it("miejsce 9: fragment byłby krótszy niż 10 znaków → treść bez nazwy, z linkiem", () => {
    const origin = originForRoom(9);
    const { withoutSalon } = roomForSalon(origin);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    const text = build();
    expect(text).toBe(withoutSalon);
    expect(text).not.toContain(" w salonie");
    expect(text).toContain(`${origin}/s/salon-ewa`);
  });

  it("dowolny adres aplikacji i dzień roku: każda skrócona nazwa ma co najmniej 10 znaków", () => {
    let shortened = 0;
    for (let pad = 1; pad < 80; pad += 3) {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", originWithPad(pad));
      for (const startTime of everyDayOf2028().filter((_, i) => i % 15 === 0)) {
        for (const builder of [buildPhoneConfirmationSms, buildPhoneReminderSms]) {
          const text = builder({ clientName: MAX_NAME, salonName: SALON_40, salonSlug: "salon-ewa", startTime });
          const name = / w salonie „(.*?\.\.\.)”: /.exec(text)?.[1];
          if (name === undefined) continue;
          shortened++;
          expect(name.length, text).toBeGreaterThanOrEqual(10);
        }
      }
    }
    // Pętla naprawdę trafia w skracanie (test nie przechodzi „na pusto”).
    expect(shortened).toBeGreaterThan(0);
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

  it.each(BUILDER_ENTRIES)("%s: link podpisany neutralnie „Strona salonu”", (_, build) => {
    const text = build(typical);
    expect(text.endsWith(` Strona salonu: https://app.salon-test.pl/s/salon-ewa`), text).toBe(true);
    expect(text.match(/Strona salonu/g)).toHaveLength(1);
    // Link prowadzi na stronę salonu, nie na szczegóły tej wizyty.
    expect(text).not.toMatch(/Szczeg/i);
  });

  // SMS transakcyjny nie wzywa do kolejnej rezerwacji (wezwanie byłoby treścią
  // marketingową, wymagającą osobnej zgody odbiorcy).
  it.each(BUILDER_ENTRIES)("%s: bez wezwania do kolejnej rezerwacji i treści marketingowych", (_, build) => {
    const text = build(typical);
    expect(text).not.toMatch(/zarezerwuj|umów|umow|kolejn|promocj|rabat|zniżk|znizk|%/i);
  });

  it.each(BUILDER_ENTRIES)("%s: bez linku (zły slug) → bez frazy „Strona salonu”", (_, build) => {
    const text = build({ ...typical, salonSlug: "Salon Ewa" });
    expect(text).not.toContain("Strona salonu");
    expect(text).not.toMatch(/https?:/);
  });

  it.each(BUILDER_ENTRIES)("%s: bez linku (adres aplikacji bez https) → bez frazy „Strona salonu”", (_, build) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.pl");
    const text = build(typical);
    expect(text).not.toContain("Strona salonu");
    expect(text).not.toMatch(/https?:|app\.example/);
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
      "Przypomnienie: wizyta w salonie „Salon Ewa”: czwartek, 3 grudnia, godz. 14:30. Strona salonu: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it.each([
    ["wyglądająca na adres", "Uroda.com"],
    ["z www", "Salon www.uroda.pl"],
    ["pusta", ""],
    ["null", null],
  ])("nazwa salonu %s → treść bez „w salonie …”", (_, salonName) => {
    expect(buildPhoneCancelledSms({ ...typical, salonName })).toBe(
      "Odwołanie: Anna, wizyta (czwartek, 3 grudnia, godz. 14:30) została odwołana. Strona salonu: https://app.salon-test.pl/s/salon-ewa"
    );
  });

  it("nazwa salonu ponad 40 znaków skrócona jak w sms.ts (37 + „...”)", () => {
    const text = buildPhoneReminderSms({ ...typical, clientName: null, salonName: `Salon ${"x".repeat(50)}` });
    expect(text).toContain(` w salonie „Salon ${"x".repeat(31)}...”: `);
  });

  it.each(BUILDER_ENTRIES)(
    "%s: polskie znaki zostają w imieniu, nazwie salonu i terminie; emoji, nowa linia i znaki niewidoczne znikają",
    (_, build) => {
      const rlo = String.fromCodePoint(0x202e);
      const zwsp = String.fromCodePoint(0x200b);
      const text = build({
        clientName: `Łu${zwsp}cja${rlo} 💅`,
        salonName: `Źródło\nUrody ${rlo}Ąę${zwsp} ✨`,
        salonSlug: "zrodlo",
        // Środa 7.10.2026, 14:30 w Warszawie (CEST).
        startTime: new Date("2026-10-07T12:30:00Z"),
      });
      expect(text).toContain("Łucja, wizyta");
      expect(text).toContain(" w salonie „Źródło Urody Ąę”");
      expect(text).toContain("środa, 7 października, godz. 14:30");
      expect(text).not.toContain(rlo);
      expect(text).not.toContain(zwsp);
      expect(text).not.toMatch(/[\n\r]/);
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      expect(outsideAlphabet(text), text).toEqual([]);
    }
  );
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
      "Potwierdzenie rezerwacji: Anna, wizyta w salonie „Salon Ewa”: czwartek, 3 grudnia, godz. 14:30."
    );
  });

  it.each([
    ["adres bez schematu", "app.example.pl"],
    ["http:// poza localhost", "http://app.example.pl"],
    ["inny schemat", "ftp://x"],
    ["nieparsowalny adres", "https://"],
  ])("%s (%s) → link null, treść bez linku", (_, origin) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    expect(salonLinkForSms("salon-ewa")).toBeNull();
    expect(buildPhoneConfirmationSms(typical)).toBe(
      "Potwierdzenie rezerwacji: Anna, wizyta w salonie „Salon Ewa”: czwartek, 3 grudnia, godz. 14:30."
    );
  });

  it.each([
    ["https://", "https://app.example.pl", "https://app.example.pl/s/salon-ewa"],
    ["http:// na localhost", "http://localhost:3000", "http://localhost:3000/s/salon-ewa"],
    ["http:// na 127.0.0.1", "http://127.0.0.1:3000", "http://127.0.0.1:3000/s/salon-ewa"],
  ])("%s → link do strony salonu", (_, origin, expected) => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
    expect(salonLinkForSms("salon-ewa")).toBe(expected);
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
      ": środa, 8 lipca, godz. 00:30."
    );
  });

  it("zima (CET): 31.12 23:30Z → 1 stycznia 00:30", () => {
    expect(buildPhoneReminderSms({ ...typical, startTime: new Date("2026-12-31T23:30:00Z") })).toContain(
      ": piątek, 1 stycznia, godz. 00:30."
    );
  });

  it("dzień zmiany czasu (29.03.2026): 01:30Z → 03:30", () => {
    expect(buildPhoneReminderSms({ ...typical, startTime: new Date("2026-03-29T01:30:00Z") })).toContain(
      ": niedziela, 29 marca, godz. 03:30."
    );
  });

  it.each([
    ["przed cofnięciem (CEST): 24.10 23:30Z → 01:30", "2026-10-24T23:30:00Z", "01:30"],
    ["pierwsza 02:30 (CEST, UTC+2): 00:30Z", "2026-10-25T00:30:00Z", "02:30"],
    ["druga 02:30 po cofnięciu (CET, UTC+1): 01:30Z", "2026-10-25T01:30:00Z", "02:30"],
    ["po cofnięciu (CET): 02:30Z → 03:30", "2026-10-25T02:30:00Z", "03:30"],
  ])("jesienna zmiana czasu (25.10.2026), %s", (_, iso, time) => {
    expect(buildPhoneReminderSms({ ...typical, startTime: new Date(iso) })).toContain(
      `: niedziela, 25 października, godz. ${time}.`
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
  /**
   * Cały graf importów (tranzytywnie) z obu modułów. Dokładna lista: nowy
   * import gdziekolwiek w grafie — także w module pośrednim, np. salon-clock —
   * wymaga świadomego dopisania tutaj i sprawdzenia, że nie ciągnie bazy,
   * sesji ani loggera serwera do bundla klienta.
   */
  const EXPECTED_GRAPH = [
    "src/lib/phone.ts",
    "src/lib/salon-clock.ts",
    "src/lib/salon-phone-sms.ts",
    "src/lib/salon-slug.ts",
    "src/lib/salon-working-hours.ts",
    "src/lib/sms-text.ts",
  ];
  const ROOTS = ["src/lib/salon-phone-sms.ts", "src/lib/sms-text.ts"];

  /** Specyfikatory importów statycznych, re-eksportów, importów bez nazw i dynamicznych. */
  function importSpecifiers(source: string): string[] {
    const patterns = [
      /^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm,
      /^\s*import\s*["']([^"']+)["']/gm,
      /\b(?:import|require)\(\s*["']([^"']+)["']\s*\)/g,
    ];
    return patterns.flatMap((re) => [...source.matchAll(re)].map((m) => m[1]!));
  }

  /** Plik modułu lokalnego (`@/…` albo względny) lub null dla pakietu z zewnątrz. */
  function resolveLocal(fromFile: string, spec: string): string | null {
    let base: string;
    if (spec.startsWith("@/")) base = path.join("src", spec.slice(2));
    else if (spec.startsWith(".")) base = path.join(path.dirname(fromFile), spec);
    else return null;
    for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
      try {
        readFileSync(path.join(process.cwd(), candidate));
        return candidate.split(path.sep).join("/");
      } catch {
        // następny kandydat
      }
    }
    throw new Error(`${fromFile}: nie znaleziono modułu ${spec}`);
  }

  function importGraph(): { files: string[]; external: string[] } {
    const seen = new Set<string>();
    const external: string[] = [];
    const queue = [...ROOTS];
    while (queue.length > 0) {
      const file = queue.shift()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(path.join(process.cwd(), file), "utf8");
      for (const spec of importSpecifiers(source)) {
        const local = resolveLocal(file, spec);
        if (local) queue.push(local);
        else external.push(`${file}: ${spec}`);
      }
    }
    return { files: [...seen].sort(), external };
  }

  it("graf importów (tranzytywnie) to dokładnie czyste moduły z listy", () => {
    expect(importGraph().files).toEqual(EXPECTED_GRAPH);
  });

  it("żaden moduł w grafie nie importuje pakietu z zewnątrz (drizzle, next/headers, node:…)", () => {
    expect(importGraph().external).toEqual([]);
  });

  it("skaner rozpoznaje import, re-eksport, import bez nazw i import dynamiczny", () => {
    expect(importSpecifiers('import { X } from "@/lib/a";\nexport { Y } from "./b";\nimport "server-only";\nconst z = await import("@/lib/db");')).toEqual([
      "@/lib/a",
      "./b",
      "server-only",
      "@/lib/db",
    ]);
  });
});

describe("tryb SMS salonu (smsMode)", () => {
  it("\"off\", \"phone\" i \"provider\" (decyzja 07.12); domyślnie nadal \"phone\" (decyzja 30.11)", () => {
    expect([...SMS_MODES]).toEqual(["off", "phone", "provider"]);
    expect(DEFAULT_SMS_MODE).toBe("phone");
  });

  it.each([
    ["phone", "phone"],
    ["off", "off"],
    ["provider", "provider"],
    ["PROVIDER", "off"],
    ["PHONE", "off"],
    ["", "off"],
    // Brak klucza (nowy salon) → tryb domyślny "phone"; jawne null to wartość
    // nieznana → "off" (fail-closed); zapisane "off" zostaje.
    [null, "off"],
    [undefined, "phone"],
    [1, "off"],
    [{ mode: "phone" }, "off"],
  ])("parseSmsMode(%j) → %s", (value, expected) => {
    expect(parseSmsMode(value)).toBe(expected);
  });

  it.each([
    ["provider", true, "provider"],
    // Wysyłka przez dostawcę niedostępna: przyciski z telefonu zamiast ciszy.
    ["provider", false, "phone"],
    ["phone", true, "phone"],
    ["phone", false, "phone"],
    ["off", true, "off"],
    ["off", false, "off"],
  ] as const)("resolveSmsMode(%s, dostępna=%s) → %s", (stored, available, expected) => {
    expect(resolveSmsMode(stored, available)).toBe(expected);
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
