/**
 * „Zdjęcie pracy” w szczegółach wizyty (A4a): karta ukryta przy fladze wyłączonej
 * (404) i przy wizycie niezakończonej; wgranie wymaga pliku i obu oświadczeń;
 * HEIC i plik ponad 10 MB odrzucone w przeglądarce; błąd serwera w toaście;
 * usuwanie tylko dla właściciela.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RoleProvider } from "@/components/dashboard/role-provider";

const m = vi.hoisted(() => ({
  mutationFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: m.toast }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...a: unknown[]) => m.mutationFetch(...a) }));

import { VISIT_PHOTO_TEXTS, VisitPhotoCard } from "@/components/appointments/detail/visit-photo-card";

const PHOTO = "22222222-2222-4222-8222-222222222222";
const listResponse = (photos: unknown[]) =>
  new Response(JSON.stringify({ success: true, data: { photos } }), { status: 200 });

function renderCard(opts: { status?: string; role?: "owner" | "receptionist" | "employee" } = {}) {
  return render(
    <RoleProvider role={opts.role ?? "owner"}>
      <VisitPhotoCard appointment={{ id: "appt-1", status: opts.status ?? "completed" }} />
    </RoleProvider>
  );
}

const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff])], "praca.jpg", { type: "image/jpeg" });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(listResponse([])));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("VisitPhotoCard", () => {
  it("flaga wyłączona (404) → karta niewidoczna", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 404 })));
    renderCard();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(screen.queryByTestId("visit-photo-card")).toBeNull();
  });

  it("wizyta niezakończona → bez zapytania i bez karty", () => {
    renderCard({ status: "confirmed" });
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByTestId("visit-photo-card")).toBeNull();
  });

  it("lista: miniatura przez trasę z uprawnieniami i status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(listResponse([{ id: PHOTO, status: "czeka_na_zgode", createdAt: "x" }])));
    renderCard();
    const img = await screen.findByAltText("Zdjęcie pracy 1");
    expect(img.getAttribute("src")).toBe(`/api/visit-photos/${PHOTO}`);
    expect(screen.getByText(VISIT_PHOTO_TEXTS.pending)).toBeTruthy();
    expect(screen.getByRole("button", { name: VISIT_PHOTO_TEXTS.remove })).toBeTruthy();
  });

  it("recepcja nie widzi przycisku usuwania", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(listResponse([{ id: PHOTO, status: "czeka_na_zgode", createdAt: "x" }])));
    renderCard({ role: "receptionist" });
    await screen.findByAltText("Zdjęcie pracy 1");
    expect(screen.queryByRole("button", { name: VISIT_PHOTO_TEXTS.remove })).toBeNull();
  });

  it("wgranie: przycisk aktywny dopiero z plikiem i oboma oświadczeniami; POST multipart", async () => {
    const user = userEvent.setup();
    m.mutationFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 201 }));
    renderCard();
    await user.click(await screen.findByTestId("visit-photo-add-btn"));

    const submit = screen.getByRole("button", { name: VISIT_PHOTO_TEXTS.submit }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    await user.upload(screen.getByLabelText(/Plik zdjęcia/), jpeg());
    await user.click(screen.getByLabelText(VISIT_PHOTO_TEXTS.basis));
    expect(submit.disabled).toBe(true);
    await user.click(screen.getByLabelText(VISIT_PHOTO_TEXTS.noHealth));
    expect(submit.disabled).toBe(false);

    await user.click(submit);
    await waitFor(() => expect(m.toast.success).toHaveBeenCalledWith(VISIT_PHOTO_TEXTS.added));
    const [url, init] = m.mutationFetch.mock.calls[0]!;
    expect(url).toBe("/api/appointments/appt-1/visit-photos");
    const body = (init as RequestInit).body as FormData;
    expect(body.get("basisConfirmed")).toBe("true");
    expect(body.get("noHealthData")).toBe("true");
    expect((body.get("file") as File).name).toBe("praca.jpg");
    // Lista odświeżona po dodaniu.
    expect((fetch as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("HEIC → komunikat w przeglądarce, bez wysyłki", async () => {
    const user = userEvent.setup({ applyAccept: false });
    renderCard();
    await user.click(await screen.findByTestId("visit-photo-add-btn"));
    await user.upload(screen.getByLabelText(/Plik zdjęcia/), new File([new Uint8Array([1])], "IMG_0001.HEIC", { type: "" }));
    expect((await screen.findByRole("alert")).textContent).toBe(VISIT_PHOTO_TEXTS.heic);
    expect(m.mutationFetch).not.toHaveBeenCalled();
  });

  it("plik ponad 10 MB → komunikat w przeglądarce", async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(await screen.findByTestId("visit-photo-add-btn"));
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "duze.jpg", { type: "image/jpeg" });
    await user.upload(screen.getByLabelText(/Plik zdjęcia/), big);
    expect((await screen.findByRole("alert")).textContent).toBe(VISIT_PHOTO_TEXTS.tooLarge);
  });

  it("błąd serwera → komunikat serwera w toaście", async () => {
    const user = userEvent.setup();
    m.mutationFetch.mockResolvedValue(new Response(JSON.stringify({ success: false, error: "Zły plik" }), { status: 400 }));
    renderCard();
    await user.click(await screen.findByTestId("visit-photo-add-btn"));
    await user.upload(screen.getByLabelText(/Plik zdjęcia/), jpeg());
    await user.click(screen.getByLabelText(VISIT_PHOTO_TEXTS.basis));
    await user.click(screen.getByLabelText(VISIT_PHOTO_TEXTS.noHealth));
    await user.click(screen.getByRole("button", { name: VISIT_PHOTO_TEXTS.submit }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith("Zły plik"));
  });

  it("usunięcie przez właściciela → DELETE i odświeżenie listy", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(listResponse([{ id: PHOTO, status: "czeka_na_zgode", createdAt: "x" }])));
    m.mutationFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    renderCard();
    await user.click(await screen.findByRole("button", { name: VISIT_PHOTO_TEXTS.remove }));
    await waitFor(() => expect(m.toast.success).toHaveBeenCalledWith(VISIT_PHOTO_TEXTS.deleted));
    expect(m.mutationFetch).toHaveBeenCalledWith(`/api/visit-photos/${PHOTO}`, { method: "DELETE" });
  });
});

describe("VisitPhotoCard — prośba o zgodę e-mailem (A5)", () => {
  it("zdjęcie czekające na zgodę → przycisk „Poproś o zgodę e-mailem” przy zdjęciu", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(listResponse([{ id: PHOTO, status: "czeka_na_zgode", createdAt: "x" }])));
    renderCard({ role: "employee" });
    await screen.findByAltText("Zdjęcie pracy 1");
    expect(screen.getByTestId("photo-consent-request")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Poproś o zgodę e-mailem/ })).toBeTruthy();
  });

  it("zdjęcie z decyzją (inny status) → bez przycisku prośby", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(listResponse([{ id: PHOTO, status: "gotowy", createdAt: "x" }])));
    renderCard();
    await screen.findByAltText("Zdjęcie pracy 1");
    expect(screen.queryByTestId("photo-consent-request")).toBeNull();
  });

  it("wysyłka z karty: POST na trasę linku zgody tego zdjęcia", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(listResponse([{ id: PHOTO, status: "czeka_na_zgode", createdAt: "x" }])));
    m.mutationFetch.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    renderCard();
    await screen.findByAltText("Zdjęcie pracy 1");
    await user.click(screen.getByRole("checkbox", { name: /adres/i }));
    await user.click(screen.getByRole("button", { name: /Poproś o zgodę e-mailem/ }));
    await waitFor(() =>
      expect(m.mutationFetch).toHaveBeenCalledWith(`/api/visit-photos/${PHOTO}/consent-link`, expect.objectContaining({ method: "POST" }))
    );
  });
});
