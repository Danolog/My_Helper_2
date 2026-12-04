/**
 * Zakładanie salonu z panelu (CreateSalonPrompt) a akceptacja regulaminu i DPA.
 *
 * Tu powstaje salon po potwierdzeniu e-maila i po logowaniu Google, więc to główne
 * miejsce akceptacji. Stan publikacji trafia do prawdziwej funkcji
 * `legalAcceptanceForm` jako parametr. Wartość domyślną komponentu ustawia test
 * (atrapa `legalAcceptanceForm` przekazuje jawną flagę do prawdziwej funkcji), więc
 * wynik nie zależy od wartości flagi w module. Poza tym atrapą jest `mutationFetch`.
 * Po renderze test wybiera kartę Basic (w sprzedaży są dwa plany).
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateSalonPrompt } from "@/components/dashboard/create-salon-prompt";
import { mutationFetch } from "@/lib/api-client";
import { BETA_INVITE_ONLY_CODE, BETA_INVITE_ONLY_MESSAGE } from "@/lib/beta-access";
import {
  LEGAL_ACCEPTANCE_REQUIRED_MESSAGE,
  LEGAL_DOCUMENTS,
  legalAcceptanceForm,
  type LegalAcceptanceForm,
  type LegalDocuments,
} from "@/lib/legal/documents";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const legal = vi.hoisted(() => ({ published: false }));

vi.mock("@/lib/legal/documents", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/legal/documents")>();
  const versioned: LegalDocuments = {
    ...actual.LEGAL_DOCUMENTS,
    privacy: { ...actual.LEGAL_DOCUMENTS.privacy, version: "2026-12-03" },
    terms: { ...actual.LEGAL_DOCUMENTS.terms, version: "2026-12-01" },
    dpa: { ...actual.LEGAL_DOCUMENTS.dpa, version: "2026-12-02" },
  };
  return {
    ...actual,
    legalAcceptanceForm: (
      published: boolean = legal.published,
      documents: LegalDocuments = versioned,
    ) => actual.legalAcceptanceForm(published, documents),
  };
});
vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(async () => ({ json: async () => ({ success: true }) })),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  // Panel bez planu z rejestracji w adresie: okno pokazuje wybór planu.
  useSearchParams: () => new URLSearchParams(),
}));

beforeEach(() => {
  legal.published = false;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const TERMS_V = "2026-12-01";
const DPA_V = "2026-12-02";
const PUBLISHED: LegalDocuments = {
  ...LEGAL_DOCUMENTS,
  privacy: { ...LEGAL_DOCUMENTS.privacy, version: "2026-12-03" },
  terms: { ...LEGAL_DOCUMENTS.terms, version: TERMS_V },
  dpa: { ...LEGAL_DOCUMENTS.dpa, version: DPA_V },
};

const CREATE_BUTTON = /Utwórz salon z/;
const TERMS_BOX = /Akceptuję regulamin/;
const DPA_BOX = /Akceptuję umowę powierzenia/;

function renderPrompt(legalForm?: LegalAcceptanceForm | null) {
  const onCreated = vi.fn();
  const extra = legalForm === undefined ? {} : { legalForm };
  render(
    <CreateSalonPrompt onCreated={onCreated} {...extra} />
  );
  // Nazwa salonu jest wymagana; ten plik sprawdza akceptację dokumentów.
  fireEvent.change(screen.getByLabelText("Nazwa salonu"), { target: { value: "Studio Anny" } });
  // Dwa plany w sprzedaży: bez wybranej karty przycisk tworzenia jest nieaktywny.
  fireEvent.click(screen.getByRole("button", { name: /^Basic/ }));
  return { onCreated };
}

function sentBody(): Record<string, unknown> {
  const options = vi.mocked(mutationFetch).mock.calls[0]?.[1];
  return JSON.parse(String(options?.body)) as Record<string, unknown>;
}

describe("flaga wyłączona (wartość domyślna komponentu)", () => {
  it("bez pól wyboru i bez odnośników; przycisk aktywny; żądanie bez pól akceptacji", async () => {
    const user = userEvent.setup();
    const { onCreated } = renderPrompt();

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    const create = screen.getByRole("button", { name: CREATE_BUTTON });
    expect(create).toBeEnabled();

    await user.click(create);

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    const body = sentBody();
    expect(body).not.toHaveProperty("termsVersion");
    expect(body).not.toHaveProperty("dpaVersion");
    expect(body).not.toHaveProperty("acceptanceSource");
  });
});

describe("flaga włączona", () => {
  const form = legalAcceptanceForm(true, PUBLISHED);

  it("dwa osobne pola z odnośnikami do /terms i /dpa", () => {
    renderPrompt(form);

    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "regulamin" })).toHaveAttribute("href", "/terms");
    expect(
      screen.getByRole("link", { name: "umowę powierzenia przetwarzania danych (DPA)" })
    ).toHaveAttribute("href", "/dpa");
  });

  it("przycisk zablokowany do zaznaczenia obu pól; jedno pole nie wystarcza", async () => {
    const user = userEvent.setup();
    renderPrompt(form);
    const create = screen.getByRole("button", { name: CREATE_BUTTON });

    expect(create).toBeDisabled();
    await user.click(screen.getByLabelText(TERMS_BOX));
    expect(create).toBeDisabled();
    await user.click(screen.getByLabelText(DPA_BOX));
    expect(create).toBeEnabled();
    await user.click(screen.getByLabelText(TERMS_BOX));
    expect(create).toBeDisabled();
    expect(mutationFetch).not.toHaveBeenCalled();
  });

  it("po zaznaczeniu obu: wersje z rejestru i acceptanceSource create_salon", async () => {
    const user = userEvent.setup();
    const { onCreated } = renderPrompt(form);

    await user.click(screen.getByLabelText(TERMS_BOX));
    await user.click(screen.getByLabelText(DPA_BOX));
    await user.click(screen.getByRole("button", { name: CREATE_BUTTON }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({
      termsVersion: TERMS_V,
      dpaVersion: DPA_V,
      acceptanceSource: "create_salon",
    });
  });

  it("400 LEGAL_ACCEPTANCE_REQUIRED: komunikat widoczny, salon nie zgłoszony jako założony", async () => {
    vi.mocked(mutationFetch).mockResolvedValueOnce({
      json: async () => ({ success: false, code: "LEGAL_ACCEPTANCE_REQUIRED", error: "x" }),
    } as unknown as Response);
    const user = userEvent.setup();
    const { onCreated } = renderPrompt(form);

    await user.click(screen.getByLabelText(TERMS_BOX));
    await user.click(screen.getByLabelText(DPA_BOX));
    await user.click(screen.getByRole("button", { name: CREATE_BUTTON }));

    expect(await screen.findByText(LEGAL_ACCEPTANCE_REQUIRED_MESSAGE)).toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
  });
});

describe("beta na zaproszenie", () => {
  it("403 BETA_INVITE_ONLY: komunikat z kontaktem widoczny, salon nie zgłoszony jako założony", async () => {
    vi.mocked(mutationFetch).mockResolvedValueOnce({
      json: async () => ({ success: false, code: BETA_INVITE_ONLY_CODE, error: "x" }),
    } as unknown as Response);
    const user = userEvent.setup();
    const { onCreated } = renderPrompt();

    await user.click(screen.getByRole("button", { name: CREATE_BUTTON }));

    expect(await screen.findByText(BETA_INVITE_ONLY_MESSAGE)).toBeInTheDocument();
    expect(BETA_INVITE_ONLY_MESSAGE).toContain(SUPPORT_CONTACT);
    expect(onCreated).not.toHaveBeenCalled();
  });
});
