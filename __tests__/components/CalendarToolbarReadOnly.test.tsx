/**
 * Pasek kalendarza panelu: podpowiedź pod tytułem zależy od trybu tylko do odczytu (D2).
 * W tym trybie przeciąganie wizyt jest wyłączone, więc podpowiedź o przeciąganiu
 * zastępuje tekst o trybie tylko do odczytu.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  CALENDAR_DRAG_HINT,
  CALENDAR_READ_ONLY_HINT,
  CalendarToolbar,
} from "@/app/dashboard/calendar/_components/calendar-toolbar";
import { TRIAL_ENDED_READ_ONLY_TITLE } from "@/lib/salon-read-only";

function renderToolbar(readOnlyReason?: string) {
  const noop = vi.fn();
  return render(
    <CalendarToolbar
      currentView="day"
      colorMode="status"
      selectedEmployeeFilter="all"
      employees={[]}
      onViewChange={noop}
      onEmployeeFilterChange={noop}
      onToggleColorMode={noop}
      onNewAppointment={noop}
      onBlockTime={noop}
      onGoToPrevious={noop}
      onGoToToday={noop}
      onGoToNext={noop}
      readOnlyReason={readOnlyReason}
    />
  );
}

describe("CalendarToolbar — podpowiedź pod tytułem", () => {
  it("pełny dostęp: podpowiedź o przeciąganiu wizyt", () => {
    renderToolbar();
    expect(screen.getByTestId("calendar-hint")).toHaveTextContent(CALENDAR_DRAG_HINT);
    expect(screen.getByTestId("new-appointment-btn")).toBeEnabled();
  });

  it("tryb tylko do odczytu: tekst o trybie zamiast podpowiedzi o przeciąganiu", () => {
    renderToolbar(TRIAL_ENDED_READ_ONLY_TITLE);
    const hint = screen.getByTestId("calendar-hint");
    expect(hint).toHaveTextContent(CALENDAR_READ_ONLY_HINT);
    expect(hint).not.toHaveTextContent(/przeciągnij/i);
    expect(screen.queryByText(CALENDAR_DRAG_HINT)).toBeNull();
    expect(screen.getByTestId("new-appointment-btn")).toBeDisabled();
    expect(screen.getByTestId("block-time-btn")).toBeDisabled();
  });

  it("pusty powód traktowany jak pełny dostęp", () => {
    renderToolbar("");
    expect(screen.getByTestId("calendar-hint")).toHaveTextContent(CALENDAR_DRAG_HINT);
  });
});
