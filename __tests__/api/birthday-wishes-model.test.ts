/**
 * Życzenia urodzinowe (cron `POST /api/notifications/birthday`) z modelem
 * z `getChatModel()` (tu `MockLanguageModelV2`).
 *
 * - plan Pro i działający model → życzenia od modelu + link do rezerwacji;
 * - bez planu Pro → szablon, konfiguracja modelu nieczytana;
 * - brak konfiguracji, błąd dostawcy, filtr treści albo zbyt krótka
 *   odpowiedź → szablon (200), log bez komunikatu dostawcy i treści życzeń.
 *
 * Moduł jest zamrożony — tu z flagą włączoną; zamrożenie sprawdza
 * frozen-routes-guard, zapytania w bramie salonu p5a2-notifications-salon-gateway.
 */
import { MockLanguageModelV2 } from "ai/test";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { POST } from "@/app/api/notifications/birthday/route";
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
    info: vi.fn(),
    warn: (...a: unknown[]) => m.loggerWarn(...a),
    error: (...a: unknown[]) => m.loggerError(...a),
  },
}));

const SALON = "00000000-0000-4000-8000-00000000000a";
const AI_WISHES = "Droga Alu, wszystkiego najlepszego! Czekamy z rabatem 10%.";
const TEMPLATE =
  "Wszystkiego najlepszego z okazji urodzin, Ala! Salon A zyczy Ci wspanialego dnia! " +
  "Z tej okazji przygotowalismy dla Ciebie 10% rabatu na nastepna wizyte. Zapraszamy!";

let model: MockLanguageModelV2;

type Inserted = { clientId: string; message: string };

/**
 * Pierwsze `raw` — odczyty bramy (gotowy wynik); drugie — insert: funkcja
 * trasy dostaje atrapę tx, która zwraca zapisane wartości jako wiersze.
 */
function mockReads(clientsToday: Array<{ id: string; firstName: string }>) {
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
      salon: { name: "Salon A", settingsJson: { birthdayGift: { discountPercentage: 10 } } },
      birthdayClients: clientsToday.map((c) => ({
        ...c,
        lastName: "Nowak",
        phone: "+48500100200",
        email: null,
        birthday: "1990-01-01",
      })),
      alreadyNotifiedIds: new Set<string>(),
    })
    .mockImplementationOnce(async (fn: (tx: typeof insertTx) => unknown) => fn(insertTx));
}

beforeEach(() => {
  vi.clearAllMocks();
  model = textModel(AI_WISHES);
  m.getChatModel.mockImplementation(() => model as unknown as LanguageModel);
  m.isProPlan.mockResolvedValue(true);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.invalid");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

/** Wywołuje trasę dla podanych klientów z urodzinami dziś. */
async function send(clientsToday = [{ id: "c-1", firstName: "Ala" }], handler = POST) {
  mockReads(clientsToday);
  const res = await handler(
    createMockRequest("http://localhost/api/notifications/birthday", {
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

const BOOKING = ` Zarezerwuj wizyte: https://app.example.invalid/salons/${SALON}/book`;

describe("notifications/birthday — życzenia z modelu Vertex", () => {
  it("plan Pro: życzenia od modelu i link do rezerwacji", async () => {
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(m.getChatModel).toHaveBeenCalledTimes(1);
    expect(body.data.notifications[0]!.message).toBe(AI_WISHES + BOOKING);
    const { prompt } = sentRequest(model);
    expect(prompt).toContain("klienta Ala salonu Salon A");
    expect(prompt).toContain(TEMPLATE);
    // Tokeny myślenia liczą się do limitu wyjścia.
    expect(model.doGenerateCalls[0]!.maxOutputTokens).toBe(500);
  });

  it("jeden model na cały request przy wielu klientach", async () => {
    const { body } = await send([
      { id: "c-1", firstName: "Ala" },
      { id: "c-2", firstName: "Ola" },
    ]);
    expect(m.getChatModel).toHaveBeenCalledTimes(1);
    expect(model.doGenerateCalls).toHaveLength(2);
    expect(body.data.notificationsSent).toBe(2);
  });

  it("bez planu Pro: szablon, konfiguracja modelu nieczytana", async () => {
    m.isProPlan.mockResolvedValue(false);
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
  });

  it("brak konfiguracji modelu: szablon zapasowy, 200", async () => {
    m.getChatModel.mockImplementation(() => {
      throw new AIUnavailableError("missing_project");
    });
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ code: "AI_UNAVAILABLE", reason: "missing_project", salonId: SALON }),
    );
  });

  it("błąd dostawcy: szablon, log bez komunikatu dostawcy i treści życzeń", async () => {
    model = failingModel(providerError(500));
    const { status, body } = await send();
    expect(status).toBe(200);
    expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ code: "AI_PROVIDER_ERROR", feature: "birthday_wishes" }),
    );
    const logged = JSON.stringify([...m.loggerWarn.mock.calls, ...m.loggerError.mock.calls]);
    expect(logged).not.toContain("znacznik-bledu-dostawcy");
    expect(logged).not.toContain("Wszystkiego najlepszego");
  });

  it("błąd dla jednego klienta nie zmienia życzeń drugiego", async () => {
    const ok = textModel(AI_WISHES);
    let call = 0;
    model = new MockLanguageModelV2({
      doGenerate: async (options) => {
        call += 1;
        if (call === 1) throw providerError(500);
        return ok.doGenerate(options);
      },
    });
    const { body } = await send([
      { id: "c-1", firstName: "Ala" },
      { id: "c-2", firstName: "Ola" },
    ]);
    expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
    expect(body.data.notifications[1]!.message).toBe(AI_WISHES + BOOKING);
  });

  it("filtr treści dostawcy: szablon zamiast zablokowanej odpowiedzi", async () => {
    model = textModel("czesciowe zyczenia od modelu", "content-filter");
    const { body } = await send();
    expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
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
      return (await import("@/app/api/notifications/birthday/route")).POST;
    }

    afterEach(() => {
      // Przywraca atrapy z początku pliku (doUnmock zdjąłby też vi.mock).
      vi.doUnmock("ai");
      vi.doMock("@/lib/ai/model", modelMock);
      vi.resetModules();
    });

    it("moduł modelu się nie ładuje: szablon dla wszystkich, 200, log bez komunikatu", async () => {
      const handler = await routeWithBrokenImport("@/lib/ai/model");
      const { status, body } = await send(
        [
          { id: "c-1", firstName: "Ala" },
          { id: "c-2", firstName: "Ola" },
        ],
        handler,
      );
      expect(status).toBe(200);
      expect(body.data.notificationsSent).toBe(2);
      expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
      expect(body.data.notifications[1]!.message).toBe(TEMPLATE.replace("Ala", "Ola") + BOOKING);
      expect(m.getChatModel).not.toHaveBeenCalled();
      expect(m.loggerWarn).toHaveBeenCalledWith(
        "[AI] Model call failed",
        expect.objectContaining({ feature: "birthday_wishes", code: "AI_UNAVAILABLE", salonId: SALON }),
      );
      const logged = JSON.stringify([...m.loggerWarn.mock.calls, ...m.loggerError.mock.calls]);
      expect(logged).not.toContain("znacznik-ladowania");
    });

    it("paczka ai się nie ładuje: szablon, log przez wspólną tabelę", async () => {
      const handler = await routeWithBrokenImport("ai");
      const { status, body } = await send(undefined, handler);
      expect(status).toBe(200);
      expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
      expect(m.loggerWarn).toHaveBeenCalledWith(
        "[AI] Model call failed",
        expect.objectContaining({ feature: "birthday_wishes", code: "AI_PROVIDER_ERROR" }),
      );
      const logged = JSON.stringify([...m.loggerWarn.mock.calls, ...m.loggerError.mock.calls]);
      expect(logged).not.toContain("znacznik-ladowania");
    });
  });

  it("zbyt krótka odpowiedź modelu: szablon", async () => {
    model = textModel("Sto lat!");
    const { body } = await send();
    // Model z atrapy naprawdę odpowiedział (atrapy po testach ładowania wróciły).
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(body.data.notifications[0]!.message).toBe(TEMPLATE + BOOKING);
  });
});
