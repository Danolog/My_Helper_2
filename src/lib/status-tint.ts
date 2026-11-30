/**
 * Jedno źródło koloru statusu wizyty: kalendarz (STATUS_COLORS), ekran „Dziś” (STATUS_STYLES)
 * i portal klienta (STATUS_CONFIG) biorą stąd token i klasy, więc ta sama wizyta ma ten sam
 * kolor u salonu i u klienta (#588).
 *
 * Powierzchnia jest NIEPRZEZROCZYSTA (15% tokenu w --card), a nie bg-<token>/NN: plakietka bywa
 * małym tekstem na wierszu, który sam ma tintę, a przy dwóch warstwach przezroczystości kontrast
 * spada poniżej 4,5:1 w ciemnym motywie. hover: powtarza tło, bo warianty Badge niosą własne
 * hover:bg-* (default: primary/80), które twMerge inaczej zostawia.
 *
 * Wszystkie nazwy klas są pełnymi literałami: skaner Tailwind v4 czyta źródła jako tekst
 * i nie wylicza interpolacji, więc klasy sklejone z kawałków nie trafiłyby do CSS.
 * Kontrast: __tests__/lib/theme-contrast.test.ts; zgodność miejsc: status-styles-parity.test.ts.
 */
export type TintToken = "success" | "warning" | "info" | "destructive";
export type StatusToken = TintToken | "muted";
export type AppointmentStatus = "scheduled" | "confirmed" | "completed" | "cancelled" | "no_show";

export interface TintClasses {
  /** Nieprzezroczyste tło spoczynkowe. */
  surface: string;
  /** To samo tło po najechaniu (wypiera hover:bg-* wariantu Badge). */
  hover: string;
  /** Ramka plakietki (wariant outline). */
  border: string;
  /** Lewy pasek bloku w kalendarzu, pełny kolor tokenu. */
  bar: string;
  /** Kropka/próbka (legenda, tryb pracownika), pełny kolor tokenu. */
  dot: string;
  /** Kolor tekstu na powierzchni; obie pary są w teście kontrastu. */
  text: "text-foreground" | "text-muted-foreground";
}

export const TINT: Record<StatusToken, TintClasses> = {
  success: {
    surface: "bg-[color:color-mix(in_srgb,var(--success)_15%,var(--card))]",
    hover: "hover:bg-[color:color-mix(in_srgb,var(--success)_15%,var(--card))]",
    border: "border-success/40",
    bar: "border-l-success",
    dot: "bg-success",
    text: "text-foreground",
  },
  warning: {
    surface: "bg-[color:color-mix(in_srgb,var(--warning)_15%,var(--card))]",
    hover: "hover:bg-[color:color-mix(in_srgb,var(--warning)_15%,var(--card))]",
    border: "border-warning/40",
    bar: "border-l-warning",
    dot: "bg-warning",
    text: "text-foreground",
  },
  info: {
    surface: "bg-[color:color-mix(in_srgb,var(--info)_15%,var(--card))]",
    hover: "hover:bg-[color:color-mix(in_srgb,var(--info)_15%,var(--card))]",
    border: "border-info/40",
    bar: "border-l-info",
    dot: "bg-info",
    text: "text-foreground",
  },
  destructive: {
    surface: "bg-[color:color-mix(in_srgb,var(--destructive)_15%,var(--card))]",
    hover: "hover:bg-[color:color-mix(in_srgb,var(--destructive)_15%,var(--card))]",
    border: "border-destructive/40",
    bar: "border-l-destructive",
    dot: "bg-destructive",
    text: "text-foreground",
  },
  // --muted jest blisko tła strony, więc pasek i kropka biorą jego foreground, żeby były widoczne;
  // wyszarzenie wizyty niesie tekst muted i przekreślenie.
  muted: {
    surface: "bg-muted",
    hover: "hover:bg-muted",
    border: "border-border",
    bar: "border-l-muted-foreground",
    dot: "bg-muted-foreground",
    text: "text-muted-foreground",
  },
};

/** Status wizyty → token motywu. Jedyne miejsce tego mapowania w aplikacji. */
export const STATUS_TOKEN: Record<AppointmentStatus, StatusToken> = {
  scheduled: "warning",
  confirmed: "info",
  completed: "success",
  cancelled: "muted",
  no_show: "destructive",
};

/** Anulowana wizyta jest przekreślona wszędzie, gdzie pokazujemy jej plakietkę. */
const CANCELLED_MARK = "line-through";

// Składanie z CAŁYCH nazw klas (nie z ich kawałków) nie przeszkadza Tailwindowi:
// każda nazwa występuje dosłownie w TINT powyżej.
function surfaceClasses(status: AppointmentStatus): string {
  const t = TINT[STATUS_TOKEN[status]];
  const classes = [t.surface, t.hover, t.text];
  if (status === "cancelled") classes.push(CANCELLED_MARK);
  return classes.join(" ");
}

function badgeClasses(status: AppointmentStatus): string {
  return [surfaceClasses(status), TINT[STATUS_TOKEN[status]].border].join(" ");
}

/** Odznaka statusu bez ramki (ekran „Dziś”, Badge variant="secondary"). */
export const STATUS_SURFACE: Record<AppointmentStatus, string> = {
  scheduled: surfaceClasses("scheduled"),
  confirmed: surfaceClasses("confirmed"),
  completed: surfaceClasses("completed"),
  cancelled: surfaceClasses("cancelled"),
  no_show: surfaceClasses("no_show"),
};

/** Plakietka statusu wizyty z ramką (portal klienta, Badge variant="outline"). */
export const STATUS_BADGE: Record<AppointmentStatus, string> = {
  scheduled: badgeClasses("scheduled"),
  confirmed: badgeClasses("confirmed"),
  completed: badgeClasses("completed"),
  cancelled: badgeClasses("cancelled"),
  no_show: badgeClasses("no_show"),
};

function tintBadge(token: TintToken): string {
  const t = TINT[token];
  return [t.surface, t.hover, t.text, t.border].join(" ");
}

/** Plakietki innych statusów portalu (lista oczekujących, opinie) na tych samych tokenach. */
export const TINT_BADGE: Record<TintToken, string> = {
  success: tintBadge("success"),
  warning: tintBadge("warning"),
  info: tintBadge("info"),
  destructive: tintBadge("destructive"),
};
