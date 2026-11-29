"use client";

import Link from "next/link";
import {
  ArrowLeft,
  Settings,
  Building2,
  CreditCard,
  Bell,
  Gift,
  Crown,
  Blocks,
  Link2,
  Sparkles,
} from "lucide-react";
import { useModules } from "@/components/dashboard/modules-provider";
import { RoleGate } from "@/components/dashboard/role-gate";
import { Button } from "@/components/ui/button";

const SETTINGS_ITEMS = [
  {
    label: "Moduly",
    description: "Wlacz tylko te funkcje, ktorych uzywasz w salonie",
    href: "/dashboard/settings/modules",
    icon: Blocks,
  },
  {
    label: "Dane salonu",
    description: "Nazwa, adres, telefon i typ dzialalnosci salonu",
    href: "/dashboard/settings/salon",
    icon: Building2,
  },
  {
    label: "Link do rezerwacji",
    description: "Krótki adres salonu i przycisk Zarezerwuj na Instagramie i Facebooku",
    href: "/dashboard/settings/booking-link",
    icon: Link2,
  },
  {
    label: "Płatności i zadatki",
    description: "Ustawienia płatności i zadatków salonu",
    href: "/dashboard/settings/payments",
    icon: CreditCard,
  },
  {
    label: "Powiadomienia",
    description: "Kanały powiadomień: przypomnienia SMS i potwierdzenia płatności",
    href: "/dashboard/settings/notifications",
    icon: Bell,
  },
  {
    label: "Funkcje AI",
    description: "Podsumowanie wizyty (AI): włączenie i dane wysyłane do Google",
    href: "/dashboard/settings/ai",
    icon: Sparkles,
  },
  {
    label: "Program lojalnosciowy",
    description: "Konfiguracja systemu punktow i nagrod dla klientow",
    href: "/dashboard/settings/loyalty",
    icon: Gift,
    moduleKey: "loyalty" as const,
  },
  {
    label: "Subskrypcja",
    description: "Zarzadzaj planem subskrypcji i platnosciami",
    href: "/dashboard/subscription",
    icon: Crown,
  },
];

export default function SettingsHubPage() {
  return (
    <RoleGate allow={["owner"]}>
      <SettingsHubPageInner />
    </RoleGate>
  );
}

function SettingsHubPageInner() {
  const modules = useModules();
  const items = SETTINGS_ITEMS.filter(
    (item) => !("moduleKey" in item) || modules[item.moduleKey],
  );

  return (
    <div className="container mx-auto p-6">
      <div className="flex items-center gap-4 mb-6">
        <Button variant="ghost" size="icon" asChild>
          <Link href="/dashboard">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Settings className="h-6 w-6 text-primary" />
            Ustawienia
          </h1>
          <p className="text-muted-foreground">
            Konfiguracja salonu i integracji
          </p>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {items.map((item) => {
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              className="p-5 border rounded-lg space-y-2 hover:bg-accent/50 transition-colors group"
            >
              <div className="flex items-center gap-3">
                <Icon className="h-5 w-5 text-primary shrink-0" />
                <h3 className="font-medium group-hover:text-primary transition-colors">
                  {item.label}
                </h3>
              </div>
              <p className="text-sm text-muted-foreground">
                {item.description}
              </p>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
