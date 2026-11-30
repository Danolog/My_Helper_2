"use client";

import { Badge } from "@/components/ui/badge";

interface MarginBadgeProps {
  margin: number;
}

/** Renders a colored Badge based on the profit margin level */
export function MarginBadge({ margin }: MarginBadgeProps) {
  if (margin >= 70)
    return (
      <Badge className="bg-success/15 text-success hover:bg-success/20">
        Wysoki zysk
      </Badge>
    );
  if (margin >= 50)
    return (
      <Badge className="bg-success/10 text-success hover:bg-success/15">
        Dobry zysk
      </Badge>
    );
  if (margin >= 30)
    return (
      <Badge className="bg-warning/15 text-warning hover:bg-warning/20">
        Średni zysk
      </Badge>
    );
  if (margin >= 0)
    return (
      <Badge className="bg-warning/15 text-warning hover:bg-warning/20">
        Niski zysk
      </Badge>
    );
  return (
    <Badge className="bg-destructive/15 text-destructive hover:bg-destructive/20">Strata</Badge>
  );
}
