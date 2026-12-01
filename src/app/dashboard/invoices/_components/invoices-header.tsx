"use client";


export function InvoicesHeader() {
  return (
    <div className="flex items-center gap-4 mb-6">
      <div>
        <h1 className="text-3xl font-bold" data-testid="invoices-title">
          Historia faktur
        </h1>
        <p className="text-muted-foreground">
          Przeglądaj wszystkie wystawione faktury i rachunki
        </p>
      </div>
    </div>
  );
}
