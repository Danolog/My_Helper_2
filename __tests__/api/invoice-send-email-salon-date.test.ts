/**
 * POST /api/invoices/[id]/send-email — „Data wystawienia” w treści e-maila
 * w kalendarzu salonu (Europe/Warsaw), nie procesu. Serwer działa w UTC, więc
 * faktura wystawiona 1. dnia miesiąca przed 01:00/02:00 czasu salonu miała
 * w e-mailu datę z dnia poprzedniego.
 *
 * Atrapa `db` wystawia zapytania wyłącznie w `db.transaction` (forSalon).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/invoices/[id]/send-email/route";
import { createMockRequest, createRouteParams, parseResponse } from "./helpers";

const INVOICE_ID = "11111111-1111-4111-8111-111111111111";
const SALON_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

const mockTxSelect = vi.fn();
const mockTxUpdate = vi.fn();
const mockExecute = vi.fn();
const mockSendEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db", () => {
  const tx = {
    select: (...args: unknown[]) => mockTxSelect(...args),
    update: (...args: unknown[]) => mockTxUpdate(...args),
    execute: (...args: unknown[]) => mockExecute(...args),
  };
  const outside = () => {
    throw new Error("surowe db poza forSalon");
  };
  return {
    db: {
      select: outside,
      update: outside,
      transaction: async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx),
    },
  };
});

vi.mock("@/lib/schema", () => {
  const createTable = (name: string) =>
    new Proxy({}, {
      get: (_target, prop) => (prop === "_table" ? name : `${name}.${String(prop)}`),
    });
  return { invoices: createTable("invoices"), clients: createTable("clients") };
});

vi.mock("drizzle-orm", () => ({
  eq: vi.fn((...args: unknown[]) => ({ type: "eq", args })),
  and: vi.fn((...args: unknown[]) => ({ type: "and", args })),
  sql: Object.assign(
    vi.fn((...args: unknown[]) => ({ type: "sql", args })),
    { raw: vi.fn((query: string) => ({ type: "sql.raw", query })) }
  ),
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: vi.fn(async () => ({ user: { id: "owner-1" }, session: { user: { id: "owner-1" } } })),
  isAuthError: vi.fn((r: unknown) => r instanceof Response),
}));

vi.mock("@/lib/get-user-salon", () => ({ getUserSalonId: vi.fn(async () => SALON_ID) }));

vi.mock("@/lib/email", () => ({
  sendEmail: mockSendEmail,
  renderEmailLayout: (_subject: string, html: string) => html,
}));

vi.mock("@/lib/rate-limit", () => ({
  strictRateLimit: { check: () => ({ success: true, reset: 0 }) },
  getClientIp: () => "203.0.113.1",
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

function chainMock(result: unknown[] = []) {
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "from", "where", "leftJoin", "limit", "set", "returning"]) {
    chain[m] = vi.fn().mockReturnValue(chain);
  }
  chain.then = (resolve: (val: unknown[]) => unknown) => resolve(result);
  return chain;
}

function invoiceRow(issuedAt: Date) {
  return {
    id: INVOICE_ID,
    invoiceNumber: "PAR/2026/11/00001",
    type: "paragon",
    amount: "123.00",
    vatRate: "23.00",
    vatAmount: "23.00",
    netAmount: "100.00",
    clientName: "Jan Kowalski",
    clientAddress: null,
    companyName: null,
    companyNip: null,
    description: "Usługa",
    paymentMethod: "cash",
    invoiceDataJson: null,
    issuedAt,
    emailSentAt: null,
    emailSentTo: null,
    clientId: null,
    clientEmail: "jan@example.invalid",
    clientFirstName: "Jan",
    clientLastName: "Kowalski",
  };
}

const url = `http://localhost:3000/api/invoices/${INVOICE_ID}/send-email`;
const send = () =>
  POST(createMockRequest(url, { method: "POST", body: {} }) as never, createRouteParams(INVOICE_ID));

beforeEach(() => {
  vi.stubEnv("TZ", "UTC");
  mockTxSelect.mockReset();
  mockTxUpdate.mockReset();
  mockExecute.mockReset();
  mockExecute.mockResolvedValue(undefined);
  mockSendEmail.mockReset();
  mockSendEmail.mockResolvedValue({ success: true });
  mockTxUpdate.mockReturnValue(chainMock([{ id: INVOICE_ID }]));
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/invoices/[id]/send-email — data wystawienia w kalendarzu salonu", () => {
  it("proces naprawdę działa w UTC", () => {
    expect(new Date("2026-10-31T23:30:00Z").getDate()).toBe(31);
  });

  it.each([
    // 1.11 00:30 CET — UTC widzi jeszcze 31.10.
    ["2026-10-31T23:30:00Z", "1 listopada 2026"],
    // 29.03 00:30 CET, dzień zmiany na czas letni — UTC widzi jeszcze 28.03.
    ["2026-03-28T23:30:00Z", "29 marca 2026"],
    // 25.10 00:30 CEST, dzień zmiany na czas zimowy — UTC widzi jeszcze 24.10.
    ["2026-10-24T22:30:00Z", "25 października 2026"],
    // Granica doby z drugiej strony: 23:30 CEST to jeszcze 7.07.
    ["2026-07-07T21:30:00Z", "7 lipca 2026"],
  ])("wystawiona %s → %s", async (issuedIso, expected) => {
    mockTxSelect.mockReturnValueOnce(chainMock([invoiceRow(new Date(issuedIso))]));
    const { status, body } = await parseResponse<{ success: boolean; data: { invoiceNumber: string } }>(
      await send()
    );
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.invoiceNumber).toBe("PAR/2026/11/00001");
    const message = mockSendEmail.mock.calls[0]![0] as { text: string };
    expect(message.text).toContain(`Data wystawienia: ${expected}\n`);
  });

  it("404, gdy faktury nie ma w salonie z sesji — bez wysyłki", async () => {
    mockTxSelect.mockReturnValueOnce(chainMock([]));
    const { status } = await parseResponse(await send());
    expect(status).toBe(404);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("500, gdy wysyłka się nie powiodła — bez znacznika wysłania", async () => {
    mockTxSelect.mockReturnValueOnce(chainMock([invoiceRow(new Date("2026-10-31T23:30:00Z"))]));
    mockSendEmail.mockResolvedValueOnce({ success: false, error: "smtp" });
    const { status } = await parseResponse(await send());
    expect(status).toBe(500);
    expect(mockTxUpdate).not.toHaveBeenCalled();
  });
});
