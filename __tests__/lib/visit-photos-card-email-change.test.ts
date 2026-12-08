// @vitest-environment node
/**
 * SEC-A4b-1: zmiana adresu e-mail na karcie przy zdjęciu czekającym na decyzję
 * (src/lib/visit-photos/card-email-change.ts). Tu: porównanie adresów przed bazą zdjęć
 * i wiadomość na POPRZEDNI adres (bez zdjęcia, tokenu i nowego adresu; nigdy nie rzuca).
 * Zapytanie o zdjęcia bez decyzji i trasa PUT /api/clients/[id] na bazie:
 * __tests__/pg/visit-photo-card-email-change.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  queue: [] as unknown[][],
  selects: 0,
  sendEmail: vi.fn(),
  allow: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** Łańcuch zapytania Drizzle: po `await` daje kolejny wynik z kolejki. */
function chain(): unknown {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_t, prop) {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve(m.queue.shift() ?? []);
        return () => proxy;
      },
    }
  );
  return proxy;
}

const tx = {
  select: () => {
    m.selects += 1;
    return chain();
  },
};

vi.mock("@/lib/server/repository", () => ({
  forSalon: () => ({ raw: (fn: (t: unknown) => unknown) => fn(tx) }),
}));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: m.sendEmail,
}));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));
vi.mock("@/lib/email-recipient-limit", () => ({ allowEmailToRecipient: m.allow }));

import type { DbTx } from "@/lib/server/repository";
import {
  notifyPreviousEmailOfPhotoCardChange,
  previousEmailToNotifyInTx,
} from "@/lib/visit-photos/card-email-change";

const SALON = "11111111-1111-4111-8111-111111111111";
const CLIENT = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
  m.queue = [];
  m.selects = 0;
  m.sendEmail.mockResolvedValue({ success: true });
  m.allow.mockResolvedValue(true);
});

describe("previousEmailToNotifyInTx", () => {
  it("ten sam adres po normalizacji → null, bez pytania o zdjęcia", async () => {
    m.queue = [[{ email: "Ania@Example.pl" }]];
    await expect(previousEmailToNotifyInTx(tx as unknown as DbTx, SALON, CLIENT, " ania@example.PL ")).resolves.toBeNull();
    expect(m.selects).toBe(1);
  });

  it("karta bez poprawnego adresu albo brak karty → null (nie ma kogo powiadomić)", async () => {
    m.queue = [[{ email: null }]];
    await expect(previousEmailToNotifyInTx(tx as unknown as DbTx, SALON, CLIENT, "nowy@example.pl")).resolves.toBeNull();
    m.queue = [[]];
    await expect(previousEmailToNotifyInTx(tx as unknown as DbTx, SALON, CLIENT, "nowy@example.pl")).resolves.toBeNull();
  });
});

describe("notifyPreviousEmailOfPhotoCardChange", () => {
  const input = { salonId: SALON, clientId: CLIENT, previousEmail: "ania@example.pl" };

  it("wiadomość na poprzedni adres: bez linku do zdjęcia i tokenu; log ze skrótem, bez adresu", async () => {
    m.queue = [[{ name: "Salon <Ania>" }]];
    await expect(notifyPreviousEmailOfPhotoCardChange(input)).resolves.toBe(true);
    const msg = m.sendEmail.mock.calls[0]![0] as { to: string; html: string; subject: string; salonId: string };
    expect(msg.to).toBe("ania@example.pl");
    expect(msg.salonId).toBe(SALON);
    expect(msg.html).not.toContain("/zdjecie");
    expect(msg.html).toContain("Salon &lt;Ania&gt;");
    expect(msg.subject).toContain("zmiana adresu e-mail");
    // Treść bezosobowa i warunkowa (Ryan, #792): bez form żeńskich, bez twierdzenia, że link wysłano.
    expect(msg.html).toContain("Jeśli otrzymano wcześniej link do decyzji o zdjęciu z wizyty, przestał on działać.");
    expect(msg.html).toContain("zdjęcie nie jest publikowane");
    expect(msg.html).not.toMatch(/otrzymałaś|Wysłany wcześniej link/);
    expect(msg.html).not.toContain("nowy");
    expect(m.allow).toHaveBeenCalledWith("ania@example.pl");
    expect(JSON.stringify(m.logger.info.mock.calls)).not.toContain("ania@example.pl");
    expect(m.logger.info).toHaveBeenCalledWith(
      "[VisitPhotos] card email changed with photo awaiting decision",
      expect.objectContaining({ salonId: SALON, notified: true, recipientHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) })
    );
  });

  it("limit wiadomości na odbiorcę wyczerpany albo błąd licznika → bez wysyłki, false, log bez adresu", async () => {
    m.allow.mockResolvedValueOnce(false);
    await expect(notifyPreviousEmailOfPhotoCardChange(input)).resolves.toBe(false);
    m.allow.mockRejectedValueOnce(new Error("redis down"));
    await expect(notifyPreviousEmailOfPhotoCardChange(input)).resolves.toBe(false);
    expect(m.sendEmail).not.toHaveBeenCalled();
    expect(m.logger.warn).toHaveBeenCalledWith(
      "[VisitPhotos] card email change notice skipped: recipient limit",
      expect.objectContaining({ salonId: SALON, recipientHash: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) })
    );
    expect(JSON.stringify(m.logger.warn.mock.calls)).not.toContain("ania@example.pl");
  });

  it("wysyłka odrzucona → false; wyjątek → false, nigdy nie rzuca, log bez adresu", async () => {
    m.queue = [[{ name: "Salon" }]];
    m.sendEmail.mockResolvedValueOnce({ success: false, error: "provider" });
    await expect(notifyPreviousEmailOfPhotoCardChange(input)).resolves.toBe(false);
    m.queue = [[{ name: "Salon" }]];
    m.sendEmail.mockRejectedValueOnce(new Error("boom"));
    await expect(notifyPreviousEmailOfPhotoCardChange(input)).resolves.toBe(false);
    expect(JSON.stringify(m.logger.error.mock.calls)).not.toContain("ania@example.pl");
  });
});
