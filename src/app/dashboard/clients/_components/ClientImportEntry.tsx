"use client";

import Link from "next/link";
import { FileUp } from "lucide-react";
import { useClientImportEnabled } from "@/components/dashboard/client-import-flag-provider";
import { useSalonRole } from "@/components/dashboard/role-provider";
import { Button } from "@/components/ui/button";

/**
 * Wejście do importu listy klientek z kartoteki (spec sekcja 3). Widzi je
 * tylko właścicielka i tylko przy włączonej fladze importu — wartość liczy
 * serwer (`isClientImportEnabled()`) i podaje przez `ClientImportFlagProvider`.
 */
export function ClientImportEntry() {
  const role = useSalonRole();
  const enabled = useClientImportEnabled();
  if (role !== "owner" || !enabled) return null;

  return (
    <Button asChild variant="outline" className="min-h-11" data-testid="client-import-entry">
      <Link href="/dashboard/clients/import">
        <FileUp aria-hidden="true" />
        Przenieś klientki
      </Link>
    </Button>
  );
}
