/**
 * Wspólne szkielety ładowania (`src/components/skeletons`): kontener z
 * `aria-busy` i tekstem dla czytników, liczba wierszy, kształt zależny od
 * wariantu strony. Szkielet zastępuje spinner, więc nie może go zawierać.
 */
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  CardGridSkeleton,
  DEFAULT_LOADING_LABEL,
  FormSkeleton,
  ListSkeleton,
  PageHeaderSkeleton,
  PageSkeleton,
  ReportSkeleton,
  TableSkeleton,
} from "@/components/skeletons";

function rowsIn(container: HTMLElement) {
  return container.querySelectorAll("[data-skeleton-row]");
}

describe("ListSkeleton", () => {
  it("renderuje region ładowania z aria-busy i domyślnym tekstem dla czytników", () => {
    render(<ListSkeleton />);

    const region = screen.getByRole("status");
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(within(region).getByText(DEFAULT_LOADING_LABEL)).toHaveClass("sr-only");
    expect(DEFAULT_LOADING_LABEL).toBe("Ładowanie…");
  });

  it("domyślnie ma 5 wierszy, a z rows={3} — 3", () => {
    const { container, rerender } = render(<ListSkeleton />);
    expect(rowsIn(container)).toHaveLength(5);

    rerender(<ListSkeleton rows={3} />);
    expect(rowsIn(container)).toHaveLength(3);
  });

  it("kształty są ukryte przed czytnikami i używają tokenu bg-muted", () => {
    const { container } = render(<ListSkeleton rows={1} />);

    const shapes = container.querySelectorAll("[data-slot='skeleton']");
    expect(shapes.length).toBeGreaterThan(0);
    shapes.forEach((shape) => {
      expect(shape).toHaveClass("bg-muted");
      expect(shape.closest("[aria-hidden='true']")).not.toBeNull();
    });
  });

  it("bez awatara nie rysuje kółka", () => {
    const { container } = render(<ListSkeleton rows={2} withAvatar={false} />);
    expect(container.querySelectorAll(".rounded-full.h-10")).toHaveLength(0);
  });

  it("własna etykieta zastępuje domyślną", () => {
    render(<ListSkeleton label="Ładowanie klientów…" />);
    expect(screen.getByRole("status")).toHaveTextContent("Ładowanie klientów…");
    expect(screen.queryByText(DEFAULT_LOADING_LABEL)).toBeNull();
  });

  it("liczba wierszy 0, ujemna albo NaN daje bezpieczną wartość (min. 1)", () => {
    const { container, rerender } = render(<ListSkeleton rows={0} />);
    expect(rowsIn(container)).toHaveLength(1);

    rerender(<ListSkeleton rows={-4} />);
    expect(rowsIn(container)).toHaveLength(1);

    rerender(<ListSkeleton rows={Number.NaN} />);
    expect(rowsIn(container)).toHaveLength(5);

    rerender(<ListSkeleton rows={2.7} />);
    expect(rowsIn(container)).toHaveLength(2);
  });

  it("nie zawiera spinnera", () => {
    const { container } = render(<ListSkeleton />);
    expect(container.querySelector(".animate-spin")).toBeNull();
  });
});

describe("TableSkeleton", () => {
  it("ma podaną liczbę wierszy danych i kolumn", () => {
    const { container } = render(<TableSkeleton rows={7} columns={3} />);

    const rows = rowsIn(container);
    expect(rows).toHaveLength(7);
    expect(rows[0]!.querySelectorAll("[data-slot='skeleton']")).toHaveLength(3);
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  });

  it("domyślnie 5 wierszy po 4 kolumny", () => {
    const { container } = render(<TableSkeleton />);
    const rows = rowsIn(container);
    expect(rows).toHaveLength(5);
    expect(rows[0]!.querySelectorAll("[data-slot='skeleton']")).toHaveLength(4);
  });
});

describe("CardGridSkeleton", () => {
  it("renderuje podaną liczbę kart i własne klasy siatki", () => {
    const { container } = render(<CardGridSkeleton cards={4} gridClassName="grid grid-cols-2 gap-4" />);

    expect(rowsIn(container)).toHaveLength(4);
    expect(container.querySelector(".grid.grid-cols-2")).not.toBeNull();
  });

  it("wariant media ma miejsce na zdjęcie", () => {
    const { container } = render(<CardGridSkeleton cards={1} size="media" />);
    expect(container.querySelector(".h-40")).not.toBeNull();
  });
});

describe("FormSkeleton", () => {
  it("renderuje podaną liczbę pól z aria-busy", () => {
    const { container } = render(<FormSkeleton fields={6} label="Ładowanie danych pracownika…" />);

    expect(rowsIn(container)).toHaveLength(6);
    expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Ładowanie danych pracownika…")).toBeInTheDocument();
  });
});

describe("PageHeaderSkeleton", () => {
  it("bez przycisku ma dwa kształty, z przyciskiem — trzy", () => {
    const { container, rerender } = render(<PageHeaderSkeleton />);
    expect(container.querySelectorAll("[data-slot='skeleton']")).toHaveLength(2);

    rerender(<PageHeaderSkeleton withAction />);
    expect(container.querySelectorAll("[data-slot='skeleton']")).toHaveLength(3);
  });

  it("jest fragmentem: nie tworzy własnego regionu ładowania", () => {
    render(<PageHeaderSkeleton />);
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("PageSkeleton", () => {
  it.each(["list", "table", "grid", "detail", "dashboard"] as const)(
    "wariant %s: jeden region z aria-busy, nagłówek i treść",
    (variant) => {
      const { container } = render(<PageSkeleton variant={variant} />);

      // Zagnieżdżone części nie dokładają własnych regionów — czytnik słyszy jeden komunikat.
      expect(screen.getAllByRole("status")).toHaveLength(1);
      expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
      expect(container.querySelector("[data-skeleton-part='page-header']")).not.toBeNull();
      expect(container.querySelector(`[data-skeleton-variant='${variant}']`)).not.toBeNull();
      expect(rowsIn(container).length).toBeGreaterThan(0);
    },
  );

  it("domyślnie wariant listy z 5 wierszami", () => {
    const { container } = render(<PageSkeleton />);
    expect(container.querySelector("[data-skeleton-variant='list']")).not.toBeNull();
    expect(rowsIn(container)).toHaveLength(5);
  });
});

describe("ReportSkeleton", () => {
  it("domyślnie mówi „Generowanie raportu…” i ma kafelki oraz tabelę", () => {
    const { container } = render(<ReportSkeleton />);

    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByText("Generowanie raportu…")).toHaveClass("sr-only");
    // 3 kafelki + 5 wierszy tabeli.
    expect(rowsIn(container)).toHaveLength(8);
  });
});
