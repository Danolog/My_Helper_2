"use client";

import Link from "next/link";
import { FolderOpen, Scissors, Plus, Trash2 } from "lucide-react";
import { ResponsiveList, ResponsiveListSkeleton } from "@/components/data-list/responsive-list";
import type { ResponsiveListColumn } from "@/components/data-list/responsive-list";
import { NetworkErrorHandler } from "@/components/network-error-handler";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { formatDuration, formatPrice, ServiceCard, ServiceCategoryAssign } from "./service-card";
import {
  UnassignedServiceWarning,
  employeeAssignmentHref,
  isServiceUnstaffed,
} from "./unassigned-service-warning";
import type { Service, ServiceCategory, ServiceGroup } from "../_types";

interface ServiceColumnsOptions {
  categories: ServiceCategory[];
  onAssignCategory: (serviceId: string, categoryId: string | null) => Promise<void>;
  onDeleteService: (service: Service) => void;
}

/** Komputer: kolumny tabeli usług; nazwa to link do szczegółów usługi. */
function buildServiceColumns({
  categories,
  onAssignCategory,
  onDeleteService,
}: ServiceColumnsOptions): ResponsiveListColumn<Service>[] {
  return [
    {
      key: "name",
      header: "Usługa",
      sticky: true,
      cell: (service) => (
        <div className="min-w-0">
          <Link
            href={`/dashboard/services/${service.id}`}
            className="font-medium hover:text-primary hover:underline underline-offset-4"
          >
            {service.name}
          </Link>
          {service.description && (
            <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
              {service.description}
            </p>
          )}
          {isServiceUnstaffed(service) && (
            <UnassignedServiceWarning
              href={employeeAssignmentHref(service.id)}
              className="mt-1.5"
              testId={`unassigned-service-warning-${service.id}`}
            />
          )}
        </div>
      ),
    },
    {
      key: "category",
      header: "Kategoria",
      cell: (service) =>
        service.category ? (
          <Badge variant="outline">{service.category.name}</Badge>
        ) : (
          <span className="text-muted-foreground">Bez kategorii</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      minBreakpoint: "lg",
      cell: (service) => (
        <Badge variant={service.isActive ? "default" : "secondary"}>
          {service.isActive ? "Aktywna" : "Nieaktywna"}
        </Badge>
      ),
    },
    {
      key: "duration",
      header: "Czas",
      align: "right",
      className: "whitespace-nowrap tabular-nums",
      cell: (service) => formatDuration(service.baseDuration),
    },
    {
      key: "price",
      header: "Cena",
      align: "right",
      className: "whitespace-nowrap tabular-nums",
      cell: (service) => `${formatPrice(service.basePrice)} zł`,
    },
    {
      key: "actions",
      header: "Akcje",
      srOnlyHeader: true,
      align: "right",
      cell: (service) => (
        <div className="flex items-center justify-end gap-1">
          <ServiceCategoryAssign
            service={service}
            categories={categories}
            onAssignCategory={onAssignCategory}
          />
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8"
            onClick={() => onDeleteService(service)}
            aria-label={`Usuń usługę ${service.name}`}
            data-testid={`delete-service-${service.id}`}
          >
            <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
          </Button>
        </div>
      ),
    },
  ];
}

interface ServicesTabProps {
  services: Service[];
  categories: ServiceCategory[];
  groupedServices: ServiceGroup[];
  loading: boolean;
  fetchError: { message: string; isNetwork: boolean; isTimeout: boolean } | null;
  onRetry: () => Promise<void>;
  onOpenAddDialog: () => void;
  onAssignCategory: (serviceId: string, categoryId: string | null) => Promise<void>;
  onDeleteService: (service: Service) => void;
}

export function ServicesTab({
  services,
  categories,
  groupedServices,
  loading,
  fetchError,
  onRetry,
  onOpenAddDialog,
  onAssignCategory,
  onDeleteService,
}: ServicesTabProps) {
  if (fetchError) {
    return (
      <NetworkErrorHandler
        message={fetchError.message}
        isNetworkError={fetchError.isNetwork}
        isTimeout={fetchError.isTimeout}
        onRetry={onRetry}
        isRetrying={loading}
      />
    );
  }

  if (loading) {
    return (
      <ResponsiveListSkeleton withAvatar={false} label="Ładowanie usług…" columns={5} />
    );
  }

  if (services.length === 0) {
    return (
      <EmptyState
        icon={Scissors}
        title="Brak usług"
        description="Dodaj pierwszą usługę, aby rozpocząć."
        action={{
          label: "Dodaj usługę",
          icon: Plus,
          onClick: onOpenAddDialog,
          "data-testid": "empty-state-add-btn",
        }}
      />
    );
  }

  const columns = buildServiceColumns({ categories, onAssignCategory, onDeleteService });
  const renderCard = (service: Service) => (
    <ServiceCard
      service={service}
      categories={categories}
      onAssignCategory={onAssignCategory}
      onDelete={onDeleteService}
    />
  );

  // Grouped by category view (when categories exist)
  if (categories.length > 0) {
    // Kategorię widać już w nagłówku grupy, więc w wąskiej tabeli kolumna tylko zabiera miejsce.
    const groupedColumns = columns.map((column) =>
      column.key === "category" ? { ...column, minBreakpoint: "lg" as const } : column,
    );
    return (
      <div className="space-y-6">
        {groupedServices.map((group) => (
          <div key={group.category?.id || "uncategorized"}>
            <div className="flex items-center gap-2 mb-3">
              <FolderOpen className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-lg font-semibold" data-testid={`category-group-${group.category?.id || "uncategorized"}`}>
                {group.category?.name || "Bez kategorii"}
              </h2>
              <Badge variant="secondary" className="text-xs">
                {group.services.length}
              </Badge>
            </div>
            {group.services.length > 0 ? (
              <ResponsiveList
                items={group.services}
                getKey={(service) => service.id}
                columns={groupedColumns}
                renderCard={renderCard}
                caption={`Usługi: ${group.category?.name || "Bez kategorii"}`}
                getRowProps={(service) => ({ "data-testid": `service-card-${service.id}` })}
                cardsClassName="ml-2"
              />
            ) : (
              <p className="text-sm text-muted-foreground ml-6 mb-4">
                Brak usług w tej kategorii
              </p>
            )}
          </div>
        ))}
      </div>
    );
  }

  // Flat view when no categories exist
  return (
    <ResponsiveList
      items={services}
      getKey={(service) => service.id}
      columns={columns}
      renderCard={renderCard}
      caption="Lista usług"
      getRowProps={(service) => ({ "data-testid": `service-card-${service.id}` })}
    />
  );
}
