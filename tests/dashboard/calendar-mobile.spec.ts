import { test, expect } from '../fixtures';

// ---------------------------------------------------------------------------
// Kalendarz na telefonie (390 × 844, poniżej md): widok dnia pokazuje jedną
// kolumnę pracownika, wybieraną zakładkami. Tylko odczyt — bez zapisu do bazy.
// Seed (scripts/seed-test.ts) ma co najmniej dwóch pracowników salonu.
// ---------------------------------------------------------------------------

test.describe('Kalendarz — telefon', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('zakładka drugiego pracownika pokazuje jego kolumnę', { tag: '@full' }, async ({ page }) => {
    await page.goto('/dashboard/calendar');
    await page.waitForLoadState('domcontentloaded');

    // Zakładki pojawiają się po hydracji i pobraniu pracowników.
    const tablist = page.getByRole('tablist', { name: 'Pracownik' });
    await expect(tablist).toBeVisible({ timeout: 30000 });
    const tabs = tablist.getByRole('tab');
    expect(await tabs.count(), 'co najmniej dwóch pracowników w seedzie').toBeGreaterThanOrEqual(2);

    const firstId = await tabs.nth(0).getAttribute('data-employee-id');
    const second = tabs.nth(1);
    const secondId = await second.getAttribute('data-employee-id');
    expect(firstId).toBeTruthy();
    expect(secondId).toBeTruthy();

    // Przełącznik dzień/tydzień jest ukryty na telefonie
    await expect(page.getByRole('button', { name: 'Tydzień' })).toBeHidden();

    await second.click();

    await expect(second).toHaveAttribute('aria-selected', 'true');
    const panel = page.getByRole('tabpanel');
    await expect(panel.locator(`[data-time][data-employee-id="${secondId}"]`).first()).toBeVisible();
    await expect(panel.locator(`[data-time][data-employee-id="${firstId}"]`)).toHaveCount(0);
  });
});
