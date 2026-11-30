"use client";

import { useState } from "react";
import { toast } from "sonner";
import { mutationFetch } from "@/lib/api-client";
import type { Product, ServiceProductLink } from "../_types";

interface UseProductLinksParams {
  serviceId: string;
  allProducts: Product[];
  onSuccess: () => Promise<void>;
}

export function useProductLinks({
  serviceId,
  allProducts,
  onSuccess,
}: UseProductLinksParams) {
  const [productLinkDialogOpen, setProductLinkDialogOpen] = useState(false);
  const [productLinkProductId, setProductLinkProductId] = useState("");
  const [productLinkQuantity, setProductLinkQuantity] = useState("1");
  const [savingProductLink, setSavingProductLink] = useState(false);

  const resetProductLinkForm = () => {
    setProductLinkProductId("");
    setProductLinkQuantity("1");
  };

  const handleSaveProductLink = async () => {
    if (!productLinkProductId) {
      toast.error("Wybierz produkt");
      return;
    }
    if (!productLinkQuantity || parseFloat(productLinkQuantity) <= 0) {
      toast.error("Podaj prawidłowa ilość");
      return;
    }

    setSavingProductLink(true);
    try {
      const res = await mutationFetch(`/api/services/${serviceId}/products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          productId: productLinkProductId,
          defaultQuantity: parseFloat(productLinkQuantity),
        }),
      });

      const data = await res.json();

      if (data.success) {
        const product = allProducts.find((p) => p.id === productLinkProductId);
        const productName = product ? product.name : "produkt";
        toast.success(
          data.updated
            ? `Ilość dla "${productName}" zaktualizowana`
            : `Produkt "${productName}" powiązany z usługą`,
        );
        resetProductLinkForm();
        setProductLinkDialogOpen(false);
        await onSuccess();
      } else {
        toast.error(data.error || "Nie udało się powiązać produktu");
      }
    } catch {
      toast.error("Błąd podczas wiązania produktu z usługą");
    } finally {
      setSavingProductLink(false);
    }
  };

  const handleDeleteProductLink = async (link: ServiceProductLink) => {
    const productName = link.productName || "ten produkt";

    if (
      !confirm(`Czy na pewno chcesz usunąć powiązanie z "${productName}"?`)
    ) {
      return;
    }

    try {
      const res = await mutationFetch(
        `/api/services/${serviceId}/products?linkId=${link.id}`,
        { method: "DELETE" },
      );

      const data = await res.json();

      if (data.success) {
        toast.success(`Powiązanie z "${productName}" usunięte`);
        await onSuccess();
      } else {
        toast.error(data.error || "Nie udało się usunąć powiązania");
      }
    } catch {
      toast.error("Błąd podczas usuwania powiązania");
    }
  };

  return {
    productLinkDialogOpen,
    setProductLinkDialogOpen,
    productLinkProductId,
    setProductLinkProductId,
    productLinkQuantity,
    setProductLinkQuantity,
    savingProductLink,
    resetProductLinkForm,
    handleSaveProductLink,
    handleDeleteProductLink,
  };
}
