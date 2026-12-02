import { DemoSalonBanner } from "@/components/demo-salon-banner";
import { isDemoSalon } from "@/lib/demo-salon";

/**
 * Wspólny layout wizytówki salonu i jej podstron (rezerwacja, pracownik,
 * usługa, galeria). Jedyne zadanie: pasek salonu demonstracyjnego nad treścią.
 * `/s/<slug>` przekierowuje tutaj, więc krótki adres też go pokazuje.
 *
 * Rozpoznanie po id z adresu (bez odczytu bazy) przez `isDemoSalon`, które
 * przyjmuje każdy zapis uuid czytany przez Postgres (wielkość liter, klamry,
 * brak myślników) — tak jak w publicznych trasach API.
 */
export default async function SalonLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <>
      {isDemoSalon(id) && <DemoSalonBanner variant="public" />}
      {children}
    </>
  );
}
