/**
 * Ustawienia → Dane salonu: informacja o danych klientów przygotowana przez MyHelper.
 * Podgląd, przycisk akceptacji ze zdaniem o odpowiedzialności salonu, wycofanie
 * z ostrzeżeniem o linkach w e-mailach z bonem, braki z linkami do pól; salon demo
 * i tylko do odczytu bez przycisków. Dane fikcyjne.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  HOSTED_ACCEPT_LABEL,
  HOSTED_LINK_WARNING,
  HOSTED_READ_ONLY_STATUS,
  HOSTED_RESPONSIBILITY_TEXT,
  HOSTED_WITHDRAW_CONFIRM_LABEL,
  HOSTED_WITHDRAW_LABEL,
  HostedSalonNoticeCard,
} from "@/components/settings/hosted-salon-notice-card";
import { mutationFetch } from "@/lib/api-client";
import type { SalonNotice } from "@/lib/legal/salon-notice";
import type { HostedSalonNoticePanel } from "@/lib/legal/salon-notice/panel";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));

const PREVIEW: SalonNotice = {
  templateId: "klauzula-salonu.v1",
  title: "Informacja o przetwarzaniu danych klientów Studio Ania",
  intro: ["Administratorem Twoich danych jest Anna Kowalska Studio Ania."],
  sections: [
    { heading: "Cele", blocks: [{ kind: "list", items: ["obsługa rezerwacji"] }] },
    {
      heading: "Odbiorcy",
      blocks: [{ kind: "table", columns: ["Kto", "Po co"], rows: [["Hosting", "serwery"]] }],
    },
  ],
  footer: ["Stronę udostępnia MyHelper na polecenie salonu."],
};

const NOT_ACCEPTED: HostedSalonNoticePanel = {
  accepted: false,
  templateId: null,
  acceptedAt: null,
  publishable: false,
  missing: [],
  currentTemplateId: "klauzula-salonu.v1",
  preview: PREVIEW,
  lock: null,
};

const ACCEPTED: HostedSalonNoticePanel = {
  ...NOT_ACCEPTED,
  accepted: true,
  templateId: "klauzula-salonu.v1",
  acceptedAt: "2026-12-05T10:00:00.000Z",
  publishable: true,
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response;
}

/** GET po zmianie zwraca podany stan. */
function stubReload(next: HostedSalonNoticePanel) {
  const fetchMock = vi.fn(async () =>
    jsonResponse({ success: true, data: { privacyNoticeUrl: null, hosted: next } })
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("HostedSalonNoticeCard", () => {
  it("bez akceptacji: podgląd, zdanie o odpowiedzialności i przycisk obok podglądu", () => {
    render(<HostedSalonNoticeCard initial={NOT_ACCEPTED} ownNoticeActive={false} />);
    const preview = screen.getByRole("region", { name: "Podgląd informacji o danych klientów" });
    expect(preview.textContent).toContain("Anna Kowalska Studio Ania");
    expect(preview.textContent).toContain("Hosting");
    expect(screen.getByText(HOSTED_RESPONSIBILITY_TEXT)).toBeTruthy();
    expect(screen.getByText(/Administratorem danych klientów jest Twój salon/)).toBeTruthy();
    const button = screen.getByRole("button", { name: HOSTED_ACCEPT_LABEL }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(screen.queryByRole("button", { name: HOSTED_WITHDRAW_LABEL })).toBeNull();
  });

  it("akceptacja: POST z bieżącą wersją wzoru, potem stan od nowa", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse({
        success: true,
        data: { accepted: true, templateId: "klauzula-salonu.v1", acceptedAt: ACCEPTED.acceptedAt },
      })
    );
    const fetchMock = stubReload(ACCEPTED);
    render(<HostedSalonNoticeCard initial={NOT_ACCEPTED} ownNoticeActive={false} />);
    await userEvent.setup().click(screen.getByRole("button", { name: HOSTED_ACCEPT_LABEL }));

    expect(mutationFetch).toHaveBeenCalledWith(
      "/api/salon/hosted-notice",
      expect.objectContaining({ method: "POST" })
    );
    const init = vi.mocked(mutationFetch).mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(init.body as string)).toEqual({ templateId: "klauzula-salonu.v1" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: HOSTED_WITHDRAW_LABEL })).toBeTruthy()
    );
    expect(fetchMock).toHaveBeenCalledWith("/api/salon/privacy-notice");
    expect(screen.getByTestId("hosted-salon-notice-status").textContent).toContain("05.12.2026");
    expect(toast.success).toHaveBeenCalled();
  });

  it("akceptacja odrzucona 409 z brakami: lista braków z odpowiedzi", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse(
        {
          success: false,
          code: "SALON_NOTICE_DATA_MISSING",
          error: "Uzupełnij dane salonu",
          missing: ["email"],
        },
        409
      )
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ success: false }, 500))
    );
    render(<HostedSalonNoticeCard initial={NOT_ACCEPTED} ownNoticeActive={false} />);
    await userEvent.setup().click(screen.getByRole("button", { name: HOSTED_ACCEPT_LABEL }));
    await waitFor(() => expect(screen.getByTestId("hosted-salon-notice-missing")).toBeTruthy());
    expect(screen.getByRole("link", { name: "Email kontaktowy" }).getAttribute("href")).toBe(
      "#salon-email"
    );
    expect(toast.error).toHaveBeenCalledWith("Uzupełnij dane salonu");
  });

  it("braki: linki do pól formularza, przycisk akceptacji nieaktywny", () => {
    render(
      <HostedSalonNoticeCard
        initial={{
          ...NOT_ACCEPTED,
          preview: null,
          missing: ["legalName", "salonName", "email", "operator"],
        }}
        ownNoticeActive={false}
      />
    );
    const hrefs = screen.getByTestId("hosted-salon-notice-missing").querySelectorAll("a");
    expect([...hrefs].map((a) => a.getAttribute("href"))).toEqual([
      "#salon-legal-name",
      "#salon-name",
      "#salon-email",
      "#salon-email",
    ]);
    expect(
      (screen.getByRole("button", { name: HOSTED_ACCEPT_LABEL }) as HTMLButtonElement).disabled
    ).toBe(true);
  });

  it("zaakceptowana, dane zniknęły: komunikat o braku publikacji i lista braków", () => {
    render(
      <HostedSalonNoticeCard
        initial={{ ...ACCEPTED, publishable: false, preview: null, missing: ["legalName"] }}
        ownNoticeActive={false}
      />
    );
    expect(screen.getByTestId("hosted-salon-notice-status").textContent).toContain(
      "nie jest publikowana"
    );
    expect(
      screen.getByRole("link", { name: "Pełna nazwa firmy (jak w CEIDG albo KRS)" })
    ).toBeTruthy();
  });

  it("wycofanie: ostrzeżenie o linku w e-mailu z bonem, potwierdzenie, DELETE i stan od nowa", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse({ success: true, data: { accepted: false } })
    );
    stubReload(NOT_ACCEPTED);
    render(<HostedSalonNoticeCard initial={ACCEPTED} ownNoticeActive={false} />);
    expect(screen.getByText(HOSTED_LINK_WARNING)).toBeTruthy();
    expect(HOSTED_LINK_WARNING).toMatch(
      /link do niej w wysłanych już e-mailach z bonem przestaje się otwierać/
    );
    expect(HOSTED_LINK_WARNING).toMatch(/wygaśnięciu dostępu/);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: HOSTED_WITHDRAW_LABEL }));
    expect(mutationFetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: HOSTED_WITHDRAW_CONFIRM_LABEL }));

    expect(mutationFetch).toHaveBeenCalledWith("/api/salon/hosted-notice", { method: "DELETE" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: HOSTED_ACCEPT_LABEL })).toBeTruthy()
    );
  });

  it("wycofanie: Anuluj nie wysyła DELETE", async () => {
    render(<HostedSalonNoticeCard initial={ACCEPTED} ownNoticeActive={false} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: HOSTED_WITHDRAW_LABEL }));
    await user.click(screen.getByRole("button", { name: "Anuluj" }));
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: HOSTED_WITHDRAW_LABEL })).toBeTruthy();
  });

  it("wycofanie nieudane (403): komunikat serwera", async () => {
    vi.mocked(mutationFetch).mockResolvedValue(
      jsonResponse(
        { success: false, code: "SALON_READ_ONLY", error: "Salon tylko do odczytu" },
        403
      )
    );
    stubReload(ACCEPTED);
    render(<HostedSalonNoticeCard initial={ACCEPTED} ownNoticeActive={false} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: HOSTED_WITHDRAW_LABEL }));
    await user.click(screen.getByRole("button", { name: HOSTED_WITHDRAW_CONFIRM_LABEL }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Salon tylko do odczytu"));
  });

  it.each([
    ["demo", /salonie demonstracyjnym/],
    ["read_only", /trybie tylko do odczytu/],
  ] as const)("salon %s: bez przycisku akceptacji", (lock, text) => {
    render(<HostedSalonNoticeCard initial={{ ...NOT_ACCEPTED, lock }} ownNoticeActive={false} />);
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByRole("button", { name: HOSTED_ACCEPT_LABEL })).toBeNull();
    expect(screen.queryByText(HOSTED_RESPONSIBILITY_TEXT)).toBeNull();
  });

  it("salon tylko do odczytu z akceptacją: bez przycisku wycofania, ostrzeżenie zostaje", () => {
    render(
      <HostedSalonNoticeCard initial={{ ...ACCEPTED, lock: "read_only" }} ownNoticeActive={false} />
    );
    expect(screen.queryByRole("button", { name: HOSTED_WITHDRAW_LABEL })).toBeNull();
    expect(screen.getByText(HOSTED_LINK_WARNING)).toBeTruthy();
  });

  it("salon tylko do odczytu z akceptacją: status mówi, że strona jest wyłączona, nie „Używasz…”", () => {
    render(
      <HostedSalonNoticeCard initial={{ ...ACCEPTED, lock: "read_only" }} ownNoticeActive={false} />
    );
    const status = screen.getByTestId("hosted-salon-notice-status").textContent;
    expect(status).toBe(HOSTED_READ_ONLY_STATUS);
    expect(status).toContain("Klienci jej teraz nie widzą");
    expect(status).not.toContain("Używasz informacji");
  });

  it("salon tylko do odczytu z akceptacją i brakami: status blokady, lista braków zostaje", () => {
    render(
      <HostedSalonNoticeCard
        initial={{
          ...ACCEPTED,
          publishable: false,
          preview: null,
          missing: ["email"],
          lock: "read_only",
        }}
        ownNoticeActive={false}
      />
    );
    expect(screen.getByTestId("hosted-salon-notice-status").textContent).toBe(
      HOSTED_READ_ONLY_STATUS
    );
    expect(screen.getByTestId("hosted-salon-notice-missing")).toBeTruthy();
  });

  it("pełny dostęp z akceptacją: status „Używasz…” bez zdania o blokadzie", () => {
    render(<HostedSalonNoticeCard initial={ACCEPTED} ownNoticeActive={false} />);
    const status = screen.getByTestId("hosted-salon-notice-status").textContent;
    expect(status).toContain("Używasz informacji przygotowanej przez MyHelper");
    expect(screen.queryByText(HOSTED_READ_ONLY_STATUS)).toBeNull();
  });

  it.each([
    ["bez akceptacji", NOT_ACCEPTED],
    ["z akceptacją", ACCEPTED],
  ] as const)("salon demo %s: bez przycisków, bez listy braków i bez podglądu", (_label, base) => {
    render(
      <HostedSalonNoticeCard
        initial={{ ...base, preview: null, missing: ["legalName", "email"], lock: "demo" }}
        ownNoticeActive={false}
      />
    );
    expect(screen.getByText(/salonie demonstracyjnym/)).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.queryByTestId("hosted-salon-notice-missing")).toBeNull();
    expect(
      screen.queryByRole("region", { name: "Podgląd informacji o danych klientów" })
    ).toBeNull();
    expect(screen.queryByText(HOSTED_RESPONSIBILITY_TEXT)).toBeNull();
  });

  it("HTML w danych salonu w podglądzie wyświetla się jako tekst, nie jako element", () => {
    const payload = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const hostile: SalonNotice = {
      ...PREVIEW,
      title: `Informacja ${payload}`,
      intro: [`Administratorem jest ${payload}`],
      sections: [
        { heading: `Cele ${payload}`, blocks: [{ kind: "paragraph", text: payload }] },
        { heading: "Lista", blocks: [{ kind: "list", items: [payload] }] },
        {
          heading: "Tabela",
          blocks: [{ kind: "table", columns: [payload, "Po co"], rows: [[payload, "serwery"]] }],
        },
      ],
      footer: [payload],
    };
    const { container } = render(
      <HostedSalonNoticeCard initial={{ ...NOT_ACCEPTED, preview: hostile }} ownNoticeActive={false} />
    );
    const preview = screen.getByRole("region", { name: "Podgląd informacji o danych klientów" });
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(preview.querySelectorAll("[onerror]")).toHaveLength(0);
    expect(preview.textContent!.split(payload).length - 1).toBe(8);
  });

  it("własny adres przy akceptacji: informacja, że klienci widzą własny adres", () => {
    render(<HostedSalonNoticeCard initial={ACCEPTED} ownNoticeActive />);
    expect(screen.getByText(/klienci widzą ten adres/)).toBeTruthy();
  });

  it("refreshKey: zmiana czyta stan od nowa", async () => {
    const fetchMock = stubReload({ ...NOT_ACCEPTED, missing: ["email"] });
    const { rerender } = render(
      <HostedSalonNoticeCard initial={NOT_ACCEPTED} ownNoticeActive={false} refreshKey={0} />
    );
    expect(fetchMock).not.toHaveBeenCalled();
    rerender(
      <HostedSalonNoticeCard initial={NOT_ACCEPTED} ownNoticeActive={false} refreshKey={1} />
    );
    await waitFor(() => expect(screen.getByTestId("hosted-salon-notice-missing")).toBeTruthy());
  });
});
