import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { AppointmentActions } from "@/app/(client)/appointments/[id]/_components/appointment-actions";
import { formatDateTime } from "@/app/(client)/appointments/[id]/_types";
import type { AppointmentDetail } from "@/app/(client)/appointments/[id]/_types";

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    [key: string]: unknown;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

const START = "2030-05-10T10:00:00.000Z";

const appointment = {
  id: "appt-1",
  salonId: "salon-1",
  status: "scheduled",
  startTime: START,
  depositAmount: null,
  depositPayment: null,
} as unknown as AppointmentDetail;

describe("Portal klientki — przycisk Odwołaj", () => {
  it("pokazuje widoczny przycisk z napisem Odwołaj i opisem z datą wizyty", () => {
    render(
      <AppointmentActions
        appointment={appointment}
        canCancel
        onOpenCancelDialog={vi.fn()}
      />
    );
    const btn = screen.getByRole("button", { name: /Odwołaj/ });
    expect(btn).toHaveTextContent("Odwołaj");
    expect(btn).toHaveAttribute(
      "aria-label",
      `Odwołaj wizytę ${formatDateTime(START)}`
    );
    expect(btn.className).toContain("min-h-11");
    expect(btn.className).not.toContain("hidden");
    expect(btn.className).not.toContain("group-hover");
  });

  it("klik otwiera okno potwierdzenia", async () => {
    const onOpen = vi.fn();
    render(
      <AppointmentActions
        appointment={appointment}
        canCancel
        onOpenCancelDialog={onOpen}
      />
    );
    await userEvent.click(screen.getByTestId("cancel-appointment-btn"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("nie pokazuje przycisku dla wizyty, której nie można odwołać", () => {
    render(
      <AppointmentActions
        appointment={{ ...appointment, status: "completed" }}
        canCancel={false}
        onOpenCancelDialog={vi.fn()}
      />
    );
    expect(screen.queryByTestId("cancel-appointment-btn")).toBeNull();
    expect(screen.queryByRole("button", { name: /Odwołaj/ })).toBeNull();
  });
});
