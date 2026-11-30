/**
 * Plakietki statusu na tokenach motywu (--success, --warning, --info, --destructive).
 *
 * Tło jest NIEPRZEZROCZYSTE (color-mix z --card), a nie bg-<token>/NN: plakietka bywa małym
 * tekstem na wierszu, który sam ma tintę, a kontrast przy dwóch warstwach przezroczystości
 * spada poniżej 4,5:1 w ciemnym motywie. Test kontrastu czyta te klasy (theme-contrast.test.ts).
 */
export type TintToken = "success" | "warning" | "info" | "destructive";

function tintBadge(token: TintToken): string {
  return `bg-[color:color-mix(in_srgb,var(--${token})_15%,var(--card))] text-foreground border-${token}/40`;
}

export const TINT_BADGE: Record<TintToken, string> = {
  success: tintBadge("success"),
  warning: tintBadge("warning"),
  info: tintBadge("info"),
  destructive: tintBadge("destructive"),
};
