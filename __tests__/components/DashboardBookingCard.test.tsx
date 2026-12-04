import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DashboardBookingCard } from "@/components/dashboard/dashboard-booking-card";
import { ONLINE_BOOKING_UNAVAILABLE_MESSAGE } from "@/lib/salon-read-only";
import { salonShortUrl } from "@/lib/salon-slug";

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const FAKE_MODULE_COUNT = 21;

vi.mock("qrcode-generator", () => ({
  default: vi.fn(() => ({
    addData: vi.fn(),
    make: vi.fn(),
    getModuleCount: () => FAKE_MODULE_COUNT,
    isDark: (row: number, col: number) => (row + col) % 2 === 0,
  })),
}));

const SLUG = "salon-anna";

function stubClipboard(writeText: ReturnType<typeof vi.fn> | null) {
  Object.defineProperty(navigator, "clipboard", {
    value: writeText ? { writeText } : undefined,
    configurable: true,
  });
}

describe("DashboardBookingCard — kafelek „Twoja wizytówka”", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("pokazuje pełny link do wizytówki i link Otwórz w nowej karcie", async () => {
    render(<DashboardBookingCard salon={{ slug: SLUG }} />);

    const expected = salonShortUrl(window.location.origin, SLUG);
    expect(await screen.findByTestId("dashboard-booking-card-url")).toHaveValue(expected);
    const open = screen.getByRole("link", { name: /Otwórz/ });
    expect(open).toHaveAttribute("href", expected);
    expect(open).toHaveAttribute("target", "_blank");
    expect(open).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });

  it("Kopiuj zapisuje link w schowku i pokazuje „Skopiowano”", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    render(<DashboardBookingCard salon={{ slug: SLUG }} />);

    fireEvent.click(await screen.findByTestId("dashboard-booking-card-copy"));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Skopiowano"));
    expect(writeText).toHaveBeenCalledWith(salonShortUrl(window.location.origin, SLUG));
    expect(screen.getByTestId("dashboard-booking-card-copy")).toHaveTextContent("Skopiowano");
  });

  it("bez schowka zaznacza link i prosi o ręczne skopiowanie", async () => {
    stubClipboard(null);
    render(<DashboardBookingCard salon={{ slug: SLUG }} />);

    fireEvent.click(await screen.findByTestId("dashboard-booking-card-copy"));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("skopiuj go ręcznie")));
    expect(toast.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("dashboard-booking-card-url")).toHaveFocus();
  });

  it("renderuje kod QR z linkiem do wizytówki", async () => {
    render(<DashboardBookingCard salon={{ slug: SLUG }} />);

    const preview = await screen.findByTestId("booking-link-qr-preview");
    expect(preview).toHaveAttribute("aria-label", `Kod QR z linkiem ${salonShortUrl(window.location.origin, SLUG)}`);
  });

  it("Pobierz kod QR zapisuje plik PNG, a Pobierz SVG plik SVG", async () => {
    const downloads: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download);
    });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:qr-test");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
      fillStyle: "",
      fillRect: vi.fn(),
    })) as unknown as HTMLCanvasElement["getContext"]);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback: BlobCallback) => {
      callback(new Blob(["png"], { type: "image/png" }));
    });
    render(<DashboardBookingCard salon={{ slug: SLUG }} />);

    fireEvent.click(await screen.findByTestId("booking-link-qr-png"));
    await waitFor(() => expect(downloads).toEqual([`qr-${SLUG}.png`]));

    fireEvent.click(screen.getByTestId("booking-link-qr-svg"));
    expect(downloads).toEqual([`qr-${SLUG}.png`, `qr-${SLUG}.svg`]);
  });

  it("w trybie tylko do odczytu pokazuje link i informację, że salon nie przyjmuje rezerwacji online", async () => {
    render(<DashboardBookingCard salon={{ slug: SLUG }} readOnly />);

    expect(await screen.findByTestId("dashboard-booking-card-url")).toBeInTheDocument();
    expect(screen.getByTestId("dashboard-booking-card-read-only")).toHaveTextContent(ONLINE_BOOKING_UNAVAILABLE_MESSAGE);
  });

  it("bez trybu tylko do odczytu nie pokazuje tej informacji", async () => {
    render(<DashboardBookingCard salon={{ slug: SLUG }} />);

    await screen.findByTestId("dashboard-booking-card-url");
    expect(screen.queryByTestId("dashboard-booking-card-read-only")).not.toBeInTheDocument();
  });

  it("salon bez adresu: zamiast linku odsyła do ustawień", () => {
    render(<DashboardBookingCard salon={{ slug: null }} />);

    expect(screen.getByTestId("dashboard-booking-card-set-slug")).toHaveAttribute(
      "href",
      "/dashboard/settings/booking-link",
    );
    expect(screen.queryByTestId("dashboard-booking-card-url")).not.toBeInTheDocument();
  });

  it("bez salonu nie ma kafelka", () => {
    const { container } = render(<DashboardBookingCard salon={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});
