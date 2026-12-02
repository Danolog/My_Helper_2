/**
 * Wyszukiwanie w palecie poleceń z ogonkami i bez.
 *
 * Etykiety i słowa kluczowe palety mają polskie znaki, a filtr cmdk porównuje
 * tylko po zmianie wielkości liter. Zapytanie bez ogonków („uslugi”, „zuzycie”)
 * musi nadal trafiać — dlatego wartość pozycji ma też kopię bez ogonków.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CommandPalette, commandSearchValue } from "@/components/dashboard/command-palette";

const aiSearch = vi.hoisted(() => ({
  state: { results: [], isSearching: false, description: "", error: null as string | null },
  useAISearch: vi.fn(),
}));
vi.mock("@/hooks/use-ai-search", () => ({
  useAISearch: (...args: unknown[]) => {
    aiSearch.useAISearch(...args);
    return aiSearch.state;
  },
}));

const subscription = vi.hoisted(() => ({
  state: { loading: false, error: null as string | null, aiAvailable: true, aiTier: "cheap" as string },
}));
vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => subscription.state,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard",
}));

describe("commandSearchValue", () => {
  it("dokleja kopię bez ogonków, gdy etykieta lub słowa je mają", () => {
    expect(commandSearchValue({ label: "Koszty AI", keywords: ["zużycie"] })).toBe("Koszty AI zużycie Koszty AI zuzycie");
    expect(commandSearchValue({ label: "Łączenie usług" })).toBe("Łączenie usług Laczenie uslug");
  });

  it("bez polskich znaków zostawia tekst bez zmian", () => {
    expect(commandSearchValue({ label: "Kalendarz" })).toBe("Kalendarz");
    expect(commandSearchValue({ label: "Koszty AI", keywords: ["monitoring", "koszt"] })).toBe(
      "Koszty AI monitoring koszt",
    );
    expect(commandSearchValue({ label: "Pulpit", keywords: [] })).toBe("Pulpit");
  });

  it("zdejmuje wszystkie polskie znaki, także ł i wielkie litery", () => {
    expect(commandSearchValue({ label: "ąćęłńóśźż ĄĆĘŁŃÓŚŹŻ" })).toBe("ąćęłńóśźż ĄĆĘŁŃÓŚŹŻ acelnoszz ACELNOSZZ");
  });
});

describe("CommandPalette — wyszukiwanie", () => {
  beforeAll(() => {
    // cmdk i Radix Dialog potrzebują tych API, których happy-dom nie ma.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  });

  function search(query: string) {
    render(<CommandPalette />);
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
    const field = screen.getByPlaceholderText("Szukaj stron, raportów, ustawień...");
    act(() => {
      fireEvent.change(field, { target: { value: query } });
    });
  }

  it.each(["uslugi", "usługi", "USLUGI"])("„%s” znajduje stronę „Usługi”", (query) => {
    search(query);
    expect(screen.getByRole("option", { name: "Usługi" })).toBeInTheDocument();
  });

  it.each(["zuzycie", "zużycie", "koszt"])("„%s” znajduje „Zużycie AI”", (query) => {
    search(query);
    expect(screen.getByRole("option", { name: "Zużycie AI" })).toBeInTheDocument();
  });

  it("paleta nie ma już etykiety „Koszty AI”", () => {
    search("koszt");
    expect(screen.queryByRole("option", { name: "Koszty AI" })).not.toBeInTheDocument();
  });

  it.each([
    ["zespol", "Pracownicy"],
    ["platnosci", "Wyniki"],
    ["platnosc", "Subskrypcja"],
  ])("słowo kluczowe z „ł”/„ó” bez ogonków „%s” znajduje „%s”", (query, label) => {
    search(query);
    expect(screen.getByRole("option", { name: label })).toBeInTheDocument();
  });

  it("zapytanie bez dopasowania pokazuje pusty stan", () => {
    search("qqqxyz");
    expect(screen.queryByRole("option", { name: "Usługi" })).not.toBeInTheDocument();
    expect(screen.getByText("Nie znaleziono wyników.")).toBeInTheDocument();
  });

  describe("odmowa wyszukiwania AI", () => {
    afterEach(() => {
      aiSearch.state = { results: [], isSearching: false, description: "", error: null };
      aiSearch.useAISearch.mockClear();
      subscription.state = { loading: false, error: null, aiAvailable: true, aiTier: "cheap" };
    });

    it.each(["cheap", "full"])("aiTier %s: wyszukiwanie AI włączone", (aiTier) => {
      subscription.state = { ...subscription.state, aiTier };
      search("qqqxyz zzz www vvv");

      expect(aiSearch.useAISearch).toHaveBeenLastCalledWith("qqqxyz zzz www vvv", { enabled: true });
    });

    it("aiTier none (AI wyłączone): wyszukiwanie AI wyłączone, bez alertu, zwykły pusty stan", () => {
      subscription.state = { ...subscription.state, aiAvailable: false, aiTier: "none" };
      search("qqqxyz zzz www vvv");

      expect(aiSearch.useAISearch).toHaveBeenLastCalledWith("qqqxyz zzz www vvv", { enabled: false });
      expect(aiSearch.useAISearch).not.toHaveBeenCalledWith(expect.anything(), { enabled: true });
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByText("Nie znaleziono wyników.")).toBeInTheDocument();
    });

    it("pokazuje tekst serwera zamiast „Nie znaleziono wyników.”", () => {
      const message = "Wykorzystano 100 wywołań AI w tym miesiącu. Limit odnowi się 1. dnia miesiąca.";
      aiSearch.state = { ...aiSearch.state, error: message };
      search("qqqxyz zzz www vvv");

      expect(screen.getByRole("alert")).toHaveTextContent(message);
      expect(screen.queryByText("Nie znaleziono wyników.")).not.toBeInTheDocument();
    });

    it("bez odmowy: brak komunikatu", () => {
      search("qqqxyz");
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
  });
});
