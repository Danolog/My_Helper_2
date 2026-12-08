// @vitest-environment node
/**
 * Wysyłka powiadomień o okienkach (`src/lib/slot-notifications/send.ts`) bez bazy:
 * transakcja salonu to budowniczy drizzle `pg-proxy`, który zapisuje SQL
 * z parametrami i zwraca wiersze z kolejki. Zgoda: atrapa
 * `findSendableConsentInTx` (regułę sprawdza consents-registry.test.ts),
 * e-mail: atrapa `sendEmail`. Indeks dobowy, RLS i uprawnienia: testy pg.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  captured: [] as Array<{ sql: string; params: unknown[] }>,
  rows: [] as Array<[RegExp, unknown[][]]>,
  salons: [] as string[],
  findSendable: vi.fn(),
  sendEmail: vi.fn(),
  modules: vi.fn(),
  logInfo: vi.fn(),
  quiet: vi.fn(),
}));

vi.mock("@/lib/server/repository", async () => {
  const { drizzle: proxy } = await import("drizzle-orm/pg-proxy");
  const tx = proxy(async (sql: string, params: unknown[]) => {
    h.captured.push({ sql, params });
    const hit = h.rows.find(([re]) => re.test(sql));
    if (hit) h.rows.splice(h.rows.indexOf(hit), 1);
    return { rows: hit ? hit[1] : [] };
  });
  return {
    forSalon: (salonId: string) => {
      h.salons.push(salonId);
      return { raw: (fn: (t: unknown) => unknown) => fn(tx) };
    },
  };
});
vi.mock("@/lib/consents/registry", () => ({ findSendableConsentInTx: h.findSendable }));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: h.sendEmail,
}));
vi.mock("@/lib/server/modules", () => ({ getSalonModules: h.modules }));
vi.mock("@/lib/waiting-list", () => ({ isWaitingListSmsQuietTime: h.quiet }));
vi.mock("@/lib/logger", () => ({ logger: { info: h.logInfo, warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { verifyOneClickToken } from "@/lib/consents/one-click-token";
import { SLOT_OFFER_EMAIL_TEMPLATE_VERSION } from "@/lib/slot-notifications/constants";
import { listSlotOfferCandidates, notifySlotOffer, SlotOfferLinkError } from "@/lib/slot-notifications/send";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
/** Sekret podpisu tokenu jednego kliknięcia: losowy na przebieg, bez literału w repo. */
const ONE_CLICK_SECRET = randomBytes(32).toString("hex");
const SERVICE = "11111111-1111-4111-8111-111111111111";
const C1 = "c1c1c1c1-0000-4000-8000-000000000001";
const C2 = "c2c2c2c2-0000-4000-8000-000000000002";
const TOKEN = "T".repeat(43);
// Sobota 5.12.2026, 11:00 w Warszawie: doba salonu 2026-12-05, tydzień od 2026-11-30.
const NOW = new Date("2026-12-05T10:00:00Z");

const CANDIDATES = /^select distinct "waiting_list"\."client_id" from "waiting_list"/;
const WEEK_COUNT = /^select count\(\*\)::int from "slot_offer_sends"/;
const INSERT = /^insert into "slot_offer_sends"/;

const INPUT = {
  salon: { id: SALON, name: "Studio Ola & Jan", slug: "studio-ola" },
  slot: { date: "2026-12-05", time: "14:00", serviceId: SERVICE, employeeId: null },
  serviceName: "Manicure",
  sentBy: "user-staff",
  now: NOW,
};

function consent(id: string, contact: string) {
  return { consentId: id, unsubscribeToken: TOKEN, contact };
}

beforeEach(() => {
  h.captured.length = 0;
  h.rows.length = 0;
  h.salons.length = 0;
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
  h.modules.mockResolvedValue({ waitingList: true, favoriteSalons: false });
  h.sendEmail.mockResolvedValue({ success: true, notificationId: "n1" });
  h.quiet.mockReturnValue(false);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("listSlotOfferCandidates", () => {
  it("lista oczekujących: warunek salonu, otwarte wpisy, usługa albo wpis bez usługi, bez blokady online", async () => {
    h.rows.push([CANDIDATES, [[C2], [C1]]]);
    expect(await listSlotOfferCandidates(SALON, SERVICE)).toEqual([C1, C2]);
    const q = h.captured.find((c) => CANDIDATES.test(c.sql))!;
    expect(q.sql).toContain('"waiting_list"."salon_id" = $');
    expect(q.sql).toContain('"waiting_list"."accepted" is null');
    expect(q.sql).toMatch(/"waiting_list"\."service_id" = \$\d+ or "waiting_list"\."service_id" is null/);
    expect(q.sql).toContain("not exists");
    expect(q.params).toContain(SERVICE);
    expect(h.salons.every((s) => s === SALON)).toBe(true);
  });

  it("bez usługi → bez warunku usługi", async () => {
    await listSlotOfferCandidates(SALON, null);
    expect(h.captured[0]!.sql).not.toContain('"service_id" = $');
  });

  it("moduł listy oczekujących wyłączony, ulubione zamrożone → zero kart, bez zapytań", async () => {
    h.modules.mockResolvedValue({ waitingList: false, favoriteSalons: true });
    expect(await listSlotOfferCandidates(SALON, SERVICE)).toEqual([]);
    expect(h.captured).toEqual([]);
  });
});

describe("notifySlotOffer", () => {
  it("dwie karty ze zgodą → ślad przed wysyłką i dwa e-maile z linkiem rezerwacji i wypisania", async () => {
    h.rows.push([CANDIDATES, [[C1], [C2]]]);
    h.findSendable.mockResolvedValueOnce(consent("k1", "a@example.test")).mockResolvedValueOnce(consent("k2", "b@example.test"));
    h.rows.push([WEEK_COUNT, [[0]]], [INSERT, [["s1"]]], [WEEK_COUNT, [[1]]], [INSERT, [["s2"]]]);

    const result = await notifySlotOffer(INPUT);

    expect(result).toEqual({ candidates: 2, sent: 2, skippedNoConsent: 0, skippedLimit: 0, failed: 0, skippedQuietHours: 0 });
    expect(h.findSendable).toHaveBeenCalledWith(expect.anything(), SALON, C1, "okienka", "email");
    const inserts = h.captured.filter((c) => INSERT.test(c.sql));
    expect(inserts).toHaveLength(2);
    expect(inserts[0]!.sql).toContain("on conflict do nothing");
    expect(inserts[0]!.params).toEqual(
      expect.arrayContaining([SALON, C1, "k1", "email", SERVICE, "2026-12-05", "user-staff", SLOT_OFFER_EMAIL_TEMPLATE_VERSION])
    );
    const week = h.captured.find((c) => WEEK_COUNT.test(c.sql))!;
    expect(week.params).toEqual(expect.arrayContaining([SALON, C1, "2026-11-30", "2026-12-05"]));

    expect(h.sendEmail).toHaveBeenCalledTimes(2);
    const [msg] = h.sendEmail.mock.calls[0]!;
    expect(msg).toMatchObject({ to: "a@example.test", salonId: SALON, clientId: C1 });
    expect(msg.subject).toContain("Studio Ola & Jan");
    expect(msg.text).toContain("https://app.example.test/s/studio-ola?termin=2026-12-05T14%3A00");
    expect(msg.text).toContain("zrodlo=okienko");
    // Token wypisania we fragmencie adresu, nie w ścieżce.
    expect(msg.text).toContain(`https://app.example.test/wypisz#${TOKEN}`);
    expect(msg.html).toContain(`/wypisz#${TOKEN}`);
    // Zgoda "k1" nie jest UUID: tokenu jednego kliknięcia brak, więc bez nagłówków (link w treści zostaje).
    expect(msg.headers).toBeUndefined();
    expect(msg.text).not.toContain(`/wypisz/${TOKEN}`);
  });

  it("bez zgody (albo adres zmieniony po zgodzie) → pominięta, bez śladu i bez e-maila", async () => {
    h.rows.push([CANDIDATES, [[C1]]]);
    h.findSendable.mockResolvedValueOnce(null);
    expect(await notifySlotOffer(INPUT)).toMatchObject({ candidates: 1, sent: 0, skippedNoConsent: 1 });
    expect(h.captured.some((c) => INSERT.test(c.sql) || WEEK_COUNT.test(c.sql))).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("limit tygodniowy (2 w tym tygodniu) → pominięta, bez śladu", async () => {
    h.rows.push([CANDIDATES, [[C1]]], [WEEK_COUNT, [[2]]]);
    h.findSendable.mockResolvedValueOnce(consent("k1", "a@example.test"));
    expect(await notifySlotOffer(INPUT)).toMatchObject({ sent: 0, skippedLimit: 1 });
    expect(h.captured.some((c) => INSERT.test(c.sql))).toBe(false);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("limit dobowy: indeks odrzuca zapis (już była wiadomość dziś) → pominięta, bez e-maila", async () => {
    h.rows.push([CANDIDATES, [[C1]]], [WEEK_COUNT, [[1]]], [INSERT, []]);
    h.findSendable.mockResolvedValueOnce(consent("k1", "a@example.test"));
    expect(await notifySlotOffer(INPUT)).toMatchObject({ sent: 0, skippedLimit: 1 });
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("wysyłka nie wyszła → failed, ślad zostaje (limit zużyty)", async () => {
    h.rows.push([CANDIDATES, [[C1]]], [WEEK_COUNT, [[0]]], [INSERT, [["s1"]]]);
    h.findSendable.mockResolvedValueOnce(consent("k1", "a@example.test"));
    h.sendEmail.mockResolvedValueOnce({ success: false, error: "send_failed" });
    expect(await notifySlotOffer(INPUT)).toMatchObject({ sent: 0, failed: 1 });
  });

  it("zero kart → zero wiadomości", async () => {
    expect(await notifySlotOffer(INPUT)).toEqual({
      candidates: 0,
      sent: 0,
      skippedNoConsent: 0,
      skippedLimit: 0,
      failed: 0,
      skippedQuietHours: 0,
    });
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("adres aplikacji bez https → SlotOfferLinkError przed jakimkolwiek odczytem", async () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.test");
    await expect(notifySlotOffer(INPUT)).rejects.toBeInstanceOf(SlotOfferLinkError);
    expect(h.captured).toEqual([]);
    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it("log: same liczby i id salonu, bez adresu i tokenu", async () => {
    h.rows.push([CANDIDATES, [[C1]]], [WEEK_COUNT, [[0]]], [INSERT, [["s1"]]]);
    h.findSendable.mockResolvedValueOnce(consent("k1", "a@example.test"));
    await notifySlotOffer(INPUT);
    const logged = JSON.stringify(h.logInfo.mock.calls);
    expect(logged).toContain(SALON);
    expect(logged).not.toContain("a@example.test");
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain(C1);
  });

  describe("cisza 21:00–8:00 w trakcie wysyłki", () => {
    it("cisza po pierwszej wiadomości → reszta kart bez śladu i bez e-maila, policzona jako wstrzymana", async () => {
      h.rows.push([CANDIDATES, [[C1], [C2]]], [WEEK_COUNT, [[0]]], [INSERT, [["s1"]]]);
      h.findSendable.mockResolvedValueOnce(consent("k1", "a@example.test"));
      h.quiet.mockReturnValueOnce(false).mockReturnValue(true);

      const result = await notifySlotOffer(INPUT);

      expect(result).toMatchObject({ candidates: 2, sent: 1, skippedQuietHours: 1 });
      expect(h.sendEmail).toHaveBeenCalledTimes(1);
      expect(h.captured.filter((c) => INSERT.test(c.sql))).toHaveLength(1);
      expect(h.findSendable).toHaveBeenCalledTimes(1);
    });

    it("cisza sprawdzana zegarem przed KAŻDĄ kartą, nie chwilą startu", async () => {
      h.rows.push([CANDIDATES, [[C1], [C2]]], [WEEK_COUNT, [[0]]], [INSERT, [["s1"]]], [WEEK_COUNT, [[0]]], [INSERT, [["s2"]]]);
      h.findSendable.mockResolvedValueOnce(consent("k1", "a@example.test")).mockResolvedValueOnce(consent("k2", "b@example.test"));
      const ticks = [new Date("2026-12-05T19:59:00Z"), new Date("2026-12-05T19:59:30Z")];
      const clock = vi.fn(() => ticks.shift()!);

      await notifySlotOffer({ ...INPUT, clock });

      expect(clock).toHaveBeenCalledTimes(2);
      expect(h.quiet.mock.calls.map(([d]) => (d as Date).toISOString())).toEqual([
        "2026-12-05T19:59:00.000Z",
        "2026-12-05T19:59:30.000Z",
      ]);
    });

    it("cisza od razu (wyścig z bramką trasy) → zero śladów i e-maili", async () => {
      h.rows.push([CANDIDATES, [[C1], [C2]]]);
      h.quiet.mockReturnValue(true);
      expect(await notifySlotOffer(INPUT)).toMatchObject({ candidates: 2, sent: 0, skippedQuietHours: 2 });
      expect(h.captured.some((c) => INSERT.test(c.sql) || WEEK_COUNT.test(c.sql))).toBe(false);
      expect(h.sendEmail).not.toHaveBeenCalled();
    });
  });
});

describe("notifySlotOffer — nagłówki List-Unsubscribe (RFC 8058)", () => {
  const CONSENT = "0e0e0e0e-0000-4000-8000-00000000000e";

  function oneCandidate() {
    h.rows.push([CANDIDATES, [[C1]]]);
    h.findSendable.mockResolvedValueOnce(consent(CONSENT, "a@example.test"));
    h.rows.push([WEEK_COUNT, [[0]]], [INSERT, [["s1"]]]);
  }

  it("z sekretem: podpisany token jednego kliknięcia tej zgody, nigdy stały token wypisania", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", ONE_CLICK_SECRET);
    oneCandidate();

    await notifySlotOffer(INPUT);

    const [msg] = h.sendEmail.mock.calls[0]!;
    expect(msg.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const match = /^<https:\/\/app\.example\.test\/api\/consents\/unsubscribe\/one-click\?token=([^>]+)>$/.exec(
      msg.headers["List-Unsubscribe"]
    );
    expect(match).not.toBeNull();
    expect(verifyOneClickToken(match![1])).toEqual({ salonId: SALON, consentId: CONSENT });
    expect(JSON.stringify(msg.headers)).not.toContain(TOKEN);
  });

  it("bez sekretu: wiadomość wychodzi bez nagłówków (link w treści działa)", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    oneCandidate();

    const result = await notifySlotOffer(INPUT);

    expect(result.sent).toBe(1);
    const [msg] = h.sendEmail.mock.calls[0]!;
    expect(msg.headers).toBeUndefined();
    expect(msg.text).toContain(`/wypisz#${TOKEN}`);
  });
});
