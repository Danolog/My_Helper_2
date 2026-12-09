// @vitest-environment node
/**
 * Wiadomości z linkiem zdjęcia (src/lib/visit-photos/link-email.ts, autopilot A4b): adres tylko
 * z karty zdjęcia, link we fragmencie adresu (`/zdjecie#<token>`), ślad
 * `visit_photo.consent_link_issued` z kanałem bez adresu (W4) i numerem wersji oświadczenia personelu
 * dopiero po udanej wysyłce,
 * brak adresu = nic nie wydane, pusta nazwa salonu = błąd (T6).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: [] as unknown[],
  issue: vi.fn(),
  sendEmail: vi.fn(),
  audit: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Łańcuch zapytania Drizzle, który na końcu daje `m.rows`. */
function chain(): unknown {
  const target: Record<string, unknown> = {};
  const proxy: unknown = new Proxy(target, {
    get(_t, prop) {
      if (prop === "then") return (resolve: (v: unknown) => void) => resolve(m.rows);
      return () => proxy;
    },
  });
  return proxy;
}

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (fn: (tx: unknown) => unknown) => fn({ select: () => chain() }) }),
}));
vi.mock("@/lib/visit-photos/consents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/visit-photos/consents")>()),
  issuePhotoConsentLink: m.issue,
}));
vi.mock("@/lib/visit-photos/repository", () => ({ auditVisitPhoto: m.audit }));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: m.sendEmail,
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import { consentContactHash } from "@/lib/consents/contact";
import { PhotoConsentSalonNameError } from "@/lib/consents/texts";
import { PhotoConsentError } from "@/lib/visit-photos/consents";
import {
  sendPhotoConsentRequestEmail,
  sendPhotoWithdrawalLinkEmail,
  sendPhotoWithdrawnEmail,
  WITHDRAWAL_LINK_EMAIL_RECIPIENT_CHANGED_CODE,
  WITHDRAWN_EMAIL_RECIPIENT_CHANGED_CODE,
} from "@/lib/visit-photos/link-email";

const SALON = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
const TOKEN = "T".repeat(43);
/** Konto personelu z oświadczeniem, że adres podała klientka. */
const ISSUER = { actorUserId: "u1", recipientConfirmed: true, statementVersion: "zdjecie.adres.v1" } as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.pl");
  m.rows = [{ clientId: "c1", email: "  Ania@Example.PL ", salonName: "Salon Ania" }];
  m.issue.mockResolvedValue({ token: TOKEN, expiresAt: new Date(), recipient: "ania@example.pl" });
  m.sendEmail.mockResolvedValue({ success: true });
});

describe("sendPhotoConsentRequestEmail", () => {
  it("adres z karty, link we fragmencie, ślad z kanałem bez adresu po wysyłce", async () => {
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).resolves.toEqual({ sent: true });
    const msg = m.sendEmail.mock.calls[0]![0] as { to: string; html: string; salonId: string; subject: string };
    expect(msg.to).toBe("ania@example.pl");
    expect(msg.salonId).toBe(SALON);
    expect(msg.html).toContain(`https://app.example.pl/zdjecie#${TOKEN}`);
    expect(msg.html).not.toContain(`/zdjecie/${TOKEN}`);
    // Temat trafia do notifications: bez tokenu.
    expect(msg.subject).not.toContain(TOKEN);
    expect(m.audit).toHaveBeenCalledWith("visit_photo.consent_link_issued", {
      salonId: SALON,
      photoId: PHOTO,
      actorUserId: "u1",
      reason: "channel:email",
      // Numer wersji treści oświadczenia personelu w trwałym śladzie wydania linku.
      statementVersion: "zdjecie.adres.v1",
      // SEC-A4b-1: skrót HMAC adresu (43 znaki base64url), nigdy adres.
      recipientHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(JSON.stringify(m.audit.mock.calls)).not.toMatch(/example\.pl|T{43}/i);
    // wydanie linku dostaje konto i oświadczenie personelu (trwały zapis w bazie).
    expect(m.issue).toHaveBeenCalledWith(SALON, PHOTO, ISSUER);
  });

  it("adres na karcie inny niż przy zdjęciu → CARD_EMAIL_CHANGED, bez wysyłki i śladu", async () => {
    m.issue.mockRejectedValue(new PhotoConsentError("CARD_EMAIL_CHANGED"));
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).rejects.toMatchObject({ code: "CARD_EMAIL_CHANGED" });
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("karta bez poprawnego adresu: nic nie wydane (poprzedni link ważny), bez śladu", async () => {
    m.rows = [{ clientId: "c1", email: "bez-malpy", salonName: "Salon Ania" }];
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).resolves.toEqual({ sent: false, reason: "no_email" });
    expect(m.issue).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("SEC-A4b-1: wysyłka na adres powiązany z tokenem w transakcji wydania, nie ze wstępnego odczytu", async () => {
    m.issue.mockResolvedValue({ token: TOKEN, expiresAt: new Date(), recipient: "nowy@example.pl" });
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).resolves.toEqual({ sent: true });
    expect((m.sendEmail.mock.calls[0]![0] as { to: string }).to).toBe("nowy@example.pl");
  });

  it("SEC-A4b-1: adres zniknął z karty przed wydaniem → NO_EMAIL, bez wysyłki i śladu", async () => {
    m.issue.mockRejectedValue(new PhotoConsentError("NO_EMAIL"));
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).rejects.toMatchObject({ code: "NO_EMAIL" });
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("wysyłka nie wyszła: send_failed, bez śladu wysłania", async () => {
    m.sendEmail.mockResolvedValue({ success: false, error: "provider" });
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).resolves.toEqual({ sent: false, reason: "send_failed" });
    expect(m.audit).not.toHaveBeenCalled();
  });

  it("pusta nazwa salonu (T6): błąd przed wydaniem linku", async () => {
    m.rows = [{ clientId: "c1", email: "ania@example.pl", salonName: "  " }];
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).rejects.toBeInstanceOf(PhotoConsentSalonNameError);
    expect(m.issue).not.toHaveBeenCalled();
  });

  it("zdjęcie spoza salonu → NOT_FOUND; bez karty → NO_CLIENT", async () => {
    m.rows = [];
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).rejects.toMatchObject({ code: "NOT_FOUND" });
    m.rows = [{ clientId: null, email: null, salonName: "Salon Ania" }];
    await expect(sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER)).rejects.toMatchObject({ code: "NO_CLIENT" });
  });
});

describe("sendPhotoWithdrawalLinkEmail", () => {
  const input = {
    salonId: SALON,
    clientId: "c1",
    salonName: "Salon Ania",
    withdrawalToken: TOKEN,
    // Skrót adresu, na który poszedł link decyzji.
    recipientHash: consentContactHash("email", "ania@example.pl"),
  };

  it("wysyła trwały link wycofania we fragmencie adresu na adres z karty", async () => {
    m.rows = [{ email: "ania@example.pl" }];
    await expect(sendPhotoWithdrawalLinkEmail(input)).resolves.toBe(true);
    const msg = m.sendEmail.mock.calls[0]![0] as { to: string; html: string };
    expect(msg.to).toBe("ania@example.pl");
    expect(msg.html).toContain(`https://app.example.pl/zdjecie#${TOKEN}`);
  });

  it("adres na karcie zmieniony po zdjęciu: bez wysyłki, log ze stałym kodem, bez adresu i tokenu", async () => {
    m.rows = [{ email: "obca@example.pl" }];
    await expect(sendPhotoWithdrawalLinkEmail(input)).resolves.toBe(false);
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.logger.warn).toHaveBeenCalledWith(
      expect.any(String),
      { code: WITHDRAWAL_LINK_EMAIL_RECIPIENT_CHANGED_CODE, salonId: SALON }
    );
    expect(JSON.stringify(m.logger.warn.mock.calls)).not.toMatch(/example\.pl|T{43}/);
  });

  it("brak skrótu adresu przy zdjęciu: bez wysyłki", async () => {
    m.rows = [{ email: "ania@example.pl" }];
    await expect(sendPhotoWithdrawalLinkEmail({ ...input, recipientHash: null })).resolves.toBe(false);
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("bez adresu albo przy błędzie: false, nigdy wyjątek, bez tokenu w logu", async () => {
    m.rows = [{ email: null }];
    await expect(sendPhotoWithdrawalLinkEmail(input)).resolves.toBe(false);
    m.rows = [{ email: "ania@example.pl" }];
    m.sendEmail.mockRejectedValue(new Error("boom"));
    await expect(sendPhotoWithdrawalLinkEmail(input)).resolves.toBe(false);
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain(TOKEN);
  });
});

describe("sendPhotoWithdrawnEmail (A6)", () => {
  const INPUT = {
    salonId: SALON,
    clientId: "c1",
    salonName: "Salon <Ania>",
    wasPublished: false,
    // Skrót adresu, na który poszedł link (zapisany przy zdjęciu i zgodzie).
    recipientHash: consentContactHash("email", "ania@example.pl"),
  };

  beforeEach(() => {
    m.rows = [{ email: "  Ania@Example.PL " }];
  });

  it("potwierdzenie na adres z karty: nazwa salonu bezpieczna w HTML, bez linku i bez zadania posta", async () => {
    await expect(sendPhotoWithdrawnEmail(INPUT)).resolves.toBe(true);
    const msg = m.sendEmail.mock.calls[0]![0] as { to: string; html: string; salonId: string; clientId: string; subject: string };
    expect(msg).toMatchObject({ to: "ania@example.pl", salonId: SALON, clientId: "c1" });
    expect(msg.subject).toBe("Salon <Ania>: zgoda na zdjęcie wycofana");
    expect(msg.html).toContain("Salon &lt;Ania&gt;");
    expect(msg.html).not.toContain("Salon <Ania>");
    expect(msg.html).toContain("Zdjęcie usunęliśmy z karty, z galerii salonu i z serwisu MyHelper.");
    expect(msg.html).not.toContain("/zdjecie#");
    expect(msg.html).not.toContain("Instagrama");
  });

  it("zdjęcie oznaczone jako opublikowane: wiadomość mówi o zadaniu usunięcia posta", async () => {
    await sendPhotoWithdrawnEmail({ ...INPUT, wasPublished: true });
    const msg = m.sendEmail.mock.calls[0]![0] as { html: string };
    expect(msg.html).toContain("żeby usunął post z Instagrama i Facebooka");
  });

  it("bez nazwy salonu: temat i treść bez nazwy", async () => {
    await sendPhotoWithdrawnEmail({ ...INPUT, salonName: null });
    const msg = m.sendEmail.mock.calls[0]![0] as { html: string; subject: string };
    expect(msg.subject).toBe("Zgoda na zdjęcie wycofana");
    expect(msg.html).toContain("z wizyty w salonie.");
  });

  it("adres na karcie zmieniony po zdjęciu: bez wysyłki, log ze stałym kodem bez adresu", async () => {
    m.rows = [{ email: "ktos.inny@example.pl" }];
    await expect(sendPhotoWithdrawnEmail(INPUT)).resolves.toBe(false);
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.logger.warn).toHaveBeenCalledWith("[VisitPhotos] withdrawal confirmation e-mail skipped", {
      code: WITHDRAWN_EMAIL_RECIPIENT_CHANGED_CODE,
      salonId: SALON,
    });
    expect(JSON.stringify(m.logger.warn.mock.calls)).not.toMatch(/example\.pl/i);
  });

  it("ta sama skrzynka inną wielkością liter: wysyłka; brak skrótu odbiorcy: bez wysyłki", async () => {
    m.rows = [{ email: "ANIA@example.PL" }];
    await expect(sendPhotoWithdrawnEmail(INPUT)).resolves.toBe(true);
    await expect(sendPhotoWithdrawnEmail({ ...INPUT, recipientHash: null })).resolves.toBe(false);
    expect(m.sendEmail).toHaveBeenCalledTimes(1);
  });

  it("karta bez poprawnego adresu albo bez karty: false, bez wysyłki", async () => {
    m.rows = [{ email: "nie-adres" }];
    await expect(sendPhotoWithdrawnEmail(INPUT)).resolves.toBe(false);
    m.rows = [];
    await expect(sendPhotoWithdrawnEmail(INPUT)).resolves.toBe(false);
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("wysyłka odrzucona albo wyjątek: false, nigdy wyjątek, log bez adresu", async () => {
    m.sendEmail.mockResolvedValueOnce({ success: false, error: "provider" });
    await expect(sendPhotoWithdrawnEmail(INPUT)).resolves.toBe(false);
    m.sendEmail.mockRejectedValueOnce(new Error("boom"));
    await expect(sendPhotoWithdrawnEmail(INPUT)).resolves.toBe(false);
    expect(m.logger.warn).toHaveBeenCalledWith("[VisitPhotos] withdrawal confirmation e-mail not sent", { salonId: SALON, reason: "provider" });
    expect(m.logger.error).toHaveBeenCalledWith("[VisitPhotos] withdrawal confirmation e-mail failed", expect.objectContaining({ salonId: SALON }));
    expect(JSON.stringify([m.logger.warn.mock.calls, m.logger.error.mock.calls])).not.toMatch(/example\.pl/i);
  });
});

describe("wiadomości o zdjęciu bez treści handlowej", () => {
  /**
   * Słowa, które w wiadomości o zdjęciu oznaczałyby informację handlową (oferta salonu, zachęta do
   * rezerwacji). Stopka układu („system rezerwacji dla salonów”) to podpis nadawcy, nie oferta.
   */
  const COMMERCIAL = /rabat|promocj|zniżk|ofert|wolny termin|wolne terminy|wolnych termin|zarezerwuj|umów się|newsletter/i;

  function sentMessages(): Array<{ subject: string; html: string }> {
    return m.sendEmail.mock.calls.map(([msg]) => msg as { subject: string; html: string });
  }

  it("prośba o zgodę, link wycofania i potwierdzenie wycofania: tylko sprawa zdjęcia, linki tylko do /zdjecie", async () => {
    const recipientHash = consentContactHash("email", "ania@example.pl");
    await sendPhotoConsentRequestEmail(SALON, PHOTO, ISSUER);
    m.rows = [{ email: "ania@example.pl" }];
    await sendPhotoWithdrawalLinkEmail({ salonId: SALON, clientId: "c1", salonName: "Salon Ania", withdrawalToken: TOKEN, recipientHash });
    await sendPhotoWithdrawnEmail({ salonId: SALON, clientId: "c1", salonName: "Salon Ania", wasPublished: true, recipientHash });

    const messages = sentMessages();
    expect(messages).toHaveLength(3);
    for (const msg of messages) {
      expect(msg.subject).not.toMatch(COMMERCIAL);
      expect(msg.html).not.toMatch(COMMERCIAL);
      const hrefs = [...msg.html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
      for (const href of hrefs) expect(href).toMatch(/^https:\/\/app\.example\.pl\/zdjecie#/);
    }
  });
});
