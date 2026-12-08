// @vitest-environment node
/**
 * Powiadomienie salonu o wycofaniu zgody na zdjęcie wizyty (src/lib/visit-photos/withdrawal-notice.ts,
 * autopilot A6): treść wpisu w panelu (zadanie „usuń post” tylko dla zdjęcia oznaczonego jako
 * opublikowane, bez danych klientki) i push do właściciela, który nigdy nie rzuca.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  rows: [] as unknown[],
  push: vi.fn(),
  raw: vi.fn(),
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
  forSalon: (salonId: string) => ({
    raw: (fn: (tx: unknown) => unknown) => {
      m.raw(salonId);
      return fn({ select: () => chain() });
    },
  }),
}));
vi.mock("@/lib/push", () => ({ sendPushNotification: m.push }));
vi.mock("@/lib/logger", () => ({ logger: m.logger }));

import {
  PHOTO_WITHDRAWAL_NOTICE_URL,
  photoWithdrawalNoticeText,
  pushPhotoWithdrawalToOwner,
} from "@/lib/visit-photos/withdrawal-notice";

const SALON = "11111111-1111-4111-8111-111111111111";
const PHOTO = "22222222-2222-4222-8222-222222222222";
// 23:30 UTC 4 grudnia = 5 grudnia w Warszawie (data na zegarze salonu).
const TAKEN = new Date("2026-12-04T23:30:00Z");
const SHARED = new Date("2026-12-06T10:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  m.rows = [{ ownerId: "owner-1" }];
  m.push.mockResolvedValue({ success: true, sent: 1, failed: 0 });
});

describe("photoWithdrawalNoticeText", () => {
  it("wycofanie linkiem, zdjęcie nieopublikowane: data zdjęcia na zegarze salonu, bez zadania", () => {
    const text = photoWithdrawalNoticeText({ source: "link_zdjecia", takenAt: TAKEN, sharedAt: null });
    expect(text).toBe(
      "Zgoda na zdjęcie z wizyty z 5 grudnia 2026 została wycofana linkiem z e-maila. Zdjęcie usunęliśmy z karty i z galerii salonu."
    );
    expect(text).not.toContain("Usuń post");
  });

  it("zdjęcie oznaczone jako opublikowane: zadanie „usuń post” z datą publikacji", () => {
    const text = photoWithdrawalNoticeText({ source: "link_zdjecia", takenAt: TAKEN, sharedAt: SHARED });
    expect(text).toContain("Do zrobienia: zdjęcie było oznaczone jako opublikowane 6 grudnia 2026.");
    expect(text).toContain("Usuń post z Instagrama i Facebooka");
  });

  it("wycofanie przez personel i brak wiersza zdjęcia (powtórne wycofanie): tekst bez daty", () => {
    expect(photoWithdrawalNoticeText({ source: "personel", takenAt: null, sharedAt: null })).toBe(
      "Zgoda na zdjęcie z wizyty została wycofana w panelu salonu. Zdjęcie usunęliśmy z karty i z galerii salonu."
    );
  });
});

describe("pushPhotoWithdrawalToOwner", () => {
  it("push do właściciela salonu z adresem listy powiadomień; zadanie „usuń post” przy opublikowanym", async () => {
    await pushPhotoWithdrawalToOwner({ salonId: SALON, photoId: PHOTO, wasPublished: true });
    expect(m.raw).toHaveBeenCalledWith(SALON);
    expect(m.push).toHaveBeenCalledWith("owner-1", {
      title: "Wycofana zgoda na zdjęcie",
      body: "Zdjęcie zostało usunięte. Usuń też post z Instagrama i Facebooka.",
      tag: `visit-photo-withdrawn-${PHOTO}`,
      data: { url: PHOTO_WITHDRAWAL_NOTICE_URL },
      salonId: SALON,
    });
  });

  it("zdjęcie nieopublikowane: treść bez zadania", async () => {
    await pushPhotoWithdrawalToOwner({ salonId: SALON, photoId: PHOTO, wasPublished: false });
    const msg = m.push.mock.calls[0]![1] as { body: string };
    expect(msg.body).toBe("Zdjęcie zostało usunięte z karty i galerii salonu.");
  });

  it("salon bez właściciela albo nie znaleziony: bez pusha", async () => {
    m.rows = [{ ownerId: null }];
    await pushPhotoWithdrawalToOwner({ salonId: SALON, photoId: PHOTO, wasPublished: false });
    m.rows = [];
    await pushPhotoWithdrawalToOwner({ salonId: SALON, photoId: PHOTO, wasPublished: false });
    expect(m.push).not.toHaveBeenCalled();
  });

  it("błąd pusha albo bazy: nigdy wyjątek, ostrzeżenie w logu tylko z id salonu", async () => {
    m.push.mockRejectedValue(new Error("push down"));
    await expect(pushPhotoWithdrawalToOwner({ salonId: SALON, photoId: PHOTO, wasPublished: true })).resolves.toBeUndefined();
    expect(m.logger.warn).toHaveBeenCalledWith("[VisitPhotos] withdrawal push failed", expect.objectContaining({ salonId: SALON }));
    expect(JSON.stringify(m.logger.warn.mock.calls)).not.toContain("owner-1");
  });
});
