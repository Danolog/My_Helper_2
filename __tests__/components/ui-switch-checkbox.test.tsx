/**
 * Prymitywy formularza po recenzji Mili (kreator K2):
 * - Checkbox: promień 4 px niezależny od --radius (N7) — rounded-sm przy
 *   --radius 1rem dawał kółko, mylone z polem opcji;
 * - Switch: wyłączony stoi na --field (kontrast ≥ 3:1 w theme-contrast),
 *   włączony na --primary; id na widocznym przycisku (etykieta przez htmlFor).
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";

afterEach(() => {
  cleanup();
});

describe("Checkbox", () => {
  it("N7: kwadrat ma promień 4 px, nie rounded-sm", () => {
    const { container } = render(<Checkbox aria-label="Akceptuję" />);
    const box = container.querySelector("input + div");
    expect(box).toHaveClass("rounded-[4px]");
    expect(box).not.toHaveClass("rounded-sm");
  });

  it("zaznaczenie woła onCheckedChange", async () => {
    const onCheckedChange = vi.fn();
    render(<Checkbox aria-label="Akceptuję" onCheckedChange={onCheckedChange} />);
    await userEvent.click(screen.getByRole("checkbox", { name: "Akceptuję" }));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});

describe("Switch", () => {
  it("wyłączony: ścieżka bg-field, nie bg-input", () => {
    render(
      <>
        <label htmlFor="works">Pracuję</label>
        <Switch checked={false} id="works" />
      </>
    );
    const sw = screen.getByRole("switch", { name: "Pracuję" });
    expect(sw).toHaveClass("bg-field");
    expect(sw).not.toHaveClass("bg-input");
    expect(sw).toHaveAttribute("id", "works");
    expect(sw).toHaveAttribute("aria-checked", "false");
  });

  it("włączony: bg-primary", () => {
    render(
      <>
        <label htmlFor="works">Pracuję</label>
        <Switch checked id="works" />
      </>
    );
    expect(screen.getByRole("switch", { name: "Pracuję" })).toHaveClass("bg-primary");
  });

  it("klik przełącza; wyłączony (disabled) nie", async () => {
    const onCheckedChange = vi.fn();
    const labelled = (disabled: boolean) => (
      <>
        <label htmlFor="works">Pracuję</label>
        <Switch checked={false} id="works" disabled={disabled} onCheckedChange={onCheckedChange} />
      </>
    );
    const { rerender } = render(labelled(false));
    await userEvent.click(screen.getByRole("switch", { name: "Pracuję" }));
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    onCheckedChange.mockClear();
    rerender(labelled(true));
    await userEvent.click(screen.getByRole("switch", { name: "Pracuję" }));
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
