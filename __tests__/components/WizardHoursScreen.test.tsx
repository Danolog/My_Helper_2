/**
 * Ekran 2 kreatora 4.0 — „Kiedy przyjmujesz?” (`WizardHoursScreen`, spec 1.1
 * sekcja 3, aneks A 2.1–2.9).
 *
 * - wejście: `GET /api/employees`, przy wykonawcy także jego grafik
 *   (`GET /api/work-schedules?employeeId=`); recepcja nie jest wykonawcą (L8);
 * - osoba z imienia konta, pola rozwinięte same przy jednym słowie;
 * - tydzień pn–nd z `DEFAULT_SCHEDULE`, przełącznik z pełną nazwą dnia;
 * - Z1: „Dalej” zawsze aktywny — błędy przy polach, licznik, fokus;
 * - zapis: `POST /api/employees` (201) tylko bez wykonawcy, potem
 *   `POST /api/work-schedules` (200); ponowienie nie tworzy drugiego
 *   wykonawcy; 400/401/403/404/500 i brak sieci;
 * - „Ustawię później” bez zapisu, „Przejdę do panelu”.
 *
 * Atrapy: sesja, `fetch` (odczyty), `mutationFetch` (zapisy), stan sieci,
 * wyjście z kreatora.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WizardHoursScreen, hoursSaveErrorMessage } from "@/components/onboarding/wizard-hours-screen";
import { mutationFetch } from "@/lib/api-client";
import { exitWizardToPanel } from "@/lib/onboarding/wizard-client";
import { HOURS_SCREEN_COPY as COPY, hoursErrorCounter } from "@/lib/onboarding/wizard-copy";

const state = vi.hoisted(() => ({
  session: { data: { user: { id: "user-1", name: "Anna Kowalska" } } as unknown, isPending: false },
  isOnline: true,
}));

vi.mock("@/lib/auth-client", () => ({ useSession: () => state.session }));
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
  employees?: unknown[];
  employeesStatus?: number;
  schedule?: unknown[];
}

function stubReads({ employees = [], employeesStatus = 200, schedule = [] }: ReadStub = {}) {
  fetchMock.mockImplementation(async (url: string) => {
    if (url === "/api/employees") {
      return employeesStatus === 200 ? json({ success: true, data: employees }) : json({ error: "x" }, employeesStatus);
    }
    if (url.startsWith("/api/work-schedules?employeeId=")) return json({ success: true, data: schedule });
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

function writeCall(index: number): { url: string; body: Record<string, unknown> } {
  const call = vi.mocked(mutationFetch).mock.calls[index];
  return { url: String(call?.[0]), body: JSON.parse(String(call?.[1]?.body)) as Record<string, unknown> };
}

const onSaved = vi.fn();
const onSkipped = vi.fn();

async function setup() {
  const user = userEvent.setup();
  render(<WizardHoursScreen salonId={SALON_ID} onSaved={onSaved} onSkipped={onSkipped} />);
  await screen.findByRole("list", { name: COPY.weekLabel });
  return {
    user,
    next: () => screen.getByRole("button", { name: COPY.next }),
    daySwitch: (day: string) => screen.getByRole("switch", { name: COPY.dayWorks(day) }),
    from: (day: string) => screen.getByRole("combobox", { name: COPY.dayFrom(day) }),
    to: (day: string) => screen.getByRole("combobox", { name: COPY.dayTo(day) }),
  };
}

const EMPLOYEE = { id: "emp-1", firstName: "Ewa", lastName: "Nowak", role: "employee", isActive: true, userId: null };
const RECEPTION = { id: "rec-1", firstName: "Ola", lastName: "Recepcja", role: "reception", isActive: true, userId: null };

beforeEach(() => {
  state.session = { data: { user: { id: "user-1", name: "Anna Kowalska" } }, isPending: false };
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
  it("ładowanie: szkielet z tekstem dla czytnika (N5), bez tygodnia", () => {
    fetchMock.mockReturnValue(new Promise(() => {}));
    render(<WizardHoursScreen salonId={SALON_ID} onSaved={onSaved} onSkipped={onSkipped} />);
    expect(screen.getByText(COPY.loading)).toHaveClass("sr-only");
    expect(screen.getByTestId("wizard-hours-loading")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("list", { name: COPY.weekLabel })).toBeNull();
  });

  it("czeka na sesję, zanim zapyta o pracowników", () => {
    state.session = { data: null, isPending: true };
    render(<WizardHoursScreen salonId={SALON_ID} onSaved={onSaved} onSkipped={onSkipped} />);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tytuł, podtytuł, notka o zespole i wyjście do panelu", async () => {
    const { user } = await setup();
    expect(screen.getByRole("heading", { name: COPY.title })).toBeInTheDocument();
    expect(screen.getByText(COPY.subtitle)).toBeInTheDocument();
    expect(screen.getByText(COPY.moreStaff)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: COPY.exitToPanel }));
    expect(exitWizardToPanel).toHaveBeenCalledTimes(1);
  });

  it("błąd odczytu (500): komunikat z kontaktem i ponowienie", async () => {
    stubReads({ employeesStatus: 500 });
    const user = userEvent.setup();
    render(<WizardHoursScreen salonId={SALON_ID} onSaved={onSaved} onSkipped={onSkipped} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.loadError);

    stubReads();
    await user.click(screen.getByRole("button", { name: COPY.retry }));
    expect(await screen.findByRole("list", { name: COPY.weekLabel })).toBeInTheDocument();
  });
});

describe("osoba (Z8)", () => {
  it("imię konta z dwóch słów: jedna linia „Przyjmuje: Anna Kowalska”, pola zwinięte do „Zmień”", async () => {
    const { user } = await setup();
    expect(screen.getByText(`${COPY.personLabel}:`, { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Anna Kowalska")).toBeInTheDocument();
    const change = screen.getByRole("button", { name: COPY.personChange });
    expect(change).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText(COPY.firstNameLabel)).toBeNull();

    await user.click(change);
    expect(change).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText(COPY.firstNameLabel)).toHaveValue("Anna");
    expect(screen.getByLabelText(COPY.lastNameLabel)).toHaveValue("Kowalska");
    expect(screen.getByText(COPY.lastNameHint)).toBeInTheDocument();
  });

  it("imię konta z jednego słowa: pola rozwinięte same, nazwisko puste", async () => {
    state.session = { data: { user: { id: "user-1", name: "Anna" } }, isPending: false };
    await setup();
    expect(screen.getByRole("button", { name: COPY.personChange })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText(COPY.firstNameLabel)).toHaveValue("Anna");
    expect(screen.getByLabelText(COPY.lastNameLabel)).toHaveValue("");
  });

  it("salon ma wykonawcę: jego imię i nazwisko, bez „Zmień”, jego grafik", async () => {
    stubReads({
      employees: [RECEPTION, EMPLOYEE],
      schedule: [{ dayOfWeek: 6, startTime: "10:00:00", endTime: "13:00:00" }],
    });
    const { from, to, daySwitch } = await setup();
    expect(fetchMock).toHaveBeenCalledWith("/api/work-schedules?employeeId=emp-1", expect.anything());
    expect(screen.getByText("Ewa Nowak")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: COPY.personChange })).toBeNull();
    expect(from("Sobota")).toHaveValue("10:00");
    expect(to("Sobota")).toHaveValue("13:00");
    expect(daySwitch("Poniedziałek")).toHaveAttribute("aria-checked", "false");
  });
});

describe("tydzień", () => {
  it("7 wierszy od poniedziałku; domyślnie pn–pt 9–17, sob 9–14, nd „Wolne”", async () => {
    const { daySwitch, from, to } = await setup();
    const rows = within(screen.getByRole("list", { name: COPY.weekLabel })).getAllByRole("listitem");
    expect(rows).toHaveLength(7);
    expect(within(rows[0]!).getByRole("switch")).toHaveAccessibleName("Poniedziałek — pracuję");
    expect(within(rows[6]!).getByRole("switch")).toHaveAccessibleName("Niedziela — pracuję");

    expect(daySwitch("Poniedziałek")).toHaveAttribute("aria-checked", "true");
    expect(from("Poniedziałek")).toHaveValue("09:00");
    expect(to("Piątek")).toHaveValue("17:00");
    expect(to("Sobota")).toHaveValue("14:00");
    expect(daySwitch("Niedziela")).toHaveAttribute("aria-checked", "false");
    expect(within(rows[6]!).getByText(COPY.dayOff)).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: COPY.dayFrom("Niedziela") })).toBeNull();
  });

  it("wiersz przełącznika to etykieta min. 44 px (cel dotyku)", async () => {
    const { daySwitch } = await setup();
    expect(daySwitch("Wtorek").closest("label")).toHaveClass("min-h-11");
  });

  it("przełącznik włącza niedzielę z godzinami i wyłącza poniedziałek", async () => {
    const { user, daySwitch, from } = await setup();
    await user.click(daySwitch("Niedziela"));
    expect(from("Niedziela")).toHaveValue("09:00");
    await user.click(daySwitch("Poniedziałek"));
    expect(screen.queryByRole("combobox", { name: COPY.dayFrom("Poniedziałek") })).toBeNull();
  });

  it("„Skopiuj poniedziałek” przenosi godziny na dni pracy, niedziela zostaje wolna", async () => {
    const { user, from, to, daySwitch } = await setup();
    await user.selectOptions(from("Poniedziałek"), "10:00");
    await user.selectOptions(to("Poniedziałek"), "19:30");
    await user.click(screen.getByRole("button", { name: COPY.copyMonday }));
    for (const day of ["Wtorek", "Środa", "Czwartek", "Piątek", "Sobota"]) {
      expect(from(day)).toHaveValue("10:00");
      expect(to(day)).toHaveValue("19:30");
    }
    expect(daySwitch("Niedziela")).toHaveAttribute("aria-checked", "false");
  });

  it("„Skopiuj poniedziałek” nieaktywne, gdy poniedziałek wolny", async () => {
    const { user, daySwitch } = await setup();
    await user.click(daySwitch("Poniedziałek"));
    expect(screen.getByRole("button", { name: COPY.copyMonday })).toBeDisabled();
  });
});

describe("Z1: „Dalej” zawsze aktywny, błędy po kliknięciu", () => {
  it("„do” przed „od”: błąd przy dniu, licznik, fokus na polu „do”, bez zapisu", async () => {
    const { user, next, to } = await setup();
    await user.selectOptions(to("Wtorek"), "08:00");
    expect(next()).toBeEnabled();
    await user.click(next());

    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByText(COPY.endNotAfterStart)).toBeInTheDocument();
    expect(to("Wtorek")).toHaveAttribute("aria-invalid", "true");
    const describedBy = to("Wtorek").getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(describedBy)).toHaveTextContent(COPY.endNotAfterStart);
    expect(screen.getByRole("status")).toHaveTextContent(hoursErrorCounter(1));
    await waitFor(() => expect(to("Wtorek")).toHaveFocus());
    expect(scrollIntoView).toHaveBeenCalled();
  });

  it("błąd znika po poprawieniu, licznik też", async () => {
    const { user, next, to } = await setup();
    await user.selectOptions(to("Wtorek"), "09:00");
    await user.click(next());
    expect(screen.getByText(COPY.endNotAfterStart)).toBeInTheDocument();
    await user.selectOptions(to("Wtorek"), "17:00");
    expect(screen.queryByText(COPY.endNotAfterStart)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("wszystkie dni wolne: „Zaznacz co najmniej jeden dzień pracy”, fokus na poniedziałku", async () => {
    const { user, next, daySwitch } = await setup();
    for (const day of ["Poniedziałek", "Wtorek", "Środa", "Czwartek", "Piątek", "Sobota"]) {
      await user.click(daySwitch(day));
    }
    await user.click(next());
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByText(COPY.noWorkingDay)).toBeInTheDocument();
    await waitFor(() => expect(daySwitch("Poniedziałek")).toHaveFocus());
  });

  it("puste nazwisko: błąd przy polu i fokus; pola zostają rozwinięte", async () => {
    state.session = { data: { user: { id: "user-1", name: "Anna" } }, isPending: false };
    const { user, next } = await setup();
    await user.click(next());
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(screen.getByText(COPY.lastNameRequired)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(hoursErrorCounter(1));
    await waitFor(() => expect(screen.getByLabelText(COPY.lastNameLabel)).toHaveFocus());
  });

  it("puste imię i nazwisko konta (brak imienia w sesji): dwa błędy", async () => {
    state.session = { data: { user: { id: "user-1", name: "" } }, isPending: false };
    const { user, next } = await setup();
    await user.click(next());
    expect(screen.getByText(COPY.firstNameRequired)).toBeInTheDocument();
    expect(screen.getByText(COPY.lastNameRequired)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(hoursErrorCounter(2));
  });

  it("komunikaty pól bez role=alert (N1)", async () => {
    const { user, next, to } = await setup();
    await user.selectOptions(to("Wtorek"), "08:00");
    await user.click(next());
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("zapis", () => {
  it("bez wykonawcy: POST /api/employees (201), potem 7 dni do POST /api/work-schedules (200) → dalej", async () => {
    respond(json({ success: true, data: { id: "emp-new" } }, 201), json({ success: true, data: [] }));
    const { user, next, to } = await setup();
    await user.selectOptions(to("Sobota"), "15:00");
    await user.click(next());

    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const employee = writeCall(0);
    expect(employee.url).toBe("/api/employees");
    expect(employee.body).toEqual({ salonId: SALON_ID, firstName: "Anna", lastName: "Kowalska" });
    const schedule = writeCall(1);
    expect(schedule.url).toBe("/api/work-schedules");
    expect(schedule.body.employeeId).toBe("emp-new");
    const days = schedule.body.schedules as Array<Record<string, unknown>>;
    expect(days).toHaveLength(7);
    expect(days.find((d) => d.dayOfWeek === 6)).toEqual({ dayOfWeek: 6, startTime: "09:00", endTime: "15:00", isDayOff: false });
    expect(days.find((d) => d.dayOfWeek === 0)).toMatchObject({ isDayOff: true });
    expect(onSkipped).not.toHaveBeenCalled();
  });

  it("imię i nazwisko poprawione po „Zmień” idą do POST /api/employees (przycięte)", async () => {
    respond(json({ success: true, data: { id: "emp-new" } }, 201), json({ success: true, data: [] }));
    const { user, next } = await setup();
    await user.click(screen.getByRole("button", { name: COPY.personChange }));
    await user.clear(screen.getByLabelText(COPY.firstNameLabel));
    await user.type(screen.getByLabelText(COPY.firstNameLabel), "  Ania ");
    await user.clear(screen.getByLabelText(COPY.lastNameLabel));
    await user.type(screen.getByLabelText(COPY.lastNameLabel), "K");
    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writeCall(0).body).toMatchObject({ firstName: "Ania", lastName: "K" });
  });

  it("salon ma wykonawcę: tylko POST /api/work-schedules z jego id (drugi przebieg nie tworzy drugiego)", async () => {
    stubReads({ employees: [EMPLOYEE] });
    respond(json({ success: true, data: [] }));
    const { user, next } = await setup();
    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mutationFetch).toHaveBeenCalledTimes(1);
    expect(writeCall(0)).toMatchObject({ url: "/api/work-schedules", body: { employeeId: "emp-1" } });
  });

  it("sama recepcja w salonie: powstaje nowy wykonawca i grafik trafia do niego, nie do recepcji", async () => {
    stubReads({ employees: [RECEPTION] });
    respond(json({ success: true, data: { id: "emp-new" } }, 201), json({ success: true, data: [] }));
    const { user, next } = await setup();
    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writeCall(0).url).toBe("/api/employees");
    expect(writeCall(1).body.employeeId).toBe("emp-new");
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("rec-1"), expect.anything());
  });

  it("grafik nie zapisał się po utworzeniu wykonawcy: ponowienie bez drugiego POST /api/employees", async () => {
    respond(
      json({ success: true, data: { id: "emp-new" } }, 201),
      json({ success: false, error: "Failed to save work schedule" }, 500),
      json({ success: true, data: [] })
    );
    const { user, next } = await setup();
    await user.click(next());
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.saveError);
    expect(onSaved).not.toHaveBeenCalled();

    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mutationFetch).toHaveBeenCalledTimes(3);
    expect(writeCall(2)).toMatchObject({ url: "/api/work-schedules", body: { employeeId: "emp-new" } });
    // Po utworzeniu: osoba bez „Zmień” (zmiana imienia już w panelu).
    expect(screen.queryByRole("button", { name: COPY.personChange })).toBeNull();
  });

  it("przed POST /api/employees idzie świeży GET /api/employees bez pamięci podręcznej", async () => {
    respond(json({ success: true, data: { id: "emp-new" } }, 201), json({ success: true, data: [] }));
    const { user, next } = await setup();
    fetchMock.mockClear();
    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/api/employees", { cache: "no-store" });
    expect(fetchMock.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(mutationFetch).mock.invocationCallOrder[0]!);
    expect(writeCall(0).url).toBe("/api/employees");
  });

  it("odpowiedź POST /api/employees zginęła, a osoba powstała: ponowienie bez drugiego POST, grafik do niej", async () => {
    respond(new TypeError("Failed to fetch"));
    const { user, next } = await setup();
    await user.click(next());
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.offline);
    expect(onSaved).not.toHaveBeenCalled();

    // Serwer zapisał osobę, zanim połączenie się zerwało.
    stubReads({ employees: [{ ...EMPLOYEE, id: "emp-lost", firstName: "Anna", lastName: "Kowalska" }] });
    respond(json({ success: true, data: [] }));
    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mutationFetch).toHaveBeenCalledTimes(2);
    expect(writeCall(0).url).toBe("/api/employees");
    expect(writeCall(1)).toMatchObject({ url: "/api/work-schedules", body: { employeeId: "emp-lost" } });
  });

  it("druga karta założyła wykonawcę po wejściu na ekran: bez POST /api/employees, grafik do niego", async () => {
    const { user, next } = await setup();
    stubReads({ employees: [EMPLOYEE] });
    respond(json({ success: true, data: [] }));
    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mutationFetch).toHaveBeenCalledTimes(1);
    expect(writeCall(0)).toMatchObject({ url: "/api/work-schedules", body: { employeeId: "emp-1" } });
  });

  it("druga karta dodała tylko recepcję: wykonawca powstaje (recepcja nie dostaje grafiku)", async () => {
    const { user, next } = await setup();
    stubReads({ employees: [RECEPTION] });
    respond(json({ success: true, data: { id: "emp-new" } }, 201), json({ success: true, data: [] }));
    await user.click(next());
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(writeCall(0).url).toBe("/api/employees");
    expect(writeCall(1).body.employeeId).toBe("emp-new");
  });

  it.each([
    [500, COPY.saveError],
    [401, COPY.sessionExpired],
  ])("świeży odczyt przed zapisem kończy się %s: komunikat, bez POST", async (status, message) => {
    const { user, next } = await setup();
    stubReads({ employeesStatus: status });
    await user.click(next());
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("w trakcie zapisu: „Zapisuję…”, przyciski nieaktywne", async () => {
    let resolve: (r: Response) => void = () => {};
    vi.mocked(mutationFetch).mockReturnValueOnce(new Promise<Response>((r) => (resolve = r)));
    stubReads({ employees: [EMPLOYEE] });
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: COPY.next }));
    expect(screen.getByRole("button", { name: COPY.saving })).toBeDisabled();
    expect(screen.getByRole("button", { name: COPY.skip })).toBeDisabled();
    resolve(json({ success: true, data: [] }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it.each([
    ["POST /api/employees 400", [json({ success: false, error: "Validation failed", details: {} }, 400)], COPY.saveError],
    ["POST /api/employees 401", [json({ error: "Unauthorized" }, 401)], COPY.sessionExpired],
    ["POST /api/employees 403 (inny salon)", [json({ success: false, error: "Forbidden" }, 403)], COPY.saveError],
    [
      "POST /api/employees 403 SALON_READ_ONLY",
      [json({ success: false, code: "SALON_READ_ONLY", error: "Okres próbny minął." }, 403)],
      "Okres próbny minął.",
    ],
    ["POST /api/employees 500", [json({ success: false, error: "x" }, 500)], COPY.saveError],
    [
      "POST /api/work-schedules 404 (recepcja albo pracownik — getUserSalonId)",
      [json({ success: true, data: { id: "emp-new" } }, 201), json({ success: false, error: "Salon not found" }, 404)],
      COPY.saveError,
    ],
    [
      "POST /api/work-schedules 404 Employee not found",
      [json({ success: true, data: { id: "emp-new" } }, 201), json({ success: false, error: "Employee not found" }, 404)],
      COPY.saveError,
    ],
    [
      "POST /api/work-schedules 400",
      [json({ success: true, data: { id: "emp-new" } }, 201), json({ error: "Validation failed" }, 400)],
      COPY.saveError,
    ],
    ["brak sieci", [new TypeError("Failed to fetch")], COPY.offline],
  ])("%s: komunikat nad przyciskami, bez przejścia dalej", async (_label, responses, message) => {
    respond(...responses);
    const { user, next } = await setup();
    await user.click(next());
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(onSaved).not.toHaveBeenCalled();
    expect(next()).toBeEnabled();
  });

  it("201 bez id w odpowiedzi: ogólny błąd, grafik nie idzie", async () => {
    respond(json({ success: true, data: {} }, 201));
    const { user, next } = await setup();
    await user.click(next());
    expect(await screen.findByRole("alert")).toHaveTextContent(COPY.saveError);
    expect(mutationFetch).toHaveBeenCalledTimes(1);
  });
});

describe("pozostałe wyjścia", () => {
  it("„Ustawię później”: dalej bez zapisu", async () => {
    const { user } = await setup();
    await user.click(screen.getByRole("button", { name: COPY.skip }));
    expect(onSkipped).toHaveBeenCalledTimes(1);
    expect(mutationFetch).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("brak sieci: tekst 2.8 nad przyciskami, dane zostają", async () => {
    state.isOnline = false;
    const { from } = await setup();
    expect(screen.getByText(COPY.offline)).toBeInTheDocument();
    expect(from("Poniedziałek")).toHaveValue("09:00");
  });
});

describe("fokus i stopka", () => {
  it("wejście z innego ekranu (focusHeading): fokus na tytule, nie na przycisku z poprzedniego ekranu", async () => {
    render(<WizardHoursScreen salonId={SALON_ID} onSaved={onSaved} onSkipped={onSkipped} focusHeading />);
    expect(screen.getByRole("heading", { name: COPY.title })).toHaveFocus();
    await screen.findByRole("list", { name: COPY.weekLabel });
  });

  it("pierwsze wejście: tytuł bez fokusu", async () => {
    await setup();
    expect(screen.getByRole("heading", { name: COPY.title })).not.toHaveFocus();
  });

  it("przyklejona stopka: dolny odstęp max(18 px, safe area) na pasek gestów", async () => {
    await setup();
    const footer = screen.getByRole("button", { name: COPY.next }).closest(".sticky");
    expect(footer).toHaveClass("pt-3", "pb-[max(1.125rem,env(safe-area-inset-bottom))]");
    expect(footer).not.toHaveClass("py-3");
  });
});

describe("hoursSaveErrorMessage", () => {
  it.each([
    [400, {}, COPY.saveError],
    [401, {}, COPY.sessionExpired],
    [403, { error: "Brak dostępu" }, COPY.saveError],
    [403, { code: "SALON_READ_ONLY", error: "Tylko do odczytu." }, "Tylko do odczytu."],
    [403, { code: "SALON_READ_ONLY" }, COPY.saveError],
    [404, { error: "Salon not found" }, COPY.saveError],
    [500, {}, COPY.saveError],
  ])("%s %o → komunikat", (status, body, message) => {
    expect(hoursSaveErrorMessage(status, body)).toBe(message);
  });
});
