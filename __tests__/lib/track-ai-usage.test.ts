/**
 * trackAIUsage — rozszerzenie o type/provider (UAT B-9).
 * Chat biznesowy, newsletter i baner nie zapisywaly wierszy w
 * aiGeneratedMedia, wiec /dashboard/ai-usage pokazywal 0 zapytan,
 * a limity (np. miesieczny limit obrazow) nigdy nie rosly.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockValues, mockInsert, mockForSalon } = vi.hoisted(() => {
  const mockValues = vi.fn().mockResolvedValue(undefined);
  const mockInsert = vi.fn(() => ({ values: mockValues }));
  // Atrapa bramy: jak prawdziwa rzuca synchronicznie przy pustym salonId,
  // a zapytanie dostaje klienta transakcyjnego (`tx`), nie surowe `db`.
  const mockForSalon = vi.fn((salonId: string) => {
    if (!salonId) throw new Error("repository.forSalon: salonId wymagany");
    return {
      salonId,
      raw: (fn: (tx: unknown) => unknown) => fn({ insert: () => mockInsert() }),
    };
  });
  return { mockValues, mockInsert, mockForSalon };
});

vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => mockForSalon(salonId),
}));

// Surowe `db` bez metod: zapis z pominięciem `forSalon` nie trafi do atrapy.
vi.mock("@/lib/db", () => ({ db: {} }));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { CHAT_PROVIDER_ID as MODEL_CHAT_PROVIDER_ID } from "@/lib/ai/model";
import {
  trackAIUsage,
  TRACKED_AI_USAGE_PROVIDERS,
  TRACKED_AI_USAGE_TYPES,
} from "@/lib/ai/openrouter";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { logger } from "@/lib/logger";

describe("trackAIUsage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("defaults to text/vertex (new records go to the Vertex AI cost key)", async () => {
    await trackAIUsage("salon-1", "search");

    expect(mockValues).toHaveBeenCalledWith(
      expect.objectContaining({
        salonId: "salon-1",
        type: "text",
        provider: "vertex",
        prompt: "search",
      }),
    );
  });

  it("dostawca openrouter odrzucony: brak zapisu, jeden logger.error (stare wiersze tylko do odczytu)", async () => {
    await expect(
      trackAIUsage("salon-1", "search", {}, { provider: "openrouter" as unknown as "vertex" }),
    ).resolves.toBeUndefined();

    expect(mockInsert).not.toHaveBeenCalled();
    expect(mockValues).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith("[AI] Rejected usage record outside the allowlist", {
      salonId: "salon-1",
      type: "text",
      provider: "openrouter",
    });
  });

  it("domyślny dostawca to CHAT_PROVIDER_ID z provider-id.ts", async () => {
    await trackAIUsage("salon-1", "search");
    expect(mockValues).toHaveBeenCalledWith(
      expect.objectContaining({ provider: CHAT_PROVIDER_ID }),
    );
  });

  it("accepts type/provider override for media features", async () => {
    await trackAIUsage(
      "salon-1",
      "banner",
      { style: "modern" },
      { type: "banner", provider: "google_imagen" },
    );

    expect(mockValues).toHaveBeenCalledWith(
      expect.objectContaining({
        salonId: "salon-1",
        type: "banner",
        provider: "google_imagen",
        metadata: expect.objectContaining({ feature: "banner", style: "modern" }),
      }),
    );
  });

  it("zapis wideo nie kompiluje się (B4/B5, audyt bezpieczeństwa #114 V1–V2) — wywołania tylko sprawdzane przez tsc", () => {
    // Funkcja nie jest wołana: liczy się `pnpm typecheck`. Gdy ktoś poszerzy
    // typ zapisu, dyrektywy @ts-expect-error staną się zbędne i tsc padnie.
    const neverCalled = () => {
      // @ts-expect-error — "video" nie jest typem zapisu
      void trackAIUsage("s", "x", {}, { type: "video" });
      const t: string = "vid" + "eo";
      // @ts-expect-error — typ sklejany ze stringów to `string`, nie literał
      void trackAIUsage("s", "x", {}, { type: t });
      // @ts-expect-error — "google_veo" nie jest dostawcą zapisu
      void trackAIUsage("s", "x", {}, { type: "image", provider: "google_veo" });
      // @ts-expect-error — "openrouter" nie jest już dostawcą zapisu
      void trackAIUsage("s", "x", {}, { provider: "openrouter" });
    };
    expect(typeof neverCalled).toBe("function");
    expect(mockValues).not.toHaveBeenCalled();
  });

  describe("allowlista w czasie wykonania (audyt bezpieczeństwa #117, T1–T3, J2)", () => {
    // Wartości dochodzą tu tak, jak przez `as any` / `as never` /
    // `// @ts-ignore` albo z pliku .js/.mjs — typ ich nie zatrzymuje.
    const cast = <T>(v: unknown) => v as T;

    it.each([
      ["typ wideo", { type: cast<"text">("vid" + "eo") }],
      ["dostawca Veo", { type: cast<"text">("image"), provider: cast<"vertex">("google_" + "veo") }],
      ["typ wideo i dostawca Veo", { type: cast<"text">("video"), provider: cast<"vertex">("google_veo") }],
      ["dostawca OpenRouter sklejany ze stringów", { provider: cast<"vertex">("open" + "router") }],
      ["pusty typ", { type: cast<"text">("") }],
      ["typ nie-string", { type: cast<"text">({ toString: () => "text" }) }],
      ["wielkie litery", { type: cast<"text">("TEXT") }],
    ])("%s → rozwiązana obietnica, brak zapisu, dokładnie jeden logger.error", async (_label, options: { type?: unknown; provider?: unknown }) => {
      await expect(
        trackAIUsage("salon-1", "x", { prompt: "treść żądania" }, options as Parameters<typeof trackAIUsage>[3]),
      ).resolves.toBeUndefined();
      expect(mockInsert).not.toHaveBeenCalled();
      expect(mockValues).not.toHaveBeenCalled();
      expect(logger.error).toHaveBeenCalledTimes(1);
      const [message, context] = vi.mocked(logger.error).mock.calls[0]!;
      expect(message).toBe("[AI] Rejected usage record outside the allowlist");
      // Dokładnie salon i odrzucone wartości — bez feature i metadata żądania
      // (recenzja #117: M4 log bez type/provider, M5 log z metadata).
      expect(context).toEqual({
        salonId: "salon-1",
        type: String(options.type ?? "text"),
        provider: String(options.provider ?? "vertex"),
      });
      expect(JSON.stringify(context)).not.toContain("treść żądania");
    });

    it("bardzo długa wartość spoza listy trafia do logu przycięta do 64 znaków", async () => {
      await trackAIUsage("salon-1", "x", {}, { type: "v".repeat(500) as "text" });
      const context = vi.mocked(logger.error).mock.calls[0]![1] as { type: string };
      expect(context.type).toHaveLength(64);
      expect(mockInsert).not.toHaveBeenCalled();
    });

    it("każda para z allowlisty zapisuje się jak dotąd", async () => {
      for (const type of TRACKED_AI_USAGE_TYPES) {
        for (const provider of TRACKED_AI_USAGE_PROVIDERS) {
          mockValues.mockClear();
          await expect(
            trackAIUsage("salon-1", "f", {}, { type, provider }),
          ).resolves.toBeUndefined();
          expect(mockValues).toHaveBeenCalledWith(
            expect.objectContaining({ type, provider }),
          );
        }
      }
      expect(logger.error).not.toHaveBeenCalled();
    });

    it("allowlista nie zawiera wideo, Veo ani OpenRoutera", () => {
      expect([...TRACKED_AI_USAGE_TYPES]).toEqual(["text", "image", "banner"]);
      expect([...TRACKED_AI_USAGE_PROVIDERS]).toEqual([
        CHAT_PROVIDER_ID,
        "google_imagen",
        "sharp",
      ]);
    });
  });

  describe("dostawca tekstu z jednej stałej (CHAT_PROVIDER_ID)", () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

    it("stała ma wartość klucza kosztu Vertex, model.ts re-eksportuje tę samą", () => {
      expect(CHAT_PROVIDER_ID).toBe("vertex");
      expect(MODEL_CHAT_PROVIDER_ID).toBe(CHAT_PROVIDER_ID);
      expect(read("src/lib/ai/model.ts")).toMatch(
        /export\s*\{\s*CHAT_PROVIDER_ID\s*\}\s*from\s*["']@\/lib\/ai\/provider-id["']/,
      );
    });

    /**
     * Specyfikator modułu w imporcie statycznym, dynamicznym, `require`
     * i re-eksporcie. Komentarze się liczą (prościej, a plik bez importów
     * nie potrzebuje ich opisywać słowem „from”).
     */
    const MODULE_SPECIFIER =
      /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)["'`]([^"'`]+)["'`]/g;
    const specifiers = (path: string) =>
      [...read(path).matchAll(MODULE_SPECIFIER)].map((match) => match[1] ?? "");

    it("kontrola: wzorzec widzi importy w usage-limits.ts", () => {
      expect(specifiers("src/lib/ai/usage-limits.ts")).toContain("@/lib/ai/provider-id");
      expect(specifiers("src/lib/ai/usage-limits.ts")).toContain("drizzle-orm");
    });

    // Bramka planu (gate.ts → usage-limits.ts) i zapis użycia nie ładują SDK
    // dostawcy: stała przychodzi z provider-id.ts, który nie importuje niczego.
    it("provider-id.ts nie ma żadnych importów", () => {
      expect(specifiers("src/lib/ai/provider-id.ts")).toEqual([]);
    });

    it.each(["src/lib/ai/gate.ts", "src/lib/ai/usage-limits.ts", "src/lib/ai/openrouter.ts"])(
      "%s nie importuje @/lib/ai/model ani SDK AI",
      (path) => {
        const found = specifiers(path);
        expect(found.filter((s) => /^(@\/lib\/ai\/model|\.\/model)$|^ai(\/|$)|^@ai-sdk\//.test(s))).toEqual([]);
      },
    );

    // Napis zamiast stałej rozjechałby zapis, allowlistę i klucz kosztu przy
    // zmianie dostawcy w getChatModel(). Komentarze też się liczą: plik nie
    // potrzebuje tego napisu poza stałą w model.ts.
    it.each(["src/lib/ai/openrouter.ts", "src/lib/ai/usage-limits.ts"])(
      "%s nie ma napisu \"vertex\" — tylko CHAT_PROVIDER_ID",
      (path) => {
        const source = read(path);
        expect(source).toMatch(/\bCHAT_PROVIDER_ID\b/);
        expect(source).not.toMatch(/["'`](text:)?vertex["'`]/);
      },
    );
  });

  it("never throws when the insert fails", async () => {
    mockValues.mockRejectedValueOnce(new Error("db down"));
    await expect(trackAIUsage("salon-1", "chat")).resolves.toBeUndefined();
  });

  describe("zapis przez forSalon (rozdzielenie salonów)", () => {
    it("zapis idzie przez forSalon z salonId wołającego, raz", async () => {
      await trackAIUsage("salon-1", "search");

      expect(mockForSalon).toHaveBeenCalledTimes(1);
      expect(mockForSalon).toHaveBeenCalledWith("salon-1");
      expect(mockInsert).toHaveBeenCalledTimes(1);
    });

    it("salonId w metadata nie zmienia kolumny salonId", async () => {
      await trackAIUsage("salon-1", "chat", { salonId: "salon-2" });

      expect(mockForSalon).toHaveBeenCalledWith("salon-1");
      expect(mockForSalon).not.toHaveBeenCalledWith("salon-2");
      const row = mockValues.mock.calls[0]![0] as { salonId: string; metadata: Record<string, unknown> };
      expect(row.salonId).toBe("salon-1");
      expect(row.metadata).toEqual({ feature: "chat", salonId: "salon-2" });
    });

    it("pusty salonId: obietnica rozwiązana, bez zapisu, ostrzeżenie w logu", async () => {
      await expect(trackAIUsage("", "chat")).resolves.toBeUndefined();

      expect(mockInsert).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalledWith(
        "[AI] Failed to track usage",
        expect.objectContaining({ feature: "chat" }),
      );
    });
  });
});
