import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RoleProvider } from "@/components/dashboard/role-provider";
import type { SalonRole } from "@/lib/salon-context";

/**
 * Wejście do importu klientek (PR-6): tylko właścicielka i tylko przy
 * włączonej fladze `isClientImportEnabled()`, która domyślnie jest wyłączona.
 */
const flag = vi.hoisted(() => ({ enabled: false }));

vi.mock("@/lib/features", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/features")>();
  return { ...actual, isClientImportEnabled: () => flag.enabled };
});

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/clients/import" }));

const { ClientImportEntry } = await import("@/app/dashboard/clients/_components/ClientImportEntry");
const { default: ClientImportPage } = await import("@/app/dashboard/clients/import/page");

function renderAs(role: SalonRole, ui: React.ReactNode) {
  return render(<RoleProvider role={role}>{ui}</RoleProvider>);
}

beforeEach(() => {
  flag.enabled = false;
  vi.unstubAllGlobals();
});

describe("flaga importu", () => {
  it("domyślnie wyłączona", async () => {
    const actual = await vi.importActual<typeof import("@/lib/features")>("@/lib/features");
    expect(actual.isClientImportEnabled()).toBe(false);
  });
});

describe("ClientImportEntry — przycisk w kartotece", () => {
  it("flaga wyłączona: brak przycisku także dla właścicielki", () => {
    renderAs("owner", <ClientImportEntry />);
    expect(screen.queryByTestId("client-import-entry")).not.toBeInTheDocument();
  });

  it("flaga włączona: właścicielka widzi link 44 px do ekranu importu", () => {
    flag.enabled = true;
    renderAs("owner", <ClientImportEntry />);
    const link = screen.getByRole("link", { name: "Przenieś klientki" });
    expect(link).toHaveAttribute("href", "/dashboard/clients/import");
    expect(link).toHaveClass("min-h-11");
  });

  it.each(["receptionist", "employee"] as const)("flaga włączona: %s nie widzi przycisku", (role) => {
    flag.enabled = true;
    renderAs(role, <ClientImportEntry />);
    expect(screen.queryByTestId("client-import-entry")).not.toBeInTheDocument();
  });
});

describe("strona /dashboard/clients/import", () => {
  it("flaga wyłączona: komunikat zamiast ekranu, bez zapytania o umowę", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);
    expect(screen.getByTestId("client-import-disabled")).toBeInTheDocument();
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("recepcja: brak uprawnień, bez ekranu i bez zapytania", () => {
    flag.enabled = true;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderAs("receptionist", <ClientImportPage />);
    expect(screen.getByText("Brak uprawnień do tej sekcji")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("flaga włączona, 200 z kluczy: właścicielka widzi kafelki", async () => {
    flag.enabled = true;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);
    expect(await screen.findByTestId("import-source-sheet")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/clients/import/keys", expect.objectContaining({ cache: "no-store" }));
  });

  it("flaga włączona, 403 DPA_REQUIRED: „Napisz do nas” zamiast kafelków", async () => {
    flag.enabled = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: false, code: "DPA_REQUIRED" }), { status: 403 }))
    );
    renderAs("owner", <ClientImportPage />);
    expect(await screen.findByTestId("import-dpa-required")).toBeInTheDocument();
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
  });

  it("flaga włączona, inny błąd (np. 403 SALON_READ_ONLY, 404, sieć): bez kafelków, z ponowieniem", async () => {
    flag.enabled = true;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: "SALON_READ_ONLY" }), { status: 403 }))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);
    expect(await screen.findByTestId("import-dpa-error")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    expect(await screen.findByTestId("import-dpa-error")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    expect(await screen.findByTestId("import-source-sheet")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
