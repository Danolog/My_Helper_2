/**
 * Strona `/admin/plany` — serwerowe sprawdzenie administratora platformy
 * (prawdziwe `requirePlatformAdmin`, atrapa sesji Better Auth).
 */
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import AdminPlansPage from "@/app/(site)/admin/plany/page";

const h = vi.hoisted(() => ({
  getSession: vi.fn(),
  listSalonPlansForAdmin: vi.fn(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: h.getSession } } }));
vi.mock("@/lib/server/system", () => ({ listSalonPlansForAdmin: h.listSalonPlansForAdmin }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const ORIGINAL_ADMINS = process.env.ADMIN_EMAILS;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.ADMIN_EMAILS = "admin@example.com";
});

afterEach(() => {
  if (ORIGINAL_ADMINS === undefined) delete process.env.ADMIN_EMAILS;
  else process.env.ADMIN_EMAILS = ORIGINAL_ADMINS;
});

describe("/admin/plany", () => {
  it("właściciel salonu spoza ADMIN_EMAILS → „Brak dostępu”, lista salonów nie jest czytana", async () => {
    h.getSession.mockResolvedValue({ user: { id: "u1", email: "owner@example.com", role: "owner" } });

    render(await AdminPlansPage());

    expect(screen.getByText("Brak dostępu")).toBeInTheDocument();
    expect(h.listSalonPlansForAdmin).not.toHaveBeenCalled();
  });

  it("bez sesji → przekierowanie do logowania", async () => {
    h.getSession.mockResolvedValue(null);

    await expect(AdminPlansPage()).rejects.toThrow("NEXT_REDIRECT /login?returnTo=/admin/plany");
    expect(h.listSalonPlansForAdmin).not.toHaveBeenCalled();
  });

  it("adres z ADMIN_EMAILS bez potwierdzonego e-maila → „Brak dostępu”, lista salonów nie jest czytana", async () => {
    h.getSession.mockResolvedValue({ user: { id: "a1", email: "admin@example.com", emailVerified: false } });

    render(await AdminPlansPage());

    expect(screen.getByText("Brak dostępu")).toBeInTheDocument();
    expect(h.listSalonPlansForAdmin).not.toHaveBeenCalled();
  });

  it("administrator → tabela salonów z datą jako tekstem", async () => {
    h.getSession.mockResolvedValue({ user: { id: "a1", email: "admin@example.com", emailVerified: true } });
    h.listSalonPlansForAdmin.mockResolvedValue([
      {
        id: "s1",
        name: "Salon Alfa",
        slug: "alfa",
        plan: "basic",
        status: "trialing",
        trialEndsAt: new Date("2026-12-10T10:00:00.000Z"),
        hasStripe: false,
        hasScheduledChange: false,
      },
    ]);

    render(await AdminPlansPage());

    expect(screen.getByText("Plany salonów")).toBeInTheDocument();
    expect(screen.getByText("Salon Alfa")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ustaw Pro" })).toBeEnabled();
    expect(screen.getByText("10.12.2026")).toBeInTheDocument();
  });
});
