"use client";

import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";

export function FinanceHeader() {
  return (
    <>
      <BackLink {...BACK_TARGETS.results} className="mb-2" />
      <div className="flex items-center gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-bold">Finanse - Prowizje</h1>
          <p className="text-muted-foreground">
            Zarządzaj prowizjami pracowników
          </p>
        </div>
      </div>
    </>
  );
}
