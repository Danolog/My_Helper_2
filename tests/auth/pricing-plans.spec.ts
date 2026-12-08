import { featuresFor } from '../../src/lib/plan-features';
import { test, expect } from '../fixtures';

// ---------------------------------------------------------------------------
// Cennik i rejestracja (dwa plany w cenniku: Basic i Pro; okres próbny na Basic)
//
// Strony publiczne bez sesji: cennik /pricing i sekcja cennika strony głównej
// (dawny adres /dla-salonow przekierowuje na /). Karty biorą nazwę i cenę
// z /api/subscription-plans, a pełne listy funkcji (z wierszami AI)
// z featuresFor(), niezależnie od stanu AI_IN_PLAN w środowisku testu.
// Zdanie o braku opłat: PURCHASE_CLOSED_NO_CHARGE_TEXT (src/lib/features.ts).
// Rejestracja nie ma wyboru planu: link i przycisk tylko na karcie Basic,
// karta Pro ma dopisek „Do wyboru po okresie próbnym.”.
// ---------------------------------------------------------------------------

const PLAN_SLUGS = ['basic', 'pro'] as const;
const AFTER_TRIAL = 'Do wyboru po okresie próbnym.';
const NO_CHARGE = /Nie pobieramy żadnych opłat\./;
// Cennik: cena netto z gwiazdką i przypis o VAT na dole. Kwota brutto jest
// dopiero w oknie zakupu w panelu (pole zgody), nie na cenniku.
const PRICE = /^\d+(,\d{2})? zł\* \/ miesiąc$/;
const FOOTNOTE = '* Ceny netto. Do ceny doliczamy 23% VAT.';
const HEADING = /^Dwa plany\./;
test.describe('Cennik i rejestracja bez wyboru planu', () => {
  test('/pricing: dwie karty Basic i Pro z ceną netto z gwiazdką i przypisem o VAT, pełnymi listami i zdaniem o braku opłat', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: HEADING })).toBeVisible({ timeout: 15000 });

    for (const slug of PLAN_SLUGS) {
      const card = page.getByTestId(`plan-card-${slug}`);
      await expect(card).toBeVisible();
      await expect(card.getByTestId('plan-price')).toHaveText(PRICE);
      await expect(card.getByTestId('plan-feature')).toHaveText(featuresFor(slug, null));
    }
    await expect(page.getByTestId('plan-price-footnote')).toHaveText(FOOTNOTE);
    await expect(page.getByTestId('plan-billing-note')).toHaveText(NO_CHARGE);
  });

  test('strona główna: sekcja cennika z kartami Basic i Pro, link do rejestracji tylko na Basic', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const section = page.locator('#pricing');
    await expect(section.getByRole('heading', { level: 2, name: HEADING })).toBeVisible({ timeout: 15000 });

    for (const slug of PLAN_SLUGS) {
      const card = section.getByTestId(`plan-card-${slug}`);
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect(card.getByTestId('plan-price')).toHaveText(PRICE);
    }
    await expect(section.getByTestId('plan-card-basic').getByRole('link', { name: 'Zacznij za darmo' })).toHaveAttribute('href', '/register');
    await expect(section.getByTestId('plan-card-pro').getByRole('link', { name: 'Zacznij za darmo' })).toHaveCount(0);
    await expect(section.getByTestId('plan-card-pro').getByTestId('plan-after-trial-note')).toHaveText(AFTER_TRIAL);
    await expect(section.getByTestId('plan-price-footnote')).toHaveText(FOOTNOTE);
    await expect(section.getByTestId('plan-purchase-closed-note')).toHaveText(NO_CHARGE);
  });

  test('karta Basic na cenniku prowadzi do rejestracji bez planu; karta Pro bez przycisku, z dopiskiem', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    const proCard = page.getByTestId('plan-card-pro');
    await expect(proCard.getByTestId('plan-after-trial-note')).toHaveText(AFTER_TRIAL, { timeout: 15000 });
    await expect(proCard.getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('trial-offer-note')).toHaveText(/na planie Basic, bez zobowiązań\./);

    const basicButton = page.getByTestId('plan-card-basic').getByRole('button', { name: 'Zacznij za darmo' });
    // Klik ponawiany do zmiany adresu: przed hydratacją przycisk nie ma obsługi.
    // Krótki limit kliku, żeby jedna nieudana próba nie zużyła całego toPass.
    await expect(async () => {
      await basicButton.click({ timeout: 2000 });
      await expect(page).toHaveURL(/\/register$/, { timeout: 2000 });
    }).toPass({ timeout: 15000 });

    // Rejestracja: formularz konta od razu, okres próbny na planie Basic, zdanie o braku opłat.
    await page.waitForSelector('form button[type="submit"]', { state: 'visible', timeout: 15000 });
    await expect(page.getByTestId('registration-trial-note')).toHaveText(/na planie Basic/);
    await expect(page.getByTestId('plan-purchase-closed-note')).toHaveText(NO_CHARGE);
  });
});
