import { test, expect, type Page } from '../fixtures';
import { BASIC_OWNER_STORAGE_STATE } from '../global-setup';

// ---------------------------------------------------------------------------
// Zakup planu z panelu przez salon bez subskrypcji (sesja właściciela salonu Basic z seeda).
//
// Stan „brak subskrypcji” podstawiony w odpowiedzi /api/subscriptions/current
// (subscription: null): panel pokazuje „Brak aktywnej subskrypcji” z blokiem
// zakupu (PanelPurchase) zamiast odnośnika na /pricing. Kwota brutto stoi nad
// polem zgody, zgoda odblokowuje przycisk, a przycisk wysyła żądanie checkout
// z planem w sprzedaży i wersją regulaminu. Trasa checkout jest atrapą (route
// intercept): bez Stripe i bez zapisu w bazie. Brak wiersza subskrypcji po
// stronie trasy sprawdza test jednostkowy trasy
// (__tests__/api/subscriptions-checkout.test.ts).
//
// Zakup planu jest otwarty (isPlanPurchaseOpen() = true, stała w kodzie): test
// nie jest pomijany. Zdanie kontaktowe zamkniętego zakupu
// (data-testid no-subscription-purchase-closed) nie może się pojawić.
// ---------------------------------------------------------------------------

// Sesja właściciela salonu na planie Basic z jedną osobą przyjmującą: zakup Basic
// jest dla niego dostępny. Salon testowy (Pro) ma trzy osoby, a przy włączonych
// planach karta zakupu blokuje Basic powyżej limitu osób i wybiera Pro.
test.use({ storageState: BASIC_OWNER_STORAGE_STATE });

const CONSENT = /Akceptuję regulamin w wersji/;
const CHECKOUT_REDIRECT = '/dashboard/subscription?checkout=atrapa';

/** Odpowiedź bieżącej subskrypcji bez wiersza subskrypcji. */
async function stubNoSubscription(page: Page) {
  await page.route('**/api/subscriptions/current', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({
      response,
      json: {
        ...json,
        subscription: null,
        plan: null,
        scheduledPlan: null,
        purchaseBlockedUntil: null,
      },
    });
  });
}

test.describe('Zakup planu z panelu bez subskrypcji', () => {
  test('brak subskrypcji: kwota nad zgodą, zgoda odblokowuje zakup, checkout z planem w sprzedaży (atrapa), bez /pricing', { tag: '@full' }, async ({ page }) => {
    await stubNoSubscription(page);
    const checkoutBodies: unknown[] = [];
    await page.route('**/api/subscriptions/checkout', async (route) => {
      checkoutBodies.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, json: { success: true, url: CHECKOUT_REDIRECT } });
    });

    await page.goto('/dashboard/subscription', { waitUntil: 'domcontentloaded' });
    await expect(page.getByText('Brak aktywnej subskrypcji')).toBeVisible({ timeout: 15000 });

    const purchase = page.getByTestId('panel-purchase');
    await expect(purchase).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('no-subscription-purchase-closed')).toHaveCount(0);

    // Panel nie prowadzi na cennik (pętla /pricing → panel).
    await expect(page.locator('main a[href^="/pricing"]')).toHaveCount(0);

    // Kwota brutto nad polem zgody, bez zdania o przepadających dniach okresu próbnego.
    const price = purchase.getByTestId('plan-price-gross');
    await expect(price).toBeVisible();
    await expect(price).toContainText('brutto');
    const consent = page.getByRole('checkbox', { name: CONSENT });
    const priceBox = await price.boundingBox();
    const consentBox = await consent.boundingBox();
    expect(priceBox && consentBox && priceBox.y < consentBox.y).toBe(true);
    await expect(purchase.getByTestId('checkout-trial-forfeit')).toHaveCount(0);

    const buyButton = purchase.getByRole('button', { name: /Wykup subskrypcję/ });
    await expect(buyButton).toBeDisabled();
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
