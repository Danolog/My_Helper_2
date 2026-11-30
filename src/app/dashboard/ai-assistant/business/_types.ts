import { TINT_BADGE } from "@/lib/status-tint";

// ────────────────────────────────────────────────────────────
// Shared types and constants for the Business Assistant page
// ────────────────────────────────────────────────────────────

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  timestamp: Date;
}

export interface AnalyticsData {
  generatedAt: string;
  period: string;
  overview: {
    totalClients: number;
    totalEmployees: number;
    totalServices: number;
    newClientsThisMonth: number;
  };
  appointments: {
    last30Days: number;
    previous30Days: number;
    growthPercent: string;
    byStatus: Record<string, number>;
    cancellationRate: string;
  };
  revenue: {
    last30Days: number;
    previous30Days: number;
    growthPercent: string;
    currency: string;
  };
  topServices: { serviceName: string; servicePrice: string; count: number }[];
  topEmployees: {
    firstName: string;
    lastName: string;
    count: number;
  }[];
  reviews: {
    averageRating: string;
    totalReviews: number;
    recent: {
      rating: number;
      comment: string | null;
      status: string;
      createdAt: string;
    }[];
  };
  inventory: {
    lowStockProducts: {
      name: string;
      quantity: string;
      minQuantity: string | null;
      unit: string | null;
    }[];
    lowStockCount: number;
  };
}

export interface BusinessAlertData {
  id: string;
  severity: "critical" | "warning" | "info";
  category: string;
  title: string;
  problem: string;
  impact: string;
  suggestions: string[];
  metric: {
    label: string;
    current: number | string;
    previous: number | string;
    changePercent: number;
    unit: string;
  };
  actionHref?: string;
  actionLabel?: string;
}

export interface Suggestion {
  id: string;
  type: "warning" | "opportunity" | "action" | "insight";
  priority: "high" | "medium" | "low";
  title: string;
  description: string;
  metric?: string;
  actionLabel?: string;
  actionHref?: string;
}

export interface ReviewAlertData {
  id: string;
  reviewId: string;
  rating: number;
  comment: string | null;
  clientName: string;
  employeeName: string;
  serviceName: string;
  appointmentDate: string | null;
  createdAt: string;
  severity: "critical" | "warning";
  suggestedResponse: string;
  responseType: "ai" | "template";
}

// ────────────────────────────────────────────────────────────
// Style constants for alert severity levels
// ────────────────────────────────────────────────────────────

export const SEVERITY_STYLES: Record<
  string,
  {
    border: string;
    bg: string;
    icon: string;
    badge: string;
    badgeText: string;
  }
> = {
  critical: {
    border: "border-destructive/40",
    bg: "bg-destructive/10",
    icon: "text-destructive",
    badge: "bg-destructive text-destructive-foreground",
    badgeText: "Krytyczny",
  },
  warning: {
    border: "border-warning/40",
    bg: "bg-warning/10",
    icon: "text-warning",
    badge: "bg-warning text-warning-foreground",
    badgeText: "Ostrzezenie",
  },
  info: {
    border: "border-info/40",
    bg: "bg-info/10",
    icon: "text-info",
    badge: "bg-info text-info-foreground hover:bg-info",
    badgeText: "Informacja",
  },
};

export const DEFAULT_SEVERITY_STYLE = {
  border: "border-info/40",
  bg: "bg-info/10",
  icon: "text-info",
  badge: "bg-info text-info-foreground hover:bg-info",
  badgeText: "Informacja",
};

// ────────────────────────────────────────────────────────────
// Style constants for suggestion types and priorities
// ────────────────────────────────────────────────────────────

// Znaczenie, nie stary kolor: "warning" = ostrzeżenie (bursztyn, jak SEVERITY_STYLES.warning),
// "insight" = informacja (info). "action" też jest info — typy nie mają osobnego tokenu,
// a rozróżnia je ikona; decyzja o odrębnym kolorze akcji należy do Mili.
export const SUGGESTION_COLORS: Record<string, string> = {
  warning: "border-warning/40 bg-warning/10",
  opportunity:
    "border-success/40 bg-success/10",
  action:
    "border-info/40 bg-info/10",
  insight:
    "border-info/40 bg-info/10",
};

export const SUGGESTION_ICON_COLORS: Record<string, string> = {
  warning: "text-warning",
  opportunity: "text-success",
  action: "text-info",
  insight: "text-info",
};

export const PRIORITY_BADGES: Record<string, string> = {
  high: TINT_BADGE.destructive,
  medium:
    TINT_BADGE.warning,
  low: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400",
};

export const PRIORITY_LABELS: Record<string, string> = {
  high: "Wysoki",
  medium: "Średni",
  low: "Niski",
};

// ────────────────────────────────────────────────────────────
// Suggested prompts for the AI chat
// ────────────────────────────────────────────────────────────

export const SUGGESTED_PROMPTS = [
  "Jak wygląda wydajność mojego salonu?",
  "Które usługi są najpopularniejsze?",
  "Jak mogę zwiększyć przychody?",
  "Jaki jest wskaźnik anulacji i jak go poprawić?",
  "Jakie są aktualne trendy w mojej branży?",
  "Jak wypadam na tle konkurencji i jak się wyróżniać?",
];
