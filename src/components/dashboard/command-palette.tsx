"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import {
  LayoutDashboard,
  Calendar,
  CalendarPlus,
  UserRound,
  Scissors,
  UserCog,
  Package,
  Bell,
  Image,
  Percent,
  Bot,
  BarChart3,
  FileText,
  CreditCard,
  Settings,
  Building2,
  DollarSign,
  TrendingUp,
  Users,
  Wallet,
  XCircle,
  CalendarRange,
  CalendarDays,
  Gift,
  Star,
  Clock,
  Ticket,
  Receipt,
  Brain,
  Loader2,
  PenTool,
  Lightbulb,
  Search,
  Sparkles,
} from "lucide-react";
import { useModules } from "@/components/dashboard/modules-provider";
import { usePlanScope } from "@/components/dashboard/plan-scope-provider";
import { useSalonRole } from "@/components/dashboard/role-provider";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { useAISearch } from "@/hooks/use-ai-search";
import { useSubscription } from "@/hooks/use-subscription";
import { BASIC_REPORT_SLUGS, isRouteEnabledForModules } from "@/lib/features";
import { isRouteAllowedForRole } from "@/lib/role-access";

/**
 * Stała linia przy polach, z których tekst personelu idzie do modelu AI bez
 * filtra: wyszukiwanie AI w tej palecie oraz czaty asystenta biznesowego
 * i analizy trendów. To informacja, nie blokada. Jedno źródło napisu dla
 * wszystkich tych pól; stoi tutaj, bo paleta jest wspólnym komponentem panelu.
 */
export const AI_STAFF_INPUT_NOTICE =
  "Treść trafia do Google (AI). Nie wpisuj informacji o zdrowiu ani danych kontaktowych klientów.";

interface CommandPage {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  /** Słowa dla wyszukiwarki, z polskimi znakami — kopię bez ogonków dokleja `commandSearchValue`. */
  keywords?: string[];
}

/** „Zużycie łączne” → „Zuzycie laczne”: bez znaków diakrytycznych (ł nie rozkłada się w NFD). */
function withoutDiacritics(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ł/g, "l")
    .replace(/Ł/g, "L");
}

/**
 * Tekst, po którym paleta (cmdk) dopasowuje pozycję: etykieta i słowa kluczowe,
 * a gdy mają polskie znaki — też ich kopia bez ogonków. Filtr cmdk zmienia tylko
 * wielkość liter, więc bez tej kopii zapytanie „uslugi” nie znalazłoby „Usługi”.
 */
export function commandSearchValue(page: Pick<CommandPage, "label" | "keywords">): string {
  const text = [page.label, ...(page.keywords ?? [])].join(" ");
  const folded = withoutDiacritics(text);
  return folded === text ? text : `${text} ${folded}`;
}

const NAV_PAGES: CommandPage[] = [
  { label: "Pulpit", href: "/dashboard", icon: LayoutDashboard },
  { label: "Kalendarz", href: "/dashboard/calendar", icon: Calendar },
  { label: "Wyniki", href: "/dashboard/results", icon: TrendingUp, keywords: ["raporty", "płatności", "rozliczenia"] },
  { label: "Rezerwacja", href: "/dashboard/booking", icon: CalendarPlus, keywords: ["wizyta", "termin"] },
  { label: "Klienci", href: "/dashboard/clients", icon: UserRound },
  { label: "Usługi", href: "/dashboard/services", icon: Scissors },
  { label: "Pracownicy", href: "/dashboard/employees", icon: UserCog, keywords: ["zespół", "grafik"] },
  { label: "Magazyn", href: "/dashboard/products", icon: Package, keywords: ["produkty", "stan"] },
  { label: "Powiadomienia", href: "/dashboard/notifications", icon: Bell, keywords: ["sms", "email", "push"] },
  { label: "Galeria", href: "/dashboard/gallery", icon: Image, keywords: ["zdjęcia", "portfolio"] },
  { label: "Promocje", href: "/dashboard/promotions", icon: Percent, keywords: ["rabat", "zniżka"] },
  { label: "Faktury", href: "/dashboard/invoices", icon: FileText },
  { label: "Subskrypcja", href: "/dashboard/subscription", icon: CreditCard, keywords: ["plan", "płatność"] },
  { label: "Opinie", href: "/dashboard/reviews", icon: Star, keywords: ["recenzje", "moderacja"] },
  { label: "Lista oczekujących", href: "/dashboard/waiting-list", icon: Clock },
  { label: "Kody promocyjne", href: "/dashboard/promo-codes", icon: Ticket, keywords: ["kupony", "rabat"] },
  { label: "Historia płatności", href: "/dashboard/payments", icon: Receipt },
  { label: "Prowizje", href: "/dashboard/finance", icon: DollarSign, keywords: ["wynagrodzenia"] },
];

const REPORT_PAGES: CommandPage[] = [
  { label: "Raporty", href: "/dashboard/reports", icon: BarChart3 },
  { label: "Przychody", href: "/dashboard/reports/revenue", icon: DollarSign },
  { label: "Materiały", href: "/dashboard/reports/materials", icon: Package },
  { label: "Rentowność usług", href: "/dashboard/reports/service-profitability", icon: TrendingUp },
  { label: "Zysk/Strata materiałów", href: "/dashboard/reports/materials-profitloss", icon: BarChart3 },
  { label: "Obciążenie pracowników", href: "/dashboard/reports/employee-occupancy", icon: Users },
  { label: "Popularność pracowników", href: "/dashboard/reports/employee-popularity", icon: Users },
  { label: "Wynagrodzenia", href: "/dashboard/reports/employee-payroll", icon: Wallet },
  { label: "Popularność usług", href: "/dashboard/reports/services-popularity", icon: Scissors },
  { label: "Efektywność promocji", href: "/dashboard/reports/promotions", icon: Percent },
  { label: "Anulacje", href: "/dashboard/reports/cancellations", icon: XCircle },
  { label: "Porównanie miesięczne", href: "/dashboard/reports/monthly-comparison", icon: CalendarRange },
  { label: "Porównanie roczne", href: "/dashboard/reports/yearly-comparison", icon: CalendarDays },
];

const SETTINGS_PAGES: CommandPage[] = [
  { label: "Ustawienia", href: "/dashboard/settings", icon: Settings },
  { label: "Dane salonu", href: "/dashboard/settings/salon", icon: Building2 },
  { label: "Płatności i zadatki", href: "/dashboard/settings/payments", icon: CreditCard },
  { label: "Powiadomienia (ustawienia)", href: "/dashboard/settings/notifications", icon: Bell, keywords: ["sms", "przypomnienia"] },
  { label: "Program lojalnościowy", href: "/dashboard/settings/loyalty", icon: Gift, keywords: ["punkty", "nagrody"] },
];

const AI_PAGES: CommandPage[] = [
  { label: "Asystent AI", href: "/dashboard/ai-assistant", icon: Bot },
  { label: "Asystent biznesowy", href: "/dashboard/ai-assistant/business", icon: Brain, keywords: ["chat", "czat", "rozmowa"] },
  { label: "Rekomendacje AI", href: "/dashboard/ai-recommendations", icon: Lightbulb },
  { label: "Generator treści", href: "/dashboard/content-generator", icon: PenTool },
  { label: "Zużycie AI", href: "/dashboard/ai-usage", icon: BarChart3, keywords: ["monitoring", "koszt", "limit"] },
];

const QUICK_ACTIONS: CommandPage[] = [
  { label: "Nowa wizyta", href: "/dashboard/booking", icon: CalendarPlus, keywords: ["rezerwacja", "umów"] },
  { label: "Dodaj klienta", href: "/dashboard/clients", icon: UserRound, keywords: ["nowy klient"] },
  { label: "Zarządzaj usługami", href: "/dashboard/services", icon: Scissors },
];

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const aiNoticeId = useId();
  const router = useRouter();
  const modules = useModules();
  const role = useSalonRole();
  const subscription = useSubscription();
  // Zakres planu z jednego odczytu panelu; pozycje Pro (magazyn, rabaty,
  // raporty zaawansowane) znikają dopiero przy znanym zakresie Basic.
  const planScope = usePlanScope();
  // Linia znika tylko, gdy serwer potwierdził brak dostępu do AI: wtedy
  // wyszukiwanie AI kończy się na bramce i tekst nie trafia do Google.
  // Ładowanie albo błąd odczytu = linia zostaje (ostrzeżenie na wyrost jest
  // bezpieczniejsze niż jego brak).
  const showAiNotice =
    subscription.loading || subscription.error !== null || subscription.aiAvailable;

  const isPageVisible = (page: CommandPage) => {
    if (!isRouteAllowedForRole(page.href, role)) return false;
    return isRouteEnabledForModules(page.href, modules, planScope);
  };
  const visibleNavPages = NAV_PAGES.filter(isPageVisible);
  const visibleReportPages = REPORT_PAGES.filter((page) => {
    if (!isPageVisible(page)) return false;
    const slug = page.href.slice("/dashboard/reports/".length);
    if (!page.href.startsWith("/dashboard/reports/") || !slug) return true;
    return BASIC_REPORT_SLUGS.includes(slug) || modules.reportsAdvanced;
  });
  const visibleSettingsPages = SETTINGS_PAGES.filter(isPageVisible);
  const visibleAiPages = AI_PAGES.filter(isPageVisible);

  // AI-powered natural language search (activates for queries > 3 words).
  // Wyłączone, gdy serwer potwierdził brak AI (`none`, także w czasie ładowania
  // i przy błędzie odczytu): bramka i tak odmówi, a paleta nawigacji nie
  // powinna pokazywać alertu o wyłączonym AI każdemu salonowi.
  const {
    results: aiResults,
    isSearching: aiSearching,
    description: aiDescription,
    error: aiError,
  } = useAISearch(search, { enabled: subscription.aiTier !== "none" });

  // Reset search when dialog reopens
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      setOpen(nextOpen);
      if (!nextOpen) {
        setSearch("");
      }
    },
    [],
  );

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "k") {
      e.preventDefault();
      setOpen((prev) => !prev);
    }
  }, []);

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  const navigateTo = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  return (
    <CommandDialog open={open} onOpenChange={handleOpenChange}>
      <CommandInput
        placeholder="Szukaj stron, raportów, ustawień..."
        value={search}
        onValueChange={setSearch}
        aria-describedby={showAiNotice ? aiNoticeId : undefined}
      />
      {showAiNotice && (
        <p id={aiNoticeId} className="border-b px-3 py-2 text-xs text-muted-foreground">
          {AI_STAFF_INPUT_NOTICE}
        </p>
      )}
      {/* Odmowa wyszukiwania AI (np. wykorzystany limit) zamiast „brak wyników” */}
      {aiError && (
        <p role="alert" className="border-b px-3 py-2 text-sm text-warning">
          {aiError}
        </p>
      )}
      <CommandList>
        {!aiError && <CommandEmpty>Nie znaleziono wyników.</CommandEmpty>}

        {/* AI Search Results — shown when the query is natural language (> 3 words) */}
        {(aiResults.length > 0 || aiSearching) && (
          <>
            <CommandGroup
              heading={
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-3 w-3" />
                  {aiSearching
                    ? "Szukanie AI..."
                    : `AI: ${aiDescription}`}
                </span>
              }
            >
              {aiResults.flatMap((group) =>
                group.items.map((item) => (
                  <CommandItem
                    key={`ai-${item.id}`}
                    value={`ai ${item.title} ${item.subtitle}`}
                    onSelect={() => navigateTo(item.href)}
                  >
                    <Sparkles className="mr-2 h-4 w-4 shrink-0 text-primary" />
                    <div className="flex flex-col">
                      <span>{item.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {item.subtitle}
                      </span>
                    </div>
                  </CommandItem>
                )),
              )}
              {aiSearching && (
                <CommandItem value="ai-loading" disabled>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Przeszukiwanie bazy danych...
                </CommandItem>
              )}
            </CommandGroup>
            <CommandSeparator />
          </>
        )}

        <CommandGroup heading="Szybkie akcje">
          {QUICK_ACTIONS.filter(isPageVisible).map((page) => {
            const Icon = page.icon;
            return (
              <CommandItem
                key={`quick-${page.href}`}
                value={commandSearchValue(page)}
                onSelect={() => navigateTo(page.href)}
              >
                <Icon className="mr-2 h-4 w-4 shrink-0" />
                {page.label}
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Nawigacja">
          {visibleNavPages.map((page) => {
            const Icon = page.icon;
            return (
              <CommandItem
                key={page.href}
                value={commandSearchValue(page)}
                onSelect={() => navigateTo(page.href)}
              >
                <Icon className="mr-2 h-4 w-4 shrink-0" />
                {page.label}
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Raporty">
          {visibleReportPages.map((page) => {
            const Icon = page.icon;
            return (
              <CommandItem
                key={page.href}
                value={commandSearchValue(page)}
                onSelect={() => navigateTo(page.href)}
              >
                <Icon className="mr-2 h-4 w-4 shrink-0" />
                {page.label}
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="Ustawienia">
          {visibleSettingsPages.map((page) => {
            const Icon = page.icon;
            return (
              <CommandItem
                key={page.href}
                value={commandSearchValue(page)}
                onSelect={() => navigateTo(page.href)}
              >
                <Icon className="mr-2 h-4 w-4 shrink-0" />
                {page.label}
              </CommandItem>
            );
          })}
        </CommandGroup>

        <CommandSeparator />

        <CommandGroup heading="AI">
          {visibleAiPages.map((page) => {
            const Icon = page.icon;
            return (
              <CommandItem
                key={page.href}
                value={commandSearchValue(page)}
                onSelect={() => navigateTo(page.href)}
              >
                <Icon className="mr-2 h-4 w-4 shrink-0" />
                {page.label}
              </CommandItem>
            );
          })}
        </CommandGroup>
      </CommandList>

      <div className="border-t px-3 py-2 text-xs text-muted-foreground flex items-center gap-1">
        <Search className="h-3 w-3" />
        <kbd className="pointer-events-none inline-flex h-5 select-none items-center gap-1 rounded border bg-muted px-1.5 font-mono text-[10px] font-medium text-muted-foreground">
          <span className="text-xs">⌘</span>K
        </kbd>
        <span>aby otworzyć</span>
      </div>
    </CommandDialog>
  );
}
