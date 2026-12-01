/**
 * Wygląd komunikatu o okresie próbnym (baner na stronie głównej panelu i ramka
 * w panelu subskrypcji) na tokenach motywu: jasny „Pracownia” i ciemny „Wieczór”.
 *
 * - zwykły stan: terakotowa powierzchnia --primary/15 (odcina się od tła strony,
 *   samo --accent zlewało się z nim) z tekstem --accent-foreground i paskiem z lewej;
 * - ostatnie dni (`isNearEnd`): wyspa --warning/10 z grubą ramką --warning,
 *   nagłówek w kolorze ostrzeżenia, treść w --foreground — wyraźniejsza niż zwykły stan.
 *
 * Kontrast par tekst/tło (≥ 4,5:1 w obu motywach) sprawdza
 * __tests__/lib/theme-contrast.test.ts, który czyta te klasy.
 */
export interface TrialTone {
  /** Tło, ramka i lewy pasek kontenera. */
  surface: string;
  /** Ikona przy nagłówku. */
  icon: string;
  /** Nagłówek z liczbą dni. */
  title: string;
  /** Zdania pod nagłówkiem (opis, daty, cena). */
  body: string;
  /** Wypełnienie paska postępu okresu próbnego. */
  progress: string;
}

export const TRIAL_TONES = {
  normal: {
    surface: "bg-primary/15 border border-primary/50 border-l-4 border-l-primary",
    icon: "text-primary",
    title: "text-accent-foreground",
    body: "text-accent-foreground",
    progress: "bg-primary",
  },
  nearEnd: {
    surface: "bg-warning/10 border-2 border-warning border-l-4",
    icon: "text-warning",
    title: "text-warning",
    body: "text-foreground",
    progress: "bg-warning",
  },
} as const satisfies Record<string, TrialTone>;

/** Ton komunikatu dla liczby dni do końca okresu próbnego (ostatnie 3 dni = ostrzeżenie). */
export function trialTone(isNearEnd: boolean): TrialTone {
  return isNearEnd ? TRIAL_TONES.nearEnd : TRIAL_TONES.normal;
}
