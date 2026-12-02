import { describe, it, expect } from "vitest";
import { isTestPhoneNumber, TEST_PHONE_NUMBERS } from "@/lib/test-phone";
import { DEMO_OWNER_USER_ID, DEMO_SALON_ID } from "../../scripts/seed-demo-constants";
import {
  buildDemoSalonData,
  DEMO_FUTURE_DAYS,
  DEMO_HISTORY_DAYS,
  DEMO_INACTIVE_AFTER_DAYS,
  isPolishPublicHoliday,
  type DemoSalonData,
} from "../../scripts/seed-demo-data";
import { writeDemoSalon } from "../../scripts/seed-demo-write";

/**
 * Generator salonu demo (czysty moduł, bez bazy). Sprawdza to, czego potrzebuje
 * pokaz i asystent AI (liczby, okna 30/60 dni), oraz to, czego pilnuje baza
 * (EXCLUDE appointments_no_overlap) i blokada SMS (numery z puli testowej).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// Środa 12:30 w Warszawie: część dzisiejszych wizyt już się odbyła, część przed nami.
const REF = new Date("2026-12-02T11:30:00Z");

// Daty odniesienia w różnych porach roku, w tym niedziela i dni zmiany czasu (DST
// 29.03.2026 i 25.10.2026 wypadają w oknie historii części z nich). 15.01.2027 ma
// w oknie Wigilię, Boże Narodzenie, Nowy Rok i Trzech Króli.
const OTHER_REFS = [
  "2026-01-15T09:00:00Z",
  "2026-03-29T10:00:00Z",
  "2026-04-10T08:00:00Z",
  "2026-06-21T16:45:00Z",
  "2026-08-03T05:00:00Z",
  "2026-10-25T12:00:00Z",
  "2026-11-01T10:00:00Z",
  "2027-02-27T19:30:00Z",
  "2027-01-15T10:00:00Z",
].map((iso) => new Date(iso));

const WALL = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Warsaw",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});
const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Chwila → dzień i minuty w Warszawie (niezależnie od implementacji generatora). */
function wall(instant: Date) {
  const p = Object.fromEntries(WALL.formatToParts(instant).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAY[p.weekday!]!, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

function minutesOf(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
}

/** Wizyta odbyta = skończona przed chwilą odniesienia. Trwająca teraz jeszcze się nie odbyła. */
function isPast(data: DemoSalonData, a: DemoSalonData["appointments"][number]) {
  return a.endTime.getTime() <= data.referenceDate.getTime();
}

/**
 * Polskie święta ustawowe 2024–2027 spisane ręcznie z kalendarza (niezależnie od algorytmu
 * Wielkanocy w generatorze). Wielkanoc: 31.03.2024, 20.04.2025, 5.04.2026, 28.03.2027;
 * ruchome: Wielkanoc, Poniedziałek Wielkanocny, Zielone Świątki (+49), Boże Ciało (+60).
 * Wigilia wolna od 2025.
 */
const HOLIDAYS = new Set([
  "2024-01-01", "2024-01-06", "2024-03-31", "2024-04-01", "2024-05-01", "2024-05-03", "2024-05-19", "2024-05-30",
  "2024-08-15", "2024-11-01", "2024-11-11", "2024-12-25", "2024-12-26",
  "2025-01-01", "2025-01-06", "2025-04-20", "2025-04-21", "2025-05-01", "2025-05-03", "2025-06-08", "2025-06-19",
  "2025-08-15", "2025-11-01", "2025-11-11", "2025-12-24", "2025-12-25", "2025-12-26",
  "2026-01-01", "2026-01-06", "2026-04-05", "2026-04-06", "2026-05-01", "2026-05-03", "2026-05-24", "2026-06-04",
  "2026-08-15", "2026-11-01", "2026-11-11", "2026-12-24", "2026-12-25", "2026-12-26",
  "2027-01-01", "2027-01-06", "2027-03-28", "2027-03-29", "2027-05-01", "2027-05-03", "2027-05-16", "2027-05-27",
  "2027-08-15", "2027-11-01", "2027-11-11", "2027-12-24", "2027-12-25", "2027-12-26",
]);

function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  return items.reduce<Record<string, number>>((acc, item) => {
    acc[key(item)] = (acc[key(item)] ?? 0) + 1;
    return acc;
  }, {});
}

function appointmentsByClient(data: DemoSalonData) {
  const map = new Map<string, DemoSalonData["appointments"]>();
  for (const a of data.appointments) map.set(a.clientId!, [...(map.get(a.clientId!) ?? []), a]);
  return map;
}

/** Gwarancje bazy i grafiku — sprawdzane dla każdej daty odniesienia. */
function expectStructurallyValid(data: DemoSalonData) {
  expect(data.unplacedVisits).toBe(0);

  // Grafik: wizyta w dniu pracy pracownicy, od początku do końca w jej godzinach, bez przejścia przez północ.
  const schedules = new Map(data.workSchedules.map((s) => [`${s.employeeId}:${s.dayOfWeek}`, s]));
  const outside = data.appointments.filter((a) => {
    const start = wall(a.startTime);
    const end = wall(a.endTime);
    const s = schedules.get(`${a.employeeId}:${start.weekday}`);
    return !s || start.date !== end.date || start.minutes < minutesOf(s.startTime) || end.minutes > minutesOf(s.endTime);
  });
  expect(outside.map((a) => a.id)).toEqual([]);

  // EXCLUDE appointments_no_overlap (tsrange '[)', bez cancelled). Generator nie nakłada
  // nawet odwołanych, więc sprawdzamy ostrzej: wszystkie wizyty jednej pracownicy.
  const byEmployee = new Map<string, DemoSalonData["appointments"]>();
  for (const a of data.appointments) byEmployee.set(a.employeeId, [...(byEmployee.get(a.employeeId) ?? []), a]);
  const overlaps: string[] = [];
  for (const list of byEmployee.values()) {
    const sorted = [...list].sort((x, y) => x.startTime.getTime() - y.startTime.getTime());
    sorted.forEach((a, i) => {
      const next = sorted[i + 1];
      if (next && a.endTime.getTime() > next.startTime.getTime()) overlaps.push(`${a.id}/${next.id}`);
    });
  }
  expect(overlaps).toEqual([]);
  expect(data.appointments.every((a) => a.endTime.getTime() > a.startTime.getTime())).toBe(true);

  // Jedna klientka nie siedzi w dwóch fotelach naraz (EXCLUDE tego nie łapie: działa po pracownicy).
  const clientOverlaps: string[] = [];
  for (const list of appointmentsByClient(data).values()) {
    const sorted = [...list].sort((x, y) => x.startTime.getTime() - y.startTime.getTime());
    sorted.forEach((a, i) => {
      const next = sorted[i + 1];
      if (next && a.endTime.getTime() > next.startTime.getTime()) clientOverlaps.push(`${a.id}/${next.id}`);
    });
  }
  expect(clientOverlaps).toEqual([]);

  // Salon zamknięty w święta ustawowe (niedziele sprawdza grafik wyżej).
  expect(data.appointments.filter((a) => HOLIDAYS.has(wall(a.startTime).date)).map((a) => a.id)).toEqual([]);

  // Okno czasu: ok. 6 miesięcy wstecz, najwyżej 14 dni do przodu.
  const ref = data.referenceDate.getTime();
  const starts = data.appointments.map((a) => a.startTime.getTime());
  expect(Math.min(...starts)).toBeGreaterThanOrEqual(ref - (DEMO_HISTORY_DAYS + 1) * DAY_MS);
  expect(Math.min(...starts)).toBeLessThan(ref - (DEMO_HISTORY_DAYS - 7) * DAY_MS);
  expect(Math.max(...starts)).toBeLessThanOrEqual(ref + (DEMO_FUTURE_DAYS + 1) * DAY_MS);

  // Statusy: odbyte zakończone/odwołane/nieobecne, przyszłe i trwające teraz umówione;
  // płatność tylko przy zakończonej.
  for (const a of data.appointments) {
    if (isPast(data, a)) expect(["completed", "cancelled", "no_show"]).toContain(a.status);
    else expect(["scheduled", "confirmed"]).toContain(a.status);
    expect(a.paidAmount === null).toBe(a.paymentMethod === null);
    expect(a.paidAmount !== null).toBe(a.status === "completed");
  }

  // Segmenty klientek a okno 60 dni (asystent AI: „nieaktywne”).
  const inactiveCutoff = ref - DEMO_INACTIVE_AFTER_DAYS * DAY_MS;
  const visits = appointmentsByClient(data);
  for (const { segment, row } of data.clients) {
    const own = visits.get(row.id) ?? [];
    if (segment === "lost") {
      expect(own.length, row.id).toBeGreaterThan(0);
      expect(own.every((a) => a.endTime.getTime() < inactiveCutoff), row.id).toBe(true);
    } else if (segment === "regular") {
      expect(own.some((a) => a.endTime.getTime() >= inactiveCutoff), row.id).toBe(true);
    } else {
      expect(own.length, row.id).toBe(1);
    }
  }
}

describe("buildDemoSalonData — salon demo", () => {
  const data = buildDemoSalonData(REF);
  const past = data.appointments.filter((a) => isPast(data, a));
  const byStatus = countBy(data.appointments, (a) => a.status);

  it("jest deterministyczny: ta sama data → te same dane", () => {
    expect(buildDemoSalonData(new Date(REF.getTime()))).toEqual(data);
  });

  it("nie zmienia przekazanej daty i zapisuje ją jako referenceDate", () => {
    expect(REF.toISOString()).toBe("2026-12-02T11:30:00.000Z");
    expect(data.referenceDate.getTime()).toBe(REF.getTime());
  });

  it("zespół i katalog: 4 pracownice z grafikiem pn–sb, ok. 15 usług w 3 kategoriach", () => {
    expect(data.employees).toHaveLength(4);
    expect(data.employees.filter((e) => e.userId === DEMO_OWNER_USER_ID)).toHaveLength(1);
    expect(data.services.length).toBeGreaterThanOrEqual(13);
    expect(data.services.length).toBeLessThanOrEqual(17);
    expect(data.categories).toHaveLength(3);
    for (const e of data.employees) {
      const days = data.workSchedules.filter((s) => s.employeeId === e.id).map((s) => s.dayOfWeek);
      expect(days.sort()).toEqual([1, 2, 3, 4, 5, 6]);
      expect(data.employeeServices.some((link) => link.employeeId === e.id)).toBe(true);
    }
  });

  it("ok. 150 klientek w trzech segmentach, bez e-maili", () => {
    const segments = countBy(data.clients, (c) => c.segment);
    expect(data.clients.length).toBeGreaterThanOrEqual(140);
    expect(data.clients.length).toBeLessThanOrEqual(160);
    expect(segments.lost).toBeGreaterThanOrEqual(20);
    expect(segments.regular).toBeGreaterThanOrEqual(40);
    expect(segments.single).toBeGreaterThanOrEqual(20);
    expect(data.clients.every((c) => c.row.email === null)).toBe(true);
  });

  it("telefony wyłącznie z puli testowej, unikalne i poza numerami seed-test/E2E (700–709)", () => {
    const phones = data.clients.map((c) => c.row.phone ?? "");
    expect(phones.every((p) => isTestPhoneNumber(p))).toBe(true);
    expect(new Set(phones).size).toBe(phones.length);
    const reserved = new Set(TEST_PHONE_NUMBERS.slice(0, 10).map((n) => n.replace(/^\+48(\d{3})(\d{3})(\d{3})$/, "+48 $1 $2 $3")));
    expect(phones.filter((p) => reserved.has(p))).toEqual([]);
    expect(isTestPhoneNumber(data.salon.phone)).toBe(true);
    expect(data.employees.every((e) => e.phone === undefined || e.phone === null)).toBe(true);
  });

  it("ok. 1 500 zakończonych wizyt, ok. 5% odwołań i 3% nieobecności w przeszłości", () => {
    expect(byStatus.completed).toBeGreaterThanOrEqual(1400);
    expect(byStatus.completed).toBeLessThanOrEqual(1600);
    const cancelledShare = (byStatus.cancelled ?? 0) / past.length;
    const noShowShare = (byStatus.no_show ?? 0) / past.length;
    expect(cancelledShare).toBeGreaterThanOrEqual(0.035);
    expect(cancelledShare).toBeLessThanOrEqual(0.065);
    expect(noShowShare).toBeGreaterThanOrEqual(0.02);
    expect(noShowShare).toBeLessThanOrEqual(0.045);
  });

  it("ok. 120 wizyt w najbliższych 14 dniach, także dziś po bieżącej godzinie", () => {
    const upcoming = data.appointments.filter((a) => !isPast(data, a));
    expect(upcoming.length).toBeGreaterThanOrEqual(80);
    expect(upcoming.length).toBeLessThanOrEqual(170);
    const today = wall(REF).date;
    expect(upcoming.some((a) => wall(a.startTime).date === today)).toBe(true);
    expect(past.some((a) => wall(a.startTime).date === today)).toBe(true);
  });

  it("wizyta trwająca w chwili odniesienia jest umówiona, bez płatności", () => {
    const ref = REF.getTime();
    const ongoing = data.appointments.filter((a) => a.startTime.getTime() < ref && a.endTime.getTime() > ref);
    expect(ongoing.length).toBeGreaterThan(0);
    for (const a of ongoing) {
      expect(["scheduled", "confirmed"]).toContain(a.status);
      expect(a.paidAmount).toBeNull();
    }
  });

  it("okna asystenta AI: zakończone wizyty w ostatnich 30 dniach i w dniach 30–60", () => {
    const ref = REF.getTime();
    const completedIn = (fromDays: number, toDays: number) =>
      data.appointments.filter(
        (a) =>
          a.status === "completed" &&
          a.startTime.getTime() >= ref - toDays * DAY_MS &&
          a.startTime.getTime() < ref - fromDays * DAY_MS,
      ).length;
    expect(completedIn(0, 30)).toBeGreaterThan(150);
    expect(completedIn(30, 60)).toBeGreaterThan(150);
  });

  it("nieaktywne > 60 dni: co najmniej „zgubione” klientki, a stałe wszystkie aktywne", () => {
    const cutoff = REF.getTime() - DEMO_INACTIVE_AFTER_DAYS * DAY_MS;
    const visits = appointmentsByClient(data);
    const inactive = data.clients.filter((c) =>
      (visits.get(c.row.id) ?? []).every((a) => a.endTime.getTime() < cutoff),
    );
    expect(inactive.length).toBeGreaterThanOrEqual(20);
    expect(inactive.filter((c) => c.segment === "regular")).toEqual([]);
  });

  it("wizyty wskazują istniejące klientki, pracownice i usługi, które pracownica wykonuje", () => {
    const clientIds = new Set(data.clients.map((c) => c.row.id));
    const offered = new Set(data.employeeServices.map((l) => `${l.employeeId}:${l.serviceId}`));
    expect(data.appointments.every((a) => clientIds.has(a.clientId!))).toBe(true);
    expect(data.appointments.every((a) => offered.has(`${a.employeeId}:${a.serviceId}`))).toBe(true);
    expect(new Set(data.appointments.map((a) => a.id)).size).toBe(data.appointments.length);
  });

  it("ok. 25 opinii: po jednej na zakończoną wizytę, z przeszłości, większość na 5", () => {
    expect(data.reviews.length).toBeGreaterThanOrEqual(20);
    expect(data.reviews.length).toBeLessThanOrEqual(30);
    const byId = new Map(data.appointments.map((a) => [a.id, a]));
    expect(new Set(data.reviews.map((r) => r.appointmentId)).size).toBe(data.reviews.length);
    for (const r of data.reviews) {
      expect(byId.get(r.appointmentId!)?.status).toBe("completed");
      expect(r.createdAt!.getTime()).toBeLessThanOrEqual(REF.getTime());
      expect(r.rating).toBeGreaterThanOrEqual(3);
      expect(r.rating).toBeLessThanOrEqual(5);
    }
    const fives = data.reviews.filter((r) => r.rating === 5).length;
    expect(fives / data.reviews.length).toBeGreaterThan(0.6);
    expect(data.reviews.some((r) => r.createdAt!.getTime() >= REF.getTime() - 60 * DAY_MS)).toBe(true);
  });

  it("magazyn: ok. 20 produktów, dokładnie 3 poniżej minimum (alert AI), reszta wyraźnie powyżej", () => {
    expect(data.products).toHaveLength(20);
    const below = data.products.filter((p) => Number(p.quantity) < Number(p.minQuantity));
    // alerts.ts: quantity <= COALESCE(min_quantity, 5) — „równo minimum” też by alarmowało.
    const atOrBelow = data.products.filter((p) => Number(p.quantity) <= Number(p.minQuantity));
    expect(below).toHaveLength(3);
    expect(atOrBelow).toHaveLength(3);
    expect(data.serviceProducts.length).toBeGreaterThan(0);
  });

  it("2 proste promocje (typy spoza zamrożonych), aktywne w dniu odniesienia", () => {
    expect(data.promotions).toHaveLength(2);
    for (const p of data.promotions) {
      expect(["percentage", "fixed"]).toContain(p.type);
      expect(p.isActive).toBe(true);
      expect(p.startDate!.getTime()).toBeLessThanOrEqual(REF.getTime());
      expect(p.endDate!.getTime()).toBeGreaterThan(REF.getTime());
    }
  });

  it("subskrypcja Pro active bez Stripe (plan wskazany slugiem)", () => {
    expect(data.subscription).toMatchObject({ planSlug: "pro", status: "active" });
  });

  it("każdy wiersz z salonId należy do salonu demo", () => {
    const rows = [
      ...data.categories,
      ...data.services,
      ...data.employees,
      ...data.clients.map((c) => c.row),
      ...data.appointments,
      ...data.reviews,
      ...data.products,
      ...data.promotions,
    ];
    expect(rows.filter((r) => r.salonId !== DEMO_SALON_ID)).toEqual([]);
    expect(data.salon).toMatchObject({ id: DEMO_SALON_ID, ownerId: DEMO_OWNER_USER_ID });
  });

  it("zapis odmawia danych z innym salonId, zanim dotknie bazy", async () => {
    const tampered: DemoSalonData = {
      ...data,
      clients: [{ ...data.clients[0]!, row: { ...data.clients[0]!.row, salonId: "00000000-0000-4000-8000-000000000001" } }],
    };
    // Atrapa bez metod: każde użycie bazy rzuciłoby inny błąd niż oczekiwany.
    await expect(writeDemoSalon({} as never, tampered, { passwordHash: "x" })).rejects.toThrow(/spoza salonu demo/);
  });

  it("grafik, brak nakładania, okna i segmenty dla daty odniesienia z testu", () => {
    expectStructurallyValid(data);
  });

  it("święta ustawowe 2024–2027 zgadzają się z kalendarzem, w tym Wigilia dopiero od 2025", () => {
    const found: string[] = [];
    for (let t = Date.UTC(2024, 0, 1); t < Date.UTC(2028, 0, 1); t += DAY_MS) {
      const d = new Date(t);
      const day = { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
      if (isPolishPublicHoliday(day)) found.push(d.toISOString().slice(0, 10));
    }
    expect(found).toEqual([...HOLIDAYS].sort());
  });

  it("dzień przed i po Bożym Narodzeniu salon pracuje, w same święta nie ma wizyt", () => {
    const january = buildDemoSalonData(new Date("2027-01-15T10:00:00Z"));
    const dates = new Set(january.appointments.map((a) => wall(a.startTime).date));
    expect(dates.has("2026-12-23")).toBe(true);
    expect(dates.has("2026-12-28")).toBe(true);
    for (const closed of ["2026-12-24", "2026-12-25", "2026-12-26", "2027-01-01", "2027-01-06"]) {
      expect(dates.has(closed), closed).toBe(false);
    }
  });

  it.each(OTHER_REFS.map((d) => [d.toISOString(), d]))(
    "te same gwarancje dla daty odniesienia %s",
    (_label, ref) => {
      const other = buildDemoSalonData(ref as Date);
      expectStructurallyValid(other);
      const completed = other.appointments.filter((a) => a.status === "completed").length;
      expect(completed).toBeGreaterThanOrEqual(1300);
      expect(completed).toBeLessThanOrEqual(1700);
    },
  );
});
