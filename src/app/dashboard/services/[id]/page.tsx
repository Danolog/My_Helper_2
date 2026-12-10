"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { Lock } from "lucide-react";
import { RoleGate } from "@/components/dashboard/role-gate";
import { PageSkeleton } from "@/components/skeletons";
import { useSalonId } from "@/hooks/use-salon-id";
import { useSession } from "@/lib/auth-client";
import { EmployeeAssignmentCard } from "./_components/employee-assignment-card";
import { EmployeePricingCard } from "./_components/employee-pricing-card";
import { GalleryPhotosCard } from "./_components/gallery-photos-card";
import { LinkedProductsCard } from "./_components/linked-products-card";
import { ServiceDetailsCard } from "./_components/service-details-card";
import { ServiceHeader } from "./_components/service-header";
import { VariantsCard } from "./_components/variants-card";
import { useEditService } from "./_hooks/use-edit-service";
import { useEmployeePricing } from "./_hooks/use-employee-pricing";
import { useProductLinks } from "./_hooks/use-product-links";
import { useServiceData } from "./_hooks/use-service-data";
import { useVariantForm } from "./_hooks/use-variant-form";

const EditServiceDialog = dynamic(() => import("./_components/edit-service-dialog").then((m) => m.EditServiceDialog));

// Tak jak lista usług: szczegóły (ceny, przypisania, produkty) tylko dla
// właściciela. Hooki danych żyją w komponencie wewnętrznym, więc przy odmowie
// strona nie wysyła żadnego zapytania do API.
export default function ServiceDetailPage() {
  return (
    <RoleGate allow={["owner"]}>
      <ServiceDetailPageInner />
    </RoleGate>
  );
}

function ServiceDetailPageInner() {
  const params = useParams();
  const serviceId = params.id as string;
  const { data: session, isPending } = useSession();
  const { salonId, loading: salonLoading } = useSalonId();

  // Data fetching
  const {
    service,
    loading,
    assignedEmployeeIds,
    setAssignedEmployeeIds,
    employeePrices,
    allEmployees,
    serviceProductLinks,
    allProducts,
    inventoryAvailable,
    galleryPhotos,
    refetchService,
    refetchEmployeePrices,
    refetchServiceProductLinks,
  } = useServiceData({ serviceId, salonId });

  // Variant form
  const variantForm = useVariantForm({
    serviceId,
    onSuccess: refetchService,
  });

  // Edit service form
  const editService = useEditService({
    serviceId,
    service,
    salonId,
    onSuccess: refetchService,
  });

  // Employee pricing form
  const empPricing = useEmployeePricing({
    serviceId,
    allEmployees,
    onSuccess: refetchEmployeePrices,
  });

  // Product links form
  const productLinks = useProductLinks({
    serviceId,
    allProducts,
    onSuccess: refetchServiceProductLinks,
  });

  // Loading state
  if (isPending || salonLoading || loading) {
    return (
      <PageSkeleton variant="detail" label="Ładowanie usługi…" />
    );
  }

  // Auth guard
  if (!session) {
    return (
      <div className="container mx-auto px-4 py-12">
        <div className="max-w-3xl mx-auto text-center">
          <Lock className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
          <h1 className="text-2xl font-bold mb-2">Wymagane logowanie</h1>
          <p className="text-muted-foreground mb-6">
            Musisz się zalogować, aby zarządzać usługami
          </p>
        </div>
      </div>
    );
  }

  // Service not found
  if (!service) {
    return (
      <div className="container mx-auto px-4 py-12 text-center">
        <p className="text-muted-foreground">Nie znaleziono usługi</p>
      </div>
    );
  }

  return (
    <div className="container mx-auto p-6 max-w-4xl">
      <ServiceHeader
        service={service}
        onEdit={editService.openEditServiceDialog}
        onDelete={editService.handleDeleteService}
        deletingService={editService.deletingService}
        deleteDialogOpen={editService.deleteDialogOpen}
        setDeleteDialogOpen={editService.setDeleteDialogOpen}
      />

      <ServiceDetailsCard service={service} />

      <VariantsCard
        service={service}
        variantDialogOpen={variantForm.variantDialogOpen}
        setVariantDialogOpen={variantForm.setVariantDialogOpen}
        editingVariant={variantForm.editingVariant}
        variantName={variantForm.variantName}
        setVariantName={variantForm.setVariantName}
        variantPriceModifier={variantForm.variantPriceModifier}
        setVariantPriceModifier={variantForm.setVariantPriceModifier}
        variantDurationModifier={variantForm.variantDurationModifier}
        setVariantDurationModifier={variantForm.setVariantDurationModifier}
        savingVariant={variantForm.savingVariant}
        variantErrors={variantForm.variantErrors}
        setVariantErrors={variantForm.setVariantErrors}
        clearVariantError={variantForm.clearVariantError}
        resetVariantForm={variantForm.resetVariantForm}
        openEditVariant={variantForm.openEditVariant}
        handleSaveVariant={variantForm.handleSaveVariant}
        handleDeleteVariant={variantForm.handleDeleteVariant}
      />

      <EmployeeAssignmentCard
        serviceId={serviceId}
        serviceIsActive={service.isActive}
        allEmployees={allEmployees}
        assignedEmployeeIds={assignedEmployeeIds}
        setAssignedEmployeeIds={setAssignedEmployeeIds}
      />

      <EmployeePricingCard
        service={service}
        employeePrices={employeePrices}
        allEmployees={allEmployees}
        empPriceDialogOpen={empPricing.empPriceDialogOpen}
        setEmpPriceDialogOpen={empPricing.setEmpPriceDialogOpen}
        empPriceEmployeeId={empPricing.empPriceEmployeeId}
        setEmpPriceEmployeeId={empPricing.setEmpPriceEmployeeId}
        empPriceCustomPrice={empPricing.empPriceCustomPrice}
        setEmpPriceCustomPrice={empPricing.setEmpPriceCustomPrice}
        savingEmpPrice={empPricing.savingEmpPrice}
        editingEmpPrice={empPricing.editingEmpPrice}
        openEditEmployeePrice={empPricing.openEditEmployeePrice}
        resetEmpPriceForm={empPricing.resetEmpPriceForm}
        handleSaveEmployeePrice={empPricing.handleSaveEmployeePrice}
        handleDeleteEmployeePrice={empPricing.handleDeleteEmployeePrice}
      />

      {/* Produkty przypięte do usługi to magazyn — tylko w planie Pro. */}
      {inventoryAvailable && (
        <LinkedProductsCard
          serviceProductLinks={serviceProductLinks}
          allProducts={allProducts}
          productLinkDialogOpen={productLinks.productLinkDialogOpen}
          setProductLinkDialogOpen={productLinks.setProductLinkDialogOpen}
          productLinkProductId={productLinks.productLinkProductId}
          setProductLinkProductId={productLinks.setProductLinkProductId}
          productLinkQuantity={productLinks.productLinkQuantity}
          setProductLinkQuantity={productLinks.setProductLinkQuantity}
          savingProductLink={productLinks.savingProductLink}
          resetProductLinkForm={productLinks.resetProductLinkForm}
          handleSaveProductLink={productLinks.handleSaveProductLink}
          handleDeleteProductLink={productLinks.handleDeleteProductLink}
        />
      )}

      <GalleryPhotosCard galleryPhotos={galleryPhotos} />

      <EditServiceDialog
        editServiceDialogOpen={editService.editServiceDialogOpen}
        setEditServiceDialogOpen={editService.setEditServiceDialogOpen}
        editServiceName={editService.editServiceName}
        setEditServiceName={editService.setEditServiceName}
        editServiceDescription={editService.editServiceDescription}
        setEditServiceDescription={editService.setEditServiceDescription}
        editServicePrice={editService.editServicePrice}
        setEditServicePrice={editService.setEditServicePrice}
        editServiceDuration={editService.editServiceDuration}
        setEditServiceDuration={editService.setEditServiceDuration}
        editServiceIsActive={editService.editServiceIsActive}
        setEditServiceIsActive={editService.setEditServiceIsActive}
        savingService={editService.savingService}
        editServiceErrors={editService.editServiceErrors}
        clearEditServiceError={editService.clearEditServiceError}
        generatingDescription={editService.generatingDescription}
        handleSaveService={editService.handleSaveService}
        handleGenerateDescription={editService.handleGenerateDescription}
      />
    </div>
  );
}
