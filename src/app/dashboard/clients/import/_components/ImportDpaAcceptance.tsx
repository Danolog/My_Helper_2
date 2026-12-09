"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useSalonRole } from "@/components/dashboard/role-provider";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { acceptDpa } from "@/lib/client-import/submit";
import {
  DPA_ACCEPT_ERROR_TEXT,
  DPA_CHANGED_TEXT,
  DPA_OWNER_ONLY_TEXT,
  DPA_REQUIRED_TEXT,
  DPA_UNAVAILABLE_TEXT,
  DPA_VERSION_CHANGED_TEXT,
  dpaCheckboxLabel,
  dpaLinkText,
} from "@/lib/client-import/texts";
import { checkoutDpaConsent, type CheckoutTermsConsent } from "@/lib/legal/checkout-consent";

/**
 * Akceptacja umowy powierzenia na ekranie importu (#840/#841): tekst, odnośnik do
 * bieżącej wersji umowy (nowa karta), pole „Akceptuję … (wersja X)” i „Zaakceptuj”.
 * Zapis: `POST /api/legal/dpa-acceptance` z wersją z pola; po sukcesie `onAccepted`
 * odświeża stan bramek, a odpowiedź 200 z kluczy odblokowuje import.
 *
 * 409 (umowa zmieniła się od otwarcia ekranu): komunikat, pole pokazuje wersję
 * i odnośnik z odpowiedzi serwera, zaznaczenie znika, stan bramek się odświeża.
 * Recepcja i pracownik widzą tylko tekst, że akceptuje właścicielka (trasa i tak
 * odpowiada im 403). Wersja i odnośnik z rejestru dokumentów — tego samego, z którym
 * trasa porównuje wersję.
 */
export function ImportDpaAcceptance({
  outdated,
  onAccepted,
  textTestId,
  textRole,
}: {
  /** Akceptacja dotyczy starszej wersji umowy: tekst o zmianie umowy. */
  outdated: boolean;
  /** Odświeżenie stanu bramek importu (sukces, 409 albo odmowa stanu salonu). */
  onAccepted: () => void;
  textTestId?: string;
  textRole?: "status";
}) {
  const role = useSalonRole();
  const fieldId = useId();
  const [consent, setConsent] = useState<CheckoutTermsConsent | null>(() => checkoutDpaConsent());
  const [checked, setChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<"versionChanged" | "error" | null>(null);

  const text = (
    <p className="text-base" role={textRole} data-testid={textTestId}>
      {outdated ? DPA_CHANGED_TEXT : DPA_REQUIRED_TEXT}
    </p>
  );

  if (role !== "owner") {
    return (
      <div className="flex flex-col gap-3">
        {text}
        <p className="text-sm text-muted-foreground">{DPA_OWNER_ONLY_TEXT}</p>
      </div>
    );
  }

  if (consent === null) {
    return (
      <div className="flex flex-col gap-3">
        {text}
        <p className="text-sm text-muted-foreground">{DPA_UNAVAILABLE_TEXT}</p>
      </div>
    );
  }

  async function submit() {
    if (!checked || submitting || consent === null) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const outcome = await acceptDpa(consent.version);
      if (outcome.kind === "ok" || outcome.kind === "refused") {
        onAccepted();
      } else if (outcome.kind === "versionChanged") {
        setConsent({ version: outcome.version, href: outcome.href });
        setChecked(false);
        setNotice("versionChanged");
        onAccepted();
      } else {
        setNotice("error");
      }
    } catch {
      setNotice("error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {text}
      {/* Nowa karta: przejście do umowy nie zamyka importu. */}
      <Link
        href={consent.href}
        target="_blank"
        rel="noopener noreferrer"
        className="self-start text-sm text-primary underline underline-offset-2"
      >
        {dpaLinkText(consent.version)}
      </Link>
      {notice === "versionChanged" && (
        <p role="status" className="text-sm">
          {DPA_VERSION_CHANGED_TEXT}
        </p>
      )}
      {/* Cały wiersz jest etykietą (cel dotyku ≥ 44 px). */}
      <label
        htmlFor={fieldId}
        className="flex min-h-11 cursor-pointer items-start gap-3 text-left text-sm leading-snug"
      >
        <Checkbox
          id={fieldId}
          checked={checked}
          onCheckedChange={(value) => setChecked(value === true)}
          disabled={submitting}
          required
          className="mt-0.5 h-5 w-5"
        />
        <span>{dpaCheckboxLabel(consent.version)}</span>
      </label>
      {notice === "error" && (
        <p role="alert" className="text-sm text-destructive">
          {DPA_ACCEPT_ERROR_TEXT}
        </p>
      )}
      <Button className="min-h-11 self-start" disabled={!checked || submitting} onClick={() => void submit()}>
        Zaakceptuj
      </Button>
    </div>
  );
}
