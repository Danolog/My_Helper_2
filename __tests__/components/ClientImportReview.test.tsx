import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientImportFlow } from "@/app/dashboard/clients/import/_components/ClientImportFlow";
import { ImportHistory } from "@/app/dashboard/clients/import/_components/ImportHistory";
import { ImportPreviewStep, classifyDraft } from "@/app/dashboard/clients/import/_components/ImportPreviewStep";
import { ImportResultStep } from "@/app/dashboard/clients/import/_components/ImportResultStep";
import { buildExistingClientKeys } from "@/lib/client-import/normalize";
import {
  ALLERGIES_LATER_TEXT,
  CLIENTS_STATEMENT_TEXT,
  CONSENTS_NOT_TRANSFERRED_TEXT,
  IMPORT_STATEMENT_VERSION,
  NOTES_STATEMENT_TEXT,
  ALL_DUPLICATES_TEXT,
  HISTORY_REVERT_PARTIAL_TEXT,
  PREVIEW_EMPTY_GROUP_TEXT,
  NONE_SAVED_TEXT,
  REPLAYED_TEXT,
  REVERT_ERROR_TEXTS,
  SUBMIT_ERROR_TEXTS,
  revertConfirmText,
} from "@/lib/client-import/review-texts";
import { fetchImportKeys, type ImportResult } from "@/lib/client-import/submit";
import { IMPORT_READ_ONLY_TEXT } from "@/lib/client-import/texts";

/**
 * Import klientek, kroki 4–6 i historia (PR-7): podgląd w czterech grupach,
 * oświadczenia, zapis z `clientRequestId`, kody błędów po polu `code`,
 * powtórka, cofnięcie. Fetch podstawiony; czytniki i klasyfikacja prawdziwe.
 * Dane zmyślone, adresy tylko w domenie example.com.
 */

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function response({ status, body = null, headers = {} }: Reply): Response {
  const make = (): Response =>
    ({
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(headers),
      json: async () => body,
      clone: () => make(),
    }) as unknown as Response;
  return make();
}

const fetchMock = vi.fn();

/** Kolejne odpowiedzi; `Error` = błąd sieci. */
function queue(...replies: (Reply | Error)[]) {
  for (const r of replies) {
    if (r instanceof Error) fetchMock.mockRejectedValueOnce(r);
    else fetchMock.mockResolvedValueOnce(response(r));
  }
}

function postedBodies(): Record<string, unknown>[] {
  return fetchMock.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === "POST")
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
}

const IMPORT_ID = "9a9a9a9a-1b1b-4c2c-8d3d-4e4e4e4e4e4e";

function okResult(over: Partial<ImportResult> = {}): Reply {
  return {
    status: 200,
    body: {
      success: true,
      data: {
        importId: IMPORT_ID,
        added: 2,
        duplicates: 0,
        duplicateByName: 0,
        rejected: 0,
        notesSkipped: 0,
        rejectedRows: [],
        replayed: false,
        revertedAt: null,
        ...over,
      },
    },
  };
}

/**
 * Sekcja zaproszeń na kroku 6 sama pobiera `/api/salons/mine`: osobna atrapa,
 * żeby nie zjadała kolejki odpowiedzi przepływu.
 */
const SALON_MINE_URL = "/api/salons/mine";
const salonMineFetch = vi.fn();

vi.mock("@/hooks/use-subscription", () => ({ useSubscription: () => ({ readOnly: false, loading: false }) }));

beforeEach(() => {
  // Adres publiczny ze zmiennej (PR-8c): bez niego sekcja zaproszeń nie pokazuje linku ani kodu QR.
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
  fetchMock.mockReset();
  salonMineFetch.mockReset();
  salonMineFetch.mockResolvedValue(response({ status: 200, body: { success: true, salon: { id: "salon-1", slug: "salon-anna" } } }));
  vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) =>
    String(url) === SALON_MINE_URL ? salonMineFetch(url, init) : fetchMock(url, init)
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** Lista wklejona z nagłówkami (numeracja wierszy od 2). */
const PASTE = [
  "Imię\tNazwisko\tTelefon",
  "Anna\tKowalska\t600 700 800", // 2: Gotowe
  "Ewa\t\t601 700 800", // 3: Z uwagą (bez nazwiska)
  "Ola\tNowak\t600700800", // 4: duplikat w pliku (jak 2)
  "Iza\tLis\t602 700 800", // 5: już w kartotece
  "\tBrak\t603 700 800", // 6: Do poprawy — brak imienia
  "Kasia\tZła\t12345", // 7: Do poprawy — nieczytelny numer
].join("\n");

const KEYS = buildExistingClientKeys([{ phone: "602 700 800", email: "iza@example.com" }]);

const onImportChanged = vi.fn();

async function pasteToPreview(text = PASTE, mapNotesColumn: number | null = null) {
  onImportChanged.mockReset();
  render(
    <ClientImportFlow dpaStatus="accepted" existingKeys={KEYS} onRetryDpa={vi.fn()} onImportChanged={onImportChanged} />
  );
  fireEvent.click(screen.getByTestId("import-source-paste"));
  fireEvent.change(await screen.findByTestId("import-paste-input"), { target: { value: text } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
  fireEvent.click(screen.getByTestId("import-paste-submit"));
  await screen.findByTestId("import-step-mapping");
  if (mapNotesColumn !== null) {
    fireEvent.change(screen.getByTestId(`import-column-select-${mapNotesColumn}`), { target: { value: "notes" } });
  }
  fireEvent.click(screen.getByTestId("import-mapping-continue"));
  await screen.findByTestId("import-preview");
}

async function toConfirm() {
  await pasteToPreview();
  fireEvent.click(screen.getByTestId("import-preview-continue"));
  await screen.findByTestId("import-confirm");
  fireEvent.click(screen.getByTestId("import-statement-clients"));
}

const count = (g: string) => screen.getByTestId(`import-preview-count-${g}`).textContent;

describe("krok 4 — podgląd", () => {
  it("cztery liczby, lista grupy z numerem wiersza i powodem; do wysłania tylko Gotowe i Z uwagą", async () => {
    await pasteToPreview();
    expect([count("ready"), count("warning"), count("duplicate"), count("invalid")]).toEqual(["1", "1", "2", "2"]);
    expect(screen.getByTestId("import-preview-total")).toHaveTextContent("Wczytane wiersze: 6");
    expect(screen.getByTestId("import-preview-to-send")).toHaveTextContent("Do dodania: 2");
    expect(screen.getByTestId("import-preview-tab-ready")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("import-preview-row-2")).toHaveTextContent("Anna Kowalska");
    expect(screen.getByTestId("import-preview-row-2")).toHaveTextContent("Wiersz 2 · +48600700800");

    fireEvent.click(screen.getByTestId("import-preview-tab-warning"));
    expect(screen.getByTestId("import-preview-row-3")).toHaveTextContent("bez nazwiska");

    fireEvent.click(screen.getByTestId("import-preview-tab-duplicate"));
    // Grupa łączy dwa przypadki: nagłówek listy je rozbija (recenzja #693, Mila U-8).
    expect(screen.getByTestId("import-preview-group-heading")).toHaveTextContent(
      "Duplikaty: 2 (1 już w kartotece, 1 w pliku)"
    );
    expect(screen.getByTestId("import-preview-row-4")).toHaveTextContent("duplikat w pliku (jak wiersz 2)");
    expect(screen.getByTestId("import-preview-row-5")).toHaveTextContent("już w kartotece");

    fireEvent.click(screen.getByTestId("import-preview-tab-invalid"));
    expect(screen.getByTestId("import-preview-row-6")).toHaveTextContent("Wiersz 6");
    expect(screen.getByTestId("import-preview-row-6")).toHaveTextContent("brak imienia");
    expect(screen.getByTestId("import-preview-row-7")).toHaveTextContent("nieczytelny numer i brak poprawnego e-maila");
    expect(screen.getByTestId("import-preview-tab-invalid")).toHaveAttribute("aria-pressed", "true");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fokus na nagłówku podglądu; bez wierszy do wysłania „Dalej” jest nieaktywne", async () => {
    await pasteToPreview("Imię\tTelefon\n\t600700800");
    expect(screen.getByRole("heading", { name: "Krok 4 z 6 Sprawdź listę" })).toHaveFocus();
    expect(screen.getByTestId("import-preview-continue")).toBeDisabled();
  });

  it("otwiera pierwszą niepustą grupę; pusta grupa mówi „Brak.” zamiast podpowiedzi (recenzja #693, Mila U-7)", async () => {
    // Lista bez nazwisk: Gotowe = 0, wszystko w „Z uwagą”.
    await pasteToPreview("Imię\tTelefon\nAnna\t600 700 800\nEwa\t601 700 800");
    expect(count("ready")).toBe("0");
    expect(screen.getByTestId("import-preview-tab-warning")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("import-preview-row-2")).toHaveTextContent("bez nazwiska");
    expect(screen.getByTestId("import-preview-group-hint")).not.toHaveTextContent(PREVIEW_EMPTY_GROUP_TEXT);

    fireEvent.click(screen.getByTestId("import-preview-tab-ready"));
    expect(screen.getByTestId("import-preview-group-hint")).toHaveTextContent(/^Brak\.$/);
    fireEvent.click(screen.getByTestId("import-preview-tab-invalid"));
    expect(screen.getByTestId("import-preview-group-hint")).toHaveTextContent(/^Brak\.$/);
  });
});

describe("krok 5 — oświadczenia i zapis", () => {
  it("oświadczenie 1 wymagane; żądanie: stała wersja, stały clientRequestId, tylko Gotowe i Z uwagą, rowsTotal = wiersze pliku", async () => {
    await pasteToPreview();
    fireEvent.click(screen.getByTestId("import-preview-continue"));
    await screen.findByTestId("import-confirm");
    expect(screen.getByRole("heading", { name: "Krok 5 z 6 Potwierdź przed dodaniem" })).toHaveFocus();
    expect(screen.getByText(CLIENTS_STATEMENT_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(NOTES_STATEMENT_TEXT)).not.toBeInTheDocument();
    expect(screen.getByTestId("import-consents-text")).toHaveTextContent(CONSENTS_NOT_TRANSFERRED_TEXT);

    const submit = screen.getByTestId("import-submit");
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent("Dodaj 2 klientki");
    fireEvent.click(screen.getByTestId("import-statement-clients"));
    expect(submit).toBeEnabled();

    queue(okResult());
    fireEvent.click(submit);
    await screen.findByTestId("import-result");

    const [body] = postedBodies();
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/clients/import");
    expect(body).toEqual({
      clientRequestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      source: "paste",
      rowsTotal: 6,
      statementVersion: IMPORT_STATEMENT_VERSION,
      notesStatement: false,
      clients: [
        { firstName: "Anna", lastName: "Kowalska", phone: "+48600700800", email: null, notes: null },
        { firstName: "Ewa", lastName: "", phone: "+48601700800", email: null, notes: null },
      ],
    });
    expect(screen.getByTestId("import-result-added")).toHaveTextContent("Dodaliśmy 2 klientki");
    expect(screen.getByTestId("import-result-skipped")).toHaveTextContent("Pominięte w podglądzie: 4");
    expect(screen.getByText(ALLERGIES_LATER_TEXT)).toBeInTheDocument();
    expect(onImportChanged).toHaveBeenCalledTimes(1);
  });

  it("błąd sieci i 409 IMPORT_BUSY: ponowienie z tym samym clientRequestId, Retry-After w tekście", async () => {
    await toConfirm();
    queue(new TypeError("Failed to fetch"));
    fireEvent.click(screen.getByTestId("import-submit"));
    expect(await screen.findByTestId("import-submit-error")).toHaveTextContent(SUBMIT_ERROR_TEXTS.NETWORK);
    expect(screen.getByTestId("import-submit")).toBeEnabled();

    queue({ status: 409, body: { success: false, code: "IMPORT_BUSY", error: "x" }, headers: { "Retry-After": "5" } });
    fireEvent.click(screen.getByTestId("import-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("import-submit-error")).toHaveTextContent(
        `${SUBMIT_ERROR_TEXTS.IMPORT_BUSY} Spróbuj ponownie za ok. 5 s.`
      )
    );

    queue(okResult());
    fireEvent.click(screen.getByTestId("import-submit"));
    await screen.findByTestId("import-result");
    const ids = postedBodies().map((b) => b.clientRequestId);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
  });

  it("500 i 429 bez kodu: tekst bez obietnicy „nic nie zapisano”, ponowienie z tym samym clientRequestId", async () => {
    await toConfirm();
    queue({ status: 500, body: { success: false, error: "x" } });
    fireEvent.click(screen.getByTestId("import-submit"));
    expect(await screen.findByTestId("import-submit-error")).toHaveTextContent(SUBMIT_ERROR_TEXTS.SERVER);
    expect(screen.getByTestId("import-submit")).toBeEnabled();

    queue({ status: 429 });
    fireEvent.click(screen.getByTestId("import-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("import-submit-error")).toHaveTextContent(
        `${SUBMIT_ERROR_TEXTS.TOO_MANY_REQUESTS} Spróbuj ponownie za chwilę.`
      )
    );
    expect(screen.getByTestId("import-submit-error")).not.toHaveTextContent(/importów/);
    expect(screen.getByTestId("import-submit")).toBeEnabled();

    queue(okResult());
    fireEvent.click(screen.getByTestId("import-submit"));
    await screen.findByTestId("import-result");
    const ids = postedBodies().map((b) => b.clientRequestId);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
  });

  it("przycisk nieaktywny w trakcie zapisu — drugie kliknięcie nie wysyła drugiego żądania", async () => {
    await toConfirm();
    let resolve: (r: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (resolve = r)));
    fireEvent.click(screen.getByTestId("import-submit"));
    expect(screen.getByTestId("import-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("import-submit"));
    resolve(response(okResult()));
    await screen.findByTestId("import-result");
    expect(postedBodies()).toHaveLength(1);
  });

  it.each([
    ["403 DPA_REQUIRED", { status: 403, body: { code: "DPA_REQUIRED" } }, SUBMIT_ERROR_TEXTS.DPA_REQUIRED],
    [
      "403 SALON_READ_ONLY (komunikat serwera, nie błąd sieci)",
      { status: 403, body: { code: "SALON_READ_ONLY", error: "Okres próbny zakończony – panel w trybie tylko do odczytu" } },
      "Okres próbny zakończony – panel w trybie tylko do odczytu",
    ],
    ["409 CLIENT_LIMIT", { status: 409, body: { code: "CLIENT_LIMIT" } }, SUBMIT_ERROR_TEXTS.CLIENT_LIMIT],
    ["413 bez treści (proxy)", { status: 413 }, "Podziel plik na mniejsze części"],
    [
      "429 limit dobowy",
      { status: 429, body: { code: "IMPORT_DAILY_LIMIT" }, headers: { "Retry-After": "7200" } },
      `${SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT} Spróbuj ponownie za ok. 2 godz.`,
    ],
    ["401", { status: 401, body: { error: "Unauthorized" } }, SUBMIT_ERROR_TEXTS.UNAUTHORIZED],
  ] as [string, Reply, string][])("%s → komunikat, ponowienie zablokowane", async (_l, reply, text) => {
    await toConfirm();
    queue(reply);
    fireEvent.click(screen.getByTestId("import-submit"));
    const alert = await screen.findByTestId("import-submit-error");
    expect(alert).toHaveTextContent(text);
    expect(alert).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("import-submit")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Zacznij od nowa" })).toBeInTheDocument();
    expect(screen.queryByTestId("import-result")).not.toBeInTheDocument();
  });

  it("400 INVALID_IMPORT: pozycja żądania wraca jako numer wiersza pliku", async () => {
    await toConfirm();
    queue({
      status: 400,
      body: { code: "INVALID_IMPORT", issues: [{ row: 2, field: "firstName", code: "INVALID" }], issueCount: 1 },
    });
    fireEvent.click(screen.getByTestId("import-submit"));
    const issues = await screen.findByTestId("import-submit-issues");
    // Pozycja 2 w żądaniu to Ewa — wiersz 3 pliku.
    expect(issues).toHaveTextContent("Wiersz 3: imię — niedozwolony znak albo nieprawidłowa wartość");
    expect(screen.getByTestId("import-submit-error")).toHaveTextContent(SUBMIT_ERROR_TEXTS.INVALID_IMPORT);
  });

  it("notatki: oświadczenie 2 wymagane, notesStatement true, notatka zdrowotna pominięta już w podglądzie", async () => {
    await pasteToPreview("Imię\tTelefon\tUwagi\nAnna\t600700800\tlubi kawę\nEwa\t601700800\tuczulona na lateks", 2);
    fireEvent.click(screen.getByTestId("import-preview-tab-warning"));
    expect(screen.getByTestId("import-preview-row-3")).toHaveTextContent(
      "notatka pominięta — może zawierać informację o zdrowiu"
    );
    fireEvent.click(screen.getByTestId("import-preview-continue"));
    await screen.findByTestId("import-confirm");

    fireEvent.click(screen.getByTestId("import-statement-clients"));
    expect(screen.getByText(NOTES_STATEMENT_TEXT)).toBeInTheDocument();
    expect(screen.getByTestId("import-submit")).toBeDisabled();
    fireEvent.click(screen.getByTestId("import-statement-notes"));
    expect(screen.getByTestId("import-submit")).toBeEnabled();

    queue(okResult());
    fireEvent.click(screen.getByTestId("import-submit"));
    await screen.findByTestId("import-result");
    const [body] = postedBodies();
    expect(body).toMatchObject({ notesStatement: true });
    expect((body!.clients as { notes: string | null }[]).map((c) => c.notes)).toEqual(["lubi kawę", null]);
    expect(JSON.stringify(body)).not.toContain("lateks");
  });

  it("kontakty z telefonu: wszystko odznaczone, wyszukiwarka, „Zaznacz wszystkie”, wysyłane tylko zaznaczone", async () => {
    const card = (last: string, first: string, tel: string) =>
      ["BEGIN:VCARD", "VERSION:3.0", `N:${last};${first};;;`, `TEL;TYPE=CELL:${tel}`, "END:VCARD"].join("\r\n");
    const vcf = [card("Kowalska", "Anna", "600700800"), card("Nowak", "Ewa", "601700800"), card("Hydraulik", "Jan", "602700800")].join("\r\n");
    render(<ClientImportFlow dpaStatus="accepted" existingKeys={null} onRetryDpa={vi.fn()} />);
    fireEvent.click(screen.getByTestId("import-source-contacts"));
    await screen.findByTestId("import-file-button");
    fireEvent.change(screen.getByTestId("import-file-input"), {
      target: { files: [new File([vcf], "kontakty.vcf", { type: "text/vcard" })] },
    });
    await screen.findByTestId("import-preview");

    expect(screen.getByTestId("import-preview-to-send")).toHaveTextContent("Zaznacz klientki");
    expect(screen.getByTestId("import-preview-continue")).toBeDisabled();
    const list = screen.getByTestId("import-preview-list");
    const boxes = within(list).getAllByRole("checkbox");
    expect(boxes).toHaveLength(3);
    for (const box of boxes) expect(box).not.toBeChecked();

    fireEvent.change(screen.getByTestId("import-preview-search"), { target: { value: "EWA" } });
    expect(within(screen.getByTestId("import-preview-list")).getAllByRole("checkbox")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("import-preview-select-all"));
    fireEvent.change(screen.getByTestId("import-preview-search"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Anna Kowalska" }));
    expect(screen.getByTestId("import-preview-to-send")).toHaveTextContent("Do dodania: 2");

    fireEvent.click(screen.getByTestId("import-preview-continue"));
    await screen.findByTestId("import-confirm");
    fireEvent.click(screen.getByTestId("import-statement-clients"));
    queue(okResult());
    fireEvent.click(screen.getByTestId("import-submit"));
    await screen.findByTestId("import-result");
    const [body] = postedBodies();
    expect(body).toMatchObject({ source: "vcf", rowsTotal: 3 });
    expect((body!.clients as { firstName: string }[]).map((c) => c.firstName)).toEqual(["Anna", "Ewa"]);
  });
});

describe("krok 4 — zakładka startowa przy zmianie listy (recenzja #699, Leo N-1)", () => {
  const WARN = { rowNumber: 2, firstName: "Ewa", phone: "601 700 800" };
  const READY = { rowNumber: 3, firstName: "Anna", lastName: "Kowalska", phone: "600 700 800" };
  const draftOf = (rows: (typeof WARN | typeof READY)[]) => ({ source: "paste" as const, rows, notesMapped: false });

  function ui(rows: (typeof WARN | typeof READY)[]) {
    const draft = draftOf(rows);
    return (
      <ImportPreviewStep
        draft={draft}
        classified={classifyDraft(draft, null)}
        selected={null}
        onSelectedChange={vi.fn()}
        onContinue={vi.fn()}
        onBack={null}
        onRestart={vi.fn()}
      />
    );
  }

  it("lista się zmienia: zakładka przeskakuje na pierwszą niepustą", () => {
    const { rerender } = render(ui([WARN]));
    expect(screen.getByTestId("import-preview-tab-warning")).toHaveAttribute("aria-pressed", "true");
    rerender(ui([WARN, READY]));
    expect(screen.getByTestId("import-preview-tab-ready")).toHaveAttribute("aria-pressed", "true");
  });

  it("użytkownik sam wybrał zakładkę: zmiana listy jej nie rusza", () => {
    const { rerender } = render(ui([WARN]));
    fireEvent.click(screen.getByTestId("import-preview-tab-invalid"));
    rerender(ui([WARN, READY]));
    expect(screen.getByTestId("import-preview-tab-invalid")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("krok 6 — wynik z odpowiedzi serwera", () => {
  function renderResult(result: ImportResult, rowsTotal = 10, rowNumbers = [2, 5, 9], position?: { current: number; total: number }) {
    render(
      <ImportResultStep
        {...(position ? { position } : {})}
        result={result}
        rowsTotal={rowsTotal}
        rowNumbers={rowNumbers}
        revertableUntil="2026-12-11T12:00:00.000Z"
        onRestart={vi.fn()}
      />
    );
  }
  const base = okResult().body as { data: ImportResult };

  it("odrzucone z numerem wiersza pliku, duplikaty po imieniu, notatki pominięte, pominięte w podglądzie", () => {
    renderResult({
      ...base.data,
      added: 1,
      duplicates: 1,
      duplicateByName: 1,
      rejected: 1,
      notesSkipped: 1,
      rejectedRows: [{ row: 2, code: "missingFirstName" }],
    });
    expect(screen.getByTestId("import-result-added")).toHaveTextContent("Dodaliśmy 1 klientkę");
    expect(screen.getByTestId("import-result-rejected-rows")).toHaveTextContent("Wiersz 5: brak imienia");
    expect(screen.getByTestId("import-result-by-name")).toHaveTextContent("1");
    expect(screen.getByTestId("import-result-notes-skipped")).toHaveTextContent("1");
    expect(screen.getByTestId("import-result-skipped")).toHaveTextContent("Pominięte w podglądzie: 7");
    expect(screen.getByTestId("import-result-success-icon")).toBeInTheDocument();
    expect(screen.getByTestId(`import-revert-${IMPORT_ID}`)).toBeInTheDocument();
    expect(screen.getByText(/Możesz go cofnąć do 11 grudnia 2026/)).toBeInTheDocument();
  });

  it("wiersze z zerem są ukryte; same zera → sam nagłówek bez karty liczb (recenzja #693, Mila U-5)", () => {
    renderResult({ ...base.data, added: 2 }, 2, [2, 3]);
    expect(screen.getByTestId("import-result-added")).toHaveTextContent("Dodaliśmy 2 klientki");
    for (const id of ["duplicates", "rejected", "skipped", "by-name", "notes-skipped"]) {
      expect(screen.queryByTestId(`import-result-${id}`)).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/: 0$/)).not.toBeInTheDocument();
  });

  it("zero dodanych: bez zielonej ikony; same duplikaty → zdanie, co się stało (recenzja #693, Mila U-3)", () => {
    renderResult({ ...base.data, added: 0, duplicates: 3 }, 3, [2, 3, 4]);
    expect(screen.getByTestId("import-result-added")).toHaveTextContent("Nie dodaliśmy żadnej klientki");
    expect(screen.queryByTestId("import-result-success-icon")).not.toBeInTheDocument();
    expect(screen.getByTestId("import-result-all-duplicates")).toHaveTextContent(ALL_DUPLICATES_TEXT);
    expect(screen.getByTestId("import-result-duplicates")).toHaveTextContent("Pominięte jako duplikaty: 3");
    expect(screen.queryByTestId(`import-revert-${IMPORT_ID}`)).not.toBeInTheDocument();
  });

  it("zero dodanych, ale nie same duplikaty: bez zdania o kartotece", () => {
    renderResult(
      { ...base.data, added: 0, duplicates: 1, rejected: 1, rejectedRows: [{ row: 2, code: "missingFirstName" }] },
      2,
      [2, 3]
    );
    expect(screen.queryByTestId("import-result-success-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-result-all-duplicates")).not.toBeInTheDocument();
  });

  it("powtórka: jedno zdanie zamiast dubla liczby, z „Cofnij ten import” bez daty okna (recenzja #693, Mila U-4)", () => {
    renderResult({ ...base.data, replayed: true, duplicateByName: null, notesSkipped: null, rejectedRows: [] });
    expect(screen.getByTestId("import-result-replayed")).toHaveTextContent(REPLAYED_TEXT);
    expect(screen.getByTestId("import-result-added")).toHaveTextContent("Dodaliśmy 2 klientki");
    expect(screen.queryByText(/Dodane w tamtym zapisie/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-result-by-name")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-result-notes-skipped")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-result-skipped")).not.toBeInTheDocument();
    expect(screen.getByTestId(`import-revert-${IMPORT_ID}`)).toBeInTheDocument();
    expect(screen.queryByText(/Możesz go cofnąć do/)).not.toBeInTheDocument();
  });

  it("zero dodanych i odrzucone wiersze: zdanie łączące nagłówek z listą powodów (recenzja #699, Mila M-3)", () => {
    renderResult({ ...base.data, added: 0, duplicates: 0, rejected: 1, rejectedRows: [{ row: 2, code: "missingFirstName" }] }, 2, [2, 3]);
    expect(screen.getByTestId("import-result-none-saved")).toHaveTextContent(NONE_SAVED_TEXT);
    expect(screen.getByTestId("import-result-rejected-rows")).toBeInTheDocument();
  });

  it("zero dodanych, powtórka z rejected > 0 i pustym rejectedRows: bez zdania o powodach poniżej", () => {
    renderResult({ ...base.data, added: 0, duplicates: 0, rejected: 2, replayed: true, duplicateByName: null, notesSkipped: null, rejectedRows: [] });
    expect(screen.queryByTestId("import-result-none-saved")).not.toBeInTheDocument();
  });

  it("powtórka z samymi duplikatami: jedno zdanie (ALL_DUPLICATES_TEXT), bez REPLAYED_TEXT (recenzja #699, Leo N-2)", () => {
    renderResult({ ...base.data, added: 0, duplicates: 2, replayed: true, duplicateByName: null, notesSkipped: null });
    expect(screen.getByTestId("import-result-all-duplicates")).toHaveTextContent(ALL_DUPLICATES_TEXT);
    expect(screen.queryByTestId("import-result-replayed")).not.toBeInTheDocument();
  });

  it("powtórka → Cofnij → REVERT_EXPIRED: komunikat i brak przycisku (recenzja #699, Leo N-3)", async () => {
    renderResult({ ...base.data, replayed: true, duplicateByName: null, notesSkipped: null, rejectedRows: [] });
    fireEvent.click(screen.getByTestId(`import-revert-${IMPORT_ID}`));
    queue({ status: 409, body: { success: false, code: "REVERT_EXPIRED", error: "x" } });
    fireEvent.click(screen.getByTestId(`import-revert-confirm-${IMPORT_ID}`));
    expect(await screen.findByTestId(`import-revert-error-${IMPORT_ID}`)).toHaveTextContent(REVERT_ERROR_TEXTS.REVERT_EXPIRED);
    expect(screen.queryByTestId(`import-revert-${IMPORT_ID}`)).not.toBeInTheDocument();
  });

  it("powtórka z zerem dodanych: bez „Cofnij ten import”", () => {
    renderResult({ ...base.data, added: 0, duplicates: 2, replayed: true, duplicateByName: null, notesSkipped: null });
    expect(screen.queryByTestId(`import-revert-${IMPORT_ID}`)).not.toBeInTheDocument();
  });

  it("powtórka paczki cofniętej: komunikat o cofnięciu, nie „dodano N”", () => {
    renderResult({ ...base.data, replayed: true, duplicateByName: null, notesSkipped: null, revertedAt: "2026-12-03T10:00:00.000Z" });
    expect(screen.getByTestId("import-result-replayed-reverted")).toHaveTextContent("został cofnięty 3 grudnia 2026");
    expect(screen.queryByText(/Dodaliśmy/)).not.toBeInTheDocument();
  });

  it("powtórka paczki cofniętej to ekran stanu: bez numeru kroku; zwykła powtórka zostaje „Krok 6 z 6” (recenzja #698, Mila pyt. 4)", () => {
    const position = { current: 6, total: 6 };
    const { unmount } = render(
      <ImportResultStep
        result={{ ...base.data, replayed: true, duplicateByName: null, notesSkipped: null, revertedAt: "2026-12-03T10:00:00.000Z" }}
        rowsTotal={10}
        rowNumbers={[2]}
        revertableUntil="2026-12-11T12:00:00.000Z"
        onRestart={vi.fn()}
        position={position}
      />
    );
    expect(screen.queryByTestId("import-step-counter")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Ten import był już cofnięty$/);
    unmount();
    renderResult({ ...base.data, replayed: true, duplicateByName: null, notesSkipped: null, rejectedRows: [] }, 10, [2], position);
    expect(screen.getByTestId("import-step-counter")).toHaveTextContent("Krok 6 z 6");
  });

  describe("P8-1 — sekcja „Zaproś klientki” na kroku 6", () => {
    const order = (ids: string[]) => {
      const els = ids.map((id) => screen.getByTestId(id));
      for (let i = 1; i < els.length; i += 1) {
        expect(els[i - 1]!.compareDocumentPosition(els[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      }
    };

    it("dodano > 0: sekcja pod „Cofnij ten import”, nad przyciskami, z blokami w kolejności", async () => {
      renderResult({ ...base.data, added: 2 }, 2, [2, 3]);
      const invite = screen.getByTestId("import-invite");
      await within(invite).findByTestId("import-invite-link");
      order([
        `import-revert-${IMPORT_ID}`,
        "import-invite",
        "import-invite-link",
        "booking-link-qr",
        "import-invite-post",
        "import-invite-card",
        "import-invite-privacy",
        "import-invite-week",
      ]);
      const toClients = screen.getByRole("link", { name: "Przejdź do kartoteki" });
      expect(invite.compareDocumentPosition(toClients) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(invite).not.toContainElement(toClients);
      expect(screen.getByRole("heading", { name: "Teraz zaproś klientki" })).toBeInTheDocument();
      expect(salonMineFetch).toHaveBeenCalledTimes(1);
    });

    it("powtórka niecofniętej paczki z dodanymi: sekcja jest", () => {
      renderResult({ ...base.data, replayed: true, duplicateByName: null, notesSkipped: null, rejectedRows: [] });
      expect(screen.getByTestId("import-invite")).toBeInTheDocument();
    });

    it("dodano 0 (same duplikaty albo odrzucone): sekcji nie ma", () => {
      renderResult({ ...base.data, added: 0, duplicates: 3 }, 3, [2, 3, 4]);
      expect(screen.queryByTestId("import-invite")).not.toBeInTheDocument();
      expect(salonMineFetch).not.toHaveBeenCalled();
    });

    it("„Ten import był już cofnięty”: sekcji nie ma", () => {
      renderResult({ ...base.data, replayed: true, duplicateByName: null, notesSkipped: null, revertedAt: "2026-12-03T10:00:00.000Z" });
      expect(screen.queryByTestId("import-invite")).not.toBeInTheDocument();
    });

    it("P8-5: krok 6 nie renderuje tekstu C", async () => {
      renderResult({ ...base.data, added: 2 }, 2, [2, 3]);
      await screen.findByTestId("import-invite-link");
      const text = screen.getByTestId("import-result").textContent ?? "";
      expect(text).not.toContain("Zapisy na wizyty są teraz pod linkiem");
      expect(text).not.toContain("Dzień dobry, tu");
    });
  });
});

describe("historia importów i cofnięcie", () => {
  const ACTIVE = {
    id: IMPORT_ID,
    createdAt: "2026-12-04T09:00:00.000Z",
    source: "csv",
    rowsTotal: 190,
    added: 184,
    duplicates: 4,
    rejected: 2,
    revertedAt: null,
    reverted: null,
    revertableUntil: "2026-12-11T09:00:00.000Z",
    canRevert: true,
  };
  const REVERTED = {
    ...ACTIVE,
    id: "7b7b7b7b-1c1c-4d2d-8e3e-5f5f5f5f5f5f",
    source: "vcf",
    added: 5,
    revertedAt: "2026-12-03T10:00:00.000Z",
    reverted: 5,
    canRevert: false,
  };
  const history = (items: unknown[]): Reply => ({ status: 200, body: { success: true, data: items } });

  it("lista bez imion: data, źródło, liczby, stan cofnięcia", async () => {
    queue(history([ACTIVE, REVERTED]));
    render(<ImportHistory />);
    const active = await screen.findByTestId(`import-history-item-${IMPORT_ID}`);
    expect(active).toHaveTextContent("4 grudnia 2026 · Plik CSV");
    expect(active).toHaveTextContent("Dodano: 184 · Duplikaty: 4 · Odrzucone: 2");
    expect(screen.getByTestId(`import-history-reverted-${REVERTED.id}`)).toHaveTextContent(
      /^Cofnięty 3 grudnia 2026: usunięto 5 klientek\.$/
    );
    expect(screen.queryByTestId(`import-revert-${REVERTED.id}`)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe("/api/clients/imports");
  });

  it("cofnięto mniej, niż dodano: zdanie o pozostałych kartach; cofnięto wszystkie: bez zdania (recenzja #697, Leo U-9)", async () => {
    const PARTIAL = { ...REVERTED, id: "6c6c6c6c-2d2d-4e3e-9f4f-6a6a6a6a6a6a", added: 5, reverted: 3 };
    queue(history([REVERTED, PARTIAL]));
    render(<ImportHistory />);
    const partial = await screen.findByTestId(`import-history-reverted-${PARTIAL.id}`);
    expect(partial).toHaveTextContent(
      `Cofnięty 3 grudnia 2026: usunięto 3 klientki. ${HISTORY_REVERT_PARTIAL_TEXT}`
    );
    expect(screen.getByTestId(`import-history-reverted-${REVERTED.id}`)).not.toHaveTextContent(
      HISTORY_REVERT_PARTIAL_TEXT
    );
  });

  it("cofnięcie: potwierdzenie, DELETE, liczby reverted/kept, odświeżenie historii", async () => {
    queue(history([ACTIVE]));
    render(<ImportHistory />);
    fireEvent.click(await screen.findByTestId(`import-revert-${IMPORT_ID}`));
    expect(screen.getByText(revertConfirmText(184))).toBeInTheDocument();

    queue({ status: 200, body: { success: true, data: { reverted: 181, kept: 3 } } }, history([{ ...ACTIVE, canRevert: false, revertedAt: "2026-12-04T10:00:00.000Z", reverted: 181 }]));
    fireEvent.click(screen.getByTestId(`import-revert-confirm-${IMPORT_ID}`));
    expect(await screen.findByTestId(`import-history-notice-${IMPORT_ID}`)).toHaveTextContent(
      "Cofnęliśmy import: usunęliśmy 181 klientek. 3 klientki zostają w kartotece, bo mają wizyty albo inne dane."
    );
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe(`/api/clients/imports/${IMPORT_ID}`);
    expect((init as RequestInit).method).toBe("DELETE");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId(`import-revert-${IMPORT_ID}`)).not.toBeInTheDocument());
  });

  it.each([
    ["ALREADY_REVERTED", REVERT_ERROR_TEXTS.ALREADY_REVERTED, {}],
    ["REVERT_EXPIRED", REVERT_ERROR_TEXTS.REVERT_EXPIRED, {}],
    ["IMPORT_BUSY", `${REVERT_ERROR_TEXTS.IMPORT_BUSY} Spróbuj ponownie za ok. 5 s.`, { "Retry-After": "5" }],
  ] as [string, string, Record<string, string>][])("409 %s → komunikat po polu code", async (code, text, headers) => {
    queue(history([ACTIVE]));
    render(<ImportHistory />);
    fireEvent.click(await screen.findByTestId(`import-revert-${IMPORT_ID}`));
    queue({ status: 409, body: { success: false, code, error: "x" }, headers }, history([ACTIVE]));
    fireEvent.click(screen.getByTestId(`import-revert-confirm-${IMPORT_ID}`));
    const alert = await screen.findByTestId(`import-revert-error-${IMPORT_ID}`);
    expect(alert).toHaveTextContent(text);
    // Przy IMPORT_BUSY można spróbować jeszcze raz; po ALREADY_REVERTED / REVERT_EXPIRED przycisk znika.
    if (code === "IMPORT_BUSY") expect(screen.getByTestId(`import-revert-${IMPORT_ID}`)).toBeInTheDocument();
    else expect(screen.queryByTestId(`import-revert-${IMPORT_ID}`)).not.toBeInTheDocument();
  });

  it("błąd wczytania historii → komunikat i ponowienie", async () => {
    queue({ status: 500, body: { success: false } }, history([]));
    render(<ImportHistory />);
    fireEvent.click(await screen.findByRole("button", { name: "Spróbuj ponownie" }));
    expect(await screen.findByText("Nie ma jeszcze żadnego importu.")).toBeInTheDocument();
  });
});

describe("GET …/import/keys — stan bramek po polu code", () => {
  it.each([
    ["200 z kluczami", { status: 200, body: { success: true, data: { phones: ["+48600700800"], emails: ["a@example.com"] } } }, "ok"],
    ["403 DPA_REQUIRED", { status: 403, body: { code: "DPA_REQUIRED" } }, "dpaRequired"],
    ["403 SALON_READ_ONLY", { status: 403, body: { code: "SALON_READ_ONLY" } }, "readOnly"],
    ["403 bez kodu", { status: 403, body: { error: "Forbidden" } }, "error"],
    ["500", { status: 500, body: null }, "error"],
    ["200 bez kluczy", { status: 200, body: { success: true, data: {} } }, "error"],
  ] as [string, Reply, string][])("%s → %s", async (_l, reply, kind) => {
    queue(reply);
    const outcome = await fetchImportKeys();
    expect(outcome.kind).toBe(kind);
    if (outcome.kind === "ok") {
      expect([...outcome.keys.phones]).toEqual(["+48600700800"]);
      expect([...outcome.keys.emails]).toEqual(["a@example.com"]);
    }
  });

  it("tryb tylko do odczytu: wyjaśnienie zamiast kafelków", () => {
    render(<ClientImportFlow dpaStatus="readOnly" onRetryDpa={vi.fn()} />);
    expect(screen.getByTestId("import-read-only")).toHaveTextContent(IMPORT_READ_ONLY_TEXT);
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-dpa-error")).not.toBeInTheDocument();
  });
});

describe("P8-11 (d) — onInviteShownChange z przepływu do kroku 6", () => {
  async function flowToResult(reply: Reply, onInviteShownChange: (shown: boolean) => void) {
    render(
      <ClientImportFlow
        dpaStatus="accepted"
        existingKeys={KEYS}
        onRetryDpa={vi.fn()}
        onInviteShownChange={onInviteShownChange}
      />
    );
    fireEvent.click(screen.getByTestId("import-source-paste"));
    fireEvent.change(await screen.findByTestId("import-paste-input"), { target: { value: PASTE } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    fireEvent.click(screen.getByTestId("import-preview-continue"));
    await screen.findByTestId("import-confirm");
    fireEvent.click(screen.getByTestId("import-statement-clients"));
    queue(reply);
    fireEvent.click(screen.getByTestId("import-submit"));
    await screen.findByTestId("import-result");
  }

  const shownValues = (spy: ReturnType<typeof vi.fn>) => spy.mock.calls.map(([v]) => v as boolean);

  it("dodano > 0: true na kroku 6, false po „Przenieś kolejną listę”", async () => {
    const spy = vi.fn();
    await flowToResult(okResult(), spy);
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith(true));
    expect(screen.getByTestId("import-invite")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Przenieś kolejną listę" }));
    await screen.findByTestId("import-step-source");
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith(false));
    expect(screen.queryByTestId("import-invite")).not.toBeInTheDocument();
  });

  it("cofnięcie paczki z kroku 6 nie chowa zaproszeń i nie zmienia wartości", async () => {
    const spy = vi.fn();
    await flowToResult(okResult(), spy);
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith(true));
    const callsBefore = spy.mock.calls.length;
    fireEvent.click(screen.getByTestId(`import-revert-${IMPORT_ID}`));
    queue({ status: 200, body: { success: true, data: { reverted: 2, kept: 0 } } });
    fireEvent.click(screen.getByTestId(`import-revert-confirm-${IMPORT_ID}`));
    await screen.findByTestId(`import-revert-done-${IMPORT_ID}`);
    expect(screen.getByTestId("import-invite")).toBeInTheDocument();
    expect(spy.mock.calls.length).toBe(callsBefore);
  });

  it("dodano 0: nigdy true", async () => {
    const spy = vi.fn();
    await flowToResult(okResult({ added: 0, duplicates: 2 }), spy);
    expect(screen.queryByTestId("import-invite")).not.toBeInTheDocument();
    expect(shownValues(spy)).not.toContain(true);
  });

  it("powtórka cofniętej paczki: nigdy true", async () => {
    const spy = vi.fn();
    await flowToResult(
      okResult({ replayed: true, duplicateByName: null, notesSkipped: null, revertedAt: "2026-12-03T10:00:00.000Z" }),
      spy
    );
    await screen.findByTestId("import-result-replayed-reverted");
    expect(shownValues(spy)).not.toContain(true);
  });
});
