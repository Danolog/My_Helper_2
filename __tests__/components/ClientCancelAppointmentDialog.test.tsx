/**
 * Okno anulowania wizyty w portalu klienta: zadatek rozliczany poza MyHelper
 * (deposit.action "salon") nie może obiecywać zwrotu ani ogłaszać przepadku —
 * neutralna informacja, że zwrot ustala salon, plus telefon salonu.
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { CancelAppointmentDialog } from "@/app/(client)/appointments/[id]/_components/cancel-appointment-dialog";
import type { CancelInfo } from "@/app/(client)/appointments/[id]/_types";

const SALON_TEXT = "Zwrot zadatku ustala salon, poza MyHelper.";

function cancelInfo(
  deposit: Pick<CancelInfo["deposit"], "action" | "settledBySalon">,
  salonPhone: string | null = "+48 600 100 200",
  hoursUntilAppointment = deposit.action === "forfeit" ? 5 : 48,
): CancelInfo {
  return {
    appointmentId: "appt-1",
    status: "scheduled",
    startTime: "2026-12-01T10:00:00Z",
    endTime: "2026-12-01T11:00:00Z",
    hoursUntilAppointment,
    isMoreThan24h: hoursUntilAppointment > 24,
    isPast: false,
    canCancel: true,
    deposit: { amount: 50, paid: true, ...deposit },
    employee: null,
    service: { name: "Strzyzenie", price: "100.00" },
    salon: { name: "Salon Test", phone: salonPhone },
  };
}

function renderDialog(info: CancelInfo) {
  return render(
    <CancelAppointmentDialog
      open
      onOpenChange={() => {}}
      cancelInfo={info}
      cancelLoading={false}
      cancelling={false}
      cancelError={null}
      onConfirmCancel={() => {}}
    />,
  );
}

function depositMessage(): string {
  return screen.getByTestId("deposit-action-message").textContent ?? "";
}

describe("CancelAppointmentDialog (portal klienta) — zadatek", () => {
  it("salon z telefonem: zwrot ustala salon + telefon, neutralne kolory", () => {
    renderDialog(cancelInfo({ action: "salon", settledBySalon: true }));
    expect(depositMessage()).toBe(
      "Zwrot zadatku ustala salon, poza MyHelper. Skontaktuj się z salonem: +48 600 100 200",
    );
    const box = screen.getByTestId("deposit-info");
    expect(box.className).not.toMatch(/blue|red|green|orange/);
    expect(box.innerHTML).not.toMatch(/text-(blue|red|green)-/);
    expect(document.body.textContent).not.toMatch(/zostanie zwr[oó]cony|nie podlega zwrotowi/);
  });

  it("salon bez telefonu: zwrot ustala salon, bez numeru", () => {
    renderDialog(cancelInfo({ action: "salon", settledBySalon: true }, null));
    expect(depositMessage()).toBe(`${SALON_TEXT} Skontaktuj się z salonem.`);
  });

  it.each([
    [">=24 h", 48],
    ["<24 h", 5],
  ])("salon (%s): box polityki neutralny, bez \"bez kosztow\" i \"utrate zadatku\"", (_label, hours) => {
    renderDialog(cancelInfo({ action: "salon", settledBySalon: true }, "+48 600 100 200", hours));
    const policy = screen.getByTestId("cancellation-policy");
    expect(screen.getByTestId("cancellation-policy-title").textContent).toBe("Zadatek rozliczany przez salon");
    expect(policy.textContent).toContain(
      "Wplacony zadatek salon rozlicza poza MyHelper — zasady zwrotu ustala salon.",
    );
    expect(policy.className).not.toMatch(/green|orange|blue|red/);
    expect(policy.innerHTML).not.toMatch(/text-(green|orange|blue|red)-/);
    expect(document.body.textContent).not.toMatch(/bez kosztów|utratę zadatku|utrata zadatku/);
  });

  it("refund (płatność online): dotychczasowe teksty zwrotu i polityki", () => {
    renderDialog(cancelInfo({ action: "refund", settledBySalon: false }));
    expect(depositMessage()).toBe("Zadatek zostanie zwrócony na Twoje konto.");
    expect(screen.getByTestId("deposit-info").className).toMatch(/blue/);
    expect(screen.getByTestId("cancellation-policy-title").textContent).toBe("Anulacja bez kosztów");
    expect(screen.getByTestId("cancellation-policy").className).toMatch(/green/);
    expect(document.body.textContent).toContain(
      "Wizyta może być anulowana bez kosztów (więcej niż 24h do wizyty).",
    );
    expect(document.body.textContent).not.toContain(SALON_TEXT);
    expect(document.body.textContent).not.toContain("Zadatek rozliczany przez salon");
  });

  it("forfeit (płatność online, <24 h): dotychczasowe teksty przepadku i polityki", () => {
    renderDialog(cancelInfo({ action: "forfeit", settledBySalon: false }));
    expect(depositMessage()).toBe("Zadatek nie podlega zwrotowi (anulacja < 24h).");
    expect(screen.getByTestId("deposit-info").className).toMatch(/red/);
    expect(screen.getByTestId("cancellation-policy-title").textContent).toBe("Anulacja z utrata zadatku");
    expect(screen.getByTestId("cancellation-policy").className).toMatch(/orange/);
    expect(document.body.textContent).toContain(
      "Uwaga: Anulacja mniej niż 24h przed wizytą oznacza utratę zadatku.",
    );
    expect(document.body.textContent).not.toContain(SALON_TEXT);
    expect(document.body.textContent).not.toContain("Zadatek rozliczany przez salon");
  });
});

// Odpowiedź GET .../cancel: wizyta bez zadatku ma amount 0, action "none",
// settledBySalon false — polityka 24 h i teksty o zadatku nie dotyczą jej.
describe("CancelAppointmentDialog (portal klienta) — polityka 24 h a kwota zadatku", () => {
  const DEPOSIT_TEXT = /zadat/i;

  it("wizyta bez zadatku, <24 h: brak ramki polityki i tekstu o zadatku", () => {
    const info = cancelInfo({ action: "none", settledBySalon: false }, "+48 600 100 200", 5);
    renderDialog({ ...info, deposit: { ...info.deposit, amount: 0, paid: false } });
    expect(screen.queryByTestId("cancellation-policy")).toBeNull();
    expect(screen.queryByTestId("deposit-info")).toBeNull();
    expect(document.body.textContent).not.toMatch(DEPOSIT_TEXT);
    expect(document.body.textContent).toContain("Czy na pewno chcesz anulować tę wizytę?");
  });

  it("wizyta z zadatkiem > 0, <24 h: ramka polityki z tekstem o utracie zadatku", () => {
    renderDialog(cancelInfo({ action: "forfeit", settledBySalon: false }, "+48 600 100 200", 5));
    expect(screen.getByTestId("cancellation-policy-title").textContent).toBe("Anulacja z utrata zadatku");
    expect(document.body.textContent).toContain(
      "Uwaga: Anulacja mniej niż 24h przed wizytą oznacza utratę zadatku.",
    );
  });

  it("zadatek rozliczany przez salon, <24 h: neutralna ramka salonu jak dotąd", () => {
    renderDialog(cancelInfo({ action: "salon", settledBySalon: true }, "+48 600 100 200", 5));
    expect(screen.getByTestId("cancellation-policy-title").textContent).toBe("Zadatek rozliczany przez salon");
    expect(screen.getByTestId("deposit-info")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/utratę zadatku|utrata zadatku|bez kosztów/);
  });
});
