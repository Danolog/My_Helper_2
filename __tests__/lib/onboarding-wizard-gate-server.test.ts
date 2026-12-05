/**
 * `shouldOpenWizardFor` (`src/lib/onboarding/wizard-gate-server.ts`) —
 * wejścia bramki kreatora liczone na serwerze (D2): flaga, rola, salon demo,
 * ciasteczko `mh_wizard_skip`, tryb zapisu (ta sama reguła co
 * `requireWritableSalon`) i istnienie usługi przez `forSalon`.
 *
 * Tanie warunki najpierw: przy wyłączonej fladze, innej roli, salonie demo
 * albo ciasteczku — bez zapytań do bazy. Błąd odczytu → bez przekierowania.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { WIZARD_SKIP_COOKIE } from "@/lib/onboarding/wizard-gate";
import { salonHasServices, shouldOpenWizardFor } from "@/lib/onboarding/wizard-gate-server";
import type { SalonContext } from "@/lib/salon-context";

const mocks = vi.hoisted(() => ({
  cookie: undefined as string | undefined,
  access: vi.fn(),
  rows: vi.fn(),
  forSalon: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "mh_wizard_skip" && mocks.cookie !== undefined ? { value: mocks.cookie } : undefined),
  }),
}));
vi.mock("@/lib/salon-write-access", () => ({ readSalonWriteAccess: mocks.access }));
vi.mock("@/lib/logger", () => ({ logger: { error: mocks.logError, info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/server/repository", () => ({
  forSalon: (salonId: string) => {
    mocks.forSalon(salonId);
    // Atrapa `raw`: zapytanie budowane na atrapie tx, wynik z `mocks.rows`.
    const chain = {
      select: () => chain,
      from: () => chain,
      where: () => chain,
      limit: () => mocks.rows(),
    };
    return { salonId, raw: async (fn: (tx: typeof chain) => Promise<unknown>) => fn(chain) };
  },
}));

const OWNER: SalonContext = { salonId: "salon-1", role: "owner", userId: "user-1" } as SalonContext;

beforeEach(() => {
  vi.stubEnv("ONBOARDING_WIZARD", "on");
  mocks.cookie = undefined;
  mocks.access.mockResolvedValue({ state: "trialing", mode: "full", planSlug: "basic", until: null });
  mocks.rows.mockResolvedValue([]);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe("shouldOpenWizardFor", () => {
  it("właścicielka, flaga on, salon zapisywalny, 0 usług, bez ciasteczka → tak", async () => {
    expect(await shouldOpenWizardFor(OWNER)).toBe(true);
    expect(mocks.forSalon).toHaveBeenCalledWith("salon-1");
    expect(mocks.access).toHaveBeenCalledWith("salon-1");
  });

  it("salon ma usługę → nie", async () => {
    mocks.rows.mockResolvedValue([{ id: "svc-1" }]);
    expect(await shouldOpenWizardFor(OWNER)).toBe(false);
  });

  it("tylko do odczytu → nie", async () => {
    mocks.access.mockResolvedValue({ state: "expired", mode: "read_only", planSlug: null, until: null });
    expect(await shouldOpenWizardFor(OWNER)).toBe(false);
  });

  it.each([
    ["brak kontekstu", null],
    ["pracownik", { ...OWNER, role: "employee" }],
    ["recepcja", { ...OWNER, role: "receptionist" }],
    ["salon demo", { ...OWNER, salonId: DEMO_SALON_ID }],
  ] as const)("%s → nie, bez zapytań do bazy", async (_label, ctx) => {
    expect(await shouldOpenWizardFor(ctx as SalonContext | null)).toBe(false);
    expect(mocks.forSalon).not.toHaveBeenCalled();
    expect(mocks.access).not.toHaveBeenCalled();
  });

  it.each(["1", ""])(`ciasteczko ${WIZARD_SKIP_COOKIE}=%s → nie, bez zapytań do bazy`, async (value) => {
    mocks.cookie = value;
    expect(await shouldOpenWizardFor(OWNER)).toBe(false);
    expect(mocks.forSalon).not.toHaveBeenCalled();
  });

  it.each([undefined, "off", "On"])("flaga %s → nie, bez zapytań do bazy", async (flag) => {
    vi.stubEnv("ONBOARDING_WIZARD", flag);
    expect(await shouldOpenWizardFor(OWNER)).toBe(false);
    expect(mocks.forSalon).not.toHaveBeenCalled();
  });

  it("błąd odczytu usług → nie (bez przekierowania), błąd w logu bez danych osobowych", async () => {
    mocks.rows.mockRejectedValue(new Error("db down"));
    expect(await shouldOpenWizardFor(OWNER)).toBe(false);
    expect(mocks.logError).toHaveBeenCalledWith(
      expect.stringContaining("Onboarding wizard"),
      expect.objectContaining({ salonId: "salon-1" })
    );
  });
});

describe("salonHasServices", () => {
  it("zapytanie przez forSalon salonu z kontekstu; pusta lista → false, wiersz → true", async () => {
    expect(await salonHasServices("salon-9")).toBe(false);
    expect(mocks.forSalon).toHaveBeenCalledWith("salon-9");
    mocks.rows.mockResolvedValue([{ id: "x" }]);
    expect(await salonHasServices("salon-9")).toBe(true);
  });
});
