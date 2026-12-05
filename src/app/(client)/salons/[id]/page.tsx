"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { PageSkeleton } from "@/components/skeletons";
import { FreeSlotsBar } from "@/components/slot-announcements/free-slots-bar";
import { Button } from "@/components/ui/button";
import { isModuleFrozen } from "@/lib/features";
import {
  DEFAULT_SALON_THEME,
  resolveSalonTheme,
  salonThemeStyle,
  type SalonThemeKey,
} from "@/lib/salon-themes";
import { SalonEmployees } from "./_components/SalonEmployees";
import { SalonGallery } from "./_components/SalonGallery";
import { SalonHeader } from "./_components/SalonHeader";
import { SalonReviews } from "./_components/SalonReviews";
import { SalonServices } from "./_components/SalonServices";
import { SalonVisitPanel } from "./_components/SalonVisitPanel";
import { SalonWorkingHours } from "./_components/SalonWorkingHours";
import { useSalonData } from "./_hooks/use-salon-data";
import { wizytowkaFont } from "./_lib/fonts";

/** Parametr podglądu motywu, jak w makietach 3.1: /salons/<id>?motyw=granat */
const THEME_PREVIEW_PARAM = "motyw";

/** Adres strony nie zmienia się bez nawigacji, więc subskrypcja nic nie robi. */
const subscribeToNothing = () => () => {};
const readThemePreview = () =>
  new URLSearchParams(window.location.search).get(THEME_PREVIEW_PARAM) ?? "";
const readThemePreviewOnServer = () => DEFAULT_SALON_THEME;

/**
 * Motyw wizytówki. Salon nie ma jeszcze pola na motyw (wybór wymaga migracji),
 * więc źródłem jest tylko podgląd `?motyw=`; bez niego — motyw domyślny.
 * window.location zamiast useSearchParams, żeby strona nie potrzebowała
 * granicy Suspense (ten sam wzór co use-booking-data); na serwerze i przy
 * hydratacji — motyw domyślny.
 */
function useSalonTheme(): SalonThemeKey {
  const requested = useSyncExternalStore(subscribeToNothing, readThemePreview, readThemePreviewOnServer);
  return resolveSalonTheme(requested);
}

export default function SalonProfilePage() {
  const {
    salonId,
    salon,
    loading,
    galleryPhotos,
    isFavorite,
    favoriteLoading,
    toggleFavorite,
  } = useSalonData();
  const theme = useSalonTheme();
  // Lista salonów zamrożona (`salonCatalog`) — bez linku powrotu do niej.
  const catalogOpen = !isModuleFrozen("salonCatalog");

  if (loading) {
    return (
      <PageSkeleton variant="detail" label="Ładowanie profilu salonu…" />
    );
  }

  if (!salon) {
    return (
      <div className="container mx-auto p-6">
        <div className="text-center py-12">
          <h2 className="text-xl font-semibold mb-2">Salon nie znaleziony</h2>
          {catalogOpen ? (
            <Button asChild>
              <Link href="/salons">Powrót do listy salonów</Link>
            </Button>
          ) : (
            <Button asChild>
              <Link href="/">Strona główna</Link>
            </Button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      data-motyw={theme}
      style={salonThemeStyle(theme)}
      className={`${wizytowkaFont.variable} bg-background text-foreground`}
      data-testid="salon-page"
    >
      {/* Dolny odstęp na telefonie: miejsce na przyklejony przycisk rezerwacji */}
      <div className="mx-auto max-w-5xl pb-10 sm:px-6 sm:pt-5 md:pb-16">
        {catalogOpen && (
          <div className="px-4 pt-3 pb-2 sm:px-0 sm:pt-0">
            <Button variant="ghost" size="sm" asChild>
              <Link href="/salons">
                <ArrowLeft aria-hidden="true" />
                Powrót do listy
              </Link>
            </Button>
          </div>
        )}

        <SalonHeader
          salon={salon}
          isFavorite={isFavorite}
          favoriteLoading={favoriteLoading}
          onToggleFavorite={toggleFavorite}
        />

        {/* Pasek okienek: bez wolnych godzin albo przy wyłączonej fladze nic nie renderuje. */}
        {salon.onlineBookingOpen !== false && (
          <div className="mt-6 px-4 sm:px-0">
            <FreeSlotsBar salonId={salonId} />
          </div>
        )}

        <div className="mt-8 grid gap-10 px-4 sm:px-0 md:grid-cols-[minmax(0,1fr)_340px] md:items-start">
          <div className="min-w-0 space-y-10">
            <SalonServices salon={salon} salonId={salonId} />
            <SalonGallery salonId={salonId} photos={galleryPhotos} />
            <SalonEmployees employees={salon.employees} salonId={salonId} />
            <SalonWorkingHours workingHours={salon.workingHours} />
            <SalonReviews averageRating={salon.averageRating} />
          </div>
          <SalonVisitPanel salon={salon} />
        </div>

        <p className="mt-12 text-center text-xs text-muted-foreground">
          Rezerwacje przez MyHelper
        </p>
      </div>
    </div>
  );
}
