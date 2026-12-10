"use client";

import Link from "next/link";
import { CalendarPlus, Contact, Scissors, Users, BarChart3, Package, Zap } from "lucide-react";
import { useModules } from "@/components/dashboard/modules-provider";
import { usePlanScope } from "@/components/dashboard/plan-scope-provider";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { isRouteEnabledForModules } from "@/lib/features";

const INVENTORY_HREF = "/dashboard/products";

export function DashboardQuickActions() {
  // Ten sam filtr co menu: skrót do magazynu tylko przy włączonym module
  // i planie, który daje magazyn (na Basic nie poleca karty planu Pro).
  const showInventory = isRouteEnabledForModules(INVENTORY_HREF, useModules(), usePlanScope());
  return (
    <Card className="mb-6" data-testid="quick-actions">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Zap className="h-5 w-5 text-primary" />
          Szybkie akcje
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap gap-3">
          <Button asChild>
            <Link href="/dashboard/calendar">
              <CalendarPlus className="h-4 w-4 mr-2" />
              Nowa wizyta
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/dashboard/clients">
              <Contact className="h-4 w-4 mr-2" />
              Dodaj klienta
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/dashboard/services">
              <Scissors className="h-4 w-4 mr-2" />
              Zarządzaj usługami
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/dashboard/employees">
              <Users className="h-4 w-4 mr-2" />
              Pracownicy
            </Link>
          </Button>
          <Button variant="outline" asChild>
            <Link href="/dashboard/reports/revenue">
              <BarChart3 className="h-4 w-4 mr-2" />
              Raporty
            </Link>
          </Button>
          {showInventory && (
            <Button variant="outline" asChild>
              <Link href={INVENTORY_HREF}>
                <Package className="h-4 w-4 mr-2" />
                Magazyn
              </Link>
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
