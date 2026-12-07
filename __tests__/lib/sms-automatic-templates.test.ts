/**
 * Szablony SMS automatycznych (wysyłanych przez dostawcę) — zamknięty zestaw
 * i brak treści promocyjnych (specyfikacja SMS przez JustSend, warunek W6
 * Ryana; tabela PR-ów, wiersz 1).
 *
 * 1. Zestaw jest zamknięty: każda eksportowana funkcja `src/lib/sms.ts` jest
 *    szablonem z AUTOMATIC_TEMPLATES albo pomocniczą z SMS_HELPER_EXPORTS
 *    (i odwrotnie); liczba wywołań `sendSms` w `src/lib/sms.ts` jest
 *    przypięta; poza `src/lib/sms.ts` identyfikator `sendSms` (import, także
 *    z „as”, i wywołanie) występuje tylko w liście oczekujących (z treścią
 *    z `buildWaitingListSms`). Nowy szablon albo nowe miejsce składające
 *    treść = czerwony test, czyli przegląd przed scaleniem.
 * 2. Żaden szablon nie zawiera fraz promocyjnych (rabat, „-N%”, promocja,
 *    „umów kolejną” itd.) ani linku — wyjątek opisany przy ALLOWED_LINKS.
 * 3. Każdy szablon przy realistycznych danych mieści się w 2 częściach GSM-7
 *    (licznik `countSmsParts` na treści wysłanej do dostawcy).
 *
 * SMS-y z telefonu salonu (`src/lib/salon-phone-sms.ts`) nie idą przez
 * dostawcę i nie są tu objęte.
 */
import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Salon testu wysyła SMS-y przez dostawcę (tryb "provider" z listy operatora).
vi.mock("@/lib/sms-provider-salons", async () =>
  (await import("../sms-provider-salons-mock")).smsProviderSalonsAllMock()
);
vi.mock("@/lib/server/repository", async () => {
  const { db } = await import("@/lib/db");
  return {
    forSalon: (salonId: string) => ({ salonId, raw: (fn: (tx: unknown) => unknown) => fn(db) }),
  };
});

vi.mock("@/lib/db", () => {
  const returning = vi.fn().mockResolvedValue([{ id: "notif-1" }]);
  return { db: { insert: () => ({ values: vi.fn().mockReturnValue({ returning }) }) } };
});

vi.mock("@/lib/schema", () => ({ notifications: "notifications_table" }));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import * as sms from "@/lib/sms";
import { countSmsParts } from "@/lib/sms-parts";
import { toGsm7Basic } from "@/lib/sms-text";
import { TEST_PHONE_NUMBERS } from "@/lib/test-phone";

const APP_URL = "https://aplikacja-salonu.example";
const SALON_ID = "11111111-2222-4333-8444-555555555555";
const PHONE = "+48512345678";

/** Dane wstawiane do szablonów. */
interface TemplateData {
  clientName: string;
  salonName: string;
  salonPhone: string;
  date: Date;
  amount: number;
  blikPhone: string;
  title: string;
  consentUrl: string;
}

/** Typowa rezerwacja: zwykłe imię i nazwa, najdłuższy dzień tygodnia i miesiąc. */
const REALISTIC: TemplateData = {
  clientName: "Katarzyna Kowalska",
  salonName: "Studio Urody Magdalena",
  salonPhone: "+48 600 700 800",
  // Poniedziałek; 17:30 UTC = 18:30 w Warszawie (czas zimowy od 27.10.2030).
  date: new Date("2030-10-28T17:30:00Z"),
  amount: 150,
  blikPhone: TEST_PHONE_NUMBERS[3]!,
  title: "Zadatek MH-A1B2C3",
  consentUrl: `${APP_URL}/potwierdz/${"T".repeat(43)}`,
};

/** Wartości graniczne: imię na limicie 30 znaków, nazwa salonu ponad limit 40, duża kwota. */
const LIMIT: TemplateData = {
  ...REALISTIC,
  clientName: "Aleksandra Wisniewska-Kowalska",
  salonName: "Salon Kosmetyczny i Fryzjerski Pod Zlotym Grzebieniem Magdaleny",
  // Poniedziałek; 22:59 UTC = 23:59 w Warszawie.
  date: new Date("2030-10-28T22:59:00Z"),
  amount: 9999.99,
};

const DATASETS = { realistyczne: REALISTIC, graniczne: LIMIT } as const;
type DatasetName = keyof typeof DATASETS;

/** Rodzaj wiadomości automatycznej (zakres upoważnienia salonu, sekcja d). */
type TemplateKind = "potwierdzenie" | "przypomnienie" | "odwolanie" | "przeniesienie" | "dane_wplaty" | "wolny_termin";

interface AutomaticTemplate {
  kind: TemplateKind;
  /** Eksporty `src/lib/sms.ts` składające albo wysyłające tę treść. */
  exports: readonly string[];
  /** Warianty treści: nazwa → treść wysłana do dostawcy. */
  variants: Record<string, (d: TemplateData) => Promise<string>>;
}

const mockFetch = vi.fn();

/** Treść wysłana do dostawcy przez wywołanie `send` (pole `message` żądania). */
async function viaProvider(send: () => Promise<sms.SmsResult>): Promise<string> {
  mockFetch.mockClear();
  const result = await send();
  expect(result.success).toBe(true);
  expect(mockFetch).toHaveBeenCalledTimes(1);
  const init = mockFetch.mock.calls[0]![1] as { body: string };
  return new URLSearchParams(init.body).get("message") ?? "";
}

const common = (d: TemplateData) => ({
  clientPhone: PHONE,
  clientName: d.clientName,
  serviceName: "Manicure hybrydowy",
  employeeName: "Anna Nowak",
  appointmentDate: d.date,
  salonName: d.salonName,
  salonId: SALON_ID,
  clientId: "client-1",
});

const cancelled = (d: TemplateData, depositVariant: "online" | "manual" | "none") => ({
  clientPhone: PHONE,
  salonName: d.salonName,
  salonPhone: d.salonPhone,
  startTime: d.date,
  depositVariant,
  depositAmount: d.amount,
  salonId: SALON_ID,
  clientId: "client-1",
});

const blik = (d: TemplateData) => ({ ...common(d), blikPhone: d.blikPhone, amount: d.amount, title: d.title });

/**
 * Zamknięty zestaw szablonów automatycznych. Dopisanie szablonu wymaga
 * przeglądu: czy to wiadomość o wizycie (zakres upoważnienia), czy mieści się
 * w 2 częściach i czy nie ma treści promocyjnych.
 */
const AUTOMATIC_TEMPLATES: Record<string, AutomaticTemplate> = {
  bookingConfirmation: {
    kind: "potwierdzenie",
    exports: ["sendBookingConfirmationSms"],
    variants: {
      "bez linku zgody": (d) => viaProvider(() => sms.sendBookingConfirmationSms(common(d))),
      "z linkiem zgody": (d) =>
        viaProvider(() => sms.sendBookingConfirmationSms({ ...common(d), consentConfirmUrl: d.consentUrl })),
    },
  },
  reminder1h: {
    kind: "przypomnienie",
    exports: ["sendAppointmentReminderSms"],
    variants: {
      "1 h przed": (d) => viaProvider(() => sms.sendAppointmentReminderSms(common(d))),
    },
  },
  reminder24h: {
    kind: "przypomnienie",
    exports: ["buildAppointmentReminder24hSms", "sendAppointmentReminder24hSms"],
    variants: {
      "doba przed": (d) => viaProvider(() => sms.sendAppointmentReminder24hSms(common(d))),
    },
  },
  rescheduled: {
    kind: "przeniesienie",
    exports: ["buildAppointmentRescheduledSms", "sendAppointmentRescheduledSms"],
    variants: {
      "nowy termin": (d) =>
        viaProvider(() =>
          sms.sendAppointmentRescheduledSms({
            clientPhone: PHONE,
            salonName: d.salonName,
            newStartTime: d.date,
            salonId: SALON_ID,
            clientId: "client-1",
          })
        ),
    },
  },
  cancelled: {
    kind: "odwolanie",
    exports: ["buildAppointmentCancelledSms", "sendAppointmentCancelledSms"],
    variants: {
      "zadatek online": (d) => viaProvider(() => sms.sendAppointmentCancelledSms(cancelled(d, "online"))),
      "zadatek w salonie": (d) => viaProvider(() => sms.sendAppointmentCancelledSms(cancelled(d, "manual"))),
      "bez zadatku": (d) => viaProvider(() => sms.sendAppointmentCancelledSms(cancelled(d, "none"))),
    },
  },
  blikDepositBooking: {
    kind: "dane_wplaty",
    exports: ["buildBlikDepositBookingSms", "sendBlikDepositBookingSms"],
    variants: {
      "zadatek BLIK": (d) => viaProvider(() => sms.sendBlikDepositBookingSms(blik(d))),
    },
  },
  paymentConfirmation: {
    kind: "potwierdzenie",
    exports: ["sendPaymentConfirmationSms"],
    variants: {
      "zadatek przyjęty": (d) =>
        viaProvider(() => sms.sendPaymentConfirmationSms({ ...common(d), amount: d.amount, currency: "PLN" })),
    },
  },
  depositMarked: {
    kind: "potwierdzenie",
    exports: ["buildDepositMarkedSms", "sendDepositMarkedSms"],
    variants: {
      "zadatek oznaczony przez salon": (d) =>
        viaProvider(() =>
          sms.sendDepositMarkedSms({
            clientPhone: PHONE,
            amount: d.amount,
            appointmentDate: d.date,
            salonName: d.salonName,
            salonId: SALON_ID,
            clientId: "client-1",
          })
        ),
    },
  },
  waitingList: {
    kind: "wolny_termin",
    exports: ["buildWaitingListSms"],
    variants: {
      "zwolniony termin": (d) =>
        viaProvider(() =>
          sms.sendSms({
            to: PHONE,
            message: sms.buildWaitingListSms({
              salonName: d.salonName,
              serviceName: "Manicure hybrydowy",
              startTime: d.date,
              salonPhone: d.salonPhone,
            }),
            salonId: SALON_ID,
            clientId: "client-1",
          })
        ),
    },
  },
};

/**
 * Frazy promocyjne zakazane w treści automatycznej (W6). Sprawdzane na
 * treści małymi literami po `toGsm7Basic` (bez ogonków).
 */
const PROMO_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ["rabat", /rabat/],
  ["procent (np. -20%)", /\d\s*%|%\s*\d/],
  ["promocja", /promocj|\bpromo\b/],
  ["zniżka", /znizk/],
  ["taniej", /taniej/],
  ["gratis", /gratis/],
  ["za darmo", /darmo/],
  ["okazja", /okazj/],
  ["oferta", /ofert/],
  ["kupon, voucher, bon, kod rabatowy", /kupon|voucher|\bbon\b|kod rabat/],
  ["wyprzedaż", /wyprzedaz|black friday|cyber monday/],
  ["umów kolejną", /umow (sie )?(na )?kolejn|kolejn\w* wizyt|nastepn\w* wizyt/],
  ["wezwanie do rezerwacji", /zarezerwuj|zapisz sie|umow sie|zabukuj/],
  ["nowość", /nowosc/],
  ["zapraszamy", /zapraszamy/],
  ["poleć znajomej", /polec/],
  ["konkurs", /konkurs/],
  ["newsletter", /newsletter/],
  ["link", /https?:\/\/|www\.|\b[a-z0-9-]+\.(pl|com|eu|net|org|io|me|ly|app|link|example)\b/],
];

/** Frazy promocyjne znalezione w treści (nazwy z PROMO_PATTERNS). */
function promoPhrases(message: string): string[] {
  const text = toGsm7Basic(message).toLowerCase();
  return PROMO_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
}

/**
 * Dozwolone linki (wyjęte z treści przed sprawdzeniem fraz). W6 dopuszcza
 * tylko link do wizyty — żaden szablon automatyczny dziś go nie wysyła.
 * Wyjątek istniejący w kodzie: link potwierdzenia zgody na SMS-y o wolnych
 * terminach w potwierdzeniu rezerwacji (podwójne potwierdzenie zgody gościa).
 * To nie jest link do wizyty — wyjątek do decyzji przed podpięciem płatnej
 * wysyłki (PR 6a).
 */
const ALLOWED_LINKS: Record<string, (d: TemplateData) => string> = {
  "bookingConfirmation/z linkiem zgody": (d) => d.consentUrl,
};

/**
 * Znane przekroczenia limitu 2 części: klucz szablon/wariant/zestaw danych →
 * liczba części. Potwierdzenie rezerwacji z linkiem zgody przy imieniu na
 * limicie 30 znaków i nazwie salonu na limicie 40 ma 3 części. Do decyzji
 * przed PR 6a; po zmianie treści wpis usunąć (test pilnuje dokładnej liczby).
 */
const KNOWN_OVER_TWO_PARTS: Record<string, number> = {
  "bookingConfirmation/z linkiem zgody/graniczne": 3,
};

/**
 * Eksportowane funkcje `src/lib/sms.ts`, które nie są szablonami. Nowa
 * funkcja pomocnicza też wymaga przeglądu: czy nie składa treści wiadomości.
 */
const SMS_HELPER_EXPORTS: readonly string[] = [
  "sendSms",
  "isSmsProviderEnabled",
  "smsProviderUnavailablePlatform",
  "smsFailureReason",
  "normalizePolishPhoneNumber",
  "looksLikeAddress",
  "salonNameForSms",
  // Filtr identyfikatora wiadomości z odpowiedzi dostawcy (bez treści SMS).
  "safeProviderMessageId",
];

/**
 * Liczba wywołań `sendSms` w `src/lib/sms.ts` (poza definicją). Nowe
 * wywołanie = przegląd W6: czy to szablon z zestawu i czy treść przechodzi
 * testy poniżej.
 */
const SEND_SMS_CALLS_IN_SMS_TS = 9;

/** Kod bez komentarzy blokowych i całych linii komentarza (wzmianki w dokumentacji się nie liczą). */
function codeOnly(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const CASES = Object.entries(AUTOMATIC_TEMPLATES).flatMap(([name, template]) =>
  Object.keys(template.variants).flatMap((variant) =>
    (Object.keys(DATASETS) as DatasetName[]).map((dataset) => [name, variant, dataset] as const)
  )
);

/** Pliki .ts/.tsx w katalogu (rekurencyjnie), ścieżki względem katalogu repo. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry) ? [relative(process.cwd(), path).split("\\").join("/")] : [];
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SMSAPI_TOKEN", "test-token");
  vi.stubEnv("SMS_PROVIDER_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", APP_URL);
  vi.stubGlobal("fetch", mockFetch);
  mockFetch.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ count: 1, list: [{ id: "msg-1" }] }),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("szablony automatyczne: zestaw zamknięty", () => {
  it("każda eksportowana funkcja sms.ts jest szablonem z zestawu albo pomocniczą z listy, i odwrotnie", () => {
    const exported = Object.entries(sms)
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name)
      .sort();
    const declared = [...Object.values(AUTOMATIC_TEMPLATES).flatMap((t) => t.exports), ...SMS_HELPER_EXPORTS].sort();

    expect(exported).toEqual(declared);
  });

  it("liczba wywołań sendSms w sms.ts jest przypięta (nowe wywołanie = przegląd W6)", () => {
    const code = codeOnly(readFileSync(join(process.cwd(), "src/lib/sms.ts"), "utf8"));
    const definitions = code.match(/\bfunction\s+sendSms\s*\(/g) ?? [];
    const mentions = code.match(/\bsendSms\b/g) ?? [];
    const calls = code.match(/\bsendSms\s*\(/g) ?? [];

    expect(definitions).toHaveLength(1);
    // Każda wzmianka poza definicją to wywołanie — bez aliasów (const x = sendSms).
    expect(mentions).toHaveLength(calls.length);
    expect(calls.length - definitions.length).toBe(SEND_SMS_CALLS_IN_SMS_TS);
  });

  it("sendSms poza sms.ts (import, także z „as”, i wywołanie) tylko w liście oczekujących, z treścią z buildWaitingListSms", () => {
    const users = sourceFiles(join(process.cwd(), "src"))
      .filter((file) => file !== "src/lib/sms.ts")
      .filter((file) => /\bsendSms\b/.test(codeOnly(readFileSync(join(process.cwd(), file), "utf8"))))
      .sort();

    expect(users).toEqual(["src/lib/waiting-list.ts"]);
    expect(readFileSync(join(process.cwd(), "src/lib/waiting-list.ts"), "utf8")).toContain("buildWaitingListSms(");
  });

  it("rodzaje szablonów tylko z zakresu wiadomości o wizytach", () => {
    const kinds = new Set(Object.values(AUTOMATIC_TEMPLATES).map((t) => t.kind));
    expect([...kinds].sort()).toEqual(
      ["dane_wplaty", "odwolanie", "potwierdzenie", "przeniesienie", "przypomnienie", "wolny_termin"].sort()
    );
  });
});

describe("szablony automatyczne: bez treści promocyjnych", () => {
  it.each(CASES)("%s / %s (dane %s): bez fraz promocyjnych i linków spoza wyjątków", async (name, variant, dataset) => {
    const data = DATASETS[dataset];
    let message = await AUTOMATIC_TEMPLATES[name]!.variants[variant]!(data);
    expect(message.length).toBeGreaterThan(0);

    const allowed = ALLOWED_LINKS[`${name}/${variant}`];
    if (allowed) {
      const link = allowed(data);
      expect(message).toContain(link);
      message = message.split(link).join("");
    }

    expect(promoPhrases(message)).toEqual([]);
  });

  it.each([
    ["rabat", "Rabat 20 PLN na kolejna wizyte"],
    ["procent", "Tylko dzis -20% na manicure"],
    ["procent bez minusa", "Znizka 15 % dla stalych klientek"],
    ["promocja", "Promocja na zabiegi"],
    ["umów kolejną", "Umow kolejna wizyte juz teraz"],
    ["umów się na kolejną", "Umów się na kolejną wizytę"],
    ["następna wizyta", "Zapisz sie na nastepna wizyte"],
    ["zarezerwuj", "Zarezerwuj termin"],
    ["gratis", "Gratis odzywka przy wizycie"],
    ["voucher", "Kup voucher dla mamy"],
    ["link https", "Szczegoly: https://salon.example/promo"],
    ["link www", "Zobacz www.salon-uroda.pl"],
    ["domena", "Wejdz na uroda.pl"],
    ["polskie litery", "Zniżka dla Ciebie"],
  ])("lista fraz wykrywa: %s (kontrola pozytywna)", (_n, text) => {
    expect(promoPhrases(text)).not.toEqual([]);
  });
});

describe("szablony automatyczne: maks. 2 części GSM-7", () => {
  it.each(CASES)("%s / %s (dane %s)", async (name, variant, dataset) => {
    const message = await AUTOMATIC_TEMPLATES[name]!.variants[variant]!(DATASETS[dataset]);
    const count = countSmsParts(message);

    expect(count.encoding).toBe("gsm7");
    const known = KNOWN_OVER_TWO_PARTS[`${name}/${variant}/${dataset}`];
    if (known !== undefined) {
      expect(count.parts).toBe(known);
    } else {
      expect(count.parts).toBeLessThanOrEqual(2);
    }
  });

  it("wyjątki od limitu tylko dla danych granicznych (realistyczne zawsze ≤ 2)", () => {
    expect(Object.keys(KNOWN_OVER_TWO_PARTS).every((key) => key.endsWith("/graniczne"))).toBe(true);
  });
});

/**
 * Regulamin JustSend (§ 4 ust. 5 lit. j): w treści wolno podać tylko numer
 * posiadacza konta (MyHelper), nie salonu. Żaden szablon wysyłany przez
 * dostawcę nie niesie numeru telefonu — także gdy wołający poda telefon
 * salonu albo numer BLIK. Sprawdzenie: po usunięciu spacji, myślników,
 * nawiasów i „+” nie ma ciągu 9 cyfr.
 */
const NINE_DIGITS = /\d{9}/;

function containsPhoneNumber(message: string): boolean {
  return NINE_DIGITS.test(message.replace(/[\s()+-]/g, ""));
}

/**
 * Nazwa salonu to tekst właściciela (do 40 znaków) — może zawierać numer
 * telefonu. Każdy zestaw: nazwa z numerem w innym zapisie.
 */
const PHONE_IN_SALON_NAME: Record<string, TemplateData> = {
  "nazwa z +48 i spacjami": { ...REALISTIC, salonName: "Studio Ewa tel +48 600 700 800" },
  "nazwa z myślnikami": { ...REALISTIC, salonName: "Studio Ewa 600-700-800" },
  "nazwa z kropkami i nawiasem": { ...REALISTIC, salonName: "Ewa (91) 123.45.67" },
  "nazwa z ciągiem cyfr": { ...REALISTIC, salonName: "Studio Ewa 600700800" },
  "nazwa z ukośnikami": { ...REALISTIC, salonName: "Studio Ewa 600/700/800" },
  "nazwa z podkreślnikami": { ...REALISTIC, salonName: "Studio Ewa 600_700_800" },
  "nazwa z literami między grupami": { ...REALISTIC, salonName: "Studio Ewa 600a700b800" },
  "nazwa z cyframi pełnej szerokości": { ...REALISTIC, salonName: "Studio Ewa ６００７００８００" },
  "nazwa z cyframi arabsko-indyjskimi": { ...REALISTIC, salonName: "Studio Ewa \u0666\u0660\u0660\u0667\u0660\u0660\u0668\u0660\u0660" },
  "nazwa z datą i numerem lokalu": { ...REALISTIC, salonName: "Studio Ewa 24 od 12.05.2019" },
};

const PHONE_NAME_CASES = Object.entries(AUTOMATIC_TEMPLATES).flatMap(([name, template]) =>
  Object.keys(template.variants).flatMap((variant) =>
    Object.keys(PHONE_IN_SALON_NAME).map((dataset) => [name, variant, dataset] as const)
  )
);

describe("szablony automatyczne: bez numeru telefonu w treści", () => {
  it.each(CASES)("%s / %s (dane %s)", async (name, variant, dataset) => {
    const data = DATASETS[dataset];
    const message = await AUTOMATIC_TEMPLATES[name]!.variants[variant]!(data);

    expect(containsPhoneNumber(message), message).toBe(false);
    const digits = message.replace(/\D/g, "");
    expect(digits).not.toContain(data.salonPhone.replace(/\D/g, "").slice(-9));
    expect(digits).not.toContain(data.blikPhone.replace(/\D/g, "").slice(-9));
  });

  it.each(PHONE_NAME_CASES)("%s / %s (%s): nazwa salonu pominięta", async (name, variant, dataset) => {
    const data = PHONE_IN_SALON_NAME[dataset]!;
    const message = await AUTOMATIC_TEMPLATES[name]!.variants[variant]!(data);

    expect(containsPhoneNumber(message), message).toBe(false);
    const nameDigits = data.salonName.normalize("NFKD").replace(/\P{Nd}/gu, "");
    expect(message.replace(/\D/g, "")).not.toContain(nameDigits.slice(-7));
    expect(message).not.toContain("Studio Ewa");
  });

  it("krótka liczba w nazwie („Studio 24”) zostaje w treści (kontrola, że filtr nie wycina zwykłych nazw)", async () => {
    expect(sms.salonNameForSms("Studio 24")).toBe("Studio 24");
    expect(sms.salonNameForSms("Salon 12345678")).toBe("Salon 12345678");
    expect(sms.salonNameForSms("Salon od 12.05.2019")).toBe("Salon od 12.05.2019");

    let withSalonName = 0;
    for (const template of Object.values(AUTOMATIC_TEMPLATES)) {
      for (const build of Object.values(template.variants)) {
        if (!(await build(REALISTIC)).includes(REALISTIC.salonName)) continue;
        withSalonName++;
        expect(await build({ ...REALISTIC, salonName: "Studio 24" })).toContain("Studio 24");
      }
    }
    expect(withSalonName).toBeGreaterThan(0);
  });

  it.each([
    ["+48 i spacje", "zadzwon: +48 600 700 800"],
    ["myślniki", "tel. 600-700-800"],
    ["nawiasy", "tel. (91) 123 45 67"],
    ["ciąg cyfr", "BLIK na 600700800, tytul: X"],
  ])("wykrywa numer: %s (kontrola pozytywna)", (_n, text) => {
    expect(containsPhoneNumber(text)).toBe(true);
  });

  it.each([
    ["ukośniki", "Studio 600/700/800"],
    ["podkreślniki", "Studio 600_700_800"],
    ["przecinki i dwukropki", "Studio 600,700:800"],
    ["litery między grupami", "tel600x700x800"],
    ["cyfry pełnej szerokości", "Studio ６００７００８００"],
    ["cyfry arabsko-indyjskie", "Studio \u0666\u0660\u0660\u0667\u0660\u0660\u0668\u0660\u0660"],
    ["cyfry w kółku (NFKD)", "Studio ⑥⓪⓪⑦⓪⓪⑧⓪⓪"],
    ["data i numer lokalu (łącznie 9 cyfr)", "Studio 24 od 12.05.2019"],
  ])("nazwa z 9 lub więcej cyframi łącznie (%s) → pusty wynik w obu alfabetach", (_n, name) => {
    expect(sms.salonNameForSms(name)).toBe("");
    expect(sms.salonNameForSms(name, "polish")).toBe("");
  });
});
