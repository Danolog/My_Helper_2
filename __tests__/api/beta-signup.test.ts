// @vitest-environment node
/**
 * POST /api/beta-signup — zapis salonu do bety ze strony `/beta`.
 *
 * - 200: jedna wiadomość na adres obsługi z danymi, datą (Europe/Warsaw),
 *   wersją zgody Z2 i pełnym tekstem zgody; `salonId: null`;
 * - 400: brak zgody, zgoda inna niż `true`, zły e-mail, brak pól, za długa
 *   wiadomość, zły JSON, za duże ciało, nieznane pole — bez wysyłki;
 * - pułapka: 200 bez wysyłki;
 * - 429 z `Retry-After`, bez czytania ciała i bez wysyłki;
 * - 500 przy błędzie wysyłki i przy wyjątku, bez szczegółów;
 * - log bez adresu e-mail i bez treści zgłoszenia.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/beta-signup/route";
import { BETA_CONSENT_TEXT, BETA_SIGNUP_LIMITS } from "@/lib/beta-signup";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const m = vi.hoisted(() => ({
  checkAsync: vi.fn(async () => ({ success: true, remaining: 4, reset: 3_600_000 })),
  sendEmail: vi.fn(async () => ({ success: true })),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/rate-limit", () => ({
  createRateLimit: () => ({ checkAsync: m.checkAsync }),
  getClientIp: () => "203.0.113.7",
}));
vi.mock("@/lib/email", () => ({ sendEmail: m.sendEmail }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

const VALID = {
  salonName: "Studio Urody <Ania>",
  city: "Szczecin",
  email: "ania@example.com",
  message: "Mamy dwa stanowiska.",
  consent: true,
};

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/beta-signup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );
}

async function json(res: Response) {
  return { status: res.status, body: (await res.json()) as Record<string, unknown>, headers: res.headers };
}

function sentMessage() {
  const calls = m.sendEmail.mock.calls as unknown as Array<[{ to: string; subject: string; html: string; text: string; salonId: string | null }]>;
  const [first] = calls;
  if (!first) throw new Error("sendEmail nie został wywołany");
  return first[0];
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T11:30:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("POST /api/beta-signup", () => {
  it("200: jedna wiadomość do obsługi z danymi i zapisem zgody", async () => {
    const r = await json(await post(VALID));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true });
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(m.sendEmail).toHaveBeenCalledTimes(1);

    const msg = sentMessage();
    expect(msg.to).toBe(SUPPORT_CONTACT);
    expect(msg.salonId).toBeNull();
    expect(msg.subject).not.toContain(VALID.salonName);
    expect(msg.text).toContain("Nazwa salonu: Studio Urody <Ania>");
    expect(msg.text).toContain("Miejscowość: Szczecin");
    expect(msg.text).toContain("Adres e-mail: ania@example.com");
    expect(msg.text).toContain("Wiadomość: Mamy dwa stanowiska.");
    expect(msg.text).toContain("2026-12-10T12:30:00+01:00");
    expect(msg.text).toContain("Wersja zgody: Z2");
    expect(msg.text).toContain(BETA_CONSENT_TEXT);
    expect(msg.text).toContain(`Tekst zgody: Zgadzam się, żeby AMD Dariusz Gradzik (MyHelper) wysłał na podany adres e-mail zaproszenie do pilotażu MyHelper i wiadomości o tym pilotażu; zgodę mogę w każdej chwili wycofać, odpisując NIE.`);
    // HTML: wartości wpisane przez osobę escapowane.
    expect(msg.html).toContain("Studio Urody &lt;Ania&gt;");
    expect(msg.html).not.toContain("<Ania>");
  });

  it("200: bez wiadomości (pole opcjonalne), pola przycięte", async () => {
    const { message: _omit, ...rest } = VALID;
    const r = await post({ ...rest, salonName: "  Salon  ", email: " ania@example.com " });
    expect(r.status).toBe(200);
    const msg = sentMessage();
    expect(msg.text).toContain("Nazwa salonu: Salon\n");
    expect(msg.text).toContain("Adres e-mail: ania@example.com\n");
    expect(msg.text).toContain("Wiadomość: (brak)");
  });

  it.each([
    ["bez zgody", { ...VALID, consent: undefined }],
    ["zgoda false", { ...VALID, consent: false }],
    ["zgoda jako tekst", { ...VALID, consent: "true" }],
    ["zły e-mail", { ...VALID, email: "ania@" }],
    ["e-mail z nową linią", { ...VALID, email: "ania@example.com\nBcc: x@example.com" }],
    ["pusta nazwa salonu", { ...VALID, salonName: "   " }],
    ["brak miejscowości", { ...VALID, city: undefined }],
    ["nazwa z nową linią", { ...VALID, salonName: "Salon\nInny" }],
    ["za długa wiadomość", { ...VALID, message: "a".repeat(BETA_SIGNUP_LIMITS.message + 1) }],
    ["nieznane pole", { ...VALID, extra: "x" }],
  ])("400: %s, bez wysyłki", async (_label, body) => {
    const r = await json(await post(body));
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ success: false, error: expect.any(String) });
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("200: wiadomość dokładnie na granicy 500 znaków", async () => {
    const r = await post({ ...VALID, message: "ą".repeat(BETA_SIGNUP_LIMITS.message) });
    expect(r.status).toBe(200);
  });

  it("400: treść nie jest JSON-em", async () => {
    expect((await post("{nie json")).status).toBe(400);
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("400: za duże ciało żądania", async () => {
    const r = await post({ ...VALID, message: "a".repeat(10_000) });
    expect(r.status).toBe(400);
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("pułapka wypełniona: 200 bez wysyłki", async () => {
    const r = await json(await post({ ...VALID, website: "https://spam.example" }));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true });
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.logger.info).toHaveBeenCalledWith("[BetaSignup] request", { outcome: "honeypot" });
  });

  it("429: limit na IP z Retry-After, bez wysyłki", async () => {
    m.checkAsync.mockResolvedValueOnce({ success: false, remaining: 0, reset: 120_500 });
    const r = await json(await post(VALID));
    expect(r.status).toBe(429);
    expect(r.headers.get("Retry-After")).toBe("121");
    expect(r.body).toEqual({ success: false, error: expect.any(String) });
    expect(m.checkAsync).toHaveBeenCalledWith("203.0.113.7");
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("500: wysyłka się nie udała, bez szczegółów błędu", async () => {
    m.sendEmail.mockResolvedValueOnce({ success: false, error: "provider_5xx" } as never);
    const r = await json(await post(VALID));
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("provider_5xx");
    expect(m.logger.error).toHaveBeenCalledWith("[BetaSignup] request", { outcome: "send_failed" });
  });

  it("500: wyjątek przy wysyłce, bez szczegółów błędu", async () => {
    m.sendEmail.mockRejectedValueOnce(new Error("ania@example.com sekret"));
    const r = await json(await post(VALID));
    expect(r.status).toBe(500);
    expect(JSON.stringify(r.body)).not.toContain("sekret");
  });

  it("log bez adresu e-mail i treści zgłoszenia", async () => {
    await post(VALID);
    m.sendEmail.mockResolvedValueOnce({ success: false } as never);
    await post(VALID);
    const logged = JSON.stringify([m.logger.info.mock.calls, m.logger.warn.mock.calls, m.logger.error.mock.calls]);
    expect(logged).not.toContain("ania@example.com");
    expect(logged).not.toContain("Studio Urody");
    expect(logged).not.toContain("Mamy dwa stanowiska");
    expect(m.logger.info).toHaveBeenCalledWith("[BetaSignup] request", { outcome: "sent" });
  });
});
