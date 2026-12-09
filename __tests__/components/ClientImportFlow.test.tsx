import ExcelJS from "exceljs";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { ClientImportFlow } from "@/app/dashboard/clients/import/_components/ClientImportFlow";
import type { ImportDraft } from "@/lib/client-import/mapping";
import {
  DPA_CHANGED_TEXT,
  DPA_REQUIRED_TEXT,
  HEALTH_COLUMN_TEXT,
  IMPORT_READ_ONLY_TEXT,
  dpaCheckboxLabel,
} from "@/lib/client-import/texts";
import { LEGAL_DOCUMENTS } from "@/lib/legal/documents";
import type { ImportDpaStatus } from "@/app/dashboard/clients/import/_hooks/use-import-dpa-status";

/**
 * Import klientek, kroki 1–3 (PR-6): źródło, plik/wklej, dopasowanie kolumn.
 * Czytniki są prawdziwe (CSV, vCard, „Wklej”, XLSX przez exceljs) — ekran
 * ładuje je dynamicznie, test sprawdza całą ścieżkę od pliku do danych
 * gotowych do podglądu.
 */

function renderFlow(dpaStatus: "accepted" | "required" | "error" | "checking" = "accepted") {
  const onReady = vi.fn<(draft: ImportDraft) => void>();
  const onRetryDpa = vi.fn();
  render(<ClientImportFlow dpaStatus={dpaStatus} onRetryDpa={onRetryDpa} onReady={onReady} />);
  return { onReady, onRetryDpa };
}

function chooseFile(file: File) {
  fireEvent.change(screen.getByTestId("import-file-input"), { target: { files: [file] } });
}

function csvFile(text: string, name = "lista.csv"): File {
  return new File([text], name, { type: "text/csv" });
}

async function openSource(kind: "booksy" | "sheet" | "contacts" | "paste") {
  fireEvent.click(screen.getByTestId(`import-source-${kind}`));
  if (kind === "paste") await screen.findByTestId("import-paste-input");
  else await screen.findByTestId("import-file-button");
}

const selectOf = (index: number) =>
  screen.getByTestId(`import-column-select-${index}`) as HTMLSelectElement;

describe("krok 1 — źródło i umowa powierzenia", () => {
  it("salon z akceptacją widzi cztery kafelki z instrukcją i przyciskiem 44 px", () => {
    renderFlow("accepted");
    for (const kind of ["booksy", "sheet", "contacts", "paste"]) {
      const button = screen.getByTestId(`import-source-${kind}`);
      expect(button).toHaveClass("min-h-11");
      expect(button).toHaveAttribute("aria-describedby", `import-source-${kind}-howto`);
    }
    expect(screen.queryByTestId("import-dpa-required")).not.toBeInTheDocument();
  });

  it("salon bez akceptacji widzi tekst, odnośnik do umowy i pole akceptacji zamiast kafelków (#840/#841)", () => {
    renderFlow("required");
    const box = screen.getByTestId("import-dpa-required");
    expect(within(box).getByText(DPA_REQUIRED_TEXT)).toBeInTheDocument();
    expect(within(box).queryByRole("link", { name: /Napisz do nas/ })).not.toBeInTheDocument();
    expect(box.innerHTML).not.toContain(`mailto:${SUPPORT_CONTACT}`);
    expect(within(box).getByRole("link", { name: /Umowa powierzenia/ })).toHaveAttribute("href", "/dpa");
    expect(within(box).getByRole("checkbox", { name: dpaCheckboxLabel(LEGAL_DOCUMENTS.dpa.version!) })).not.toBeChecked();
    expect(within(box).getByRole("button", { name: "Zaakceptuj" })).toBeDisabled();
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
  });

  it("akceptacja starej wersji umowy: tekst o zmianie umowy zamiast tekstu o braku akceptacji", () => {
    render(<ClientImportFlow dpaStatus="required" dpaOutdated onRetryDpa={vi.fn()} />);
    const box = screen.getByTestId("import-dpa-required");
    expect(within(box).getByText(DPA_CHANGED_TEXT)).toBeInTheDocument();
    expect(within(box).queryByText(DPA_REQUIRED_TEXT)).not.toBeInTheDocument();
    expect(within(box).getByRole("checkbox")).toBeInTheDocument();
  });

  it("błąd sprawdzenia: bez kafelków, z ponowieniem", () => {
    const { onRetryDpa } = renderFlow("error");
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    expect(onRetryDpa).toHaveBeenCalledTimes(1);
  });

  it("w trakcie sprawdzania nie ma kafelków", () => {
    renderFlow("checking");
    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
  });
});

describe("happy path każdego źródła", () => {
  it("CSV (Booksy): rozpoznane kolumny, zdrowie zablokowane, notatki pominięte, dane gotowe do podglądu", async () => {
    const { onReady } = renderFlow();
    await openSource("booksy");
    chooseFile(
      csvFile("Imię;Nazwisko;Telefon;Alergie;Uwagi\nAnna;Kowalska;600 700 800;lateks;stała klientka\nŻaneta;Łęcka;;;\n")
    );

    await screen.findByTestId("import-step-mapping");
    expect([0, 1, 2, 3, 4].map((i) => selectOf(i).value)).toEqual(["firstName", "lastName", "phone", "", ""]);
    expect(selectOf(3)).toBeDisabled();
    expect(screen.getByTestId("import-column-hint-3")).toHaveTextContent(HEALTH_COLUMN_TEXT);
    expect(selectOf(3)).toHaveAttribute("aria-describedby", screen.getByTestId("import-column-hint-3").id);
    expect(screen.getByTestId("import-column-hint-4")).toHaveTextContent(/domyślnie pomijane/);
    // Kolumna zdrowotna bez przykładowych wartości (recenzja #690, Leo N-1).
    expect(screen.getByTestId("import-column-3")).not.toHaveTextContent("lateks");
    expect(within(screen.getByTestId("import-column-3")).queryByRole("list")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("import-column-0")).getByRole("list")).toHaveTextContent("Anna");

    const preview = screen.getByTestId("import-mapping-preview");
    expect(within(preview).getByText("Anna Kowalska")).toBeInTheDocument();
    expect(within(preview).getByText("+48600700800")).toBeInTheDocument();
    expect(within(preview).getByText("Żaneta Łęcka")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(onReady).toHaveBeenCalledTimes(1);
    const draft = onReady.mock.calls[0]![0];
    expect(draft).toEqual({
      source: "csv",
      notesMapped: false,
      rows: [
        { rowNumber: 2, firstName: "Anna", lastName: "Kowalska", phone: "600 700 800" },
        { rowNumber: 3, firstName: "Żaneta", lastName: "Łęcka" },
      ],
    });
    expect(JSON.stringify(draft)).not.toMatch(/lateks|stała/);
  });

  it("CSV: Notatka włączona ręcznie trafia do danych z flagą dla oświadczenia", async () => {
    const { onReady } = renderFlow();
    await openSource("sheet");
    chooseFile(csvFile("Klientka,Mail,Uwagi\nAnna Kowalska,anna@example.com,lubi kawę\n"));
    await screen.findByTestId("import-step-mapping");

    fireEvent.change(selectOf(2), { target: { value: "notes" } });
    expect(selectOf(2).value).toBe("notes");
    expect(screen.getByTestId("import-column-hint-2")).toHaveTextContent(/informacji o zdrowiu/);

    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(onReady.mock.calls[0]![0]).toMatchObject({
      notesMapped: true,
      rows: [{ rowNumber: 2, fullName: "Anna Kowalska", email: "anna@example.com", notes: "lubi kawę" }],
    });
  });

  it("XLSX: pierwszy arkusz, wybór innego arkusza czyta plik jeszcze raz", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("Stare").addRow(["Imię", "Telefon"]);
    wb.getWorksheet("Stare")!.addRow(["Ola", "600700800"]);
    const ws = wb.addWorksheet("Klientki");
    ws.addRow(["Imię i nazwisko", "E-mail"]);
    ws.addRow(["Ewa Nowak", "ewa@example.com"]);
    const bytes = new Uint8Array(await wb.xlsx.writeBuffer());

    const { onReady } = renderFlow();
    await openSource("sheet");
    chooseFile(new File([bytes], "klientki.xlsx"));
    await screen.findByTestId("import-step-mapping");
    expect(within(screen.getByTestId("import-mapping-preview")).getByText(/^Ola/)).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("import-sheet-select"), { target: { value: "1" } });
    await waitFor(() => expect(selectOf(0).value).toBe("fullName"));
    expect(within(screen.getByTestId("import-mapping-preview")).getByText("Ewa Nowak")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(onReady.mock.calls[0]![0]).toEqual({
      source: "xlsx",
      notesMapped: false,
      rows: [{ rowNumber: 2, fullName: "Ewa Nowak", email: "ewa@example.com" }],
    });
  }, 15000);

  it("vCard: bez kroku dopasowania, NOTE nie trafia do danych", async () => {
    const vcf = [
      "BEGIN:VCARD",
      "VERSION:3.0",
      "N:Kowalska;Anna;;;",
      "FN:Anna Kowalska",
      "TEL;TYPE=CELL:600 700 800",
      "EMAIL:anna@example.com",
      "NOTE:uczulona na lateks",
      "END:VCARD",
      "",
    ].join("\r\n");
    const { onReady } = renderFlow();
    await openSource("contacts");
    expect(screen.getByTestId("import-file-input")).toHaveAttribute("accept", expect.stringContaining(".vcf"));
    chooseFile(new File([vcf], "kontakty.vcf", { type: "text/vcard" }));

    await screen.findByTestId("import-preview");
    expect(screen.queryByTestId("import-step-mapping")).not.toBeInTheDocument();
    expect(screen.queryByTestId("import-back-to-mapping")).not.toBeInTheDocument();
    const draft = onReady.mock.calls[0]![0];
    expect(draft).toMatchObject({
      source: "vcf",
      notesMapped: false,
      // vCard nie ma wiersza nagłówka: pierwszy kontakt to wiersz 1 (recenzja #690, Leo N-2).
      rows: [{ rowNumber: 1, firstName: "Anna", lastName: "Kowalska", phone: "600 700 800", email: "anna@example.com" }],
    });
    expect(JSON.stringify(draft)).not.toContain("lateks");
  });

  it("Wklej bez nagłówków: kolumny do ustawienia ręcznie, numeracja od 1", async () => {
    const { onReady } = renderFlow();
    await openSource("paste");
    fireEvent.change(screen.getByTestId("import-paste-input"), {
      target: { value: "Anna Kowalska\t600 700 800\nEwa Nowak\t601 700 800" },
    });
    fireEvent.click(screen.getByTestId("import-paste-submit"));

    await screen.findByTestId("import-step-mapping");
    // Status, nie alert: nie przerywa czytnikowi zapowiedzi nagłówka kroku (recenzja #690, Leo N-5).
    expect(screen.getByTestId("import-name-required")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("import-name-required")).toHaveAttribute("aria-live", "polite");
    expect(screen.getByTestId("import-mapping-continue")).toBeDisabled();

    fireEvent.change(selectOf(0), { target: { value: "fullName" } });
    fireEvent.change(selectOf(1), { target: { value: "phone" } });
    expect(screen.queryByTestId("import-name-required")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(onReady.mock.calls[0]![0]).toEqual({
      source: "paste",
      notesMapped: false,
      rows: [
        { rowNumber: 1, fullName: "Anna Kowalska", phone: "600 700 800" },
        { rowNumber: 2, fullName: "Ewa Nowak", phone: "601 700 800" },
      ],
    });
  });

  it("Wklej z nagłówkami: kolumny rozpoznane, numeracja od 2", async () => {
    const { onReady } = renderFlow();
    await openSource("paste");
    fireEvent.change(screen.getByTestId("import-paste-input"), {
      target: { value: "Imię\tTelefon\nAnna\t600700800" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(onReady.mock.calls[0]![0].rows).toEqual([{ rowNumber: 2, firstName: "Anna", phone: "600700800" }]);
  });
});

describe("błędy czytników — tekst dla kodu, bez wartości z pliku", () => {
  async function errorFor(file: File) {
    renderFlow();
    await openSource("sheet");
    chooseFile(file);
    return screen.findByTestId("import-read-error");
  }

  it("stary .xls (i XLSX z hasłem) → XLS_NOT_SUPPORTED z wzmianką o haśle", async () => {
    expect(await errorFor(csvFile("x", "stare.xls"))).toHaveTextContent(/\.xls.*hasłem/);
  });

  it("CSV z niezamkniętym cudzysłowem → CSV_MALFORMED, bez treści pliku", async () => {
    const box = await errorFor(csvFile('Imię;Uwagi\nAnna;"Kowalska 600700800\nEwa;x\n'));
    expect(box).toHaveTextContent(/cudzysłowu/);
    expect(box).not.toHaveTextContent(/Kowalska|600700800/);
    expect(box).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("import-file-button")).toHaveAttribute("aria-describedby", box.id);
  });

  it("plik ponad 5 MB → FILE_TOO_LARGE, plik nie jest czytany", async () => {
    const big = csvFile("Imię\nAnna\n");
    Object.defineProperty(big, "size", { value: 6 * 1024 * 1024 });
    const spy = vi.spyOn(big, "arrayBuffer");
    expect(await errorFor(big)).toHaveTextContent(/za duży/);
    expect(spy).not.toHaveBeenCalled();
  });

  it("nieobsługiwany format i pusty plik", async () => {
    expect(await errorFor(new File(["%PDF"], "lista.pdf"))).toHaveTextContent(/nie jest obsługiwany/);
  });

  it("pusty plik → EMPTY_FILE; po błędzie można wybrać plik jeszcze raz", async () => {
    const box = await errorFor(new File([""], "pusta.csv"));
    expect(box).toHaveTextContent(/pusty/);
    chooseFile(csvFile("Imię\nAnna\n"));
    await screen.findByTestId("import-step-mapping");
  });

  it("Wklej: niezamknięty cudzysłów → tekst dla wklejania", async () => {
    renderFlow();
    await openSource("paste");
    expect(screen.getByTestId("import-paste-submit")).toBeDisabled();
    fireEvent.change(screen.getByTestId("import-paste-input"), { target: { value: 'Anna;"Kowalska\nEwa;x' } });
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    const box = await screen.findByTestId("import-read-error");
    expect(box).toHaveTextContent(/W tekście brakuje cudzysłowu/);
    expect(screen.getByTestId("import-paste-input")).toHaveAttribute("aria-invalid", "true");
  });
});

describe("krok 3 — blokady w dopasowaniu kolumn", () => {
  async function mappingFor(text: string) {
    const result = renderFlow();
    await openSource("sheet");
    chooseFile(csvFile(text));
    await screen.findByTestId("import-step-mapping");
    return result;
  }

  it("kolumna zdrowotna: wybór wyłączony i ignorowany", async () => {
    await mappingFor("Imię;Uczulenia\nAnna;lateks\n");
    expect(selectOf(1)).toBeDisabled();
    fireEvent.change(selectOf(1), { target: { value: "notes" } });
    expect(selectOf(1).value).toBe("");
    expect(screen.getByTestId("import-column-hint-1")).toHaveTextContent(HEALTH_COLUMN_TEXT);
    expect(screen.getByTestId("import-column-1")).not.toHaveTextContent("lateks");
    expect(screen.getByTestId("import-column-1")).not.toHaveTextContent("Kolumna jest pusta");
  });

  it("„Imię i nazwisko” wyklucza Imię/Nazwisko w innych kolumnach (i odwrotnie)", async () => {
    const { onReady } = await mappingFor("Imię i nazwisko;Imię;Telefon\nAnna Kowalska;Anna;600700800\n");
    expect(selectOf(0).value).toBe("fullName");
    expect(selectOf(1).value).toBe("");

    const firstNameOption = within(selectOf(1)).getByRole("option", {
      name: "Imię (już w kolumnie „Imię i nazwisko”)",
    });
    expect(firstNameOption).toBeDisabled();
    expect(within(selectOf(1)).getByRole("option", { name: /^Nazwisko \(już w kolumnie „Imię i nazwisko”\)$/ })).toBeDisabled();
    fireEvent.change(selectOf(1), { target: { value: "firstName" } });
    expect(selectOf(1).value).toBe("");

    // Po zwolnieniu „Imię i nazwisko” Imię jest dostępne, a „Imię i nazwisko” zajęte.
    fireEvent.change(selectOf(0), { target: { value: "" } });
    fireEvent.change(selectOf(1), { target: { value: "firstName" } });
    expect(selectOf(1).value).toBe("firstName");
    expect(within(selectOf(0)).getByRole("option", { name: /^Imię i nazwisko \(już w kolumnie „Imię”\)$/ })).toBeDisabled();

    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(onReady.mock.calls[0]![0].rows).toEqual([{ rowNumber: 2, firstName: "Anna", phone: "600700800" }]);
  });

  it("to samo pole drugi raz jest zablokowane", async () => {
    await mappingFor("Telefon;Komórka\n600700800;601700800\n");
    expect(selectOf(1).value).toBe("");
    expect(within(selectOf(1)).getByRole("option", { name: /^Telefon \(już w kolumnie „Telefon”\)$/ })).toBeDisabled();
  });

  it("„Zamień imię z nazwiskiem” zmienia podgląd i dane; wróć do dopasowania zachowuje wybór", async () => {
    const { onReady } = await mappingFor("Klientka\nKowalska Anna\n");
    const preview = screen.getByTestId("import-mapping-preview");
    expect(within(preview).getByText("Kowalska Anna")).toBeInTheDocument();

    const swap = screen.getByTestId("import-swap-names");
    expect(swap).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(swap);
    expect(swap).toHaveAttribute("aria-pressed", "true");
    expect(within(preview).getByText("Anna Kowalska")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(onReady.mock.calls[0]![0].rows).toEqual([{ rowNumber: 2, firstName: "Anna", lastName: "Kowalska" }]);

    fireEvent.click(screen.getByTestId("import-back-to-mapping"));
    await screen.findByTestId("import-step-mapping");
    expect(screen.getByTestId("import-swap-names")).toHaveAttribute("aria-pressed", "true");
  });

  it("bez kolumny z imieniem nie ma zamiany i „Dalej” jest nieaktywne", async () => {
    await mappingFor("Telefon;Nazwisko\n600700800;Kowalska\n");
    expect(screen.queryByTestId("import-swap-names")).not.toBeInTheDocument();
    expect(screen.getByTestId("import-mapping-continue")).toBeDisabled();
  });

  it("fokus przechodzi na nagłówek nowego kroku", async () => {
    await mappingFor("Imię\nAnna\n");
    // Wskaźnik kroku jest w h2, więc czytnik ogłasza go razem z nagłówkiem (recenzja #690, Mila pkt 2).
    // Fokus ustawia useEffect (efekt pasywny) po zatwierdzeniu kroku; findByTestId może wrócić
    // przed jego wykonaniem, więc czekamy na fokus zamiast sprawdzać synchronicznie.
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Krok 3 z 6 Dopasuj kolumny" })).toHaveFocus()
    );
  });
});

describe("krok 4 — klucze kartoteki niedostępne (recenzja #693, Leo N-6)", () => {
  it("błąd odświeżenia kluczy: zamiast podglądu z pustą kartoteką błąd z ponowieniem; lista zostaje", async () => {
    const onRetryDpa = vi.fn();
    const ui = (status: "accepted" | "error" | "checking") => (
      <ClientImportFlow dpaStatus={status} existingKeys={null} onRetryDpa={onRetryDpa} />
    );
    const { rerender } = render(ui("accepted"));
    await openSource("paste");
    fireEvent.change(screen.getByTestId("import-paste-input"), {
      target: { value: "Imię\tNazwisko\tTelefon\nAnna\tKowalska\t600700800" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");

    rerender(ui("error"));
    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(screen.getByTestId("import-preview-keys-error")).toHaveAttribute("role", "alert");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Sprawdź listę$/);
    // Wyjście inne niż przeładowanie strony, gdy sieć nie wraca (recenzja #694, Mila R-1).
    expect(screen.getByRole("button", { name: "Zacznij od nowa" })).toHaveClass("min-h-11");
    fireEvent.click(screen.getByRole("button", { name: "Spróbuj ponownie" }));
    expect(onRetryDpa).toHaveBeenCalledTimes(1);

    rerender(ui("checking"));
    expect(screen.getByTestId("import-preview-keys-checking")).toHaveAttribute("role", "status");
    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();

    rerender(ui("accepted"));
    expect(await screen.findByTestId("import-preview")).toBeInTheDocument();
    expect(screen.getByTestId("import-preview-row-2")).toHaveTextContent("Anna");
  });
});

describe("krok 4 — odświeżenie kluczy zwraca 403 (recenzja #694, Mila R-1 i Leo N-7)", () => {
  async function previewWith() {
    const onRetryDpa = vi.fn();
    const ui = (status: ImportDpaStatus) => (
      <ClientImportFlow dpaStatus={status} existingKeys={null} onRetryDpa={onRetryDpa} />
    );
    const { rerender } = render(ui("accepted"));
    await openSource("paste");
    fireEvent.change(screen.getByTestId("import-paste-input"), {
      target: { value: "Imię\tNazwisko\tTelefon\nAnna\tKowalska\t600700800" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    return { rerender, ui, onRetryDpa };
  }

  it("tryb tylko do odczytu: tekst z kroku 1, bez ponowienia, z „Zacznij od nowa”", async () => {
    const { rerender, ui, onRetryDpa } = await previewWith();

    rerender(ui("readOnly"));
    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    // Nie ma tu czego sprawdzać: nagłówek mówi, co się dzieje (recenzja #697, Mila 7d.1).
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Nie możesz teraz dodać klientek$/);
    expect(screen.getByTestId("import-preview-keys-read-only")).toHaveTextContent(IMPORT_READ_ONLY_TEXT);
    expect(screen.queryByTestId("import-preview-keys-error")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Spróbuj ponownie" })).not.toBeInTheDocument();
    expect(onRetryDpa).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Zacznij od nowa" }));
    // Krok 1 w trybie tylko do odczytu: to samo zdanie, bez kafelków.
    expect(screen.getByTestId("import-step-source")).toBeInTheDocument();
    expect(screen.getByTestId("import-read-only")).toHaveTextContent(IMPORT_READ_ONLY_TEXT);
    expect(screen.queryByTestId("import-source-sheet")).not.toBeInTheDocument();
  });

  it("umowa powierzenia nieaktywna: akceptacja jak w kroku 1, bez ponowienia, z „Zacznij od nowa”", async () => {
    const { rerender, ui, onRetryDpa } = await previewWith();

    rerender(ui("required"));
    expect(screen.queryByTestId("import-preview")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Nie możesz teraz dodać klientek$/);
    expect(screen.getByTestId("import-preview-keys-dpa-required")).toHaveTextContent(DPA_REQUIRED_TEXT);
    expect(screen.queryByRole("link", { name: /Napisz do nas/ })).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: dpaCheckboxLabel(LEGAL_DOCUMENTS.dpa.version!) })).toBeInTheDocument();
    expect(screen.queryByTestId("import-preview-keys-error")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Spróbuj ponownie" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Zacznij od nowa" })).toBeInTheDocument();
    expect(onRetryDpa).not.toHaveBeenCalled();

    // Umowa wraca w tej samej sesji: lista nie przepadła.
    rerender(ui("accepted"));
    expect(await screen.findByTestId("import-preview")).toBeInTheDocument();
    expect(screen.getByTestId("import-preview-row-2")).toHaveTextContent("Anna");
  });

  it("w trakcie sprawdzania nie ma „Zacznij od nowa” ani ponowienia", async () => {
    const { rerender, ui } = await previewWith();
    rerender(ui("checking"));
    expect(screen.getByTestId("import-preview-keys-checking")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Sprawdź listę$/);
    expect(screen.queryByRole("button", { name: "Zacznij od nowa" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Spróbuj ponownie" })).not.toBeInTheDocument();
  });
});

describe("kroki 1–3 — brzmienia, wskaźnik kroku i wklejony tekst (recenzja #690, Mila)", () => {
  const counter = () => screen.queryByTestId("import-step-counter");

  it("krok 1: „Krok 1 z 6” w h2 i przyciski kafelków z czasownikiem", () => {
    renderFlow();
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent(/^Krok 1 z 6 ?Skąd masz listę\?$/);
    expect(screen.getByTestId("import-source-booksy")).toHaveTextContent("Przenieś z Booksy");
    expect(screen.getByTestId("import-source-sheet")).toHaveTextContent("Przenieś z arkusza");
    expect(screen.getByTestId("import-source-contacts")).toHaveTextContent("Przenieś z kontaktów");
    expect(screen.getByTestId("import-source-paste")).toHaveTextContent("Wklej listę");
  });

  it("ekrany stanu w kroku 1 nie mają wskaźnika kroku", () => {
    for (const status of ["required", "readOnly", "error", "checking"] as const) {
      const { unmount } = render(<ClientImportFlow dpaStatus={status} onRetryDpa={vi.fn()} />);
      expect(counter()).not.toBeInTheDocument();
      unmount();
    }
  });

  it("krok 2: nagłówek ze źródła, „Wróć” prowadzi do kroku 1", async () => {
    renderFlow();
    await openSource("booksy");
    expect(screen.getByRole("heading", { name: "Krok 2 z 6 Wybierz plik z Booksy" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Wróć" }));
    expect(screen.getByTestId("import-step-source")).toBeInTheDocument();
  });

  it("kontakty z telefonu: „z 5” od kroku 2, podgląd to krok 3", async () => {
    renderFlow();
    await openSource("contacts");
    expect(screen.getByRole("heading", { name: "Krok 2 z 5 Wybierz plik z kontaktami" })).toBeInTheDocument();
    const vcf = ["BEGIN:VCARD", "VERSION:3.0", "N:Kowalska;Anna;;;", "TEL:600 700 800", "END:VCARD", ""].join("\r\n");
    chooseFile(new File([vcf], "kontakty.vcf", { type: "text/vcard" }));
    await screen.findByTestId("import-preview");
    expect(counter()).toHaveTextContent("Krok 3 z 5");
  });

  it("ekran stanu w kroku 4 (klucze niedostępne) nie ma wskaźnika", async () => {
    const ui = (status: ImportDpaStatus) => <ClientImportFlow dpaStatus={status} onRetryDpa={vi.fn()} />;
    const { rerender } = render(ui("accepted"));
    await openSource("paste");
    fireEvent.change(screen.getByTestId("import-paste-input"), { target: { value: "Imię\nAnna" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(counter()).toHaveTextContent("Krok 4 z 6");
    for (const status of ["required", "readOnly", "error", "checking"] as const) {
      rerender(ui(status));
      expect(counter()).not.toBeInTheDocument();
    }
  });

  it("Wklej: „Dalej: dopasuj kolumny”; „Popraw wklejoną listę” zachowuje tekst i nagłówki; „Zacznij od nowa” czyści", async () => {
    renderFlow();
    await openSource("paste");
    expect(screen.getByRole("heading", { name: "Krok 2 z 6 Wklej listę" })).toBeInTheDocument();
    const text = "Imię\tTelefon\nAnna\t600700800";
    fireEvent.change(screen.getByTestId("import-paste-input"), { target: { value: text } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" }));
    expect(screen.getByTestId("import-paste-submit")).toHaveTextContent("Dalej: dopasuj kolumny");
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    expect(screen.queryByRole("button", { name: "Wybierz inny plik" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Popraw wklejoną listę" }));
    expect((await screen.findByTestId("import-paste-input")) as HTMLTextAreaElement).toHaveValue(text);
    expect(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" })).toBeChecked();

    // „Wróć” w kroku 2 nie czyści wklejonego tekstu (recenzja #698, Mila pyt. 3).
    fireEvent.click(screen.getByRole("button", { name: "Wróć" }));
    await openSource("paste");
    expect(screen.getByTestId("import-paste-input")).toHaveValue(text);
    expect(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" })).toBeChecked();

    // Czyści dopiero „Zacznij od nowa” (tu: z ekranu kluczy niedostępnych w kroku 4).
    fireEvent.click(screen.getByTestId("import-paste-submit"));
    await screen.findByTestId("import-step-mapping");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    fireEvent.click(screen.getByRole("button", { name: "Zacznij od nowa" }));
    await openSource("paste");
    expect(screen.getByTestId("import-paste-input")).toHaveValue("");
    expect(screen.getByRole("checkbox", { name: "Pierwsza linia to nagłówki kolumn" })).not.toBeChecked();
  });

  it("kontakty + plik CSV: krok dopasowania to „Krok 3 z 6”, podgląd „Krok 4 z 6”, nigdzie „Krok 0” (recenzja #698, B-1)", async () => {
    renderFlow();
    await openSource("contacts");
    expect(counter()).toHaveTextContent("Krok 2 z 5");
    chooseFile(csvFile("Imię;Telefon\nAnna;600700800\n"));
    await screen.findByTestId("import-step-mapping");
    expect(counter()).toHaveTextContent("Krok 3 z 6");
    expect(document.body).not.toHaveTextContent("Krok 0");
    fireEvent.click(screen.getByTestId("import-mapping-continue"));
    await screen.findByTestId("import-preview");
    expect(counter()).toHaveTextContent("Krok 4 z 6");
    expect(document.body).not.toHaveTextContent("Krok 0");
  });

  it("arkusz + plik .vcf: bez kroku 3, podgląd „Krok 3 z 5”, bez skoku z 2 na 4 (recenzja #698, B-1)", async () => {
    renderFlow();
    await openSource("sheet");
    expect(counter()).toHaveTextContent("Krok 2 z 6");
    const vcf = ["BEGIN:VCARD", "VERSION:3.0", "N:Kowalska;Anna;;;", "TEL:600 700 800", "END:VCARD", ""].join("\r\n");
    chooseFile(new File([vcf], "kontakty.vcf", { type: "text/vcard" }));
    await screen.findByTestId("import-preview");
    expect(counter()).toHaveTextContent("Krok 3 z 5");
  });

  it("podpowiedzi kolumn: nierozpoznana ma zdanie „unknown”, rozpoznana a nieprzenoszona „defaultSkip” (recenzja #698, Mila pyt. 1)", async () => {
    renderFlow();
    await openSource("sheet");
    chooseFile(csvFile("Imię;Xyzzy;Data urodzenia\nAnna;a;1990-01-01\n"));
    await screen.findByTestId("import-step-mapping");
    expect(screen.getByTestId("import-column-hint-1")).toHaveTextContent(
      "Nie rozpoznaliśmy tej kolumny, więc ją pomijamy."
    );
    expect(screen.getByTestId("import-column-hint-2")).toHaveTextContent(
      "Tych danych nie przenosimy, więc kolumnę pomijamy."
    );
  });

  it("źródło plikowe: w kroku 3 „Wybierz inny plik”; podpowiedź kolumny „numer” bez telefonów mówi, co zrobić", async () => {
    renderFlow();
    await openSource("sheet");
    chooseFile(csvFile("Imię;Numer\nAnna;12\n"));
    await screen.findByTestId("import-step-mapping");
    expect(screen.getByRole("button", { name: "Wybierz inny plik" })).toBeInTheDocument();
    expect(screen.getByTestId("import-column-hint-1")).toHaveTextContent(/Jeśli to telefony, wybierz „Telefon”/);
  });
});
