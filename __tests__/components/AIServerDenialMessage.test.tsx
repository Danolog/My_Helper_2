/**
 * Odmowy AI w interfejsie pokazują tekst serwera. Ten sam kod 403
 * `PLAN_UPGRADE_REQUIRED` oznacza dwie różne sytuacje: brak subskrypcji
 * (`AI_ACCESS_REQUIRED_MESSAGE`) albo funkcję spoza planu Basic
 * (`AI_PRO_ONLY_MESSAGE`); 429 `AI_LIMIT_REACHED` niesie tekst o limicie.
 * Własny tekst w kliencie byłby nieprawdziwy dla jednej z nich.
 *
 * Okna wizyty (podsumowanie AI) sprawdza visit-summary-availability.test.tsx.
 * Tu: generator banerów (render) oraz strażnik źródeł dla miejsc, których
 * render wymaga całej strony (opis usługi, odpowiedź na opinię).
 *
 * Mutacje kontrolne: powrót gałęzi `PLAN_UPGRADE_REQUIRED` z własnym tekstem
 * „…w Planie Pro” → czerwone testy banera i strażnika; powrót `data.error ||`
 * albo `data.error ??` (obiekt w `error` wywraca toast) → czerwony strażnik
 * `aiDenialMessage` i test „error obiektem”.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BannerGenerator } from "@/components/promotions/banner-generator";
import { AI_PRO_ONLY_MESSAGE, aiCallLimitReachedMessage } from "@/lib/ai/plan-ai-limits";

const mutationFetch = vi.fn();
vi.mock("@/lib/api-client", () => ({ mutationFetch: (...a: unknown[]) => mutationFetch(...a) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

beforeEach(() => {
  mutationFetch.mockReset();
  vi.mocked(toast.error).mockReset();
  vi.mocked(toast.success).mockReset();
});

async function generateBanner() {
  render(<BannerGenerator />);
  fireEvent.change(screen.getByLabelText(/Tytuł promocji/), { target: { value: "Jesienna promocja" } });
  fireEvent.click(screen.getByRole("button", { name: /^Generuj/ }));
  await waitFor(() => expect(mutationFetch).toHaveBeenCalledTimes(1));
}

describe("generator banerów — tekst serwera przy odmowie", () => {
  it("403 PLAN_UPGRADE_REQUIRED (Basic) → komunikat serwera o planie", async () => {
    mutationFetch.mockResolvedValue(
      jsonResponse(403, { code: "PLAN_UPGRADE_REQUIRED", error: AI_PRO_ONLY_MESSAGE }),
    );
    await generateBanner();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(AI_PRO_ONLY_MESSAGE));
  });

  it("429 AI_LIMIT_REACHED → komunikat serwera o limicie", async () => {
    const message = aiCallLimitReachedMessage(100);
    mutationFetch.mockResolvedValue(jsonResponse(429, { code: "AI_LIMIT_REACHED", error: message }));
    await generateBanner();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
  });

  it("odmowa bez tekstu serwera → ogólny komunikat", async () => {
    mutationFetch.mockResolvedValue(jsonResponse(403, { code: "PLAN_UPGRADE_REQUIRED" }));
    await generateBanner();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nie udało się wygenerować baneru"));
  });

  it.each([
    ["error obiektem", { code: "AI_DISABLED", error: { message: "x" } }],
    ["error pustym napisem", { code: "AI_DISABLED", error: "" }],
  ])("%s → ogólny komunikat (napis, nie obiekt)", async (_label, body) => {
    mutationFetch.mockResolvedValue(jsonResponse(403, body));
    await generateBanner();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Nie udało się wygenerować baneru"));
  });
});

/** Pliki z odmową AI w kliencie: żaden nie podmienia tekstu serwera własnym. */
const DENIAL_SITES = [
  "src/app/dashboard/services/[id]/_hooks/use-edit-service.ts",
  "src/app/dashboard/reviews/page.tsx",
  "src/components/promotions/banner-generator.tsx",
  "src/components/appointments/detail/appointment-notes.tsx",
  "src/components/appointments/complete-appointment-dialog.tsx",
  // Tanie funkcje Basic: pierwsze 429 po otwarciu AI_IN_PLAN trafi tutaj.
  "src/components/gallery/caption-dialog.tsx",
  "src/components/gallery/photo-enhance-dialog.tsx",
  "src/app/dashboard/content-generator/newsletters/_hooks/use-newsletter-generator.ts",
];

describe("strażnik: odmowa AI pokazuje tekst serwera", () => {
  it.each(DENIAL_SITES)("%s: bez własnego tekstu o planie Pro", (file) => {
    const text = readFileSync(join(process.cwd(), file), "utf8");
    // Flaga i: łapie też „w planie Pro”, formę używaną przez serwer.
    expect(text).not.toMatch(/Plan(ie|u)? Pro/i);
  });

  it.each(DENIAL_SITES)("%s: odmowa AI przez aiDenialMessage (kontrola typu error)", (file) => {
    const text = readFileSync(join(process.cwd(), file), "utf8");
    expect(text).toMatch(/import \{[^}]*\baiDenialMessage\b[^}]*\} from "@\/lib\/ai\/access-message"/);
    expect(text).toContain("aiDenialMessage(data, ");
  });

  it.each(DENIAL_SITES)("%s: gałąź PLAN_UPGRADE_REQUIRED (gdy jest) bierze tekst serwera", (file) => {
    const text = readFileSync(join(process.cwd(), file), "utf8");
    const branches = text.split('"PLAN_UPGRADE_REQUIRED"').slice(1);
    for (const branch of branches) {
      // Pierwsze wywołanie toast.error po sprawdzeniu kodu; brak wywołania =
      // błąd strażnika, a nie przypadkowy wycinek z indexOf = -1.
      const start = branch.indexOf("toast.error(");
      expect(start).toBeGreaterThan(-1);
      const call = branch.slice(start, branch.indexOf(");", start));
      expect(call).toContain("aiDenialMessage(data, ");
    }
  });
});
