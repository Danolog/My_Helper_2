"use client";

import { Lock, Users } from "lucide-react";
import { RoleGate } from "@/components/dashboard/role-gate";
import { PageShell } from "@/components/layout/page-shell";
import { PageSkeleton } from "@/components/skeletons";
import { useSalonId } from "@/hooks/use-salon-id";
import { useSession } from "@/lib/auth-client";
import { ClientFilters } from "./_components/ClientFilters";
import { ClientImportEntry } from "./_components/ClientImportEntry";
import { ClientForm } from "./_components/ClientForm";
import { ClientList } from "./_components/ClientList";
import { useClientsData } from "./_hooks/use-clients-data";

export default function ClientsPage() {
  return (
    <RoleGate allow={["owner", "receptionist"]}>
      <ClientsPageInner />
    </RoleGate>
  );
}

function ClientsPageInner() {
  const { data: session, isPending } = useSession();
  const { salonId, loading: salonLoading } = useSalonId();

  const {
    clients,
    filteredClients,
    loading,
    fetchError,
    searchQuery,
    setSearchQuery,
    filtersOpen,
    setFiltersOpen,
    dateAddedFrom,
    setDateAddedFrom,
    dateAddedTo,
    setDateAddedTo,
    lastVisitFrom,
    setLastVisitFrom,
    lastVisitTo,
    setLastVisitTo,
    filterHasAllergies,
    setFilterHasAllergies,
    appliedFilters,
    hasActiveFilters,
    activeFilterCount,
    handleApplyFilters,
    handleClearFilters,
    dialogOpen,
    setDialogOpen,
    saving,
    formFirstName,
    setFormFirstName,
    formLastName,
    setFormLastName,
    formPhone,
    setFormPhone,
    formEmail,
    setFormEmail,
    formNotes,
    setFormNotes,
    formErrors,
    clearFieldError,
    clientWasRecovered,
    handleRestoreClientForm,
    clearClientSavedForm,
    resetForm,
    handleSaveClient,
    retryFetch,
  } = useClientsData(salonId);

  if (isPending || salonLoading) {
    return (
      <PageSkeleton variant="list" withAction label="Ładowanie klientów…" />
    );
  }

  if (!session) {
    return (
      <div className="container mx-auto px-4 py-12">
        <div className="max-w-3xl mx-auto text-center">
          <Lock className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
          <h1 className="text-2xl font-bold mb-2">Wymagane logowanie</h1>
          <p className="text-muted-foreground mb-6">
            Musisz się zalogować, aby zarządzać klientami
          </p>
        </div>
      </div>
    );
  }

  return (
    <PageShell
      title="Klienci"
      description="Zarządzaj bazą klientów salonu"
      icon={Users}
      width="narrow"
      actions={
        <>
        <ClientImportEntry />
        <ClientForm
          dialogOpen={dialogOpen}
          onOpenChange={setDialogOpen}
          saving={saving}
          formFirstName={formFirstName}
          onFirstNameChange={setFormFirstName}
          formLastName={formLastName}
          onLastNameChange={setFormLastName}
          formPhone={formPhone}
          onPhoneChange={setFormPhone}
          formEmail={formEmail}
          onEmailChange={setFormEmail}
          formNotes={formNotes}
          onNotesChange={setFormNotes}
          formErrors={formErrors}
          clearFieldError={clearFieldError}
          clientWasRecovered={clientWasRecovered}
          onRestore={handleRestoreClientForm}
          onDismissRecovery={clearClientSavedForm}
          onSave={() => void handleSaveClient()}
          onSaveAndNext={() => handleSaveClient({ keepOpen: true })}
          onCancel={() => {
            resetForm();
            setDialogOpen(false);
          }}
        />
        </>
      }
    >
      {/* Search, filters, and filter badges */}
      <ClientFilters
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        filtersOpen={filtersOpen}
        onFiltersOpenChange={setFiltersOpen}
        dateAddedFrom={dateAddedFrom}
        onDateAddedFromChange={setDateAddedFrom}
        dateAddedTo={dateAddedTo}
        onDateAddedToChange={setDateAddedTo}
        lastVisitFrom={lastVisitFrom}
        onLastVisitFromChange={setLastVisitFrom}
        lastVisitTo={lastVisitTo}
        onLastVisitToChange={setLastVisitTo}
        filterHasAllergies={filterHasAllergies}
        onFilterHasAllergiesChange={setFilterHasAllergies}
        appliedFilters={appliedFilters}
        hasActiveFilters={hasActiveFilters}
        activeFilterCount={activeFilterCount}
        onApplyFilters={handleApplyFilters}
        onClearFilters={handleClearFilters}
      />

      {/* Client list with loading, error, and empty states */}
      <ClientList
        clients={clients}
        filteredClients={filteredClients}
        loading={loading}
        fetchError={fetchError}
        hasActiveFilters={hasActiveFilters}
        searchQuery={searchQuery}
        onRetry={retryFetch}
        onAddClient={() => setDialogOpen(true)}
        onClearFilters={handleClearFilters}
      />
    </PageShell>
  );
}
