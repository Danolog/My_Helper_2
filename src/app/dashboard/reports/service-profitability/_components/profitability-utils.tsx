import { Badge } from "@/components/ui/badge";

export function getMarginColor(margin: number) {
  if (margin >= 70) return "text-success";
  if (margin >= 50) return "text-success";
  if (margin >= 30) return "text-warning";
  if (margin >= 0) return "text-warning";
  return "text-destructive";
}

export function getMarginBadge(margin: number) {
  if (margin >= 70)
    return (
      <Badge className="bg-success/15 text-success hover:bg-success/20">
        Wysoka
      </Badge>
    );
  if (margin >= 50)
    return (
      <Badge className="bg-success/10 text-success hover:bg-success/15">
        Dobra
      </Badge>
    );
  if (margin >= 30)
    return (
      <Badge className="bg-warning/15 text-warning hover:bg-warning/20">
        Średnia
      </Badge>
    );
  if (margin >= 0)
    return (
      <Badge className="bg-warning/15 text-warning hover:bg-warning/20">
        Niska
      </Badge>
    );
  return (
    <Badge className="bg-destructive/15 text-destructive hover:bg-destructive/20">
      Strata
    </Badge>
  );
}
