"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { LegalAcceptanceFields } from "@/components/legal/legal-acceptance-fields";
import { WizardProgress } from "@/components/onboarding/wizard-progress";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useNetworkStatus } from "@/hooks/use-network-status";
import { useScrollToFirstError } from "@/hooks/use-scroll-to-first-error";
import { useStickyFooterScrollPadding } from "@/hooks/use-sticky-footer-scroll-padding";
import { mutationFetch } from "@/lib/api-client";
import { BETA_INVITE_ONLY_CODE, BETA_INVITE_ONLY_MESSAGE } from "@/lib/beta-access";
import {
  LEGAL_ACCEPTANCE_REQUIRED_CODE,
  LEGAL_ACCEPTANCE_REQUIRED_MESSAGE,
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENTS_CHANGED_MESSAGE,
  isLegalAcceptanceComplete,
  legalAcceptanceForm,
  legalAcceptanceFormWithVersions,
  legalAcceptanceRequestFields,
  type LegalAcceptanceChecks,
  type LegalAcceptanceForm,
} from "@/lib/legal/documents";
import {
  OWNER_MARKETING_CONSENT_CURRENT_VERSION,
  OWNER_MARKETING_CONSENT_PRIVACY_LINK_LABEL,
  ownerMarketingConsentText,
} from "@/lib/onboarding/owner-marketing-consent";
import { afterSalonCreatedPath, replaceLocation } from "@/lib/onboarding/wizard-client";
import { SETUP_SCREEN_COPY, setupErrorCounter } from "@/lib/onboarding/wizard-copy";
import { normalizePolishPhoneNumber } from "@/lib/phone";
import { usePublicAppOrigin } from "@/lib/public-app-origin";
import {
  REGISTRATION_PARAM_MAX_LENGTH,
  hasRegistrationParams,
  isValidRegistrationParam,
  pickRegistrationParams,
  type RegistrationSource,
} from "@/lib/registration-params";
import { useSuppressInstallPrompt } from "@/lib/pwa/install-prompt-visibility";
import {
  SALON_CITY_INVALID_MESSAGE,
  SALON_CITY_MAX_LENGTH,
  normalizeSalonPlaceName,
  salonCityField,
} from "@/lib/salon-city";
import {
  SALON_ADDRESS_MAX_LENGTH,
  SALON_PHONE_INVALID_MESSAGE,
  SALON_PHONE_MAX_LENGTH,
} from "@/lib/salon-contact-fields";
import { WIZARD_INDUSTRY_TILES, type SalonIndustryType } from "@/lib/salon-industry";
import {
  SALON_NAME_INVALID_MESSAGE,
  SALON_NAME_MAX_LENGTH,
  SALON_NAME_MIN_LENGTH,
  isValidSalonName,
} from "@/lib/salon-name";
import { cn } from "@/lib/utils";

const ID = "salon-setup";

/** Pola ekranu w kolejności na ekranie — w tej kolejności szukamy pierwszego błędu. */
const FIELD_ORDER = ["salonName", "industryType", "phone", "address", "city", "code", "legal"] as const;
type FieldKey = (typeof FIELD_ORDER)[number];
type FieldErrors = Partial<Record<FieldKey, string>>;

/** Pola, których błąd z serwera (`details` odpowiedzi 400) pokazujemy przy polu. */
const SERVER_FIELDS: ReadonlySet<string> = new Set(["salonName", "industryType", "phone", "address", "city"]);

/** Wartość kafelka „Inne” w formularzu (do serwera idzie `null`). */
const OTHER_INDUSTRY = "other";

function tileValue(value: SalonIndustryType | null): string {
  return value ?? OTHER_INDUSTRY;
}

/** Przykładowa domena w podpowiedzi nazwy, gdy adres publiczny jest nieznany. */
const FALLBACK_HOST = "myhelper.pl";

/** Adres strony nie zmienia się bez nawigacji, więc subskrypcja nic nie robi. */
const subscribeToNothing = () => () => {};
const readSearch = () => window.location.search;
const readSearchOnServer = () => "";

/**
 * Parametry źródła rejestracji z adresu (`ref`, `utm_*`, `code`; spec 7.1)
 * — tylko odczyt adresu, bez zapisu w urządzeniu. Na serwerze i przy
 * hydratacji pusty adres.
 */
function useLocationSearch(): string {
  return useSyncExternalStore(subscribeToNothing, readSearch, readSearchOnServer);
}

/** Treść zgody marketingowej bieżącej wersji (rejestr w kodzie, 1.7). */
const MARKETING_CONSENT_TEXT = ownerMarketingConsentText(OWNER_MARKETING_CONSENT_CURRENT_VERSION) ?? "";

interface SalonSetupScreenProps {
  /**
   * Flaga `ONBOARDING_WIZARD` policzona na serwerze (layout panelu albo
   * strona „Dziś”). Włączona: pasek postępu i przejście do
   * `/dashboard/start`; wyłączona: przejście na `/dashboard` jak dotąd.
   */
  wizardOn: boolean;
  /**
   * Pola akceptacji regulaminu i umowy powierzenia; domyślnie stan z rejestru
   * dokumentów (przed publikacją `null`: bez pól). Umowę z salonem zawieramy
   * przy zakładaniu salonu (regulamin pkt 6.3, umowa powierzenia § 1 ust. 4).
   */
  legalForm?: LegalAcceptanceForm | null;
  /**
   * Adres portalu klienta (`clientHomePath()` liczone na serwerze). Podany:
   * link „Jestem klientem” w treści nad stopką, widoczny bez przewijania
   * całego formularza (recenzja Mili N4). Brak: bez linku.
   */
  clientPortalHref?: string;
  /**
   * Flaga `OWNER_MARKETING_CONSENT` policzona na serwerze. Włączona: pole
   * zgody na e-maile MyHelper (niezaznaczone, nieobowiązkowe; treść 1.7
   * z rejestru wersji). Wyłączona (domyślnie): pola nie ma i nic o zgodzie
   * nie idzie do serwera.
   */
  marketingConsentOn?: boolean;
}

/**
 * Komunikat przy polu. Bez `role="alert"` (recenzja Mili N1): pole czyta go
 * przez `aria-describedby`, a jedynym regionem na żywo jest licznik nad
 * przyciskiem — inaczej czytnik dostawał kilka alertów naraz.
 */
function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (!message) return null;
  return (
    <p id={id} className="flex items-start gap-1.5 text-sm font-medium text-destructive">
      <span aria-hidden="true" className="font-bold">
        !
      </span>
      {message}
    </p>
  );
}

/**
 * Ekran 1 kreatora 4.0 — „Twój salon” (spec 1.1, sekcja 3; aneks A 1.1–1.12).
 * Ten sam komponent w obu wejściach zakładania salonu: gałąź konta bez
 * salonu w layoucie panelu i `today-client.tsx`.
 *
 * Jedno żądanie `POST /api/register-subscription` z nazwą, branżą,
 * telefonem, adresem i akceptacjami (C2); plan okresu próbnego ustawia
 * serwer (B1). Z1: przycisk zawsze aktywny poza zapisem — kliknięcie
 * sprawdza pola, pokazuje błędy przy polach i licznik nad przyciskiem,
 * przewija do pierwszego błędu. Po sukcesie (i po 409 — salon już jest)
 * twarda nawigacja (D1).
 *
 * Do komponentu nie trafia nic z sesji: konto bierze trasa po stronie serwera.
 *
 * Źródło rejestracji (spec 7.1): parametry `ref`, `utm_*`, `code` z adresu
 * idą w polu `source`; kod polecenia wpisany ręcznie wygrywa
 * (`codeEnteredManually`). Pole kodu rozwinięte i wypełnione, gdy adres ma
 * `code` albo `ref` (podpowiedź 1.8). Zgoda marketingowa (7.2) za flagą.
 */
export function SalonSetupScreen({
  wizardOn,
  legalForm: initialLegalForm = legalAcceptanceForm(),
  clientPortalHref,
  marketingConsentOn = false,
}: SalonSetupScreenProps) {
  const [salonName, setSalonName] = useState("");
  const [industry, setIndustry] = useState<SalonIndustryType | null | undefined>(undefined);
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [noPremises, setNoPremises] = useState(false);
  // Wersje dokumentów: z rejestru, a po odmowie 400 z nowszymi wersjami — z odpowiedzi trasy.
  const [legalForm, setLegalForm] = useState<LegalAcceptanceForm | null>(initialLegalForm);
  const [legalChecks, setLegalChecks] = useState<LegalAcceptanceChecks>({ terms: false, dpa: false });
  const [marketingConsent, setMarketingConsent] = useState(false);
  // Kod polecenia: `null` = pole nieruszane (wartość z adresu); tekst = wpis właściciela.
  const [codeInput, setCodeInput] = useState<string | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const codeInputRef = useRef<HTMLInputElement>(null);
  const urlParams = pickRegistrationParams(useLocationSearch());
  const codeFromLink = urlParams.code ?? urlParams.ref ?? "";
  const codeValue = codeInput ?? codeFromLink;
  const codeExpanded = codeOpen || codeFromLink !== "";
  const codeEdited = codeInput !== null && codeInput.trim() !== codeFromLink;
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState("");
  const [lockBusy, setLockBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const { isOnline } = useNetworkStatus();
  const scrollToFirstError = useScrollToFirstError();
  const origin = usePublicAppOrigin();
  const host = origin ? origin.replace(/^https?:\/\//, "") : FALLBACK_HOST;
  const footerRef = useStickyFooterScrollPadding<HTMLDivElement>();
  // Dymek instalacji aplikacji zasłaniał pola i przycisk (K-PWA).
  useSuppressInstallPrompt();

  // Rozwinięcie kliknięciem: przycisk znika, więc fokus przechodzi na pole kodu
  // (WCAG 2.4.3). Pole rozwinięte przez kod z adresu nie zmienia `codeOpen`,
  // więc wtedy fokus zostaje tam, gdzie był.
  useEffect(() => {
    if (codeOpen) codeInputRef.current?.focus();
  }, [codeOpen]);

  const validate = (): FieldErrors => {
    const errors: FieldErrors = {};
    if (!isValidSalonName(salonName)) errors.salonName = SALON_NAME_INVALID_MESSAGE;
    if (industry === undefined) errors.industryType = SETUP_SCREEN_COPY.industryRequired;
    const trimmedPhone = phone.trim();
    if (trimmedPhone === "") errors.phone = SETUP_SCREEN_COPY.phoneRequired;
    else if (trimmedPhone.length > SALON_PHONE_MAX_LENGTH || normalizePolishPhoneNumber(trimmedPhone) === null) {
      errors.phone = SALON_PHONE_INVALID_MESSAGE;
    }
    // Miasto nieobowiązkowe; wpisane sprawdzamy tą samą regułą co serwer (src/lib/salon-city.ts).
    if (!salonCityField.safeParse(city).success) errors.city = SALON_CITY_INVALID_MESSAGE;
    const typedCode = codeInput?.trim() ?? "";
    if (codeEdited && typedCode !== "" && !isValidRegistrationParam(typedCode)) {
      errors.code = SETUP_SCREEN_COPY.codeInvalid;
    }
    if (!isLegalAcceptanceComplete(legalForm, legalChecks)) errors.legal = LEGAL_ACCEPTANCE_REQUIRED_MESSAGE;
    return errors;
  };

  /**
   * Pole `source`: parametry z adresu, a kod wpisany ręcznie (inny niż
   * z linku) zastępuje `code` z adresu. Wyczyszczone pole = bez kodu.
   * Brak parametrów = brak pola.
   */
  const buildSource = (): RegistrationSource | undefined => {
    const source: RegistrationSource = { ...urlParams };
    if (codeEdited) {
      const typed = codeInput?.trim() ?? "";
      if (typed !== "") {
        source.code = typed;
        source.codeEnteredManually = true;
      } else {
        delete source.code;
      }
    }
    return hasRegistrationParams(source) ? source : undefined;
  };

  // Błędy klienta liczone na bieżąco po pierwszej próbie (znikają po
  // poprawieniu pola); błąd z serwera trzyma się do zmiany swojego pola.
  const errors: FieldErrors = { ...(attempted ? validate() : {}), ...serverErrors };
  const errorCount = FIELD_ORDER.filter((key) => errors[key]).length;

  /** Identyfikator elementu, na który idzie fokus przy błędzie pola. */
  const focusTarget = (key: FieldKey): string => {
    switch (key) {
      case "salonName":
        return `${ID}-name`;
      case "industryType":
        return `${ID}-industry-${tileValue(industry ?? WIZARD_INDUSTRY_TILES[0]?.value ?? null)}`;
      case "phone":
        return `${ID}-phone`;
      case "address":
        return `${ID}-address`;
      case "city":
        return `${ID}-city`;
      case "code":
        return `${ID}-code`;
      case "legal":
        return legalChecks.terms ? `${ID}-accept-dpa` : `${ID}-accept-terms`;
    }
  };

  const focusFirstError = (found: FieldErrors) => {
    scrollToFirstError(FIELD_ORDER.filter((key) => found[key]).map(focusTarget));
  };

  const clearServerError = (key: FieldKey) => {
    setServerErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setAttempted(true);
    setFormError("");
    setLockBusy(false);
    const found = { ...validate(), ...serverErrors };
    if (Object.keys(found).length > 0) {
      focusFirstError(found);
      return;
    }

    setSubmitting(true);
    const source = buildSource();
    const cityValue = normalizeSalonPlaceName(city);
    try {
      const res = await mutationFetch("/api/register-subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          salonName: salonName.trim(),
          industryType: industry ?? null,
          phone: phone.trim(),
          address: noPremises || address.trim() === "" ? null : address.trim(),
          // Także bez lokalu: miasto, w którym salon przyjmuje albo do którego dojeżdża.
          // Puste pole = bez klucza (serwer zapisze null).
          ...(cityValue ? { city: cityValue } : {}),
          ...legalAcceptanceRequestFields(legalForm, legalChecks, "create_salon"),
          ...(source ? { source } : {}),
          // Zgoda tylko przy włączonej fladze i zaznaczonym polu, z numerem wersji treści.
          ...(marketingConsentOn && marketingConsent
            ? { marketingConsent: true, marketingConsentVersion: OWNER_MARKETING_CONSENT_CURRENT_VERSION }
            : {}),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        code?: string;
        details?: Record<string, string>;
        requiredVersions?: unknown;
      };

      // 409: salon konta już jest (druga karta, podwójne kliknięcie) — dalej,
      // bez komunikatu. Pól z tej karty serwer nie zapisuje.
      if ((res.ok && data.success) || res.status === 409) {
        replaceLocation(afterSalonCreatedPath(wizardOn));
        return; // przycisk zostaje w stanie „Zakładam…” do przeładowania strony
      }

      if (data.code === BETA_INVITE_ONLY_CODE) {
        setFormError(BETA_INVITE_ONLY_MESSAGE);
      } else if (data.code === LEGAL_ACCEPTANCE_REQUIRED_CODE) {
        // Dokument zmienił się przy otwartym formularzu: nowe wersje z odpowiedzi, bez
        // przeładowania; zaznaczenie zmienionego dokumentu dotyczyło poprzedniej wersji.
        const update = legalAcceptanceFormWithVersions(legalForm, data.requiredVersions);
        if (update !== null) {
          setLegalForm(update.form);
          setLegalChecks((checks) => ({
            terms: checks.terms && !update.changed.terms,
            dpa: checks.dpa && !update.changed.dpa,
          }));
        }
        const legalError = { legal: update !== null ? LEGAL_DOCUMENTS_CHANGED_MESSAGE : LEGAL_ACCEPTANCE_REQUIRED_MESSAGE };
        setServerErrors(legalError);
        focusFirstError(legalError);
      } else if (data.code === "LOCK_BUSY") {
        setLockBusy(true);
        setFormError(SETUP_SCREEN_COPY.lockBusy);
      } else if (res.status === 400 && data.details) {
        const fieldErrors: FieldErrors = {};
        for (const [field, message] of Object.entries(data.details)) {
          if (SERVER_FIELDS.has(field)) fieldErrors[field as FieldKey] = message;
        }
        if (Object.keys(fieldErrors).length > 0) {
          setServerErrors(fieldErrors);
          focusFirstError(fieldErrors);
        } else {
          setFormError(SETUP_SCREEN_COPY.genericError);
        }
      } else {
        setFormError(SETUP_SCREEN_COPY.genericError);
      }
    } catch {
      setFormError(SETUP_SCREEN_COPY.offline);
    }
    setSubmitting(false);
  };

  const phoneHintId = `${ID}-phone-hint`;
  const nameHintId = `${ID}-name-hint`;
  const addressHintId = `${ID}-address-hint`;
  const cityHintId = `${ID}-city-hint`;
  const codeHintId = `${ID}-code-hint`;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-120 flex-col">
      <header className="flex items-center justify-between gap-3 px-4 pt-4">
        {wizardOn ? <WizardProgress step={1} className="flex-1" /> : <span aria-hidden="true" />}
        {/* Ten widok nie ma nawigacji panelu, więc wylogowanie jest tutaj. */}
        <SignOutButton variant="ghost" />
      </header>

      <form noValidate onSubmit={handleSubmit} className="flex flex-1 flex-col">
        <div className="flex-1 space-y-6 px-4 py-6">
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold">{SETUP_SCREEN_COPY.title}</h1>
            <p className="text-muted-foreground">{SETUP_SCREEN_COPY.subtitle}</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor={`${ID}-name`}>{SETUP_SCREEN_COPY.nameLabel}</Label>
            <Input
              id={`${ID}-name`}
              value={salonName}
              onChange={(e) => {
                setSalonName(e.target.value);
                clearServerError("salonName");
              }}
              required
              minLength={SALON_NAME_MIN_LENGTH}
              maxLength={SALON_NAME_MAX_LENGTH}
              autoComplete="organization"
              aria-invalid={errors.salonName ? true : undefined}
              aria-describedby={errors.salonName ? `${ID}-name-error ${nameHintId}` : nameHintId}
              className={cn(errors.salonName && "border-2")}
            />
            <FieldError id={`${ID}-name-error`} message={errors.salonName} />
            <p id={nameHintId} className="text-sm text-muted-foreground">
              {SETUP_SCREEN_COPY.nameHint(host)}
            </p>
          </div>

          <fieldset
            role="radiogroup"
            aria-labelledby={`${ID}-industry-legend`}
            aria-describedby={errors.industryType ? `${ID}-industry-error` : undefined}
            aria-required="true"
            // N2: stan błędu na grupie — `aria-invalid` na pojedynczym polu opcji nie jest obsługiwany.
            aria-invalid={errors.industryType ? true : undefined}
            className="space-y-2"
          >
            <legend id={`${ID}-industry-legend`} className="mb-2 text-sm font-medium">
              {SETUP_SCREEN_COPY.industryLegend}
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {WIZARD_INDUSTRY_TILES.map((tile, index) => {
                const value = tileValue(tile.value);
                const checked = industry !== undefined && tileValue(industry) === value;
                const last = index === WIZARD_INDUSTRY_TILES.length - 1;
                return (
                  <label
                    key={value}
                    className={cn(
                      "relative flex min-h-13 cursor-pointer items-center justify-center gap-2 rounded-lg border-[1.5px] border-field px-3 text-base font-medium",
                      "has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-primary has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background",
                      checked && "border-2 border-primary bg-primary/10",
                      errors.industryType && !checked && "border-2 border-destructive",
                      last && "col-span-2"
                    )}
                  >
                    {/* Pole nakrywa kafelek (przezroczyste): klik, klawiatura i E2E trafiają w kontrolkę. */}
                    <input
                      id={`${ID}-industry-${value}`}
                      type="radio"
                      name={`${ID}-industry`}
                      value={value}
                      checked={checked}
                      onChange={() => {
                        setIndustry(tile.value);
                        clearServerError("industryType");
                      }}
                      className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
                    />
                    {tile.label}
                    {checked && <span aria-hidden="true">✓</span>}
                  </label>
                );
              })}
            </div>
            <FieldError id={`${ID}-industry-error`} message={errors.industryType} />
          </fieldset>

          <div className="space-y-2">
            <Label htmlFor={`${ID}-phone`}>{SETUP_SCREEN_COPY.phoneLabel}</Label>
            <Input
              id={`${ID}-phone`}
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                clearServerError("phone");
              }}
              placeholder={SETUP_SCREEN_COPY.phonePlaceholder}
              required
              maxLength={SALON_PHONE_MAX_LENGTH}
              aria-invalid={errors.phone ? true : undefined}
              aria-describedby={errors.phone ? `${ID}-phone-error ${phoneHintId}` : phoneHintId}
              className={cn(errors.phone && "border-2")}
            />
            <FieldError id={`${ID}-phone-error`} message={errors.phone} />
            <p id={phoneHintId} className="text-sm text-muted-foreground">
              {SETUP_SCREEN_COPY.phoneHint(industry)}
            </p>
          </div>

          <div className="space-y-3">
            {!noPremises && (
              <div className="space-y-2">
                <Label htmlFor={`${ID}-address`}>{SETUP_SCREEN_COPY.addressLabel}</Label>
                <Input
                  id={`${ID}-address`}
                  value={address}
                  onChange={(e) => {
                    setAddress(e.target.value);
                    clearServerError("address");
                  }}
                  placeholder={SETUP_SCREEN_COPY.addressPlaceholder}
                  autoComplete="street-address"
                  maxLength={SALON_ADDRESS_MAX_LENGTH}
                  aria-invalid={errors.address ? true : undefined}
                  aria-describedby={errors.address ? `${ID}-address-error ${addressHintId}` : addressHintId}
                  className={cn(errors.address && "border-2")}
                />
                <FieldError id={`${ID}-address-error`} message={errors.address} />
                <p id={addressHintId} className="text-sm text-muted-foreground">
                  {SETUP_SCREEN_COPY.addressHint(industry)}
                </p>
              </div>
            )}
            {/* Cały wiersz jest etykietą: cel dotyku ≥ 44 px, pełna szerokość. */}
            <label
              htmlFor={`${ID}-no-premises`}
              className="flex min-h-11 w-full cursor-pointer items-center gap-3 text-sm leading-snug"
            >
              <Checkbox
                id={`${ID}-no-premises`}
                checked={noPremises}
                onCheckedChange={(checked) => {
                  setNoPremises(checked);
                  clearServerError("address");
                }}
                className="h-5 w-5"
              />
              <span>{SETUP_SCREEN_COPY.noPremises}</span>
            </label>
          </div>

          <div className="space-y-2">
            <Label htmlFor={`${ID}-city`}>{SETUP_SCREEN_COPY.cityLabel}</Label>
            <Input
              id={`${ID}-city`}
              value={city}
              onChange={(e) => {
                setCity(e.target.value);
                clearServerError("city");
              }}
              placeholder={SETUP_SCREEN_COPY.cityPlaceholder}
              autoComplete="address-level2"
              maxLength={SALON_CITY_MAX_LENGTH}
              aria-invalid={errors.city ? true : undefined}
              aria-describedby={errors.city ? `${ID}-city-error ${cityHintId}` : cityHintId}
              className={cn(errors.city && "border-2")}
            />
            <FieldError id={`${ID}-city-error`} message={errors.city} />
            <p id={cityHintId} className="text-sm text-muted-foreground">
              {SETUP_SCREEN_COPY.cityHint}
            </p>
          </div>

          <div className="space-y-2">
            {codeExpanded ? (
              <>
                <Label htmlFor={`${ID}-code`}>{SETUP_SCREEN_COPY.codeLabel}</Label>
                <Input
                  ref={codeInputRef}
                  id={`${ID}-code`}
                  value={codeValue}
                  onChange={(e) => {
                    setCodeInput(e.target.value);
                    clearServerError("code");
                  }}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={REGISTRATION_PARAM_MAX_LENGTH}
                  aria-invalid={errors.code ? true : undefined}
                  aria-describedby={
                    [errors.code ? `${ID}-code-error` : null, codeFromLink !== "" ? codeHintId : null]
                      .filter(Boolean)
                      .join(" ") || undefined
                  }
                  className={cn(errors.code && "border-2")}
                />
                <FieldError id={`${ID}-code-error`} message={errors.code} />
                {codeFromLink !== "" && (
                  <p id={codeHintId} className="text-sm text-muted-foreground">
                    {SETUP_SCREEN_COPY.codeHintFromLink}
                  </p>
                )}
              </>
            ) : (
              <button
                type="button"
                onClick={() => setCodeOpen(true)}
                className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline"
              >
                {SETUP_SCREEN_COPY.codeToggle}
              </button>
            )}
          </div>

          {marketingConsentOn && (
            <div className="space-y-1" data-testid="owner-marketing-consent">
              {/* Osobno od regulaminu, niezaznaczone, nieobowiązkowe (7.2). */}
              <label
                htmlFor={`${ID}-marketing-consent`}
                className="flex min-h-11 w-full cursor-pointer items-start gap-3 text-sm leading-snug"
              >
                <Checkbox
                  id={`${ID}-marketing-consent`}
                  checked={marketingConsent}
                  onCheckedChange={(checked) => setMarketingConsent(checked === true)}
                  disabled={submitting}
                  className="mt-0.5 h-5 w-5"
                />
                <span data-testid="owner-marketing-consent-text">{MARKETING_CONSENT_TEXT}</span>
              </label>
              <p className="pl-8 text-sm">
                {/* Nowa karta: przejście do polityki nie kasuje wypełnionego formularza. */}
                <Link
                  href={LEGAL_DOCUMENTS.privacy.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary underline-offset-2 hover:underline"
                >
                  {OWNER_MARKETING_CONSENT_PRIVACY_LINK_LABEL}
                </Link>
              </p>
            </div>
          )}

          <div className="space-y-2">
            <LegalAcceptanceFields
              form={legalForm}
              checks={legalChecks}
              onChange={(checks) => {
                setLegalChecks(checks);
                clearServerError("legal");
              }}
              idPrefix={ID}
              disabled={submitting}
            />
            <FieldError id={`${ID}-legal-error`} message={errors.legal} />
          </div>

          {clientPortalHref && (
            <p className="text-center text-sm text-muted-foreground">
              <Link
                href={clientPortalHref}
                className="inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground"
              >
                {SETUP_SCREEN_COPY.clientPortalLink}
              </Link>
            </p>
          )}
        </div>

        {/* Główna akcja przyklejona do dołu: ekran 1 nie mieści się na telefonie. */}
        <div ref={footerRef} className="sticky bottom-0 space-y-2 border-t bg-background px-4 pt-3 pb-[max(1.125rem,env(safe-area-inset-bottom))]">
          {errorCount > 0 && (
            <p role="status" className="text-sm font-medium text-destructive">
              {setupErrorCounter(errorCount)}
            </p>
          )}
          {!isOnline && !formError && (
            <p role="status" className="text-sm text-muted-foreground">
              {SETUP_SCREEN_COPY.offline}
            </p>
          )}
          {formError && (
            <p role="alert" className="text-sm font-medium text-destructive">
              {formError}
            </p>
          )}
          <Button type="submit" size="lg" className="w-full" disabled={submitting}>
            {submitting
              ? SETUP_SCREEN_COPY.submitting
              : lockBusy
                ? SETUP_SCREEN_COPY.retry
                : SETUP_SCREEN_COPY.submit}
          </Button>
        </div>
      </form>
    </div>
  );
}
