/**
 * Raport „Skąd przyszły rezerwacje” (GET /api/reports/booking-sources).
 *
 * Przez prawdziwą bramkę (salon-context + forSalon) — mockowane tylko krawędzie
 * (sesja, db, granty) z salon-staff-harness.ts. Wiersze zapytania trasy
 * (grupowanie po źródle) podaje `txRows`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/reports/booking-sources/route";
import { BOOKING_SOURCE_VALUES, NO_BOOKING_SOURCE_LABEL } from "@/lib/booking-source";
import { buildBookingSourceRows } from "@/lib/reports/booking-sources";
import { SALON_A, SALON_B } from "./salon-staff-harness";

const m = await vi.hoisted(async () =>
  (await import("./salon-staff-harness")).createSalonStaffMocks()
);

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: m.getSession } } }));
vi.mock("@/lib/db", () => ({ db: m.db }));
vi.mock("@/lib/server/system/db-system", () => ({ dbSystem: m.dbSystem }));
vi.mock("@/lib/temporary-access", () => ({ hasTemporaryAccess: m.hasTemporaryAccess }));

interface Row {
  source: string;
  label: string;
  count: number;
  share: string;
}

interface Body {
  success: boolean;
  error?: string;
  data: {
    summary: { onlineBookings: number; withSource: number; withoutSource: number };
    bySource: Row[];
    filters: { salonId: string; dateFrom: string | null; dateTo: string | null };
  };
}

function call(query = `salonId=${SALON_A}&dateFrom=2026-11-01&dateTo=2026-11-30`) {
  return GET(new Request(`http://localhost/api/reports/booking-sources?${query}`));
}

async function json(res: Response): Promise<Body> {
  return (await res.json()) as Body;
}

describe("GET /api/reports/booking-sources", () => {
  beforeEach(() => m.reset());

  it("200: wszystkie źródła z listy w stałej kolejności, na końcu „bez oznaczenia”, udziały", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([
      { source: "instagram", count: 3 },
      { source: "qr", count: 1 },
      { source: null, count: 4 },
    ]);

    const res = await call();
    expect(res.status).toBe(200);
    const body = await json(res);

    expect(body.success).toBe(true);
    expect(body.data.summary).toEqual({ onlineBookings: 8, withSource: 4, withoutSource: 4 });
    expect(body.data.bySource.map((r) => r.source)).toEqual([...BOOKING_SOURCE_VALUES, "none"]);
    const bySource = Object.fromEntries(body.data.bySource.map((r) => [r.source, r]));
    expect(bySource.instagram).toMatchObject({ label: "Instagram", count: 3, share: "37.5" });
    expect(bySource.qr).toMatchObject({ label: "Kod QR", count: 1, share: "12.5" });
    expect(bySource.google).toMatchObject({ count: 0, share: "0.0" });
    expect(bySource.none).toMatchObject({ label: NO_BOOKING_SOURCE_LABEL, count: 4, share: "50.0" });
    expect(body.data.filters).toEqual({ salonId: SALON_A, dateFrom: "2026-11-01", dateTo: "2026-11-30" });
    // Zapytanie biegło w kontekście RLS salonu z sesji
    expect(new Set(m.rlsSalonIds())).toEqual(new Set([SALON_A]));
  });

  it("200: okres bez rezerwacji online — zera, bez dzielenia przez zero", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([]);

    const body = await json(await call());

    expect(body.data.summary).toEqual({ onlineBookings: 0, withSource: 0, withoutSource: 0 });
    expect(body.data.bySource.every((r) => r.count === 0 && r.share === "0.0")).toBe(true);
  });

  it("200: bez dat — cały okres (filtry null)", async () => {
    m.asOwnerOf(SALON_A);
    m.txRows.push([{ source: "bon", count: 2 }]);

    const body = await json(await call(`salonId=${SALON_A}`));

    expect(body.data.filters).toMatchObject({ dateFrom: null, dateTo: null });
    expect(body.data.summary.onlineBookings).toBe(2);
  });

  it("200: pracownik z grantem reports", async () => {
    m.asStaffOf(SALON_A, "employee");
    m.hasTemporaryAccess.mockResolvedValue(true);
    m.txRows.push([]);

    const res = await call();

    expect(res.status).toBe(200);
  });

  it("400: brak salonId", async () => {
    m.asOwnerOf(SALON_A);

    const res = await call("dateFrom=2026-11-01");

    expect(res.status).toBe(400);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("400: niepoprawna data", async () => {
    m.asOwnerOf(SALON_A);

    const res = await call(`salonId=${SALON_A}&dateFrom=nie-data`);

    expect(res.status).toBe(400);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("401: bez sesji", async () => {
    m.getSession.mockResolvedValue(null);

    const res = await call();

    expect(res.status).toBe(401);
  });

  it("403: właściciel A pyta o salon B — zero zapytań o dane", async () => {
    m.asOwnerOf(SALON_A);

    const res = await call(`salonId=${SALON_B}&dateFrom=2026-11-01&dateTo=2026-11-30`);

    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("403: pracownik bez grantu", async () => {
    m.asStaffOf(SALON_A, "employee");

    const res = await call();

    expect(res.status).toBe(403);
    expect(m.rlsSalonIds()).toEqual([]);
  });

  it("404: zalogowany bez salonu", async () => {
    m.signIn("client-1");
    m.ctxRows.push([], []);

    const res = await call();

    expect(res.status).toBe(404);
  });

  it("500: błąd bazy — komunikat bez szczegółów", async () => {
    m.asOwnerOf(SALON_A);
    const spy = vi.spyOn(m.db, "transaction").mockImplementationOnce(() => {
      throw new Error("connection reset: secret-host");
    });

    const res = await call();
    const body = await json(res);

    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
    expect(JSON.stringify(body)).not.toContain("secret-host");
    spy.mockRestore();
  });
});

describe("buildBookingSourceRows", () => {
  it("wartość spoza listy (nie powinna istnieć) liczy się jako brak oznaczenia", () => {
    const { total, withSource, bySource } = buildBookingSourceRows([
      { source: "tiktok", count: 2 },
      { source: null, count: 1 },
      { source: "post", count: 1 },
    ]);

    expect(total).toBe(4);
    expect(withSource).toBe(1);
    expect(bySource.at(-1)).toMatchObject({ source: "none", count: 3, share: "75.0" });
  });

  it("liczba z bazy jako tekst (bigint) jest zamieniana na liczbę", () => {
    const { total } = buildBookingSourceRows([{ source: "link", count: "5" as unknown as number }]);
    expect(total).toBe(5);
  });
});
