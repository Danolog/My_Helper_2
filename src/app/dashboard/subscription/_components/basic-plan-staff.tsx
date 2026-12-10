"use client";

import { createContext, useContext } from "react";

/**
 * Salon ma więcej osób przyjmujących klientów, niż obejmuje plan Basic
 * (`staffOverBasicLimit` z `/api/subscriptions/current`): liczba osób i limit.
 * `null` — Basic można wybrać (limit nie obowiązuje albo nie jest przekroczony).
 */
export type StaffOverBasicLimit = { staff: number; limit: number };

const BasicPlanStaffContext = createContext<StaffOverBasicLimit | null>(null);

/**
 * Stan limitu osób dla wszystkich miejsc zakupu na stronie subskrypcji
 * (okres próbny, brak subskrypcji, anulowana) bez przekazywania go przez
 * każdą kartę po drodze.
 */
export function BasicPlanStaffProvider({
  value,
  children,
}: {
  value: StaffOverBasicLimit | null;
  children: React.ReactNode;
}) {
  return <BasicPlanStaffContext.Provider value={value}>{children}</BasicPlanStaffContext.Provider>;
}

export function useStaffOverBasicLimit(): StaffOverBasicLimit | null {
  return useContext(BasicPlanStaffContext);
}

/** Pole `staffOverBasicLimit` z odpowiedzi serwera; inna wartość niż poprawny obiekt → null. */
export function parseStaffOverBasicLimit(value: unknown): StaffOverBasicLimit | null {
  if (value === null || typeof value !== "object") return null;
  const { staff, limit } = value as { staff?: unknown; limit?: unknown };
  if (typeof staff !== "number" || typeof limit !== "number") return null;
  if (!Number.isInteger(staff) || !Number.isInteger(limit) || staff <= limit || limit < 0) return null;
  return { staff, limit };
}
