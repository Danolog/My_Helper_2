/**
 * Zadanie 3.6: listy panelu (klienci, usługi, produkty) jako tabele na komputerze
 * i karty na telefonie. Sprawdza, że id testów E2E, linki i akcje działają w obu
 * układach, a nagłówki tabeli produktów sortują przez istniejący `sortBy`.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, afterEach } from "vitest";
import { ClientList } from "@/app/dashboard/clients/_components/ClientList";
import { parseProductSort, ProductList } from "@/app/dashboard/products/_components/product-list";
import { ServicesTab } from "@/app/dashboard/services/_components/services-tab";
import { MD_UP_QUERY } from "@/hooks/use-media-query";
import type { Client } from "@/app/dashboard/clients/_types";
import type { Product } from "@/app/dashboard/products/_types";
import type { Service, ServiceCategory, ServiceGroup } from "@/app/dashboard/services/_types";

const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
}));

const originalMatchMedia = window.matchMedia;

function mockViewport(phone: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === MD_UP_QUERY ? !phone : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  window.matchMedia = originalMatchMedia;
  push.mockReset();
});

const CLIENT: Client = {
  id: "c1",
  salonId: "s1",
  firstName: "Anna",
  lastName: "Kowalska",
  phone: "500100200",
  email: "anna@example.com",
  notes: null,
  preferences: null,
  allergies: "lateks, orzechy",
  favoriteEmployeeId: null,
  createdAt: "2026-01-10T10:00:00.000Z",
  updatedAt: "2026-01-10T10:00:00.000Z",
  lastVisit: null,
};

function renderClients(clients: Client[]) {
  return render(
    <ClientList
      clients={clients}
      filteredClients={clients}
      loading={false}
      fetchError={null}
      hasActiveFilters={false}
      searchQuery=""
      onRetry={vi.fn()}
      onAddClient={vi.fn()}
      onClearFilters={vi.fn()}
    />,
  );
}

describe("ClientList", () => {
  it("komputer: tabela, wiersz z id karty, nazwisko jako link do profilu", () => {
    mockViewport(false);
    renderClients([CLIENT]);

    const table = screen.getByRole("table", { name: "Lista klientów" });
    const row = within(table).getByTestId("client-card-c1");
    expect(row.tagName).toBe("TR");
    expect(within(row).getByTestId("client-link-c1")).toHaveAttribute("href", "/dashboard/clients/c1");
    expect(within(row).getByTestId("client-name-c1")).toHaveTextContent("Anna Kowalska");
    expect(within(row).getByTestId("client-allergy-icon-c1")).toBeInTheDocument();
    expect(within(row).getByTestId("client-allergies-c1")).toHaveTextContent("lateks");
    expect(within(row).getByTestId("client-created-c1")).toBeInTheDocument();
    // Brak wizyty — pusta komórka zamiast id
    expect(within(row).queryByTestId("client-last-visit-c1")).toBeNull();
    expect(screen.getByTestId("clients-count-text")).toHaveTextContent("Liczba klientów: 1");
  });

  it("komputer: „Dodano” dopiero od lg, nazwisko przypięte, e-mail łamany po słowach", () => {
    mockViewport(false);
    renderClients([CLIENT]);

    const addedHeader = screen.getByRole("columnheader", { name: "Dodano" });
    expect(addedHeader).toHaveClass("hidden", "lg:table-cell");
    expect(screen.getByTestId("client-created-c1").closest("td")).toHaveClass("hidden", "lg:table-cell");
    // Alergie zostają zawsze — informacja istotna dla bezpieczeństwa klienta
    expect(screen.getByRole("columnheader", { name: "Alergie" })).not.toHaveClass("hidden");

    expect(screen.getByRole("columnheader", { name: "Klient" })).toHaveClass("sticky", "left-0");
    expect(screen.getByTestId("client-link-c1").closest("td")).toHaveClass("sticky", "left-0", "bg-card");

    const email = screen.getByText("anna@example.com");
    expect(email).toHaveClass("break-words");
    expect(email).not.toHaveClass("break-all");
  });

  it("telefon: karta będąca linkiem, bez tabeli", () => {
    mockViewport(true);
    renderClients([CLIENT]);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByTestId("client-link-c1")).toHaveAttribute("href", "/dashboard/clients/c1");
    expect(screen.getByTestId("client-card-c1")).toHaveTextContent("Klient");
  });

  it("pusta lista bez filtrów: dotychczasowy pusty stan", () => {
    mockViewport(false);
    renderClients([]);
    expect(screen.getByText("Brak klientów")).toBeInTheDocument();
    expect(screen.getByTestId("empty-state-add-client-btn")).toBeInTheDocument();
  });
});

const SERVICE: Service = {
  id: "sv1",
  salonId: "s1",
  categoryId: null,
  name: "Strzyżenie damskie",
  description: "Mycie i modelowanie",
  basePrice: "120",
  baseDuration: 90,
  isActive: true,
  createdAt: "2026-01-10T10:00:00.000Z",
  updatedAt: "2026-01-10T10:00:00.000Z",
  category: null,
};

function renderServices(onDeleteService = vi.fn()) {
  render(
    <ServicesTab
      services={[SERVICE]}
      categories={[]}
      groupedServices={[]}
      loading={false}
      fetchError={null}
      onRetry={vi.fn()}
      onOpenAddDialog={vi.fn()}
      onAssignCategory={vi.fn()}
      onDeleteService={onDeleteService}
    />,
  );
  return onDeleteService;
}

describe("ServicesTab", () => {
  it("komputer: wiersz usługi z nazwą-linkiem, ceną, czasem i akcjami", async () => {
    mockViewport(false);
    const onDelete = renderServices();

    const row = screen.getByTestId("service-card-sv1");
    expect(row.tagName).toBe("TR");
    expect(row).toHaveTextContent("Strzyżenie damskie");
    expect(within(row).getByRole("link", { name: "Strzyżenie damskie" })).toHaveAttribute(
      "href",
      "/dashboard/services/sv1",
    );
    expect(row).toHaveTextContent("120.00 zł");
    expect(row).toHaveTextContent("1h 30min");
    expect(within(row).getByTestId("assign-category-sv1")).toBeInTheDocument();

    await userEvent.click(within(row).getByTestId("delete-service-sv1"));
    expect(onDelete).toHaveBeenCalledWith(SERVICE);
    // Usuwanie nie przenosi do szczegółów usługi
    expect(push).not.toHaveBeenCalled();
  });

  it("telefon: dotychczasowa karta usługi otwiera szczegóły", async () => {
    mockViewport(true);
    renderServices();
    expect(screen.queryByRole("table")).toBeNull();
    await userEvent.click(screen.getByText("Strzyżenie damskie"));
    expect(push).toHaveBeenCalledWith("/dashboard/services/sv1");
  });

  it("komputer: „Status” dopiero od lg, nazwa usługi przypięta", () => {
    mockViewport(false);
    renderServices();
    expect(screen.getByRole("columnheader", { name: "Status" })).toHaveClass("hidden", "lg:table-cell");
    expect(screen.getByRole("columnheader", { name: "Kategoria" })).not.toHaveClass("hidden");
    expect(screen.getByRole("columnheader", { name: "Usługa" })).toHaveClass("sticky");
  });

  it("widok pogrupowany: „Kategoria” dopiero od lg (dubluje nagłówek grupy)", () => {
    mockViewport(false);
    const category: ServiceCategory = {
      id: "cat1",
      salonId: "s1",
      name: "Fryzjer",
      sortOrder: 0,
      createdAt: "2026-01-10T10:00:00.000Z",
    };
    const groups: ServiceGroup[] = [{ category, services: [SERVICE] }];
    render(
      <ServicesTab
        services={[SERVICE]}
        categories={[category]}
        groupedServices={groups}
        loading={false}
        fetchError={null}
        onRetry={vi.fn()}
        onOpenAddDialog={vi.fn()}
        onAssignCategory={vi.fn()}
        onDeleteService={vi.fn()}
      />,
    );
    expect(screen.getByRole("columnheader", { name: "Kategoria" })).toHaveClass("hidden", "lg:table-cell");
    expect(screen.getByRole("columnheader", { name: "Status" })).toHaveClass("hidden", "lg:table-cell");
  });
});

describe("ServicesTab: usługa, której nikt nie wykonuje", () => {
  const WARNING = "Tej usługi nikt nie wykonuje — klientki nie mogą jej zarezerwować";
  const ASSIGN_HREF = "/dashboard/services/sv1#przypisani-pracownicy";

  function renderWith(service: Service) {
    render(
      <ServicesTab
        services={[service]}
        categories={[]}
        groupedServices={[]}
        loading={false}
        fetchError={null}
        onRetry={vi.fn()}
        onOpenAddDialog={vi.fn()}
        onAssignCategory={vi.fn()}
        onDeleteService={vi.fn()}
      />,
    );
  }

  it("komputer: ostrzeżenie w wierszu z linkiem do przypisania pracowników", () => {
    mockViewport(false);
    renderWith({ ...SERVICE, assignedEmployeeCount: 0 });

    const row = screen.getByTestId("service-card-sv1");
    const warning = within(row).getByTestId("unassigned-service-warning-sv1");
    expect(warning).toHaveTextContent(WARNING);
    expect(within(warning).getByRole("link", { name: "Przypisz pracownika" })).toHaveAttribute(
      "href",
      ASSIGN_HREF,
    );
  });

  it("telefon: ostrzeżenie na karcie, link nie uruchamia nawigacji karty", async () => {
    mockViewport(true);
    renderWith({ ...SERVICE, assignedEmployeeCount: 0 });

    const link = within(screen.getByTestId("unassigned-service-warning-sv1")).getByRole("link", {
      name: "Przypisz pracownika",
    });
    expect(link).toHaveAttribute("href", ASSIGN_HREF);
    await userEvent.click(link);
    expect(push).not.toHaveBeenCalled();
  });

  it.each([
    ["usługa z przypisanym pracownikiem", { assignedEmployeeCount: 1 }],
    ["nieaktywna usługa bez pracowników", { assignedEmployeeCount: 0, isActive: false }],
    ["brak licznika w odpowiedzi", {}],
  ])("bez ostrzeżenia: %s", (_label, overrides) => {
    mockViewport(false);
    renderWith({ ...SERVICE, ...overrides });
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});

const PRODUCT: Product = {
  id: "p1",
  salonId: "s1",
  name: "Farba blond",
  category: "Farby",
  quantity: "2",
  minQuantity: "5",
  unit: "szt.",
  pricePerUnit: "45.99",
  createdAt: "2026-01-10T10:00:00.000Z",
  updatedAt: "2026-01-10T10:00:00.000Z",
};

describe("ProductList", () => {
  it("komputer: wiersz produktu z id E2E, linkiem do historii i akcjami", async () => {
    mockViewport(false);
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(<ProductList filteredProducts={[PRODUCT]} totalCount={1} onEdit={onEdit} onDelete={onDelete} />);

    expect(screen.getByTestId("products-grid")).toHaveAttribute("data-layout", "table");
    const row = screen.getByTestId("product-card-p1");
    expect(within(row).getByTestId("product-name")).toHaveAttribute("href", "/dashboard/products/p1");
    expect(within(row).getByTestId("product-quantity")).toHaveTextContent("2 szt.");
    expect(within(row).getByLabelText("Niski stan")).toBeInTheDocument();
    expect(within(row).getByTestId("usage-history-p1")).toHaveAttribute("href", "/dashboard/products/p1");
    expect(row).toHaveTextContent("45.99 zł");

    await userEvent.click(within(row).getByTestId("edit-product-p1"));
    expect(onEdit).toHaveBeenCalledWith(PRODUCT);
    await userEvent.click(within(row).getByTestId("delete-product-p1"));
    expect(onDelete).toHaveBeenCalledWith(PRODUCT);
  });

  it("komputer: niski stan w tokenie warning, bez surowej palety orange-*", () => {
    mockViewport(false);
    const okProduct: Product = { ...PRODUCT, id: "p2", name: "Szampon", quantity: "10" };
    render(
      <ProductList filteredProducts={[PRODUCT, okProduct]} totalCount={2} onEdit={vi.fn()} onDelete={vi.fn()} />,
    );

    const lowRow = screen.getByTestId("product-card-p1");
    expect(lowRow).toHaveClass("bg-warning/10");
    expect(within(lowRow).getByTestId("product-quantity")).toHaveClass("text-warning");
    // Przypięta komórka nazwy ma ten sam odcień co wiersz
    expect(within(lowRow).getByTestId("product-name").closest("td")).toHaveClass("sticky", "from-warning/10");
    expect(screen.getByTestId("product-card-p2")).not.toHaveClass("bg-warning/10");
    expect(screen.getByTestId("products-grid").outerHTML).not.toMatch(/orange-/);

    const minHeader = screen.getByRole("columnheader", { name: "Min. stan" });
    expect(minHeader).toHaveClass("hidden", "lg:table-cell");
  });

  it("telefon: karta z niskim stanem w tokenie warning, bez orange-*", () => {
    mockViewport(true);
    render(<ProductList filteredProducts={[PRODUCT]} totalCount={1} onEdit={vi.fn()} onDelete={vi.fn()} />);
    const card = screen.getByTestId("product-card-p1");
    expect(within(card).getByTestId("product-quantity")).toHaveClass("text-warning");
    expect(card.outerHTML).not.toMatch(/orange-/);
  });

  it("nagłówek tabeli zmienia istniejące sortowanie (sortBy)", async () => {
    mockViewport(false);
    const onSortChange = vi.fn();
    render(
      <ProductList
        filteredProducts={[PRODUCT]}
        totalCount={1}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        sortBy="name-asc"
        onSortChange={onSortChange}
      />,
    );

    const nameHeader = screen.getByRole("columnheader", { name: /Produkt/ });
    expect(nameHeader).toHaveAttribute("aria-sort", "ascending");
    await userEvent.click(within(nameHeader).getByRole("button"));
    expect(onSortChange).toHaveBeenLastCalledWith("name-desc");

    await userEvent.click(within(screen.getByRole("columnheader", { name: /Stan$/ })).getByRole("button"));
    expect(onSortChange).toHaveBeenLastCalledWith("quantity-asc");
  });

  it("telefon: karty produktów w siatce", () => {
    mockViewport(true);
    render(<ProductList filteredProducts={[PRODUCT]} totalCount={1} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByTestId("products-grid")).toHaveAttribute("data-layout", "cards");
    expect(screen.getByTestId("product-card-p1")).toBeInTheDocument();
  });

  it("pusta lista: komunikat zależny od liczby wszystkich produktów", () => {
    mockViewport(false);
    const { rerender } = render(<ProductList filteredProducts={[]} totalCount={0} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByText("Brak produktów")).toBeInTheDocument();
    rerender(<ProductList filteredProducts={[]} totalCount={3} onEdit={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.getByText("Brak wyników")).toBeInTheDocument();
  });
});

describe("parseProductSort", () => {
  it("rozbija wartość sortBy na kolumnę i kierunek", () => {
    expect(parseProductSort("price-desc")).toEqual({ key: "price", direction: "desc" });
    expect(parseProductSort("category-asc")).toEqual({ key: "category", direction: "asc" });
  });

  it("nieznana wartość nie zaznacza żadnej kolumny", () => {
    expect(parseProductSort("")).toBeUndefined();
    expect(parseProductSort("color-asc")).toBeUndefined();
    expect(parseProductSort("name-up")).toBeUndefined();
  });
});
