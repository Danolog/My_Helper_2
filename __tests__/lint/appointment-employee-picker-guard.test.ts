/**
 * Strażnik: wybór osoby do wizyty w panelu (nowa wizyta, edycja wizyty,
 * rezerwacja z panelu i pakietu, preferencja na liście oczekujących) bierze
 * listę przez `bookableEmployees` (`@/lib/employee-roles`). Przy włączonym
 * przełączniku planów recepcja nie przyjmuje klientów — serwer i tak odrzuci
 * wizytę u niej, więc panel nie może jej proponować. Przy wyłączonym
 * przełączniku `bookableEmployees` zwraca listę bez zmian.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const PICKERS = [
  "src/components/appointments/new-appointment-dialog.tsx",
  "src/components/appointments/edit-appointment-dialog.tsx",
  "src/app/dashboard/booking/_hooks/use-service-booking.ts",
  "src/app/dashboard/booking/_hooks/use-package-booking.ts",
  "src/app/dashboard/waiting-list/page.tsx",
];

describe("wybór osoby do wizyty w panelu bez recepcji", () => {
  it.each(PICKERS)("%s filtruje listę przez bookableEmployees", (file) => {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    expect(source).toContain("bookableEmployees(");
  });
});
