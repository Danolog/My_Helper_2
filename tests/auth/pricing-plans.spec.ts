import {
  PLAN_BILLING_OPEN_TEXT,
  PURCHASE_CLOSED_NO_CHARGE_TEXT,
  isPlanPurchaseOpen,
} from '../../src/lib/features';
import { featuresFor } from '../../src/lib/plan-features';
import { PLAN_AFTER_TRIAL_TEXT } from '../../src/lib/trial-offer';
import { test, expect } from '../fixtures';

// ---------------------------------------------------------------------------
// Cennik i rejestracja (dwa plany w cenniku: Basic i Pro; okres próbny na Basic)
//
// Strony publiczne bez sesji: cennik /pricing i sekcja cennika strony głównej
// (dawny adres /dla-salonow przekierowuje na /). Karty biorą nazwę i cenę
// z /api/subscription-plans, a pełne listy funkcji (z wierszami AI)
// z featuresFor(), niezależnie od stanu AI_IN_PLAN w środowisku testu.
// Zakup planu jest otwarty (isPlanPurchaseOpen() = true): pod cenami na /pricing
// stoi PLAN_BILLING_OPEN_TEXT, a zdania zamkniętego zakupu
// (PURCHASE_CLOSED_NO_CHARGE_TEXT, src/lib/features.ts) nie ma na /pricing,
// na stronie głównej ani w rejestracji. Odnośnik „Kup w panelu” widzi tylko
// zalogowany salon (tests/dashboard/read-only-purchase.spec.ts); tu strony
// oglądamy bez sesji. Rejestracja nie ma wyboru planu: link i przycisk tylko
// na karcie Basic, karta Pro ma dopisek PLAN_AFTER_TRIAL_TEXT.
// ---------------------------------------------------------------------------

const PLAN_SLUGS = ['basic', 'pro'] as const;
const AFTER_TRIAL = PLAN_AFTER_TRIAL_TEXT;
const PANEL_PURCHASE_LINK = 'a[href="/dashboard/subscription"]';
// Cennik: cena netto z gwiazdką i przypis o VAT na dole. Kwota brutto jest
// dopiero w oknie zakupu w panelu (pole zgody), nie na cenniku.
const PRICE = /^\d+(,\d{2})? zł\* \/ miesiąc$/;
const FOOTNOTE = '* Ceny netto. Do ceny doliczamy 23% VAT.';
const HEADING = /^Dwa plany\./;
test.describe('Cennik i rejestracja bez wyboru planu', () => {
  // Asercje opisują otwarty zakup: przy zamkniętym test pada tutaj, nie na tekście strony.
  test.beforeAll(() => {
    expect(isPlanPurchaseOpen()).toBe(true);
  });

  test('/pricing: dwie karty Basic i Pro z ceną netto z gwiazdką i przypisem o VAT, pełnymi listami i zdaniem o płatności kartą', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/pricing', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: HEADING })).toBeVisible({ timeout: 15000 });

    for (const slug of PLAN_SLUGS) {
      const card = page.getByTestId(`plan-card-${slug}`);
      await expect(card).toBeVisible();
      await expect(card.getByTestId('plan-price')).toHaveText(PRICE);
      await expect(card.getByTestId('plan-feature')).toHaveText(featuresFor(slug, null));
    }
    await expect(page.getByTestId('plan-price-footnote')).toHaveText(FOOTNOTE);
    await expect(page.getByTestId('plan-billing-note')).toHaveText(PLAN_BILLING_OPEN_TEXT);
    // Otwarty zakup: bez zdania zamkniętego zakupu i bez zdania kontaktowego.
    await expect(page.getByTestId('plan-purchase-closed')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(PURCHASE_CLOSED_NO_CHARGE_TEXT);
    // Bez sesji: rejestracja zamiast odnośnika do zakupu w panelu.
    await expect(page.locator(PANEL_PURCHASE_LINK)).toHaveCount(0);
  });

  test('strona główna: sekcja cennika z kartami Basic i Pro, link do rejestracji tylko na Basic, bez zdania zamkniętego zakupu', { tag: '@smoke' }, async ({ page }) => {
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
    await expect(section.getByTestId('plan-purchase-closed-note')).toHaveCount(0);
    await expect(section).not.toContainText(PURCHASE_CLOSED_NO_CHARGE_TEXT);
    await expect(section.locator(PANEL_PURCHASE_LINK)).toHaveCount(0);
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

    // Rejestracja: formularz konta od razu, okres próbny na planie Basic, bez zdania zamkniętego zakupu.
    await page.waitForSelector('form button[type="submit"]', { state: 'visible', timeout: 15000 });
    await expect(page.getByTestId('registration-trial-note')).toHaveText(/na planie Basic/);
    await expect(page.getByTestId('plan-purchase-closed-note')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText(PURCHASE_CLOSED_NO_CHARGE_TEXT);
  });
});
