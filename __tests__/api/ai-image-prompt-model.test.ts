/**
 * Polecenie do grafiki pisane przez model językowy: generowanie obrazu
 * (autoPrompt), baner promocji i ilustracja usługi.
 *
 * Model tekstowy pochodzi z `getChatModel()` (tu `MockLanguageModelV2`);
 * samo generowanie obrazu (Imagen) jest atrapą. Moduł grafik jest zamrożony —
 * tu z flagą włączoną, zamrożenie sprawdza frozen-routes-guard.
 *
 * - brak konfiguracji modelu → 503 AI_UNAVAILABLE przed odczytem salonu
 *   i bez generowania obrazu;
 * - błąd dostawcy, filtr treści albo pusta odpowiedź → polecenie zapasowe,
 *   obraz powstaje, log bez komunikatu dostawcy.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST as banner } from "@/app/api/ai/image/banner/route";
import { POST as generate } from "@/app/api/ai/image/generate/route";
import { POST as illustration } from "@/app/api/ai/image/service-illustration/route";
import { AIUnavailableError, AI_ERROR_MESSAGES } from "@/lib/ai/model";
import { failingModel, providerError, sentRequest, textModel } from "./ai-text-model";
import { createMockRequest } from "./helpers";
import type { LanguageModel } from "ai";
import type { MockLanguageModelV2 } from "ai/test";

const m = vi.hoisted(() => ({
  requireProAI: vi.fn(),
  getSalonContext: vi.fn(),
  trackAIUsage: vi.fn(),
  getChatModel: vi.fn(),
  generateImage: vi.fn(),
  upload: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock("@/lib/features", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      key === "imageGen" ? false : actual.isModuleFrozen(key),
  };
});
vi.mock("@/lib/ai/helpers", () => ({
  requireProAI: (...a: unknown[]) => m.requireProAI(...a),
  isProAIError: (r: unknown) => r instanceof Response,
  getSalonContext: (...a: unknown[]) => m.getSalonContext(...a),
  trackAIUsage: (...a: unknown[]) => m.trackAIUsage(...a),
}));
vi.mock("@/lib/ai/model", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/ai/model")>()),
  getChatModel: (...a: unknown[]) => m.getChatModel(...a),
}));
vi.mock("@/lib/ai/google-imagen", () => ({
  generateImage: (...a: unknown[]) => m.generateImage(...a),
  IMAGE_SIZES: {
    "instagram-square": { width: 1080, height: 1080, label: "x", aspectRatio: "1:1" },
  },
}));
vi.mock("@/lib/storage", () => ({
  resolveStorageDriver: () => "local",
  upload: (...a: unknown[]) => m.upload(...a),
}));
// Baner składa tło z napisem przez sharp; tu liczy się tylko polecenie do tła.
vi.mock("sharp", () => {
  const chain = {
    resize: () => chain,
    composite: () => chain,
    jpeg: () => chain,
    toBuffer: async () => Buffer.from("baner"),
  };
  return { default: () => chain };
});
vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...a: unknown[]) => m.loggerWarn(...a),
    error: (...a: unknown[]) => m.loggerError(...a),
  },
}));

const SALON = "salon-1";
const MODEL_PROMPT = "soft pastel nail art close-up, studio light";

let model: MockLanguageModelV2;

beforeEach(() => {
  vi.clearAllMocks();
  model = textModel(MODEL_PROMPT);
  m.getChatModel.mockImplementation(() => model as unknown as LanguageModel);
  m.requireProAI.mockResolvedValue({ salonId: SALON, userId: "u1" });
  m.getSalonContext.mockResolvedValue({ salonName: "Salon Ala", industryLabel: "salon kosmetyczny" });
  m.generateImage.mockImplementation(async (prompt: string) => ({
    imageData: Buffer.from("obraz"),
    prompt,
  }));
  m.upload.mockResolvedValue({ url: "https://example.invalid/x.png" });
  m.trackAIUsage.mockResolvedValue(undefined);
});

const post = (handler: (r: Request) => Promise<Response>, path: string, body: unknown) =>
  handler(createMockRequest(`http://localhost${path}`, { method: "POST", body }));

type Case = {
  name: string;
  call: () => Promise<Response>;
  /** Polecenie do obrazu, gdy model zawiedzie. */
  fallback: string;
  /** Fragment treści wpisanej przez salon, który idzie do modelu. */
  sent: string;
};

const CASES: Case[] = [
  {
    name: "generowanie obrazu (autoPrompt)",
    call: () =>
      post(generate, "/api/ai/image/generate", { prompt: "paznokcie w pastelach", autoPrompt: true }),
    fallback: "paznokcie w pastelach",
    sent: "paznokcie w pastelach",
  },
  {
    name: "baner promocji",
    call: () => post(banner, "/api/ai/image/banner", { title: "Rabat 20%", subtitle: "tylko w maju" }),
    fallback: "elegant beauty salon promotional banner background, bokeh, soft lighting",
    sent: "Rabat 20%",
  },
  {
    name: "ilustracja usługi",
    call: () => post(illustration, "/api/ai/image/service-illustration", { serviceName: "Manicure hybrydowy" }),
    fallback: "professional beauty salon service illustration, clean, minimal",
    sent: "Manicure hybrydowy",
  },
];

describe.each(CASES)("$name — polecenie z modelu Vertex", ({ call, fallback, sent }) => {
  it("odpowiedź modelu jest poleceniem do obrazu", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    expect(m.getChatModel).toHaveBeenCalledTimes(1);
    expect(sentRequest(model).prompt).toContain(sent);
    // Tokeny myślenia liczą się do limitu wyjścia.
    expect(model.doGenerateCalls[0]!.maxOutputTokens).toBe(500);
    expect(m.generateImage).toHaveBeenCalledWith(MODEL_PROMPT, expect.any(Object));
  });

  it("brak konfiguracji modelu → 503, bez odczytu salonu i bez obrazu", async () => {
    m.getChatModel.mockImplementation(() => {
      throw new AIUnavailableError("missing_project");
    });
    const res = await call();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: AI_ERROR_MESSAGES.AI_UNAVAILABLE,
      code: "AI_UNAVAILABLE",
    });
    expect(m.getSalonContext).not.toHaveBeenCalled();
    expect(m.generateImage).not.toHaveBeenCalled();
    expect(m.upload).not.toHaveBeenCalled();
    expect(m.trackAIUsage).not.toHaveBeenCalled();
  });

  it("błąd dostawcy → polecenie zapasowe, log bez komunikatu dostawcy", async () => {
    model = failingModel(providerError(500));
    const res = await call();
    expect(res.status).toBe(200);
    expect(m.generateImage).toHaveBeenCalledWith(fallback, expect.any(Object));
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ code: "AI_PROVIDER_ERROR", providerStatus: 500, salonId: SALON }),
    );
    const logged = JSON.stringify([...m.loggerWarn.mock.calls, ...m.loggerError.mock.calls]);
    expect(logged).not.toContain("znacznik-bledu-dostawcy");
    expect(logged).not.toContain(sent);
  });

  it("filtr treści dostawcy → polecenie zapasowe zamiast zablokowanej odpowiedzi", async () => {
    model = textModel("czesciowa odpowiedz", "content-filter");
    const res = await call();
    expect(res.status).toBe(200);
    expect(m.generateImage).toHaveBeenCalledWith(fallback, expect.any(Object));
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ code: "AI_RESPONSE_BLOCKED" }),
    );
  });
});

describe("generowanie obrazu bez autoPrompt", () => {
  it("obraz z opisu salonu, model niewołany i konfiguracja nieczytana", async () => {
    m.getChatModel.mockImplementation(() => {
      throw new AIUnavailableError("missing_project");
    });
    const res = await post(generate, "/api/ai/image/generate", { prompt: "paznokcie w pastelach" });
    expect(res.status).toBe(200);
    expect(m.getChatModel).not.toHaveBeenCalled();
    expect(m.generateImage).toHaveBeenCalledWith("paznokcie w pastelach", expect.any(Object));
  });

  it("pusta odpowiedź modelu → opis wpisany przez salon", async () => {
    model = textModel("   ");
    const res = await post(generate, "/api/ai/image/generate", {
      prompt: "paznokcie w pastelach",
      autoPrompt: true,
    });
    expect(res.status).toBe(200);
    expect(m.generateImage).toHaveBeenCalledWith("paznokcie w pastelach", expect.any(Object));
  });

  it("nieprawidłowe dane → 400 przed modelem", async () => {
    const res = await post(generate, "/api/ai/image/generate", { prompt: "", autoPrompt: true });
    expect(res.status).toBe(400);
    expect(m.getChatModel).not.toHaveBeenCalled();
  });
});

describe("baner i ilustracja — przypadki brzegowe", () => {
  it("baner: pusta odpowiedź modelu → tło z rodzaju salonu", async () => {
    model = textModel("");
    const res = await post(banner, "/api/ai/image/banner", { title: "Rabat 20%" });
    expect(res.status).toBe(200);
    expect(m.generateImage).toHaveBeenCalledWith(
      "elegant salon kosmetyczny promotional background",
      expect.any(Object),
    );
    expect(m.trackAIUsage).toHaveBeenCalledWith(
      SALON,
      "banner",
      expect.any(Object),
      expect.objectContaining({ provider: "google_imagen" }),
    );
    // Model odpowiedział (pusto), więc polecenie do tła liczy się do budżetu.
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "banner_prompt", { outcome: "unusable" });
  });

  it("baner: polecenie do tła liczy się osobno od obrazu (jeden wiersz tekstu, jeden obrazu)", async () => {
    const res = await post(banner, "/api/ai/image/banner", { title: "Rabat 20%" });
    expect(res.status).toBe(200);
    expect(m.trackAIUsage).toHaveBeenCalledTimes(2);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "banner_prompt", { outcome: "ok" });
  });

  it("baner: filtr treści dostawcy → polecenie zapasowe, wiersz polecenia zapisany (model odpowiedział)", async () => {
    model = textModel("czesciowa odpowiedz", "content-filter");
    const res = await post(banner, "/api/ai/image/banner", { title: "Rabat 20%" });
    expect(res.status).toBe(200);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "banner_prompt", { outcome: "unusable" });
  });

  it.each([
    ["503 dostawcy", () => providerError(503, "UNAVAILABLE")],
    ["429 dostawcy", () => providerError(429, "RESOURCE_EXHAUSTED")],
  ])("baner: %s → polecenie zapasowe, bez wiersza polecenia (model nie odpowiedział)", async (_label, error) => {
    model = failingModel(error());
    const res = await post(banner, "/api/ai/image/banner", { title: "Rabat 20%" });
    expect(res.status).toBe(200);
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(m.trackAIUsage).not.toHaveBeenCalledWith(SALON, "banner_prompt", expect.anything());
    // Obraz powstał, więc jego wiersz jest zapisany jak dotąd.
    expect(m.trackAIUsage).toHaveBeenCalledTimes(1);
    expect(m.trackAIUsage).toHaveBeenCalledWith(SALON, "banner", expect.any(Object), expect.any(Object));
  });

  it("ilustracja: pusta odpowiedź modelu → polecenie z rodzaju salonu, obraz powstaje", async () => {
    model = textModel("  ");
    const res = await post(illustration, "/api/ai/image/service-illustration", {
      serviceName: "Manicure",
    });
    expect(res.status).toBe(200);
    expect(m.generateImage).toHaveBeenCalledWith(
      "professional salon kosmetyczny service illustration",
      expect.any(Object),
    );
    expect(m.upload).toHaveBeenCalledTimes(1);
  });

  it("ilustracja: limit dostawcy → polecenie zapasowe, obraz powstaje", async () => {
    model = failingModel(providerError(429, "RESOURCE_EXHAUSTED"));
    const res = await post(illustration, "/api/ai/image/service-illustration", {
      serviceName: "Manicure",
    });
    expect(res.status).toBe(200);
    expect(m.loggerWarn).toHaveBeenCalledWith(
      "[AI] Model call failed",
      expect.objectContaining({ code: "AI_PROVIDER_BUSY" }),
    );
    expect(m.upload).toHaveBeenCalledTimes(1);
  });

  it("brak planu Pro → odpowiedź bramki, bez modelu", async () => {
    m.requireProAI.mockResolvedValue(Response.json({ error: "Pro" }, { status: 403 }));
    const res = await post(banner, "/api/ai/image/banner", { title: "Rabat" });
    expect(res.status).toBe(403);
    expect(m.getChatModel).not.toHaveBeenCalled();
  });

  it("błąd generowania obrazu → 500 ze stałą treścią", async () => {
    m.generateImage.mockRejectedValue(new Error("znacznik-imagen"));
    const res = await post(illustration, "/api/ai/image/service-illustration", {
      serviceName: "Manicure",
    });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("znacznik-imagen");
  });
});
