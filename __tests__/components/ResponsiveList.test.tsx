/**
 * Zadanie 3.6: wspólna lista panelu — tabela na komputerze (≥ md), karty na telefonie.
 * Szerokość ekranu udaje mock window.matchMedia (jak w CalendarMobileDayView.test.tsx).
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, afterEach } from "vitest";
import { nextSort, ResponsiveList, ResponsiveListSkeleton } from "@/components/data-list/responsive-list";
import type { ResponsiveListColumn, ResponsiveListSort } from "@/components/data-list/responsive-list";
import { MD_UP_QUERY } from "@/hooks/use-media-query";

interface Row {
  id: string;
  name: string;
  qty: number;
}

const ROWS: Row[] = [
  { id: "a", name: "Szampon", qty: 3 },
  { id: "b", name: "Odżywka", qty: 7 },
];

const COLUMNS: ResponsiveListColumn<Row>[] = [
  { key: "name", header: "Nazwa", sortable: true, cell: (r) => <a href={`/x/${r.id}`}>{r.name}</a> },
  { key: "qty", header: "Ilość", align: "right", cell: (r) => r.qty },
  { key: "actions", header: "Akcje", srOnlyHeader: true, cell: (r) => <button type="button">Usuń {r.name}</button> },
];

const originalMatchMedia = window.matchMedia;

/** Udaje szerokość ekranu: telefon (< md) albo szeroki ekran (≥ md). */
function mockViewport(phone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === MD_UP_QUERY ? !phone : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  window.matchMedia = originalMatchMedia;
});

function renderList(extra: Partial<React.ComponentProps<typeof ResponsiveList<Row>>> = {}) {
  return render(
    <ResponsiveList
      items={ROWS}
      getKey={(r) => r.id}
      columns={COLUMNS}
      renderCard={(r) => <div data-testid={`card-${r.id}`}>{r.name}</div>}
      caption="Produkty testowe"
      getRowProps={(r) => ({ "data-testid": `row-${r.id}` })}
      data-testid="list"
      {...extra}
    />,
  );
}

describe("ResponsiveList — komputer (≥ md)", () => {
  it("renderuje tabelę z podpisem, nagłówkami scope=col i wierszami", () => {
    mockViewport(false);
    renderList();

    const table = screen.getByRole("table", { name: "Produkty testowe" });
    expect(screen.getByTestId("list")).toHaveAttribute("data-layout", "table");
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((h) => h.getAttribute("scope"))).toEqual(["col", "col", "col"]);
    expect(headers[0]).toHaveTextContent("Nazwa");
    expect(headers[1]).toHaveClass("text-right");
    // Kolumna akcji: nagłówek tylko dla czytnika ekranu
    expect(within(headers[2]!).getByText("Akcje")).toHaveClass("sr-only");

    expect(screen.getByTestId("row-a")).toHaveTextContent("Szampon");
    expect(screen.getByTestId("row-b")).toHaveTextContent("Odżywka");
    expect(screen.queryByTestId("card-a")).toBeNull();
  });

  it("wiersz przechodzi do szczegółów przez link, nie onClick na <tr>", () => {
    mockViewport(false);
    renderList();
    const row = screen.getByTestId("row-a");
    expect(row.tagName).toBe("TR");
    expect(row).not.toHaveAttribute("onclick");
    expect(within(row).getByRole("link", { name: "Szampon" })).toHaveAttribute("href", "/x/a");
  });

  it("bez onSortChange nagłówki nie są przyciskami i nie mają aria-sort", () => {
    mockViewport(false);
    renderList();
    const nameHeader = screen.getByRole("columnheader", { name: "Nazwa" });
    expect(within(nameHeader).queryByRole("button")).toBeNull();
    expect(nameHeader).not.toHaveAttribute("aria-sort");
  });

  it("z onSortChange kliknięcie nagłówka zgłasza sortowanie; aria-sort pokazuje kierunek", async () => {
    mockViewport(false);
    const onSortChange = vi.fn();
    const sort: ResponsiveListSort = { key: "name", direction: "asc" };
    renderList({ sort, onSortChange });

    const nameHeader = screen.getAllByRole("columnheader")[0]!;
    expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    // Kolumna bez `sortable` zostaje zwykłym nagłówkiem
    expect(screen.getAllByRole("columnheader")[1]).not.toHaveAttribute("aria-sort");

    await userEvent.click(within(nameHeader).getByRole("button"));
    expect(onSortChange).toHaveBeenCalledWith({ key: "name", direction: "desc" });
  });
});

describe("ResponsiveList — telefon (< md)", () => {
  it("renderuje karty zamiast tabeli, każdą w <li>", () => {
    mockViewport(true);
    renderList({ cardsClassName: "grid gap-4" });

    expect(screen.queryByRole("table")).toBeNull();
    const list = screen.getByTestId("list");
    expect(list.tagName).toBe("UL");
    expect(list).toHaveAttribute("data-layout", "cards");
    expect(list).toHaveClass("grid");
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByTestId("card-a")).toHaveTextContent("Szampon");
    // Id wierszy tabeli nie dublują się w kartach
    expect(screen.queryByTestId("row-a")).toBeNull();
  });
});

describe("ResponsiveList — pusty stan", () => {
  it("pokazuje przekazany pusty stan zamiast tabeli", () => {
    mockViewport(false);
    renderList({ items: [], empty: <p>Brak produktów</p> });
    expect(screen.getByText("Brak produktów")).toBeInTheDocument();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("bez pustego stanu nic nie renderuje", () => {
    mockViewport(true);
    const { container } = renderList({ items: [] });
    expect(container).toBeEmptyDOMElement();
  });
});

describe("ResponsiveList — bez matchMedia (render serwera)", () => {
  it("zakłada komputer i renderuje tabelę", () => {
    // @ts-expect-error — symulacja środowiska bez matchMedia
    window.matchMedia = undefined;
    renderList();
    expect(screen.getByRole("table")).toBeInTheDocument();
  });
});

describe("nextSort", () => {
  it("nowa kolumna zaczyna od rosnącego", () => {
    expect(nextSort(undefined, "name")).toEqual({ key: "name", direction: "asc" });
    expect(nextSort({ key: "qty", direction: "desc" }, "name")).toEqual({ key: "name", direction: "asc" });
  });

  it("ta sama kolumna odwraca kierunek", () => {
    expect(nextSort({ key: "name", direction: "asc" }, "name")).toEqual({ key: "name", direction: "desc" });
    expect(nextSort({ key: "name", direction: "desc" }, "name")).toEqual({ key: "name", direction: "asc" });
  });
});

describe("ResponsiveListSkeleton", () => {
  it("na komputerze szkielet tabeli z etykietą ładowania", () => {
    mockViewport(false);
    const { container } = render(<ResponsiveListSkeleton label="Ładowanie klientów…" columns={3} rows={2} />);
    expect(screen.getByText("Ładowanie klientów…")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-skeleton-row]")).toHaveLength(2);
  });

  it("na telefonie szkielet kart", () => {
    mockViewport(true);
    const { container } = render(<ResponsiveListSkeleton label="Ładowanie usług…" rows={3} withAvatar={false} />);
    expect(screen.getByText("Ładowanie usług…")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-skeleton-row]")).toHaveLength(3);
  });
});
