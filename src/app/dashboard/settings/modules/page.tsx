"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Blocks, Save, CheckCircle } from "lucide-react";
import { toast } from "sonner";
import { BACK_TARGETS, BackLink } from "@/components/dashboard/back-link";
import { usePlanScope } from "@/components/dashboard/plan-scope-provider";
import { PlanProAction } from "@/components/subscription/plan-feature-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useSalonId } from "@/hooks/use-salon-id";
import { mutationFetch } from "@/lib/api-client";
import {
  FROZEN_MODULES_NOTICE,
  TOGGLEABLE_MODULES,
  planFeatureForModule,
  type ModuleKey,
  type ModulesState,
} from "@/lib/features";
import { planAllows } from "@/lib/plan-access";

/** Oznaczenie modułu, którego plan salonu nie daje (Basic: magazyn, rabaty, raporty zaawansowane). */
const MODULE_PRO_ONLY_LABEL = "W planie Pro";

export default function ModulesSettingsPage() {
  const router = useRouter();
  // Salon zalogowanego uzytkownika przez /api/salons/mine (dziala tez dla
  // pracownikow i salonow bez adresu/telefonu) — NIE przez publiczny katalog
  // /api/salons, ktory odfiltrowuje niekompletne salony.
  const { salonId, loading: salonLoading } = useSalonId();
  const [modulesLoading, setModulesLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedSuccessfully, setSavedSuccessfully] = useState(false);
  const [modules, setModules] = useState<ModulesState | null>(null);
  // Zakres planu z serwera; null (ładowanie, błąd) = przełączniki jak przed planami.
  const planScope = usePlanScope();
  const isProOnly = (key: ModuleKey) => {
    const feature = planFeatureForModule(key);
    return planScope !== null && feature !== null && !planAllows(planScope, feature);
  };
  const hasProOnlyModule = TOGGLEABLE_MODULES.some((mod) => isProOnly(mod.key));

  // Fetch resolved modules state
  const fetchModules = useCallback(async () => {
    if (!salonId) return;
    try {
      setModulesLoading(true);
      const res = await fetch(`/api/salons/${salonId}/modules`);
      const data = await res.json();
      if (data.success) {
        setModules(data.data);
      } else {
        toast.error(data.error || "Nie udało się załadować ustawień");
      }
    } catch {
      toast.error("Nie udało się załadować ustawień");
    } finally {
      setModulesLoading(false);
    }
  }, [salonId]);

  useEffect(() => {
    if (salonId) {
      fetchModules();
    }
  }, [salonId, fetchModules]);

  const loading = salonLoading || (Boolean(salonId) && modulesLoading);

  const handleToggle = (key: ModuleKey, value: boolean) => {
    setModules((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  // Save modules
  const handleSave = async () => {
    if (!salonId || !modules) return;
    try {
      setSaving(true);
      const toggleable: Partial<Record<ModuleKey, boolean>> = {};
      for (const mod of TOGGLEABLE_MODULES) {
        toggleable[mod.key] = modules[mod.key];
      }

      const res = await mutationFetch(`/api/salons/${salonId}/modules`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modules: toggleable }),
      });
      const data = await res.json();
      if (data.success) {
        setModules(data.data);
        toast.success(data.message || "Ustawienia zapisane");
        setSavedSuccessfully(true);
        setTimeout(() => setSavedSuccessfully(false), 3000);
        // Odswiez layout dashboardu, zeby provider modulow i nawigacja
        // podniosly nowy stan (menu przefiltruje sie od razu).
        router.refresh();
      } else {
        toast.error(data.error || "Nie udało się zapisać ustawień");
      }
    } catch {
      toast.error("Błąd zapisu ustawień");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="container mx-auto p-6">
        <div className="flex justify-center items-center h-64">
          <p className="text-muted-foreground">Ładowanie ustawień...</p>
        </div>
      </div>
    );
  }

  if (!salonId) {
    return (
      <div className="container mx-auto p-6">
        <div className="max-w-3xl mx-auto text-center">
          <h1 className="text-2xl font-bold mb-2">Brak salonu</h1>
          <p className="text-muted-foreground">
            Nie znaleziono salonu. Utwórz salon, aby skonfigurować moduły.
          </p>
        </div>
      </div>
    );
  }

  if (!modules) {
    return (
      <div className="container mx-auto p-6">
        <div className="max-w-3xl mx-auto text-center">
          <h1 className="text-2xl font-bold mb-2">Błąd ładowania</h1>
          <p className="text-muted-foreground mb-4">
            Nie udało się załadować ustawień modułów.
          </p>
          <Button onClick={fetchModules}>Spróbuj ponownie</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 max-w-4xl">
      {/* Header */}
      <BackLink {...BACK_TARGETS.settings} className="mb-2" />
      <div className="flex items-center gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Blocks className="w-8 h-8 text-primary" />
            Moduły
          </h1>
          <p className="text-muted-foreground mt-1">
            Włącz tylko to, czego używasz — mniej pozycji w menu, prostszy panel
          </p>
        </div>
      </div>

      {/* Toggleable modules */}
      <div className="border border-border rounded-lg p-6 mb-6">
        <div className="space-y-1 divide-y divide-border">
          {TOGGLEABLE_MODULES.map((mod) => {
            // Moduł spoza planu: nie da się go włączyć (serwer odmówi), ale
            // włączony jeszcze w okresie próbnym da się wyłączyć.
            const proOnly = isProOnly(mod.key);
            return (
              <div
                key={mod.key}
                className="flex items-center justify-between gap-4 py-4 first:pt-0 last:pb-0"
              >
                <div>
                  <p className="font-medium flex flex-wrap items-center gap-2">
                    {mod.label}
                    {proOnly && (
                      <Badge variant="secondary" data-testid={`module-pro-only-${mod.label}`}>
                        {MODULE_PRO_ONLY_LABEL}
                      </Badge>
                    )}
                  </p>
                  <p className="text-sm text-muted-foreground">{mod.description}</p>
                </div>
                <Switch
                  checked={modules[mod.key]}
                  onCheckedChange={(checked) => handleToggle(mod.key, checked)}
                  disabled={proOnly && !modules[mod.key]}
                  aria-label={mod.label}
                />
              </div>
            );
          })}
        </div>
        {hasProOnlyModule && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            <p className="text-sm text-muted-foreground">
              Magazyn, rabaty i raporty zaawansowane są w planie Pro.
            </p>
            <PlanProAction />
          </div>
        )}
      </div>

      {FROZEN_MODULES_NOTICE && (
        <p
          className="text-sm text-muted-foreground mb-6"
          data-testid="frozen-modules-notice"
        >
          {FROZEN_MODULES_NOTICE}
        </p>
      )}

      {/* Save Button */}
      <div className="flex items-center justify-end">
        <Button onClick={handleSave} disabled={saving} size="lg">
          {saving ? (
            "Zapisywanie..."
          ) : savedSuccessfully ? (
            <>
              <CheckCircle className="w-4 h-4 mr-2" />
              Zapisano
            </>
          ) : (
            <>
              <Save className="w-4 h-4 mr-2" />
              Zapisz ustawienia
            </>
          )}
        </Button>
      </div>
    </div>
  );
}
