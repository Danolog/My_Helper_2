"use client";

import Link from "next/link";
import {
  Phone,
  Mail,
  Search,
  UserPlus,
  StickyNote,
  AlertTriangle,
  Filter,
  X,
  Plus,
} from "lucide-react";
import { ResponsiveList, ResponsiveListSkeleton } from "@/components/data-list/responsive-list";
import type { ResponsiveListColumn } from "@/components/data-list/responsive-list";
import { NetworkErrorHandler } from "@/components/network-error-handler";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import type { Client } from "../_types";

/** Format a date string to Polish locale dd.MM.yyyy */
function formatDate(dateStr: string | null): string | null {
  if (!dateStr) return null;
  try {
    const date = new Date(dateStr);
    return date.toLocaleDateString("pl-PL", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  } catch {
    return null;
  }
}

/** Alergie zapisane jako tekst rozdzielony przecinkami. */
function parseAllergies(allergies: string | null): string[] {
  if (!allergies) return [];
  return allergies
    .split(",")
    .map((a) => a.trim())
    .filter((a) => a.length > 0);
}

const NOTE_PREVIEW_LENGTH = 50;

function notePreview(notes: string): string {
  return notes.length > NOTE_PREVIEW_LENGTH ? notes.substring(0, NOTE_PREVIEW_LENGTH) + "..." : notes;
}

function AllergyBadges({ client, allergies }: { client: Client; allergies: string[] }) {
  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      data-testid={`client-allergies-${client.id}`}
    >
      <AlertTriangle className="h-3.5 w-3.5 text-orange-500 shrink-0" aria-hidden="true" />
      {allergies.map((allergy, idx) => (
        <Badge key={`${allergy}-${idx}`} variant="destructive" className="text-xs">
          {allergy}
        </Badge>
      ))}
    </div>
  );
}

/** Komputer: kolumny tabeli; nazwisko to link do karty klienta. */
const CLIENT_COLUMNS: ResponsiveListColumn<Client>[] = [
  {
    key: "name",
    header: "Klient",
    cell: (client) => {
      const hasAllergies = parseAllergies(client.allergies).length > 0;
      return (
        <div className="min-w-0">
          <Link
            href={`/dashboard/clients/${client.id}`}
            className="inline-flex items-center gap-1.5 font-medium hover:text-primary hover:underline underline-offset-4"
            data-testid={`client-link-${client.id}`}
          >
            <span data-testid={`client-name-${client.id}`}>
              {client.firstName} {client.lastName}
            </span>
            {hasAllergies && (
              <AlertTriangle
                className="h-4 w-4 text-orange-500"
                aria-label="Alergie"
                data-testid={`client-allergy-icon-${client.id}`}
              />
            )}
          </Link>
          {client.notes && (
            <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
              <StickyNote className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{notePreview(client.notes)}</span>
            </p>
          )}
        </div>
      );
    },
  },
  {
    key: "contact",
    header: "Kontakt",
    cell: (client) => (
      <div className="space-y-0.5 text-muted-foreground">
        {client.phone && (
          <div className="flex items-center gap-1 whitespace-nowrap">
            <Phone className="h-3.5 w-3.5" aria-hidden="true" />
            {client.phone}
          </div>
        )}
        {client.email && (
          <div className="flex items-center gap-1">
            <Mail className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="break-all">{client.email}</span>
          </div>
        )}
        {!client.phone && !client.email && <span aria-hidden="true">—</span>}
      </div>
    ),
  },
  {
    key: "allergies",
    header: "Alergie",
    cell: (client) => {
      const allergies = parseAllergies(client.allergies);
      return allergies.length > 0 ? (
        <AllergyBadges client={client} allergies={allergies} />
      ) : (
        <span className="text-muted-foreground" aria-label="Brak">—</span>
      );
    },
  },
  {
    key: "lastVisit",
    header: "Ostatnia wizyta",
    className: "whitespace-nowrap tabular-nums",
    cell: (client) => {
      const formatted = formatDate(client.lastVisit);
      return formatted ? (
        <span data-testid={`client-last-visit-${client.id}`}>{formatted}</span>
      ) : (
        <span className="text-muted-foreground" aria-label="Brak">—</span>
      );
    },
  },
  {
    key: "createdAt",
    header: "Dodano",
    className: "whitespace-nowrap tabular-nums text-muted-foreground",
    cell: (client) => {
      const formatted = formatDate(client.createdAt);
      return formatted ? (
        <span data-testid={`client-created-${client.id}`}>{formatted}</span>
      ) : null;
    },
  },
];

/** Telefon: karta klienta (cała karta jest linkiem). */
function ClientCard({ client }: { client: Client }) {
  const clientAllergies = parseAllergies(client.allergies);
  const hasAllergies = clientAllergies.length > 0;
  const lastVisitFormatted = formatDate(client.lastVisit);
  const createdAtFormatted = formatDate(client.createdAt);

  return (
    <Link
      href={`/dashboard/clients/${client.id}`}
      className="block"
      data-testid={`client-link-${client.id}`}
    >
      <Card
        className="hover:shadow-md transition-shadow cursor-pointer"
        data-testid={`client-card-${client.id}`}
      >
        <CardContent className="flex items-center justify-between p-4">
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-1">
              <span className="font-medium text-base" data-testid={`client-name-${client.id}`}>
                {client.firstName} {client.lastName}
              </span>
              <Badge variant="secondary" className="text-xs">
                Klient
              </Badge>
              {hasAllergies && (
                <AlertTriangle
                  className="h-4 w-4 text-orange-500"
                  data-testid={`client-allergy-icon-${client.id}`}
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
              {client.phone && (
                <span className="flex items-center gap-1">
                  <Phone className="h-3.5 w-3.5" />
                  {client.phone}
                </span>
              )}
              {client.email && (
                <span className="flex items-center gap-1">
                  <Mail className="h-3.5 w-3.5" />
                  {client.email}
                </span>
              )}
              {client.notes && (
                <span className="flex items-center gap-1">
                  <StickyNote className="h-3.5 w-3.5" />
                  {notePreview(client.notes)}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 mt-1.5 text-xs text-muted-foreground">
              {createdAtFormatted && (
                <span data-testid={`client-created-${client.id}`}>
                  Dodano: {createdAtFormatted}
                </span>
              )}
              {lastVisitFormatted && (
                <span data-testid={`client-last-visit-${client.id}`}>
                  Ostatnia wizyta: {lastVisitFormatted}
                </span>
              )}
            </div>
            {hasAllergies && (
              <div className="mt-2">
                <AllergyBadges client={client} allergies={clientAllergies} />
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </Link>
  );
}

interface ClientListProps {
  clients: Client[];
  filteredClients: Client[];
  loading: boolean;
  fetchError: { message: string; isNetwork: boolean; isTimeout: boolean } | null;
  hasActiveFilters: boolean;
  searchQuery: string;

  // Actions
  onRetry: () => Promise<void>;
  onAddClient: () => void;
  onClearFilters: () => void;
}

export function ClientList({
  clients,
  filteredClients,
  loading,
  fetchError,
  hasActiveFilters,
  searchQuery,
  onRetry,
  onAddClient,
  onClearFilters,
}: ClientListProps) {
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
      <ResponsiveListSkeleton label="Ładowanie klientów…" columns={5} />
    );
  }

  if (clients.length === 0 && !hasActiveFilters) {
    return (
      <EmptyState
        icon={UserPlus}
        title="Brak klientów"
        description="Dodaj pierwszego klienta, aby rozpocząć."
        action={{
          label: "Dodaj klienta",
          icon: Plus,
          onClick: onAddClient,
          "data-testid": "empty-state-add-client-btn",
        }}
      />
    );
  }

  if (clients.length === 0 && hasActiveFilters) {
    return (
      <EmptyState
        icon={Filter}
        title="Brak wyników"
        description="Brak klientów pasujących do wybranych filtrów."
        action={{
          label: "Wyczyść filtry",
          icon: X,
          onClick: onClearFilters,
          variant: "outline",
        }}
      />
    );
  }

  if (filteredClients.length === 0) {
    return (
      <EmptyState
        icon={Search}
        title="Brak wyników wyszukiwania"
        description={`Nie znaleziono klientów pasujących do "${searchQuery}"`}
      />
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground mb-2" data-testid="clients-count-text">
        {hasActiveFilters
          ? `Wyniki filtrowania: ${filteredClients.length} klientów`
          : filteredClients.length === clients.length
            ? `Liczba klientów: ${clients.length}`
            : `Wyniki wyszukiwania: ${filteredClients.length} z ${clients.length}`}
      </p>
      <ResponsiveList
        items={filteredClients}
        getKey={(client) => client.id}
        columns={CLIENT_COLUMNS}
        renderCard={(client) => <ClientCard client={client} />}
        caption="Lista klientów"
        getRowProps={(client) => ({ "data-testid": `client-card-${client.id}` })}
        data-testid="clients-list"
      />
    </div>
  );
}
