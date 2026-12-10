/**
 * Ekran 1 kreatora 4.0 — „Twój salon” (`SalonSetupScreen`, spec 1.1 sekcja 3,
 * PR-1a). Zastępuje dawne okno zakładania salonu w obu wejściach (layout
 * panelu i „Dziś”).
 *
 * - bez wyboru planu: plan okresu próbnego ustawia serwer (B1), żądanie nie
 *   niesie `planSlug`;
 * - Z1: przycisk zawsze aktywny (poza zapisem); kliknięcie z błędami pokazuje
 *   błędy przy polach, licznik nad przyciskiem (`role="status"`), przewija
 *   do pierwszego błędu i ustawia na nim kursor; nic nie wysyła;
 * - jedno żądanie z nazwą, branżą, telefonem, adresem i akceptacjami (C2);
 * - po sukcesie i po 409 twarda nawigacja (D1): `/dashboard/start?wejscie=po_zalozeniu` przy
 *   włączonej fladze, `/dashboard` przy wyłączonej;
 * - 403 beta, 400 akceptacja, 400 pola, 503 `LOCK_BUSY`, 404, brak sieci;
 * - słownik tekstów: dla Barbera „Klienci”, dla innych „Klientki”.
 *
 * Atrapy: `mutationFetch`, `replaceLocation` (jsdom nie pozwala nadpisać
 * `window.location.replace`), `next/navigation` (przycisk wylogowania).
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SalonSetupScreen } from "@/components/onboarding/salon-setup-screen";
import { useInstallPromptSuppressed } from "@/lib/pwa/install-prompt-visibility";
import { mutationFetch } from "@/lib/api-client";
import { BETA_INVITE_ONLY_CODE, BETA_INVITE_ONLY_MESSAGE } from "@/lib/beta-access";
import {
  LEGAL_ACCEPTANCE_REQUIRED_MESSAGE,
  LEGAL_DOCUMENTS,
  LEGAL_DOCUMENTS_CHANGED_MESSAGE,
  legalAcceptanceForm,
  type LegalDocuments,
} from "@/lib/legal/documents";
import {
  OWNER_MARKETING_CONSENT_CURRENT_VERSION,
  OWNER_MARKETING_CONSENT_TEXTS,
} from "@/lib/onboarding/owner-marketing-consent";
import { replaceLocation } from "@/lib/onboarding/wizard-client";
import { SETUP_SCREEN_COPY, setupErrorCounter } from "@/lib/onboarding/wizard-copy";
import { SALON_CITY_INVALID_MESSAGE } from "@/lib/salon-city";
import { SALON_ADDRESS_MAX_LENGTH, SALON_PHONE_INVALID_MESSAGE } from "@/lib/salon-contact-fields";
import { SALON_NAME_INVALID_MESSAGE, SALON_NAME_MAX_LENGTH } from "@/lib/salon-name";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
vi.mock("@/lib/onboarding/wizard-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/onboarding/wizard-client")>();
  return { ...actual, replaceLocation: vi.fn() };
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const SUBMIT = { name: SETUP_SCREEN_COPY.submit };

function respond(body: unknown, status = 200) {
  vi.mocked(mutationFetch).mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
  );
}

function sentBody(): Record<string, unknown> {
  const options = vi.mocked(mutationFetch).mock.calls[0]?.[1];
  return JSON.parse(String(options?.body)) as Record<string, unknown>;
}

const scrollIntoView = vi.fn();

beforeEach(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.mocked(mutationFetch).mockReset();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function setup(props: Partial<Parameters<typeof SalonSetupScreen>[0]> = {}) {
  const user = userEvent.setup();
  render(<SalonSetupScreen wizardOn={false} legalForm={null} {...props} />);
  return {
    user,
    name: () => screen.getByLabelText(SETUP_SCREEN_COPY.nameLabel),
    phone: () => screen.getByLabelText(SETUP_SCREEN_COPY.phoneLabel),
    address: () => screen.queryByLabelText(SETUP_SCREEN_COPY.addressLabel),
    submit: () => screen.getByRole("button", SUBMIT),
  };
}

/** Wypełnia poprawny formularz: nazwa, branża, telefon. */
async function fillValid(
  user: ReturnType<typeof userEvent.setup>,
  { industry = "Paznokcie", phone = "600 100 200" } = {}
) {
  await user.type(screen.getByLabelText(SETUP_SCREEN_COPY.nameLabel), "  Studio Anny  ");
  await user.click(screen.getByRole("radio", { name: new RegExp(`^${industry}`) }));
  await user.type(screen.getByLabelText(SETUP_SCREEN_COPY.phoneLabel), phone);
}

describe("wygląd", () => {
  it("tytuł, podtytuł, bez kart planów i bez ceny", () => {
    setup();
    expect(screen.getByRole("heading", { name: SETUP_SCREEN_COPY.title })).toBeInTheDocument();
    expect(screen.getByText(SETUP_SCREEN_COPY.subtitle)).toBeInTheDocument();
    expect(screen.queryByText(/Basic|Pro\b|zł/)).toBeNull();
    expect(screen.queryByText(/Wybierz plan/)).toBeNull();
  });

  it("pięć kafelków branży (Z11) jako jedna grupa wyboru", () => {
    setup();
    const group = screen.getByRole("radiogroup", { name: SETUP_SCREEN_COPY.industryLegend });
    expect(within(group).getAllByRole("radio").map((r) => r.getAttribute("aria-label") ?? r.closest("label")?.textContent?.trim())).toEqual([
      "Paznokcie",
      "Fryzjerstwo",
      "Kosmetyka",
      "Barber",
      "Inne",
    ]);
  });

  it("pole nazwy: wymagane, puste, limit długości z walidacji serwera; podpowiedź adresu wizytówki", () => {
    const { name } = setup();
    expect(name()).toBeRequired();
    expect(name()).toHaveValue("");
    expect(name()).toHaveAttribute("maxLength", String(SALON_NAME_MAX_LENGTH));
    expect(screen.getByText(/Z nazwy powstanie adres Twojej wizytówki, np\. .+\/s\/studio-paznokci-ania$/)).toBeInTheDocument();
  });

  it("telefon otwiera klawiaturę telefonu; adres ma limit 200 znaków", () => {
    const { phone, address } = setup();
    expect(phone()).toHaveAttribute("type", "tel");
    expect(phone()).toHaveAttribute("inputMode", "tel");
    expect(address()).toHaveAttribute("maxLength", String(SALON_ADDRESS_MAX_LENGTH));
  });

  it("flaga wyłączona: bez paska postępu", () => {
    setup({ wizardOn: false });
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("flaga włączona: pasek „Krok 1 z 3 · Twój salon”", () => {
    setup({ wizardOn: true });
    const bar = screen.getByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "1");
    expect(bar).toHaveAttribute("aria-valuemax", "3");
    expect(screen.getByText("Krok 1 z 3 · Twój salon")).toBeInTheDocument();
  });

  it("„Potrzebuję pomocy” ukryte do decyzji (Z6)", () => {
    setup({ wizardOn: true });
    expect(screen.queryByText("Potrzebuję pomocy")).toBeNull();
  });

  it("widok bez nawigacji panelu ma „Wyloguj się”", () => {
    setup();
    expect(screen.getByRole("button", { name: "Wyloguj się" })).toBeInTheDocument();
  });
});

describe("słownik tekstów: telefon na wizytówce", () => {
  it("domyślnie i dla Paznokci: „Klientki zobaczą go na wizytówce.”", async () => {
    const { user } = setup();
    expect(screen.getAllByText("Klientki zobaczą go na wizytówce.")).toHaveLength(2);
    await user.click(screen.getByRole("radio", { name: /^Paznokcie/ }));
    expect(screen.getAllByText("Klientki zobaczą go na wizytówce.")).toHaveLength(2);
  });

  it("Barber: „Klienci zobaczą go na wizytówce.”", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("radio", { name: /^Barber/ }));
    expect(screen.getAllByText("Klienci zobaczą go na wizytówce.")).toHaveLength(2);
    expect(screen.queryByText("Klientki zobaczą go na wizytówce.")).toBeNull();
  });
});

describe("słownik tekstów: adres na wizytówce", () => {
  it("domyślnie: „Klientki zobaczą go na wizytówce.” pod adresem, podpięte przez aria-describedby", () => {
    const { address } = setup();
    const hints = screen.getAllByText("Klientki zobaczą go na wizytówce.");
    expect(hints).toHaveLength(2); // telefon i adres
    const addressHint = hints.find((el) => el.id === "salon-setup-address-hint");
    expect(addressHint).toBeDefined();
    expect(address()?.getAttribute("aria-describedby")).toContain("salon-setup-address-hint");
  });

  it("Barber: „Klienci zobaczą go na wizytówce.” przy adresie i telefonie", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("radio", { name: /^Barber/ }));
    expect(screen.getAllByText("Klienci zobaczą go na wizytówce.")).toHaveLength(2);
    expect(screen.queryByText("Klientki zobaczą go na wizytówce.")).toBeNull();
  });

  it("„Nie mam lokalu”: pole adresu i jego podpowiedź znikają", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("checkbox", { name: /Nie mam lokalu/ }));
    expect(document.getElementById("salon-setup-address-hint")).toBeNull();
    expect(screen.getAllByText("Klientki zobaczą go na wizytówce.")).toHaveLength(1);
  });
});

describe("cele dotyku i fokus pól wyboru (recenzja Mili M1, M2)", () => {
  const PUBLISHED: LegalDocuments = {
    ...LEGAL_DOCUMENTS,
    privacy: { ...LEGAL_DOCUMENTS.privacy, version: "2026-12-03" },
    terms: { ...LEGAL_DOCUMENTS.terms, version: "2026-12-01" },
    dpa: { ...LEGAL_DOCUMENTS.dpa, version: "2026-12-02" },
  };
  const form = legalAcceptanceForm(true, PUBLISHED);

  it("M1: każdy z trzech wierszy to label min-h-11 na pełną szerokość z kwadratem h-5 w-5", () => {
    setup({ legalForm: form });
    for (const name of [/Akceptuję regulamin/, /Akceptuję umowę powierzenia/, /Nie mam lokalu/]) {
      const input = screen.getByRole("checkbox", { name });
      const row = input.closest("label");
      expect(row).not.toBeNull();
      expect(row).toHaveClass("min-h-11", "w-full");
      expect(input.nextElementSibling).toHaveClass("h-5", "w-5");
    }
  });

  it("M1: stuknięcie w tekst „Akceptuję” zaznacza pole, link nie zaznacza i nadal otwiera nową kartę", async () => {
    const { user } = setup({ legalForm: form });
    const terms = screen.getByRole("checkbox", { name: /Akceptuję regulamin/ });
    await user.click(screen.getAllByText("Akceptuję")[0]!);
    expect(terms).toBeChecked();
    const link = screen.getByRole("link", { name: "regulamin" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("M1: stuknięcie w tekst „Nie mam lokalu” zaznacza pole", async () => {
    const { user } = setup();
    await user.click(screen.getByText(SETUP_SCREEN_COPY.noPremises));
    expect(screen.getByRole("checkbox", { name: /Nie mam lokalu/ })).toBeChecked();
  });

  it("M2: pierścień fokusu na kwadracie pola (peer-focus-visible), pełny kolor", () => {
    setup({ legalForm: form });
    const square = screen.getByRole("checkbox", { name: /Akceptuję regulamin/ }).nextElementSibling;
    expect(square).toHaveClass("peer-focus-visible:ring-[3px]", "peer-focus-visible:ring-primary", "peer-focus-visible:ring-offset-2");
    expect(square?.className).not.toMatch(/(^|\s)focus-visible:/);
  });

  it("M2: kafelek branży ma pierścień fokusu w pełnym kolorze z odstępem, bez 20%", () => {
    setup();
    const tile = screen.getByRole("radio", { name: /^Paznokcie/ }).closest("label");
    expect(tile).toHaveClass("has-[:focus-visible]:ring-primary", "has-[:focus-visible]:ring-offset-2");
    expect(tile?.className).not.toContain("ring-primary/20");
  });
});

describe("Z1: przycisk zawsze aktywny, błędy po kliknięciu", () => {
  it("pusty formularz: przycisk aktywny; klik nic nie wysyła, pokazuje 3 błędy, licznik i fokus na nazwie", async () => {
    const { user, submit, name } = setup();
    expect(submit()).toBeEnabled();

    await user.click(submit());

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByText(SALON_NAME_INVALID_MESSAGE)).toBeInTheDocument();
    expect(screen.getByText(SETUP_SCREEN_COPY.industryRequired)).toBeInTheDocument();
    expect(screen.getByText(SETUP_SCREEN_COPY.phoneRequired)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(setupErrorCounter(3));
    expect(name()).toHaveAttribute("aria-invalid", "true");
    expect(name()).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalled();
    expect(replaceLocation).not.toHaveBeenCalled();
  });

  it("nazwa poprawna: fokus na pierwszym kafelku branży", async () => {
    const { user, submit, name } = setup();
    await user.type(name(), "Studio Anny");
    await user.click(submit());

    expect(screen.getByRole("radio", { name: /^Paznokcie/ })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent(setupErrorCounter(2));
  });

  it.each([
    ["same spacje", "    "],
    ["jeden znak po przycięciu", "  A  "],
  ])("nazwa — %s: błąd nazwy", async (_label, value) => {
    const { user, submit, name } = setup();
    await user.type(name(), value);
    await user.click(submit());
    expect(screen.getByText(SALON_NAME_INVALID_MESSAGE)).toBeInTheDocument();
  });

  it("zły telefon: komunikat formatu, fokus na telefonie", async () => {
    const { user, submit, phone } = setup();
    await fillValid(user, { phone: "12345" });
    await user.click(submit());

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByText(SALON_PHONE_INVALID_MESSAGE)).toBeInTheDocument();
    expect(phone()).toHaveFocus();
  });

  it("N1: komunikaty przy polach bez role=alert (licznik w role=status wystarcza)", async () => {
    const { user, submit } = setup();
    await user.click(submit());
    expect(screen.getByText(SALON_NAME_INVALID_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("N2: brak branży — aria-invalid na grupie, nie na polach opcji", async () => {
    const { user, submit } = setup();
    await user.click(submit());
    const group = screen.getByRole("radiogroup", { name: SETUP_SCREEN_COPY.industryLegend });
    expect(group).toHaveAttribute("aria-invalid", "true");
    for (const radio of within(group).getAllByRole("radio")) expect(radio).not.toHaveAttribute("aria-invalid");
    await user.click(screen.getByRole("radio", { name: /^Paznokcie/ }));
    expect(group).not.toHaveAttribute("aria-invalid");
  });

  it("błąd znika po poprawieniu pola, licznik też", async () => {
    const { user, submit, name } = setup();
    await user.click(submit());
    await fillValid(user);
    expect(screen.queryByText(SALON_NAME_INVALID_MESSAGE)).toBeNull();
    expect(name()).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("zapis — jedno żądanie", () => {
  it("niesie przyciętą nazwę, branżę, telefon i adres; bez planu, e-maila i imienia konta", async () => {
    respond({ success: true });
    const { user, submit, address } = setup();
    await fillValid(user);
    const addressInput = address();
    if (!addressInput) throw new Error("brak pola adresu");
    await user.type(addressInput, "  ul. Kwiatowa 1, Łódź ");
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(vi.mocked(mutationFetch).mock.calls[0]?.[0]).toBe("/api/register-subscription");
    const body = sentBody();
    expect(body).toEqual({
      salonName: "Studio Anny",
      industryType: "nails",
      phone: "600 100 200",
      address: "ul. Kwiatowa 1, Łódź",
    });
  });

  it("miasto (nieobowiązkowe): wysłane po normalizacji; puste pole = bez klucza", async () => {
    respond({ success: true });
    const { user, submit } = setup();
    await fillValid(user);
    await user.type(screen.getByLabelText(SETUP_SCREEN_COPY.cityLabel), "  bielsko - Biała ");
    await user.click(submit());

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ city: "Bielsko-Biała" });
  });

  it("miasto: podpowiedź o wizytówce powiązana z polem", () => {
    setup();
    const cityInput = screen.getByLabelText(SETUP_SCREEN_COPY.cityLabel);
    const hint = screen.getByText(SETUP_SCREEN_COPY.cityHint);
    expect(hint).toHaveTextContent("Widoczne na wizytówce salonu.");
    expect(cityInput.getAttribute("aria-describedby")).toContain(hint.id);
  });

  it("miasto niepoprawne: błąd przy polu, bez żądania", async () => {
    const { user, submit } = setup();
    await fillValid(user);
    const cityInput = screen.getByLabelText(SETUP_SCREEN_COPY.cityLabel);
    await user.type(cityInput, "X");
    await user.click(submit());

    expect(screen.getByText(SALON_CITY_INVALID_MESSAGE)).toBeInTheDocument();
    expect(cityInput).toHaveAttribute("aria-invalid", "true");
    expect(mutationFetch).not.toHaveBeenCalled();
  });

  it("bez miasta: treść żądania bez klucza city", async () => {
    respond({ success: true });
    const { user, submit } = setup();
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty("city");
  });

  it("„Inne” → industryType null; pusty adres → null", async () => {
    respond({ success: true });
    const { user, submit } = setup();
    await fillValid(user, { industry: "Inne" });
    await user.click(submit());

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ industryType: null, address: null });
  });

  it("„Nie mam lokalu” chowa adres i wysyła null mimo wpisanego adresu", async () => {
    respond({ success: true });
    const { user, submit, address } = setup();
    await fillValid(user);
    const addressInput = address();
    if (!addressInput) throw new Error("brak pola adresu");
    await user.type(addressInput, "ul. Kwiatowa 1");
    await user.click(screen.getByLabelText(SETUP_SCREEN_COPY.noPremises));
    expect(address()).toBeNull();
    await user.click(submit());

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ address: null });
  });

  it("w trakcie zapisu: przycisk wyłączony z napisem „Zakładam…”", async () => {
    let resolve: (r: Response) => void = () => {};
    vi.mocked(mutationFetch).mockReturnValueOnce(new Promise<Response>((r) => (resolve = r)));
    const { user, submit } = setup();
    await fillValid(user);
    await user.click(submit());

    expect(screen.getByRole("button", { name: SETUP_SCREEN_COPY.submitting })).toBeDisabled();
    resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    await waitFor(() => expect(replaceLocation).toHaveBeenCalled());
  });

  it.each([
    [false, "/dashboard"],
    [true, "/dashboard/start?wejscie=po_zalozeniu"],
  ])("flaga %s: po sukcesie twarda nawigacja na %s", async (wizardOn, target) => {
    respond({ success: true });
    const { user, submit } = setup({ wizardOn });
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledWith(target));
  });

  it("409 (druga karta, podwójne kliknięcie): bez komunikatu, przejście dalej", async () => {
    respond({ success: false, error: "Salon ma już subskrypcję." }, 409);
    const { user, submit } = setup({ wizardOn: true });
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledWith("/dashboard/start?wejscie=po_zalozeniu"));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("błędy z serwera", () => {
  it("403 BETA_INVITE_ONLY: komunikat z kontaktem, bez przejścia", async () => {
    respond({ success: false, code: BETA_INVITE_ONLY_CODE, error: "x" }, 403);
    const { user, submit } = setup();
    await fillValid(user);
    await user.click(submit());

    expect(await screen.findByText(BETA_INVITE_ONLY_MESSAGE)).toBeInTheDocument();
    expect(BETA_INVITE_ONLY_MESSAGE).toContain(SUPPORT_CONTACT);
    expect(replaceLocation).not.toHaveBeenCalled();
    expect(submit()).toBeEnabled();
  });

  it("400 z błędem pola telefonu: komunikat przy polu i fokus na nim", async () => {
    respond(
      { success: false, error: "Validation failed", details: { phone: SALON_PHONE_INVALID_MESSAGE } },
      400
    );
    const { user, submit, phone } = setup();
    await fillValid(user);
    await user.click(submit());

    expect(await screen.findByText(SALON_PHONE_INVALID_MESSAGE)).toBeInTheDocument();
    expect(phone()).toHaveAttribute("aria-invalid", "true");
    expect(phone()).toHaveFocus();
    expect(replaceLocation).not.toHaveBeenCalled();
  });

  it("400 z błędem nazwy: komunikat przy nazwie", async () => {
    respond({ success: false, error: SALON_NAME_INVALID_MESSAGE, details: { salonName: SALON_NAME_INVALID_MESSAGE } }, 400);
    const { user, submit } = setup();
    await fillValid(user);
    await user.click(submit());

    expect(await screen.findByText(SALON_NAME_INVALID_MESSAGE)).toBeInTheDocument();
  });

  it("503 LOCK_BUSY: „Zakładanie trwa…”, przycisk „Spróbuj ponownie” aktywny", async () => {
    respond({ success: false, code: "LOCK_BUSY", error: "x" }, 503);
    const { user, submit } = setup();
    await fillValid(user);
    await user.click(submit());

    expect(await screen.findByText(SETUP_SCREEN_COPY.lockBusy)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: SETUP_SCREEN_COPY.retry })).toBeEnabled();
    expect(replaceLocation).not.toHaveBeenCalled();
  });

  it.each([
    [404, { success: false, error: "Plan not found" }],
    [500, { success: false, error: "Failed to create subscription" }],
  ])("%s: ogólny komunikat z kontaktem, bez angielskiego tekstu serwera", async (status, body) => {
    respond(body, status);
    const { user, submit } = setup();
    await fillValid(user);
    await user.click(submit());

    expect(await screen.findByText(SETUP_SCREEN_COPY.genericError)).toBeInTheDocument();
    expect(SETUP_SCREEN_COPY.genericError).toContain(SUPPORT_CONTACT);
    expect(screen.queryByText(body.error)).toBeNull();
  });

  it("brak sieci: tekst 2.8, dane zostają w formularzu", async () => {
    vi.mocked(mutationFetch).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { user, submit, name } = setup();
    await fillValid(user);
    await user.click(submit());

    expect(await screen.findByText(SETUP_SCREEN_COPY.offline)).toBeInTheDocument();
    expect(name()).toHaveValue("  Studio Anny  ");
    expect(submit()).toBeEnabled();
  });
});

describe("akceptacja regulaminu i umowy powierzenia", () => {
  const PUBLISHED: LegalDocuments = {
    ...LEGAL_DOCUMENTS,
    privacy: { ...LEGAL_DOCUMENTS.privacy, version: "2026-12-03" },
    terms: { ...LEGAL_DOCUMENTS.terms, version: "2026-12-01" },
    dpa: { ...LEGAL_DOCUMENTS.dpa, version: "2026-12-02" },
  };
  const form = legalAcceptanceForm(true, PUBLISHED);
  const TERMS = /Akceptuję regulamin/;
  const DPA = /Akceptuję umowę powierzenia/;

  it("dokumenty nieopublikowane (null): bez pól wyboru i bez pól akceptacji w żądaniu", async () => {
    respond({ success: true });
    const { user, submit } = setup({ legalForm: null });
    expect(screen.queryByLabelText(TERMS)).toBeNull();
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(mutationFetch).toHaveBeenCalled());
    expect(sentBody()).not.toHaveProperty("termsVersion");
    expect(sentBody()).not.toHaveProperty("acceptanceSource");
  });

  it("odnośniki do dokumentów: regulamin → /terms, umowa powierzenia → /dpa", () => {
    setup({ legalForm: form });
    expect(screen.getByRole("link", { name: "regulamin" })).toHaveAttribute("href", "/terms");
    expect(
      screen.getByRole("link", { name: "umowę powierzenia przetwarzania danych (DPA)" }),
    ).toHaveAttribute("href", "/dpa");
  });

  it("bez zaznaczenia: błąd akceptacji, fokus na regulaminie, nic nie wysłane", async () => {
    const { user, submit } = setup({ legalForm: form });
    await fillValid(user);
    await user.click(submit());

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByText(LEGAL_ACCEPTANCE_REQUIRED_MESSAGE)).toBeInTheDocument();
    expect(screen.getByLabelText(TERMS)).toHaveFocus();
  });

  it("tylko regulamin: fokus na umowie powierzenia", async () => {
    const { user, submit } = setup({ legalForm: form });
    await fillValid(user);
    await user.click(screen.getByLabelText(TERMS));
    await user.click(submit());

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText(DPA)).toHaveFocus();
  });

  it("oba zaznaczone: wersje z rejestru i acceptanceSource create_salon", async () => {
    respond({ success: true });
    const { user, submit } = setup({ legalForm: form });
    await fillValid(user);
    await user.click(screen.getByLabelText(TERMS));
    await user.click(screen.getByLabelText(DPA));
    await user.click(submit());

    await waitFor(() => expect(mutationFetch).toHaveBeenCalled());
    expect(sentBody()).toMatchObject({
      termsVersion: "2026-12-01",
      dpaVersion: "2026-12-02",
      acceptanceSource: "create_salon",
    });
  });

  it("400 LEGAL_ACCEPTANCE_REQUIRED z serwera: komunikat, bez przejścia", async () => {
    respond({ success: false, code: "LEGAL_ACCEPTANCE_REQUIRED", error: "x" }, 400);
    const { user, submit } = setup({ legalForm: form });
    await fillValid(user);
    await user.click(screen.getByLabelText(TERMS));
    await user.click(screen.getByLabelText(DPA));
    await user.click(submit());

    expect(await screen.findByText(LEGAL_ACCEPTANCE_REQUIRED_MESSAGE)).toBeInTheDocument();
    expect(replaceLocation).not.toHaveBeenCalled();
  });

  it("400 z nową wersją regulaminu (zmiana przy otwartym formularzu): zgoda na regulamin odznaczona, komunikat bez odświeżania, drugi zapis z nową wersją", async () => {
    respond(
      {
        success: false,
        code: "LEGAL_ACCEPTANCE_REQUIRED",
        error: "x",
        details: { termsVersion: "Zaakceptuj aktualny regulamin" },
        requiredVersions: { terms: "2026-12-11", dpa: "2026-12-02" },
      },
      400,
    );
    respond({ success: true });
    const { user, submit } = setup({ legalForm: form });
    await fillValid(user);
    await user.click(screen.getByLabelText(TERMS));
    await user.click(screen.getByLabelText(DPA));
    await user.click(submit());

    expect(await screen.findByText(LEGAL_DOCUMENTS_CHANGED_MESSAGE)).toBeInTheDocument();
    expect(LEGAL_DOCUMENTS_CHANGED_MESSAGE).not.toMatch(/odśwież/i);
    expect(screen.getByLabelText(TERMS)).not.toBeChecked();
    expect(screen.getByLabelText(DPA)).toBeChecked();
    expect(replaceLocation).not.toHaveBeenCalled();

    await user.click(screen.getByLabelText(TERMS));
    await user.click(submit());

    await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(2));
    const second = JSON.parse(String(vi.mocked(mutationFetch).mock.calls[1]?.[1]?.body)) as Record<string, unknown>;
    expect(second).toMatchObject({ termsVersion: "2026-12-11", dpaVersion: "2026-12-02", acceptanceSource: "create_salon" });
    await waitFor(() => expect(replaceLocation).toHaveBeenCalled());
  });

  it("400 z nową wersją obu dokumentów: oba pola odznaczone", async () => {
    respond(
      {
        success: false,
        code: "LEGAL_ACCEPTANCE_REQUIRED",
        error: "x",
        requiredVersions: { terms: "2026-12-11", dpa: "2026-12-12" },
      },
      400,
    );
    const { user, submit } = setup({ legalForm: form });
    await fillValid(user);
    await user.click(screen.getByLabelText(TERMS));
    await user.click(screen.getByLabelText(DPA));
    await user.click(submit());

    expect(await screen.findByText(LEGAL_DOCUMENTS_CHANGED_MESSAGE)).toBeInTheDocument();
    expect(screen.getByLabelText(TERMS)).not.toBeChecked();
    expect(screen.getByLabelText(DPA)).not.toBeChecked();
  });

  it("400 z wersjami równymi formularzowi albo nieprawidłowymi: dotychczasowy komunikat, zaznaczenia bez zmian", async () => {
    respond(
      {
        success: false,
        code: "LEGAL_ACCEPTANCE_REQUIRED",
        error: "x",
        requiredVersions: { terms: 42, dpa: null },
      },
      400,
    );
    const { user, submit } = setup({ legalForm: form });
    await fillValid(user);
    await user.click(screen.getByLabelText(TERMS));
    await user.click(screen.getByLabelText(DPA));
    await user.click(submit());

    expect(await screen.findByText(LEGAL_ACCEPTANCE_REQUIRED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(LEGAL_DOCUMENTS_CHANGED_MESSAGE)).toBeNull();
    expect(screen.getByLabelText(TERMS)).toBeChecked();
  });
});

describe("recenzja Mili PR #712: N3, N4, K-PWA", () => {
  it("N4: link „Jestem klientem” w treści nad stopką, gdy layout poda adres portalu", () => {
    setup({ clientPortalHref: "/appointments" });
    const link = screen.getByRole("link", { name: SETUP_SCREEN_COPY.clientPortalLink });
    expect(link).toHaveAttribute("href", "/appointments");
    expect(link).toHaveClass("min-h-11");
    const submitButton = screen.getByRole("button", SUBMIT);
    expect(link.compareDocumentPosition(submitButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("N4: bez adresu portalu (wejście z „Dziś”) — bez linku", () => {
    setup();
    expect(screen.queryByRole("link", { name: SETUP_SCREEN_COPY.clientPortalLink })).toBeNull();
  });

  it("N3: scroll-padding-bottom dokumentu ustawiony na czas ekranu, potem przywrócony", () => {
    document.documentElement.style.scrollPaddingBottom = "";
    const { unmount } = render(<SalonSetupScreen wizardOn={false} legalForm={null} />);
    expect(document.documentElement.style.scrollPaddingBottom).toMatch(/^\d+px$/);
    unmount();
    expect(document.documentElement.style.scrollPaddingBottom).toBe("");
  });

  it("K-PWA: dymek instalacji wyciszony, dopóki ekran 1 jest na ekranie", () => {
    function Probe() {
      return <span data-testid="pwa-suppressed">{String(useInstallPromptSuppressed())}</span>;
    }
    const { unmount } = render(
      <>
        <SalonSetupScreen wizardOn={false} legalForm={null} />
        <Probe />
      </>
    );
    expect(screen.getByTestId("pwa-suppressed")).toHaveTextContent("true");
    unmount();
    render(<Probe />);
    expect(screen.getByTestId("pwa-suppressed")).toHaveTextContent("false");
  });
});

describe("źródło rejestracji i kod polecenia (spec 7.1, 1.8)", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("bez parametrów w adresie: pole kodu zwinięte, żądanie bez source", async () => {
    respond({ success: true });
    const { user, submit } = setup();
    expect(screen.queryByLabelText(SETUP_SCREEN_COPY.codeLabel)).toBeNull();
    expect(screen.getByRole("button", { name: SETUP_SCREEN_COPY.codeToggle })).toBeInTheDocument();
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty("source");
  });

  it("parametry z adresu → source po filtrze (inne parametry i wartości spoza wzoru odpadają)", async () => {
    window.history.replaceState(null, "", "/dashboard?utm_source=facebook&utm_campaign=zima_2026&utm_medium=%3Cx%3E&email=a%40b.pl");
    respond({ success: true });
    const { user, submit } = setup();
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody().source).toEqual({ utm_source: "facebook", utm_campaign: "zima_2026" });
  });

  it("ref w adresie: pole kodu rozwinięte i wypełnione z podpowiedzią; bez zmiany → source z adresu, bez flagi ręcznej", async () => {
    window.history.replaceState(null, "", "/dashboard?ref=partner-anna");
    respond({ success: true });
    const { user, submit } = setup();
    const code = screen.getByLabelText(SETUP_SCREEN_COPY.codeLabel);
    expect(code).toHaveValue("partner-anna");
    expect(screen.getByText(SETUP_SCREEN_COPY.codeHintFromLink)).toBeInTheDocument();
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody().source).toEqual({ ref: "partner-anna" });
  });

  it("kod wpisany ręcznie wygrywa z code z adresu: codeEnteredManually = true", async () => {
    window.history.replaceState(null, "", "/dashboard?code=KOD1&utm_source=google");
    respond({ success: true });
    const { user, submit } = setup();
    const code = screen.getByLabelText(SETUP_SCREEN_COPY.codeLabel);
    await user.clear(code);
    await user.type(code, "KOD-ANI");
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody().source).toEqual({ utm_source: "google", code: "KOD-ANI", codeEnteredManually: true });
  });

  it("kod wpisany bez linku (rozwinięcie przyciskiem) → source z samym kodem", async () => {
    respond({ success: true });
    const { user, submit } = setup();
    await user.click(screen.getByRole("button", { name: SETUP_SCREEN_COPY.codeToggle }));
    await user.type(screen.getByLabelText(SETUP_SCREEN_COPY.codeLabel), "  SALON.42 ");
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody().source).toEqual({ code: "SALON.42", codeEnteredManually: true });
  });

  it("wyczyszczony kod z linku → bez code w source", async () => {
    window.history.replaceState(null, "", "/dashboard?code=KOD1");
    respond({ success: true });
    const { user, submit } = setup();
    await user.clear(screen.getByLabelText(SETUP_SCREEN_COPY.codeLabel));
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty("source");
  });

  it("rozwinięcie przyciskiem: fokus przechodzi na pole kodu (recenzja Mili #724, uwaga 1)", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: SETUP_SCREEN_COPY.codeToggle }));
    const code = screen.getByLabelText(SETUP_SCREEN_COPY.codeLabel);
    expect(document.activeElement).toBe(code);
  });

  it("wejście z kodem w adresie: pole rozwinięte, fokus nie jest przenoszony", () => {
    window.history.replaceState(null, "", "/dashboard?code=KOD1");
    const before = document.activeElement;
    setup();
    const code = screen.getByLabelText(SETUP_SCREEN_COPY.codeLabel);
    expect(code).not.toHaveFocus();
    expect(document.activeElement).toBe(before);
  });

  it("kod w złym formacie: błąd przy polu, fokus na polu, nic nie wysłane", async () => {
    const { user, submit } = setup();
    await user.click(screen.getByRole("button", { name: SETUP_SCREEN_COPY.codeToggle }));
    const code = screen.getByLabelText(SETUP_SCREEN_COPY.codeLabel);
    await user.type(code, "kod z spacją");
    await fillValid(user);
    await user.click(submit());

    expect(await screen.findByText(SETUP_SCREEN_COPY.codeInvalid)).toBeInTheDocument();
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(code).toHaveFocus();
    expect(mutationFetch).not.toHaveBeenCalled();
  });
});

describe("zgoda marketingowa właścicielki (spec 7.2, tekst 1.7)", () => {
  it("flaga wyłączona (domyślnie): pola nie ma, żądanie bez marketingConsent", async () => {
    respond({ success: true });
    const { user, submit } = setup();
    expect(screen.queryByTestId("owner-marketing-consent")).toBeNull();
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty("marketingConsent");
    expect(sentBody()).not.toHaveProperty("marketingConsentVersion");
  });

  it("flaga włączona: tekst z rejestru wersji (dosłownie 1.7), pole niezaznaczone, link do polityki w nowej karcie", () => {
    setup({ marketingConsentOn: true });
    expect(screen.getByTestId("owner-marketing-consent-text").textContent).toBe(
      OWNER_MARKETING_CONSENT_TEXTS[OWNER_MARKETING_CONSENT_CURRENT_VERSION]
    );
    expect(screen.getByTestId("owner-marketing-consent-text").textContent).toBe(
      "Chcę dostawać od MyHelper e-mailem porady, nowości i oferty dotyczące MyHelper. Zgodę mogę wycofać w każdej chwili."
    );
    const box = screen.getByRole("checkbox", { name: /Chcę dostawać od MyHelper/ });
    expect(box).not.toBeChecked();
    const link = screen.getByRole("link", { name: "Polityka prywatności" });
    expect(link).toHaveAttribute("href", LEGAL_DOCUMENTS.privacy.href);
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("flaga włączona, bez zaznaczenia: salon zakłada się tak samo, żądanie bez zgody", async () => {
    respond({ success: true });
    const { user, submit } = setup({ marketingConsentOn: true });
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody()).not.toHaveProperty("marketingConsent");
  });

  it("flaga włączona, zaznaczone: marketingConsent true i wersja treści z rejestru", async () => {
    respond({ success: true });
    const { user, submit } = setup({ marketingConsentOn: true });
    await user.click(screen.getByRole("checkbox", { name: /Chcę dostawać od MyHelper/ }));
    await fillValid(user);
    await user.click(submit());

    await waitFor(() => expect(replaceLocation).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({
      marketingConsent: true,
      marketingConsentVersion: OWNER_MARKETING_CONSENT_CURRENT_VERSION,
    });
  });
});
