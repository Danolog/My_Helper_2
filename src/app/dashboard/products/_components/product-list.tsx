"use client";

import Link from "next/link";
import { AlertTriangle, Edit, History, Package, Trash2 } from "lucide-react";
import { ResponsiveList } from "@/components/data-list/responsive-list";
import type {
  ResponsiveListColumn,
  ResponsiveListSort,
  ResponsiveListSortDirection,
} from "@/components/data-list/responsive-list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { cn } from "@/lib/utils";
import { ProductCard } from "./product-card";
import type { Product } from "../_types";

/** Kolumny, które da się sortować — te same klucze co w wartościach `sortBy` (np. "name-asc"). */
const SORTABLE_KEYS = ["name", "category", "quantity", "price"] as const;

/** "quantity-desc" → { key: "quantity", direction: "desc" }; nieznana wartość → brak strzałki. */
export function parseProductSort(sortBy: string): ResponsiveListSort | undefined {
  const separator = sortBy.lastIndexOf("-");
  const key = sortBy.slice(0, separator);
  const direction = sortBy.slice(separator + 1);
  if (!(SORTABLE_KEYS as readonly string[]).includes(key)) return undefined;
  if (direction !== "asc" && direction !== "desc") return undefined;
  return { key, direction: direction as ResponsiveListSortDirection };
}

function stockInfo(product: Product) {
  const qty = parseFloat(product.quantity || "0");
  const minQty = product.minQuantity ? parseFloat(product.minQuantity) : null;
  return { qty, minQty, isLowStock: minQty !== null && qty <= minQty, unit: product.unit || "szt." };
}

function buildProductColumns(
  onEdit: (product: Product) => void,
  onDelete: (product: Product) => void,
): ResponsiveListColumn<Product>[] {
  return [
    {
      key: "name",
      header: "Produkt",
      sortable: true,
      cell: (product) => (
        <Link
          href={`/dashboard/products/${product.id}`}
          className="font-medium hover:text-primary hover:underline underline-offset-4"
          data-testid="product-name"
        >
          {product.name}
        </Link>
      ),
    },
    {
      key: "category",
      header: "Kategoria",
      sortable: true,
      cell: (product) =>
        product.category ? (
          <Badge variant="secondary" className="text-xs">
            {product.category}
          </Badge>
        ) : (
          <span className="text-muted-foreground" aria-label="Brak">—</span>
        ),
    },
    {
      key: "quantity",
      header: "Stan",
      sortable: true,
      align: "right",
      className: "whitespace-nowrap tabular-nums",
      cell: (product) => {
        const { qty, isLowStock, unit } = stockInfo(product);
        return (
          <span
            className={cn("font-medium", isLowStock && "text-orange-600")}
            data-testid="product-quantity"
          >
            {qty} {unit}
            {isLowStock && (
              <AlertTriangle
                className="inline h-3.5 w-3.5 ml-1 text-orange-500"
                aria-label="Niski stan"
              />
            )}
          </span>
        );
      },
    },
    {
      key: "minQuantity",
      header: "Min. stan",
      align: "right",
      className: "whitespace-nowrap tabular-nums text-muted-foreground",
      cell: (product) => {
        const { minQty, unit } = stockInfo(product);
        return minQty !== null ? `${minQty} ${unit}` : <span aria-label="Brak">—</span>;
      },
    },
    {
      key: "price",
      header: "Cena/jedn.",
      sortable: true,
      align: "right",
      className: "whitespace-nowrap tabular-nums",
      cell: (product) =>
        product.pricePerUnit ? (
          `${parseFloat(product.pricePerUnit).toFixed(2)} zł`
        ) : (
          <span className="text-muted-foreground" aria-label="Brak">—</span>
        ),
    },
    {
      key: "actions",
      header: "Akcje",
      srOnlyHeader: true,
      align: "right",
      cell: (product) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-muted-foreground hover:text-primary"
            asChild
          >
            <Link
              href={`/dashboard/products/${product.id}`}
              aria-label="Historia zużycia"
              title="Historia zużycia"
              data-testid={`usage-history-${product.id}`}
            >
              <History className="h-4 w-4" aria-hidden="true" />
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={() => onEdit(product)}
            aria-label={`Edytuj produkt ${product.name}`}
            data-testid={`edit-product-${product.id}`}
          >
            <Edit className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 text-destructive"
            onClick={() => onDelete(product)}
            aria-label={`Usuń produkt ${product.name}`}
            data-testid={`delete-product-${product.id}`}
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      ),
    },
  ];
}

interface ProductListProps {
  filteredProducts: Product[];
  totalCount: number;
  onEdit: (product: Product) => void;
  onDelete: (product: Product) => void;
  /** Bieżące sortowanie z filtrów (np. "name-asc"); nagłówki tabeli je zmieniają. */
  sortBy?: string;
  onSortChange?: (sortBy: string) => void;
}

export function ProductList({
  filteredProducts,
  totalCount,
  onEdit,
  onDelete,
  sortBy,
  onSortChange,
}: ProductListProps) {
  if (filteredProducts.length === 0) {
    return (
      <EmptyState
        icon={Package}
        title={totalCount === 0 ? "Brak produktów" : "Brak wyników"}
        description={
          totalCount === 0
            ? "Dodaj pierwszy produkt do magazynu."
            : "Zmień kryteria wyszukiwania."
        }
      />
    );
  }

  const sort = sortBy ? parseProductSort(sortBy) : undefined;

  return (
    <ResponsiveList
      items={filteredProducts}
      getKey={(product) => product.id}
      columns={buildProductColumns(onEdit, onDelete)}
      renderCard={(product) => (
        <ProductCard product={product} onEdit={onEdit} onDelete={onDelete} />
      )}
      caption="Produkty w magazynie"
      getRowProps={(product) =>
        stockInfo(product).isLowStock
          ? { "data-testid": `product-card-${product.id}`, className: "bg-orange-50/60 dark:bg-orange-950/20" }
          : { "data-testid": `product-card-${product.id}` }
      }
      {...(sort ? { sort } : {})}
      {...(onSortChange
        ? { onSortChange: (next: ResponsiveListSort) => onSortChange(`${next.key}-${next.direction}`) }
        : {})}
      cardsClassName="grid grid-cols-1 gap-4 space-y-0"
      data-testid="products-grid"
    />
  );
}
