/**
 * Stała linia o danych wysyłanych do Google przy polach AI wpisywanych przez
 * personel: czat asystenta biznesowego, czat analizy trendów i wyszukiwanie AI
 * w palecie poleceń.
 *
 * - Linia jest widoczna przy każdym polu, niezależnie od stanu (pusta
 *   rozmowa, rozmowa w toku, ładowanie; w palecie: brak wyników AI, wyniki AI,
 *   szukanie w toku).
 * - Pole ma aria-describedby wskazujące na element z tą linią.
 * - Paleta chowa linię tylko, gdy serwer potwierdził brak dostępu do AI
 *   (`aiAvailable` false po udanym odczycie). Ładowanie albo błąd odczytu =
 *   linia zostaje.
 * - Napis ma jedno źródło: stałą `AI_STAFF_INPUT_NOTICE`; komponenty czatu
 *   nie trzymają własnej kopii.
 *
 * Tekst nadal idzie do modelu bez filtra — linia informuje, nie blokuje.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatTab } from "@/app/dashboard/ai-assistant/business/_components/chat-tab";
import { AskTab } from "@/app/dashboard/ai-assistant/trends/_components/ask-tab";
import {
  AI_STAFF_INPUT_NOTICE,
  CommandPalette,
} from "@/components/dashboard/command-palette";
import type { AISearchResultGroup } from "@/hooks/use-ai-search";

const aiSearchState = vi.hoisted(() => ({
  results: [] as AISearchResultGroup[],
  isSearching: false,
  description: "",
}));

vi.mock("@/hooks/use-ai-search", () => ({
  useAISearch: () => aiSearchState,
}));

const subscriptionState = vi.hoisted(() => ({
  loading: false,
  error: null as string | null,
  aiAvailable: true,
}));

vi.mock("@/hooks/use-subscription", () => ({
  useSubscription: () => subscriptionState,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/dashboard",
}));

const EXPECTED_NOTICE =
  "Treść trafia do Google (AI). Nie wpisuj informacji o zdrowiu ani danych kontaktowych klientów.";

/** Element, na który wskazuje aria-describedby pola (musi istnieć). */
function describedBy(field: HTMLElement): HTMLElement {
  const id = field.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  const target = document.getElementById(id as string);
  expect(target).not.toBeNull();
  return target as HTMLElement;
}

function chatProps(overrides: Partial<React.ComponentProps<typeof ChatTab>> = {}) {
  return {
    messages: [],
    input: "",
    setInput: vi.fn(),
    loading: false,
    sendMessage: vi.fn().mockResolvedValue(undefined),
    clearChat: vi.fn(),
    chatEndRef: { current: null },
    inputRef: { current: null },
    ...overrides,
  };
}

const SAMPLE_MESSAGES = [
  { id: "1", role: "user" as const, text: "Jak idzie sprzedaż?", timestamp: new Date() },
  { id: "2", role: "assistant" as const, text: "Dobrze.", timestamp: new Date() },
];

describe("AI_STAFF_INPUT_NOTICE", () => {
  it("ma dokładnie uzgodniony tekst", () => {
    expect(AI_STAFF_INPUT_NOTICE).toBe(EXPECTED_NOTICE);
  });

  it("komponenty czatu nie kopiują napisu, tylko importują stałą", () => {
    for (const file of [
      "src/app/dashboard/ai-assistant/business/_components/chat-tab.tsx",
      "src/app/dashboard/ai-assistant/trends/_components/ask-tab.tsx",
    ]) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(source).not.toContain("Treść trafia do Google");
      expect(source).toContain("AI_STAFF_INPUT_NOTICE");
    }
  });
});

describe("ChatTab (asystent biznesowy)", () => {
  it("pusta rozmowa: linia widoczna i powiązana z polem", () => {
    render(<ChatTab {...chatProps()} />);
    const field = screen.getByPlaceholderText("Zapytaj o wyniki salonu...");
    const notice = describedBy(field);
    expect(notice).toHaveTextContent(EXPECTED_NOTICE);
    expect(notice).toBeVisible();
  });

  it("rozmowa w toku i ładowanie: linia nadal widoczna, pole nadal opisane", () => {
    render(<ChatTab {...chatProps({ messages: SAMPLE_MESSAGES, loading: true })} />);
    const field = screen.getByPlaceholderText("Zapytaj o wyniki salonu...");
    expect(field).toBeDisabled();
    expect(describedBy(field)).toHaveTextContent(EXPECTED_NOTICE);
    expect(screen.getAllByText(EXPECTED_NOTICE)).toHaveLength(1);
  });
});

describe("AskTab (analiza trendów)", () => {
  function askProps(overrides: Partial<React.ComponentProps<typeof AskTab>> = {}) {
    const { clearChat: _clear, inputRef: _ref, ...rest } = chatProps();
    return { ...rest, ...overrides };
  }

  it("pusta rozmowa: linia widoczna i powiązana z polem", () => {
    render(<AskTab {...askProps()} />);
    const field = screen.getByPlaceholderText("Zapytaj o trendy...");
    const notice = describedBy(field);
    expect(notice).toHaveTextContent(EXPECTED_NOTICE);
    expect(notice).toBeVisible();
  });

  it("rozmowa w toku i ładowanie: linia nadal widoczna", () => {
    render(<AskTab {...askProps({ messages: SAMPLE_MESSAGES, loading: true })} />);
    const field = screen.getByPlaceholderText("Zapytaj o trendy...");
    expect(describedBy(field)).toHaveTextContent(EXPECTED_NOTICE);
    expect(screen.getAllByText(EXPECTED_NOTICE)).toHaveLength(1);
  });
});

describe("CommandPalette (wyszukiwanie AI)", () => {
  beforeAll(() => {
    // cmdk i Radix Dialog potrzebują tych API, których happy-dom nie ma.
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Element.prototype.scrollIntoView ??= function scrollIntoView() {};
  });

  beforeEach(() => {
    aiSearchState.results = [];
    aiSearchState.isSearching = false;
    aiSearchState.description = "";
    subscriptionState.loading = false;
    subscriptionState.error = null;
    subscriptionState.aiAvailable = true;
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  function openPalette() {
    render(<CommandPalette />);
    act(() => {
      fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    });
    return screen.getByPlaceholderText("Szukaj stron, raportow, ustawien...");
  }

  it("bez wyników AI (krótkie zapytanie albo AI niedostępne): linia widoczna i powiązana z polem", () => {
    const field = openPalette();
    const notice = describedBy(field);
    expect(notice).toHaveTextContent(EXPECTED_NOTICE);
    expect(notice).toBeVisible();
    expect(screen.queryByText(/Szukanie AI/)).not.toBeInTheDocument();
  });

  it("z wynikami AI: linia nadal widoczna", () => {
    aiSearchState.results = [
      {
        type: "clients",
        label: "Klienci",
        items: [{ id: "c1", title: "Anna", subtitle: "klientka", href: "/dashboard/clients/c1" }],
      },
    ];
    aiSearchState.description = "klienci z ostatniego miesiąca";
    const field = openPalette();
    expect(screen.getByText("Anna")).toBeInTheDocument();
    expect(describedBy(field)).toHaveTextContent(EXPECTED_NOTICE);
  });

  it("w trakcie szukania AI: linia nadal widoczna", () => {
    aiSearchState.isSearching = true;
    const field = openPalette();
    expect(screen.getByText("Szukanie AI...")).toBeInTheDocument();
    expect(describedBy(field)).toHaveTextContent(EXPECTED_NOTICE);
  });

  it("zamknięta paleta nie pokazuje linii", () => {
    render(<CommandPalette />);
    expect(screen.queryByText(EXPECTED_NOTICE)).not.toBeInTheDocument();
  });

  it("serwer potwierdził brak dostępu do AI: bez linii i bez aria-describedby", () => {
    subscriptionState.aiAvailable = false;
    const field = openPalette();
    expect(screen.queryByText(EXPECTED_NOTICE)).not.toBeInTheDocument();
    expect(field.getAttribute("aria-describedby")).toBeNull();
  });

  it("odczyt dostępu w toku: linia widoczna", () => {
    subscriptionState.loading = true;
    subscriptionState.aiAvailable = false;
    const field = openPalette();
    expect(describedBy(field)).toHaveTextContent(EXPECTED_NOTICE);
  });

  it("błąd odczytu dostępu: linia widoczna", () => {
    subscriptionState.error = "HTTP 500";
    subscriptionState.aiAvailable = false;
    const field = openPalette();
    expect(describedBy(field)).toHaveTextContent(EXPECTED_NOTICE);
  });
});
