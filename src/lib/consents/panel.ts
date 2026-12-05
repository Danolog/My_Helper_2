/**
 * Wspólna część tras karty klienta dla rejestru zgód
 * (`/api/clients/[id]/consent-registry` i `…/withdraw`): flaga, bramka roli,
 * karta w salonie sesji i odpowiedź z listą zgód.
 *
 * Salon WYŁĄCZNIE z sesji (`requireSalonStaff`); klient spoza salonu = 404
 * (`findOne` w `forSalon`). Role jak kartoteka klientów: właściciel
 * i recepcja; pracownik 403.
 */
import { NextResponse } from "next/server";
import { isConsentRegistryOn } from "@/lib/features";
import { requireSalonStaff, type SalonContext } from "@/lib/salon-context";
import { clients } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { isValidUuid } from "@/lib/validations";
import { listClientConsents, type ClientConsentEntry } from "./registry";

const CLIENT_ROLES = ["receptionist"] as const;

export type ConsentCard = {
  id: string;
  phone: string | null;
  email: string | null;
};

export type ConsentPanelContext = { ctx: SalonContext; card: ConsentCard };

/** Odpowiedź błędu w kształcie tras klientów. */
export function consentPanelError(status: number, error: string): NextResponse {
  return NextResponse.json({ success: false, error }, { status });
}

/**
 * Flaga → sesja i rola → id karty → karta w salonie sesji.
 * Zwraca kontekst albo gotową odpowiedź 404/401/403/400.
 */
export async function openConsentPanel(clientId: string): Promise<ConsentPanelContext | NextResponse> {
  // Flaga wyłączona: trasy jakby nie istniały (karta klienta nie pokazuje sekcji).
  if (!isConsentRegistryOn()) return consentPanelError(404, "Nie znaleziono");

  const gate = await requireSalonStaff({ roles: CLIENT_ROLES });
  if (gate.error) return gate.error;

  if (!isValidUuid(clientId)) return consentPanelError(400, "Nieprawidłowy identyfikator klienta");

  const salonId = gate.ctx.salonId;
  const card = await forSalon(salonId).findOne(clients, clientId);
  if (!card) return consentPanelError(404, "Klient nie został znaleziony");

  return { ctx: gate.ctx, card: { id: card.id, phone: card.phone, email: card.email } };
}

/** Wpis zgody w odpowiedzi: daty jako ISO. */
export function serializeConsents(entries: ClientConsentEntry[]) {
  return entries.map((entry) => ({
    ...entry,
    grantedAt: entry.grantedAt.toISOString(),
    confirmedAt: entry.confirmedAt ? entry.confirmedAt.toISOString() : null,
    withdrawnAt: entry.withdrawnAt ? entry.withdrawnAt.toISOString() : null,
  }));
}

/** Lista zgód karty do odpowiedzi. */
export async function consentsBody(salonId: string, clientId: string) {
  return serializeConsents(await listClientConsents(salonId, clientId));
}
