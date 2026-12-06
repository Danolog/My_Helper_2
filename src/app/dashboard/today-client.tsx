"use client";

import { useState, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import { Lock } from "lucide-react";
import { UserProfile } from "@/components/auth/user-profile";
import { DashboardBookingCard } from "@/components/dashboard/dashboard-booking-card";
import { DashboardDepositsPending } from "@/components/dashboard/dashboard-deposits-pending";
import { DashboardEmployeesToday } from "@/components/dashboard/dashboard-employees-today";
import { DashboardFirstSteps, DashboardFirstStepsPlaceholder } from "@/components/dashboard/dashboard-first-steps";
import { DashboardMovingCard } from "@/components/dashboard/dashboard-moving-card";
import { DashboardNextAppointment } from "@/components/dashboard/dashboard-next-appointment";
import { DashboardQuickActions } from "@/components/dashboard/dashboard-quick-actions";
import { DashboardSmsOutbox } from "@/components/dashboard/dashboard-sms-outbox";
import { DashboardStaffToday } from "@/components/dashboard/dashboard-staff-today";
import { DashboardStatsRow } from "@/components/dashboard/dashboard-stats-row";
import { DashboardTodayAppointments } from "@/components/dashboard/dashboard-today-appointments";
import { DashboardTrialBanner } from "@/components/dashboard/dashboard-trial-banner";
import { formatTodayHeading } from "@/components/dashboard/dashboard-types";
import type { DashboardStats, UserSalon } from "@/components/dashboard/dashboard-types";
import { SalonProfileBanner } from "@/components/dashboard/salon-profile-banner";
import { PageShell } from "@/components/layout/page-shell";
import { PageSkeleton } from "@/components/skeletons";
import { SlotAnnouncementCta } from "@/components/slot-announcements/slot-announcement-cta";
import { Skeleton } from "@/components/ui/skeleton";
import { markFirstStepsDone, useSalonSetup } from "@/hooks/use-salon-setup";
import { useSubscription } from "@/hooks/use-subscription";
import { canShowAiRecommendations } from "@/lib/ai/plan-ai-limits";
import { useSession } from "@/lib/auth-client";
import { computeFirstSteps } from "@/lib/dashboard-first-steps";

// Lazy-load AI recommendation components (only rendered for Pro plan users)
const DailyRecommendations = dynamic(
  () => import("@/components/dashboard/daily-recommendations").then((m) => ({ default: m.DailyRecommendations })),
  {
    loading: () => <Skeleton className="h-48 rounded-lg mb-6" />,
  },
);

const WeeklyRecommendations = dynamic(
  () => import("@/components/dashboard/weekly-recommendations").then((m) => ({ default: m.WeeklyRecommendations })),
  {
    loading: () => <Skeleton className="h-48 rounded-lg mb-6" />,
  },
);

// Ekran 1 kreatora (tylko konto bez salonu) ładowany na żądanie.
const SalonSetupScreen = dynamic(
  () => import("@/components/onboarding/salon-setup-screen").then((m) => ({ default: m.SalonSetupScreen })),
  {
    loading: () => (
      <div className="flex justify-center items-center h-64">
        <Skeleton className="h-64 w-full max-w-lg rounded-lg" />
      </div>
    ),
  },
);


/**
 * Treść ekranu „Dziś”. `wizardOn` (flaga `ONBOARDING_WIZARD` z serwera,
 * `page.tsx`) dostaje tylko ekran 1, gdy `/api/salons/mine` nie zwróci salonu.
 * `slotAnnouncementsOn` (flaga `SLOT_ANNOUNCEMENTS`) pokazuje wejście do
 * „Ogłoś okienko”.
 */
export default function TodayClient({
  wizardOn = false,
  slotAnnouncementsOn = false,
  marketingConsentOn = false,
}: {
  wizardOn?: boolean;
  slotAnnouncementsOn?: boolean;
  /** Flaga `OWNER_MARKETING_CONSENT` z serwera — pole zgody na ekranie 1. */
  marketingConsentOn?: boolean;
}) {
  const { data: session, isPending } = useSession();
  const { aiTier, readOnly, loading: planLoading } = useSubscription();
  const [salon, setSalon] = useState<UserSalon | null>(null);
  const [noSalon, setNoSalon] = useState(false);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);
  // Statystyki są tylko dla właścicielki; 403 = pracownik albo recepcja.
  const [staffView, setStaffView] = useState(false);

  // Fetch the user's salon, then dashboard stats
  useEffect(() => {
    const abortController = new AbortController();

    async function fetchSalonAndStats() {
      try {
        setStatsLoading(true);
        setStatsError(null);

        // Step 1: Fetch the user's salon
        const salonRes = await fetch("/api/salons/mine", { signal: abortController.signal });
        if (!salonRes.ok) {
          const err = await salonRes.json().catch(() => ({ error: "Błąd serwera" }));
          throw new Error(err.error || "Nie udało się pobrać salonu");
        }
        const salonJson = await salonRes.json();

        if (!salonJson.salon) {
          // User has no salon yet
          setNoSalon(true);
          setStatsLoading(false);
          return;
        }

        setSalon({
          id: salonJson.salon.id,
          name: salonJson.salon.name,
          address: salonJson.salon.address ?? null,
          phone: salonJson.salon.phone ?? null,
          slug: salonJson.salon.slug ?? null,
          createdAt: salonJson.salon.createdAt ?? null,
        });

        // Step 2: Fetch dashboard stats using the salon ID
        const res = await fetch(
          `/api/dashboard/stats?salonId=${salonJson.salon.id}`,
          { signal: abortController.signal }
        );
        if (res.status === 403) {
          setStaffView(true);
          return;
        }
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: "Błąd serwera" }));
          throw new Error(err.error || "Nie udało się pobrać statystyk");
        }
        const json = await res.json();
        if (json.success) {
          setStats(json.data);
        }
      } catch (e) {
        // Silently ignore aborted requests (component unmounted or deps changed)
        if (e instanceof Error && e.name === "AbortError") return;
        setStatsError(
          e instanceof Error ? e.message : "Wystąpił nieoczekiwany błąd"
        );
      } finally {
        setStatsLoading(false);
      }
    }

    if (session) {
      fetchSalonAndStats();
    }

    return () => abortController.abort();
  }, [session]);

  // Pierwsze kroki: wizyta z ostatnich 30 dni albo dziś wystarcza za
  // „pierwszą rezerwację”; inaczej hook sprawdza jeszcze wizyty od teraz.
  const hasRecentAppointments = stats
    ? stats.last30Days.totalAppointments > 0 || stats.todayAppointments.length > 0
    : null;
  // Salon z wizytami i pracownikami ma pierwsze kroki za sobą (wizyta wymaga
  // usługi i grafiku) — wtedy hook kroków nie wysyła żadnego zapytania.
  const isWorkingSalon = stats
    ? stats.last30Days.totalAppointments > 0 && stats.employeesToday.length > 0
    : false;
  const salonSetup = useSalonSetup(salon?.id ?? null, { hasRecentAppointments, isWorkingSalon });
  const firstSteps = useMemo(() => {
    if (!stats || !salonSetup.data) return null;
    return computeFirstSteps({
      servicesCount: salonSetup.data.servicesCount,
      employeeIds: stats.employeesToday.map((employee) => employee.id),
      scheduleEntriesCount: salonSetup.data.scheduleEntriesCount,
      hasAnyAppointment: Boolean(hasRecentAppointments) || salonSetup.data.hasUpcomingAppointment,
    });
  }, [stats, salonSetup.data, hasRecentAppointments]);
  const showFirstSteps = firstSteps?.isNewSalon === true;
  // Kroki jeszcze się liczą: rezerwujemy kolumnę, żeby lista wizyt nie skakała.
  const firstStepsPending = stats !== null && !salonSetup.skipped && salonSetup.loading;
  const reserveFirstStepsColumn = showFirstSteps || firstStepsPending;
  const allFirstStepsDone = firstSteps?.isNewSalon === false;
  const salonId = salon?.id ?? null;

  // Komplet kroków zapamiętujemy per salon — następne wejścia już nie pytają.
  useEffect(() => {
    if (allFirstStepsDone && salonId) markFirstStepsDone(salonId);
  }, [allFirstStepsDone, salonId]);

  if (isPending) {
    return (
      <PageSkeleton variant="dashboard" />
    );
  }

  if (!session) {
    return (
      <div className="container mx-auto px-4 py-12">
        <div className="max-w-3xl mx-auto text-center">
          <div className="mb-8">
            <Lock className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
            <h1 className="text-2xl font-bold mb-2">Protected Page</h1>
            <p className="text-muted-foreground mb-6">
              You need to sign in to access the dashboard
            </p>
          </div>
          <UserProfile />
        </div>
      </div>
    );
  }

  // User has no salon yet -- show inline salon creation
  if (noSalon && !statsLoading) {
    return <SalonSetupScreen wizardOn={wizardOn} marketingConsentOn={marketingConsentOn} />;
  }

  return (
    <PageShell title="Dziś" description={formatTodayHeading(new Date())} width="wide" titleTestId="dashboard-title">
      <DashboardTrialBanner />

      <SalonProfileBanner salon={salon} />

      {slotAnnouncementsOn && salon && <SlotAnnouncementCta />}

      {staffView ? (
        <DashboardStaffToday />
      ) : (
        <>
          <DashboardNextAppointment stats={stats} statsLoading={statsLoading} statsError={statsError} />

          {/* Nowy salon: kroki obok (komputer) albo nad (telefon) pustą listą wizyt */}
          <div
            className={
              reserveFirstStepsColumn ? "grid gap-x-6 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start" : undefined
            }
          >
            <DashboardTodayAppointments stats={stats} statsLoading={statsLoading} statsError={statsError} />
            {reserveFirstStepsColumn && (
              <div className="order-first lg:order-none">
                {showFirstSteps && firstSteps ? (
                  <DashboardFirstSteps progress={firstSteps} />
                ) : (
                  <DashboardFirstStepsPlaceholder />
                )}
              </div>
            )}
          </div>

          {/* Przeprowadzka (14 dni od założenia, flaga importu); krok z kodem QR prowadzi kotwicą do wizytówki niżej */}
          {!statsLoading && !planLoading && (
            <DashboardMovingCard createdAt={salon?.createdAt ?? null} readOnly={readOnly === true} />
          )}

          {!statsLoading && <DashboardBookingCard salon={salon} readOnly={readOnly === true} />}

          <DashboardStatsRow stats={stats} statsLoading={statsLoading} statsError={statsError} />
        </>
      )}

      {/* Tryb SMS „z telefonu salonu”: przypomnienia o jutrzejszych wizytach (pracownik: tylko własne) */}
      <DashboardSmsOutbox />

      <DashboardDepositsPending />

      {/* Rekomendacje AI to funkcja pełnego AI (trasy za requireProPlan): tylko przy aiTier full z serwera */}
      {canShowAiRecommendations(aiTier) && <DailyRecommendations />}
      {canShowAiRecommendations(aiTier) && <WeeklyRecommendations />}

      {!staffView && (
        <DashboardEmployeesToday stats={stats} statsLoading={statsLoading} statsError={statsError} />
      )}

      <DashboardQuickActions />
    </PageShell>
  );
}
