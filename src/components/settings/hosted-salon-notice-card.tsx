"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { mutationFetch } from "@/lib/api-client";
import type { SalonNotice, SalonNoticeBlock, SalonNoticeMissing } from "@/lib/legal/salon-notice";
import type { HostedSalonNoticePanel } from "@/lib/legal/salon-notice/panel";

/**
 * Informacja o danych klientów przygotowana przez MyHelper (Ustawienia → Dane salonu, sekcja
 * „Informacja o danych klientów”): podgląd treści, przycisk akceptacji obok podglądu ze zdaniem
 * o odpowiedzialności salonu jako administratora, wycofanie z ostrzeżeniem o linkach w e-mailach
 * z bonem i lista braków z linkami do pól formularza.
 *
 * Stan z GET /api/salon/privacy-notice (`data.hosted`); akceptacja POST, wycofanie DELETE
 * /api/salon/hosted-notice, po każdej zmianie stan czytany od nowa. Salon demonstracyjny
 * i salon tylko do odczytu (`lock`) widzą stan bez przycisków. Adres strony nie trafia
 * do pola własnego adresu. Kształt stanu: `HostedSalonNoticePanel` (wspólny z trasą GET).
 */

export const HOSTED_ACCEPT_LABEL = "Używam klauzuli przygotowanej przez MyHelper";
export const HOSTED_WITHDRAW_LABEL = "Wycofaj akceptację";
export const HOSTED_WITHDRAW_CONFIRM_LABEL = "Tak, wycofuję";
export const HOSTED_RESPONSIBILITY_TEXT =
  "Klikając przycisk, przyjmujesz tę treść jako informację Twojego salonu. Administratorem danych klientów jest Twój salon i to salon odpowiada za to, żeby informacja była prawdziwa i kompletna. MyHelper publikuje ją w imieniu salonu, na jego polecenie.";
export const HOSTED_LINK_WARNING =
  "Po wycofaniu akceptacji albo po wygaśnięciu dostępu do MyHelper (tryb tylko do odczytu) strona informacji przestaje działać, a link do niej w wysłanych już e-mailach z bonem przestaje się otwierać. Jeśli sprzedajesz bony, przed wycofaniem wpisz własny adres informacji.";

/** Brakujące dane: etykieta pola jak w formularzu i kotwica pola. */
const MISSING_FIELDS: Record<SalonNoticeMissing, { label: string; href: string }> = {
  legalName: { label: "Pełna nazwa firmy (jak w CEIDG albo KRS)", href: "#salon-legal-name" },
  salonName: { label: "Nazwa salonu", href: "#salon-name" },
  email: { label: "Email kontaktowy", href: "#salon-email" },
  operator: {
    label: "Dane salonu zamiast danych MyHelper (nazwa i e-mail Twojego salonu)",
    href: "#salon-email",
  },
};

/** Status przy akceptacji w trybie tylko do odczytu: strona daje 404, klienci jej nie widzą. */
export const HOSTED_READ_ONLY_STATUS =
  "Akceptacja jest zapisana, ale strona informacji jest wyłączona do czasu wznowienia dostępu. Klienci jej teraz nie widzą.";

const LOCK_TEXT: Record<"demo" | "read_only", string> = {
  demo: "W salonie demonstracyjnym informacji o danych klientów nie publikujemy.",
  read_only:
    "Salon jest w trybie tylko do odczytu: strona informacji nie jest dostępna, a akceptację zmienisz po wznowieniu dostępu.",
};

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("pl-PL", {
    timeZone: "Europe/Warsaw",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

/** Treść wyłącznie jako węzły tekstowe (dane salonu w środku). */
function PreviewBlock({ block }: { block: SalonNoticeBlock }) {
  if (block.kind === "paragraph") return <p>{block.text}</p>;
  if (block.kind === "list") {
    return (
      <ul className="list-disc space-y-1 pl-5">
        {block.items.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    );
  }
  return (
    <table className="w-full border-collapse text-left text-xs">
      <thead>
        <tr>
          {block.columns.map((column, i) => (
            <th key={i} className="border p-1 font-semibold">
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {block.rows.map((row, i) => (
          <tr key={i}>
            {row.map((cell, j) => (
              <td key={j} className="border p-1 align-top">
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Preview({ notice }: { notice: SalonNotice }) {
  return (
    <div
      role="region"
      aria-label="Podgląd informacji o danych klientów"
      className="bg-muted/30 max-h-80 space-y-3 overflow-y-auto rounded-md border p-3 text-sm"
    >
      <p className="font-semibold">{notice.title}</p>
      {notice.intro.map((line, i) => (
        <p key={`i${i}`}>{line}</p>
      ))}
      {notice.sections.map((section, i) => (
        <div key={`s${i}`} className="space-y-2">
          <p className="font-medium">{section.heading}</p>
          {section.blocks.map((block, j) => (
            <PreviewBlock key={j} block={block} />
          ))}
        </div>
      ))}
      {notice.footer.map((line, i) => (
        <p key={`f${i}`} className="text-muted-foreground text-xs">
          {line}
        </p>
      ))}
    </div>
  );
}

interface HostedSalonNoticeCardProps {
  initial: HostedSalonNoticePanel;
  /** Salon ma zapisany własny adres: on ma pierwszeństwo przed informacją MyHelpera. */
  ownNoticeActive: boolean;
  /** Zmiana wartości (np. po zapisie danych salonu) = stan czytany od nowa. */
  refreshKey?: number;
}

export function HostedSalonNoticeCard({
  initial,
  ownNoticeActive,
  refreshKey = 0,
}: HostedSalonNoticeCardProps) {
  const [hostedState, setHostedState] = useState<HostedSalonNoticePanel>(initial);
  const [busy, setBusy] = useState(false);
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);

  useEffect(() => {
    setHostedState(initial);
  }, [initial]);

  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/salon/privacy-notice");
      const body = await res.json();
      if (res.ok && body?.success && body.data?.hosted)
        setHostedState(body.data.hosted as HostedSalonNoticePanel);
    } catch {
      // Zostaje ostatni znany stan; serwer i tak sprawdza akceptację przy publikacji.
    }
  }, []);

  useEffect(() => {
    if (refreshKey > 0) void reload();
  }, [refreshKey, reload]);

  const accept = async () => {
    setBusy(true);
    try {
      const res = await mutationFetch("/api/salon/hosted-notice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ templateId: hostedState.currentTemplateId }),
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.success) {
        toast.success(
          "Informacja MyHelper o danych klientów jest teraz informacją Twojego salonu."
        );
      } else if (body?.code === "SALON_NOTICE_DATA_MISSING" && Array.isArray(body.missing)) {
        setHostedState((prev) => ({ ...prev, missing: body.missing as SalonNoticeMissing[] }));
        toast.error(body.error ?? "Uzupełnij dane salonu");
      } else {
        toast.error(body?.error ?? "Nie udało się zapisać akceptacji");
      }
      await reload();
    } catch {
      toast.error("Nie udało się zapisać akceptacji");
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async () => {
    setBusy(true);
    try {
      const res = await mutationFetch("/api/salon/hosted-notice", { method: "DELETE" });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.success) {
        toast.success("Akceptacja wycofana. Strona informacji MyHelper już nie działa.");
        setConfirmWithdraw(false);
      } else {
        toast.error(body?.error ?? "Nie udało się wycofać akceptacji");
      }
      await reload();
    } catch {
      toast.error("Nie udało się wycofać akceptacji");
    } finally {
      setBusy(false);
    }
  };

  const { accepted, publishable, missing, preview, lock } = hostedState;
  const acceptedOn = formatDate(hostedState.acceptedAt);
  const canChange = lock === null;

  return (
    <div className="space-y-3 border-t pt-4" data-testid="hosted-salon-notice">
      <p className="font-medium">Informacja przygotowana przez MyHelper</p>
      <p className="text-muted-foreground text-sm">
        Nie masz własnej klauzuli? Możesz użyć informacji przygotowanej przez MyHelper. Treść
        uzupełnia się danymi Twojego salonu, a MyHelper publikuje ją pod stałym adresem.
      </p>

      {accepted ? (
        <p className="text-sm" data-testid="hosted-salon-notice-status">
          {lock === "read_only"
            ? HOSTED_READ_ONLY_STATUS
            : publishable
            ? `Używasz informacji przygotowanej przez MyHelper${acceptedOn ? ` (akceptacja ${acceptedOn})` : ""}.`
            : "Akceptacja jest zapisana, ale informacja nie jest publikowana: uzupełnij brakujące dane poniżej."}
        </p>
      ) : null}
      {accepted && ownNoticeActive ? (
        <p className="text-muted-foreground text-sm">
          Masz też wpisany własny adres informacji: klienci widzą ten adres, nie informację
          MyHelper.
        </p>
      ) : null}

      {lock ? <p className="text-muted-foreground text-sm">{LOCK_TEXT[lock]}</p> : null}

      {missing.length > 0 && lock !== "demo" ? (
        <div className="space-y-1 text-sm" data-testid="hosted-salon-notice-missing">
          <p>Do publikacji informacji brakuje danych salonu:</p>
          <ul className="list-disc pl-5">
            {missing.map((code) => (
              <li key={code}>
                <a href={MISSING_FIELDS[code].href} className="underline">
                  {MISSING_FIELDS[code].label}
                </a>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">Po uzupełnieniu kliknij „Zapisz dane salonu”.</p>
        </div>
      ) : null}

      {preview ? <Preview notice={preview} /> : null}

      {canChange && !accepted ? (
        <div className="space-y-2">
          <p className="text-muted-foreground text-sm">{HOSTED_RESPONSIBILITY_TEXT}</p>
          <Button
            type="button"
            variant="outline"
            onClick={accept}
            disabled={busy || missing.length > 0 || preview === null}
          >
            {HOSTED_ACCEPT_LABEL}
          </Button>
        </div>
      ) : null}

      {accepted ? <p className="text-muted-foreground text-sm">{HOSTED_LINK_WARNING}</p> : null}

      {canChange && accepted ? (
        confirmWithdraw ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="destructive" onClick={withdraw} disabled={busy}>
              {HOSTED_WITHDRAW_CONFIRM_LABEL}
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => setConfirmWithdraw(false)}
              disabled={busy}
            >
              Anuluj
            </Button>
          </div>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => setConfirmWithdraw(true)}
            disabled={busy}
          >
            {HOSTED_WITHDRAW_LABEL}
          </Button>
        )
      ) : null}
    </div>
  );
}
