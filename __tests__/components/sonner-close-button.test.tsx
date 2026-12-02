/**
 * Toast bez auto-zamknięcia (duration: Infinity) musi mieć krzyżyk — bez niego
 * salon nie zamknie okienka „Wizyta odwołana” (zgłoszenie z telefonu).
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/sonner";

vi.mock("next-themes", () => ({ useTheme: () => ({ theme: "light" }) }));

const SRC_DIR = join(process.cwd(), "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("toast bez auto-zamknięcia ma krzyżyk", () => {
  afterEach(() => {
    act(() => {
      toast.dismiss();
    });
  });

  it("krzyżyk ma polską etykietę i zamyka toast z duration: Infinity", async () => {
    render(<Toaster />);
    act(() => {
      toast.warning("Wizyta odwołana", { description: "Zadzwoń do klienta.", duration: Infinity, closeButton: true });
    });

    expect(await screen.findByText("Wizyta odwołana")).toBeTruthy();
    const close = screen.getByRole("button", { name: "Zamknij powiadomienie" });
    fireEvent.click(close);

    // Sonner usuwa toast po animacji wyjścia.
    await vi.waitFor(() => expect(screen.queryByText("Wizyta odwołana")).toBeNull(), { timeout: 2000 });
  });

  it("każdy plik z duration: Infinity w src ustawia też closeButton", () => {
    const offenders = sourceFiles(SRC_DIR).filter((path) => {
      const text = readFileSync(path, "utf8");
      return /duration:\s*Infinity/.test(text) && !/closeButton/.test(text);
    });
    expect(offenders).toEqual([]);
  });
});
