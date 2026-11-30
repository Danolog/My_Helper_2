/**
 * `recordAIUsageTokens` na PRAWDZIWYM Postgresie, przez `forSalon(salonId)`
 * (rola bez BYPASSRLS + `app.current_salon_id`):
 * 1. UPDATE scala JSONB: `metadata.usage` = tokeny, reszta metadata
 *    (`feature`, `messageCount`) zostaje;
 * 2. salonId B na wiersz salonu A → 0 zmian, wiersz A bez `usage`;
 * 3. id bez wiersza → obietnica rozwiązana, bez błędu i bez ostrzeżenia;
 * 4. wiersz z `metadata = NULL` → `coalesce` daje `{usage}`.
 *
 * Mocki: logger. Baza, RLS i kontekst salonu — prawdziwe.
 * Dane: konta `it-t3-aitok-…`; reszta kaskadą z salonów w `afterAll`.
 * Wymaga bazy po `pnpm db:migrate` (RLS i rola `myhelper_app`).
 */
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { recordAIUsageTokens, trackAIUsage } from "@/lib/ai/helpers";
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";
import { logger } from "@/lib/logger";
import { aiGeneratedMedia, salons, user } from "@/lib/schema";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const suite = h ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-t3-aitok-a-${RUN}`;
const OWNER_B = `it-t3-aitok-b-${RUN}`;
const FEATURE = `it-aitok-${RUN}`;
const ids = { salonA: "", salonB: "" };

const TOKENS = { inputTokens: 1200, outputTokens: 340, reasoningTokens: 0, totalTokens: 1540 };

async function metadataOf(usageId: string): Promise<Record<string, unknown> | null> {
  const [row] = await h!.db
    .select({ metadata: aiGeneratedMedia.metadata })
    .from(aiGeneratedMedia)
    .where(eq(aiGeneratedMedia.id, usageId));
  if (!row) throw new Error(`brak wiersza ${usageId}`);
  return (row.metadata ?? null) as Record<string, unknown> | null;
}

async function trackedRow(salonId: string): Promise<string> {
  const usageId = await trackAIUsage(salonId, FEATURE, { messageCount: 3 });
  if (!usageId) throw new Error("trackAIUsage nie zapisał wiersza");
  return usageId;
}

suite("recordAIUsageTokens — prawdziwy Postgres", () => {
  beforeAll(async () => {
    const db = h!.db;
    await db.insert(user).values([
      { id: OWNER_A, name: "IT aitok A", email: `${OWNER_A}@example.invalid` },
      { id: OWNER_B, name: "IT aitok B", email: `${OWNER_B}@example.invalid` },
    ]);
    const [a] = await db
      .insert(salons)
      .values({ name: `IT aitok A ${RUN}`, ownerId: OWNER_A })
      .returning({ id: salons.id });
    const [b] = await db
      .insert(salons)
      .values({ name: `IT aitok B ${RUN}`, ownerId: OWNER_B })
      .returning({ id: salons.id });
    ids.salonA = a!.id;
    ids.salonB = b!.id;
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    if (!h) return;
    try {
      for (const s of [ids.salonA, ids.salonB]) if (s) await h.db.delete(salons).where(eq(salons.id, s));
      await h.db.delete(user).where(inArray(user.id, [OWNER_A, OWNER_B]));
    } finally {
      await h.end();
    }
  });

  it("dopisuje usage i zachowuje pozostałe klucze metadata", async () => {
    const usageId = await trackedRow(ids.salonA);

    await expect(recordAIUsageTokens(ids.salonA, usageId, TOKENS)).resolves.toBeUndefined();

    expect(await metadataOf(usageId)).toEqual({
      feature: FEATURE,
      messageCount: 3,
      usage: TOKENS,
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("drugi zapis nadpisuje tylko klucz usage", async () => {
    const usageId = await trackedRow(ids.salonA);
    await recordAIUsageTokens(ids.salonA, usageId, TOKENS);

    await recordAIUsageTokens(ids.salonA, usageId, { inputTokens: 5, totalTokens: 5 });

    expect(await metadataOf(usageId)).toEqual({
      feature: FEATURE,
      messageCount: 3,
      usage: { inputTokens: 5, totalTokens: 5 },
    });
  });

  it("salonId B na wiersz salonu A: 0 zmian, wiersz A bez usage", async () => {
    const usageId = await trackedRow(ids.salonA);

    await expect(recordAIUsageTokens(ids.salonB, usageId, TOKENS)).resolves.toBeUndefined();

    expect(await metadataOf(usageId)).toEqual({ feature: FEATURE, messageCount: 3 });
    const [row] = await h!.db
      .select({ salonId: aiGeneratedMedia.salonId })
      .from(aiGeneratedMedia)
      .where(eq(aiGeneratedMedia.id, usageId));
    expect(row).toEqual({ salonId: ids.salonA });
  });

  it("id bez wiersza: bez błędu i bez ostrzeżenia w logu", async () => {
    await expect(recordAIUsageTokens(ids.salonA, randomUUID(), TOKENS)).resolves.toBeUndefined();

    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("metadata NULL: coalesce daje obiekt z samym usage", async () => {
    const usageId = randomUUID();
    await h!.db.insert(aiGeneratedMedia).values({
      id: usageId,
      salonId: ids.salonA,
      type: "text",
      provider: CHAT_PROVIDER_ID,
      prompt: FEATURE,
      status: "completed",
      metadata: null,
    });

    await recordAIUsageTokens(ids.salonA, usageId, TOKENS);

    expect(await metadataOf(usageId)).toEqual({ usage: TOKENS });
  });
});
