/**
 * Okienka w interfejsie: flaga SLOT_ANNOUNCEMENTS, strona `/dashboard/okienka`
 * (404 bez flagi) i pasek „Wolne dziś i jutro” (ukryty bez wolnych godzin,
 * przy błędzie i przy wyłączonej fladze — trasa odpowiada wtedy 404).
 */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  getSalonContext: vi.fn(),
}));

vi.mock("@/lib/salon-context", () => ({ getSalonContext: mocks.getSalonContext }));

vi.mock("next/navigation", () => ({
  notFound: mocks.notFound,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/use-booking-source", () => ({ useBookingSource: () => "instagram" }));
vi.mock("@/components/slot-announcements/slot-announcements-screen", () => ({
  SlotAnnouncementsScreen: () => <p>ekran okienek</p>,
}));

import SlotAnnouncementsPage from "@/app/dashboard/okienka/page";
import { FreeSlotsBar } from "@/components/slot-announcements/free-slots-bar";
import { isSlotAnnouncementsOn, SLOT_ANNOUNCEMENTS_ON_VALUE } from "@/lib/features";
import { dayKeyInSalonZone } from "@/lib/salon-clock";

const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const EMP = "11111111-1111-4111-8111-111111111111";
const fetchSpy = vi.fn();

function respond(status: number, body: unknown) {
  fetchSpy.mockResolvedValue(new Response(JSON.stringify(body), { status }));
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("isSlotAnnouncementsOn — flaga SLOT_ANNOUNCEMENTS", () => {
  it('włączona tylko przy wartości dokładnie "on"', () => {
    expect(SLOT_ANNOUNCEMENTS_ON_VALUE).toBe("on");
    vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
    expect(isSlotAnnouncementsOn()).toBe(true);
  });

  it.each([
    ["brak zmiennej", undefined],
    ["pusty napis", ""],
    ["wielka litera", "On"],
    ["spacja na brzegu", "on "],
    ["true", "true"],
  ])("wyłączona: %s", (_label, value) => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", value);
    expect(isSlotAnnouncementsOn()).toBe(false);
  });
});

describe("/dashboard/okienka", () => {
  it("bez flagi → 404, bez odczytu salonu", async () => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", "");
    await expect(SlotAnnouncementsPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.getSalonContext).not.toHaveBeenCalled();
  });

  it("z flagą, konto bez salonu → 404", async () => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
    mocks.getSalonContext.mockResolvedValue(null);
    await expect(SlotAnnouncementsPage()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("z flagą i salonem → ekran okienek", async () => {
    vi.stubEnv("SLOT_ANNOUNCEMENTS", "on");
    mocks.getSalonContext.mockResolvedValue({ salonId: SALON, userId: "u1", role: "owner" });
    render(await SlotAnnouncementsPage());
    expect(screen.getByText("ekran okienek")).toBeInTheDocument();
  });
});

describe("FreeSlotsBar", () => {
  it("wolne godziny → nagłówek i linki z terminem, pracownikiem i źródłem wejścia", async () => {
    const today = dayKeyInSalonZone(new Date());
    respond(200, { success: true, data: { days: [{ date: today, slots: [{ time: "14:00", employeeId: EMP }] }] } });
    render(<FreeSlotsBar salonId={SALON} />);

    expect(await screen.findByRole("heading", { name: "Wolne dziś i jutro" })).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Zarezerwuj termin: Dziś, 14:00" });
    const href = new URL(link.getAttribute("href")!, "https://example.test");
    expect(href.pathname).toBe(`/salons/${SALON}/book`);
    expect(href.searchParams.get("termin")).toBe(`${today}T14:00`);
    expect(href.searchParams.get("pracownik")).toBe(EMP);
    expect(href.searchParams.get("zrodlo")).toBe("instagram");
    expect(fetchSpy).toHaveBeenCalledWith(`/api/salons/${SALON}/free-slots`, expect.objectContaining({ cache: "no-store" }));
  });

  it("na stronie rezerwacji godzina wybiera termin w formularzu", async () => {
    const today = dayKeyInSalonZone(new Date());
    respond(200, { success: true, data: { days: [{ date: today, slots: [{ time: "09:30", employeeId: EMP }] }] } });
    const onPick = vi.fn();
    render(<FreeSlotsBar salonId={SALON} onPick={onPick} />);
    (await screen.findByRole("button", { name: "Wybierz termin: Dziś, 9:30" })).click();
    expect(onPick).toHaveBeenCalledWith({ date: today, time: "09:30", serviceId: null, employeeId: EMP });
  });

  it.each([
    ["brak wolnych godzin", 200, { success: true, data: { days: [{ date: "2026-12-05", slots: [] }] } }],
    ["flaga wyłączona (404)", 404, { success: false, error: "Nie znaleziono" }],
    ["błąd serwera", 500, { success: false }],
  ])("ukryty: %s", async (_label, status, body) => {
    respond(status, body);
    const { container } = render(<FreeSlotsBar salonId={SALON} />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(container).toBeEmptyDOMElement();
  });

  it("ukryty przy błędzie sieci", async () => {
    fetchSpy.mockRejectedValue(new TypeError("offline"));
    const { container } = render(<FreeSlotsBar salonId={SALON} />);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
