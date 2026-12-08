/**
 * GET i PUT /api/salons/[id].
 *
 * - GET: publiczny katalog salonu w `unstable_cache`. Odczyty w jednej
 *   transakcji forSalon(id z URL), jawne listy kolumn, kształt odpowiedzi bez
 *   zmian. Atrapa `unstable_cache` rozróżnia klucze jak Next (keyParts +
 *   argumenty), więc test dwóch salonów wyłapie salonId tylko w domknięciu;
 *   błąd bazy nie może trafić do cache.
 * - PUT: właściciel; odczyt własności przez forSalon (404 vs 403 jak dotąd),
 *   UPDATE podstawowych pól; settingsJson tylko przy kluczu privacyNoticeUrl
 *   (adres klauzuli salonu, sam ten klucz), inaczej nietknięty. Zapis częściowy:
 *   pole pominięte zostaje bez zmian, null albo pusty napis je czyści.
 *
 * Atrapa bazy: tabele-fikstury z `./salon-public-fixture` (WHERE trasy
 * wykonywany na wierszach), warstwa repozytorium prawdziwa.
 */
import { NextResponse } from "next/server";
import { describe, it, expect, vi, beforeEach } from "vitest";
// vi.mock niżej jest hoistowany przez vitest — trasa importuje już atrapy.
import { GET, PUT } from "@/app/api/salons/[id]/route";
import { requireAuth } from "@/lib/auth-middleware";
import {
  SALON_PRIVACY_NOTICE_KEY,
  SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE,
  SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE,
} from "@/lib/consents/salon-notice";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { SALON_NAME_INVALID_MESSAGE } from "@/lib/salon-name";
import { SALON_NIP_KEY } from "@/lib/salon-nip";
import { SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE, SALON_SELLER_LEGAL_NAME_KEY } from "@/lib/salon-seller-legal-name";
import { isOnlineBookingOpen, requireWritableSalon } from "@/lib/salon-write-access";
import { forSalon } from "@/lib/server/repository";
import {
  cacheConfigs,
  cacheStore,
  columnsReadFrom,
  resetFixture,
  selectCalls,
  state,
  tables,
  whereHasEq,
} from "./salon-public-fixture";

vi.mock("@/lib/db", async () => ({ db: (await import("./salon-public-fixture")).db }));
vi.mock("@/lib/schema", async () => (await import("./salon-public-fixture")).schemaMock);
vi.mock("drizzle-orm", async () => (await import("./salon-public-fixture")).drizzleMock);
vi.mock("next/cache", async () => (await import("./salon-public-fixture")).nextCacheMock);
vi.mock("@/lib/server/repository", async (orig) => {
  const actual = await orig<typeof import("@/lib/server/repository")>();
  return { ...actual, forSalon: vi.fn(actual.forSalon) };
});
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: vi.fn(),
  isAuthError: (r: unknown) => r instanceof Response,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
// Klauzula salonu przy polu zgody (W3): odczyt z settingsJson sprawdza salon-privacy-notice.test.ts.
const noticeSpy = vi.hoisted(() => ({ read: vi.fn(async (_id: string): Promise<string | null> => null) }));
vi.mock("@/lib/server/salon-privacy-notice", () => ({
  readSalonPrivacyNoticeUrl: (id: string) => noticeSpy.read(id),
}));
/**
 * Moduł opinii jest zamrożony (`hardOff` w `src/lib/features.ts`). Oceny
 * w katalogu testujemy z flagą podmienioną na włączoną; blok „moduł opinii
 * zamrożony” sprawdza katalog bez ocen.
 */
const frozenState = vi.hoisted(() => ({ unfreezeReviews: true }));
vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return {
    ...actual,
    isModuleFrozen: (key: Parameters<typeof actual.isModuleFrozen>[0]) =>
      frozenState.unfreezeReviews && key === "reviews" ? false : actual.isModuleFrozen(key),
  };
});

const SALON_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SALON_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MISSING_SALON = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const OWNER_A = "user-owner-a";
const OWNER_B = "user-owner-b";
const EMP_A = "11111111-1111-4111-8111-111111111111";
const EMP_B = "22222222-2222-4222-8222-222222222222";
const SVC_A = "44444444-4444-4444-8444-444444444444";
const SVC_A_INACTIVE = "66666666-6666-4666-8666-666666666666";
const SVC_B = "55555555-5555-4555-8555-555555555555";
const CAT_A = "77777777-7777-4777-8777-777777777777";
const VAR_A = "88888888-8888-4888-8888-888888888888";
const EMP_A_INACTIVE = "33333333-3333-4333-8333-333333333333";

const CREATED = new Date("2026-01-01T08:00:00Z");
const UPDATED = new Date("2026-01-05T08:00:00Z");

function salonRow(id: string, ownerId: string, name: string) {
  return {
    id, name, ownerId,
    phone: "+48500000000", email: `${name}@example.com`, address: "Ul. Testowa 1", industryType: "spa",
    city: null, district: null,
    settingsJson: { fiscal: { printerIp: "10.0.0.5" }, loyalty: { enabled: true } },
    createdAt: CREATED, updatedAt: UPDATED,
  };
}

function serviceRow(id: string, salonId: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id, salonId, name, categoryId: null, description: null, basePrice: "100.00", baseDuration: 30,
    suggestedNextVisitDays: null, depositRequired: false, depositPercentage: 30, isActive: true, ...extra,
  };
}

function employeeRow(id: string, salonId: string, firstName: string) {
  return {
    id, salonId, firstName, lastName: "Test", role: "employee", photoUrl: null, color: "#3b82f6",
    isActive: true, phone: "+48600000000", email: `${firstName}@example.com`,
  };
}

function seed() {
  frozenState.unfreezeReviews = true;
  resetFixture({
    salons: [salonRow(SALON_A, OWNER_A, "SalonA"), salonRow(SALON_B, OWNER_B, "SalonB")],
    services: [
      serviceRow(SVC_A, SALON_A, "Strzyżenie A", { categoryId: CAT_A, description: "Opis" }),
      serviceRow(SVC_A_INACTIVE, SALON_A, "Wycofana A", { isActive: false }),
      serviceRow(SVC_B, SALON_B, "Usługa B"),
    ],
    serviceCategories: [
      { id: CAT_A, salonId: SALON_A, name: "Włosy", sortOrder: 1 },
      { id: "99999999-9999-4999-8999-999999999999", salonId: SALON_B, name: "Kat B", sortOrder: 0 },
    ],
    serviceVariants: [
      { id: VAR_A, serviceId: SVC_A, name: "Długie", priceModifier: "20.00", durationModifier: 15 },
    ],
    employees: [
      employeeRow(EMP_A, SALON_A, "Anna"),
      { ...employeeRow(EMP_A_INACTIVE, SALON_A, "Ola"), isActive: false },
      employeeRow(EMP_B, SALON_B, "Beata"),
    ],
    // Grafiki (dayOfWeek jak w schemacie: 0 = niedziela, 1 = poniedziałek).
    workSchedules: [
      { id: "ws1", employeeId: EMP_A, dayOfWeek: 1, startTime: "09:00", endTime: "17:00" },
      // Dwie nakładające się zmiany we wtorek → 08:00–19:00.
      { id: "ws2", employeeId: EMP_A, dayOfWeek: 2, startTime: "08:00", endTime: "12:00" },
      { id: "ws3", employeeId: EMP_A, dayOfWeek: 2, startTime: "11:00", endTime: "19:00" },
      // Nieaktywna pracownica w niedzielę — niedziela zostaje zamknięta.
      { id: "ws4", employeeId: EMP_A_INACTIVE, dayOfWeek: 0, startTime: "10:00", endTime: "14:00" },
      // Grafik salonu B w środę — nie może trafić do salonu A.
      { id: "ws5", employeeId: EMP_B, dayOfWeek: 3, startTime: "10:00", endTime: "14:00" },
    ],
    employeeServices: [
      { employeeId: EMP_A, serviceId: SVC_A },
      // Wadliwe przypisanie do usługi obcego salonu — jawne eq(services.salonId) je odcina.
      { employeeId: EMP_A, serviceId: SVC_B },
      { employeeId: EMP_B, serviceId: SVC_B },
    ],
    reviews: [
      { id: "r1", salonId: SALON_A, employeeId: EMP_A, rating: 5, status: "approved" },
      { id: "r2", salonId: SALON_A, employeeId: EMP_A, rating: 4, status: "approved" },
      { id: "r3", salonId: SALON_A, employeeId: EMP_A, rating: 1, status: "pending" },
      // Wadliwa opinia z obcego salonu o pracowniku A — jawne eq(reviews.salonId) ją odcina.
      { id: "r4", salonId: SALON_B, employeeId: EMP_A, rating: 1, status: "approved" },
      { id: "r5", salonId: SALON_B, employeeId: EMP_B, rating: 2, status: "approved" },
    ],
    galleryPhotos: [
      { id: "g1", salonId: SALON_A, employeeId: EMP_A },
      { id: "g2", salonId: SALON_A, employeeId: null },
    ],
  });
}

/** Odpowiedź GET dla salonu A, jak ją zwracał kod sprzed zmiany (po JSON). */
const EXPECTED_A = {
  id: SALON_A,
  name: "SalonA",
  phone: "+48500000000",
  email: "SalonA@example.com",
  address: "Ul. Testowa 1",
  city: null,
  district: null,
  industryType: "spa",
  createdAt: CREATED.toISOString(),
  updatedAt: UPDATED.toISOString(),
  // Atrapa z __tests__/setup.ts: salon z pełnym dostępem (tryb tylko do odczytu, D2).
  onlineBookingOpen: true,
  // Rejestr zgód: flaga CONSENT_REGISTRY poza testem nieustawiona.
  consentRegistryOn: false,
  // Klauzula salonu czytana tylko przy włączonej fladze.
  slotOffersNoticeUrl: null,
  services: [
    {
      id: SVC_A, salonId: SALON_A, categoryId: CAT_A, name: "Strzyżenie A", description: "Opis",
      basePrice: "100.00", baseDuration: 30, suggestedNextVisitDays: null, depositRequired: false,
      depositPercentage: 30, isActive: true, categoryName: "Włosy",
      variants: [{ id: VAR_A, serviceId: SVC_A, name: "Długie", priceModifier: "20.00", durationModifier: 15 }],
    },
  ],
  categories: [{ id: CAT_A, salonId: SALON_A, name: "Włosy", sortOrder: 1 }],
  employees: [
    {
      id: EMP_A, firstName: "Anna", lastName: "Test", role: "employee", photoUrl: null, color: "#3b82f6",
      specialties: ["Strzyżenie A"], averageRating: 4.5, reviewCount: 2, galleryCount: 1,
    },
  ],
  averageRating: 4.5,
  workingHours: [
    { dayOfWeek: 1, opensAt: "09:00", closesAt: "17:00" },
    { dayOfWeek: 2, opensAt: "08:00", closesAt: "19:00" },
    { dayOfWeek: 3, opensAt: null, closesAt: null },
    { dayOfWeek: 4, opensAt: null, closesAt: null },
    { dayOfWeek: 5, opensAt: null, closesAt: null },
    { dayOfWeek: 6, opensAt: null, closesAt: null },
    { dayOfWeek: 0, opensAt: null, closesAt: null },
  ],
};

const get = (id: string) =>
  GET(new Request(`http://localhost/api/salons/${id}`), { params: Promise.resolve({ id }) });

describe("GET /api/salons/[id] — moduł opinii zamrożony", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    frozenState.unfreezeReviews = false;
  });

  it("200 — bez ocen salonu i pracowników, bez zapytań do opinii", async () => {
    const res = await get(SALON_A);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      data: {
        ...EXPECTED_A,
        employees: [{ ...EXPECTED_A.employees[0], averageRating: null, reviewCount: 0 }],
        averageRating: null,
      },
    });
    expect(selectCalls.filter((c) => c.table === "reviews")).toEqual([]);
  });

  it("404 — salon nie istnieje (bez zmian)", async () => {
    const res = await get(MISSING_SALON);
    expect(res.status).toBe(404);
  });
});

describe("GET /api/salons/[id] — publiczny katalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("200 — kształt odpowiedzi bez zmian", async () => {
    const res = await get(SALON_A);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: EXPECTED_A });
  });

  it("bez settingsJson i ownerId; salon czytany jawną listą publicznych kolumn", async () => {
    const body = await (await get(SALON_A)).json();
    expect(body.data).not.toHaveProperty("settingsJson");
    expect(body.data).not.toHaveProperty("ownerId");
    expect(columnsReadFrom("salons")).toEqual([
      ["salons.id", "salons.name", "salons.phone", "salons.email", "salons.address",
        "salons.city", "salons.district", "salons.industryType", "salons.createdAt", "salons.updatedAt"],
    ]);
  });

  it("żadne zapytanie nie jest select() bez listy kolumn; pracownicy bez phone i email", async () => {
    await get(SALON_A);
    expect(selectCalls.length).toBeGreaterThan(0);
    expect(selectCalls.filter((c) => c.cols === null)).toEqual([]);
    for (const cols of columnsReadFrom("employees")) {
      expect(cols).not.toContain("employees.phone");
      expect(cols).not.toContain("employees.email");
    }
  });

  it("jawne eq(salonId) w zapytaniach tabel z salon_id", async () => {
    await get(SALON_A);
    const byTable = (t: string) => selectCalls.filter((c) => c.table === t);
    for (const [table, col] of [
      ["services", "services.salonId"],
      ["serviceCategories", "serviceCategories.salonId"],
      ["employees", "employees.salonId"],
      ["galleryPhotos", "galleryPhotos.salonId"],
      ["workSchedules", "employees.salonId"],
    ] as const) {
      expect(byTable(table).length, table).toBeGreaterThan(0);
      for (const q of byTable(table)) expect(whereHasEq(q.where, col, SALON_A), table).toBe(true);
    }
    for (const q of byTable("reviews")) expect(whereHasEq(q.where, "reviews.salonId", SALON_A)).toBe(true);
    for (const q of byTable("employeeServices")) expect(whereHasEq(q.where, "services.salonId", SALON_A)).toBe(true);
  });

  it("godziny pracy: jedno zapytanie o grafiki, tylko aktywni pracownicy salonu", async () => {
    await get(SALON_A);
    const scheduleQueries = selectCalls.filter((c) => c.table === "workSchedules");
    expect(scheduleQueries).toHaveLength(1);
    expect(scheduleQueries[0]!.joins).toEqual(["employees"]);
    expect(whereHasEq(scheduleQueries[0]!.where, "employees.salonId", SALON_A)).toBe(true);
    expect(whereHasEq(scheduleQueries[0]!.where, "employees.isActive", true)).toBe(true);
  });

  it("godziny pracy bez danych pracowników: zapytanie i odpowiedź tylko z dniami i godzinami", async () => {
    const body = await (await get(SALON_A)).json();
    expect(columnsReadFrom("workSchedules")).toEqual([
      ["workSchedules.dayOfWeek", "workSchedules.startTime", "workSchedules.endTime", "employees.isActive"],
    ]);
    for (const day of body.data.workingHours) {
      expect(Object.keys(day).sort()).toEqual(["closesAt", "dayOfWeek", "opensAt"]);
    }
  });

  it("godziny pracy: salon bez grafików → pusta lista (sekcja ukryta)", async () => {
    tables.workSchedules = tables.workSchedules!.filter((s) => s.employeeId !== EMP_A);
    const body = await (await get(SALON_A)).json();
    expect(body.data.workingHours).toEqual([]);
  });

  it("godziny pracy: grafik salonu B nie przecieka do A i odwrotnie", async () => {
    const b = await (await get(SALON_B)).json();
    expect(b.data.workingHours.filter((d: { opensAt: string | null }) => d.opensAt !== null)).toEqual([
      { dayOfWeek: 3, opensAt: "10:00", closesAt: "14:00" },
    ]);
  });

  it("flaga rejestru wyłączona → klauzula salonu nie jest czytana", async () => {
    noticeSpy.read.mockClear();
    await get(SALON_A);
    expect(noticeSpy.read).not.toHaveBeenCalled();
  });

  it("flaga rejestru włączona → adres klauzuli salonu z URL (W3); salon bez klauzuli → null", async () => {
    vi.stubEnv("CONSENT_REGISTRY", "on");
    try {
      noticeSpy.read.mockClear();
      noticeSpy.read.mockResolvedValueOnce("https://salon-a.example/klauzula");
      const a = await (await get(SALON_A)).json();
      expect(a.data).toMatchObject({ consentRegistryOn: true, slotOffersNoticeUrl: "https://salon-a.example/klauzula" });
      expect(noticeSpy.read).toHaveBeenCalledWith(SALON_A);
      const b = await (await get(SALON_B)).json();
      expect(b.data).toMatchObject({ consentRegistryOn: true, slotOffersNoticeUrl: null });
      expect(noticeSpy.read).toHaveBeenLastCalledWith(SALON_B);
      // Błąd odczytu klauzuli: strona salonu działa, pole zgody schowane.
      noticeSpy.read.mockRejectedValueOnce(new Error("db down"));
      const res = await get(SALON_A);
      expect(res.status).toBe(200);
      expect((await res.json()).data.slotOffersNoticeUrl).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("forSalon wołany raz, z id z URL; jedna transakcja", async () => {
    await get(SALON_A);
    expect(vi.mocked(forSalon)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(forSalon)).toHaveBeenCalledWith(SALON_A);
    expect(state.transactions).toBe(1);
  });

  it("cache: dwa salony → dwa różne wyniki z tej samej funkcji opakowanej (klucz zawiera salonId)", async () => {
    const a = await (await get(SALON_A)).json();
    const b = await (await get(SALON_B)).json();
    expect(a.data.id).toBe(SALON_A);
    expect(b.data.id).toBe(SALON_B);
    expect(b.data.services.map((s: { id: string }) => s.id)).toEqual([SVC_B]);
    expect(b.data.employees.map((e: { id: string }) => e.id)).toEqual([EMP_B]);
    expect(cacheStore.size).toBe(2);
    // Trafienie w cache: drugi GET salonu A bez nowej transakcji, te same dane.
    const again = await (await get(SALON_A)).json();
    expect(again).toEqual(a);
    expect(state.transactions).toBe(2);
  });

  it("cache: klucz, tagi i rewalidacja bez zmian", () => {
    expect(cacheConfigs).toContainEqual({
      keyParts: ["salon-detail"],
      options: { revalidate: 30, tags: ["salon-detail"] },
    });
  });

  it("500 przy błędzie bazy, a błąd NIE trafia do cache (kolejny GET czyta bazę)", async () => {
    state.failSelect = new Error("db down");
    const res = await get(SALON_A);
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
    expect(cacheStore.size).toBe(0);

    const ok = await get(SALON_A);
    expect(ok.status).toBe(200);
    expect((await ok.json()).data).toEqual(EXPECTED_A);
  });

  it("404 — salon nie istnieje", async () => {
    const res = await get(MISSING_SALON);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: "Salon not found" });
  });

  it("400 — zły format id, bez wołania forSalon i bez cache", async () => {
    const res = await get("not-a-uuid");
    expect(res.status).toBe(400);
    expect((await res.json()).success).toBe(false);
    expect(vi.mocked(forSalon)).not.toHaveBeenCalled();
    expect(cacheStore.size).toBe(0);
  });
});

/**
 * Zadatek wyłączony (`isDepositEnabled()` = false, rejestr prawdziwy): usługa
 * z `deposit_required = true` zapisanym wcześniej trafia do portalu z
 * `depositRequired: false`, więc portal i stare PWA nie wołają
 * /api/deposits/create-session. Maskowanie po odczycie z cache.
 */
describe("GET /api/salons/[id] — zadatek wyłączony", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    const svc = tables.services!.find((s) => s.id === SVC_A)!;
    svc.depositRequired = true;
    svc.depositPercentage = 50;
  });

  it("rejestr flag jest prawdziwy: isDepositEnabled() = false", async () => {
    const { isDepositEnabled } = await import("@/lib/features");
    expect(isDepositEnabled()).toBe(false);
  });

  it("200 — usługa z flagą zadatku w bazie zwracana z depositRequired: false", async () => {
    const res = await get(SALON_A);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.services).toHaveLength(1);
    expect(body.data.services[0].depositRequired).toBe(false);
  });

  it("poza flagą kształt odpowiedzi bez zmian", async () => {
    const body = await (await get(SALON_A)).json();
    expect(body.data).toEqual({
      ...EXPECTED_A,
      services: [{ ...EXPECTED_A.services[0], depositPercentage: 50 }],
    });
  });

  it("trafienie w cache też maskowane", async () => {
    await get(SALON_A);
    const again = await (await get(SALON_A)).json();

    expect(state.transactions).toBe(1);
    expect(again.data.services[0].depositRequired).toBe(false);
  });

  it("404 — salon nie istnieje (maskowanie nie zamienia 404 na 200)", async () => {
    const res = await get(MISSING_SALON);
    expect(res.status).toBe(404);
  });

  it("400 — zły format id", async () => {
    const res = await get("not-a-uuid");
    expect(res.status).toBe(400);
  });

  it("500 — błąd bazy", async () => {
    state.failSelect = new Error("db down");
    const res = await get(SALON_A);
    expect(res.status).toBe(500);
  });
});

const VALID_BODY = {
  name: "Nowa nazwa",
  phone: "500600700",
  email: "nowy@example.com",
  address: "Ul. Nowa 2",
  industryType: "spa",
};

const put = (id: string, body: unknown = VALID_BODY) =>
  PUT(
    new Request(`http://localhost/api/salons/${id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) }
  );

function loginAs(userId: string) {
  vi.mocked(requireAuth).mockResolvedValue({ user: { id: userId } } as Awaited<ReturnType<typeof requireAuth>>);
}

describe("PUT /api/salons/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    loginAs(OWNER_A);
  });

  it("200 — właściciel aktualizuje dane; settingsJson i ownerId nietknięte", async () => {
    const res = await put(SALON_A);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toEqual({
      success: true,
      message: "Dane salonu zaktualizowane",
      data: {
        id: SALON_A,
        name: "Nowa nazwa",
        phone: "500600700",
        email: "nowy@example.com",
        address: "Ul. Nowa 2",
        city: null,
        district: null,
        industryType: "spa",
      },
    });
    const row = tables.salons!.find((s) => s.id === SALON_A)!;
    expect(row.settingsJson).toEqual({ fiscal: { printerIp: "10.0.0.5" }, loyalty: { enabled: true } });
    expect(row.ownerId).toBe(OWNER_A);
    expect(tables.salons!.find((s) => s.id === SALON_B)!.name).toBe("SalonB");
  });

  it("odczyt własności i UPDATE przez forSalon(id z URL); odczyt jawnymi kolumnami id, ownerId", async () => {
    await put(SALON_A);
    expect(vi.mocked(forSalon).mock.calls).toEqual([[SALON_A], [SALON_A]]);
    expect(columnsReadFrom("salons")).toEqual([["salons.id", "salons.ownerId"]]);
  });

  it("401 — bez sesji", async () => {
    vi.mocked(requireAuth).mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as Awaited<ReturnType<typeof requireAuth>>
    );
    const res = await put(SALON_A);
    expect(res.status).toBe(401);
    expect(vi.mocked(forSalon)).not.toHaveBeenCalled();
  });

  it("403 — cudzy salon (RLS po id widzi wiersz, właściciel się nie zgadza); bez zapisu", async () => {
    const res = await put(SALON_B);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ success: false, error: "Brak uprawnień" });
    expect(tables.salons!.find((s) => s.id === SALON_B)!.name).toBe("SalonB");
    expect(vi.mocked(forSalon)).toHaveBeenCalledTimes(1);
  });

  it("404 — salon nie istnieje", async () => {
    const res = await put(MISSING_SALON);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ success: false, error: "Salon nie znaleziony" });
  });

  it("400 — zły format id, bez wołania forSalon", async () => {
    const res = await put("not-a-uuid");
    expect(res.status).toBe(400);
    expect(vi.mocked(forSalon)).not.toHaveBeenCalled();
  });

  it("400 — niepoprawne body (walidacja Zod) po sprawdzeniu własności", async () => {
    const res = await put(SALON_A, { name: "" });
    expect(res.status).toBe(400);
    expect(tables.salons!.find((s) => s.id === SALON_A)!.name).toBe("SalonA");
  });

  it("500 — błąd bazy przy odczycie własności", async () => {
    state.failSelect = new Error("db down");
    const res = await put(SALON_A);
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
  });

  // Zapis częściowy (PR-PUT): klucz nieobecny = kolumna bez zmian; null albo
  // pusty napis po przycięciu = null. Wiersz startowy salonu A: telefon
  // "+48500000000", e-mail "SalonA@example.com", adres "Ul. Testowa 1", branża "spa".
  const rowA = () => tables.salons!.find((s) => s.id === SALON_A)!;

  it("200 — zapis częściowy: sam name + industryType, e-mail/telefon/adres zostają", async () => {
    const res = await put(SALON_A, { name: "Tylko nazwa", industryType: "nails" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      id: SALON_A,
      name: "Tylko nazwa",
      phone: "+48500000000",
      email: "SalonA@example.com",
      address: "Ul. Testowa 1",
      city: null,
      district: null,
      industryType: "nails",
    });
    expect(rowA()).toMatchObject({
      name: "Tylko nazwa",
      phone: "+48500000000",
      email: "SalonA@example.com",
      address: "Ul. Testowa 1",
      industryType: "nails",
    });
  });

  it("200 — sam name: branża też zostaje", async () => {
    const res = await put(SALON_A, { name: "Tylko nazwa" });
    expect(res.status).toBe(200);
    expect(rowA()).toMatchObject({ name: "Tylko nazwa", email: "SalonA@example.com", industryType: "spa" });
  });

  it("200 — jawny null czyści pola", async () => {
    const res = await put(SALON_A, { name: "SalonA", phone: null, email: null, address: null, industryType: null });
    expect(res.status).toBe(200);
    expect(rowA()).toMatchObject({ phone: null, email: null, address: null, industryType: null });
  });

  it("200 — pusty napis i same spacje czyszczą pola; inne pola przycięte", async () => {
    const res = await put(SALON_A, { name: "  SalonA  ", phone: "", email: "   ", address: "  Ul. Nowa 3  " });
    expect(res.status).toBe(200);
    expect(rowA()).toMatchObject({
      name: "SalonA",
      phone: null,
      email: null,
      address: "Ul. Nowa 3",
      industryType: "spa",
    });
  });

  it("200 — komplet jak z ustawień salonu (puste pola jako null): zachowanie bez zmian", async () => {
    // Kształt treści z src/app/dashboard/settings/salon/page.tsx (handleSave).
    const res = await put(SALON_A, { name: "SalonA", phone: "500600700", email: null, address: null, industryType: null });
    expect(res.status).toBe(200);
    expect(rowA()).toMatchObject({ name: "SalonA", phone: "500600700", email: null, address: null, industryType: null });
  });

  it("400 — branża spoza listy; bez zapisu", async () => {
    const res = await put(SALON_A, { name: "Nowa", industryType: "kebab" });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toHaveProperty("industryType");
    expect(rowA()).toMatchObject({ name: "SalonA", industryType: "spa" });
  });

  // Nazwa: ta sama reguła co na ekranie 1 kreatora (isValidSalonName z
  // src/lib/salon-name.ts — 2–80 znaków po przycięciu). Dług z #711.
  it.each([
    ["same spacje", "     "],
    ["jeden znak po przycięciu", "  A  "],
    ["81 znaków", "S".repeat(81)],
  ])("400 — nazwa: %s; komunikat jak przy zakładaniu salonu, bez zapisu", async (_label, name) => {
    const res = await put(SALON_A, { name, phone: null });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toEqual({ name: SALON_NAME_INVALID_MESSAGE });
    expect(rowA()).toMatchObject({ name: "SalonA", phone: "+48500000000" });
  });

  it.each([
    ["dokładnie 2 znaki", "Ab"],
    ["dokładnie 80 znaków po przycięciu", ` ${"S".repeat(80)} `],
  ])("200 — nazwa na granicy: %s (zapis po przycięciu)", async (_label, name) => {
    const res = await put(SALON_A, { name });
    expect(res.status).toBe(200);
    expect(rowA().name).toBe(name.trim());
  });

  // Zły format danych: 400 z jednym kształtem błędu walidacji, nie 500 z wyjątku parsowania.
  const putRaw = (id: string, raw: string) =>
    PUT(
      new Request(`http://localhost/api/salons/${id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: raw,
      }),
      { params: Promise.resolve({ id }) }
    );

  it.each([
    ["ucięty JSON", '{"name": "Nowa'],
    ["nie-JSON", "name=Nowa"],
    ["puste body", ""],
  ])("400 — niepoprawny JSON (%s); bez zapisu", async (_label, raw) => {
    const res = await putRaw(SALON_A, raw);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      success: false,
      error: "Validation failed",
      details: { _root: "Niepoprawny format danych" },
    });
    expect(rowA().name).toBe("SalonA");
  });

  it.each([
    ["nazwa jako liczba", { name: 123 }],
    ["telefon jako liczba", { name: "Nowa", phone: 500600700 }],
    ["body jako tablica", [{ name: "Nowa" }]],
    ["body jako napis", "Nowa"],
    ["body null", null],
  ])("400 — zły typ danych (%s); bez zapisu", async (_label, body) => {
    const res = await put(SALON_A, body);
    expect(res.status).toBe(400);
    expect((await res.json()).success).toBe(false);
    expect(rowA()).toMatchObject({ name: "SalonA", phone: "+48500000000" });
  });

  it("400 — brak name; bez zapisu", async () => {
    const res = await put(SALON_A, { email: "inny@example.com" });
    expect(res.status).toBe(400);
    expect(rowA().email).toBe("SalonA@example.com");
  });

  it("403 SALON_READ_ONLY — salon tylko do odczytu; bez zapisu", async () => {
    vi.mocked(requireWritableSalon).mockResolvedValueOnce(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY", error: "x" }, { status: 403 }) as never,
    );
    const res = await put(SALON_A);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("SALON_READ_ONLY");
    expect(requireWritableSalon).toHaveBeenCalledWith(SALON_A);
    expect(rowA().name).toBe("SalonA");
  });

  it("403 — cudzy salon przy zapisie częściowym: wiersz salonu B nietknięty", async () => {
    const res = await put(SALON_B, { name: "Przejęty", email: null });
    expect(res.status).toBe(403);
    expect(tables.salons!.find((s) => s.id === SALON_B)!).toMatchObject({ name: "SalonB", email: "SalonB@example.com" });
  });

  it("rewalidacja: konfiguracja tagu katalogu bez zmian po stronie GET", () => {
    // PUT dziś nie woła revalidateTag (stan sprzed zmiany, zachowany);
    // katalog odświeża się po `revalidate: 30` z tagiem `salon-detail`.
    expect(cacheConfigs).toContainEqual({
      keyParts: ["salon-detail"],
      options: { revalidate: 30, tags: ["salon-detail"] },
    });
  });
});

/**
 * Salon demo: opinie są zmyślone (seed), więc publiczny katalog salonu nie
 * czyta ich nigdy — także przy odmrożonym module opinii (recenzja #653, M-R1).
 */
describe("GET /api/salons/[id] — salon demo, moduł opinii odmrożony", () => {
  const DEMO_EMP = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    resetFixture({
      salons: [salonRow(DEMO_SALON_ID, "demo-owner", "Demo"), salonRow(SALON_A, OWNER_A, "SalonA")],
      services: [serviceRow(SVC_A, SALON_A, "Strzyżenie A")],
      employees: [employeeRow(DEMO_EMP, DEMO_SALON_ID, "Lena"), employeeRow(EMP_A, SALON_A, "Anna")],
      reviews: [
        { id: "d1", salonId: DEMO_SALON_ID, employeeId: DEMO_EMP, rating: 5, status: "approved" },
        { id: "d2", salonId: DEMO_SALON_ID, employeeId: DEMO_EMP, rating: 4, status: "approved" },
        { id: "r1", salonId: SALON_A, employeeId: EMP_A, rating: 5, status: "approved" },
      ],
    });
    frozenState.unfreezeReviews = true;
  });

  it("200 — salon demo bez ocen salonu i pracownic, bez zapytań do opinii", async () => {
    const res = await get(DEMO_SALON_ID);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.averageRating).toBeNull();
    expect(body.data.employees).toHaveLength(1);
    expect(body.data.employees[0]).toMatchObject({ id: DEMO_EMP, averageRating: null, reviewCount: 0 });
    expect(selectCalls.filter((c) => c.table === "reviews")).toEqual([]);
  });

  it("200 — id salonu demo wielkimi literami też bez ocen i bez zapytań do opinii", async () => {
    // Postgres porówna uuid bez względu na wielkość liter, więc w fikstury wkładamy id tak, jak je poda adres.
    const upper = DEMO_SALON_ID.toUpperCase();
    resetFixture({
      salons: [salonRow(upper, "demo-owner", "Demo")],
      services: [],
      employees: [employeeRow(DEMO_EMP, upper, "Lena")],
      reviews: [{ id: "d1", salonId: upper, employeeId: DEMO_EMP, rating: 5, status: "approved" }],
    });
    const res = await get(upper);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.averageRating).toBeNull();
    expect(body.data.employees[0]).toMatchObject({ id: DEMO_EMP, averageRating: null, reviewCount: 0 });
    expect(selectCalls.filter((c) => c.table === "reviews")).toEqual([]);
  });

  it.each([
    ["w klamrach", `{${DEMO_SALON_ID}}`],
    ["32 znaki bez myślników", DEMO_SALON_ID.replace(/-/g, "")],
  ])("id salonu demo %s → bez ocen i bez zapytań do opinii", async (_label, id) => {
    // Fikstura z id tak, jak je poda adres: gdyby trasa przepuściła ten zapis,
    // baza dopasowałaby salon demo.
    resetFixture({
      salons: [salonRow(id, "demo-owner", "Demo")],
      services: [],
      employees: [employeeRow(DEMO_EMP, id, "Lena")],
      reviews: [{ id: "d1", salonId: id, employeeId: DEMO_EMP, rating: 5, status: "approved" }],
    });
    const res = await get(id);
    const body = await res.json();

    // Walidacja id w trasie odrzuca ten zapis (400); niezależnie od niej
    // isDemoSalon rozpoznaje go jako salon demo.
    expect(res.status).toBe(400);
    expect(JSON.stringify(body)).not.toContain("averageRating");
    expect(selectCalls.filter((c) => c.table === "reviews")).toEqual([]);
  });

  it("kontrola: zwykły salon przy tym samym stanie modułu dostaje oceny", async () => {
    const body = await (await get(SALON_A)).json();

    expect(body.data.averageRating).toBe(5);
    expect(body.data.employees[0]).toMatchObject({ id: EMP_A, averageRating: 5, reviewCount: 1 });
  });
});

describe("GET /api/salons/[id] — rezerwacje online w trybie tylko do odczytu (D2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("salon bez pełnego dostępu → onlineBookingOpen: false, reszta katalogu bez zmian", async () => {
    vi.mocked(isOnlineBookingOpen).mockResolvedValueOnce(false);

    const res = await get(SALON_A);

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { ...EXPECTED_A, onlineBookingOpen: false } });
    expect(isOnlineBookingOpen).toHaveBeenCalledWith(SALON_A);
  });

  it("stan czytany przy każdym żądaniu, także przy trafieniu w cache katalogu", async () => {
    await get(SALON_A);
    vi.mocked(isOnlineBookingOpen).mockResolvedValueOnce(false);

    const again = await (await get(SALON_A)).json();

    expect(again.data.onlineBookingOpen).toBe(false);
    expect(isOnlineBookingOpen).toHaveBeenCalledTimes(2);
  });

  it("404 — salon nie istnieje: bez sprawdzania subskrypcji", async () => {
    const res = await get(MISSING_SALON);

    expect(res.status).toBe(404);
    expect(isOnlineBookingOpen).not.toHaveBeenCalled();
  });
});

/**
 * PUT — adres klauzuli salonu (`settingsJson.privacyNoticeUrl`). Atrapa `sql`
 * z fikstury zapisuje do wiersza węzeł `{ type: "sql", args }`, więc
 * sprawdzamy tekst wyrażenia i jego parametry (klucz i adres nie są wklejane
 * do tekstu zapytania).
 */
describe("PUT /api/salons/[id] — adres klauzuli salonu", () => {
  const SETTINGS_BEFORE = { fiscal: { printerIp: "10.0.0.5" }, loyalty: { enabled: true } };
  const rowA = () => tables.salons!.find((s) => s.id === SALON_A)!;

  /** Tekst (parametry jako „?”) i parametry wyrażenia zapisanego do settingsJson. */
  function settingsWrite() {
    const node = rowA().settingsJson as { type: string; args: [TemplateStringsArray, ...unknown[]] };
    expect(node.type).toBe("sql");
    const [strings, ...values] = node.args;
    return { text: Array.from(strings).join("?"), values };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    loginAs(OWNER_A);
  });

  it("200 — adres https: jsonb_set tylko na kluczu privacyNoticeUrl, adres jako parametr", async () => {
    const res = await put(SALON_A, { name: "SalonA", privacyNoticeUrl: "  https://salon-a.example/klauzula  " });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ privacyNoticeUrl: "https://salon-a.example/klauzula" });
    const { text, values } = settingsWrite();
    expect(text).toContain("jsonb_set(coalesce(?, '{}'::jsonb), ARRAY[?::text], to_jsonb(?::text))");
    expect(values).toEqual(["salons.settingsJson", SALON_PRIVACY_NOTICE_KEY, "https://salon-a.example/klauzula"]);
  });

  it("200 — adres po normalizacji URL (sam host dostaje ukośnik)", async () => {
    const res = await put(SALON_A, { name: "SalonA", privacyNoticeUrl: "https://salon-a.example" });
    expect((await res.json()).data.privacyNoticeUrl).toBe("https://salon-a.example/");
    expect(settingsWrite().values[2]).toBe("https://salon-a.example/");
  });

  it.each([
    ["null", null],
    ["pusty napis", ""],
    ["same spacje", "   "],
  ])("200 — %s usuwa klucz privacyNoticeUrl, reszta settingsJson zostaje", async (_label, value) => {
    const res = await put(SALON_A, { name: "SalonA", privacyNoticeUrl: value });
    expect(res.status).toBe(200);
    expect((await res.json()).data.privacyNoticeUrl).toBeNull();
    const { text, values } = settingsWrite();
    expect(text).toContain("coalesce(?, '{}'::jsonb) - ?::text");
    expect(text).not.toContain("jsonb_set");
    expect(values).toEqual(["salons.settingsJson", SALON_PRIVACY_NOTICE_KEY]);
  });

  it("200 — bez klucza privacyNoticeUrl: settingsJson nietknięte, odpowiedź bez pola", async () => {
    const res = await put(SALON_A, { name: "SalonA" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).not.toHaveProperty("privacyNoticeUrl");
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it.each([
    ["http", "http://salon-a.example/klauzula"],
    ["javascript:", "javascript:alert(1)"],
    ["data:", "data:text/html,hi"],
    ["adres względny", "/klauzula"],
    ["dane logowania w adresie", "https://user:pass@salon-a.example/klauzula"],
    ["za długi", `https://salon-a.example/${"a".repeat(2048)}`],
  ])("400 — %s: komunikat pola, bez zapisu", async (_label, privacyNoticeUrl) => {
    const res = await put(SALON_A, { name: "Nowa", privacyNoticeUrl });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toEqual({ privacyNoticeUrl: SALON_PRIVACY_NOTICE_URL_INVALID_MESSAGE });
    expect(rowA()).toMatchObject({ name: "SalonA", settingsJson: SETTINGS_BEFORE });
  });

  it.each([
    ["własny salon", `https://app.example/salons/${SALON_A}/klauzula`],
    ["cudzy salon, ukośnik na końcu", `https://app.example/salons/${SALON_B}/klauzula/`],
    ["inna domena, wielkie litery", "https://inna.example/Salons/abc/KLAUZULA"],
    ["zakodowana ścieżka", "https://app.example/salons/abc/%6Blauzula"],
    ["podwójne ukośniki", "https://app.example//salons/abc//klauzula"],
  ])("400 — adres strony informacji MyHelper (%s): osobny komunikat, bez zapisu", async (_label, privacyNoticeUrl) => {
    const res = await put(SALON_A, { name: "Nowa", privacyNoticeUrl });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toEqual({ privacyNoticeUrl: SALON_PRIVACY_NOTICE_URL_HOSTED_MESSAGE });
    expect(rowA()).toMatchObject({ name: "SalonA", settingsJson: SETTINGS_BEFORE });
  });

  it("200 — ścieżka podobna do strony informacji MyHelper, ale inna (np. /salons/abc/klauzula-rodo)", async () => {
    const res = await put(SALON_A, { name: "SalonA", privacyNoticeUrl: "https://salon-a.example/salons/abc/klauzula-rodo" });
    expect(res.status).toBe(200);
  });

  it("400 — adres nie jest napisem", async () => {
    const res = await put(SALON_A, { name: "SalonA", privacyNoticeUrl: 42 });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toHaveProperty("privacyNoticeUrl");
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it("401 — bez sesji: bez zapisu", async () => {
    vi.mocked(requireAuth).mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as Awaited<ReturnType<typeof requireAuth>>
    );
    const res = await put(SALON_A, { name: "SalonA", privacyNoticeUrl: "https://salon-a.example/k" });
    expect(res.status).toBe(401);
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it("403 — cudzy salon: settingsJson salonu B nietknięte", async () => {
    const res = await put(SALON_B, { name: "SalonB", privacyNoticeUrl: "https://obcy.example/k" });
    expect(res.status).toBe(403);
    expect(tables.salons!.find((s) => s.id === SALON_B)!.settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it("404 — salon nie istnieje", async () => {
    const res = await put(MISSING_SALON, { name: "X1", privacyNoticeUrl: "https://salon.example/k" });
    expect(res.status).toBe(404);
  });

  it("500 — błąd bazy przy odczycie własności: bez zapisu", async () => {
    state.failSelect = new Error("db down");
    const res = await put(SALON_A, { name: "SalonA", privacyNoticeUrl: "https://salon-a.example/k" });
    expect(res.status).toBe(500);
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });
});

/**
 * PUT — NIP salonu (`settingsJson.nip`, dane sprzedawcy bonów podarunkowych): ten sam wzór
 * co adres klauzuli — jeden klucz, null/pusty = usunięcie, zapis jako 10 cyfr.
 */
describe("PUT /api/salons/[id] — NIP salonu", () => {
  const SETTINGS_BEFORE = { fiscal: { printerIp: "10.0.0.5" }, loyalty: { enabled: true } };
  // NIP fikcyjny z poprawną sumą kontrolną.
  const NIP = "1234563218";
  const rowA = () => tables.salons!.find((s) => s.id === SALON_A)!;

  type Node = { type: string; args: [TemplateStringsArray, ...unknown[]] };
  const render = (node: Node) => {
    const [strings, ...values] = node.args;
    return { text: Array.from(strings).join("?"), values };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    loginAs(OWNER_A);
  });

  it("200 — NIP z kreskami i „PL”: jsonb_set na kluczu nip, zapis 10 cyfr jako parametr", async () => {
    const res = await put(SALON_A, { name: "SalonA", nip: "PL 123-456-32-18" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ nip: NIP });
    const { text, values } = render(rowA().settingsJson as Node);
    expect(text).toContain("jsonb_set(coalesce(?, '{}'::jsonb), ARRAY[?::text], to_jsonb(?::text))");
    expect(values).toEqual(["salons.settingsJson", SALON_NIP_KEY, NIP]);
  });

  it.each([
    ["null", null],
    ["pusty napis", ""],
  ])("200 — %s usuwa klucz nip", async (_label, nip) => {
    const res = await put(SALON_A, { name: "SalonA", nip });
    expect(res.status).toBe(200);
    expect((await res.json()).data.nip).toBeNull();
    const { text, values } = render(rowA().settingsJson as Node);
    expect(text).toContain("coalesce(?, '{}'::jsonb) - ?::text");
    expect(values).toEqual(["salons.settingsJson", SALON_NIP_KEY]);
  });

  it("200 — NIP i adres klauzuli w jednym zapisie: wyrażenie NIP działa na wyniku klauzuli", async () => {
    const res = await put(SALON_A, { name: "SalonA", nip: NIP, privacyNoticeUrl: "https://salon-a.example/k" });
    expect(res.status).toBe(200);
    const outer = render(rowA().settingsJson as Node);
    expect(outer.text).toContain("jsonb_set(?, ARRAY[?::text], to_jsonb(?::text))");
    expect(outer.values.slice(1)).toEqual([SALON_NIP_KEY, NIP]);
    const inner = render(outer.values[0] as Node);
    expect(inner.values).toEqual(["salons.settingsJson", SALON_PRIVACY_NOTICE_KEY, "https://salon-a.example/k"]);
  });

  it("200 — bez klucza nip: settingsJson nietknięte, odpowiedź bez pola", async () => {
    const res = await put(SALON_A, { name: "SalonA" });
    expect((await res.json()).data).not.toHaveProperty("nip");
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it.each([
    ["zła suma kontrolna", "1234563217"],
    ["9 cyfr", "123456321"],
    ["litery", "ABCDEFGHIJ"],
    ["liczba zamiast napisu", 1234563218],
  ])("400 — %s: komunikat pola, bez zapisu", async (_label, nip) => {
    const res = await put(SALON_A, { name: "Nowa", nip });
    expect(res.status).toBe(400);
    expect((await res.json()).details).toHaveProperty("nip");
    expect(rowA()).toMatchObject({ name: "SalonA", settingsJson: SETTINGS_BEFORE });
  });

  it("403 — cudzy salon: NIP salonu B nietknięty", async () => {
    const res = await put(SALON_B, { name: "SalonB", nip: NIP });
    expect(res.status).toBe(403);
    expect(tables.salons!.find((s) => s.id === SALON_B)!.settingsJson).toEqual(SETTINGS_BEFORE);
  });
});

/**
 * PUT — pełna nazwa firmy (`settingsJson.sellerLegalName`, decyzja CRCO): ten sam wzór co NIP,
 * jeden klucz przez jsonb_set, null/pusty = usunięcie, reguła `isValidSalonLegalName`.
 */
describe("PUT /api/salons/[id] — pełna nazwa firmy", () => {
  const SETTINGS_BEFORE = { fiscal: { printerIp: "10.0.0.5" }, loyalty: { enabled: true } };
  const LEGAL = "Anna Kowalska Studio Ania";
  const rowA = () => tables.salons!.find((s) => s.id === SALON_A)!;

  type Node = { type: string; args: [TemplateStringsArray, ...unknown[]] };
  const render = (node: Node) => {
    const [strings, ...values] = node.args;
    return { text: Array.from(strings).join("?"), values };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    loginAs(OWNER_A);
  });

  it("200 — nazwa z odstępami: jsonb_set na kluczu sellerLegalName, zapis po obcięciu jako parametr", async () => {
    const res = await put(SALON_A, { name: "SalonA", sellerLegalName: "  " + LEGAL + "  " });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ sellerLegalName: LEGAL });
    const { text, values } = render(rowA().settingsJson as Node);
    expect(text).toContain("jsonb_set(coalesce(?, '{}'::jsonb), ARRAY[?::text], to_jsonb(?::text))");
    expect(values).toEqual(["salons.settingsJson", SALON_SELLER_LEGAL_NAME_KEY, LEGAL]);
  });

  it.each([
    ["null", null],
    ["pusty napis", ""],
    ["same spacje", "   "],
  ])("200 — %s usuwa klucz sellerLegalName", async (_label, sellerLegalName) => {
    const res = await put(SALON_A, { name: "SalonA", sellerLegalName });
    expect(res.status).toBe(200);
    expect((await res.json()).data.sellerLegalName).toBeNull();
    const { text, values } = render(rowA().settingsJson as Node);
    expect(text).toContain("coalesce(?, '{}'::jsonb) - ?::text");
    expect(values).toEqual(["salons.settingsJson", SALON_SELLER_LEGAL_NAME_KEY]);
  });

  it("200 — nazwa z NIP w jednym zapisie: wyrażenie nazwy działa na wyniku NIP", async () => {
    const res = await put(SALON_A, { name: "SalonA", nip: "1234563218", sellerLegalName: LEGAL });
    expect(res.status).toBe(200);
    const outer = render(rowA().settingsJson as Node);
    expect(outer.text).toContain("jsonb_set(?, ARRAY[?::text], to_jsonb(?::text))");
    expect(outer.values.slice(1)).toEqual([SALON_SELLER_LEGAL_NAME_KEY, LEGAL]);
    expect(render(outer.values[0] as Node).values).toEqual(["salons.settingsJson", SALON_NIP_KEY, "1234563218"]);
  });

  it("200 — bez klucza: settingsJson nietknięte, odpowiedź bez pola", async () => {
    const res = await put(SALON_A, { name: "SalonA" });
    expect((await res.json()).data).not.toHaveProperty("sellerLegalName");
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it.each([
    ["za krótka", "AB"],
    ["bez litery", "12345"],
    ["za długa", "A".repeat(201)],
    ["dwie linie", "Anna Kowalska" + String.fromCodePoint(10) + "Studio"],
    ["znak niewidoczny", "Anna" + String.fromCodePoint(0x200b) + "Kowalska"],
    ["liczba zamiast napisu", 12345],
  ])("400 — %s: komunikat pola, bez zapisu", async (_label, sellerLegalName) => {
    const res = await put(SALON_A, { name: "Nowa", sellerLegalName });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.details).toHaveProperty("sellerLegalName");
    if (typeof sellerLegalName === "string") {
      expect(body.details.sellerLegalName).toBe(SALON_SELLER_LEGAL_NAME_INVALID_MESSAGE);
    }
    expect(rowA()).toMatchObject({ name: "SalonA", settingsJson: SETTINGS_BEFORE });
  });

  it("401 — bez sesji: bez zapisu", async () => {
    vi.mocked(requireAuth).mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as Awaited<ReturnType<typeof requireAuth>>
    );
    const res = await put(SALON_A, { name: "SalonA", sellerLegalName: LEGAL });
    expect(res.status).toBe(401);
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it("403 — cudzy salon: nazwa salonu B nietknięta", async () => {
    const res = await put(SALON_B, { name: "SalonB", sellerLegalName: LEGAL });
    expect(res.status).toBe(403);
    expect(tables.salons!.find((s) => s.id === SALON_B)!.settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it("403 — salon tylko do odczytu: bez zapisu", async () => {
    vi.mocked(requireWritableSalon).mockResolvedValueOnce(
      NextResponse.json({ success: false, code: "SALON_READ_ONLY" }, { status: 403 }) as never
    );
    const res = await put(SALON_A, { name: "SalonA", sellerLegalName: LEGAL });
    expect(res.status).toBe(403);
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });

  it("404 — salon nie istnieje", async () => {
    const res = await put(MISSING_SALON, { name: "X1", sellerLegalName: LEGAL });
    expect(res.status).toBe(404);
  });

  it("500 — błąd bazy przy odczycie własności: bez zapisu", async () => {
    state.failSelect = new Error("db down");
    const res = await put(SALON_A, { name: "SalonA", sellerLegalName: LEGAL });
    expect(res.status).toBe(500);
    expect(rowA().settingsJson).toEqual(SETTINGS_BEFORE);
  });
});

describe("PUT /api/salons/[id] — miasto i dzielnica (migracja 0037)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
    loginAs(OWNER_A);
  });

  const rowA = () => tables.salons!.find((s) => s.id === SALON_A)!;

  it("200 — zapis po normalizacji; odpowiedź z wartościami jak w bazie", async () => {
    const res = await put(SALON_A, { name: "SalonA", city: "  bielsko - Biała ", district: "stare   miasto" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ city: "Bielsko-Biała", district: "Stare miasto" });
    expect(rowA()).toMatchObject({ city: "Bielsko-Biała", district: "Stare miasto" });
  });

  it("200 — pusty napis i null czyszczą pola", async () => {
    await put(SALON_A, { name: "SalonA", city: "Szczecin", district: "Pogodno" });
    const res = await put(SALON_A, { name: "SalonA", city: "   ", district: null });
    expect(res.status).toBe(200);
    expect(rowA()).toMatchObject({ city: null, district: null });
  });

  it("200 — klucze pominięte: miasto i dzielnica bez zmian", async () => {
    await put(SALON_A, { name: "SalonA", city: "Szczecin", district: "Pogodno" });
    const res = await put(SALON_A, { name: "Nowa nazwa" });
    expect(res.status).toBe(200);
    expect(rowA()).toMatchObject({ name: "Nowa nazwa", city: "Szczecin", district: "Pogodno" });
  });

  it.each([
    ["miasto za krótkie", { city: "X" }, "city"],
    ["miasto za długie", { city: "A".repeat(61) }, "city"],
    ["miasto ze znakiem spoza listy", { city: "Szczecin!" }, "city"],
    ["miasto jako liczba", { city: 42 }, "city"],
    ["dzielnica za długa", { district: "A".repeat(81) }, "district"],
  ])("400 — %s; bez zapisu", async (_label, fields, field) => {
    const res = await put(SALON_A, { name: "Inna nazwa", ...fields });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.details).toHaveProperty(field);
    expect(rowA().name).toBe("SalonA");
  });

  it("401 — bez sesji", async () => {
    vi.mocked(requireAuth).mockResolvedValue(
      NextResponse.json({ error: "Unauthorized" }, { status: 401 }) as Awaited<ReturnType<typeof requireAuth>>
    );
    const res = await put(SALON_A, { name: "SalonA", city: "Szczecin" });
    expect(res.status).toBe(401);
    expect(rowA().city ?? null).toBeNull();
  });

  it("403 — cudzy salon: miasto salonu B nietknięte", async () => {
    const res = await put(SALON_B, { name: "SalonB", city: "Szczecin" });
    expect(res.status).toBe(403);
    expect(tables.salons!.find((s) => s.id === SALON_B)!.city ?? null).toBeNull();
  });
});

describe("GET /api/salons/[id] — miasto i dzielnica w publicznym katalogu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    seed();
  });

  it("200 — miasto i dzielnica w odpowiedzi; nadal bez settingsJson i ownerId", async () => {
    Object.assign(tables.salons!.find((s) => s.id === SALON_A)!, { city: "Szczecin", district: "Pogodno" });
    const body = await (await get(SALON_A)).json();
    expect(body.data).toMatchObject({ city: "Szczecin", district: "Pogodno" });
    expect(body.data).not.toHaveProperty("settingsJson");
    expect(body.data).not.toHaveProperty("ownerId");
  });
});
