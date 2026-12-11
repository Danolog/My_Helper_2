"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AI_ACCESS_REQUIRED_MESSAGE, aiDenialMessage } from "@/lib/ai/access-message";
import { mutationFetch } from "@/lib/api-client";
import { PLAN_UPGRADE_REQUIRED_CODE } from "@/lib/plan-access";
import type { ServiceDetail } from "../_types";

interface UseEditServiceParams {
  serviceId: string;
  service: ServiceDetail | null;
  salonId: string | null;
  onSuccess: () => Promise<void>;
}

export function useEditService({
  serviceId,
  service,
  onSuccess,
}: UseEditServiceParams) {
  const router = useRouter();

  // Edit service state
  const [editServiceDialogOpen, setEditServiceDialogOpen] = useState(false);
  const [editServiceName, setEditServiceName] = useState("");
  const [editServiceDescription, setEditServiceDescription] = useState("");
  const [editServicePrice, setEditServicePrice] = useState("");
  const [editServiceDuration, setEditServiceDuration] = useState("");
  const [editServiceIsActive, setEditServiceIsActive] = useState(true);
  const [savingService, setSavingService] = useState(false);
  const [editServiceErrors, setEditServiceErrors] = useState<
    Record<string, string>
  >({});

  // Delete service state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletingService, setDeletingService] = useState(false);

  // AI description generation state
  const [generatingDescription, setGeneratingDescription] = useState(false);

  const clearEditServiceError = (field: string) => {
    setEditServiceErrors((prev) => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const openEditServiceDialog = () => {
    if (!service) return;
    setEditServiceName(service.name);
    setEditServiceDescription(service.description || "");
    setEditServicePrice(parseFloat(service.basePrice).toString());
    setEditServiceDuration(service.baseDuration.toString());
    setEditServiceIsActive(service.isActive);
    setEditServiceErrors({});
    setEditServiceDialogOpen(true);
  };

  const handleSaveService = async () => {
    const errors: Record<string, string> = {};
    if (!editServiceName.trim()) {
      errors.name = "Wpisz nazwę usługi, np. Strzyżenie damskie";
    }
    if (!editServicePrice || parseFloat(editServicePrice) < 0) {
      errors.price = "Podaj cenę bazową w zł (wartość >= 0), np. 50.00";
    }
    if (!editServiceDuration || parseInt(editServiceDuration, 10) <= 0) {
      errors.duration = "Podaj czas trwania w minutach (> 0), np. 30";
    }
    setEditServiceErrors(errors);
    if (Object.keys(errors).length > 0) {
      toast.error("Popraw zaznaczone pola formularza");
      return;
    }

    setSavingService(true);
    try {
      const res = await mutationFetch(`/api/services/${serviceId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: editServiceName.trim(),
          description: editServiceDescription.trim() || null,
          basePrice: parseFloat(editServicePrice),
          baseDuration: parseInt(editServiceDuration, 10),
          isActive: editServiceIsActive,
        }),
      });

      const data = await res.json();

      if (data.success) {
        toast.success(`Usługa "${editServiceName.trim()}" zaktualizowana`);
        setEditServiceDialogOpen(false);
        await onSuccess();
      } else {
        toast.error(data.error || "Nie udało się zapisać usługi");
      }
    } catch {
      toast.error("Błąd podczas zapisywania usługi");
    } finally {
      setSavingService(false);
    }
  };

  const handleDeleteService = async () => {
    setDeletingService(true);
    try {
      const res = await mutationFetch(`/api/services/${serviceId}`, {
        method: "DELETE",
      });
      const data = await res.json();

      if (data.success) {
        toast.success(`Usługa "${service?.name}" została usunięta`);
        router.replace("/dashboard/services");
      } else {
        toast.error(data.error || "Nie udało się usunąć usługi");
      }
    } catch {
      toast.error("Błąd podczas usuwania usługi");
    } finally {
      setDeletingService(false);
      setDeleteDialogOpen(false);
    }
  };

  const handleGenerateDescription = async () => {
    if (!service) return;
    setGeneratingDescription(true);
    try {
      const res = await mutationFetch("/api/ai/content/generate-description", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          serviceName: editServiceName || service.name,
          categoryName: service.category?.name || undefined,
          basePrice: parseFloat(editServicePrice || service.basePrice),
          baseDuration: parseInt(
            editServiceDuration || service.baseDuration.toString(),
            10,
          ),
        }),
      });

      const data = await res.json();

      if (res.status === 403 && data.code === PLAN_UPGRADE_REQUIRED_CODE) {
        // Tekst serwera: brak subskrypcji albo funkcja spoza planu to różne
        // komunikaty tego samego kodu; własny tekst tylko, gdy serwer go nie podał.
        toast.error(aiDenialMessage(data, AI_ACCESS_REQUIRED_MESSAGE));
        return;
      }

      if (!res.ok || !data.success) {
        // Także 403 AI_DISABLED i 429 AI_LIMIT_REACHED: tekst serwera.
        toast.error(aiDenialMessage(data, "Nie udało się wygenerować opisu"));
        return;
      }

      setEditServiceDescription(data.description);
      toast.success("Opis wygenerowany przez AI");
    } catch {
      toast.error("Błąd podczas generowania opisu AI");
    } finally {
      setGeneratingDescription(false);
    }
  };

  return {
    editServiceDialogOpen,
    setEditServiceDialogOpen,
    editServiceName,
    setEditServiceName,
    editServiceDescription,
    setEditServiceDescription,
    editServicePrice,
    setEditServicePrice,
    editServiceDuration,
    setEditServiceDuration,
    editServiceIsActive,
    setEditServiceIsActive,
    savingService,
    editServiceErrors,
    clearEditServiceError,
    deleteDialogOpen,
    setDeleteDialogOpen,
    deletingService,
    generatingDescription,
    openEditServiceDialog,
    handleSaveService,
    handleDeleteService,
    handleGenerateDescription,
  };
}
