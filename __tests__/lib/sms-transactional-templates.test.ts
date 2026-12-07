/**
 * Szablony SMS transakcyjnych z src/lib/sms.ts: treść przekazana dostawcy
 * zawiera wyłącznie informację o wizycie / płatności — bez adresu URL i bez
 * wezwania do rezerwacji, także przy wrogiej nazwie salonu. Cała treść
 * w podstawowej tabeli GSM-7 (bez ogonków). Nazwa usługi i pracownika nie
 * trafia do treści, nawet gdy wołający ją poda (nazwa zabiegu może zdradzać
 * stan zdrowia). Salon jako „w salonie "<nazwa>"”. Imię klienta z adresem,
 * cyfrą albo ponad limit jest pomijane (treść bez powitania); treść zostaje
 * gramatyczna przy pustych polach.
 *
 * Lista szablonów jest zamknięta względem eksportów sms.ts: każdy eksport
 * `send…Sms` (poza ogólnym `sendSms`) musi mieć wpis w TEMPLATES, inaczej
 * test jest czerwony — nowy szablon z linkiem nie przejdzie bez przeglądu.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// #193 P5a-1: biblioteka zapisuje przez forSalon(salonId).raw — brama deleguje
// do zmockowanego `db`, więc asercje na zapisie zostają bez zmian.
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

const { mockDbValues } = vi.hoisted(() => {
  const returning = vi.fn().mockResolvedValue([{ id: "notif-1" }]);
  const mockDbValues = vi.fn().mockReturnValue({ returning });
  return { mockDbValues };
});

vi.mock("@/lib/db", () => ({
  db: { insert: () => ({ values: mockDbValues }) },
}));

vi.mock("@/lib/schema", () => ({ notifications: "notifications_table" }));

vi.mock("@/lib/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import * as sms from "@/lib/sms";
import { TEST_PHONE_NUMBERS } from "@/lib/test-phone";

const APP_URL = "https://aplikacja-salonu.example";
const SALON_ID = "11111111-2222-4333-8444-555555555555";
const PHONE = "+48512345678";
const DATE = new Date("2030-01-15T14:00:00");

/**
 * Nazwy salonu (tekst właściciela) podawane do każdego szablonu: zwykła
 * oraz wrogie — z nową linią, znakiem sterującym, adresem, emoji, ponad limit.
 */
const SALON_NAMES: readonly string[] = [
  "Salon Uroda",
  "Salon\nUroda\u0007 https://aplikacja-salonu.example/book",
  "Salon www.uroda-ania.pl",
  "Uroda.com",
  "Salon 💇‍♀️ Uroda " + "x".repeat(60),
];

/** Każdy eksportowany szablon SMS transakcyjnego z parametrami do wywołania. */
const TEMPLATES: Record<string, (mod: typeof sms, salonName: string) => Promise<sms.SmsResult>> = {
  sendAppointmentReminderSms: (mod, salonName) =>
    mod.sendAppointmentReminderSms({
      clientPhone: PHONE,
      clientName: "Jan Kowalski",
      serviceName: "Strzyzenie",
      employeeName: "Anna Nowak",
      appointmentDate: DATE,
      salonName,
      salonId: SALON_ID,
      clientId: "client-1",
    }),
  sendBookingConfirmationSms: (mod, salonName) =>
    mod.sendBookingConfirmationSms({
      clientPhone: PHONE,
      clientName: "Jan Kowalski",
      serviceName: "Strzyzenie",
      employeeName: "Anna Nowak",
      appointmentDate: DATE,
      salonName,
      salonId: SALON_ID,
      clientId: "client-1",
    }),
  sendPaymentConfirmationSms: (mod, salonName) =>
    mod.sendPaymentConfirmationSms({
      clientPhone: PHONE,
      clientName: "Jan Kowalski",
      amount: 50,
      currency: "PLN",
      serviceName: "Strzyzenie",
      appointmentDate: DATE,
      employeeName: "Anna Nowak",
      salonName,
      salonId: SALON_ID,
      clientId: "client-1",
    }),
  sendBlikDepositBookingSms: (mod, salonName) =>
    mod.sendBlikDepositBookingSms({
      clientPhone: PHONE,
      clientName: "Jan Kowalski",
      serviceName: "Strzyzenie",
      employeeName: "Anna Nowak",
      appointmentDate: DATE,
      salonName,
      salonId: SALON_ID,
      clientId: "client-1",
      blikPhone: TEST_PHONE_NUMBERS[3]!,
      amount: 50,
      title: "Zadatek MH-A1B2C3",
    }),
  sendAppointmentReminder24hSms: (mod, salonName) =>
    mod.sendAppointmentReminder24hSms({
      clientPhone: PHONE,
      clientName: "Jan Kowalski",
      serviceName: "Strzyzenie",
      employeeName: "Anna Nowak",
      appointmentDate: DATE,
      salonName,
      salonId: SALON_ID,
      clientId: "client-1",
    }),
  sendAppointmentRescheduledSms: (mod, salonName) =>
    mod.sendAppointmentRescheduledSms({
      clientPhone: PHONE,
      salonName,
      newStartTime: DATE,
      salonId: SALON_ID,
      clientId: "client-1",
    }),
  sendAppointmentCancelledSms: (mod, salonName) =>
    mod.sendAppointmentCancelledSms({
      clientPhone: PHONE,
      salonName,
      salonPhone: "+48 600 700 800",
      startTime: DATE,
      depositVariant: "manual",
      depositAmount: 50,
      salonId: SALON_ID,
      clientId: "client-1",
    }),
  sendDepositMarkedSms: (mod, salonName) =>
    mod.sendDepositMarkedSms({
      clientPhone: PHONE,
      amount: 50,
      appointmentDate: DATE,
      salonName,
      salonId: SALON_ID,
      clientId: "client-1",
    }),
};

const mockFetch = vi.fn();

/** Treść wysłana do dostawcy (pole `message` w treści żądania SMSAPI). */
function sentMessage(): string {
  expect(mockFetch).toHaveBeenCalledTimes(1);
  const init = mockFetch.mock.calls[0]![1] as { body: string };
  return new URLSearchParams(init.body).get("message") ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SMSAPI_TOKEN", "test-token");
  // Wysyłka przez dostawcę włączona (bramka SMS_PROVIDER_ENABLED, domyślnie wyłączona).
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

describe("szablony SMS transakcyjnych: lista zamknięta względem eksportów", () => {
  it("każdy eksport send…Sms (poza sendSms) ma wpis w teście i odwrotnie", () => {
    const exported = Object.entries(sms)
      .filter(([name, value]) => typeof value === "function" && /^send\w+Sms$/.test(name))
      .map(([name]) => name)
      .filter((name) => name !== "sendSms")
      .sort();

    expect(exported).toEqual(Object.keys(TEMPLATES).sort());
  });
});

describe("szablony SMS transakcyjnych: bez linku i bez wezwania do rezerwacji", () => {
  it.each(
    Object.keys(TEMPLATES).flatMap((name) => SALON_NAMES.map((salonName) => [name, salonName]))
  )(
    "%s: treść do dostawcy bez URL, adresu aplikacji, /book i „Zarezerwuj” (salon: %j)",
    async (name, salonName) => {
      const result = await TEMPLATES[name]!(sms, salonName!);
      expect(result.success).toBe(true);

      const message = sentMessage();
      expect(message.length).toBeGreaterThan(0);
      expect(message).not.toMatch(/[\u0000-\u001f\u007f]/);
      expect(message).not.toMatch(/\.pl\b|\.com\b/i);
      expect(message).not.toMatch(/https?:\/\//i);
      expect(message).not.toMatch(/www\./i);
      expect(message).not.toContain(APP_URL);
      expect(message).not.toContain("aplikacja-salonu");
      expect(message).not.toContain("/book");
      expect(message).not.toContain(SALON_ID);
      expect(message).not.toMatch(/zarezerwuj/i);
      // Usługa i pracownik podane w parametrach nie trafiają do treści.
      expect(message).not.toMatch(/Strzyz|Anna Nowak/);
    }
  );
});

describe("SMS rezerwacji z zadatkiem BLIK (buildBlikDepositBookingSms)", () => {
  /** Niezależna kopia podstawowej tabeli GSM 03.38 (bez LF, CR, ESC). */
  const GSM7 = new Set(
    "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
      "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
  );
  const BLIK_PHONE = TEST_PHONE_NUMBERS[3]!;
  const TITLE = "Zadatek MH-A1B2C3";

  const params = (patch: Partial<sms.BlikDepositBookingSmsParams> = {}): sms.BlikDepositBookingSmsParams => ({
    clientPhone: TEST_PHONE_NUMBERS[0]!,
    clientName: "Jan Testowy",
    serviceName: "Strzyżenie",
    employeeName: "Łucja Nowak",
    // 13:00 UTC = 14:00 w Warszawie (zima, UTC+1).
    appointmentDate: new Date("2030-01-15T13:00:00.000Z"),
    salonName: "Salon Uroda",
    salonId: SALON_ID,
    blikPhone: BLIK_PHONE,
    amount: 50,
    title: TITLE,
    ...patch,
  });

  /** Liczba części SMS GSM-7: do 160 znaków jedna, dłuższa po 153 na część. */
  const gsm7Parts = (text: string) => (text.length <= 160 ? 1 : Math.ceil(text.length / 153));

  it("pełna treść: kwota z dwoma miejscami, tytuł, data w strefie Warszawy, salon; bez numeru BLIK", () => {
    const message = sms.buildBlikDepositBookingSms(params());
    expect(message).not.toContain(BLIK_PHONE);
    expect(message).toBe(
      'Rezerwacja przyjeta: Jan Testowy, wizyta w salonie "Salon Uroda" 15 stycznia o 14:00. ' +
        `Wplac zadatek 50.00 PLN BLIK-iem na numer z ekranu rezerwacji, tytul: ${TITLE}. Salon potwierdzi wplate.`
    );
    expect(gsm7Parts(message)).toBe(2);
  });

  it("godzina w strefie Warszawy także latem (UTC+2)", () => {
    const message = sms.buildBlikDepositBookingSms(params({ appointmentDate: new Date("2030-07-15T12:00:00.000Z") }));
    expect(message).toContain("15 lipca o 14:00.");
  });

  it.each([
    [49.5, "49.50 PLN"],
    [120, "120.00 PLN"],
    [33.333, "33.33 PLN"],
  ])("kwota %s → %s", (amount, text) => {
    expect(sms.buildBlikDepositBookingSms(params({ amount }))).toContain(`zadatek ${text} BLIK-iem`);
  });

  it.each([
    ["polskie znaki", params()],
    ["miesiąc z polskim znakiem (październik)", params({ appointmentDate: new Date("2030-10-15T12:00:00.000Z") })],
    ["teksty z nową linią i emoji", params({ clientName: "Zoś\nka 💅", serviceName: "Manicure ✨", employeeName: "Ćma\tŻak" })],
    ["wroga nazwa salonu", params({ salonName: "Salon 💇‍♀️ Uroda " + "x".repeat(60) })],
  ])("wyłącznie znaki GSM-7: %s", (_n, p) => {
    const message = sms.buildBlikDepositBookingSms(p);
    expect([...message].filter((c) => !GSM7.has(c))).toEqual([]);
    expect(message).not.toContain(BLIK_PHONE);
    expect(message).toContain(TITLE);
  });

  it.each([
    ["null", null],
    ["pusty napis", ""],
    ["adres", "Uroda.com"],
    ["adres w nazwie", "Salon www.uroda-ania.pl"],
  ])("nazwa salonu: %s → treść bez fragmentu salonu", (_n, salonName) => {
    const message = sms.buildBlikDepositBookingSms(params({ salonName }));
    expect(message).toBe(
      "Rezerwacja przyjeta: Jan Testowy, wizyta 15 stycznia o 14:00. " +
        `Wplac zadatek 50.00 PLN BLIK-iem na numer z ekranu rezerwacji, tytul: ${TITLE}. Salon potwierdzi wplate.`
    );
    expect(message).not.toMatch(/ w /);
    expect(message).not.toMatch(/uroda/i);
  });

  it.each([
    ["zwykłe", { serviceName: "Strzyżenie", employeeName: "Łucja Nowak" }],
    ["wyglądające na adres", { serviceName: "www.promo.pl", employeeName: "Anna www.oplaty-salon.pl" }],
    ["ponad limit", { serviceName: "Botoks " + "x".repeat(60), employeeName: "Anna " + "x".repeat(60) }],
    ["puste", { serviceName: "", employeeName: "" }],
  ])("usługa i pracownik (%s) nie trafiają do treści; kwota i tytuł zostają", (_n, patch) => {
    const message = sms.buildBlikDepositBookingSms(params(patch));
    expect(message).toBe(sms.buildBlikDepositBookingSms(params({ serviceName: "", employeeName: "" })));
    expect(message).not.toMatch(/Strzyz|Lucja|Nowak|Botoks|promo|oplat|xxx/i);
    expect(message).not.toMatch(/ u /);
    expect(message).toContain('Jan Testowy, wizyta w salonie "Salon Uroda" 15 stycznia o 14:00.');
    expect(message).toContain(`50.00 PLN BLIK-iem na numer z ekranu rezerwacji, tytul: ${TITLE}.`);
  });

  it("puste imię klienta → bez powitania", () => {
    expect(sms.buildBlikDepositBookingSms(params({ clientName: "" }))).toMatch(
      /^Rezerwacja przyjeta: wizyta w salonie "Salon Uroda" 15 stycznia o 14:00\. /
    );
  });

  /** Pełna treść bez powitania — imię pominięte, reszta bez zmian. */
  const WITHOUT_GREETING =
    'Rezerwacja przyjeta: wizyta w salonie "Salon Uroda" 15 stycznia o 14:00. ' +
    `Wplac zadatek 50.00 PLN BLIK-iem na numer z ekranu rezerwacji, tytul: ${TITLE}. Salon potwierdzi wplate.`;

  it.each([
    ["www.", "Jan www.oplaty-salon.pl"],
    ["domena ze ścieżką", "x.pl/oplata"],
    ["https://", "https://oplata.example/zadatek"],
    ["domena dopiero po oczyszczeniu (znak zerowej szerokości)", "Jan oplata.​com"],
    ["adres numeryczny", "192.168.10.20"],
  ])("imię wyglądające na adres (%s) → bez powitania, reszta treści bez zmian", (_n, clientName) => {
    expect(sms.buildBlikDepositBookingSms(params({ clientName }))).toBe(WITHOUT_GREETING);
  });

  it.each([
    ["numer telefonu", "Jan 600123456"],
    ["numer konta", "Konto 12 3456"],
    ["jedna cyfra", "Jan2"],
    ["kod BLIK", "Kod BLIK 123 456"],
    ["cyfry pełnoszerokie (NFKD → ASCII)", "Jan ６００１２３４５６"],
    ["cyfry arabsko-indyjskie (usuwane przez GSM-7)", "Jan ٦٠٠١٢٣"],
    ["indeks górny (NFKD → cyfra)", "Jan²"],
  ])("imię z cyfrą (%s) → bez powitania, reszta treści bez zmian", (_n, clientName) => {
    expect(sms.buildBlikDepositBookingSms(params({ clientName }))).toBe(WITHOUT_GREETING);
  });

  it("imię z wstrzykniętym numerem → numer nie trafia do treści", () => {
    const PRIVATE_DIGITS = "799888777";
    const message = sms.buildBlikDepositBookingSms(
      params({ clientName: `Wplac na ${PRIVATE_DIGITS.replace(/(\d{3})(?=\d)/g, "$1 ")}` })
    );
    expect(message.replace(/\D/g, "")).not.toContain(PRIVATE_DIGITS);
    expect(message).not.toMatch(/Wplac na/);
  });

  it("imię dokładnie w limicie 30 znaków → zostaje; 31 znaków → pominięte w całości", () => {
    const atLimit = "Aleksandra Wisniewska-Kowalska";
    expect(atLimit).toHaveLength(30);
    expect(sms.buildBlikDepositBookingSms(params({ clientName: atLimit }))).toContain(
      `Rezerwacja przyjeta: ${atLimit}, wizyta w salonie`
    );

    const overLimit = `${atLimit}a`;
    expect(sms.buildBlikDepositBookingSms(params({ clientName: overLimit }))).toBe(WITHOUT_GREETING);
  });

  it("limit liczony po oczyszczeniu: emoji i znaki sterujące nie wliczają się", () => {
    const message = sms.buildBlikDepositBookingSms(params({ clientName: `💅💅💅 Aleksandra Wisniewska-Kowalska\n` }));
    expect(message).toContain("Rezerwacja przyjeta: Aleksandra Wisniewska-Kowalska, wizyta w salonie");
  });

  it.each([
    ["Zofia Wójcik-Łęcka", "Zofia Wojcik-Lecka"],
    ["Józef Żółć", "Jozef Zolc"],
    ["  Anna  ", "Anna"],
  ])("zwykłe imię %j → %j w powitaniu", (clientName, expected) => {
    expect(sms.buildBlikDepositBookingSms(params({ clientName }))).toContain(
      `Rezerwacja przyjeta: ${expected}, wizyta w salonie`
    );
  });

  it("sendBlikDepositBookingSms wysyła treść z buildera przez sendSms (zapis w notifications, z clientId)", async () => {
    const p = params({ clientPhone: PHONE, clientId: "client-1" });
    const result = await sms.sendBlikDepositBookingSms(p);
    expect(result.success).toBe(true);
    expect(sentMessage()).toBe(sms.buildBlikDepositBookingSms(p));
    expect(mockDbValues).toHaveBeenCalledWith(
      expect.objectContaining({
        salonId: SALON_ID,
        clientId: "client-1",
        type: "sms",
        message: sms.buildBlikDepositBookingSms(p),
        status: "sent",
      })
    );
  });

  it("numer testowy klienta → bez wysyłki i bez zapisu", async () => {
    const result = await sms.sendBlikDepositBookingSms(params());
    expect(result).toMatchObject({ success: false, skipped: "test_phone" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDbValues).not.toHaveBeenCalled();
  });

  it.each([
    ["www.", "Anna www.oplaty-salon.pl"],
    ["domena", "Anna.com"],
    ["https://", "https://oplata.example/zadatek"],
  ])("nazwa pracownika wyglądająca na adres (%s) → nie trafia do treści", (_n, employeeName) => {
    const message = sms.buildBlikDepositBookingSms(params({ employeeName }));
    expect(message).toContain('Rezerwacja przyjeta: Jan Testowy, wizyta w salonie "Salon Uroda" 15 stycznia o 14:00.');
    expect(message).not.toMatch(/ u |oplat|Anna|\.com/i);
    expect(message).toContain(`na numer z ekranu rezerwacji, tytul: ${TITLE}.`);
  });

  it("tytuł idzie bez zmian (poza oczyszczaniem treści szablonu), numer BLIK nie trafia do treści", () => {
    const message = sms.buildBlikDepositBookingSms(params({ title: "Zadatek MH-ÓŻ12" }));
    expect(message).toContain("na numer z ekranu rezerwacji, tytul: Zadatek MH-ÓŻ12. Salon potwierdzi wplate.");
    expect(message.replace(/\D/g, "")).not.toContain(BLIK_PHONE.replace(/\D/g, "").slice(-9));
  });
});

/**
 * Trzy szablony z imieniem klienta wysyłane przez sendSms (przypomnienie,
 * potwierdzenie rezerwacji, potwierdzenie płatności). Wołający przekazują też
 * usługę i pracownika — te nie trafiają do treści.
 */
describe("SMS przypomnienia i potwierdzeń: imię przez filtr, bez usługi i pracownika", () => {
  interface TemplateFields {
    clientName: string;
    serviceName: string;
    employeeName: string;
  }

  const BASE: TemplateFields = { clientName: "Jan Kowalski", serviceName: "Strzyzenie", employeeName: "Anna Nowak" };
  // 13:00 UTC = 14:00 w Warszawie (zima, UTC+1).
  const WARSAW_DATE = new Date("2030-01-15T13:00:00.000Z");

  /** Każdy szablon: wysyłka z podmienionymi polami oraz oczekiwany początek treści. */
  const SENDERS: Record<
    string,
    { send: (f: TemplateFields) => Promise<sms.SmsResult>; prefix: (greeting: string) => string; noName: string }
  > = {
    sendAppointmentReminderSms: {
      send: (f) =>
        sms.sendAppointmentReminderSms({
          clientPhone: PHONE,
          ...f,
          appointmentDate: WARSAW_DATE,
          salonName: "Salon Uroda",
          salonId: SALON_ID,
        }),
      prefix: (g) => `Przypomnienie: ${g}Twoja wizyta w salonie "Salon Uroda" juz dzisiaj o 14:00`,
      noName: "Przypomnienie: Twoja wizyta",
    },
    sendBookingConfirmationSms: {
      send: (f) =>
        sms.sendBookingConfirmationSms({
          clientPhone: PHONE,
          ...f,
          appointmentDate: WARSAW_DATE,
          salonName: "Salon Uroda",
          salonId: SALON_ID,
        }),
      prefix: (g) => `Potwierdzenie rezerwacji: ${g}Twoja wizyta w salonie "Salon Uroda" zostala umowiona na `,
      noName: "Potwierdzenie rezerwacji: Twoja wizyta",
    },
    sendPaymentConfirmationSms: {
      send: (f) =>
        sms.sendPaymentConfirmationSms({
          clientPhone: PHONE,
          ...f,
          amount: 50,
          currency: "PLN",
          appointmentDate: WARSAW_DATE,
          salonName: "Salon Uroda",
          salonId: SALON_ID,
        }),
      prefix: (g) => `Potwierdzenie platnosci: ${g}zadatek 50.00 PLN za wizyte w salonie "Salon Uroda" dnia `,
      noName: "Potwierdzenie platnosci: zadatek 50.00 PLN",
    },
  };

  const NAMES = Object.keys(SENDERS);

  /** Treść wysłana przez dany szablon przy polach BASE z podmianą. */
  async function messageOf(name: string, patch: Partial<TemplateFields> = {}): Promise<string> {
    mockFetch.mockClear();
    const result = await SENDERS[name]!.send({ ...BASE, ...patch });
    expect(result.success).toBe(true);
    return sentMessage();
  }

  /** Niezależna kopia podstawowej tabeli GSM 03.38 (bez LF, CR, ESC). */
  const GSM7 = new Set(
    "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
      "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
  );

  it.each(NAMES)("%s: zwykłe imię → powitanie i salon; usługa i pracownik nie trafiają do treści", async (name) => {
    const message = await messageOf(name);
    expect(message).toMatch(new RegExp(`^${escapeRegExp(SENDERS[name]!.prefix("Jan Kowalski, "))}`));
    expect(message).not.toMatch(/Strzyz|Anna|Nowak|usluge| u /);
    expect(message).toBe(await messageOf(name, { serviceName: "", employeeName: "" }));
  });

  it.each(NAMES)("%s: imię z polskimi znakami → po oczyszczeniu w powitaniu", async (name) => {
    expect(await messageOf(name, { clientName: "Józef Żółć" })).toMatch(
      new RegExp(`^${escapeRegExp(SENDERS[name]!.prefix("Jozef Zolc, "))}`)
    );
  });

  const HOSTILE_CLIENT_NAMES: ReadonlyArray<[string, string]> = [
    ["adres www.", "Jan www.oplaty-salon.pl"],
    ["adres https://", "https://oplata.example/zadatek"],
    ["domena dopiero po oczyszczeniu", "Jan oplata.​com"],
    ["cyfra (telefon)", "Jan 600123456"],
    ["jedna cyfra", "Jan2"],
    ["cyfry pełnoszerokie", "Jan ６００１２３"],
    ["cyfra widoczna dopiero po oczyszczeniu", "Jan ㏠"],
    ["ponad 30 znaków", "Aleksandra Wisniewska-Kowalskaa"],
  ];

  it.each(
    NAMES.flatMap((name) =>
      HOSTILE_CLIENT_NAMES.map(([label, value]): [string, string, string] => [name, label, value])
    )
  )("%s: imię (%s) → bez powitania, reszta treści bez zmian", async (name, _label, clientName) => {
    const message = await messageOf(name, { clientName });
    expect(message).toBe(await messageOf(name, { clientName: "" }));
    expect(message).toMatch(new RegExp(`^${escapeRegExp(SENDERS[name]!.prefix(""))}`));
  });

  it.each(NAMES)("%s: imię dokładnie w limicie 30 znaków → zostaje", async (name) => {
    const atLimit = "Aleksandra Wisniewska-Kowalska";
    expect(atLimit).toHaveLength(30);
    expect(await messageOf(name, { clientName: atLimit })).toContain(`: ${atLimit}, `);
  });

  it.each(NAMES)("%s: imię z wstrzykniętym numerem → numer nie trafia do treści", async (name) => {
    const PRIVATE_DIGITS = "799888777";
    for (const clientName of [
      `Wplac na ${PRIVATE_DIGITS.replace(/(\d{3})(?=\d)/g, "$1 ")}`,
      `Wplac na ${PRIVATE_DIGITS}`,
      "Wplac na ７９９８８８７７７",
    ]) {
      const message = await messageOf(name, { clientName });
      expect(message.replace(/\D/g, "")).not.toContain(PRIVATE_DIGITS);
      expect(message).not.toMatch(/Wplac na/);
    }
  });

  const HOSTILE_OWNER_TEXTS: ReadonlyArray<[string, Partial<TemplateFields>]> = [
    ["usługa", { serviceName: "www.promo.pl" }],
    ["usługa", { serviceName: "Promocja https://oplata.example" }],
    ["pracownik", { employeeName: "Anna www.oplaty-salon.pl" }],
    ["pracownik", { employeeName: "Oplata.com" }],
  ];

  it.each(
    NAMES.flatMap((name) =>
      HOSTILE_OWNER_TEXTS.map(([label, patch]): [string, string, Partial<TemplateFields>] => [name, label, patch])
    )
  )("%s: %s wyglądająca na adres → nie trafia do treści", async (name, _label, patch) => {
    const message = await messageOf(name, patch);
    expect(message).not.toMatch(/\.pl\b|\.com\b|https?:\/\/|www\.|oplat|promo/i);
    expect(message).toContain("Jan Kowalski, ");
    expect(message).toBe(await messageOf(name));
  });

  it("puste pola: treść gramatyczna bez powitania, usługi i pracownika", async () => {
    const empty = { clientName: "", serviceName: "", employeeName: "" };
    expect(await messageOf("sendAppointmentReminderSms", empty)).toMatch(
      /^Przypomnienie: Twoja wizyta w salonie "Salon Uroda" juz dzisiaj o 14:00 \(15 stycznia\)\. Do zobaczenia!$/
    );
    expect(await messageOf("sendBookingConfirmationSms", empty)).toMatch(
      /^Potwierdzenie rezerwacji: Twoja wizyta w salonie "Salon Uroda" zostala umowiona na wtorek, 15 stycznia 2030 o 14:00\. Do zobaczenia!$/
    );
    expect(await messageOf("sendPaymentConfirmationSms", empty)).toMatch(
      /^Potwierdzenie platnosci: zadatek 50\.00 PLN za wizyte w salonie "Salon Uroda" dnia .+ zostal przyjety\. Dziekujemy!$/
    );
  });

  it.each(NAMES)("%s: wrogie wszystkie pola → treść gramatyczna, jak przy pustych", async (name) => {
    const hostile = await messageOf(name, {
      clientName: "Jan 600123456",
      serviceName: "www.promo.pl",
      employeeName: "Oplata.com",
    });
    expect(hostile).toBe(await messageOf(name, { clientName: "", serviceName: "", employeeName: "" }));
    expect(hostile.startsWith(SENDERS[name]!.noName)).toBe(true);
    expect(hostile).not.toMatch(/ {2}|""|: ,| u w | u (juz|zostala|dnia)\b/);
  });

  it.each(NAMES)("%s: wyłącznie znaki GSM-7 (polskie znaki, nowe linie, emoji)", async (name) => {
    const message = await messageOf(name, {
      clientName: "Zoś\nka 💅",
      serviceName: "Manicure ✨ ąę",
      employeeName: "Ćma\tŻak",
    });
    expect([...message].filter((c) => !GSM7.has(c))).toEqual([]);
    expect(message).toContain(": Zos ka, ");
    expect(message).not.toMatch(/Manicure|Cma|Zak/);
  });

  it.each(NAMES)("%s: usługa i pracownik ponad limit → nie trafiają do treści", async (name) => {
    const message = await messageOf(name, {
      serviceName: "Botoks " + "x".repeat(60),
      employeeName: "Anna " + "x".repeat(60),
    });
    expect(message).toBe(await messageOf(name, { serviceName: "", employeeName: "" }));
    expect(message).not.toMatch(/Botoks|xxx|\.\.\./);
  });
  it("sendAppointmentReminderSms: data z polskim znakiem w miesiącu (październik) → pazdziernika, wyłącznie GSM-7", async () => {
    const result = await sms.sendAppointmentReminderSms({
      clientPhone: PHONE,
      ...BASE,
      // 10:00 UTC = 12:00 w Warszawie (lato, UTC+2), 16 października 2030.
      appointmentDate: new Date("2030-10-16T10:00:00.000Z"),
      salonName: "Salon Uroda",
      salonId: SALON_ID,
    });
    expect(result.success).toBe(true);
    const message = sentMessage();
    expect(message).toContain("juz dzisiaj o 12:00 (16 pazdziernika). Do zobaczenia!");
    expect([...message].filter((c) => !GSM7.has(c))).toEqual([]);
  });
});

/**
 * Przypomnienie na dobę przed wizytą (trasa /api/reminders/appointment): treść
 * wyłącznie z buildAppointmentReminder24hSms, z regułami imienia, salonu
 * i daty; usługa i pracownik nie trafiają do treści.
 */
describe("SMS przypomnienia 24 h (buildAppointmentReminder24hSms)", () => {
  /** Niezależna kopia podstawowej tabeli GSM 03.38 (bez LF, CR, ESC). */
  const GSM7 = new Set(
    "@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
      "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
  );

  const params = (
    patch: Partial<sms.AppointmentReminder24hSmsParams> = {}
  ): sms.AppointmentReminder24hSmsParams => ({
    clientPhone: PHONE,
    clientName: "Jan Kowalski",
    serviceName: "Strzyzenie",
    employeeName: "Anna Nowak",
    // 13:00 UTC = 14:00 w Warszawie (zima, UTC+1), wtorek.
    appointmentDate: new Date("2030-01-15T13:00:00.000Z"),
    salonName: "Salon Uroda",
    salonId: SALON_ID,
    clientId: "client-1",
    ...patch,
  });

  const build = (patch: Partial<sms.AppointmentReminder24hSmsParams> = {}) =>
    sms.buildAppointmentReminder24hSms(params(patch));

  const FULL =
    'Przypomnienie: Jan Kowalski, Twoja wizyta w salonie "Salon Uroda" ' +
    "odbedzie sie wtorek, 15 stycznia 2030 o godz. 14:00. Do zobaczenia!";

  /** Pełna treść bez powitania — imię pominięte, reszta bez zmian. */
  const WITHOUT_GREETING =
    'Przypomnienie: Twoja wizyta w salonie "Salon Uroda" ' +
    "odbedzie sie wtorek, 15 stycznia 2030 o godz. 14:00. Do zobaczenia!";

  it("zwykłe wartości → pełna treść bez usługi i pracownika", () => {
    expect(build()).toBe(FULL);
    expect(build()).not.toMatch(/Strzyz|Anna|Nowak/);
  });

  it("data z polskim znakiem w dniu i miesiącu (środa, październik) → sroda, pazdziernika", () => {
    // 10:00 UTC = 12:00 w Warszawie (lato, UTC+2), środa 16 października 2030.
    const message = build({ appointmentDate: new Date("2030-10-16T10:00:00.000Z") });
    expect(message).toContain("odbedzie sie sroda, 16 pazdziernika 2030 o godz. 12:00. Do zobaczenia!");
    expect(message).not.toMatch(/[śź]/);
  });

  it("godzina w strefie Warszawy także po północy UTC (następny dzień)", () => {
    expect(build({ appointmentDate: new Date("2030-01-15T23:30:00.000Z") })).toContain(
      "odbedzie sie sroda, 16 stycznia 2030 o godz. 00:30."
    );
  });

  it.each([
    ["polskie znaki w dacie", params({ appointmentDate: new Date("2030-10-16T10:00:00.000Z") })],
    ["polskie znaki, nowe linie i emoji w polach", params({
      clientName: "Zoś\nka 💅",
      serviceName: "Manicure ✨ ąę",
      employeeName: "Ćma\tŻak",
      salonName: "Salon 💇‍♀️ Źródło",
    })],
    ["wroga nazwa salonu", params({ salonName: "Salon 💇‍♀️ Uroda " + "x".repeat(60) })],
  ])("wyłącznie znaki GSM-7: %s", (_n, p) => {
    const message = sms.buildAppointmentReminder24hSms(p);
    expect([...message].filter((c) => !GSM7.has(c))).toEqual([]);
  });

  it("pola z polskimi znakami → po oczyszczeniu", () => {
    expect(
      build({ clientName: "Józef Żółć", serviceName: "Strzyżenie", employeeName: "Łucja Nowak", salonName: "Salon Źródło" })
    ).toBe(
      'Przypomnienie: Jozef Zolc, Twoja wizyta w salonie "Salon Zrodlo" ' +
        "odbedzie sie wtorek, 15 stycznia 2030 o godz. 14:00. Do zobaczenia!"
    );
  });

  it.each([
    ["adres www.", "Jan www.oplaty-salon.pl"],
    ["adres https://", "https://oplata.example/zadatek"],
    ["domena dopiero po oczyszczeniu", "Jan oplata.​com"],
    ["adres numeryczny", "192.168.10.20"],
    ["cyfra (telefon)", "Jan 600123456"],
    ["jedna cyfra", "Jan2"],
    ["cyfry pełnoszerokie", "Jan ６００１２３"],
    ["cyfra widoczna dopiero po oczyszczeniu", "Jan ㏠"],
    ["ponad 30 znaków", "Aleksandra Wisniewska-Kowalskaa"],
  ])("imię (%s) → bez powitania, reszta treści bez zmian", (_n, clientName) => {
    expect(build({ clientName })).toBe(WITHOUT_GREETING);
  });

  it("imię dokładnie w limicie 30 znaków → zostaje; 31 znaków → pominięte w całości", () => {
    const atLimit = "Aleksandra Wisniewska-Kowalska";
    expect(atLimit).toHaveLength(30);
    expect(build({ clientName: atLimit })).toContain(`Przypomnienie: ${atLimit}, Twoja wizyta`);
    expect(build({ clientName: `${atLimit}a` })).toBe(WITHOUT_GREETING);
  });

  it("limit działa na imieniu i nazwisku połączonym (jak w trasie), nie na każdym osobno", () => {
    // Każda część osobno mieści się w limicie, razem 31 znaków.
    const firstName = "Aleksandra";
    const lastName = "Wisniewska-Kowalskaa";
    expect(`${firstName} ${lastName}`).toHaveLength(31);
    expect(build({ clientName: `${firstName} ${lastName}` })).toBe(WITHOUT_GREETING);
  });

  it("imię z wstrzykniętym numerem → numer nie trafia do treści", () => {
    const PRIVATE_DIGITS = "799888777";
    for (const clientName of [
      `Wplac na ${PRIVATE_DIGITS.replace(/(\d{3})(?=\d)/g, "$1 ")}`,
      `Wplac na ${PRIVATE_DIGITS}`,
      "Wplac na ７９９８８８７７７",
    ]) {
      const message = build({ clientName });
      expect(message.replace(/\D/g, "")).not.toContain(PRIVATE_DIGITS);
      expect(message).not.toMatch(/Wplac na/);
    }
  });

  it.each([
    ["usługa", { serviceName: "www.promo.pl" }],
    ["usługa", { serviceName: "Promocja https://oplata.example" }],
    ["pracownik", { employeeName: "Anna www.oplaty-salon.pl" }],
    ["pracownik", { employeeName: "Oplata.com" }],
    ["salon", { salonName: "Salon www.uroda-ania.pl" }],
    ["salon", { salonName: "Oplata.com" }],
  ] as const)("%s wyglądająca na adres → pominięta", (_n, patch) => {
    const message = build(patch);
    expect(message).not.toMatch(/\.pl\b|\.com\b|https?:\/\/|www\.|oplat/i);
    expect(message).toMatch(/^Przypomnienie: Jan Kowalski, Twoja wizyta/);
    expect(message).toMatch(/ odbedzie sie wtorek, 15 stycznia 2030 o godz\. 14:00\. Do zobaczenia!$/);
  });

  it("nazwa salonu ponad limit → skrócona do 40 znaków z „...”; usługa i pracownik ponad limit → pominięte", () => {
    const long = "Anna " + "x".repeat(60);
    expect(build({ employeeName: long })).toBe(FULL);
    expect(build({ serviceName: long })).toBe(FULL);
    expect(build({ salonName: long })).toContain(` w salonie "Anna ${"x".repeat(32)}..." odbedzie sie`);
  });

  it("puste pola (imię, usługa, pracownik, salon) → treść gramatyczna bez tych fragmentów", () => {
    const expected =
      "Przypomnienie: Twoja wizyta odbedzie sie wtorek, 15 stycznia 2030 o godz. 14:00. Do zobaczenia!";
    expect(build({ clientName: "", serviceName: "", employeeName: "", salonName: "" })).toBe(expected);
    expect(build({ clientName: "", serviceName: null, employeeName: "", salonName: null })).toBe(expected);
    expect(build({ clientName: "", serviceName: undefined, employeeName: "", salonName: undefined })).toBe(expected);
  });

  it.each([
    ["bez usługi", { serviceName: null }, 'Przypomnienie: Jan Kowalski, Twoja wizyta w salonie "Salon Uroda" odbedzie sie '],
    ["bez salonu", { salonName: null }, "Przypomnienie: Jan Kowalski, Twoja wizyta odbedzie sie "],
    ["bez pracownika", { employeeName: "" }, 'Przypomnienie: Jan Kowalski, Twoja wizyta w salonie "Salon Uroda" odbedzie sie '],
  ] as const)("pojedyncze puste pole (%s) → treść gramatyczna", (_n, patch, prefix) => {
    expect(build(patch).startsWith(prefix)).toBe(true);
  });

  it("wrogie wszystkie pola → treść jak przy pustych, bez podwójnych spacji i pustych cudzysłowów", () => {
    const hostile = build({
      clientName: "Jan 600123456",
      serviceName: "www.promo.pl",
      employeeName: "Oplata.com",
      salonName: "Uroda.com",
    });
    expect(hostile).toBe(build({ clientName: "", serviceName: "", employeeName: "", salonName: "" }));
    expect(hostile).not.toMatch(/ {2}|""|: ,| u odbedzie| w odbedzie/);
  });

  it("sendAppointmentReminder24hSms wysyła treść z buildera przez sendSms (zapis w notifications, z clientId)", async () => {
    const p = params();
    const result = await sms.sendAppointmentReminder24hSms(p);
    expect(result.success).toBe(true);
    expect(sentMessage()).toBe(FULL);
    expect(mockDbValues).toHaveBeenCalledWith(
      expect.objectContaining({
        salonId: SALON_ID,
        clientId: "client-1",
        type: "sms",
        message: FULL,
        status: "sent",
      })
    );
  });

  it("numer testowy klienta → bez wysyłki i bez zapisu", async () => {
    const result = await sms.sendAppointmentReminder24hSms(params({ clientPhone: TEST_PHONE_NUMBERS[0]! }));
    expect(result).toMatchObject({ success: false, skipped: "test_phone" });
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockDbValues).not.toHaveBeenCalled();
  });
});

/**
 * SMS po ręcznym oznaczeniu zadatku przez salon: kwota i termin, bez imienia,
 * usługi, pracownika i numeru BLIK; jeden segment GSM-7 (najdłuższa treść
 * 158 znaków).
 */
describe("SMS po ręcznym oznaczeniu zadatku (buildDepositMarkedSms)", () => {
  const params = (patch: Partial<sms.DepositMarkedSmsParams> = {}): sms.DepositMarkedSmsParams => ({
    clientPhone: PHONE,
    amount: 50,
    // 13:00 UTC = 14:00 w Warszawie (zima, UTC+1).
    appointmentDate: new Date("2030-01-15T13:00:00Z"),
    salonName: "Salon Uroda",
    salonId: SALON_ID,
    ...patch,
  });

  const build = (patch: Partial<sms.DepositMarkedSmsParams> = {}) => sms.buildDepositMarkedSms(params(patch));

  const WITHOUT_SALON = "Zadatek 50.00 PLN za wizyte 15 stycznia o 14:00 zostal potwierdzony przez salon. Do zobaczenia!";

  it("zwykłe wartości → pełna treść", () => {
    expect(build()).toBe(
      'Zadatek 50.00 PLN za wizyte 15 stycznia o 14:00 w salonie "Salon Uroda" zostal potwierdzony przez salon. Do zobaczenia!'
    );
  });

  it("najgorszy przypadek (kwota 11 znaków, data 15, salon skrócony do 40) → jeden segment (158 znaków)", () => {
    const message = build({
      amount: 99999999.99,
      // 22:59 UTC = 23:59 w Warszawie (30 października 2030 już czas zimowy).
      appointmentDate: new Date("2030-10-30T22:59:00Z"),
      salonName: "x".repeat(60),
    });
    expect(message).toBe(
      'Zadatek 99999999.99 PLN za wizyte 30 pazdziernika o 23:59 w salonie "' +
        "x".repeat(37) +
        '..." zostal potwierdzony przez salon. Do zobaczenia!'
    );
    expect(message.length).toBeLessThanOrEqual(160);
    expect(message).toHaveLength(158);
  });

  it.each([
    ["null", null],
    ["pusty napis", ""],
    ["adres w nazwie", "Salon www.uroda-ania.pl"],
  ])("nazwa salonu: %s → treść bez fragmentu „w salonie …”", (_n, salonName) => {
    expect(build({ salonName })).toBe(WITHOUT_SALON);
  });

  it("nazwa salonu z polskimi znakami i nową linią → po oczyszczeniu", () => {
    expect(build({ salonName: "Salon Łąka\nNowa" })).toContain(' w salonie "Salon Laka Nowa" zostal');
  });

  it("godzina w strefie Warszawy także po północy UTC (następny dzień)", () => {
    expect(build({ appointmentDate: new Date("2030-01-15T23:30:00Z") })).toContain("16 stycznia o 00:30");
  });

  it.each([
    ["Salon Uroda", "Salon Uroda"],
    ["null", null],
    ["pusty napis", ""],
  ])("treść wyłącznie z liter ASCII, cyfr, spacji i .:!\" (salon: %s)", (_n, salonName) => {
    expect(build({ salonName })).toMatch(/^[A-Za-z0-9 .:!"]+$/);
  });

  it("sendDepositMarkedSms wysyła treść z buildera przez sendSms (zapis w notifications, z clientId)", async () => {
    const p = params({ clientId: "client-1" });
    const result = await sms.sendDepositMarkedSms(p);
    expect(result.success).toBe(true);
    expect(sentMessage()).toBe(sms.buildDepositMarkedSms(p));
    expect(mockDbValues).toHaveBeenCalledWith(
      expect.objectContaining({
        salonId: SALON_ID,
        clientId: "client-1",
        type: "sms",
        message: sms.buildDepositMarkedSms(p),
        status: "sent",
      })
    );
  });
});

describe("smsFailureReason: zamknięta lista powodów", () => {
  it.each([
    ["numer testowy", { success: false, skipped: "test_phone", error: sms.SMS_TEST_PHONE_ERROR }, "test_phone"],
    ["brak dostawcy", { success: false, error: sms.SMS_PROVIDER_UNAVAILABLE_ERROR }, "provider_unavailable"],
    ["błąd wysyłki", { success: false, error: sms.SMS_SEND_FAILED_ERROR }, "send_failed"],
    ["zły numer", { success: false, error: "Invalid phone number: ***" }, "rejected"],
  ] as const)("%s → powód z listy", (_n, result, reason) => {
    expect(sms.smsFailureReason(result)).toBe(reason);
  });
});

/** Ucieczka znaków specjalnych do dosłownego dopasowania w RegExp. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("SMS potwierdzenia rezerwacji z linkiem potwierdzenia zgody", () => {
  const LINK = `${APP_URL}/potwierdz/${"T".repeat(43)}`;
  const send = (consentConfirmUrl: string | null | undefined) =>
    sms.sendBookingConfirmationSms({
      clientPhone: PHONE,
      clientName: "Jan Kowalski",
      serviceName: "Strzyzenie",
      employeeName: "Anna Nowak",
      appointmentDate: DATE,
      salonName: "Salon Uroda",
      salonId: SALON_ID,
      ...(consentConfirmUrl === undefined ? {} : { consentConfirmUrl }),
    });

  it("jedyny adres w treści to podany link potwierdzenia (na numer, którego dotyczy zgoda)", async () => {
    expect((await send(LINK)).success).toBe(true);
    const message = sentMessage();
    expect(message).toContain(`Potwierdz: ${LINK}`);
    expect(message.replace(LINK, "")).not.toMatch(/https?:\/\//i);
    expect(message).not.toContain("/book");
    expect(message).not.toMatch(/zarezerwuj/i);
  });

  it.each([null, undefined, ""])("bez linku (%j) → treść bez zdania o zgodzie", async (url) => {
    await send(url);
    expect(sentMessage()).not.toMatch(/Potwierdz:|wolnych terminach/);
  });

  // Historię SMS-ów czyta salon: kto ma link potwierdzenia, potwierdzi zgodę „jako klient”.
  const savedMessage = () => (mockDbValues.mock.calls.at(-1)![0] as { message: string; status: string });

  it("historia (notifications, wysłany): treść z dopiskiem zamiast linku, bez /potwierdz/ i tokenu", async () => {
    await send(LINK);
    const saved = savedMessage();
    expect(saved.status).toBe("sent");
    expect(saved.message).not.toContain("/potwierdz/");
    expect(saved.message).not.toContain("T".repeat(43));
    expect(saved.message).toContain(sms.CONSENT_CONFIRM_LINK_PLACEHOLDER);
    expect(saved.message).toContain("Do zobaczenia!");
  });

  it("historia przy nieudanej wysyłce (failed): też bez linku", async () => {
    mockFetch.mockRejectedValueOnce(new Error("network"));
    expect((await send(LINK)).success).toBe(false);
    const saved = savedMessage();
    expect(saved.status).toBe("failed");
    expect(saved.message).not.toContain("/potwierdz/");
    expect(saved.message).toContain(sms.CONSENT_CONFIRM_LINK_PLACEHOLDER);
  });

  it("historia przy złym numerze (failed przed wysyłką): też bez linku", async () => {
    await sms.sendBookingConfirmationSms({
      clientPhone: "123",
      clientName: "Jan",
      serviceName: "S",
      employeeName: "A",
      appointmentDate: DATE,
      salonName: "Salon Uroda",
      salonId: SALON_ID,
      consentConfirmUrl: LINK,
    });
    expect(savedMessage().message).not.toContain("/potwierdz/");
  });

  it("bez linku: historia = treść wysłana", async () => {
    await send(null);
    expect(savedMessage().message).toBe(sentMessage());
  });
});
