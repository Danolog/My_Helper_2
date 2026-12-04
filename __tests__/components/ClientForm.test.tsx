import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ClientForm } from "@/app/dashboard/clients/_components/ClientForm";

/**
 * Notatka nie trafia do szkicu formularza, wiec uzytkownik musi o tym
 * wiedziec, zanim odswiezy strone z wpisana notatka.
 */

function renderClientForm(
  overrides: Partial<React.ComponentProps<typeof ClientForm>> = {},
) {
  return render(
    <ClientForm
      dialogOpen
      onOpenChange={vi.fn()}
      saving={false}
      formFirstName=""
      onFirstNameChange={vi.fn()}
      formLastName=""
      onLastNameChange={vi.fn()}
      formPhone=""
      onPhoneChange={vi.fn()}
      formEmail=""
      onEmailChange={vi.fn()}
      formNotes=""
      onNotesChange={vi.fn()}
      formErrors={{}}
      clearFieldError={vi.fn()}
      clientWasRecovered={false}
      onRestore={vi.fn()}
      onDismissRecovery={vi.fn()}
      onSave={vi.fn()}
      onCancel={vi.fn()}
      {...overrides}
    />,
  );
}

describe("ClientForm — notes draft hint", () => {
  it("tells the user that notes are not kept in the form draft", () => {
    renderClientForm();

    expect(
      screen.getByText("Notatki nie są zapisywane w szkicu formularza."),
    ).toBeInTheDocument();
  });

  it("links the hint to the notes field for screen readers", () => {
    renderClientForm();

    expect(screen.getByTestId("client-notes-input")).toHaveAttribute(
      "aria-describedby",
      screen.getByTestId("client-notes-draft-hint").id,
    );
  });
});

/**
 * „Zapisz i dodaj następną” (PR-0 przeprowadzki klientek): seria wpisów
 * z zeszytu bez zamykania dialogu. Formularz czyści hook; komponent
 * odpowiada za fokus na imieniu i za jedno wywołanie zapisu.
 */
describe("ClientForm — Zapisz i dodaj następną", () => {
  it("does not render the button when no save-and-next handler is given", () => {
    renderClientForm();

    expect(
      screen.queryByTestId("save-and-next-client-btn"),
    ).not.toBeInTheDocument();
  });

  it("renders a touch target of at least 44 px (min-h-11)", () => {
    renderClientForm({ onSaveAndNext: vi.fn(async () => true) });

    const button = screen.getByRole("button", { name: "Zapisz i dodaj następną" });
    expect(button).toHaveClass("min-h-11");
  });

  it("saves and moves focus back to the first name field on success", async () => {
    const onSaveAndNext = vi.fn(async () => true);
    const onSave = vi.fn();
    renderClientForm({ onSaveAndNext, onSave });

    fireEvent.click(screen.getByTestId("save-and-next-client-btn"));

    await waitFor(() =>
      expect(screen.getByTestId("client-first-name-input")).toHaveFocus(),
    );
    expect(onSaveAndNext).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps focus where it was when the save fails", async () => {
    const onSaveAndNext = vi.fn(async () => false);
    renderClientForm({ onSaveAndNext });
    const button = screen.getByTestId("save-and-next-client-btn");
    button.focus();

    fireEvent.click(button);

    await waitFor(() => expect(button).not.toBeDisabled());
    expect(onSaveAndNext).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("client-first-name-input")).not.toHaveFocus();
  });

  it("calls save only once on a double click while the save is pending", async () => {
    let resolveSave: (saved: boolean) => void = () => {};
    const onSaveAndNext = vi.fn(
      () => new Promise<boolean>((resolve) => { resolveSave = resolve; }),
    );
    renderClientForm({ onSaveAndNext });
    const button = screen.getByTestId("save-and-next-client-btn");

    fireEvent.click(button);
    fireEvent.click(button);

    expect(onSaveAndNext).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    expect(screen.getByTestId("save-client-btn")).toBeDisabled();

    await act(async () => resolveSave(true));
    expect(button).not.toBeDisabled();
  });

  it("disables the button while the parent is saving", () => {
    const onSaveAndNext = vi.fn(async () => true);
    renderClientForm({ onSaveAndNext, saving: true });

    const button = screen.getByTestId("save-and-next-client-btn");
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onSaveAndNext).not.toHaveBeenCalled();
  });
});
