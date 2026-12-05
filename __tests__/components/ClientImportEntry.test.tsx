import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientImportFlagProvider } from "@/components/dashboard/client-import-flag-provider";
import { RoleProvider } from "@/components/dashboard/role-provider";
import type { SalonRole } from "@/lib/salon-context";

/**
 * Wejście do importu klientek (PR-6): tylko właścicielka i tylko przy
 * włączonej fladze importu. Flagę liczy serwer (`isClientImportEnabled()`
 * z `src/lib/server/client-import-flag.ts`, testy w
 * `__tests__/lib/client-import-flag.test.ts`) i podaje ją przez
 * `ClientImportFlagProvider` — tu sterujemy wartością providera.
 */
const flag = { enabled: false };

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard/clients/import" }));
// Sekcja zaproszeń czyta tryb tylko do odczytu; plan z serwera nie jest tu tematem.
vi.mock("@/hooks/use-subscription", () => ({ useSubscription: () => ({ readOnly: false, loading: false }) }));

const { ClientImportEntry } = await import("@/app/dashboard/clients/_components/ClientImportEntry");
const { default: ClientImportPage } = await import("@/app/dashboard/clients/import/page");

function renderAs(role: SalonRole, ui: React.ReactNode) {
  return render(
    <RoleProvider role={role}>
      <ClientImportFlagProvider enabled={flag.enabled}>{ui}</ClientImportFlagProvider>
    </RoleProvider>
  );
}

beforeEach(() => {
  flag.enabled = false;
  vi.unstubAllGlobals();
  // Adres publiczny ze zmiennej (PR-8c): bez niego sekcja zaproszeń nie pokazuje kodu QR.
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("flaga importu w interfejsie", () => {
  it("bez providera flaga jest wyłączona: brak przycisku i komunikat na stronie", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(
      <RoleProvider role="owner">
        <ClientImportEntry />
        <ClientImportPage />
      </RoleProvider>
    );
    expect(screen.queryByTestId("client-import-entry")).not.toBeInTheDocument();
    expect(screen.getByTestId("client-import-disabled")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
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

  /** Fetch po adresie: klucze (kolejne odpowiedzi z listy) i historia importów (pusta). */
  function routeFetch(keys: (() => Promise<Response>)[]) {
    let i = 0;
    return vi.fn(async (url: string) => {
      if (url === "/api/clients/imports") return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      if (url !== "/api/clients/import/keys") throw new Error(`nieoczekiwany adres: ${url}`);
      const next = keys[Math.min(i, keys.length - 1)]!;
      i += 1;
      return next();
    });
  }
  const keysOk = () =>
    Promise.resolve(new Response(JSON.stringify({ success: true, data: { phones: [], emails: [] } }), { status: 200 }));

  it("flaga włączona, 200 z kluczy: właścicielka widzi kafelki i historię importów", async () => {
    flag.enabled = true;
    const fetchMock = routeFetch([keysOk]);
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);
    expect(await screen.findByTestId("import-source-sheet")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("/api/clients/import/keys", expect.objectContaining({ cache: "no-store" }));
    expect(await screen.findByText("Nie ma jeszcze żadnego importu.")).toBeInTheDocument();
  });

  it("flaga włączona, 403 DPA_REQUIRED: „Napisz do nas” zamiast kafelków, historia zostaje", async () => {
    flag.enabled = true;
    vi.stubGlobal(
      "fetch",
      routeFetch([
        async () => new Response(JSON.stringify({ success: false, code: "DPA_REQUIRED" }), { status: 403 }),
      ])
    );
    renderAs("owner", <ClientImportPage />);
    expect(await screen.findByTestId("import-dpa-required")).toBeInTheDocument();
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
    expect(screen.getByTestId("import-history")).toBeInTheDocument();
  });

  it("flaga włączona, 403 SALON_READ_ONLY: wyjaśnienie trybu tylko do odczytu, nie błąd sieci", async () => {
    flag.enabled = true;
    vi.stubGlobal(
      "fetch",
      routeFetch([async () => new Response(JSON.stringify({ code: "SALON_READ_ONLY" }), { status: 403 })])
    );
    renderAs("owner", <ClientImportPage />);
    expect(await screen.findByTestId("import-read-only")).toBeInTheDocument();
    expect(screen.queryByTestId("import-dpa-error")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
  });

  it("flaga włączona, inny błąd (404, sieć, 200 bez kluczy): bez kafelków, z ponowieniem", async () => {
    flag.enabled = true;
    const fetchMock = routeFetch([
      async () => new Response("{}", { status: 404 }),
      () => Promise.reject(new Error("offline")),
      async () => new Response("{}", { status: 200 }),
      keysOk,
    ]);
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      expect(await screen.findByTestId("import-dpa-error")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    }
    expect(await screen.findByTestId("import-source-sheet")).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/clients/import/keys")).toHaveLength(4);
  });
});

describe("cofnięcie z Historii importów a klucze kartoteki", () => {
  it("po cofnięciu paczki idzie drugie GET …/keys, a wiersz z „Duplikatów” trafia do „Gotowe”", async () => {
    flag.enabled = true;
    const item = {
      id: "imp-1",
      createdAt: "2026-12-01T10:00:00.000Z",
      source: "csv",
      rowsTotal: 1,
      added: 1,
      duplicates: 0,
      rejected: 0,
      revertedAt: null,
      reverted: null,
      revertableUntil: "2026-12-08T10:00:00.000Z",
      canRevert: true,
    };
    const calls: string[] = [];
    let reverted = false;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/clients/import/keys") {
        const phones = reverted ? [] : ["+48600700800"];
        return new Response(JSON.stringify({ success: true, data: { phones, emails: [] } }), { status: 200 });
      }
      if (url === "/api/clients/imports") {
        const data = reverted ? [{ ...item, canRevert: false, revertedAt: "2026-12-04T10:00:00.000Z", reverted: 1 }] : [item];
        return new Response(JSON.stringify({ success: true, data }), { status: 200 });
      }
      if (url === "/api/clients/imports/imp-1" && method === "DELETE") {
        reverted = true;
        return new Response(JSON.stringify({ success: true, data: { reverted: 1, kept: 0 } }), { status: 200 });
      }
      throw new Error(`nieoczekiwany adres: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);

    // Plik z numerem X: przed cofnięciem to „Duplikaty”.
    fireEvent.click(await screen.findByTestId("import-source-paste"));
    fireEvent.change(await screen.findByTestId("import-paste-input"), {
      target: { value: "Imię\tNazwisko\tTelefon\nAnna\tKowalska\t600 700 800" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(screen.getByTestId("import-preview-count-ready")).toHaveTextContent("0");
    expect(screen.getByTestId("import-preview-count-duplicate")).toHaveTextContent("1");
    expect(calls.filter((c) => c === "GET /api/clients/import/keys")).toHaveLength(1);

    // Cofnięcie paczki w historii.
    fireEvent.click(await screen.findByTestId("import-revert-imp-1"));
    fireEvent.click(screen.getByTestId("import-revert-confirm-imp-1"));

    await waitFor(() => expect(screen.getByTestId("import-preview-count-ready")).toHaveTextContent("1"));
    expect(screen.getByTestId("import-preview-count-duplicate")).toHaveTextContent("0");
    const keysCalls = calls.filter((c) => c === "GET /api/clients/import/keys");
    expect(keysCalls).toHaveLength(2);
    expect(calls.indexOf("DELETE /api/clients/imports/imp-1")).toBeGreaterThan(-1);
    expect(calls.lastIndexOf("GET /api/clients/import/keys")).toBeGreaterThan(calls.indexOf("DELETE /api/clients/imports/imp-1"));
  });
});

describe("odświeżenie kluczy po cofnięciu przy otwartym podglądzie (recenzja #693, Leo N-6)", () => {
  it("do odpowiedzi zostają stare klucze; błąd GET …/keys daje błąd z ponowieniem, nie pustą kartotekę", async () => {
    flag.enabled = true;
    const item = {
      id: "imp-1",
      createdAt: "2026-12-01T10:00:00.000Z",
      source: "csv",
      rowsTotal: 1,
      added: 1,
      duplicates: 0,
      rejected: 0,
      revertedAt: null,
      reverted: null,
      revertableUntil: "2026-12-08T10:00:00.000Z",
      canRevert: true,
    };
    const keysReply = (phones: string[]) =>
      new Response(JSON.stringify({ success: true, data: { phones, emails: [] } }), { status: 200 });
    let releaseSecondKeys: (r: Response) => void = () => undefined;
    let keysCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/clients/import/keys") {
        keysCalls += 1;
        if (keysCalls === 1) return keysReply(["+48600700800"]);
        if (keysCalls === 2) return new Promise<Response>((resolve) => (releaseSecondKeys = resolve));
        return keysReply([]);
      }
      if (url === "/api/clients/imports") {
        return new Response(JSON.stringify({ success: true, data: [item] }), { status: 200 });
      }
      if (url === "/api/clients/imports/imp-1" && method === "DELETE") {
        return new Response(JSON.stringify({ success: true, data: { reverted: 1, kept: 0 } }), { status: 200 });
      }
      throw new Error(`nieoczekiwany adres: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);

    fireEvent.click(await screen.findByTestId("import-source-paste"));
    fireEvent.change(await screen.findByTestId("import-paste-input"), {
      target: { value: "Imię\tNazwisko\tTelefon\nAnna\tKowalska\t600 700 800" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(screen.getByTestId("import-preview-count-duplicate")).toHaveTextContent("1");

    fireEvent.click(await screen.findByTestId("import-revert-imp-1"));
    fireEvent.click(screen.getByTestId("import-revert-confirm-imp-1"));
    await waitFor(() => expect(keysCalls).toBe(2));

    // Odpowiedź jeszcze nie przyszła: podgląd liczy ze starych kluczy, nie z pustej kartoteki.
    expect(screen.getByTestId("import-preview-count-duplicate")).toHaveTextContent("1");
    expect(screen.getByTestId("import-preview-count-ready")).toHaveTextContent("0");

    releaseSecondKeys(new Response(JSON.stringify({ success: false }), { status: 500 }));
    expect(await screen.findByTestId("import-preview-keys-error")).toBeInTheDocument();
    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    await waitFor(() => expect(screen.getByTestId("import-preview-count-ready")).toHaveTextContent("1"));
    expect(screen.getByTestId("import-preview-count-duplicate")).toHaveTextContent("0");
    expect(keysCalls).toBe(3);
  });
});

describe("strona /dashboard/clients/import — zaproszenia i wizytówka (P8-11)", () => {
  const SALON_MINE = "/api/salons/mine";
  const IMPORT_ID = "9a9a9a9a-1b1b-4c2c-8d3d-4e4e4e4e4e4e";

  /** Fetch po adresie: klucze (pusta kartoteka), historia (pusta), zapis z podanym wynikiem, salon ze slugiem. */
  function pageFetch(result: { added: number; duplicates: number }) {
    return vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (url === "/api/clients/import/keys") {
        return new Response(JSON.stringify({ success: true, data: { phones: [], emails: [] } }), { status: 200 });
      }
      if (url === "/api/clients/imports") return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
      if (url === "/api/clients/import" && method === "POST") {
        const data = {
          importId: IMPORT_ID,
          ...result,
          duplicateByName: 0,
          rejected: 0,
          notesSkipped: 0,
          rejectedRows: [],
          replayed: false,
          revertedAt: null,
        };
        return new Response(JSON.stringify({ success: true, data }), { status: 200 });
      }
      if (url === SALON_MINE) {
        return new Response(JSON.stringify({ success: true, salon: { id: "salon-1", slug: "salon-anna" } }), { status: 200 });
      }
      throw new Error(`nieoczekiwany adres: ${method} ${url}`);
    });
  }

  const salonCalls = (fetchMock: ReturnType<typeof vi.fn>) => fetchMock.mock.calls.filter(([url]) => url === SALON_MINE);

  function openLater(): HTMLDetailsElement {
    const details = screen.getByTestId("import-invite-later") as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    return details;
  }

  async function importTwoRows() {
    fireEvent.click(await screen.findByTestId("import-source-paste"));
    fireEvent.change(await screen.findByTestId("import-paste-input"), {
      target: { value: "Imię\tNazwisko\tTelefon\nAnna\tKowalska\t600 700 800\nEwa\tNowak\t601 700 800" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    fireEvent.click(screen.getByTestId("import-preview-continue"));
    await screen.findByTestId("import-confirm");
    fireEvent.click(screen.getByTestId("import-statement-clients"));
    fireEvent.click(screen.getByTestId("import-submit"));
    await screen.findByTestId("import-result");
  }

  it("(a) krok 1: zwinięta sekcja pod historią, zamknięta nie pyta o salon; po otwarciu jeden kod QR", async () => {
    flag.enabled = true;
    const fetchMock = pageFetch({ added: 2, duplicates: 0 });
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);
    await screen.findByTestId("import-source-sheet");
    const details = screen.getByTestId("import-invite-later");
    expect(details.tagName).toBe("DETAILS");
    expect(details).not.toHaveAttribute("open");
    const history = screen.getByTestId("import-history");
    expect(history.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const summary = details.querySelector("summary")!;
    expect(summary).toHaveTextContent("Zaproszenia i wizytówka");
    expect(summary).toHaveClass("min-h-11");
    expect(screen.queryByTestId("import-invite")).not.toBeInTheDocument();
    expect(salonCalls(fetchMock)).toHaveLength(0);

    openLater();
    expect(await screen.findAllByTestId("booking-link-qr")).toHaveLength(1);
    expect(salonCalls(fetchMock)).toHaveLength(1);
  });

  it("(b) wynik z dodanymi: bez sekcji na stronie, dokładnie jeden kod QR; po „Przenieś kolejną listę” sekcja wraca", async () => {
    flag.enabled = true;
    vi.stubGlobal("fetch", pageFetch({ added: 2, duplicates: 0 }));
    renderAs("owner", <ClientImportPage />);
    await importTwoRows();
    expect(await screen.findAllByTestId("booking-link-qr")).toHaveLength(1);
    expect(screen.queryByTestId("import-invite-later")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("import-invite")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Przenieś kolejną listę" }));
    expect(await screen.findByTestId("import-invite-later")).toBeInTheDocument();
    expect(screen.queryByTestId("booking-link-qr")).not.toBeInTheDocument();
  });

  it("(c) wynik z zerem dodanych: sekcja na stronie widoczna, po otwarciu dokładnie jeden kod QR", async () => {
    flag.enabled = true;
    vi.stubGlobal("fetch", pageFetch({ added: 0, duplicates: 2 }));
    renderAs("owner", <ClientImportPage />);
    await importTwoRows();
    expect(screen.getByTestId("import-result-added")).toHaveTextContent("Nie dodaliśmy żadnej klientki");
    expect(screen.queryByTestId("import-invite")).not.toBeInTheDocument();
    expect(screen.getByTestId("import-invite-later")).toBeInTheDocument();
    expect(screen.getByText("Zaproszenia i wizytówka")).toBeInTheDocument();
    openLater();
    expect(await screen.findAllByTestId("booking-link-qr")).toHaveLength(1);
    expect(screen.getAllByTestId("import-invite")).toHaveLength(1);
  });

  it("nagłówek sekcji: h2 w <summary>, bloki zaproszeń pod nim (h3), nie pod „Historią importów”", async () => {
    flag.enabled = true;
    vi.stubGlobal("fetch", pageFetch({ added: 2, duplicates: 0 }));
    renderAs("owner", <ClientImportPage />);
    await screen.findByTestId("import-source-sheet");
    const details = screen.getByTestId("import-invite-later");
    const heading = within(details.querySelector("summary")!).getByRole("heading", {
      level: 2,
      name: "Zaproszenia i wizytówka",
    });
    expect(heading).toBeInTheDocument();

    openLater();
    await screen.findByTestId("booking-link-qr");
    // Najbliższy poprzedzający nagłówek h2 każdego bloku h3 to nagłówek sekcji.
    const blockHeadings = within(details).getAllByRole("heading", { level: 3 });
    expect(blockHeadings.length).toBeGreaterThan(0);
    const h2s = screen.getAllByRole("heading", { level: 2 });
    for (const block of blockHeadings) {
      const preceding = h2s.filter((h2) => h2.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING);
      expect(preceding.at(-1)).toBe(heading);
    }
  });

  describe("wejście z kafelka „Przeprowadzka” (#zaproszenia)", () => {
    afterEach(() => {
      window.history.replaceState(null, "", "/dashboard/clients/import");
    });

    it("z kotwicą #zaproszenia: sekcja otwarta od razu, z kitem i jednym kodem QR", async () => {
      window.history.replaceState(null, "", "/dashboard/clients/import#zaproszenia");
      flag.enabled = true;
      const fetchMock = pageFetch({ added: 2, duplicates: 0 });
      vi.stubGlobal("fetch", fetchMock);
      renderAs("owner", <ClientImportPage />);
      const details = (await screen.findByTestId("import-invite-later")) as HTMLDetailsElement;
      expect(details.id).toBe("zaproszenia");
      await waitFor(() => expect(details).toHaveAttribute("open"));
      expect(await screen.findAllByTestId("booking-link-qr")).toHaveLength(1);
      expect(salonCalls(fetchMock)).toHaveLength(1);
    });

    it("bez kotwicy albo z inną kotwicą: sekcja zamknięta, bez zapytania o salon", async () => {
      window.history.replaceState(null, "", "/dashboard/clients/import#historia");
      flag.enabled = true;
      const fetchMock = pageFetch({ added: 2, duplicates: 0 });
      vi.stubGlobal("fetch", fetchMock);
      renderAs("owner", <ClientImportPage />);
      await screen.findByTestId("import-source-sheet");
      expect(screen.getByTestId("import-invite-later")).not.toHaveAttribute("open");
      expect(salonCalls(fetchMock)).toHaveLength(0);
    });
  });

  it("flaga wyłączona: ani zaproszeń, ani sekcji na stronie, bez zapytania o salon", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderAs("owner", <ClientImportPage />);
    expect(screen.getByTestId("client-import-disabled")).toBeInTheDocument();
    expect(screen.queryByTestId("import-invite-later")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-invite")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
