/**
 * Wiadomości „tęsknimy” (cron `POST /api/notifications/we-miss-you`) z modelem
 * z `getChatModel()` (tu `MockLanguageModelV2`).
 *
 * - plan Pro i działający model → wiadomość od modelu + link do rezerwacji;
 * - bez planu Pro → szablon, konfiguracja modelu nieczytana;
 * - brak konfiguracji, błąd dostawcy, filtr treści, zbyt krótka odpowiedź albo
 *   błąd ładowania modułów AI → szablon (200), log bez komunikatu dostawcy,
 *   treści wiadomości i danych klienta.
 *
 * Moduł jest zamrożony — tu z flagą włączoną; zamrożenie (404, model nie
 * wołany) sprawdza frozen-routes-guard, zapytania w bramie salonu
 * p5a2-notifications-salon-gateway.
 */
import { MockLanguageModelV2 } from "ai/test";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/notifications/we-miss-you/route";
import { AIUnavailableError } from "@/lib/ai/model";
import { failingModel, providerError, sentRequest, textModel } from "./ai-text-model";
import { createMockRequest } from "./helpers";
import type { LanguageModel } from "ai";

const m = vi.hoisted(() => ({
  raw: vi.fn(),
  isProPlan: vi.fn(),
  getChatModel: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
  loggerInfo: vi.fn(),
}));

vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "clientMarketing" ? false : actual.isModuleFrozen(key),
  };
});
vi.mock("@/lib/auth-middleware", () => ({ requireCronSecret: async () => null }));
vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (...a: unknown[]) => m.raw(...a) }),
}));
vi.mock("@/lib/subscription", () => ({ isProPlan: (...a: unknown[]) => m.isProPlan(...a) }));
/** Atrapa modułu modelu; ta sama fabryka wraca po testach z vi.doMock. */
const modelMock = vi.hoisted(() => async (importActual: () => Promise<unknown>) => ({
  ...((await importActual()) as typeof import("@/lib/ai/model")),
  getChatModel: (...a: unknown[]) => m.getChatModel(...a),
}));
vi.mock("@/lib/ai/model", modelMock);
vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: (...a: unknown[]) => m.loggerInfo(...a),
    warn: (...a: unknown[]) => m.loggerWarn(...a),
    error: (...a: unknown[]) => m.loggerError(...a),
  },
}));

const SALON = "00000000-0000-4000-8000-00000000000b";
const AI_MESSAGE = "Alu, brakuje nam Ciebie w Salonie A! Wpadnij na kawe i nowa fryzure.";
/** Szablon domyślny trasy po podstawieniu imienia, salonu i liczby dni. */
const template = (firstName: string, days: number) =>
  `Czesc ${firstName}! Dawno Cie u nas nie widzielismy w Salon A. Minelo juz ${days} dni od Twojej ostatniej wizyty. Tesknimy! Zarezerwuj wizyte i wroc do nas.`;
const BOOKING = ` Zarezerwuj teraz: https://app.example.invalid/salons/${SALON}/book`;

let model: MockLanguageModelV2;

type Inserted = { clientId: string; message: string };
type InactiveClient = { id: string; firstName: string; daysSinceVisit: number };

/**
 * Pierwsze `raw` — odczyty bramy (gotowy wynik); drugie — insert: funkcja
 * trasy dostaje atrapę tx, która zwraca zapisane wartości jako wiersze.
 */
function mockReads(inactive: InactiveClient[]) {
  const insertTx = {
    insert: () => ({
      values: (values: Inserted[]) => ({
        returning: async () => values.map((v, i) => ({ id: `n-${i}`, ...v })),
      }),
    }),
  };
  m.raw.mockReset();
  m.raw
    .mockResolvedValueOnce({
      salon: { name: "Salon A", settingsJson: {} },
      savedSettings: {},
      inactiveClients: inactive.map((c) => ({
        ...c,
        lastName: "Nowak",
        phone: "+48500100200",
        email: null,
        lastVisitDate: "2026-09-01",
      })),
      recentlyNotifiedIds: new Set<string>(),
    })
    .mockImplementationOnce(async (fn: (tx: typeof insertTx) => unknown) => fn(insertTx));
}

beforeEach(() => {
  vi.clearAllMocks();
  model = textModel(AI_MESSAGE);
  m.getChatModel.mockImplementation(() => model as unknown as LanguageModel);
  m.isProPlan.mockResolvedValue(true);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const ALA: InactiveClient = { id: "c-1", firstName: "Ala", daysSinceVisit: 45 };
const OLA: InactiveClient = { id: "c-2", firstName: "Ola", daysSinceVisit: 60 };

/** Wywołuje trasę dla podanych nieaktywnych klientów. */
async function send(inactive: InactiveClient[] = [ALA], handler = POST) {
  mockReads(inactive);
  const res = await handler(
    createMockRequest("http://localhost/api/notifications/we-miss-you", {
      method: "POST",
      body: { salonId: SALON },
    }),
  );
  const body = (await res.json()) as {
    success: boolean;
    data: { notificationsSent: number; notifications: Array<{ message: string }> };
  };
  return { status: res.status, body };
}

/** Wszystkie wywołania loggera jako jeden tekst (do sprawdzenia, czego w logu nie ma). */
const loggedText = () =>
  JSON.stringify([...m.loggerWarn.mock.calls, ...m.loggerError.mock.calls, ...m.loggerInfo.mock.calls]);

describe("notifications/we-miss-you — wiadomość z modelu Vertex", () => {
  it("plan Pro: wiadomość od modelu, link do rezerwacji, limit wyjścia z zapasem na myślenie", async () => {
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(m.getChatModel).toHaveBeenCalledTimes(1);
    expect(body.data.notifications[0]!.message).toBe(AI_MESSAGE + BOOKING);
    const { prompt } = sentRequest(model);
    expect(prompt).toContain("klienta Ala salonu Salon A");
    expect(prompt).toContain("od 45 dni");
    expect(prompt).toContain(template("Ala", 45));
    // Tokeny myślenia liczą się do limitu wyjścia.
    expect(model.doGenerateCalls[0]!.maxOutputTokens).toBeGreaterThanOrEqual(500);
  });

  it("jeden model na cały request przy wielu klientach", async () => {
    const { body } = await send([ALA, OLA]);
    expect(m.getChatModel).toHaveBeenCalledTimes(1);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(body.data.notificationsSent).toBe(2);
  });

  it("bez planu Pro: szablon, konfiguracja modelu nieczytana", async () => {
    m.isProPlan.mockResolvedValue(false);
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
  });

  it("błąd sprawdzenia planu: szablon, model nie wołany", async () => {
    m.isProPlan.mockRejectedValue(new Error("db down"));
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
  });

  it("brak konfiguracji modelu: szablon dla wszystkich, 200, jeden log", async () => {
    m.getChatModel.mockImplementation(() => {
      throw new AIUnavailableError("missing_project");
    });
    const { status, body } = await send([ALA, OLA]);
    expect(status).toBe(200);
    expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
    expect(body.data.notifications[1]!.message).toBe(template("Ola", 60) + BOOKING);
    expect(m.loggerWarn).toHaveBeenCalledTimes(1);
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({
        code: "AI_UNAVAILABLE",
        reason: "missing_project",
        feature: "we_miss_you",
        salonId: SALON,
      }),
    );
  });

  it("błąd dostawcy: szablon, log bez komunikatu dostawcy, treści i danych klienta", async () => {
    model = failingModel(providerError(500));
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ code: "AI_PROVIDER_ERROR", feature: "we_miss_you" }),
    );
    const logged = loggedText();
    expect(logged).not.toContain("znacznik-bledu-dostawcy");
    expect(logged).not.toContain("Dawno Cie");
    expect(logged).not.toContain("Ala");
    expect(logged).not.toContain("+48500100200");
  });

  it("błąd dla jednego klienta nie zmienia wiadomości drugiego", async () => {
    const ok = textModel(AI_MESSAGE);
    let call = 0;
    model = new MockLanguageModelV2({
      doGenerate: async (options) => {
        call += 1;
        if (call === 1) throw providerError(500);
        return ok.doGenerate(options);
      },
    });
    const { body } = await send([ALA, OLA]);
    expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
    expect(body.data.notifications[1]!.message).toBe(AI_MESSAGE + BOOKING);
  });

  it("filtr treści dostawcy: szablon zamiast zablokowanej odpowiedzi", async () => {
    model = textModel("czesciowa wiadomosc od modelu", "content-filter");
    const { body } = await send();
    expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
  });

  describe("błąd ładowania modułów AI (import dynamiczny)", () => {
    /**
     * Świeża kopia trasy, w której podany moduł rzuca przy imporcie. Moduł
     * modelu sam importuje `ai`, więc dla `ai` ładujemy go wcześniej — trasa
     * dostaje działający moduł modelu i niedziałającą paczkę `ai`.
     */
    async function routeWithBrokenImport(specifier: string) {
      vi.resetModules();
      if (specifier === "ai") await import("@/lib/ai/model");
      vi.doMock(specifier, () => {
        throw new Error("znacznik-ladowania Anna Kowalska");
      });
      return (await import("@/app/api/notifications/we-miss-you/route")).POST;
    }

    afterEach(() => {
      // Przywraca atrapy z początku pliku (doUnmock zdjąłby też vi.mock).
      vi.doUnmock("ai");
      vi.doMock("@/lib/ai/model", modelMock);
      vi.resetModules();
    });

    it("moduł modelu się nie ładuje: szablon dla wszystkich, 200, log bez komunikatu", async () => {
      const handler = await routeWithBrokenImport("@/lib/ai/model");
      const { status, body } = await send([ALA, OLA], handler);
      expect(status).toBe(200);
      expect(body.data.notificationsSent).toBe(2);
      expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
      expect(body.data.notifications[1]!.message).toBe(template("Ola", 60) + BOOKING);
      expect(m.getChatModel).not.toHaveBeenCalled();
      expect(m.loggerWarn).toHaveBeenCalledWith(
        "[AI] Model call failed",
        expect.objectContaining({ feature: "we_miss_you", code: "AI_UNAVAILABLE", salonId: SALON }),
      );
      expect(loggedText()).not.toContain("znacznik-ladowania");
    });

    it("paczka ai się nie ładuje: szablon, log przez wspólną tabelę", async () => {
      const handler = await routeWithBrokenImport("ai");
      const { status, body } = await send(undefined, handler);
      expect(status).toBe(200);
      expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
      expect(m.loggerWarn).toHaveBeenCalledWith(
        "[AI] Model call failed",
        expect.objectContaining({ feature: "we_miss_you", code: "AI_PROVIDER_ERROR" }),
      );
      expect(loggedText()).not.toContain("znacznik-ladowania");
    });
  });

  it("zbyt krótka odpowiedź modelu: szablon", async () => {
    model = textModel("Wroc!");
    const { body } = await send();
    // Model z atrapy naprawdę odpowiedział (atrapy po testach ładowania wróciły).
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(body.data.notifications[0]!.message).toBe(template("Ala", 45) + BOOKING);
  });

  it("brak nieaktywnych klientów: 200, model nie wołany", async () => {
    const { status, body } = await send([]);
    expect(status).toBe(200);
    expect(body.data.notificationsSent).toBe(0);
    expect(m.getChatModel).not.toHaveBeenCalled();
  });
});
