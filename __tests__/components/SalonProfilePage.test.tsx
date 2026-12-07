import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SalonEmployees } from "@/app/(client)/salons/[id]/_components/SalonEmployees";
import { GALLERY_PREVIEW_LIMIT, SalonGallery } from "@/app/(client)/salons/[id]/_components/SalonGallery";
import { SalonHeader } from "@/app/(client)/salons/[id]/_components/SalonHeader";
import { SalonReviews } from "@/app/(client)/salons/[id]/_components/SalonReviews";
import { SalonServices } from "@/app/(client)/salons/[id]/_components/SalonServices";
import { SalonVisitPanel } from "@/app/(client)/salons/[id]/_components/SalonVisitPanel";
import {
  formatDuration,
  formatZl,
  getCategorizedServices,
  salonMonogram,
  servicePriceLabel,
} from "@/app/(client)/salons/[id]/_lib/salon-profile";
import type { EmployeeProfile, SalonDetail, ServiceItem } from "@/app/(client)/salons/[id]/_types";
import type { GalleryPhoto } from "@/app/(client)/salons/[id]/gallery/_hooks/use-gallery-data";
import { ONLINE_BOOKING_UNAVAILABLE_MESSAGE } from "@/lib/salon-read-only";

// Wizytówka salonu (zadanie 3.7): sekcje strony /salons/[id] wg makiety 3.1 A.

const SALON_ID = "00000000-0000-4000-8000-000000000001";

function makeService(overrides: Partial<ServiceItem> = {}): ServiceItem {
  return {
    id: "svc-1",
    name: "Strzyżenie damskie",
    basePrice: "120.00",
    baseDuration: 60,
    description: null,
    categoryId: "cat-wlosy",
    categoryName: "Włosy",
    variants: [],
    ...overrides,
  };
}

function makeEmployee(overrides: Partial<EmployeeProfile> = {}): EmployeeProfile {
  return {
    id: "emp-1",
    firstName: "Kasia",
    lastName: "Nowicka",
    role: "owner",
    photoUrl: null,
    color: null,
    specialties: [],
    averageRating: null,
    reviewCount: 0,
    galleryCount: 0,
    ...overrides,
  };
}

function makeSalon(overrides: Partial<SalonDetail> = {}): SalonDetail {
  return {
    id: SALON_ID,
    name: "Studio Urody Malwa",
    phone: "600 100 200",
    email: "kontakt@malwa.example",
    address: "ul. Szeroka 14, Toruń",
    industryType: "beauty_salon",
    services: [
      makeService(),
      makeService({ id: "svc-2", name: "Manicure hybrydowy", basePrice: "110", baseDuration: 75, categoryId: "cat-paznokcie", categoryName: "Paznokcie" }),
      makeService({ id: "svc-3", name: "Konsultacja", basePrice: "0", baseDuration: 15, categoryId: null, categoryName: null }),
    ],
    categories: [
      { id: "cat-paznokcie", name: "Paznokcie", sortOrder: 2 },
      { id: "cat-wlosy", name: "Włosy", sortOrder: 1 },
    ],
    employees: [makeEmployee()],
    averageRating: null,
    ...overrides,
  };
}

function makePhoto(id: string, overrides: Partial<GalleryPhoto> = {}): GalleryPhoto {
  return {
    id,
    salonId: SALON_ID,
    employeeId: null,
    serviceId: null,
    beforePhotoUrl: null,
    afterPhotoUrl: `https://images.unsplash.com/${id}.jpg`,
    description: `Zdjęcie ${id}`,
    productsUsed: null,
    techniques: null,
    duration: null,
    showProductsToClients: false,
    createdAt: "2026-11-01T10:00:00.000Z",
    employeeFirstName: null,
    employeeLastName: null,
    serviceName: null,
    ...overrides,
  };
}

describe("pomocnicze funkcje wizytówki", () => {
  it("formatZl: złote po polsku, przecinek dziesiętny", () => {
    expect(formatZl(120)).toBe("120 zł");
    expect(formatZl(99.5)).toBe("99,5 zł");
  });

  it("formatDuration: minuty i godziny", () => {
    expect(formatDuration(45)).toBe("45 min");
    expect(formatDuration(120)).toBe("2 h");
    expect(formatDuration(75)).toBe("1 h 15 min");
  });

  it("servicePriceLabel: cena stała albo „od” najniższej ceny wariantu", () => {
    expect(servicePriceLabel(makeService())).toBe("120 zł");
    expect(
      servicePriceLabel(
        makeService({
          basePrice: "260",
          variants: [
            { id: "v1", serviceId: "svc-1", name: "Długie", priceModifier: "60", durationModifier: 30 },
            { id: "v2", serviceId: "svc-1", name: "Krótkie", priceModifier: "-20", durationModifier: null },
          ],
        }),
      ),
    ).toBe("od 240 zł");
    // Wariant w tej samej cenie — bez „od”
    expect(
      servicePriceLabel(
        makeService({ variants: [{ id: "v1", serviceId: "svc-1", name: "Tak samo", priceModifier: null, durationModifier: 15 }] }),
      ),
    ).toBe("120 zł");
  });

  it("servicePriceLabel: nieczytelna cena → brak ceny zamiast „NaN zł”", () => {
    expect(servicePriceLabel(makeService({ basePrice: "" }))).toBeNull();
  });

  it("getCategorizedServices: kategorie wg sortOrder, bez kategorii na końcu", () => {
    const groups = getCategorizedServices(makeSalon());
    expect(groups.map((g) => g.categoryName)).toEqual(["Włosy", "Paznokcie", "Inne usługi"]);
  });

  it("getCategorizedServices: kategoria spoza listy salonu trafia do „Inne usługi”", () => {
    const salon = makeSalon({ services: [makeService({ categoryId: "obca" })], categories: [] });
    expect(getCategorizedServices(salon)).toEqual([
      { categoryId: null, categoryName: "Inne usługi", services: salon.services },
    ]);
  });

  it("salonMonogram: pierwsza litera, także z ogonkiem", () => {
    expect(salonMonogram("  łukasz barber")).toBe("Ł");
    expect(salonMonogram("")).toBe("?");
  });
});

describe("SalonHeader", () => {
  const noop = () => {};

  it("pokazuje nazwę jako nagłówek h1, branżę i adres", () => {
    render(<SalonHeader salon={makeSalon()} isFavorite={false} favoriteLoading={false} onToggleFavorite={noop} />);
    expect(screen.getByRole("heading", { level: 1, name: "Studio Urody Malwa" })).toBeInTheDocument();
    expect(screen.getByText("Salon kosmetyczny")).toBeInTheDocument();
    expect(screen.getByText("ul. Szeroka 14, Toruń")).toBeInTheDocument();
  });

  it("pokazuje ocenę z przecinkiem, gdy jest", () => {
    render(
      <SalonHeader salon={makeSalon({ averageRating: 4.8 })} isFavorite={false} favoriteLoading={false} onToggleFavorite={noop} />,
    );
    expect(screen.getByTestId("salon-rating")).toHaveTextContent("4,8");
  });

  it("bez oceny i bez adresu — bez pustych miejsc", () => {
    render(
      <SalonHeader
        salon={makeSalon({ averageRating: null, address: null, industryType: null })}
        isFavorite={false}
        favoriteLoading={false}
        onToggleFavorite={noop}
      />,
    );
    expect(screen.queryByTestId("salon-rating")).toBeNull();
    expect(screen.queryByText("ul. Szeroka 14, Toruń")).toBeNull();
    expect(screen.queryByTestId("salon-place")).toBeNull();
  });

  it("miasto i dzielnica przy adresie (migracja 0037)", () => {
    render(
      <SalonHeader
        salon={makeSalon({ address: "ul. Szeroka 14", city: "Toruń", district: "Starówka" })}
        isFavorite={false}
        favoriteLoading={false}
        onToggleFavorite={noop}
      />,
    );
    expect(screen.getByTestId("salon-place")).toHaveTextContent("ul. Szeroka 14 · Starówka, Toruń");
  });

  it("miasto już w adresie: bez powtórzenia nazwy miasta", () => {
    render(
      <SalonHeader salon={makeSalon({ city: "Toruń" })} isFavorite={false} favoriteLoading={false} onToggleFavorite={noop} />,
    );
    expect(screen.getByTestId("salon-place")).toHaveTextContent(/^ul\. Szeroka 14, Toruń$/);
  });

  it("salon bez adresu (bez lokalu), z miastem: samo miasto", () => {
    render(
      <SalonHeader
        salon={makeSalon({ address: null, city: "Toruń" })}
        isFavorite={false}
        favoriteLoading={false}
        onToggleFavorite={noop}
      />,
    );
    expect(screen.getByTestId("salon-place")).toHaveTextContent(/^Toruń$/);
  });
});

describe("SalonServices — cennik", () => {
  it("grupuje usługi wg kategorii i pokazuje ceny w zł", () => {
    render(<SalonServices salon={makeSalon()} salonId={SALON_ID} />);
    const section = screen.getByRole("region", { name: "Cennik" });
    const headings = within(section).getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual(["Włosy", "Paznokcie", "Inne usługi"]);
    expect(within(screen.getByTestId("service-svc-1")).getByText("120 zł")).toBeInTheDocument();
    expect(within(screen.getByTestId("service-svc-2")).getByText("1 h 15 min")).toBeInTheDocument();
  });

  it("nazwa usługi prowadzi do jej szczegółów", () => {
    render(<SalonServices salon={makeSalon()} salonId={SALON_ID} />);
    expect(screen.getByTestId("service-details-link-svc-1")).toHaveAttribute(
      "href",
      `/salons/${SALON_ID}/services/svc-1`,
    );
  });

  it("jedna kategoria — bez nagłówków kategorii", () => {
    render(<SalonServices salon={makeSalon({ services: [makeService()] })} salonId={SALON_ID} />);
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
  });

  it("salon bez usług — komunikat zamiast pustej listy", () => {
    render(<SalonServices salon={makeSalon({ services: [] })} salonId={SALON_ID} />);
    expect(screen.getByText("Salon nie dodał jeszcze usług.")).toBeInTheDocument();
  });
});

describe("SalonVisitPanel — „Twoja wizyta”", () => {
  it("ma kroki 1–3 i jeden link „Zarezerwuj wizytę” do rezerwacji", () => {
    render(<SalonVisitPanel salon={makeSalon()} />);
    const panel = screen.getByRole("complementary", { name: "Twoja wizyta" });
    const steps = within(panel).getAllByRole("listitem").map((li) => li.textContent);
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain("Wybierz usługę");
    expect(steps[1]).toContain("Wybierz termin");
    expect(steps[2]).toContain("Potwierdź");

    // Selektor testu E2E salon-short-link: getByRole('link', { name: /zarezerwuj wizytę/i })
    const links = screen.getAllByRole("link", { name: /zarezerwuj wizytę/i });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", `/salons/${SALON_ID}/book`);
  });

  it("źródło z adresu wizytówki (?zrodlo=instagram) przechodzi do linku rezerwacji", () => {
    window.history.replaceState(null, "", `/salons/${SALON_ID}?zrodlo=instagram`);
    try {
      render(<SalonVisitPanel salon={makeSalon()} />);
      expect(screen.getByRole("link", { name: /zarezerwuj wizytę/i })).toHaveAttribute(
        "href",
        `/salons/${SALON_ID}/book?zrodlo=instagram`,
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("źródło spoza listy w adresie — link rezerwacji bez parametru", () => {
    window.history.replaceState(null, "", `/salons/${SALON_ID}?zrodlo=spam&utm_source=x`);
    try {
      render(<SalonVisitPanel salon={makeSalon()} />);
      expect(screen.getByRole("link", { name: /zarezerwuj wizytę/i })).toHaveAttribute(
        "href",
        `/salons/${SALON_ID}/book`,
      );
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("pasek rezerwacji ma znacznik data-sticky-cta i znika na komputerze (md)", () => {
    render(<SalonVisitPanel salon={makeSalon()} />);
    // Reguła body:has([data-sticky-cta]) w globals.css zostawia na dole miejsce na pasek,
    // żeby nie zasłaniał stopki — znacznik musi być na elemencie z przyciskiem.
    const bar = screen.getByRole("link", { name: /zarezerwuj wizytę/i }).closest("[data-sticky-cta]");
    expect(bar).not.toBeNull();
    expect(bar).toHaveClass("fixed", "bottom-0", "md:static");
  });

  it("telefon jako link tel: bez spacji, e-mail jako mailto:", () => {
    render(<SalonVisitPanel salon={makeSalon({ phone: "+48 600 100 200" })} />);
    expect(screen.getByRole("link", { name: "+48 600 100 200" })).toHaveAttribute("href", "tel:+48600100200");
    expect(screen.getByRole("link", { name: "kontakt@malwa.example" })).toHaveAttribute(
      "href",
      "mailto:kontakt@malwa.example",
    );
  });

  it("rezerwacje online wstrzymane (salon tylko do odczytu, D2): komunikat zamiast przycisku, kontakt zostaje", () => {
    render(<SalonVisitPanel salon={makeSalon({ onlineBookingOpen: false })} />);
    expect(screen.queryByRole("link", { name: /zarezerwuj wizytę/i })).toBeNull();
    expect(screen.getByTestId("salon-booking-unavailable")).toHaveTextContent(ONLINE_BOOKING_UNAVAILABLE_MESSAGE);
    expect(screen.getByTestId("salon-contact")).toBeInTheDocument();
  });

  it("rezerwacje online wstrzymane: bez kroków 1–3, telefon salonu przy komunikacie (jeden raz)", () => {
    render(<SalonVisitPanel salon={makeSalon({ onlineBookingOpen: false, phone: "+48 600 100 200" })} />);
    const panel = screen.getByRole("complementary", { name: "Twoja wizyta" });
    expect(screen.queryByTestId("salon-visit-steps")).toBeNull();
    for (const step of ["Wybierz usługę", "Wybierz termin", "Potwierdź"]) {
      expect(within(panel).queryByText(step)).toBeNull();
    }

    const notice = screen.getByTestId("salon-booking-unavailable");
    expect(notice).toHaveAttribute("role", "status");
    expect(within(notice).getByRole("link", { name: "+48 600 100 200" })).toHaveAttribute("href", "tel:+48600100200");
    // Telefon nie powtarza się w danych kontaktowych pod komunikatem.
    expect(within(panel).getAllByRole("link", { name: "+48 600 100 200" })).toHaveLength(1);
    expect(within(screen.getByTestId("salon-contact")).queryByText("Telefon")).toBeNull();
  });

  it("rezerwacje online wstrzymane, salon bez telefonu: sam komunikat, bez wiersza telefonu", () => {
    render(<SalonVisitPanel salon={makeSalon({ onlineBookingOpen: false, phone: null })} />);
    expect(screen.getByTestId("salon-booking-unavailable")).toHaveTextContent(ONLINE_BOOKING_UNAVAILABLE_MESSAGE);
    expect(screen.queryByTestId("salon-booking-unavailable-phone")).toBeNull();
    expect(screen.queryByRole("link", { name: /zarezerwuj wizytę/i })).toBeNull();
  });

  it("salon bez publicznego e-maila (nowy salon): kontakt bez wiersza E-mail", () => {
    render(<SalonVisitPanel salon={makeSalon({ email: null })} />);
    const contactList = screen.getByTestId("salon-contact");
    expect(within(contactList).queryByText("E-mail")).toBeNull();
    expect(within(contactList).getByText("Telefon")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /@/ })).toBeNull();
  });

  it("onlineBookingOpen: true albo brak pola — przycisk rezerwacji bez komunikatu", () => {
    render(<SalonVisitPanel salon={makeSalon({ onlineBookingOpen: true })} />);
    expect(screen.getByRole("link", { name: /zarezerwuj wizytę/i })).toBeInTheDocument();
    expect(screen.queryByTestId("salon-booking-unavailable")).toBeNull();
  });

  it("bez danych kontaktowych — bez listy kontaktu, przycisk zostaje", () => {
    render(<SalonVisitPanel salon={makeSalon({ phone: null, email: null, address: null })} />);
    expect(screen.queryByTestId("salon-contact")).toBeNull();
    expect(screen.getByRole("link", { name: /zarezerwuj wizytę/i })).toBeInTheDocument();
  });
});

describe("SalonGallery", () => {
  it(`pokazuje najwyżej ${GALLERY_PREVIEW_LIMIT} zdjęcia i link do pełnej galerii`, () => {
    const photos = ["a", "b", "c", "d", "e"].map((id) => makePhoto(id));
    render(<SalonGallery salonId={SALON_ID} photos={photos} />);
    expect(screen.getAllByRole("img")).toHaveLength(GALLERY_PREVIEW_LIMIT);
    expect(screen.getByTestId("gallery-link")).toHaveAttribute("href", `/salons/${SALON_ID}/gallery`);
  });

  it("zdjęcie bez „po” pokazuje „przed”; bez obu — pomija", () => {
    const photos = [
      makePhoto("tylko-przed", { afterPhotoUrl: null, beforePhotoUrl: "https://images.unsplash.com/przed.jpg" }),
      makePhoto("puste", { afterPhotoUrl: null, beforePhotoUrl: null }),
    ];
    render(<SalonGallery salonId={SALON_ID} photos={photos} />);
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.getByRole("img")).toHaveAttribute("alt", "Zdjęcie tylko-przed");
  });

  it("bez zdjęć — komunikat, link do galerii zostaje", () => {
    render(<SalonGallery salonId={SALON_ID} photos={[]} />);
    expect(screen.getByText("Salon nie dodał jeszcze zdjęć.")).toBeInTheDocument();
    expect(screen.getByTestId("gallery-link")).toBeInTheDocument();
  });
});

describe("SalonEmployees", () => {
  it("pokazuje zespół z linkiem do profilu, inicjały bez zdjęcia", () => {
    render(<SalonEmployees employees={[makeEmployee({ specialties: ["Koloryzacja"] })]} salonId={SALON_ID} />);
    expect(screen.getByTestId("employee-card-emp-1")).toHaveAttribute("href", `/salons/${SALON_ID}/employees/emp-1`);
    expect(screen.getByTestId("employee-name-emp-1")).toHaveTextContent("Kasia Nowicka");
    expect(screen.getByText("Koloryzacja")).toBeInTheDocument();
    expect(screen.getByText("KN")).toBeInTheDocument();
  });

  it("bez specjalizacji pokazuje rolę po polsku", () => {
    render(<SalonEmployees employees={[makeEmployee()]} salonId={SALON_ID} />);
    expect(screen.getByText("Właściciel")).toBeInTheDocument();
  });

  it("pusty zespół — sekcja się nie pokazuje", () => {
    const { container } = render(<SalonEmployees employees={[]} salonId={SALON_ID} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("SalonReviews", () => {
  it("pokazuje średnią ocen z przecinkiem", () => {
    render(<SalonReviews averageRating={4.75} />);
    expect(screen.getByRole("region", { name: "Opinie" })).toHaveTextContent("4,8");
  });

  it.each([null, 0])("ocena %s (np. moduł opinii zamrożony) — sekcja się nie pokazuje", (rating) => {
    const { container } = render(<SalonReviews averageRating={rating} />);
    expect(container).toBeEmptyDOMElement();
  });
});
