"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { mutationFetch } from "@/lib/api-client";
import {
  CLIENT_CONSENT_PURPOSES,
  CONSENT_CONFIRMATION_TTL_MS,
  clientConsentStatus,
  isStaffGrantableConsentPurpose,
  type ClientConsentPurpose,
} from "@/lib/consents/constants";
import { CONSENT_PURPOSE_LABEL, STAFF_CONFIRMATION_TEXT, staffConsentText } from "@/lib/consents/texts";

/** Wpis zgody z `GET /api/clients/[id]/consent-registry`. */
export interface ConsentEntry {
  id: string;
  purpose: string;
  channel: string | null;
  source: string;
  contentVersion: string;
  grantedAt: string;
  confirmedAt: string | null;
  confirmedVia: string | null;
  withdrawnAt: string | null;
  withdrawnSource: string | null;
  /** Zgoda z kanałem: czy jej kontakt to wciąż numer albo adres z karty (null = cel bez kanału). */
  contactMatchesCard?: boolean | null;
}

interface ConsentResponse {
  success?: boolean;
  error?: unknown;
  data?: ConsentEntry[];
  salonName?: string;
}

const SOURCE_LABEL: Record<string, string> = {
  rezerwacja: "rezerwacja online",
  twoja_wizyta: "strona „Twoja wizyta”",
  personel: "personel na prośbę klienta",
};

const WITHDRAWAL_LABEL: Record<string, string> = {
  link: "link z wiadomości",
  personel: "personel",
  usuniecie_klienta: "usunięcie karty",
};

const CHANNEL_LABEL: Record<string, string> = { sms: "SMS", email: "e-mail" };

const CONFIRMATION_LABEL: Record<string, string> = {
  link: "link z SMS-a",
};

/**
 * Jak zgoda gościa staje się aktywna i co zrobić, gdy link nie dotarł. Link
 * potwierdzenia idzie wyłącznie systemowym SMS-em na numer klienta; panel go
 * nie pokazuje. Bez wysyłki przez dostawcę (SMS-y z telefonu salonu) gość nie
 * dostaje linku, więc jedyna droga to zapis personelu z jego kontem jako autorem.
 */
const CONFIRMATION_HELP_TEXT =
  "Zgoda zaznaczona przy rezerwacji online jest aktywna dopiero, gdy klient potwierdzi ją linkiem z SMS-a wysłanego przez MyHelper. Bez potwierdzenia wygasa po 30 dniach i nie uprawnia do wiadomości. Jeśli klient chce wiadomości, a linku nie dostał (np. gdy SMS-y wysyłacie z telefonu salonu), zapisz zgodę przyciskiem „Zapisz zgodę na prośbę klienta” — zapis będzie miał Twoje konto jako autora.";

const LOAD_ERROR = "Nie udało się pobrać zgód klienta";
const GRANT_ERROR = "Nie udało się zapisać zgody";
const WITHDRAW_ERROR = "Nie udało się wycofać zgody";

/**
 * Sekcja „Zgody” w karcie klienta (rejestr zgód, flaga CONSENT_REGISTRY).
 *
 * Pokazuje każdy wiersz rejestru: cel, kanał, kiedy i skąd udzielona, wersję
 * treści i stan: aktywna, niepotwierdzona (zgoda gościa z rezerwacji czeka na
 * potwierdzenie właściciela numeru i do tego czasu nie uprawnia do wysyłki),
 * wygasła albo wycofana. Personel może zapisać zgodę na prośbę klienta (po
 * przeczytaniu treści i potwierdzeniu; aktywna od razu; bez zgody na zdjęcie,
 * którą klient daje przy konkretnym zdjęciu) albo wycofać każdą niewycofaną,
 * także niepotwierdzoną.
 *
 * Odpowiedź 404 (flaga wyłączona) albo 403 (rola bez dostępu do kartoteki):
 * sekcja niewidoczna. Decyduje serwer.
 */
export function ClientConsentRegistry({ clientId }: { clientId: string }) {
  const [state, setState] = useState<"loading" | "hidden" | "error" | "ready">("loading");
  const [entries, setEntries] = useState<ConsentEntry[]>([]);
  const [salonName, setSalonName] = useState("");
  const [openPurpose, setOpenPurpose] = useState<ClientConsentPurpose | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/clients/${clientId}/consent-registry`, { signal: signal ?? null });
        if (res.status === 404 || res.status === 403) {
          setState("hidden");
          return;
        }
        const body = await readJson(res);
        if (!res.ok || !body?.success || !Array.isArray(body.data)) {
          setState("error");
          return;
        }
        setEntries(body.data);
        setSalonName(typeof body.salonName === "string" ? body.salonName : "");
        setState("ready");
      } catch (error) {
        if ((error as { name?: string })?.name === "AbortError") return;
        setState("error");
      }
    },
    [clientId]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const send = async (path: string, payload: object, fallback: string, success: string) => {
    if (pending) return;
    setPending(true);
    try {
      const res = await mutationFetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await readJson(res);
      if (res.ok && body?.success && Array.isArray(body.data)) {
        setEntries(body.data);
        setOpenPurpose(null);
        setConfirmed(false);
        toast.success(success);
        return;
      }
      toast.error((res.status === 400 || res.status === 403) && typeof body?.error === "string" ? body.error : fallback);
    } catch {
      toast.error(fallback);
    } finally {
      setPending(false);
    }
  };

  if (state === "hidden") return null;

  return (
    <Card className="mt-6" data-testid="client-consent-registry">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          Zgody
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        {state === "loading" && (
          <p className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Wczytywanie zgód…
          </p>
        )}
        {state === "error" && (
          <div className="flex items-center justify-between gap-3" role="alert">
            <p className="text-sm text-destructive">{LOAD_ERROR}</p>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              Spróbuj ponownie
            </Button>
          </div>
        )}
        {state === "ready" && (
          <p className="text-sm text-muted-foreground" data-testid="consent-confirmation-help">
            {CONFIRMATION_HELP_TEXT}
          </p>
        )}
        {state === "ready" &&
          CLIENT_CONSENT_PURPOSES.map((purpose) => {
            const rows = entries.filter((entry) => entry.purpose === purpose);
            // Wycofać można każdą niewycofaną (także niepotwierdzoną); zapisać, gdy nie ma aktywnej i cel na to pozwala.
            const open = rows.some((entry) => entry.withdrawnAt === null);
            const active = rows.some((entry) => clientConsentStatus(entry) === "aktywna");
            const grantable = isStaffGrantableConsentPurpose(purpose);
            return (
              <section key={purpose} className="space-y-2" data-testid={`consent-purpose-${purpose}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">{CONSENT_PURPOSE_LABEL[purpose]}</h3>
                  <div className="flex flex-wrap gap-2">
                  {open && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={pending}
                      onClick={() =>
                        send(
                          `/api/clients/${clientId}/consent-registry/withdraw`,
                          { purpose },
                          WITHDRAW_ERROR,
                          "Zgoda wycofana"
                        )
                      }
                      data-testid={`consent-withdraw-${purpose}`}
                    >
                      Wycofaj zgodę
                    </Button>
                  )}
                  {grantable &&
                    !active &&
                    openPurpose !== purpose && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setOpenPurpose(purpose);
                          setConfirmed(false);
                        }}
                        data-testid={`consent-grant-open-${purpose}`}
                      >
                        Zapisz zgodę na prośbę klienta
                      </Button>
                    )}
                  </div>
                </div>

                {rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Brak zgody.</p>
                ) : (
                  <ul className="space-y-1 text-sm">
                    {rows.map((entry) => (
                      <li key={entry.id} data-testid="consent-entry">
                        {describeEntry(entry)}
                        {contactChangedNote(entry) && (
                          <span className="block font-medium text-destructive" data-testid="consent-contact-changed">
                            {contactChangedNote(entry)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}

                {grantable && openPurpose === purpose && (
                  <div className="rounded-lg border p-3 space-y-3" data-testid={`consent-grant-form-${purpose}`}>
                    <p className="text-sm">Przeczytaj klientowi:</p>
                    <blockquote className="border-l-2 pl-3 text-sm italic">{staffConsentText(purpose, salonName)}</blockquote>
                    <div className="flex items-start gap-3">
                      <Checkbox
                        id={`consent-confirm-${purpose}`}
                        checked={confirmed}
                        onCheckedChange={(value) => setConfirmed(value === true)}
                        className="mt-0.5"
                      />
                      <label htmlFor={`consent-confirm-${purpose}`} className="text-sm leading-snug">
                        {STAFF_CONFIRMATION_TEXT}
                      </label>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setOpenPurpose(null)} disabled={pending}>
                        Anuluj
                      </Button>
                      <Button
                        size="sm"
                        disabled={!confirmed || pending}
                        aria-busy={pending}
                        onClick={() =>
                          send(
                            `/api/clients/${clientId}/consent-registry`,
                            { purpose, confirmed: true },
                            GRANT_ERROR,
                            "Zgoda zapisana"
                          )
                        }
                        data-testid={`consent-grant-confirm-${purpose}`}
                      >
                        {pending && <Loader2 className="h-4 w-4 mr-1 animate-spin" aria-hidden="true" />}
                        Zapisz zgodę
                      </Button>
                    </div>
                  </div>
                )}
              </section>
            );
          })}
      </CardContent>
    </Card>
  );
}

/** Jedno zdanie o wierszu rejestru: kanał, udzielenie, źródło, wersja, potwierdzenie, stan. */
export function describeEntry(entry: ConsentEntry, now: Date = new Date()): string {
  const channel = entry.channel ? `${CHANNEL_LABEL[entry.channel] ?? entry.channel}: ` : "";
  const granted = `udzielona ${formatDateTime(entry.grantedAt)} (${SOURCE_LABEL[entry.source] ?? entry.source}, treść ${entry.contentVersion})`;
  const confirmed =
    entry.confirmedAt && entry.confirmedVia
      ? `, potwierdzona przez klienta ${formatDateTime(entry.confirmedAt)} (${CONFIRMATION_LABEL[entry.confirmedVia] ?? entry.confirmedVia})`
      : "";
  const status = clientConsentStatus(entry, now);
  if (status === "aktywna") return `${channel}${granted}${confirmed} — aktywna`;
  if (status === "niepotwierdzona") {
    const deadline = new Date(new Date(entry.grantedAt).getTime() + CONSENT_CONFIRMATION_TTL_MS).toISOString();
    return `${channel}${granted} — niepotwierdzona: czeka na potwierdzenie klienta do ${formatDateTime(deadline)}, do tego czasu bez wiadomości`;
  }
  if (status === "wygasla") return `${channel}${granted} — niepotwierdzona, wygasła (bez wiadomości)`;
  const how = entry.withdrawnSource ? `, ${WITHDRAWAL_LABEL[entry.withdrawnSource] ?? entry.withdrawnSource}` : "";
  return `${channel}${granted}${confirmed} — wycofana ${formatDateTime(entry.withdrawnAt ?? "")}${how}`;
}

/**
 * Ostrzeżenie przy aktywnej zgodzie, której numer albo adres nie zgadza się
 * już z kartą: wiadomości na ten kanał nie wyjdą (zgoda dotyczy starego
 * kontaktu). null = brak ostrzeżenia.
 */
export function contactChangedNote(entry: ConsentEntry, now: Date = new Date()): string | null {
  if (entry.contactMatchesCard !== false || clientConsentStatus(entry, now) !== "aktywna") return null;
  const what = entry.channel === "email" ? "Adres e-mail" : "Numer";
  return `${what} na karcie zmieniony po zgodzie — wiadomości tym kanałem nie wyjdą, dopóki klient nie da zgody na nowy kontakt.`;
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString("pl-PL", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Warsaw" });
}

/** Odpowiedź błędu (np. strona 500 z proxy) nie musi być JSON-em. */
async function readJson(res: Response): Promise<ConsentResponse | null> {
  try {
    return (await res.json()) as ConsentResponse;
  } catch {
    return null;
  }
}
