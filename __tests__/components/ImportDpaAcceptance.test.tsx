import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportDpaAcceptance } from "@/app/dashboard/clients/import/_components/ImportDpaAcceptance";
import { ClientImportFlagProvider } from "@/components/dashboard/client-import-flag-provider";
import { RoleProvider } from "@/components/dashboard/role-provider";
import {
  DPA_ACCEPT_ERROR_TEXT,
  DPA_CHANGED_TEXT,
  DPA_OWNER_ONLY_TEXT,
  DPA_REQUIRED_TEXT,
  DPA_VERSION_CHANGED_TEXT,
  dpaCheckboxLabel,
} from "@/lib/client-import/texts";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import type { SalonRole } from "@/lib/salon-context";

/**
 * Akceptacja umowy powierzenia na ekranie importu (#840/#841): właścicielka
 * zaznacza pole i klika „Zaakceptuj” → POST /api/legal/dpa-acceptance z bieżącą
 * wersją; po sukcesie ekran odświeża stan bramek i import się odblokowuje.
 */

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/clients/import" }));
vi.mock("@/hooks/use-subscription", () => ({ useSubscription: () => ({ readOnly: false, loading: false }) }));

const { default: ClientImportPage } = await import("@/app/dashboard/clients/import/page");

const CURRENT = LEGAL_DOCUMENTS.dpa.version!;
const DPA_URL = "/api/legal/dpa-acceptance";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderAs(role: SalonRole, props: { outdated?: boolean; onAccepted?: () => void } = {}) {
  const onAccepted = props.onAccepted ?? vi.fn();
  render(
    <RoleProvider role={role}>
      <ImportDpaAcceptance outdated={props.outdated ?? false} onAccepted={onAccepted} />
    </RoleProvider>
  );
  return { onAccepted };
}

const acceptButton = () => screen.getByRole("button", { name: "Zaakceptuj" });

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("ImportDpaAcceptance — właścicielka", () => {
  it("tekst bez kontaktu z pomocą, odnośnik do bieżącej wersji umowy i pole z wersją", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner");
    expect(screen.getByText(DPA_REQUIRED_TEXT)).toBeInTheDocument();
    expect(DPA_REQUIRED_TEXT).not.toMatch(/napisz do nas/i);
    expect(screen.queryByRole("link", { name: /Napisz do nas/ })).not.toBeInTheDocument();
    const link = screen.getByRole("link", { name: new RegExp(`wersja ${CURRENT}`) });
    expect(link).toHaveAttribute("href", LEGAL_DOCUMENTS.dpa.href);
    expect(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) })).not.toBeChecked();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("starsza wersja: tekst o zmianie umowy", () => {
    renderAs("owner", { outdated: true });
    expect(screen.getByText(DPA_CHANGED_TEXT)).toBeInTheDocument();
    expect(DPA_CHANGED_TEXT).not.toMatch(/napisz do nas/i);
  });

  it("pole wymagane: bez zaznaczenia przycisk nieaktywny i nic nie wysyła", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner");
    expect(acceptButton()).toBeDisabled();
    fireEvent.click(acceptButton());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sukces: POST z bieżącą wersją, potem odświeżenie stanu", async () => {
    const fetchMock = vi.fn(async () => json({ success: true, data: { accepted: true, version: CURRENT } }));
    vi.stubGlobal("fetch", fetchMock);
    const { onAccepted } = renderAs("owner");
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    expect(acceptButton()).toBeEnabled();
    fireEvent.click(acceptButton());

    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(DPA_URL);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ version: CURRENT });
  });

  it("409 inna wersja: komunikat, nowa wersja w polu, pole odznaczone, odświeżenie stanu", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({ success: false, code: "DPA_VERSION_MISMATCH", dpaVersion: "2099-01-01", dpaHref: "/dpa" }, 409)
      )
    );
    const { onAccepted } = renderAs("owner");
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    fireEvent.click(acceptButton());

    expect(await screen.findByText(DPA_VERSION_CHANGED_TEXT)).toBeInTheDocument();
    const box = screen.getByRole("checkbox", { name: dpaCheckboxLabel("2099-01-01") });
    expect(box).not.toBeChecked();
    expect(acceptButton()).toBeDisabled();
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it("500: komunikat o błędzie, bez odświeżenia, można ponowić", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ success: false, error: "x" }, 500)));
    const { onAccepted } = renderAs("owner");
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    fireEvent.click(acceptButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(DPA_ACCEPT_ERROR_TEXT);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(acceptButton()).toBeEnabled();
  });

  it("403 SALON_READ_ONLY: odświeżenie stanu bramek, bez komunikatu o błędzie", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ success: false, code: "SALON_READ_ONLY", error: "x" }, 403))
    );
    const { onAccepted } = renderAs("owner");
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    fireEvent.click(acceptButton());

    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(DPA_VERSION_CHANGED_TEXT)).not.toBeInTheDocument();
  });

  it("409 DPA_NOT_PUBLISHED: odświeżenie stanu bramek, bez komunikatu o błędzie", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ success: false, code: "DPA_NOT_PUBLISHED", error: "x" }, 409))
    );
    const { onAccepted } = renderAs("owner");
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    fireEvent.click(acceptButton());

    await waitFor(() => expect(onAccepted).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("503 (blokada): komunikat o błędzie, bez odświeżenia, można ponowić", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ success: false, code: "LOCK_BUSY", error: "x" }, 503)));
    const { onAccepted } = renderAs("owner");
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    fireEvent.click(acceptButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(DPA_ACCEPT_ERROR_TEXT);
    expect(onAccepted).not.toHaveBeenCalled();
    expect(acceptButton()).toBeEnabled();
  });

  it("błąd sieci: komunikat o błędzie", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("offline"))));
    renderAs("owner");
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    fireEvent.click(acceptButton());
    expect(await screen.findByRole("alert")).toHaveTextContent(DPA_ACCEPT_ERROR_TEXT);
  });
});

describe("ImportDpaAcceptance — nie właścicielka", () => {
  it.each(["employee", "receptionist"] as const)("%s: tekst o właścicielce, bez pola i przycisku", (role) => {
    renderAs(role);
    expect(screen.getByText(DPA_OWNER_ONLY_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Zaakceptuj" })).not.toBeInTheDocument();
  });
});

describe("strona importu — akceptacja odblokowuje import", () => {
  it("403 DPA_REQUIRED → akceptacja → klucze 200 → kafelki", async () => {
    let keysCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === "/api/clients/imports") return json({ success: true, data: [] });
      if (url === DPA_URL) return json({ success: true, data: { accepted: true, version: CURRENT } });
      if (url === "/api/clients/import/keys") {
        keysCalls += 1;
        return keysCalls === 1
          ? json({ success: false, code: "DPA_REQUIRED", dpaState: "missing" }, 403)
          : json({ success: true, data: { phones: [], emails: [] } });
      }
      throw new Error(`nieoczekiwany adres: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <RoleProvider role="owner">
        <ClientImportFlagProvider enabled>
          <ClientImportPage />
        </ClientImportFlagProvider>
      </RoleProvider>
    );

    expect(await screen.findByTestId("import-dpa-required")).toBeInTheDocument();
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: dpaCheckboxLabel(CURRENT) }));
    fireEvent.click(acceptButton());

    expect(await screen.findByTestId("import-source-sheet")).toBeInTheDocument();
    expect(screen.queryByTestId("import-dpa-required")).not.toBeInTheDocument();
    expect(keysCalls).toBe(2);
  });
});
