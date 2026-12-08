/**
 * Kolejka „Gotowe do publikacji” (A5) na stronie galerii:
 * - odpowiedź inna niż 200 (flaga, rola) → kolejka niewidoczna; pusta lista → tekst;
 * - zdjęcie ze zgodą na social: opis z szablonu do edycji, „Kopiuj opis” do schowka,
 *   „Pobierz zdjęcie” przez trasę z uprawnieniami (?download=1), „Napisz z AI” z visitPhotoId,
 *   „Oznacz jako opublikowane” z opisem i źródłem (szablon albo ai);
 * - zgoda tylko na galerię: bez opisu i akcji social; „Dodaj do galerii salonu”, potem
 *   odświeżenie kolejki i galerii; zdjęcie już w galerii → bez przycisku;
 * - błąd trasy → tekst błędu z trasy w toaście.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  mutationFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));
vi.mock("sonner", () => ({ toast: m.toast }));
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...a: unknown[]) => m.mutationFetch(...a) }));

import {
  PUBLICATION_QUEUE_TEXTS as T,
  PublicationQueue,
  type PublicationQueueItemView,
} from "@/components/visit-photos/publication-queue";

const PHOTO = "22222222-2222-4222-8222-222222222222";
const TEMPLATE = "Efekt usługi „Manicure” w salonie Studio. Chcesz taki sam? Umów wizytę — zapraszamy!";

const item = (extra: Partial<PublicationQueueItemView> = {}): PublicationQueueItemView => ({
  id: PHOTO,
  createdAt: "2026-12-01T10:00:00.000Z",
  serviceName: "Manicure",
  social: true,
  gallery: true,
  inGallery: false,
  caption: null,
  captionSource: null,
  sharedAt: null,
  templateCaption: TEMPLATE,
  ...extra,
});
const queueResponse = (items: PublicationQueueItemView[]) =>
  new Response(JSON.stringify({ success: true, data: { items } }), { status: 200 });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

const writeText = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  writeText.mockResolvedValue(undefined);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(queueResponse([item()])));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PublicationQueue", () => {
  it.each([403, 404, 500])("odpowiedź %i → kolejka niewidoczna", async (status) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status })));
    render(<PublicationQueue />);
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/visit-photos/queue", expect.anything()));
    expect(screen.queryByTestId("publication-queue")).toBeNull();
  });

  it("pusta kolejka → tekst bez pozycji", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(queueResponse([])));
    render(<PublicationQueue />);
    expect(await screen.findByText(T.empty)).toBeTruthy();
    expect(screen.queryByTestId("publication-queue-item")).toBeNull();
  });

  it("pozycja: miniatura przez trasę z uprawnieniami, opis z szablonu, pobranie jako załącznik", async () => {
    render(<PublicationQueue />);
    const img = await screen.findByAltText("Manicure");
    expect(img.getAttribute("src")).toBe(`/api/visit-photos/${PHOTO}`);
    expect((screen.getByLabelText(T.captionLabel) as HTMLTextAreaElement).value).toBe(TEMPLATE);
    const download = screen.getByRole("link", { name: T.download });
    expect(download.getAttribute("href")).toBe(`/api/visit-photos/${PHOTO}?download=1`);
    expect(download.hasAttribute("download")).toBe(true);
  });

  it("„Kopiuj opis” → schowek z bieżącym tekstem (także po edycji)", async () => {
    const user = userEvent.setup();
    // userEvent podmienia schowek przy setup(): atrapa po nim.
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<PublicationQueue />);
    const textarea = (await screen.findByLabelText(T.captionLabel)) as HTMLTextAreaElement;
    await user.clear(textarea);
    await user.type(textarea, "Mój opis");
    await user.click(screen.getByRole("button", { name: T.copy }));
    await waitFor(() => expect(m.toast.success).toHaveBeenCalledWith(T.copied));
    expect(writeText).toHaveBeenCalledWith("Mój opis");
  });

  it("schowek niedostępny → toast z prośbą o ręczne skopiowanie", async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    writeText.mockRejectedValue(new Error("denied"));
    render(<PublicationQueue />);
    await user.click(await screen.findByRole("button", { name: T.copy }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith(T.copyFailed));
  });

  it("„Napisz z AI” → trasa opisu z visitPhotoId; tekst w polu; zapis publikacji ze źródłem ai", async () => {
    const user = userEvent.setup();
    m.mutationFetch
      .mockResolvedValueOnce(json({ success: true, caption: "Opis z AI #paznokcie" }))
      .mockResolvedValueOnce(json({ success: true, data: { id: PHOTO } }));
    render(<PublicationQueue />);
    await user.click(await screen.findByRole("button", { name: T.ai }));
    await waitFor(() =>
      expect((screen.getByLabelText(T.captionLabel) as HTMLTextAreaElement).value).toBe("Opis z AI #paznokcie")
    );
    const [aiUrl, aiInit] = m.mutationFetch.mock.calls[0]!;
    expect(aiUrl).toBe("/api/ai/content/photo-caption");
    expect(JSON.parse((aiInit as RequestInit).body as string)).toEqual({ visitPhotoId: PHOTO, platform: "instagram" });

    await user.click(screen.getByRole("button", { name: T.markPublished }));
    await waitFor(() => expect(m.toast.success).toHaveBeenCalledWith(T.markedPublished));
    const [url, init] = m.mutationFetch.mock.calls[1]!;
    expect(url).toBe(`/api/visit-photos/${PHOTO}/published`);
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ caption: "Opis z AI #paznokcie", captionSource: "ai" });
  });

  it("błąd AI (np. limit planu) → tekst z trasy, opis bez zmian", async () => {
    const user = userEvent.setup();
    m.mutationFetch.mockResolvedValueOnce(json({ error: "Limit AI w tym miesiącu wyczerpany." }, 429));
    render(<PublicationQueue />);
    await user.click(await screen.findByRole("button", { name: T.ai }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith("Limit AI w tym miesiącu wyczerpany."));
    expect((screen.getByLabelText(T.captionLabel) as HTMLTextAreaElement).value).toBe(TEMPLATE);
  });

  it("„Oznacz jako opublikowane” z szablonu → źródło szablon; odświeżenie kolejki", async () => {
    const user = userEvent.setup();
    m.mutationFetch.mockResolvedValue(json({ success: true }));
    render(<PublicationQueue />);
    await user.click(await screen.findByRole("button", { name: T.markPublished }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse((m.mutationFetch.mock.calls[0]![1] as RequestInit).body as string)).toEqual({
      caption: TEMPLATE,
      captionSource: "szablon",
    });
  });

  it("błąd zapisu publikacji (brak zgody) → tekst z trasy", async () => {
    const user = userEvent.setup();
    m.mutationFetch.mockResolvedValue(json({ success: false, error: "Brak aktywnej zgody." }, 409));
    render(<PublicationQueue />);
    await user.click(await screen.findByRole("button", { name: T.markPublished }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith("Brak aktywnej zgody."));
  });

  it("pusty opis → przyciski kopiowania i publikacji nieaktywne", async () => {
    const user = userEvent.setup();
    render(<PublicationQueue />);
    await user.clear(await screen.findByLabelText(T.captionLabel));
    expect((screen.getByRole("button", { name: T.copy }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: T.markPublished }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("zapisany opis i data publikacji z kolejki", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(queueResponse([item({ caption: "Zapisany", captionSource: "ai", sharedAt: "2026-12-05T10:00:00.000Z" })]))
    );
    render(<PublicationQueue />);
    expect(((await screen.findByLabelText(T.captionLabel)) as HTMLTextAreaElement).value).toBe("Zapisany");
    expect(screen.getByText(new RegExp(T.publishedOn))).toBeTruthy();
  });

  it("„Dodaj do galerii salonu” → POST, odświeżenie kolejki i galerii", async () => {
    const user = userEvent.setup();
    const onGalleryChanged = vi.fn();
    m.mutationFetch.mockResolvedValue(json({ success: true }, 201));
    render(<PublicationQueue onGalleryChanged={onGalleryChanged} />);
    await user.click(await screen.findByRole("button", { name: T.addToGallery }));
    await waitFor(() => expect(onGalleryChanged).toHaveBeenCalledTimes(1));
    expect(m.mutationFetch).toHaveBeenCalledWith(`/api/visit-photos/${PHOTO}/gallery`, { method: "POST" });
    expect(m.toast.success).toHaveBeenCalledWith(T.addedToGallery);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("błąd dodania do galerii → tekst z trasy, bez odświeżenia galerii", async () => {
    const user = userEvent.setup();
    const onGalleryChanged = vi.fn();
    m.mutationFetch.mockResolvedValue(json({ success: false, error: "To zdjęcie jest już w galerii salonu." }, 409));
    render(<PublicationQueue onGalleryChanged={onGalleryChanged} />);
    await user.click(await screen.findByRole("button", { name: T.addToGallery }));
    await waitFor(() => expect(m.toast.error).toHaveBeenCalledWith("To zdjęcie jest już w galerii salonu."));
    expect(onGalleryChanged).not.toHaveBeenCalled();
  });

  it("zgoda tylko na galerię → bez opisu i akcji social, z dodaniem do galerii", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(queueResponse([item({ social: false })])));
    render(<PublicationQueue />);
    expect(await screen.findByText(T.galleryOnly)).toBeTruthy();
    expect(screen.queryByLabelText(T.captionLabel)).toBeNull();
    expect(screen.queryByRole("button", { name: T.markPublished })).toBeNull();
    expect(screen.queryByRole("link", { name: T.download })).toBeNull();
    expect(screen.getByRole("button", { name: T.addToGallery })).toBeTruthy();
  });

  it("zdjęcie już w galerii albo bez zgody na galerię → bez przycisku dodania", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(queueResponse([item({ inGallery: true }), item({ id: "33333333-3333-4333-8333-333333333333", gallery: false })]))
    );
    render(<PublicationQueue />);
    expect(await screen.findByText(T.inGallery)).toBeTruthy();
    expect(screen.queryByRole("button", { name: T.addToGallery })).toBeNull();
  });
});
