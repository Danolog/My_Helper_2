import { test, expect } from '../fixtures';

// Przyklejony pasek "Zarezerwuj wizytę" (telefon) nie moze zaslaniac stopki:
// po przewinieciu na sam dol ostatni link stopki ma byc klikalny.
// Dane: scripts/seed-test.ts — salon "Beauty Studio Demo". Test tylko czyta.

const SALON_ID = '00000000-0000-4000-8000-000000000001';

test.use({ viewport: { width: 390, height: 844 } });

test.describe('Portal: pasek rezerwacji a stopka (telefon)', () => {
  test('ostatni link stopki nie jest zasloniety przez pasek', { tag: '@full' }, async ({ page }) => {
    await page.goto(`/salons/${SALON_ID}`, { waitUntil: 'load' });

    // Hydration: dane salonu pobiera komponent klienta.
    const bar = page.locator('[data-sticky-cta]');
    await expect(bar).toBeVisible({ timeout: 15000 });
    await expect(page.getByText('Beauty Studio Demo', { exact: true }).first()).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    // Poczekaj, az przewijanie sie ustabilizuje (obrazy moga zmienic wysokosc strony).
    await expect
      .poll(async () => {
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        return page.evaluate(
          () => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1,
        );
      })
      .toBe(true);

    const lastFooterLink = page
      .locator('footer a:visible')
      .last();
    await expect(lastFooterLink).toBeVisible();

    const hit = await lastFooterLink.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return top === el || el.contains(top);
    });
    expect(hit, 'srodek ostatniego linku stopki jest zasloniety innym elementem').toBe(true);
  });
});
