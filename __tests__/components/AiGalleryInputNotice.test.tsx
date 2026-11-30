/**
 * Galeria — informacja przy polach, które trafiają do Google (AI) przy
 * generowaniu podpisu zdjęcia.
 *
 * Opis, techniki i użyte produkty wpisane w oknie dodawania albo edycji
 * zdjęcia idą do modelu, gdy salon generuje podpis. Umowa powierzenia
 * zakazuje wpisywania tam informacji o zdrowiu klientów, więc napis musi stać
 * przy polach, a czytnik ekranu musi go odczytać razem z polem
 * (aria-describedby). Brzmienie jest tekstem prawnym, więc jedno źródło:
 * stałe z `@/lib/ai/staff-input-notice`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaptionDialog } from "@/components/gallery/caption-dialog";
import type { GalleryPhoto } from "@/components/gallery/gallery-types";
import { PhotoEditDialog } from "@/components/gallery/photo-edit-dialog";
import { PhotoUploadDialog } from "@/components/gallery/photo-upload-dialog";
import {
  AI_CAPTION_NOTICE,
  AI_GALLERY_INPUT_NOTICE,
} from "@/lib/ai/staff-input-notice";

vi.mock("next/image", () => ({
  default: ({ alt }: { alt: string }) => <span role="img" aria-label={alt} />,
}));

vi.mock("@/lib/api-client", () => ({
  mutationFetch: vi.fn(),
}));

afterEach(cleanup);

const PHOTO: GalleryPhoto = {
  id: "photo-1",
  salonId: "salon-1",
  employeeId: null,
  serviceId: null,
  beforePhotoUrl: null,
  afterPhotoUrl: "https://example.com/after.jpg",
  description: "Koloryzacja",
  productsUsed: "Farba",
  techniques: "Balayage",
  duration: 60,
  showProductsToClients: true,
  createdAt: "2026-11-30T10:00:00.000Z",
  employeeFirstName: null,
  employeeLastName: null,
  serviceName: null,
};

const GALLERY_FIELD_PLACEHOLDERS = [
  "Opis zabiegu, efektu...",
  "Uzyte techniki",
  "Produkty uzyte podczas zabiegu",
];

function expectFieldsDescribedByNotice() {
  const notice = screen.getByText(AI_GALLERY_INPUT_NOTICE);
  expect(notice.id).not.toBe("");
  for (const placeholder of GALLERY_FIELD_PLACEHOLDERS) {
    const field = screen.getByPlaceholderText(placeholder);
    expect(field.getAttribute("aria-describedby")).toBe(notice.id);
    expect(document.getElementById(notice.id)?.textContent).toBe(
      AI_GALLERY_INPUT_NOTICE,
    );
  }
}

describe("stałe napisów", () => {
  it("brzmią dosłownie jak w recenzji zgodności", () => {
    expect(AI_GALLERY_INPUT_NOTICE).toBe(
      "Te pola trafiają do Google (AI), gdy generujesz podpis zdjęcia. Nie wpisuj informacji o zdrowiu ani danych kontaktowych klientów.",
    );
    expect(AI_CAPTION_NOTICE).toBe(
      "Opis, techniki i produkty tego zdjęcia trafiają do Google (AI). Nie wpisuj w nich informacji o zdrowiu ani danych kontaktowych klientów.",
    );
  });
});

describe("PhotoUploadDialog", () => {
  it("pokazuje napis raz i wiąże go z trzema polami", () => {
    render(
      <PhotoUploadDialog
        open
        onOpenChange={() => {}}
        employees={[]}
        services={[]}
        salonId="salon-1"
        onUploadComplete={() => {}}
      />,
    );
    expect(screen.getAllByText(AI_GALLERY_INPUT_NOTICE)).toHaveLength(1);
    expectFieldsDescribedByNotice();
  });

  it("zamknięty dialog nie renderuje napisu", () => {
    render(
      <PhotoUploadDialog
        open={false}
        onOpenChange={() => {}}
        employees={[]}
        services={[]}
        salonId="salon-1"
        onUploadComplete={() => {}}
      />,
    );
    expect(screen.queryByText(AI_GALLERY_INPUT_NOTICE)).toBeNull();
  });

  it("pole czasu trwania nie jest opisane napisem (nie trafia do modelu)", () => {
    render(
      <PhotoUploadDialog
        open
        onOpenChange={() => {}}
        employees={[]}
        services={[]}
        salonId="salon-1"
        onUploadComplete={() => {}}
      />,
    );
    expect(
      screen.getByPlaceholderText("np. 60").getAttribute("aria-describedby"),
    ).toBeNull();
  });
});

describe("PhotoEditDialog", () => {
  it("pokazuje napis raz i wiąże go z trzema polami", () => {
    render(
      <PhotoEditDialog
        photo={PHOTO}
        employees={[]}
        services={[]}
        onClose={() => {}}
        onSave={() => {}}
      />,
    );
    expect(screen.getAllByText(AI_GALLERY_INPUT_NOTICE)).toHaveLength(1);
    expectFieldsDescribedByNotice();
  });

  it("bez zdjęcia dialog jest zamknięty i napisu nie ma", () => {
    render(
      <PhotoEditDialog
        photo={null}
        employees={[]}
        services={[]}
        onClose={() => {}}
        onSave={() => {}}
      />,
    );
    expect(screen.queryByText(AI_GALLERY_INPUT_NOTICE)).toBeNull();
  });
});

describe("CaptionDialog", () => {
  it("pokazuje napis nad przyciskiem generowania i wiąże go z przyciskiem", () => {
    render(<CaptionDialog photo={PHOTO} open onOpenChange={() => {}} />);
    const notice = screen.getByText(AI_CAPTION_NOTICE);
    const button = screen.getByRole("button", { name: /Generuj podpis/ });
    expect(notice.id).not.toBe("");
    expect(button.getAttribute("aria-describedby")).toBe(notice.id);
    // Napis stoi przed przyciskiem w kolejności dokumentu.
    expect(
      notice.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("bez zdjęcia nie pokazuje napisu", () => {
    render(<CaptionDialog photo={null} open onOpenChange={() => {}} />);
    expect(screen.queryByText(AI_CAPTION_NOTICE)).toBeNull();
  });
});

describe("strażnik jednego źródła napisu", () => {
  const files = [
    "src/components/gallery/photo-upload-dialog.tsx",
    "src/components/gallery/photo-edit-dialog.tsx",
    "src/components/gallery/caption-dialog.tsx",
  ];

  it.each(files)("%s nie trzyma własnej kopii napisu", (file) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    expect(source).not.toContain("trafiają do Google");
    expect(source).not.toContain("informacji o zdrowiu");
    expect(source).toContain('from "@/lib/ai/staff-input-notice"');
  });
});
