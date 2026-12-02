/**
 * POST /api/newsletters/[id]/send — salon demo nie wysyła newslettera.
 *
 * Trasa woła `sendEmail` bez `salonId` (audyt zbiorczy w `notifications`),
 * więc blokada salonu demo w `sendEmail` jej nie obejmuje. Strażnik
 * `isDemoSalon` siedzi w trasie: salon demo dostaje 409 `DEMO_SALON`,
 * bez odczytu bazy, bez wysyłki i bez zapisu `sentAt`. Kontrola: zwykły
 * salon wysyła jak dotąd.
 *
 * Moduł `newsletters` jest zamrożony w proxy, nie w trasie, więc test woła
 * trasę bezpośrednio, jak po odmrożeniu.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { POST } from "@/app/api/newsletters/[id]/send/route";
import { createMockRequest, createRouteParams, parseResponse } from "./helpers";

const NEWSLETTER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SALON_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CLIENT_ID = "22222222-2222-4222-8222-222222222222";

const h = vi.hoisted(() => ({
  salonId: "" as string,
  sendEmail: vi.fn(),
  raw: vi.fn(),
  selectResults: [] as unknown[][],
  insertValues: vi.fn(),
  updateSet: vi.fn(),
}));

vi.mock("@/lib/server/repository", () => {
  // Każde select() zwraca kolejny wynik z kolejki: newsletter, potem zgody.
  const chain = (result: unknown[]) => {
    const c: Record<string, unknown> = {};
    for (const m of ["from", "innerJoin", "where", "limit"]) c[m] = () => c;
    c.then = (resolve: (v: unknown[]) => unknown) => resolve(result);
    return c;
  };
  const tx = {
    select: () => chain(h.selectResults.shift() ?? []),
    insert: () => ({ values: (...a: unknown[]) => h.insertValues(...a) }),
    update: () => ({ set: (...a: unknown[]) => (h.updateSet(...a), { where: async () => undefined }) }),
  };
  return {
    forSalon: (salonId: string) => ({
      salonId,
      raw: (fn: (t: typeof tx) => unknown) => {
        h.raw(salonId);
        return fn(tx);
      },
    }),
  };
});

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: vi.fn(async () => ({ user: { id: "owner-1" }, session: { user: { id: "owner-1" } } })),
  isAuthError: vi.fn((r: unknown) => r instanceof Response),
}));

vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: vi.fn(async () => h.salonId) }));

vi.mock("@/lib/email", () => ({
  sendEmail: (...a: unknown[]) => h.sendEmail(...a),
  renderEmailLayout: (_subject: string, html: string) => html,
}));

vi.mock("@/lib/rate-limit", () => ({
  strictRateLimit: { check: () => ({ success: true, reset: 0 }) },
  getClientIp: () => "203.0.113.1",
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

function send() {
  const request = createMockRequest(`http://localhost/api/newsletters/${NEWSLETTER_ID}/send`, {
    method: "POST",
    body: {},
  }) as unknown as NextRequest;
  return POST(request, createRouteParams(NEWSLETTER_ID));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.selectResults = [
    [{ id: NEWSLETTER_ID, subject: "Promocja grudniowa", content: "Rabat 10%" }],
    [{ clientId: CLIENT_ID, firstName: "Anna", lastName: "Nowak", email: "anna@example.com" }],
  ];
  h.sendEmail.mockResolvedValue({ success: true });
});

describe("POST /api/newsletters/[id]/send — salon demo", () => {
  it("salon demo: 409 DEMO_SALON, bez wysyłki i bez zapisu w bazie", async () => {
    h.salonId = DEMO_SALON_ID;

    const { status, body } = await parseResponse(await send());

    expect(status).toBe(409);
    expect(body).toMatchObject({ code: "DEMO_SALON" });
    expect(body.error).toEqual(expect.stringContaining("demonstracyjny"));
    expect(h.sendEmail).not.toHaveBeenCalled();
    expect(h.raw).not.toHaveBeenCalled();
    expect(h.insertValues).not.toHaveBeenCalled();
    expect(h.updateSet).not.toHaveBeenCalled();
  });

  it("kontrola: zwykły salon wysyła newsletter i zapisuje wynik", async () => {
    h.salonId = OTHER_SALON_ID;

    const { status, body } = await parseResponse(await send());

    expect(status).toBe(200);
    expect(body).toMatchObject({ success: true, sentCount: 1, failedCount: 0 });
    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    // salonId dla blokady demo w sendEmail; wpis w notifications robi trasa zbiorczo (jeden insert niżej).
    expect(h.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: "anna@example.com", salonId: OTHER_SALON_ID, recordNotification: false })
    );
    expect(h.raw).toHaveBeenCalledWith(OTHER_SALON_ID);
    expect(h.insertValues).toHaveBeenCalledTimes(1);
    expect(h.updateSet).toHaveBeenCalledWith(expect.objectContaining({ recipientsCount: 1 }));
  });
});
