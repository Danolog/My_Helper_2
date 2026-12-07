/**
 * Strona /dashboard/vouchers: sekcja sprzedaży bonu tylko dla właściciela (i ról z
 * VOUCHER_PANEL_ROLES.sellInSalon, dziś żadnej); recepcja widzi tylko realizację.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import VoucherRedeemPage from "@/app/dashboard/vouchers/page";

const h = vi.hoisted(() => ({ role: "owner" as string }));
vi.mock("@/components/dashboard/role-provider", () => ({ useSalonRole: () => h.role }));
vi.mock("@/components/dashboard/module-gate", () => ({ ModuleGate: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock("@/components/vouchers/voucher-redeem-panel", () => ({ VoucherRedeemPanel: () => <div data-testid="redeem-panel" /> }));
vi.mock("@/components/vouchers/voucher-sell-panel", () => ({ VoucherSellPanel: () => <div data-testid="sell-panel" /> }));

beforeEach(() => {
  h.role = "owner";
});

describe("/dashboard/vouchers", () => {
  it("właściciel: realizacja i sprzedaż w salonie", () => {
    render(<VoucherRedeemPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Bony" })).toBeInTheDocument();
    expect(screen.getByText("Realizacja bonu przy wizycie i sprzedaż bonu w salonie.")).toBeInTheDocument();
    expect(screen.getByTestId("redeem-panel")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sprzedaż bonu w salonie" })).toBeInTheDocument();
    expect(screen.getByTestId("sell-panel")).toBeInTheDocument();
  });

  it("recepcja: tylko realizacja, bez sprzedaży", () => {
    h.role = "receptionist";
    render(<VoucherRedeemPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Bony" })).toBeInTheDocument();
    expect(screen.queryByText(/sprzedaż bonu w salonie/i)).not.toBeInTheDocument();
    expect(screen.getByTestId("redeem-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("sell-panel")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sprzedaż bonu w salonie" })).not.toBeInTheDocument();
  });

  it("pracownik: brak uprawnień do strony", () => {
    h.role = "employee";
    render(<VoucherRedeemPage />);
    expect(screen.queryByTestId("redeem-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sell-panel")).not.toBeInTheDocument();
  });
});
