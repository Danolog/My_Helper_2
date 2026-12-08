/**
 * GET /api/subscriptions/payments/[id]/receipt — potwierdzenie płatności (HTML).
 *
 * Odczyt przez repozytorium salonu (`forSalon(salonId).raw`) z salonId
 * z sesji; warunek `salon_id` jawnie w zapytaniu obok `id` płatności,
 * więc płatność innego salonu daje 404 tak samo jak nieistniejąca.
 */
import { NextRequest } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "@/app/api/subscriptions/payments/[id]/receipt/route";
import { logger } from "@/lib/logger";
import type { SQL } from "drizzle-orm";

const { queue, log, mockForSalon, mockRequireAuth, mockIsAuthError, mockGetUserSalonId } = vi.hoisted(() => ({
  // Wyniki kolejnych zapytań `tx.select()` (FIFO).
  queue: [] as unknown[][],
  // Wyrenderowane warunki `where` i argumenty `limit` kolejnych zapytań.
  log: {
    where: [] as { sql: string; params: unknown[] }[],
    limit: [] as number[],
  },
  mockForSalon: vi.fn(),
  mockRequireAuth: vi.fn(),
  mockIsAuthError: vi.fn(),
  mockGetUserSalonId: vi.fn(),
}));

vi.mock("@/lib/server/repository", () => ({
  forSalon: (...args: unknown[]) => mockForSalon(...args),
}));

// Trasa nie sięga po surowe `db`; wywołanie = błąd testu.
vi.mock("@/lib/db", () => ({
  db: {
    select: () => {
      throw new Error("surowe db w trasie");
    },
  },
}));

vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
  isAuthError: (...args: unknown[]) => mockIsAuthError(...args),
}));

vi.mock("@/lib/get-user-salon", () => ({
  getUserSalonId: (...args: unknown[]) => mockGetUserSalonId(...args),
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const dialect = new PgDialect();

function chain() {
  const builder: Record<string, unknown> = {};
  for (const method of ["from", "leftJoin"]) builder[method] = () => builder;
  builder.where = (cond: SQL) => {
    const q = dialect.sqlToQuery(cond);
    log.where.push({ sql: q.sql, params: q.params });
    return builder;
  };
  builder.limit = (n: number) => {
    log.limit.push(n);
    return builder;
  };
  builder.then = (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(queue.shift() ?? []).then(resolve, reject);
  return builder;
}

const tx = { select: vi.fn(() => chain()) };

const SALON = "salon-1";
const PAYMENT_ID = "3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b";

function receiptRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PAYMENT_ID,
    amount: "149.00",
    currency: "PLN",
    status: "succeeded",
    stripePaymentIntentId: "pi_123",
    paidAt: new Date("2026-11-05T10:00:00.000Z"),
    createdAt: new Date("2026-11-05T09:00:00.000Z"),
    planName: "Pro",
    planSlug: "pro",
    planPrice: "149.00",
    salonName: "Salon Testowy",
    salonAddress: "ul. Testowa 1",
    salonPhone: "+48 500 000 000",
    salonEmail: "salon@example.com",
    subscriptionId: "sub-1",
    currentPeriodStart: new Date("2026-11-01T00:00:00.000Z"),
    currentPeriodEnd: new Date("2026-12-01T00:00:00.000Z"),
    ...overrides,
  };
}

function call(id = PAYMENT_ID, headers: Record<string, string> = {}) {
  return GET(new NextRequest(`http://localhost/api/subscriptions/payments/${id}/receipt`, { headers }), {
    params: Promise.resolve({ id }),
  });
}

// Nonce w formacie z src/proxy.ts (UUID bez myślników).
const NONCE = "0123456789abcdef0123456789abcdef";

beforeEach(() => {
  queue.length = 0;
  log.where.length = 0;
  log.limit.length = 0;
  tx.select.mockClear();
  vi.mocked(logger.error).mockClear();
  mockForSalon.mockReset().mockImplementation((salonId: string) => ({
    salonId,
    raw: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  }));
  mockRequireAuth.mockReset().mockResolvedValue({ user: { id: "user-1" } });
  mockIsAuthError.mockReset().mockReturnValue(false);
  mockGetUserSalonId.mockReset().mockResolvedValue(SALON);
  // Serwer (Cloud Run) działa w UTC; numer i daty potwierdzenia — kalendarz salonu.
  vi.stubEnv("TZ", "UTC");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GET /api/subscriptions/payments/[id]/receipt — odpowiedź", () => {
  it("200: HTML potwierdzenia z numerem, nabywcą i kwotami", async () => {
    queue.push([receiptRow()]);

    const res = await call();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    const html = await res.text();
    expect(html).toContain("SUB/2026/11/3F2B8C1E");
    expect(html).toContain("Salon Testowy");
    expect(html).toContain("ul. Testowa 1");
    expect(html).toContain("149.00 PLN");
    expect(html).toContain("pi_123");
    expect(html).toContain("Zaplacono");
    // Potwierdzenie płatności to nie faktura: faktura VAT idzie osobno e-mailem.
    expect(html).toContain("Ten dokument nie jest fakturą VAT. Fakturę wyślemy e-mailem.");
  });

  it("200: bez danych planu i salonu (left join null) -> wartości zastępcze", async () => {
    queue.push([
      receiptRow({ planName: null, salonName: null, salonAddress: null, stripePaymentIntentId: null, paidAt: null }),
    ]);

    const html = await (await call()).text();

    expect(html).toContain("Subskrypcja MyHelper");
    expect(html).toContain("<strong>Salon</strong>");
    expect(html).not.toContain("ID transakcji");
    expect(html).toContain("Ten dokument nie jest fakturą VAT. Fakturę wyślemy e-mailem.");
  });
});

describe("GET /api/subscriptions/payments/[id]/receipt — numer i daty w kalendarzu salonu (proces w UTC)", () => {
  async function receiptHtml(overrides: Record<string, unknown>) {
    queue.push([receiptRow(overrides)]);
    const res = await call();
    expect(res.status).toBe(200);
    return res.text();
  }

  it("płatność 01.11 00:30 w Warszawie (31.10 23:30 UTC): listopad w numerze i data 01.11", async () => {
    const html = await receiptHtml({ paidAt: new Date("2026-10-31T23:30:00.000Z") });

    expect(html).toContain("Nr: SUB/2026/11/3F2B8C1E");
    expect(html).toContain("Data: 01.11.2026");
  });

  it("płatność 31.10 23:30 w Warszawie (22:30 UTC): nadal październik", async () => {
    const html = await receiptHtml({ paidAt: new Date("2026-10-31T22:30:00.000Z") });

    expect(html).toContain("Nr: SUB/2026/10/3F2B8C1E");
    expect(html).toContain("Data: 31.10.2026");
  });

  it("przełom roku: 01.01 00:30 w Warszawie (31.12 23:30 UTC) → rok 2027, styczeń", async () => {
    const html = await receiptHtml({ paidAt: new Date("2026-12-31T23:30:00.000Z") });

    expect(html).toContain("Nr: SUB/2027/01/3F2B8C1E");
    expect(html).toContain("Data: 01.01.2027");
  });

  it.each([
    ["29.03 (czas letni od 02:00)", "2026-03-29T22:30:00.000Z", "30.03.2026", "SUB/2026/03/"],
    ["25.10 (czas zimowy od 03:00)", "2026-10-24T22:30:00.000Z", "25.10.2026", "SUB/2026/10/"],
  ])("dzień zmiany czasu %s: 00:30 salonu to już nowa data", async (_label, paidAt, date, prefix) => {
    const html = await receiptHtml({ paidAt: new Date(paidAt) });

    expect(html).toContain(`Data: ${date}`);
    expect(html).toContain(`Nr: ${prefix}3F2B8C1E`);
  });

  it("bez paidAt numer i data z createdAt (też w kalendarzu salonu)", async () => {
    const html = await receiptHtml({ paidAt: null, createdAt: new Date("2026-10-31T23:30:00.000Z") });

    expect(html).toContain("Nr: SUB/2026/11/3F2B8C1E");
    expect(html).toContain("Data: 01.11.2026");
  });

  it("okres subskrypcji pokazany w dniach salonu (wartości Stripe bez zmian)", async () => {
    const html = await receiptHtml({
      currentPeriodStart: new Date("2026-10-31T23:00:00.000Z"),
      currentPeriodEnd: new Date("2026-11-30T23:00:00.000Z"),
    });

    expect(html).toContain("01.11.2026 - 01.12.2026");
  });
});

describe("GET /api/subscriptions/payments/[id]/receipt — escapowanie HTML i CSP", () => {
  const XSS = `<script>alert(1)</script>"><img src=x onerror=alert(2)> & 'x'`;
  const XSS_ESCAPED =
    "&lt;script&gt;alert(1)&lt;/script&gt;&quot;&gt;&lt;img src=x onerror=alert(2)&gt; &amp; &#39;x&#39;";

  it("pola salonu i planu są escapowane (<script>, cudzysłów, &, ')", async () => {
    queue.push([
      receiptRow({
        salonName: XSS,
        salonAddress: XSS,
        salonEmail: XSS,
        salonPhone: XSS,
        planName: XSS,
        stripePaymentIntentId: XSS,
      }),
    ]);

    const html = await (await call()).text();

    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img");
    // 4 pola salonu, 2 miejsca planu, ID transakcji
    expect(html.split(XSS_ESCAPED)).toHaveLength(8);
  });

  it("status w atrybucie class i waluta są escapowane", async () => {
    queue.push([receiptRow({ status: '"><script>alert(1)</script>', currency: "<b>PLN</b>" })]);

    const html = await (await call()).text();

    expect(html).toContain('class="status status-&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
    expect(html).toContain("&lt;b&gt;PLN&lt;/b&gt;");
    expect(html).not.toContain("<b>PLN</b>");
  });

  it("dane sprzedawcy z env są escapowane", async () => {
    vi.stubEnv("COMPANY_NAME", "Firma <i>&</i>");
    queue.push([receiptRow()]);

    const html = await (await call()).text();

    expect(html).toContain("Firma &lt;i&gt;&amp;&lt;/i&gt;");
  });

  it("brak inline handlerów on*; przycisk Drukuj działa przez <script> z nonce", async () => {
    queue.push([receiptRow()]);

    const html = await (await call(PAYMENT_ID, { "x-nonce": NONCE })).text();

    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).toContain('id="print-btn"');
    expect(html).toContain(`<script nonce="${NONCE}">`);
    expect(html).toContain(`<style nonce="${NONCE}">`);
    expect(html).toContain("window.print()");
    // każdy <script> i <style> ma nonce
    expect(html.match(/<script(?![^>]*nonce=)[^>]*>/g)).toBeNull();
    expect(html.match(/<style(?![^>]*nonce=)[^>]*>/g)).toBeNull();
  });

  it.each([
    ["brak nagłówka", undefined],
    ["nonce w złym formacie", '"><script>alert(1)</script>'],
  ])("%s: <script> i <style> bez atrybutu nonce", async (_label, nonce) => {
    queue.push([receiptRow()]);

    const res = await call(PAYMENT_ID, nonce === undefined ? {} : { "x-nonce": nonce });
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(html).not.toContain("nonce=");
    expect(html).not.toContain("<script>alert");
  });
});

describe("GET /api/subscriptions/payments/[id]/receipt — izolacja salonu", () => {
  it("forSalon z salonId z sesji; warunek id i salon_id jawnie w raw, limit 1", async () => {
    mockGetUserSalonId.mockResolvedValue("salon-z-sesji");
    queue.push([receiptRow()]);

    expect((await call()).status).toBe(200);

    expect(mockForSalon).toHaveBeenCalledTimes(1);
    expect(mockForSalon).toHaveBeenCalledWith("salon-z-sesji");
    expect(log.where).toHaveLength(1);
    const { sql, params } = log.where[0]!;
    expect(sql).toContain('"subscription_payments"."id" = $');
    expect(sql).toContain('"subscription_payments"."salon_id" = $');
    expect(params).toEqual([PAYMENT_ID, "salon-z-sesji"]);
    expect(log.limit).toEqual([1]);
  });

  it("404: płatność innego salonu albo nieistniejąca (brak wiersza)", async () => {
    queue.push([]);

    const res = await call();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: "Platnosc nie zostala znaleziona" });
  });
});

describe("GET /api/subscriptions/payments/[id]/receipt — sesja, walidacja i błędy", () => {
  it("401: brak sesji, bez odczytu", async () => {
    mockRequireAuth.mockResolvedValue(Response.json({ success: false, error: "Unauthorized" }, { status: 401 }));
    mockIsAuthError.mockReturnValue(true);

    expect((await call()).status).toBe(401);
    expect(mockForSalon).not.toHaveBeenCalled();
  });

  it("404: użytkownik bez salonu, bez odczytu", async () => {
    mockGetUserSalonId.mockResolvedValue(null);

    const res = await call();

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: "Salon not found" });
    expect(mockForSalon).not.toHaveBeenCalled();
  });

  it("400: id nie jest UUID, bez odczytu", async () => {
    const res = await call("nie-uuid");

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ success: false, error: "Nieprawidłowy ID" });
    expect(mockForSalon).not.toHaveBeenCalled();
  });

  it("500: błąd bazy (raw odrzucone) -> stała treść i wpis w logu", async () => {
    mockForSalon.mockImplementation((salonId: string) => ({
      salonId,
      raw: () => Promise.reject(new Error("db down")),
    }));

    const res = await call();

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      success: false,
      error: "Nie udalo sie wygenerowac potwierdzenia platnosci",
    });
    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
