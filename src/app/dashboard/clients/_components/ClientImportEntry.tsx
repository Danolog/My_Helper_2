"use client";

import Link from "next/link";
import { FileUp } from "lucide-react";
import { useSalonRole } from "@/components/dashboard/role-provider";
import { Button } from "@/components/ui/button";
import { isClientImportEnabled } from "@/lib/features";

/**
 * Wejście do importu listy klientek z kartoteki (spec sekcja 3). Widzi je
 * tylko właścicielka i tylko przy włączonej fladze `isClientImportEnabled()`.
 */
export function ClientImportEntry() {
  const role = useSalonRole();
  if (role !== "owner" || !isClientImportEnabled()) return null;

  return (
    <Button asChild variant="outline" className="min-h-11" data-testid="client-import-entry">
      <Link href="/dashboard/clients/import">
        <FileUp aria-hidden="true" />
        Przenieś klientki
      </Link>
    </Button>
  );
}
