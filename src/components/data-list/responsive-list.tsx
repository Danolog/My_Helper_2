"use client";

import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { ListSkeleton, TableSkeleton } from "@/components/skeletons";
import { useIsBelowMd } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";

export type ResponsiveListSortDirection = "asc" | "desc";

export interface ResponsiveListSort {
  key: string;
  direction: ResponsiveListSortDirection;
}

export interface ResponsiveListColumn<T> {
  /** Stały klucz kolumny; przy sortowaniu ten sam klucz trafia do `onSortChange`. */
  key: string;
  /** Nagłówek kolumny (`<th scope="col">`). */
  header: React.ReactNode;
  cell: (item: T) => React.ReactNode;
  /** Nagłówek tylko dla czytnika ekranu — np. kolumna z przyciskami akcji. */
  srOnlyHeader?: boolean;
  /**
   * Kolumnę da się sortować kliknięciem nagłówka. Działa tylko, gdy lista
   * dostaje `sort` i `onSortChange` — sortuje strona, nie komponent.
   */
  sortable?: boolean;
  align?: "left" | "right";
  /**
   * Kolumna drugorzędna: widoczna dopiero od tego progu. Między md a lg obok
   * treści stoi menu boczne, więc w tabeli mieszczą się tylko kolumny główne.
   */
  minBreakpoint?: ResponsiveListBreakpoint;
  /**
   * Kolumna przypięta do lewej krawędzi przy przewijaniu w poziomie — zwykle
   * pierwsza, żeby po przewinięciu było widać, czyj jest wiersz.
   */
  sticky?: boolean;
  className?: string;
}

export type ResponsiveListBreakpoint = "lg";

/** Wyróżnienie wiersza tokenem statusu (np. niski stan w magazynie). */
export type ResponsiveListRowTone = "warning";

/** Atrybuty wiersza tabeli: testy E2E szukają wierszy po tych samych id co kart. */
export interface ResponsiveListRowProps {
  "data-testid"?: string;
  /**
   * Tło wiersza z tokenu statusu. Ustawiane tu, a nie przez `className`,
   * bo przypięta komórka ma własne, nieprzezroczyste tło i musi dostać ten sam odcień.
   */
  tone?: ResponsiveListRowTone;
  className?: string;
}

export interface ResponsiveListProps<T> {
  items: T[];
  getKey: (item: T) => string;
  columns: ResponsiveListColumn<T>[];
  /** Karta na telefon (< md). */
  renderCard: (item: T) => React.ReactNode;
  /** Podpis tabeli dla czytnika ekranu (`<caption class="sr-only">`). */
  caption: string;
  /** Co pokazać przy pustej liście; bez tego komponent nic nie renderuje. */
  empty?: React.ReactNode;
  getRowProps?: (item: T) => ResponsiveListRowProps;
  sort?: ResponsiveListSort;
  onSortChange?: (sort: ResponsiveListSort) => void;
  /** Układ kart na telefonie; domyślnie pionowa lista. */
  cardsClassName?: string;
  className?: string;
  "data-testid"?: string;
}

const SORT_LABELS: Record<ResponsiveListSortDirection, string> = {
  asc: "rosnąco",
  desc: "malejąco",
};

/** Kliknięcie tej samej kolumny odwraca kierunek, innej — zaczyna od rosnącego. */
export function nextSort(current: ResponsiveListSort | undefined, key: string): ResponsiveListSort {
  if (current?.key === key) {
    return { key, direction: current.direction === "asc" ? "desc" : "asc" };
  }
  return { key, direction: "asc" };
}

/** `hidden` + `table-cell` od progu: kolumna znika z tabeli razem z nagłówkiem. */
export const COLUMN_BREAKPOINT_CLASS: Record<ResponsiveListBreakpoint, string> = {
  lg: "hidden lg:table-cell",
};

/**
 * Przypięta komórka musi mieć nieprzezroczyste tło (`bg-card`), inaczej
 * przewijane kolumny przeświecają spod niej.
 */
export const STICKY_CELL_CLASS = "sticky left-0 z-10 bg-card";

/** Tło całego wiersza dla danego tonu; hover zostaje w tym samym odcieniu. */
export const ROW_TONE_CLASS: Record<ResponsiveListRowTone, string> = {
  warning: "bg-warning/10 hover:bg-warning/15",
};

/**
 * Ten sam odcień w przypiętej komórce: półprzezroczysty gradient
 * (background-image) nałożony na jej `bg-card` (background-color).
 */
const STICKY_TONE_CLASS: Record<ResponsiveListRowTone, string> = {
  warning: "bg-linear-to-r from-warning/10 to-warning/10 group-hover:from-warning/15 group-hover:to-warning/15",
};

/** Przypięta komórka zwykłego wiersza: hover jak w reszcie wiersza (`bg-muted/50`). */
const STICKY_HOVER_CLASS = "group-hover:bg-linear-to-r group-hover:from-muted/50 group-hover:to-muted/50";

/** Klasy wspólne dla `<th>` i `<td>`, żeby nagłówek i komórki kolumny znikały i przypinały się razem. */
function columnLayoutClass<T>(column: ResponsiveListColumn<T>): string {
  return cn(
    column.minBreakpoint && COLUMN_BREAKPOINT_CLASS[column.minBreakpoint],
    column.sticky && STICKY_CELL_CLASS,
  );
}

/**
 * Pusta komórka: kreska jest tylko ozdobą, czytnik ekranu słyszy „Brak”.
 * (aria-label na zwykłym `<span>` bez roli czytniki pomijają.)
 */
export function EmptyCell({ className }: { className?: string }) {
  return (
    <span className={cn("text-muted-foreground", className)}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">Brak</span>
    </span>
  );
}

function SortIcon({ direction }: { direction: ResponsiveListSortDirection | null }) {
  const Icon = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowUpDown;
  return <Icon className={cn("h-3.5 w-3.5", !direction && "opacity-50")} aria-hidden="true" />;
}

function HeaderCell<T>({
  column,
  sort,
  onSortChange,
}: {
  column: ResponsiveListColumn<T>;
  sort: ResponsiveListSort | undefined;
  onSortChange: ((sort: ResponsiveListSort) => void) | undefined;
}) {
  const canSort = Boolean(column.sortable && onSortChange);
  const direction = sort?.key === column.key ? sort.direction : null;
  const alignRight = column.align === "right";

  return (
    <th
      scope="col"
      aria-sort={canSort ? (direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none") : undefined}
      className={cn(
        "px-3 py-2 font-medium first:pl-4 last:pr-4",
        alignRight ? "text-right" : "text-left",
        columnLayoutClass(column),
        column.className,
      )}
    >
      {column.srOnlyHeader ? (
        <span className="sr-only">{column.header}</span>
      ) : canSort ? (
        <button
          type="button"
          onClick={() => onSortChange?.(nextSort(sort, column.key))}
          className={cn(
            "inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            direction && "text-foreground",
            alignRight && "flex-row-reverse",
          )}
        >
          {column.header}
          <SortIcon direction={direction} />
          {direction && <span className="sr-only">, sortowanie {SORT_LABELS[direction]}</span>}
        </button>
      ) : (
        column.header
      )}
    </th>
  );
}

/**
 * Lista panelu w dwóch układach: na komputerze (≥ md) tabela z nagłówkami,
 * na telefonie karty. Renderuje się tylko jeden układ naraz (`useIsBelowMd`),
 * żeby `data-testid` i linki nie występowały w dokumencie podwójnie.
 * Serwer zakłada komputer, więc na komputerze tabela nie mruga kartami.
 *
 * Wiersz nie ma `onClick` — przejście do szczegółów daje link w komórce
 * (zwykle w pierwszej kolumnie), dostępny z klawiatury i czytnika ekranu.
 */
export function ResponsiveList<T>({
  items,
  getKey,
  columns,
  renderCard,
  caption,
  empty,
  getRowProps,
  sort,
  onSortChange,
  cardsClassName,
  className,
  "data-testid": testId,
}: ResponsiveListProps<T>) {
  const isBelowMd = useIsBelowMd();

  if (items.length === 0) {
    return empty ? <>{empty}</> : null;
  }

  if (isBelowMd) {
    return (
      <ul
        className={cn("space-y-3", cardsClassName, className)}
        data-layout="cards"
        data-testid={testId}
      >
        {items.map((item) => (
          <li key={getKey(item)}>{renderCard(item)}</li>
        ))}
      </ul>
    );
  }

  return (
    <div
      className={cn("overflow-x-auto rounded-lg border bg-card", className)}
      data-layout="table"
      data-testid={testId}
    >
      <table className="w-full text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b text-xs text-muted-foreground">
            {columns.map((column) => (
              <HeaderCell key={column.key} column={column} sort={sort} onSortChange={onSortChange} />
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const { className: rowClassName, tone, ...rowProps } = getRowProps?.(item) ?? {};
            return (
              <tr
                key={getKey(item)}
                {...rowProps}
                className={cn(
                  "group border-b transition-colors last:border-0 hover:bg-muted/50",
                  tone && ROW_TONE_CLASS[tone],
                  rowClassName,
                )}
              >
                {columns.map((column) => (
                  <td
                    key={column.key}
                    className={cn(
                      "px-3 py-2.5 align-middle first:pl-4 last:pr-4",
                      column.align === "right" && "text-right",
                      columnLayoutClass(column),
                      column.sticky && (tone ? STICKY_TONE_CLASS[tone] : STICKY_HOVER_CLASS),
                      column.className,
                    )}
                  >
                    {column.cell(item)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

interface ResponsiveListSkeletonProps {
  label: string;
  columns?: number;
  rows?: number;
  /** Awatar w szkielecie kart (telefon). */
  withAvatar?: boolean;
}

/** Szkielet w tym samym układzie co lista: tabela na komputerze, karty na telefonie. */
export function ResponsiveListSkeleton({ label, columns, rows, withAvatar }: ResponsiveListSkeletonProps) {
  const isBelowMd = useIsBelowMd();
  return isBelowMd ? (
    <ListSkeleton label={label} rows={rows} withAvatar={withAvatar} />
  ) : (
    <TableSkeleton label={label} columns={columns} rows={rows} />
  );
}
