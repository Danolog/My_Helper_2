import { featuresWithoutAI } from '../../src/lib/plan-features';
import { test, expect } from '../fixtures';

// ---------------------------------------------------------------------------
// Cennik i rejestracja z planem Pro (dwa plany w sprzedaży: Basic i Pro)
//
// Strony publiczne bez sesji: cennik /pricing i sekcja cennika strony głównej
// (dawny adres /dla-salonow przekierowuje na /). Karty biorą nazwę i cenę
// z /api/subscription-plans, a listy funkcji z featuresWithoutAI() — bez
// wierszy o AI, niezależnie od stanu AI_IN_PLAN w środowisku testu.
// Zdanie o braku opłat: PURCHASE_CLOSED_NO_CHARGE_TEXT (src/lib/features.ts).
// ---------------------------------------------------------------------------

const PLAN_SLUGS = ['basic', 'pro'] as const;
const NO_CHARGE = /Nie pobieramy żadnych opłat\./;
const PRICE = /\d+ zł\/miesiąc\*/;
const HEADING = /^Dwa plany\./;
/** Tematy AI, które nie mogą stać na liście funkcji karty publicznej. */
const AI_ROW = /\bAI\b|asystent|rekomendacj|podsumowanie wizyty/i;

test.describe('Cennik i rejestracja z planem Pro', () => {
  test('/pricing: dwie karty Basic i Pro z ceną netto, listami bez AI i zdaniem o braku opłat', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: HEADING })).toBeVisible({ timeout: 15000 });

    for (const slug of PLAN_SLUGS) {
      const card = page.getByTestId(`plan-card-${slug}`);
      await expect(card).toBeVisible();
      await expect(card.getByTestId('plan-price')).toHaveText(PRICE);
      await expect(card.getByTestId('plan-feature')).toHaveText(featuresWithoutAI(slug, null));
      for (const row of await card.getByTestId('plan-feature').allTextContents()) {
        expect(row).not.toMatch(AI_ROW);
      }
      // Ceny netto: karta nie mówi o VAT ani o cenie brutto.
      await expect(card).not.toContainText(/VAT|brutto/);
    }
    await expect(page.getByTestId('plan-price-footnote')).toHaveText('*ceny netto');
    await expect(page.getByTestId('plan-billing-note')).toHaveText(NO_CHARGE);
  });

  test('strona główna: sekcja cennika z kartami Basic i Pro, każda z linkiem do rejestracji swojego planu', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    const section = page.locator('#pricing');
    await expect(section.getByRole('heading', { level: 2, name: HEADING })).toBeVisible({ timeout: 15000 });

    for (const slug of PLAN_SLUGS) {
      const card = section.getByTestId(`plan-card-${slug}`);
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect(card.getByTestId('plan-price')).toHaveText(PRICE);
      await expect(card.getByRole('link', { name: 'Zacznij za darmo' })).toHaveAttribute('href', `/register?plan=${slug}`);
    }
    await expect(section.getByTestId('plan-price-footnote')).toHaveText('*ceny netto');
    await expect(section.getByTestId('plan-purchase-closed-note')).toHaveText(NO_CHARGE);
  });

  test('karta Pro na cenniku prowadzi do rejestracji na planie Pro ze zdaniem o braku opłat', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    const proButton = page.getByTestId('plan-card-pro').getByRole('button', { name: 'Zacznij za darmo' });
    await expect(proButton).toBeVisible({ timeout: 15000 });
    // Klik ponawiany do zmiany adresu: przed hydratacją przycisk nie ma obsługi.
    // Krótki limit kliku, żeby jedna nieudana próba nie zużyła całego toPass.
    await expect(async () => {
      await proButton.click({ timeout: 2000 });
      await expect(page).toHaveURL(/\/register\?plan=pro$/, { timeout: 2000 });
    }).toPass({ timeout: 15000 });

    // Plan w adresie: rejestracja otwiera się na danych konta wybranego planu.
    await page.waitForSelector('form button[type="submit"]', { state: 'visible', timeout: 15000 });
    await expect(page.getByRole('button', { name: /Plan Pro/ })).toBeVisible();
    await expect(page.getByTestId('plan-price-footnote')).toHaveText('*ceny netto');
    await expect(page.getByTestId('plan-purchase-closed-note')).toHaveText(NO_CHARGE);
  });
});
