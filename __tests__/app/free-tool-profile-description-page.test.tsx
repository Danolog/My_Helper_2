/**
 * Strona `/narzedzia/opis-profilu` (opis profilu z AI bez konta).
 *
 * - dostępna tylko przy obu flagach (`FREE_TOOLS` i `FREE_TOOL_AI`), inaczej
 *   404 — strona i metadane; na liście narzędzi tylko przy obu flagach;
 * - nota o danych w wariancie AI (tekst idzie do modelu Google w UE, nie
 *   zapisujemy), ostrzeżenie pod polem, etykieta AI przy wyniku;
 * - formularz wysyła dane przez `mutationFetch` (nagłówek CSRF) i pokazuje
 *   trzy propozycje albo polski tekst błędu z odpowiedzi;
 * - link rejestracji ze źródłem `ref=narzedzie-opis-profilu`.
 */
import type { ReactElement } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FREE_TOOL_PRIVACY_TEXT } from "@/app/(site)/narzedzia/_components/FreeToolPrivacyNote";
import {
  AI_INPUT_WARNING,
  AI_RESULT_LABEL,
} from "@/app/(site)/narzedzia/opis-profilu/_components/ProfileDescriptionGenerator";
import ProfileDescriptionPage, { generateMetadata } from "@/app/(site)/narzedzia/opis-profilu/page";
import FreeToolsIndexPage from "@/app/(site)/narzedzia/page";
import { FREE_TOOLS, listedFreeTools, PROFILE_DESCRIPTION_TOOL } from "@/lib/free-tools/catalog";
import { isValidRegistrationParam } from "@/lib/registration-params";

const mocks = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

vi.mock("next/navigation", () => ({ notFound: mocks.notFound }));

const fetchSpy = vi.fn();

const VERSIONS = ["Pierwsza propozycja ✨", "Druga propozycja", "Trzecia propozycja"];

beforeEach(() => {
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubEnv("FREE_TOOLS", "on");
  vi.stubEnv("FREE_TOOL_AI", "on");
  document.cookie = "csrf-token=token-testowy; path=/";
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.cookie = "csrf-token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function fillAndSubmit(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Specjalność salonu"), "barber");
  await user.type(screen.getByLabelText("Miasto (opcjonalnie)"), "Szczecin");
  await user.click(screen.getByRole("radio", { name: "Na luzie" }));
  await user.click(screen.getByRole("button", { name: "Przygotuj propozycje" }));
}

describe("flagi", () => {
  it.each([
    ["bez FREE_TOOL_AI", "on", undefined],
    ["bez FREE_TOOLS", undefined, "on"],
    ["FREE_TOOL_AI inne niż on", "on", "On"],
  ])("%s: strona i metadane 404", async (_label, tools, ai) => {
    vi.stubEnv("FREE_TOOLS", tools);
    vi.stubEnv("FREE_TOOL_AI", ai);
    expect(() => ProfileDescriptionPage()).toThrow("NEXT_NOT_FOUND");
    await expect(generateMetadata()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("przy obu flagach: metadane z adresem kanonicznym", async () => {
    const metadata = await generateMetadata();
    expect(String(metadata.title)).toMatch(/^Opis profilu salonu na Instagram/);
    expect(metadata.description).toMatch(/Bez konta/);
    expect(String(metadata.alternates?.canonical)).toMatch(/\/narzedzia\/opis-profilu$/);
  });

  it("lista narzędzi: opis profilu tylko przy FREE_TOOL_AI", () => {
    vi.stubEnv("FREE_TOOL_AI", undefined);
    render(FreeToolsIndexPage() as ReactElement);
    expect(within(screen.getByTestId("free-tools-list")).queryByRole("link", { name: /Opis profilu z AI/ })).toBeNull();
    cleanup();

    vi.stubEnv("FREE_TOOL_AI", "on");
    render(FreeToolsIndexPage() as ReactElement);
    expect(within(screen.getByTestId("free-tools-list")).getByRole("link", { name: /Opis profilu z AI/ })).toHaveAttribute(
      "href",
      PROFILE_DESCRIPTION_TOOL.path,
    );
  });

  it("katalog: źródło narzędzia przechodzi filtr i jest inne niż pozostałe", () => {
    expect(isValidRegistrationParam(PROFILE_DESCRIPTION_TOOL.ref)).toBe(true);
    expect(FREE_TOOLS.map((tool) => tool.ref)).not.toContain(PROFILE_DESCRIPTION_TOOL.ref);
    expect(listedFreeTools(false)).toEqual(FREE_TOOLS);
    expect(listedFreeTools(true).at(-1)).toBe(PROFILE_DESCRIPTION_TOOL);
  });
});

describe("strona", () => {
  it("nagłówek, nota o danych w wariancie AI, ostrzeżenie pod polem i link rejestracji", () => {
    render(ProfileDescriptionPage() as ReactElement);
    expect(screen.getByRole("heading", { level: 1, name: "Opis profilu na Instagram" })).toBeInTheDocument();
    const note = screen.getByTestId("free-tool-privacy-note");
    expect(note).toHaveTextContent(FREE_TOOL_PRIVACY_TEXT.ai);
    expect(note).toHaveTextContent("model AI Google w Unii Europejskiej");
    expect(note).toHaveTextContent("Nie zapisujemy go.");
    expect(note).not.toHaveTextContent("nic nie wysyłamy");
    expect(screen.getByTestId("profile-ai-warning")).toHaveTextContent(AI_INPUT_WARNING);
    expect(screen.getByLabelText("Kilka słów o salonie (opcjonalnie)")).toHaveAttribute(
      "aria-describedby",
      screen.getByTestId("profile-ai-warning").id,
    );
    expect(screen.getByTestId("free-tool-signup-link")).toHaveAttribute("href", "/register?ref=narzedzie-opis-profilu");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("pole pułapka ukryte przed czytnikiem ekranu i klawiszem Tab", () => {
    render(ProfileDescriptionPage() as ReactElement);
    const trap = document.querySelector('input[name="website"]');
    expect(trap).not.toBeNull();
    expect(trap).toHaveAttribute("tabindex", "-1");
    expect(trap!.closest("[aria-hidden='true']")).not.toBeNull();
    expect(screen.queryByRole("textbox", { name: "Strona internetowa" })).toBeNull();
  });

  it("bez specjalności przycisk jest nieaktywny i nic nie idzie na serwer", async () => {
    const user = userEvent.setup();
    render(ProfileDescriptionPage() as ReactElement);
    const submit = screen.getByRole("button", { name: "Przygotuj propozycje" });
    expect(submit).toBeDisabled();
    await user.type(screen.getByLabelText("Specjalność salonu"), "a");
    expect(submit).toBeDisabled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("formularz", () => {
  it("wysyła dane z tokenem CSRF i pokazuje trzy propozycje z etykietą AI", async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { success: true, versions: VERSIONS }));
    const user = userEvent.setup();
    render(ProfileDescriptionPage() as ReactElement);
    expect(screen.queryByTestId("profile-ai-label")).toBeNull();

    await fillAndSubmit(user);

    expect(await screen.findByTestId("profile-ai-label")).toHaveTextContent(AI_RESULT_LABEL);
    const items = screen.getAllByTestId("profile-version");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Pierwsza propozycja ✨");
    expect(items[0]).toHaveTextContent("21/150 znaków");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe("/api/narzedzia/opis-profilu");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("x-csrf-token")).toBe("token-testowy");
    expect(JSON.parse(init.body)).toEqual({
      specialty: "barber",
      city: "Szczecin",
      details: "",
      tone: "na_luzie",
      website: "",
    });
  });

  it("kopiowanie wersji do schowka", async () => {
    fetchSpy.mockResolvedValue(jsonResponse(200, { success: true, versions: VERSIONS }));
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    render(ProfileDescriptionPage() as ReactElement);
    await fillAndSubmit(user);
    await user.click(await screen.findByRole("button", { name: "Kopiuj wersję 2" }));
    expect(writeText).toHaveBeenCalledWith("Druga propozycja");
    expect(await screen.findByRole("button", { name: "Skopiowano" })).toBeInTheDocument();
  });

  it.each([
    [429, "Z tego połączenia wykorzystano już 3 propozycje na dobę. Spróbuj ponownie później."],
    [503, "Generator jest chwilowo niedostępny. Spróbuj ponownie za kilka minut."],
    [400, "Sprawdź pola formularza: specjalność jest wymagana, a teksty nie mogą być za długie."],
  ])("odpowiedź %i: tekst błędu z serwera, bez etykiety wyniku", async (status, message) => {
    fetchSpy.mockResolvedValue(jsonResponse(status, { success: false, error: message }));
    const user = userEvent.setup();
    render(ProfileDescriptionPage() as ReactElement);
    await fillAndSubmit(user);
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByTestId("profile-ai-label")).toBeNull();
  });

  it("błąd sieci albo zła odpowiedź: tekst ogólny", async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    render(ProfileDescriptionPage() as ReactElement);
    await fillAndSubmit(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("Nie udało się przygotować propozycji");

    fetchSpy.mockResolvedValueOnce(jsonResponse(200, { success: true, versions: "nie lista" }));
    await user.click(screen.getByRole("button", { name: "Przygotuj propozycje" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nie udało się przygotować propozycji");
  });
});
