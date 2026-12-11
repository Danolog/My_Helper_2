// @vitest-environment node
/**
 * Tryb tylko do odczytu salonu (decyzja D2): `requireWritableSalon`
 * i `isOnlineBookingOpen` (`@/lib/salon-write-access`) oraz rozpoznanie
 * odmowy po stronie klienta (`@/lib/salon-read-only`).
 *
 * __tests__/setup.ts zastępuje moduł bramki atrapą „pełny dostęp” — tu
 * prawdziwa implementacja przez vi.importActual, z atrapą `getSalonAccess`
 * (stan dostępu liczy `resolveSalonAccess`, testowany osobno).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ONLINE_BOOKING_UNAVAILABLE_MESSAGE,
  SALON_ACCESS_UNAVAILABLE_MESSAGE,
  SALON_READ_ONLY_CODE,
  SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE,
  TRIAL_ENDED_READ_ONLY_TITLE,
  isSalonReadOnlyBody,
  readOnlyTitle,
  salonReadOnlyMessage,
} from "@/lib/salon-read-only";
import type { SalonAccess } from "@/lib/subscription-predicates";

const mockGetSalonAccess = vi.fn<(salonId: string) => Promise<SalonAccess>>();
const mockGetSalonFullAccessEndedAt = vi.fn<(salonId: string) => Promise<Date | null>>();
vi.mock("@/lib/subscription", () => ({
  getSalonAccess: (salonId: string) => mockGetSalonAccess(salonId),
  getSalonFullAccessEndedAt: (salonId: string) => mockGetSalonFullAccessEndedAt(salonId),
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));

const { requireWritableSalon, isOnlineBookingOpen, salonFullAccessEndedAt } =
  await vi.importActual<typeof import("@/lib/salon-write-access")>("@/lib/salon-write-access");

const SALON_ID = "00000000-0000-4000-8000-0000000000aa";
const FUTURE = new Date("2099-01-01T00:00:00Z");

const TRIALING: SalonAccess = { state: "trialing", mode: "full", planSlug: "basic", until: FUTURE, pilot: false };
const ACTIVE: SalonAccess = { state: "active", mode: "full", planSlug: "pro", until: null, pilot: false };
const PAST_DUE_GRACE: SalonAccess = { state: "past_due", mode: "full", planSlug: "basic", until: FUTURE, pilot: false };
const EXPIRED: SalonAccess = { state: "expired", mode: "read_only", planSlug: null, until: null, pilot: false };
const CANCELED: SalonAccess = { state: "canceled", mode: "read_only", planSlug: null, until: null, pilot: false };
const NONE: SalonAccess = { state: "none", mode: "read_only", planSlug: null, until: null, pilot: false };
const UNAVAILABLE: SalonAccess = { state: "unavailable", mode: "read_only", planSlug: null, until: null, pilot: false };

beforeEach(() => {
  mockGetSalonAccess.mockReset();
  mockGetSalonFullAccessEndedAt.mockReset();
});

describe("requireWritableSalon — pełny dostęp przepuszcza zapis", () => {
  it.each([
    ["okres próbny przed terminem", TRIALING],
    ["opłacona subskrypcja", ACTIVE],
    ["zaległa płatność w okresie łaski", PAST_DUE_GRACE],
  ])("%s → null", async (_label, access) => {
    mockGetSalonAccess.mockResolvedValueOnce(access);

    expect(await requireWritableSalon(SALON_ID)).toBeNull();
    expect(mockGetSalonAccess).toHaveBeenCalledWith(SALON_ID);
  });
});

describe("requireWritableSalon — bez pełnego dostępu: 403 SALON_READ_ONLY", () => {
  it("okres próbny po terminie, personel → 403 z tytułem o końcu okresu próbnego", async () => {
    mockGetSalonAccess.mockResolvedValueOnce(EXPIRED);

    const res = await requireWritableSalon(SALON_ID);

    expect(res?.status).toBe(403);
    const body = await res!.json();
    expect(body).toEqual({ success: false, code: SALON_READ_ONLY_CODE, error: expect.any(String) });
    expect(body.error.startsWith(TRIAL_ENDED_READ_ONLY_TITLE)).toBe(true);
    expect(isSalonReadOnlyBody(body)).toBe(true);
  });

  it.each([
    ["anulowana po okresie", CANCELED],
    ["brak subskrypcji", NONE],
  ])("%s, personel → 403 z tytułem o nieaktywnej subskrypcji", async (_label, access) => {
    mockGetSalonAccess.mockResolvedValueOnce(access);

    const body = await (await requireWritableSalon(SALON_ID, "staff"))!.json();

    expect(body.code).toBe(SALON_READ_ONLY_CODE);
    expect(body.error.startsWith(SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE)).toBe(true);
  });

  it("klientka (rezerwacja online) → neutralny komunikat bez stanu subskrypcji salonu", async () => {
    mockGetSalonAccess.mockResolvedValueOnce(EXPIRED);

    const res = await requireWritableSalon(SALON_ID, "public");

    expect(res?.status).toBe(403);
    expect(await res!.json()).toEqual({
      success: false,
      code: SALON_READ_ONLY_CODE,
      error: ONLINE_BOOKING_UNAVAILABLE_MESSAGE,
    });
  });

  it("błąd odczytu subskrypcji (stan unavailable) → 403 fail-closed, bez sugerowania końca planu", async () => {
    mockGetSalonAccess.mockResolvedValueOnce(UNAVAILABLE);

    const body = await (await requireWritableSalon(SALON_ID))!.json();

    expect(body.code).toBe(SALON_READ_ONLY_CODE);
    expect(body.error).toBe(SALON_ACCESS_UNAVAILABLE_MESSAGE);
  });

  it("getSalonAccess rzuca → 403 fail-closed (nie 500 i nie przepuszczenie)", async () => {
    mockGetSalonAccess.mockRejectedValueOnce(new Error("connection refused"));

    const res = await requireWritableSalon(SALON_ID);

    expect(res?.status).toBe(403);
    expect((await res!.json()).error).toBe(SALON_ACCESS_UNAVAILABLE_MESSAGE);
  });
});

describe("isOnlineBookingOpen", () => {
  it.each([
    [TRIALING, true],
    [ACTIVE, true],
    [EXPIRED, false],
    [CANCELED, false],
    [UNAVAILABLE, false],
  ])("%o → %s", async (access, open) => {
    mockGetSalonAccess.mockResolvedValueOnce(access);
    expect(await isOnlineBookingOpen(SALON_ID)).toBe(open);
  });

  it("błąd odczytu → false", async () => {
    mockGetSalonAccess.mockRejectedValueOnce(new Error("timeout"));
    expect(await isOnlineBookingOpen(SALON_ID)).toBe(false);
  });
});

describe("salonFullAccessEndedAt — granica wąskich wyjątków", () => {
  it("przekazuje datę końca pełnego dostępu", async () => {
    const end = new Date("2026-12-01T00:00:00Z");
    mockGetSalonFullAccessEndedAt.mockResolvedValueOnce(end);
    expect(await salonFullAccessEndedAt(SALON_ID)).toEqual(end);
    expect(mockGetSalonFullAccessEndedAt).toHaveBeenCalledWith(SALON_ID);
  });

  it("brak daty → null", async () => {
    mockGetSalonFullAccessEndedAt.mockResolvedValueOnce(null);
    expect(await salonFullAccessEndedAt(SALON_ID)).toBeNull();
  });

  it("błąd odczytu → null (wyjątek nie działa, fail-closed)", async () => {
    mockGetSalonFullAccessEndedAt.mockRejectedValueOnce(new Error("timeout"));
    expect(await salonFullAccessEndedAt(SALON_ID)).toBeNull();
  });
});

describe("salon-read-only — teksty i rozpoznanie odmowy", () => {
  it("readOnlyTitle: koniec okresu próbnego vs nieaktywna subskrypcja", () => {
    expect(readOnlyTitle("expired")).toBe("Okres próbny zakończony – panel w trybie tylko do odczytu");
    expect(readOnlyTitle("canceled")).toBe(SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE);
    expect(readOnlyTitle("none")).toBe(SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE);
  });

  it("salonReadOnlyMessage: klientka zawsze ten sam neutralny tekst", () => {
    for (const state of ["expired", "canceled", "unavailable"] as const) {
      expect(salonReadOnlyMessage(state, "public")).toBe(ONLINE_BOOKING_UNAVAILABLE_MESSAGE);
    }
  });

  it.each([
    [{ success: false, code: SALON_READ_ONLY_CODE, error: "x" }, true],
    [{ success: false, code: "ONLINE_BOOKING_UNAVAILABLE", error: "x" }, false],
    [{ code: SALON_READ_ONLY_CODE }, false],
    [null, false],
    ["SALON_READ_ONLY", false],
  ])("isSalonReadOnlyBody(%o) → %s", (body, expected) => {
    expect(isSalonReadOnlyBody(body)).toBe(expected);
  });
});
