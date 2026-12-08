import { test, expect, type Page } from '../fixtures';

// ---------------------------------------------------------------------------
// Zakup planu z trybu tylko do odczytu (sesja właściciela, salon seeda).
//
// Stan „tylko do odczytu” podstawiony w odpowiedzi /api/subscriptions/current
// (access.mode = read_only, okres próbny po terminie): baner panelu prowadzi do
// /dashboard/subscription. Na /pricing zalogowany salon widzi tylko „Kup w panelu” (bez zakupu
// i bez żądania checkout); w panelu zgoda na regulamin odblokowuje przycisk
// zakupu, a przycisk wysyła żądanie checkout z wersją regulaminu. Trasa checkout
// jest atrapą (route intercept): bez Stripe i bez zapisu w bazie. To, że trasa
// nie odmawia salonowi w trybie tylko do odczytu, sprawdza test jednostkowy
// trasy (__tests__/api/subscriptions-checkout.test.ts).
//
// Przy zamkniętym zakupie planu (cennik bez pola zgody, notka o braku opłat)
// test jest pomijany: nie ma czego kliknąć.
// ---------------------------------------------------------------------------

const READ_ONLY_PURCHASE = /Wykup subskrypcję, aby wrócić do pełnego dostępu\./;
const CONSENT = /Akceptuję regulamin w wersji/;
const CHECKOUT_REDIRECT = '/dashboard/subscription?checkout=atrapa';

/** Odpowiedź bieżącej subskrypcji z dostępem tylko do odczytu (okres próbny po terminie). */
async function stubReadOnlyAccess(page: Page) {
  await page.route('**/api/subscriptions/current', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({
      response,
      json: {
        ...json,
        access: { state: 'expired', mode: 'read_only', planSlug: null, until: null },
      },
    });
  });
}

test.describe('Zakup planu z trybu tylko do odczytu', () => {
  test('baner tylko do odczytu → panel; /pricing tylko „Kup w panelu” bez checkout; zgoda i zakup w panelu (atrapa)', { tag: '@full' }, async ({ page }) => {
    await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    const billingNote = page.getByTestId('plan-billing-note');
    await expect(billingNote).toBeVisible({ timeout: 15000 });
    test.skip(
      (await billingNote.textContent())?.trim() !== 'Płatność kartą co miesiąc.',
      'Zakup planu zamknięty (isPlanPurchaseOpen() = false): cennik bez pola zgody i przycisku zakupu.',
    );

    await stubReadOnlyAccess(page);
    const checkoutBodies: unknown[] = [];
    await page.route('**/api/subscriptions/checkout', async (route) => {
      checkoutBodies.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, json: { success: true, url: CHECKOUT_REDIRECT } });
    });

    // Baner trybu tylko do odczytu: tekst o zakupie i odnośnik do panelu subskrypcji.
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    const banner = page.getByTestId('dashboard-read-only-banner');
    await expect(banner).toBeVisible({ timeout: 15000 });
    await expect(banner).toContainText(READ_ONLY_PURCHASE);
    const bannerLink = banner.getByRole('link', { name: /Wykup teraz/ });
    await expect(bannerLink).toHaveAttribute('href', '/dashboard/subscription');
    await expect(async () => {
      await bannerLink.click({ timeout: 2000 });
      await expect(page).toHaveURL(/\/dashboard\/subscription$/, { timeout: 2000 });
    }).toPass({ timeout: 15000 });

    // Cennik (zalogowany): tylko odnośnik do panelu, bez zakupu i bez żądania checkout.
    await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    const panelLinks = page.getByRole('link', { name: /Kup w panelu/ });
    await expect(panelLinks.first()).toBeVisible({ timeout: 15000 });
    await expect(panelLinks.first()).toHaveAttribute('href', '/dashboard/subscription');
    await expect(page.getByRole('checkbox', { name: CONSENT })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Wykup subskrypcję/ })).toHaveCount(0);
    expect(checkoutBodies).toHaveLength(0);

    // Zakup i zgoda w panelu: bez zgody przycisk nieaktywny, po zaznaczeniu wysyła checkout.
    await expect(async () => {
      await panelLinks.first().click({ timeout: 2000 });
      await expect(page).toHaveURL(/\/dashboard\/subscription$/, { timeout: 2000 });
    }).toPass({ timeout: 15000 });
    const buyButton = page.getByTestId('trial-notice').getByRole('button', { name: /Wykup subskrypcję/ });
    await expect(buyButton).toBeDisabled({ timeout: 15000 });
    const consent = page.getByRole('checkbox', { name: CONSENT });
    // Klik ponawiany do zaznaczenia: przed hydratacją pole nie ma obsługi.
    await expect(async () => {
      if (!(await consent.isChecked())) await consent.click({ timeout: 2000 });
      await expect(consent).toBeChecked({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
    await expect(buyButton).toBeEnabled();

    await buyButton.click();
    await expect(page).toHaveURL(/\/dashboard\/subscription\?checkout=atrapa$/, { timeout: 15000 });
    expect(checkoutBodies).toHaveLength(1);
    expect(checkoutBodies[0]).toEqual({ planSlug: 'basic', acceptedTermsVersion: expect.any(String) });
    expect((checkoutBodies[0] as { acceptedTermsVersion: string }).acceptedTermsVersion).not.toBe('');
  });
});
