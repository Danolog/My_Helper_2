import { test, expect } from '../fixtures';

// „Ogłoś okienko” w panelu (właściciel z storageState). Flaga
// SLOT_ANNOUNCEMENTS jest włączona w zadaniu smoke quality-gate.
// Ekran „Dziś” → wejście „Ogłoś okienko” → lista wolnych godzin. Grafiki nie
// pobieramy (udostępnianie systemowe nie działa w przeglądarce testowej);
// sprawdzamy podgląd i przyciski. Test tylko czyta.

test.describe('Panel: Ogłoś okienko', () => {
  test('wejście z ekranu Dziś i podgląd grafiki wolnej godziny', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    const cta = page.getByTestId('slot-announcement-cta');
    await expect(cta).toBeVisible({ timeout: 20000 });
    await cta.click();

    await expect(page).toHaveURL(/\/dashboard\/okienka$/);
    await expect(page.getByRole('heading', { name: 'Ogłoś okienko' })).toBeVisible({ timeout: 15000 });

    const slots = page.getByTestId('slot-announcement-slot');
    const empty = page.getByText('Brak wolnych terminów');
    await expect(slots.first().or(empty)).toBeVisible({ timeout: 15000 });
    test.skip(await empty.isVisible(), 'brak wolnych godzin w danych seeda');

    // Hydration: przycisk aktywny dopiero po odczycie adresu publicznego.
    await expect(slots.first()).toBeEnabled({ timeout: 15000 });
    await slots.first().click();
    const dialog = page.getByTestId('slot-announcement-dialog');
    await expect(dialog.getByRole('heading', { name: 'Grafika okienka' })).toBeVisible({ timeout: 15000 });
    await expect(dialog.getByTestId('slot-announcement-preview')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Pobierz PNG' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Kopiuj link' })).toBeVisible();
  });
});
