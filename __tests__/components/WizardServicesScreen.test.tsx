/**
 * Ekran 3 kreatora 4.0 — „Co oferujesz?” (`WizardServicesScreen`, spec 1.1
 * sekcja 3, aneks A 3.1–3.12).
 *
 * - wejście: `GET /api/salons/mine` (branża) i `GET /api/services`
 *   (pozycje, które salon już ma — „zapisana”);
 * - „Z listy” (Paznokcie, Barber) i „Ręcznie” (Inne, spa); bez „Zdjęcie cennika”;
 * - zwinięte niezaznaczone wiersze, cena pusta i wymagana, normalizacja ceny,
 *   0 zł z potwierdzeniem, licznik 3.7, limit 40;
 * - zapis: świeży `GET /api/services`, pominięcie duplikatów, `POST
 *   /api/services` po jednej bez `employeeIds`; zapis częściowy (3.11)
 *   i ponowienie tylko brakujących; 401/403/500 i brak sieci;
 * - ostrzeżenie o godzinach (3.12), słownik Barbera;
 * - „Z Twojego cennika”: usługi z generatora cennika (zapis w przeglądarce),
 *   informacja przy przeliczonym czasie, kasowanie po zapisie i odrzuceniu.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WizardServicesScreen, servicesSaveErrorMessage } from "@/components/onboarding/wizard-services-screen";
import { mutationFetch } from "@/lib/api-client";
import {
  PRICE_LIST_HANDOFF_KEY,
  PRICE_LIST_HANDOFF_TTL_MS,
  PRICE_LIST_HANDOFF_VERSION,
} from "@/lib/free-tools/price-list-handoff";
import { exitWizardToPanel } from "@/lib/onboarding/wizard-client";
import {
  SERVICES_NONE_SELECTED,
  SERVICES_SCREEN_COPY as COPY,
  servicesErrorCounter,
  servicesMissingPriceCounter,
} from "@/lib/onboarding/wizard-copy";
import { MAX_SELECTED_SERVICES } from "@/lib/onboarding/wizard-services";

const state = vi.hoisted(() => ({ isOnline: true }));

vi.mock("@/lib/api-client", () => ({ mutationFetch: vi.fn() }));
vi.mock("@/hooks/use-network-status", () => ({
  useNetworkStatus: () => ({ isOnline: state.isOnline, wasOffline: false, lastOfflineAt: null }),
}));
vi.mock("@/lib/onboarding/wizard-client", () => ({ exitWizardToPanel: vi.fn() }));

const SALON_ID = "salon-1";
const fetchMock = vi.fn();
const scrollIntoView = vi.fn();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

interface ReadStub {
  industryType?: string | null;
  /** Usługi salonu przy wejściu. */
  services?: Array<{ name: string }>;
  /** Usługi salonu przy kolejnych zapisach (kolejne odczyty; ostatni powtarzany). */
  servicesAtSave?: Array<Array<{ name: string }> | number>;
  salonStatus?: number;
}

function stubReads({ industryType = "nails", services = [], servicesAtSave = [], salonStatus = 200 }: ReadStub = {}) {
  let servicesReads = 0;
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "/api/salons/mine") {
      return salonStatus === 200
        ? json({ success: true, salon: { slug: "studio", industryType } })
        : json({ success: false }, salonStatus);
    }
    if (url === "/api/services") {
      servicesReads += 1;
      const atSave = servicesAtSave[Math.min(servicesReads - 2, servicesAtSave.length - 1)];
      const current = servicesReads === 1 || atSave === undefined ? services : atSave;
      if (typeof current === "number") return json({ success: false, error: "x" }, current);
      return json({ success: true, data: current.map((s, i) => ({ id: `s${i}`, ...s })) });
    }
    throw new Error(`nieoczekiwany adres: ${url}`);
  });
}

/** Kolejne odpowiedzi zapisów w kolejności wywołań. */
function respond(...responses: Array<Response | Error>) {
  for (const r of responses) {
    if (r instanceof Error) vi.mocked(mutationFetch).mockRejectedValueOnce(r);
    else vi.mocked(mutationFetch).mockResolvedValueOnce(r);
  }
}

const created = () => json({ success: true, data: { id: "new" } }, 201);

function postedBodies(): Array<Record<string, unknown>> {
  return vi.mocked(mutationFetch).mock.calls.map((call) => {
    expect(call[0]).toBe("/api/services");
    expect(call[1]?.method).toBe("POST");
    return JSON.parse(String(call[1]?.body)) as Record<string, unknown>;
  });
}

const onSaved = vi.fn();
const onSetHours = vi.fn();

async function setup(props: { hoursMissing?: boolean } = {}) {
  const user = userEvent.setup();
  render(
    <WizardServicesScreen
      salonId={SALON_ID}
      hoursMissing={props.hoursMissing ?? false}
      onSaved={onSaved}
      onSetHours={onSetHours}
    />
  );
  await screen.findByTestId(/^wizard-services-(import|list|manual)$/);
  return {
    user,
    submit: () => screen.getByRole("button", { name: /^Dodaj usługi|^Spróbuj ponownie \(|^Dalej$/ }),
    price: (name: string) => screen.getByRole("textbox", { name: COPY.rowPrice(name) }),
    select: (name: string) => screen.getByRole("checkbox", { name: COPY.rowSelect(name) }),
  };
}

const FIRST_FOUR = ["Manicure hybrydowy", "Manicure klasyczny", "Uzupełnienie żelu", "Pedicure hybrydowy"];

async function fillFirstFour(user: ReturnType<typeof userEvent.setup>, price: (name: string) => HTMLElement) {
  const prices = ["120,50", "70", " 80 ", "1 200"];
  for (const [i, name] of FIRST_FOUR.entries()) await user.type(price(name), prices[i] ?? "1");
}

/** Świeża pamięć `localStorage` w każdym teście (wzór `DashboardPage.test.tsx`). */
function installMemoryStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
    clear: () => data.clear(),
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true, writable: true });
}

beforeEach(() => {
  installMemoryStorage();
  state.isOnline = true;
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  vi.mocked(mutationFetch).mockReset();
  stubReads();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("wejście", () => {
  it("ładowanie: szkielet z tekstem dla czytnika", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<WizardServicesScreen salonId={SALON_ID} hoursMissing={false} onSaved={onSaved} onSetHours={onSetHours} />);
    expect(screen.getByText(COPY.loading)).toHaveClass("sr-only");
    expect(screen.getByTestId("wizard-services-loading")).toHaveAttribute("aria-busy", "true");
  });

  it("błąd odczytu: komunikat z kontaktem i ponowienie", async () => {
    stubReads({ salonStatus: 500 });
    const user = userEvent.setup();
    render(<WizardServicesScreen salonId={SALON_ID} hoursMissing={false} onSaved={onSaved} onSetHours={onSetHours} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.loadError);
    stubReads();
    await user.click(screen.getByRole("button", { name: COPY.retryLoad }));
    expect(await screen.findByRole("radio", { name: COPY.modeList })).toBeChecked();
  });

  it("Paznokcie: „Z listy | Ręcznie” (bez „Zdjęcie cennika”), 4 pierwsze rozwinięte z pustą ceną, reszta zwinięta", async () => {
    const { price, select } = await setup();
    expect(screen.getByRole("heading", { name: COPY.title })).toBeInTheDocument();
    expect(screen.getByText(COPY.subtitleList)).toBeInTheDocument();
    expect(screen.getByRole("group", { name: COPY.modeLegend })).toBeInTheDocument();
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")?.textContent)).toEqual([
      COPY.modeList,
      COPY.modeManual,
    ]);
    expect(screen.queryByText("Zdjęcie cennika")).toBeNull();
    for (const name of FIRST_FOUR) {
      expect(select(name)).toBeChecked();
      expect(price(name)).toHaveValue("");
    }
    expect(select("Przedłużanie paznokci żelem")).not.toBeChecked();
    expect(screen.queryByRole("textbox", { name: COPY.rowPrice("Przedłużanie paznokci żelem") })).toBeNull();
    expect(within(screen.getByTestId("wizard-services-row-template-4")).getByText(COPY.durationOption(150))).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: COPY.rowDuration("Manicure hybrydowy") })).toHaveValue("60");
    expect(screen.getByRole("button", { name: COPY.submit(4) })).toBeEnabled();
  });

  it("zaznaczenie zwiniętego wiersza rozwija go; licznik w przycisku rośnie", async () => {
    const { user, select, price } = await setup();
    await user.click(select("Manicure japoński"));
    expect(price("Manicure japoński")).toHaveValue("");
    expect(screen.getByRole("button", { name: COPY.submit(5) })).toBeInTheDocument();
  });

  it.each([null, "spa", "medical"])("branża %s: od razu „Ręcznie”, bez przełącznika, jeden pusty wiersz", async (industryType) => {
    stubReads({ industryType });
    await setup();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.getByText(COPY.subtitleManual(null))).toBeInTheDocument();
    expect(screen.getAllByRole("textbox", { name: COPY.nameLabel })).toHaveLength(1);
    expect(screen.getByRole("button", { name: COPY.submit(1) })).toBeInTheDocument();
  });

  it("przełącznik na „Ręcznie” i z powrotem: lista zostaje", async () => {
    const { user, price } = await setup();
    await user.type(price("Manicure hybrydowy"), "100");
    await user.click(screen.getByRole("radio", { name: COPY.modeManual }));
    expect(screen.getByText(COPY.subtitleManual("nails"))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: COPY.addAnother })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: COPY.modeList }));
    expect(price("Manicure hybrydowy")).toHaveValue("100");
  });

  it("pozycja, którą salon już ma: „zapisana”, nie wlicza się do zapisu; reszta niezaznaczona", async () => {
    stubReads({ services: [{ name: "manicure klasyczny " }] });
    const { select } = await setup();
    expect(select("Manicure klasyczny")).toBeDisabled();
    expect(within(screen.getByTestId("wizard-services-row-template-1")).getByText(COPY.savedBadge)).toBeInTheDocument();
    expect(select("Manicure hybrydowy")).not.toBeChecked();
    expect(screen.getByRole("button", { name: COPY.next })).toBeInTheDocument();
  });

  it("pusty wiersz: placeholder „Nazwa usługi” i etykiety czytnika „Czas/Cena: nowa usługa”", async () => {
    stubReads({ industryType: null });
    await setup();
    const name = screen.getByRole("textbox", { name: COPY.nameLabel });
    expect(name).toHaveAttribute("placeholder", "Nazwa usługi");
    expect(screen.getByRole("combobox", { name: "Czas: nowa usługa" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Cena: nowa usługa" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Dodaj: nowa usługa" })).toBeChecked();
  });

  it("„+ Dodaj własną usługę” na liście: pole nazwy z placeholderem", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: COPY.addOwn }));
    expect(screen.getAllByRole("textbox", { name: COPY.nameLabel }).at(-1)).toHaveAttribute(
      "placeholder",
      COPY.nameLabel
    );
  });

  it("wyjście do panelu", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: COPY.exitToPanel }));
    expect(exitWizardToPanel).toHaveBeenCalledTimes(1);
  });
});

describe("walidacja (Z1: przycisk zawsze aktywny)", () => {
  it("brak ceny: błąd 3.6 przy wierszu, licznik 3.7, fokus na cenie, bez zapisu", async () => {
    const { user, price, submit } = await setup();
    for (const name of FIRST_FOUR.slice(0, 2)) await user.type(price(name), "100");
    await user.type(price("Pedicure hybrydowy"), "100");
    await user.click(submit());

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const field = price("Uzupełnienie żelu");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(document.getElementById(field.getAttribute("aria-describedby") ?? "")).toHaveTextContent(
      COPY.priceRequired("nails")
    );
    expect(screen.getByRole("status")).toHaveTextContent(servicesMissingPriceCounter(1));
    expect(servicesMissingPriceCounter(1)).toBe("Uzupełnij cenę w 1 usłudze, żeby zapisać.");
    await waitFor(() => expect(field).toHaveFocus());
    expect(scrollIntoView).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("kilka braków: „Uzupełnij cenę w N usługach albo je odznacz.”; odznaczenie zdejmuje błąd", async () => {
    const { user, submit, select } = await setup();
    await user.click(submit());
    expect(screen.getByRole("status")).toHaveTextContent("Uzupełnij cenę w 4 usługach albo je odznacz.");
    await user.click(select("Manicure hybrydowy"));
    expect(screen.getByRole("status")).toHaveTextContent(servicesMissingPriceCounter(3));
  });

  it("cena „abc”: błąd przy wierszu i licznik pól, bez zapisu", async () => {
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.clear(price("Manicure klasyczny"));
    await user.type(price("Manicure klasyczny"), "abc");
    await user.click(submit());
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByText(COPY.priceInvalid)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(servicesErrorCounter(1));
  });

  it("pusta nazwa: błąd przy nazwie", async () => {
    stubReads({ industryType: null });
    const { user, submit } = await setup();
    await user.type(screen.getByRole("textbox", { name: COPY.rowPrice("") }), "50");
    await user.click(submit());
    expect(screen.getByText(COPY.nameRequired)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("textbox", { name: COPY.nameLabel })).toHaveFocus());
    expect(mutationFetch).not.toHaveBeenCalled();
  });

  it("0 zaznaczonych: „Zaznacz co najmniej jedną usługę.”, bez zapytań", async () => {
    const { user, submit, select } = await setup();
    for (const name of FIRST_FOUR) await user.click(select(name));
    expect(submit()).toHaveAccessibleName(COPY.submit(0));
    await user.click(submit());
    expect(screen.getByRole("status")).toHaveTextContent(SERVICES_NONE_SELECTED);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("0 zaznaczonych, ale salon ma już usługi (powrót z „Gotowe”): „Dalej” bez zapisu", async () => {
    stubReads({ services: FIRST_FOUR.map((name) => ({ name })) });
    const { user, submit } = await setup();
    expect(submit()).toHaveAccessibleName(COPY.next);
    await user.click(submit());
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(mutationFetch).not.toHaveBeenCalled();
  });
});

describe("salon ma już usługi — ekran bez dopisywania", () => {
  it("lista, usługi salonu spoza 4 pierwszych: nic nie zaznaczone, „Dalej” → dalej bez zapisu", async () => {
    stubReads({ services: [{ name: "Manicure japoński" }] });
    const { user, select, submit } = await setup();
    for (const name of FIRST_FOUR) expect(select(name)).not.toBeChecked();
    expect(select("Manicure japoński")).toBeDisabled();
    expect(screen.queryByRole("textbox", { name: COPY.rowPrice("Manicure hybrydowy") })).toBeNull();
    expect(submit()).toHaveAccessibleName(COPY.next);
    expect(COPY.next).toBe("Dalej");

    await user.click(submit());
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("lista: zaznaczenie pozycji wraca do „Dodaj usługi (1)”, odznaczenie — do „Dalej”", async () => {
    stubReads({ services: [{ name: "Manicure japoński" }] });
    const { user, select, submit } = await setup();
    await user.click(select("Manicure hybrydowy"));
    expect(submit()).toHaveAccessibleName(COPY.submit(1));
    await user.click(select("Manicure hybrydowy"));
    expect(submit()).toHaveAccessibleName(COPY.next);
  });

  it("„Ręcznie” (Inne): pusty wiersz niezaznaczony, „Dalej” → dalej bez zapisu i bez błędów", async () => {
    stubReads({ industryType: null, services: [{ name: "Konsultacja" }] });
    const { user, submit } = await setup();
    expect(screen.getByRole("checkbox", { name: COPY.rowSelect("") })).not.toBeChecked();
    expect(screen.getByRole("textbox", { name: COPY.nameLabel })).toHaveValue("");
    expect(submit()).toHaveAccessibleName(COPY.next);

    await user.click(submit());
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.queryByText(COPY.nameRequired)).toBeNull();
  });

  it("„Ręcznie” (Inne): wpis w pustym wierszu zaznacza go — „Dodaj usługi (1)” i zapis", async () => {
    stubReads({ industryType: null, services: [{ name: "Konsultacja" }] });
    respond(created());
    const { user, submit } = await setup();
    await user.type(screen.getByRole("textbox", { name: COPY.nameLabel }), "Masaż");
    expect(screen.getByRole("checkbox", { name: COPY.rowSelect("Masaż") })).toBeChecked();
    await user.type(screen.getByRole("textbox", { name: COPY.rowPrice("Masaż") }), "150");
    expect(submit()).toHaveAccessibleName(COPY.submit(1));
    await user.click(submit());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(postedBodies()).toEqual([{ salonId: SALON_ID, name: "Masaż", basePrice: 150, baseDuration: 60 }]);
  });
});

describe("obie drogi razem", () => {
  it("branża z listą: pusty wiersz „Ręcznie” niezaznaczony, nie zmienia liczby w przycisku", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("radio", { name: COPY.modeManual }));
    expect(screen.getByRole("checkbox", { name: COPY.rowSelect("") })).not.toBeChecked();
    expect(screen.getByRole("button", { name: COPY.submit(4) })).toBeInTheDocument();
  });

  it("lista z 2 cenami + 1 wiersz ręcznie → „Dodaj usługi (3)”, 3 × POST (lista, potem ręcznie)", async () => {
    respond(created(), created(), created());
    const { user, price, select, submit } = await setup();
    for (const name of FIRST_FOUR.slice(2)) await user.click(select(name));
    await user.type(price("Manicure hybrydowy"), "120");
    await user.type(price("Manicure klasyczny"), "70");
    await user.click(screen.getByRole("radio", { name: COPY.modeManual }));
    await user.type(screen.getByRole("textbox", { name: COPY.nameLabel }), "Henna brwi");
    await user.type(screen.getByRole("textbox", { name: COPY.rowPrice("Henna brwi") }), "40");
    expect(submit()).toHaveAccessibleName(COPY.submit(3));

    await user.click(submit());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(postedBodies().map((b) => b.name)).toEqual(["Manicure hybrydowy", "Manicure klasyczny", "Henna brwi"]);
  });

  it("brak ceny na liście, widok „Ręcznie”: przycisk przełącza na „Z listy” i ustawia fokus na cenie", async () => {
    const { user, price, select, submit } = await setup();
    for (const name of FIRST_FOUR.slice(1)) await user.click(select(name));
    await user.click(screen.getByRole("radio", { name: COPY.modeManual }));
    await user.type(screen.getByRole("textbox", { name: COPY.nameLabel }), "Henna brwi");
    await user.type(screen.getByRole("textbox", { name: COPY.rowPrice("Henna brwi") }), "40");
    await user.click(submit());

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(await screen.findByRole("radio", { name: COPY.modeList })).toBeChecked();
    const field = price("Manicure hybrydowy");
    expect(field).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent(servicesMissingPriceCounter(1));
  });

  it("błąd na liście, widok „Z listy”, błąd także w „Ręcznie”: widok zostaje, licznik liczy obie drogi", async () => {
    const { user, price, select, submit } = await setup();
    for (const name of FIRST_FOUR.slice(1)) await user.click(select(name));
    await user.click(screen.getByRole("radio", { name: COPY.modeManual }));
    await user.type(screen.getByRole("textbox", { name: COPY.nameLabel }), "Henna brwi");
    await user.click(screen.getByRole("radio", { name: COPY.modeList }));
    await user.click(submit());

    expect(screen.getByRole("radio", { name: COPY.modeList })).toBeChecked();
    await waitFor(() => expect(price("Manicure hybrydowy")).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent(servicesMissingPriceCounter(2));
    expect(mutationFetch).not.toHaveBeenCalled();
  });

  it("pusta nazwa w „Ręcznie”, widok „Z listy”: przełączenie i fokus na nazwie", async () => {
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(screen.getByRole("radio", { name: COPY.modeManual }));
    await user.type(screen.getByRole("textbox", { name: COPY.rowPrice("") }), "40");
    await user.click(screen.getByRole("radio", { name: COPY.modeList }));
    expect(submit()).toHaveAccessibleName(COPY.submit(5));
    await user.click(submit());

    expect(await screen.findByRole("radio", { name: COPY.modeManual })).toBeChecked();
    await waitFor(() => expect(screen.getByRole("textbox", { name: COPY.nameLabel })).toHaveFocus());
    expect(screen.getByText(COPY.nameRequired)).toBeInTheDocument();
    expect(mutationFetch).not.toHaveBeenCalled();
  });
});

describe("0 zł (3.8)", () => {
  it("pytanie w wierszu; zapis czeka na „Tak, bezpłatna”, potem cena 0", async () => {
    stubReads({ industryType: null });
    respond(created());
    const { user, submit } = await setup();
    await user.type(screen.getByRole("textbox", { name: COPY.nameLabel }), "Konsultacja");
    await user.type(screen.getByRole("textbox", { name: COPY.rowPrice("Konsultacja") }), "0");
    expect(screen.getByText(COPY.zeroQuestion)).toBeInTheDocument();

    await user.click(submit());
    expect(mutationFetch).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("button", { name: COPY.zeroConfirm })).toHaveFocus());

    await user.click(screen.getByRole("button", { name: COPY.zeroConfirm }));
    expect(screen.queryByText(COPY.zeroQuestion)).toBeNull();
    await user.click(submit());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(postedBodies()).toEqual([{ salonId: SALON_ID, name: "Konsultacja", basePrice: 0, baseDuration: 60 }]);
  });

  it("„Zmień cenę” przenosi fokus do ceny; nowa cena 0 pyta ponownie", async () => {
    stubReads({ industryType: null });
    const { user } = await setup();
    await user.type(screen.getByRole("textbox", { name: COPY.nameLabel }), "Konsultacja");
    const field = screen.getByRole("textbox", { name: COPY.rowPrice("Konsultacja") });
    await user.type(field, "0");
    await user.click(screen.getByRole("button", { name: COPY.zeroChange }));
    await waitFor(() => expect(field).toHaveFocus());
    await user.click(screen.getByRole("button", { name: COPY.zeroConfirm }));
    await user.clear(field);
    await user.type(field, "0,00");
    expect(screen.getByText(COPY.zeroQuestion)).toBeInTheDocument();
  });
});

describe("zapis", () => {
  it("happy path: świeży GET /api/services, potem 4 × POST po kolei, ceny znormalizowane, bez employeeIds", async () => {
    respond(created(), created(), created(), created());
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/services")).toHaveLength(2);
    expect(postedBodies()).toEqual([
      { salonId: SALON_ID, name: "Manicure hybrydowy", basePrice: 120.5, baseDuration: 60 },
      { salonId: SALON_ID, name: "Manicure klasyczny", basePrice: 70, baseDuration: 45 },
      { salonId: SALON_ID, name: "Uzupełnienie żelu", basePrice: 80, baseDuration: 120 },
      { salonId: SALON_ID, name: "Pedicure hybrydowy", basePrice: 1200, baseDuration: 75 },
    ]);
  });

  it("nazwa i czas poprawione w wierszu idą do zapisu", async () => {
    respond(created());
    const { user, price, select, submit } = await setup();
    for (const name of FIRST_FOUR.slice(1)) await user.click(select(name));
    const row = screen.getByTestId("wizard-services-row-template-0");
    const name = within(row).getByRole("textbox", { name: COPY.nameLabel });
    await user.clear(name);
    await user.type(name, "Hybryda");
    await user.selectOptions(within(row).getByRole("combobox"), "75");
    await user.type(price("Hybryda"), "99");
    await user.click(submit());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(postedBodies()).toEqual([{ salonId: SALON_ID, name: "Hybryda", basePrice: 99, baseDuration: 75 }]);
  });

  it("duplikaty: nazwy, które salon już ma (wielkość liter, spacje), są pomijane", async () => {
    stubReads({ servicesAtSave: [[{ name: " MANICURE hybrydowy " }, { name: "pedicure hybrydowy" }]] });
    respond(created(), created());
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(postedBodies().map((b) => b.name)).toEqual(["Manicure klasyczny", "Uzupełnienie żelu"]);
  });

  it("zapis częściowy (3.11): „Zapisano 3 z 4 usług.”, zapisane oznaczone, ponowienie wysyła tylko brakującą", async () => {
    stubReads({
      servicesAtSave: [[], [{ name: "Manicure hybrydowy" }, { name: "Manicure klasyczny" }, { name: "Uzupełnienie żelu" }]],
    });
    respond(created(), created(), created(), json({ success: false, error: "x" }, 500), created());
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());

    const partial = await screen.findByTestId("wizard-services-partial");
    expect(partial).toHaveTextContent("Zapisano 3 z 4 usług.");
    expect(partial).toHaveTextContent("Brakuje „Pedicure hybrydowy”. Spróbuj ponownie — wyślemy tylko tę jedną.");
    expect(partial).toHaveAttribute("role", "alert");
    expect(submit()).toHaveAccessibleName(COPY.retry(1));
    expect(within(screen.getByTestId("wizard-services-row-template-0")).getByText(COPY.savedBadge)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();

    await user.click(submit());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mutationFetch).toHaveBeenCalledTimes(5);
    expect(postedBodies().at(-1)).toMatchObject({ name: "Pedicure hybrydowy", basePrice: 1200 });
  });

  it("zapis częściowy z kilkoma brakującymi: nazwy brakujących i liczba w przycisku", async () => {
    respond(created(), json({ success: false, error: "Too many requests" }, 429));
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());
    const partial = await screen.findByTestId("wizard-services-partial");
    expect(partial).toHaveTextContent("Zapisano 1 z 4 usług.");
    expect(partial).toHaveTextContent("Brakuje „Manicure klasyczny”, „Uzupełnienie żelu”, „Pedicure hybrydowy”.");
    expect(submit()).toHaveAccessibleName(COPY.retry(3));
    expect(mutationFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["POST 400", json({ success: false, error: "Validation failed" }, 400), COPY.saveError],
    ["POST 401", json({ error: "Unauthorized" }, 401), COPY.sessionExpired],
    ["POST 403 (inny salon)", json({ success: false, error: "Forbidden" }, 403), COPY.saveError],
    [
      "POST 403 SALON_READ_ONLY",
      json({ success: false, code: "SALON_READ_ONLY", error: "Okres próbny minął." }, 403),
      "Okres próbny minął.",
    ],
    ["POST 500", json({ success: false, error: "x" }, 500), COPY.saveError],
    ["brak sieci", new TypeError("Failed to fetch"), COPY.offline],
  ])("%s przy pierwszej usłudze: komunikat nad przyciskiem, bez przejścia dalej", async (_label, response, message) => {
    respond(response);
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.queryByTestId("wizard-services-partial")).toBeNull();
    expect(submit()).toBeEnabled();
    expect(price("Manicure hybrydowy")).toHaveValue("120,50");
  });

  it("403 SALON_READ_ONLY po zapisanej usłudze: komunikat serwera i zapis częściowy", async () => {
    respond(created(), json({ success: false, code: "SALON_READ_ONLY", error: "Tylko do odczytu." }, 403));
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());
    expect(await screen.findByTestId("wizard-services-partial")).toHaveTextContent("Zapisano 1 z 4 usług.");
    expect(screen.getByText("Tylko do odczytu.")).toBeInTheDocument();
  });

  it("GET /api/services przed zapisem 500: ogólny komunikat, bez POST", async () => {
    stubReads({ servicesAtSave: [500] });
    const { user, price, submit } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.saveError);
    expect(mutationFetch).not.toHaveBeenCalled();
  });

  it("w trakcie zapisu: „Zapisuję…”, przycisk nieaktywny", async () => {
    let resolve: (r: Response) => void = () => {};
    vi.mocked(mutationFetch).mockReturnValueOnce(new Promise<Response>((r) => (resolve = r)));
    stubReads({ industryType: null });
    const { user, submit } = await setup();
    await user.type(screen.getByRole("textbox", { name: COPY.nameLabel }), "Masaż");
    await user.type(screen.getByRole("textbox", { name: COPY.rowPrice("Masaż") }), "150");
    await user.click(submit());
    expect(await screen.findByRole("button", { name: COPY.saving })).toBeDisabled();
    resolve(created());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });
});

describe("limit 40", () => {
  it(`„Ręcznie”: po ${MAX_SELECTED_SERVICES} wierszach dodawanie wyłączone, z komunikatem`, async () => {
    stubReads({ industryType: null });
    const { user } = await setup();
    const add = screen.getByRole("button", { name: COPY.addAnother });
    for (let i = 1; i < MAX_SELECTED_SERVICES; i += 1) await user.click(add);
    expect(screen.getAllByRole("textbox", { name: COPY.nameLabel })).toHaveLength(MAX_SELECTED_SERVICES);
    expect(add).toBeDisabled();
    expect(screen.getByText(COPY.limitReached)).toBeInTheDocument();
    expect(COPY.limitReached).toBe("Naraz możesz dodać najwyżej 40 usług. Resztę dodasz później w panelu.");
    expect(screen.getByRole("button", { name: COPY.submit(MAX_SELECTED_SERVICES) })).toBeInTheDocument();
  });

  it("„+ Dodaj własną usługę” dodaje zaznaczony pusty wiersz z fokusem na nazwie", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: COPY.addOwn }));
    const names = screen.getAllByRole("textbox", { name: COPY.nameLabel });
    expect(names).toHaveLength(5);
    await waitFor(() => expect(names.at(-1)).toHaveFocus());
    expect(screen.getByRole("button", { name: COPY.submit(5) })).toBeInTheDocument();
  });
});

describe("godziny i słownik", () => {
  it("brak godzin: 3.12 nad przyciskiem, „Ustaw godziny” wraca do ekranu 2", async () => {
    const { user } = await setup({ hoursMissing: true });
    const box = screen.getByTestId("wizard-services-hours-missing");
    expect(box).toHaveTextContent("Żeby klientki mogły się umówić, potrzebne są też Twoje godziny.");
    await user.click(within(box).getByRole("button", { name: COPY.setHours }));
    expect(onSetHours).toHaveBeenCalledTimes(1);
  });

  it("godziny ustawione: bez 3.12", async () => {
    await setup();
    expect(screen.queryByTestId("wizard-services-hours-missing")).toBeNull();
  });

  it("Barber: „klienci” w 3.6 i 3.12, lista Barbera", async () => {
    stubReads({ industryType: "barbershop" });
    const { user, submit } = await setup({ hoursMissing: true });
    expect(screen.getByTestId("wizard-services-hours-missing")).toHaveTextContent(
      "Żeby klienci mogli się umówić, potrzebne są też Twoje godziny."
    );
    expect(screen.getByRole("checkbox", { name: COPY.rowSelect("Strzyżenie i broda") })).toBeChecked();
    await user.click(submit());
    expect(screen.getAllByText("Wpisz cenę — klienci zobaczą ją przy rezerwacji.")).toHaveLength(4);
  });

  it("brak sieci: tekst 2.8 nad przyciskiem", async () => {
    state.isOnline = false;
    await setup();
    expect(screen.getByText(COPY.offline)).toBeInTheDocument();
  });
});

describe("servicesSaveErrorMessage", () => {
  it.each([
    [400, {}, COPY.saveError],
    [401, {}, COPY.sessionExpired],
    [403, { error: "Brak dostępu" }, COPY.saveError],
    [403, { code: "SALON_READ_ONLY", error: "Tylko do odczytu." }, "Tylko do odczytu."],
    [429, {}, COPY.saveError],
    [500, {}, COPY.saveError],
  ])("%s %o → komunikat", (status, body, message) => {
    expect(servicesSaveErrorMessage(status, body)).toBe(message);
  });
});


describe("„Z Twojego cennika” (usługi z generatora cennika)", () => {
  function storeHandoff(services: Array<{ name: string; price: number; duration: number | null }>, savedAt = Date.now()) {
    window.localStorage.setItem(
      PRICE_LIST_HANDOFF_KEY,
      JSON.stringify({ v: PRICE_LIST_HANDOFF_VERSION, savedAt, services })
    );
  }

  const PRICE_LIST = [
    { name: "Manicure japoński", price: 80, duration: 50 },
    { name: "Henna brwi", price: 30.5, duration: null },
  ];

  it("pierwsza droga: wypełnione wiersze, informacja przy czasie, lista bez zaznaczeń", async () => {
    storeHandoff(PRICE_LIST);
    const { submit, price } = await setup();

    expect(screen.getByRole("radio", { name: COPY.modeImport })).toBeChecked();
    expect(screen.getByRole("radio", { name: COPY.modeList })).not.toBeChecked();
    expect(screen.getByText(COPY.subtitleImport)).toBeInTheDocument();
    expect(price("Manicure japoński")).toHaveValue("80");
    expect(price("Henna brwi")).toHaveValue("30,50");
    expect(screen.getByRole("combobox", { name: COPY.rowDuration("Manicure japoński") })).toHaveValue("60");
    expect(screen.getByTestId("wizard-services-import-note-import-0")).toHaveTextContent(
      COPY.importNote({ change: "rounded", from: 50 }, 60)
    );
    expect(screen.getByTestId("wizard-services-import-note-import-1")).toHaveTextContent(
      COPY.importNote({ change: "missing", from: null }, 60)
    );
    expect(screen.getByRole("combobox", { name: COPY.rowDuration("Manicure japoński") })).toHaveAccessibleDescription(
      COPY.importNote({ change: "rounded", from: 50 }, 60)
    );
    // Tylko usługi z cennika: podpowiedzi z listy Paznokci nie są doliczane.
    expect(submit()).toHaveAccessibleName(COPY.submit(2));
  });

  it("zapis: POST po jednej z czasem z siatki, metoda „cennik”, zapis w przeglądarce skasowany", async () => {
    storeHandoff(PRICE_LIST);
    respond(created(), created());
    const { user, submit } = await setup();
    await user.click(submit());

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ method: "cennik", count: 2 }));
    expect(postedBodies()).toEqual([
      { salonId: SALON_ID, name: "Manicure japoński", basePrice: 80, baseDuration: 60 },
      { salonId: SALON_ID, name: "Henna brwi", basePrice: 30.5, baseDuration: 60 },
    ]);
    expect(window.localStorage.getItem(PRICE_LIST_HANDOFF_KEY)).toBeNull();
  });

  it("zapis częściowy: zapis cennika zostaje do ponowienia", async () => {
    storeHandoff(PRICE_LIST);
    respond(created(), json({ success: false, error: "x" }, 500));
    const { user, submit } = await setup();
    await user.click(submit());

    await screen.findByTestId("wizard-services-partial");
    expect(onSaved).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(PRICE_LIST_HANDOFF_KEY)).not.toBeNull();
  });

  it("„Nie używaj tego cennika”: zapis skasowany, powrót do listy z podpowiedziami", async () => {
    storeHandoff(PRICE_LIST);
    const { user, submit } = await setup();
    await user.click(screen.getByRole("button", { name: COPY.importDiscard }));

    expect(window.localStorage.getItem(PRICE_LIST_HANDOFF_KEY)).toBeNull();
    expect(screen.queryByRole("radio", { name: COPY.modeImport })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: COPY.modeList })).toBeChecked();
    expect(screen.getByTestId("wizard-services-list")).toBeInTheDocument();
    expect(submit()).toHaveAccessibleName(COPY.submit(4));
  });

  it("wybór czasu przez salon zdejmuje informację o przeliczeniu", async () => {
    storeHandoff(PRICE_LIST);
    const { user } = await setup();
    await user.selectOptions(screen.getByRole("combobox", { name: COPY.rowDuration("Manicure japoński") }), "45");
    expect(screen.queryByTestId("wizard-services-import-note-import-0")).not.toBeInTheDocument();
    expect(screen.getByTestId("wizard-services-import-note-import-1")).toBeInTheDocument();
  });

  it("usługa, którą salon już ma: „zapisana”, poza zapisem", async () => {
    storeHandoff(PRICE_LIST);
    stubReads({ services: [{ name: "henna BRWI" }] });
    const { submit } = await setup();
    expect(within(screen.getByTestId("wizard-services-row-import-1")).getByText(COPY.savedBadge)).toBeInTheDocument();
    expect(submit()).toHaveAccessibleName(COPY.submit(1));
  });

  it("branża bez listy (Inne): przełącznik „Z Twojego cennika | Ręcznie”, pusty wiersz niezaznaczony", async () => {
    storeHandoff(PRICE_LIST.slice(0, 1));
    stubReads({ industryType: "other" });
    const { user, submit } = await setup();
    expect(screen.getAllByRole("radio").map((r) => r.closest("label")?.textContent)).toEqual([
      COPY.modeImport,
      COPY.modeManual,
    ]);
    expect(submit()).toHaveAccessibleName(COPY.submit(1));
    await user.click(screen.getByRole("radio", { name: COPY.modeManual }));
    expect(submit()).toHaveAccessibleName(COPY.submit(1));
  });

  it("zapis starszy niż 24 h: zwykłe wejście, zapis skasowany", async () => {
    storeHandoff(PRICE_LIST, Date.now() - PRICE_LIST_HANDOFF_TTL_MS - 1000);
    await setup();
    expect(screen.queryByRole("radio", { name: COPY.modeImport })).not.toBeInTheDocument();
    expect(screen.getByTestId("wizard-services-list")).toBeInTheDocument();
    expect(window.localStorage.getItem(PRICE_LIST_HANDOFF_KEY)).toBeNull();
  });

  it("uszkodzony zapis: zwykłe wejście, zapis skasowany", async () => {
    window.localStorage.setItem(PRICE_LIST_HANDOFF_KEY, "{nie json");
    await setup();
    expect(screen.getByTestId("wizard-services-list")).toBeInTheDocument();
    expect(window.localStorage.getItem(PRICE_LIST_HANDOFF_KEY)).toBeNull();
  });

  it("bez zapisu z cennika metoda zostaje „lista”", async () => {
    respond(created(), created(), created(), created());
    const { user, submit, price } = await setup();
    await fillFirstFour(user, price);
    await user.click(submit());
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ method: "lista", count: 4 }));
  });
});
