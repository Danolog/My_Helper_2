import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { parseBody } from "@/lib/api-validation";
import {
  CLIENT_CONSENT_CHANNELS,
  CLIENT_CONSENT_PURPOSES,
  isStaffGrantableConsentPurpose,
  type ClientConsentChannel,
} from "@/lib/consents/constants";
import { consentContactHash } from "@/lib/consents/contact";
import { consentPanelError, consentsBody, openConsentPanel } from "@/lib/consents/panel";
import { grantConsentsInTx, purposeHasChannel } from "@/lib/consents/registry";
import { STAFF_CONSENT_VERSION } from "@/lib/consents/texts";
import { logger } from "@/lib/logger";
import { toErrorIdentity } from "@/lib/safe-error";
import { requireWritableSalon } from "@/lib/salon-write-access";
import { salons } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";

/**
 * Rejestr zgód w karcie klienta (flaga CONSENT_REGISTRY; wyłączona = 404).
 *
 * GET  — zgody klienta (aktywne i wycofane): cel, kanał, źródło, wersja treści,
 *        kiedy udzielona i kiedy wycofana. Bez tokenu wypisania i bez kont.
 * POST — personel zapisuje zgodę na prośbę klienta (źródło `personel`, konto
 *        z sesji, wersja treści czytanej klientowi). Wymaga potwierdzenia,
 *        że klient poprosił i usłyszał treść. Czas nadaje baza. Zgoda jest
 *        aktywna od razu (potwierdzona przy zapisie, odpowiedzialność salonu).
 *        Bez zgody na zdjęcie: tę klient daje przy konkretnym zdjęciu (400).
 */

const PHOTO_CONSENT_NOT_FROM_CARD = "Zgodę na zdjęcie klient daje przy konkretnym zdjęciu";

const grantSchema = z
  .object({
    purpose: z.enum(CLIENT_CONSENT_PURPOSES, { message: "Nieznany cel zgody" }),
    // Tylko dla wiadomości o wolnych terminach; brak = kanały z kontaktów na karcie.
    channels: z.array(z.enum(CLIENT_CONSENT_CHANNELS, { message: "Nieznany kanał" })).min(1).max(2).optional(),
    confirmed: z.literal(true, { message: "Potwierdź, że klient poprosił o zapis zgody i usłyszał jej treść" }),
  })
  .strict();

type RouteParams = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const opened = await openConsentPanel(id);
    if (opened instanceof NextResponse) return opened;
    const { ctx, card } = opened;
    const data = await consentsBody(ctx.salonId, card.id);
    const salonName = await salonDisplayName(ctx.salonId);
    // Nazwa salonu do treści czytanej klientowi przy zapisie (okienka.personel.v1).
    return NextResponse.json({ success: true, data, salonName });
  } catch (error) {
    logger.error("[Consent Registry] GET error", { ...toErrorIdentity(error) });
    return consentPanelError(500, "Błąd podczas pobierania zgód klienta");
  }
}

async function salonDisplayName(salonId: string): Promise<string> {
  const [row] = await forSalon(salonId).raw((tx) =>
    tx.select({ name: salons.name }).from(salons).where(eq(salons.id, salonId)).limit(1)
  );
  return row?.name ?? "";
}

/**
 * Kanały dostępne na karcie: numer, który da się sprowadzić do E.164 → SMS;
 * poprawny adres → e-mail. Zgoda wiąże skrót tego kontaktu (migracja 0027),
 * więc kontakt w postaci nie do rozpoznania nie daje kanału.
 */
function cardChannels(card: { phone: string | null; email: string | null }): ClientConsentChannel[] {
  const channels: ClientConsentChannel[] = [];
  if (consentContactHash("sms", card.phone)) channels.push("sms");
  if (consentContactHash("email", card.email)) channels.push("email");
  return channels;
}

/** Komunikat dla kanału bez poprawnego kontaktu na karcie (brak albo zła postać). */
function missingChannelMessage(channel: ClientConsentChannel, card: { phone: string | null; email: string | null }): string {
  if (channel === "sms") {
    return card.phone?.trim() ? "Numer telefonu na karcie klienta ma nieprawidłowy format" : "Karta klienta nie ma numeru telefonu";
  }
  return card.email?.trim() ? "Adres e-mail na karcie klienta ma nieprawidłowy format" : "Karta klienta nie ma adresu e-mail";
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  try {
    const opened = await openConsentPanel(id);
    if (opened instanceof NextResponse) return opened;
    const { ctx, card } = opened;

    const salonReadOnly = await requireWritableSalon(ctx.salonId);
    if (salonReadOnly) return salonReadOnly;

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return consentPanelError(400, "Nieprawidłowe body żądania");
    }
    const parsed = parseBody(grantSchema, body);
    if (!parsed.ok) return NextResponse.json(parsed.error, { status: 400 });
    const { purpose, channels: requested } = parsed.data;
    if (!isStaffGrantableConsentPurpose(purpose)) {
      return consentPanelError(400, PHOTO_CONSENT_NOT_FROM_CARD);
    }

    let channels: ClientConsentChannel[] = [];
    if (purposeHasChannel(purpose)) {
      const available = cardChannels(card);
      channels = requested ? [...new Set(requested)] : available;
      if (channels.length === 0) {
        return consentPanelError(400, "Karta klienta nie ma poprawnego numeru telefonu ani adresu e-mail");
      }
      const missing = channels.find((channel) => !available.includes(channel));
      if (missing) {
        return consentPanelError(400, missingChannelMessage(missing, card));
      }
    } else if (requested) {
      return consentPanelError(400, "Ten cel zgody nie ma kanałów");
    }

    const { created } = await forSalon(ctx.salonId).raw((tx) =>
      grantConsentsInTx(tx, ctx.salonId, {
        clientId: card.id,
        purpose,
        channels,
        source: "personel",
        recordedBy: ctx.userId,
        contentVersion: STAFF_CONSENT_VERSION[purpose],
        // Na prośbę klienta w salonie: potwierdzona od razu, odpowiedzialność salonu (autor w recorded_by).
        // Niepotwierdzone wiersze z rezerwacji zostają jako historia i wygasają same.
        confirmed: true,
        // Kontakt karty w chwili zapisu: zgoda dotyczy tego numeru (adresu), nie późniejszego.
        contact: { phone: card.phone, email: card.email },
      })
    );
    logger.info("[Consent Registry] staff grant", { salonId: ctx.salonId, purpose, created });

    return NextResponse.json({ success: true, created, data: await consentsBody(ctx.salonId, card.id) });
  } catch (error) {
    logger.error("[Consent Registry] POST error", { ...toErrorIdentity(error) });
    return consentPanelError(500, "Błąd podczas zapisu zgody");
  }
}
