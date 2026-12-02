"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BarChart3,
  DollarSign,
  Image,
  Video,
  TrendingUp,
  Loader2,
  Info,
  Sparkles,
} from "lucide-react";
import { ProPlanGate } from "@/components/subscription/pro-plan-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { aiDenialMessage } from "@/lib/ai/access-message";
import {
  AI_BUDGET_EXHAUSTED_MESSAGE,
  CHEAP_AI_FEATURES,
  type CheapAIFeature,
} from "@/lib/ai/plan-ai-limits";
import { PROVIDER_LABELS } from "@/lib/ai/provider-labels";

// ────────────────────────────────────────────────────────────
// Types
// ────────────────────────────────────────────────────────────

interface UsageStat {
  type: string;
  provider: string;
  count: number;
  estimatedCost: string;
  costPerUse: number;
}

/** Odpowiedź dla planu z pełnym AI (Pro): koszty i statystyki okresu. */
interface UsageResponse {
  success: boolean;
  tier: "full";
  period: string;
  startDate: string;
  usage: UsageStat[];
  totalMediaCost: string;
  note: string;
  /** Budżet miesiąca wykorzystany — bramka odmawia kolejnych wywołań (429). */
  limitReached?: boolean;
}

/**
 * Odpowiedź dla planu z tanimi funkcjami (Basic): sam licznik wywołań
 * w bieżącym miesiącu, bez żadnych kwot (sufit USD Basic nie jest
 * komunikowany salonowi).
 */
interface CheapUsageResponse {
  success: boolean;
  tier: "cheap";
  cheapCalls: number;
  cheapLimit: number;
  /** Kolejne wywołanie dostanie odmowę — także przy suficie przed limitem wywołań. */
  limitReached: boolean;
}

type ParsedUsage =
  | { kind: "cheap"; data: CheapUsageResponse }
  | { kind: "full"; data: UsageResponse };

/**
 * Rozpoznaje kształt odpowiedzi `GET /api/ai/usage` po poziomie AI. Nieznany
 * kształt to błąd czytelny dla użytkownika, a nie TypeError przy renderze.
 */
function parseUsageResponse(json: unknown): ParsedUsage {
  const body = (json ?? {}) as Record<string, unknown>;
  if (
    body.tier === "cheap" &&
    typeof body.cheapCalls === "number" &&
    typeof body.cheapLimit === "number"
  ) {
    return {
      kind: "cheap",
      data: {
        success: body.success === true,
        tier: "cheap",
        cheapCalls: body.cheapCalls,
        cheapLimit: body.cheapLimit,
        limitReached: body.limitReached === true,
      },
    };
  }
  if (Array.isArray(body.usage)) {
    return { kind: "full", data: body as unknown as UsageResponse };
  }
  throw new Error("Nieprawidłowa odpowiedź serwera");
}

// ────────────────────────────────────────────────────────────
// Display label maps
// ────────────────────────────────────────────────────────────

const TYPE_LABELS: Record<
  string,
  { label: string; icon: React.ComponentType<{ className?: string }> }
> = {
  image: { label: "Obrazy", icon: Image },
  // Tylko dane historyczne: wideo usunięte w B4 — etykieta dla starych wierszy.
  video: { label: "Wideo", icon: Video },
  banner: { label: "Banery", icon: Image },
  text: { label: "Tekst AI", icon: Sparkles },
};

/** Tanie funkcje AI liczone do miesięcznego limitu wywołań (Basic). */
const CHEAP_FEATURE_LABELS: Record<CheapAIFeature, string> = {
  search: "wyszukiwanie AI",
  generate_description: "opisy usług",
  photo_caption: "podpisy zdjęć",
};

const CHEAP_LIMIT_REACHED_TEXT =
  "Limit wywołań AI w tym miesiącu został wykorzystany. Limit odnowi się 1. dnia miesiąca.";

const PERIOD_LABELS: Record<string, string> = {
  week: "Ostatni tydzień",
  month: "Ostatni miesiąc",
  year: "Ostatni rok",
};

/**
 * Number of days in the selected period. Used for monthly cost projection.
 */
const PERIOD_DAYS: Record<string, number> = {
  week: 7,
  month: 30,
  year: 365,
};

// ────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────

function getTypeLabel(type: string) {
  return TYPE_LABELS[type]?.label ?? type;
}

function getTypeIcon(type: string) {
  return TYPE_LABELS[type]?.icon ?? Sparkles;
}

function getProviderLabel(provider: string) {
  return PROVIDER_LABELS[provider] ?? provider;
}

function formatCost(cost: string | number): string {
  const num = typeof cost === "string" ? parseFloat(cost) : cost;
  return `$${num.toFixed(2)}`;
}

// ────────────────────────────────────────────────────────────
// Basic: licznik „x / 100 w tym miesiącu”
// ────────────────────────────────────────────────────────────

function CheapUsageView({ data }: { data: CheapUsageResponse }) {
  // Serwer przycina licznik do limitu; tu drugi raz, żeby pasek nie wyszedł
  // poza 100% przy starszej odpowiedzi.
  const limit = Math.max(0, data.cheapLimit);
  const calls = Math.min(Math.max(0, data.cheapCalls), limit);
  const percent = limit > 0 ? Math.round((calls / limit) * 100) : 100;
  const featureList = CHEAP_AI_FEATURES.map((f) => CHEAP_FEATURE_LABELS[f]).join(", ");

  return (
    <div className="space-y-6" data-testid="ai-usage-cheap">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-medium text-muted-foreground">
            Wywołania AI w tym miesiącu
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="text-2xl font-bold" data-testid="ai-usage-cheap-counter">
            {calls} / {limit}
          </div>
          <div
            role="progressbar"
            aria-label="Wykorzystanie miesięcznego limitu wywołań AI"
            aria-valuemin={0}
            aria-valuemax={limit}
            aria-valuenow={calls}
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              className={data.limitReached ? "h-full bg-warning" : "h-full bg-primary"}
              style={{ width: `${data.limitReached ? 100 : percent}%` }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {calls} / {limit} w tym miesiącu
          </p>
        </CardContent>
      </Card>

      {data.limitReached && (
        <Card className="border-warning bg-warning/10" data-testid="ai-usage-limit-reached">
          <CardContent className="py-4 text-sm text-warning">
            {CHEAP_LIMIT_REACHED_TEXT}
          </CardContent>
        </Card>
      )}

      <Card className="border-dashed">
        <CardContent className="py-4">
          <div className="flex gap-3">
            <Info className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs text-muted-foreground">
              <p className="text-sm font-medium text-foreground">Co liczy się do limitu</p>
              <p>Do limitu liczą się: {featureList}.</p>
              <p>Poprawianie zdjęć nie liczy się do limitu.</p>
              <p>Licznik odnawia się 1. dnia każdego miesiąca.</p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ────────────────────────────────────────────────────────────
// Main content (wrapped by ProPlanGate)
// ────────────────────────────────────────────────────────────

function AIUsageContent() {
  const [period, setPeriod] = useState<string>("month");
  const [data, setData] = useState<UsageResponse | null>(null);
  const [cheap, setCheap] = useState<CheapUsageResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Wybór okresu dotyczy tylko kosztów (Pro). Pokazujemy go dopiero po
  // odpowiedzi z pełnym AI i nie chowamy przy przeładowaniu po zmianie okresu,
  // więc Basic nie widzi go ani w czasie ładowania, ani przy błędzie.
  const [showPeriod, setShowPeriod] = useState(false);

  const fetchUsage = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`/api/ai/usage?period=${period}`);
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        throw new Error(aiDenialMessage(body, `Błąd serwera (${res.status})`));
      }
      const parsed = parseUsageResponse(await res.json());
      if (parsed.kind === "cheap") {
        setCheap(parsed.data);
        setData(null);
        setShowPeriod(false);
      } else {
        setData(parsed.data);
        setCheap(null);
        setShowPeriod(true);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Nie udało się pobrać danych",
      );
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    fetchUsage();
  }, [fetchUsage]);

  // Derived values
  const totalItems = data
    ? data.usage.reduce((sum, u) => sum + u.count, 0)
    : 0;
  const totalCost = data ? parseFloat(data.totalMediaCost) : 0;
  const avgCost = totalItems > 0 ? totalCost / totalItems : 0;

  // Monthly cost projection based on current usage rate
  const periodDays = PERIOD_DAYS[period] ?? 30;
  const dailyRate = periodDays > 0 ? totalCost / periodDays : 0;
  const monthlyProjection = dailyRate * 30;

  // Find the most-used feature
  const mostUsed = data?.usage.reduce<UsageStat | null>((max, stat) => {
    if (!max || stat.count > max.count) return stat;
    return max;
  }, null);

  return (
    <div className="container mx-auto p-6">
      {/* Header */}
      <div className="flex items-center gap-4 mb-6">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/dashboard">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="flex-1">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <BarChart3 className="h-6 w-6 text-primary" />
            Zużycie AI
          </h1>
          <p className="text-muted-foreground">
            {cheap
              ? "Miesięczny limit wywołań funkcji AI"
              : showPeriod
                ? "Monitoring zużycia i szacowane koszty funkcji AI"
                : "Wykorzystanie funkcji AI w Twoim salonie"}
          </p>
        </div>
        {/* Licznik Basic jest miesięczny — wybór okresu dotyczy tylko kosztów */}
        {showPeriod && (
          <Select value={period} onValueChange={setPeriod}>
            <SelectTrigger className="w-[180px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="week">Ostatni tydzień</SelectItem>
              <SelectItem value="month">Ostatni miesiąc</SelectItem>
              <SelectItem value="year">Ostatni rok</SelectItem>
            </SelectContent>
          </Select>
        )}
      </div>

      {/* Loading state */}
      {loading && (
        <div className="flex items-center justify-center py-20">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      )}

      {/* Error state */}
      {error && !loading && (
        <Card className="border-destructive">
          <CardContent className="py-6 text-center text-destructive">
            <p>{error}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={fetchUsage}
            >
              Spróbuj ponownie
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Basic: licznik wywołań */}
      {cheap && !loading && !error && <CheapUsageView data={cheap} />}

      {/* Data loaded */}
      {data && !loading && !error && (
        <div className="space-y-6">
          {data.limitReached === true && (
            <Card className="border-warning bg-warning/10" data-testid="ai-usage-limit-reached">
              <CardContent className="py-4 text-sm text-warning">
                {AI_BUDGET_EXHAUSTED_MESSAGE}
              </CardContent>
            </Card>
          )}

          {/* Summary cards */}
          <div className="grid gap-4 md:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground">
                  Zapytania AI
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">{totalItems}</div>
                <p className="text-xs text-muted-foreground mt-1">
                  {PERIOD_LABELS[period] ?? period}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-1">
                  <DollarSign className="h-3.5 w-3.5" />
                  Szacowany koszt
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {formatCost(totalCost)}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Media + tekst AI
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm font-medium text-muted-foreground flex items-center gap-1">
                  <TrendingUp className="h-3.5 w-3.5" />
                  Prognoza miesięczna
                </CardTitle>
              </CardHeader>
              <CardContent>
                <div className="text-2xl font-bold">
                  {formatCost(monthlyProjection)}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Na podstawie bieżącego tempa zużycia
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Most used feature */}
          {mostUsed && (
            <Card className="bg-muted/30">
              <CardContent className="py-4 flex items-center gap-3">
                <Sparkles className="h-5 w-5 text-primary shrink-0" />
                <div>
                  <p className="text-sm font-medium">
                    Najczesciej uzywana funkcja:{" "}
                    <span className="text-primary">
                      {getTypeLabel(mostUsed.type)}
                    </span>{" "}
                    ({getProviderLabel(mostUsed.provider)})
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {mostUsed.count}{" "}
                    {mostUsed.count === 1
                      ? "uzycie"
                      : mostUsed.count < 5
                        ? "uzycia"
                        : "uzyc"}{" "}
                    &middot; {formatCost(mostUsed.estimatedCost)} łączny koszt
                  </p>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Usage breakdown */}
          <div>
            <h2 className="text-lg font-semibold mb-3">
              Szczegóły zużycia
            </h2>

            {data.usage.length === 0 ? (
              <Card>
                <CardContent className="py-10 text-center text-muted-foreground">
                  <BarChart3 className="h-10 w-10 mx-auto mb-3 opacity-30" />
                  <p>Brak danych o zużyciu w wybranym okresie.</p>
                  <p className="text-xs mt-1">
                    Korzystaj z funkcji AI, aby zobaczyć statystyki.
                  </p>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-3">
                {/* Column headers */}
                <div className="hidden md:grid md:grid-cols-5 gap-4 px-4 text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  <span>Typ</span>
                  <span>Dostawca</span>
                  <span className="text-right">Ilość</span>
                  <span className="text-right">Koszt/szt.</span>
                  <span className="text-right">Łączny koszt</span>
                </div>

                {data.usage.map((stat) => {
                  const Icon = getTypeIcon(stat.type);
                  return (
                    <Card key={`${stat.type}-${stat.provider}`}>
                      <CardContent className="py-3 px-4">
                        <div className="grid md:grid-cols-5 gap-2 md:gap-4 items-center">
                          {/* Type */}
                          <div className="flex items-center gap-2">
                            <Icon className="h-4 w-4 text-primary shrink-0" />
                            <span className="font-medium">
                              {getTypeLabel(stat.type)}
                            </span>
                          </div>

                          {/* Provider */}
                          <div>
                            <Badge variant="outline" className="text-xs">
                              {getProviderLabel(stat.provider)}
                            </Badge>
                          </div>

                          {/* Count */}
                          <div className="md:text-right">
                            <span className="md:hidden text-xs text-muted-foreground mr-1">
                              Ilość:
                            </span>
                            <span className="font-medium">{stat.count}</span>
                          </div>

                          {/* Cost per use */}
                          <div className="md:text-right">
                            <span className="md:hidden text-xs text-muted-foreground mr-1">
                              Koszt/szt.:
                            </span>
                            <span className="text-muted-foreground">
                              {stat.costPerUse === 0
                                ? "Bezplatne"
                                : formatCost(stat.costPerUse)}
                            </span>
                          </div>

                          {/* Total cost */}
                          <div className="md:text-right">
                            <span className="md:hidden text-xs text-muted-foreground mr-1">
                              Łączny:
                            </span>
                            <span className="font-semibold">
                              {formatCost(stat.estimatedCost)}
                            </span>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}

                {/* Total row */}
                <Card className="bg-muted/50 border-2">
                  <CardContent className="py-3 px-4">
                    <div className="grid md:grid-cols-5 gap-2 md:gap-4 items-center">
                      <div className="md:col-span-2 font-semibold">
                        Suma
                      </div>
                      <div className="md:text-right font-medium">
                        {totalItems}
                      </div>
                      <div className="md:text-right text-muted-foreground">
                        {totalItems > 0
                          ? `sr. ${formatCost(avgCost)}`
                          : "-"}
                      </div>
                      <div className="md:text-right font-bold text-lg">
                        {formatCost(totalCost)}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>
            )}
          </div>

          {/* Cost reference table */}
          <Card className="border-dashed">
            <CardContent className="py-4">
              <div className="flex gap-3">
                <Info className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" />
                <div className="space-y-3">
                  <div>
                    <p className="text-sm font-medium">
                      Informacje o kosztach
                    </p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {data.note}
                    </p>
                  </div>

                  <div>
                    <p className="text-xs font-medium text-muted-foreground mb-2">
                      Cennik referencyjny funkcji AI:
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-1 text-xs text-muted-foreground">
                      <span>Auto-podsumowanie: $0.002</span>
                      <span>Wglad w klienta: $0.004</span>
                      <span>Wyszukiwanie AI: $0.002</span>
                      <span>Powiadomienia AI: $0.001</span>
                      <span>Ulepszenie foto: $0 (serwer)</span>
                    </div>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────
// Page export — AI access gate (aiAvailable z serwera, nie plan)
// ────────────────────────────────────────────────────────────

export default function AIUsagePage() {
  return (
    <ProPlanGate
      featureName="Zużycie AI"
      featureDescription="Monitoruj zużycie funkcji AI w Twoim salonie."
      requiredTier="cheap"
      proBenefits={[
        "Podgląd kosztów funkcji AI w wybranym okresie",
        "Prognoza miesięczna na podstawie bieżącego zużycia",
        "Szczegółowy rozkład zużycia wg typu i dostawcy",
        "Cennik referencyjny wszystkich funkcji AI",
      ]}
    >
      <AIUsageContent />
    </ProPlanGate>
  );
}
