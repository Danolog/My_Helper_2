import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RequestedSlotNotice } from "@/app/(client)/salons/[id]/book/_components/requested-slot-notice";
import type { RequestedSlotIssueReason } from "@/app/(client)/salons/[id]/book/_types";

const SLOT = { date: "2026-12-06", time: "09:30", serviceId: null, employeeId: null };

function noticeText(reason: RequestedSlotIssueReason): string {
  render(<RequestedSlotNotice issue={{ slot: SLOT, reason }} />);
  const notice = screen.getByTestId("requested-slot-taken");
  expect(notice).toHaveAttribute("data-reason", reason);
  return notice.textContent ?? "";
}

describe("RequestedSlotNotice", () => {
  it("zajęty termin (link z usługą)", () => {
    const text = noticeText("taken");
    expect(text).toContain("niedziela, 6 grudnia, 9:30");
    expect(text).toContain("nie jest już wolny");
  });

  it("link bez usługi: nie twierdzi na pewno, że termin zajęty ani że usługa za długa", () => {
    const text = noticeText("service-may-not-fit");
    expect(text).toContain("wybrana usługa się nie zmieści albo termin jest już zajęty");
    expect(text).toContain("Wolne godziny tego dnia dla tej usługi są poniżej");
    expect(text).not.toContain("nie jest już wolny");
  });

  it("termin miniony", () => {
    const text = noticeText("past");
    expect(text).toContain("Termin niedziela, 6 grudnia, 9:30 już minął");
    expect(text).toContain("Wolne godziny na dziś są poniżej");
  });
});
