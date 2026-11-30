"use client";

import { AlertTriangle } from "lucide-react";
import type { Product } from "../_types";

interface LowStockWarningProps {
  lowStockProducts: Product[];
}

export function LowStockWarning({ lowStockProducts }: LowStockWarningProps) {
  if (lowStockProducts.length === 0) return null;

  return (
    <div
      className="flex items-start gap-3 p-4 mb-6 rounded-lg border border-warning/40 bg-warning/10"
      data-testid="low-stock-warning"
    >
      <AlertTriangle className="h-5 w-5 text-warning mt-0.5 shrink-0" />
      <div>
        <p className="font-semibold text-warning">
          Niski stan magazynowy ({lowStockProducts.length})
        </p>
        <p className="text-sm text-warning mt-1">
          {lowStockProducts.map((p) => p.name).join(", ")}
        </p>
      </div>
    </div>
  );
}
