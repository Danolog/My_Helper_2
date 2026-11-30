"use client";

import { useState, useEffect, useCallback } from "react";
import { useParams } from "next/navigation";
import { mutationFetch } from "@/lib/api-client";
import { useSession } from "@/lib/auth-client";
import { isModuleFrozen } from "@/lib/features";
import type { SalonDetail } from "../_types";
import type { GalleryPhoto } from "../gallery/_hooks/use-gallery-data";

export function useSalonData() {
  const params = useParams();
  const salonId = params.id as string;
  const { data: session } = useSession();
  const [salon, setSalon] = useState<SalonDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [isFavorite, setIsFavorite] = useState(false);
  const [favoriteLoading, setFavoriteLoading] = useState(false);
  const [galleryPhotos, setGalleryPhotos] = useState<GalleryPhoto[]>([]);

  const fetchSalon = useCallback(async () => {
    try {
      const res = await fetch(`/api/salons/${salonId}`);
      const json = await res.json();
      if (json.success) {
        setSalon(json.data);
      }
    } catch {
    } finally {
      setLoading(false);
    }
  }, [salonId]);

  const checkFavoriteStatus = useCallback(async () => {
    // Ulubione zamrożone (`favoriteSalons`): trasa odpowiada 404, nie pytamy.
    if (!session || isModuleFrozen("favoriteSalons")) return;
    try {
      const res = await fetch(
        `/api/favorites/salons/check?salonId=${salonId}`
      );
      const json = await res.json();
      if (json.success) {
        setIsFavorite(json.isFavorite);
      }
    } catch {
    }
  }, [session, salonId]);

  useEffect(() => {
    fetchSalon();
  }, [fetchSalon]);

  useEffect(() => {
    checkFavoriteStatus();
  }, [checkFavoriteStatus]);

  // Podgląd galerii na wizytówce: ten sam publiczny endpoint co pełna galeria.
  // Błąd albo pusta odpowiedź = sekcja z tekstem „nie dodał jeszcze zdjęć”,
  // strona salonu działa dalej.
  useEffect(() => {
    const controller = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/salons/${salonId}/gallery`, { signal: controller.signal });
        const json = await res.json();
        if (json.success && Array.isArray(json.data)) {
          setGalleryPhotos(json.data);
        }
      } catch {
      }
    })();
    return () => controller.abort();
  }, [salonId]);

  async function toggleFavorite() {
    if (!session) {
      alert("Zaloguj się, aby dodać salon do ulubionych");
      return;
    }

    setFavoriteLoading(true);
    try {
      if (isFavorite) {
        const res = await mutationFetch(`/api/favorites/salons?salonId=${salonId}`, {
          method: "DELETE",
        });
        const json = await res.json();
        if (json.success) {
          setIsFavorite(false);
        }
      } else {
        const res = await mutationFetch("/api/favorites/salons", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ salonId }),
        });
        const json = await res.json();
        if (json.success) {
          setIsFavorite(true);
        }
      }
    } catch {
    } finally {
      setFavoriteLoading(false);
    }
  }

  return {
    // Data
    salonId,
    salon,
    loading,
    galleryPhotos,

    // Favorites
    isFavorite,
    favoriteLoading,
    toggleFavorite,
  };
}
