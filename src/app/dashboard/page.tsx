"use client";

/**
 * Ekran „Dziś” panelu (`/dashboard`). Treść kliencka w `today-client.tsx`
 * (kreator 4.0, PR-1a: krok 1 — samo przeniesienie; w kroku 2 ta strona
 * staje się komponentem serwerowym z bramką kreatora).
 */
import TodayClient from "./today-client";

export default function DashboardPage() {
  return <TodayClient />;
}
