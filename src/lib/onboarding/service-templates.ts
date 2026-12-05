/**
 * Gotowe listy usług ekranu 3 kreatora („Co oferujesz?”, spec 1.1 sekcja 5).
 * Plik statyczny, bez bazy. Ceny puste — wpisuje je salon (rozstrzygnięcie c);
 * czasy to podpowiedź do przeglądu w pilotażu. Pierwsze
 * `PRESELECTED_TEMPLATE_COUNT` pozycji listy jest zaznaczonych na starcie.
 *
 * Branże bez listy („Inne” = `null`, `spa`, `medical`) zaczynają od drogi
 * „Ręcznie”.
 */
import type { SalonIndustryType } from "@/lib/salon-industry";

export interface ServiceTemplate {
  name: string;
  /** Czas w minutach (podpowiedź). */
  duration: number;
}

/** Ile pierwszych pozycji listy jest zaznaczonych na starcie. */
export const PRESELECTED_TEMPLATE_COUNT = 4;

const NAILS: readonly ServiceTemplate[] = [
  { name: "Manicure hybrydowy", duration: 60 },
  { name: "Manicure klasyczny", duration: 45 },
  { name: "Uzupełnienie żelu", duration: 120 },
  { name: "Pedicure hybrydowy", duration: 75 },
  { name: "Przedłużanie paznokci żelem", duration: 150 },
  { name: "Manicure żelowy na naturalnej płytce", duration: 90 },
  { name: "Manicure japoński", duration: 45 },
  { name: "Pedicure klasyczny", duration: 60 },
  { name: "Zdjęcie hybrydy lub żelu", duration: 30 },
  { name: "Zdobienie paznokci", duration: 15 },
];

const HAIR_SALON: readonly ServiceTemplate[] = [
  { name: "Strzyżenie damskie", duration: 45 },
  { name: "Strzyżenie męskie", duration: 30 },
  { name: "Koloryzacja odrostów", duration: 90 },
  { name: "Modelowanie", duration: 45 },
  { name: "Koloryzacja całych włosów", duration: 120 },
  { name: "Pasemka", duration: 150 },
  { name: "Balayage", duration: 180 },
  { name: "Strzyżenie dziecięce", duration: 30 },
  { name: "Keratynowe prostowanie", duration: 180 },
  { name: "Upięcie okolicznościowe", duration: 60 },
];

const BEAUTY_SALON: readonly ServiceTemplate[] = [
  { name: "Henna i regulacja brwi", duration: 30 },
  { name: "Laminacja brwi", duration: 45 },
  { name: "Lifting rzęs", duration: 60 },
  { name: "Oczyszczanie twarzy", duration: 60 },
  { name: "Regulacja brwi", duration: 15 },
  { name: "Henna rzęs", duration: 15 },
  { name: "Peeling kawitacyjny", duration: 45 },
  { name: "Zabieg nawilżający twarzy", duration: 60 },
  { name: "Depilacja woskiem — nogi", duration: 45 },
  { name: "Makijaż okolicznościowy", duration: 60 },
];

const BARBERSHOP: readonly ServiceTemplate[] = [
  { name: "Strzyżenie męskie", duration: 45 },
  { name: "Strzyżenie i broda", duration: 60 },
  { name: "Trymowanie brody", duration: 30 },
  { name: "Strzyżenie maszynką", duration: 30 },
  { name: "Golenie brzytwą", duration: 30 },
  { name: "Strzyżenie dziecięce", duration: 30 },
  { name: "Odsiwianie", duration: 30 },
];

/** Listy branż; branży spoza mapy lista nie przysługuje. */
export const SERVICE_TEMPLATES: Readonly<Partial<Record<SalonIndustryType, readonly ServiceTemplate[]>>> = {
  nails: NAILS,
  hair_salon: HAIR_SALON,
  beauty_salon: BEAUTY_SALON,
  barbershop: BARBERSHOP,
};

/** Lista branży albo `null` (Inne, `spa`, `medical`) — wtedy droga „Ręcznie”. */
export function serviceTemplatesFor(industryType: SalonIndustryType | null | undefined): readonly ServiceTemplate[] | null {
  if (!industryType) return null;
  return SERVICE_TEMPLATES[industryType] ?? null;
}
