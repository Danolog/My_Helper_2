"use client";

import { TINT_BADGE } from "@/lib/status-tint";
import {
  TrendingUp,
  TrendingDown,
  Minus,
  ArrowUpRight,
  ArrowDownRight,
  Sparkles,
} from "lucide-react";
import type { TrendDirection, Insight } from "../_types";

// ────────────────────────────────────────────────────────────
// TrendIcon — directional arrow for trend visualization
// ────────────────────────────────────────────────────────────

export function TrendIcon({ trend, size = 16 }: { trend: TrendDirection; size?: number }) {
  if (trend === "up") return <TrendingUp className="text-success" style={{ width: size, height: size }} />;
  if (trend === "down") return <TrendingDown className="text-destructive" style={{ width: size, height: size }} />;
  return <Minus className="text-muted-foreground" style={{ width: size, height: size }} />;
}

// ────────────────────────────────────────────────────────────
// TrendBadge — colored pill showing trend direction + percent
// ────────────────────────────────────────────────────────────

export function TrendBadge({ trend, percent }: { trend: TrendDirection; percent: number }) {
  const colors =
    trend === "up"
      ? TINT_BADGE.success
      : trend === "down"
      ? TINT_BADGE.destructive
      : "bg-muted text-muted-foreground";

  const icon =
    trend === "up" ? (
      <ArrowUpRight className="h-3 w-3" />
    ) : trend === "down" ? (
      <ArrowDownRight className="h-3 w-3" />
    ) : (
      <Minus className="h-3 w-3" />
    );

  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${colors}`}>
      {icon}
      {trend === "stable" ? "Stabilny" : `${percent > 0 ? "+" : ""}${percent}%`}
    </span>
  );
}

// ────────────────────────────────────────────────────────────
// InsightCard — colored card for a single AI insight
// ────────────────────────────────────────────────────────────

export function InsightCard({ insight }: { insight: Insight }) {
  const colors =
    insight.type === "positive"
      ? "border-l-success bg-success/10"
      : insight.type === "negative"
      ? "border-l-destructive bg-destructive/10"
      : "border-l-info bg-info/10";

  const icon =
    insight.type === "positive" ? (
      <TrendingUp className="h-4 w-4 text-success" />
    ) : insight.type === "negative" ? (
      <TrendingDown className="h-4 w-4 text-destructive" />
    ) : (
      <Sparkles className="h-4 w-4 text-info" />
    );

  return (
    <div className={`border-l-4 rounded-r-lg p-3 ${colors}`}>
      <div className="flex items-start gap-2">
        <div className="mt-0.5">{icon}</div>
        <p className="text-sm">{insight.message}</p>
      </div>
    </div>
  );
}
