import { PLAN_BILLING_OPEN_TEXT } from '../../src/lib/features';
import { PLANS_ON_SALE } from '../../src/lib/plan-catalog';
import {
  READ_ONLY_BANNER_TEXT,
  READ_ONLY_PAST_DUE_TEXT,
  READ_ONLY_PURCHASE_TEXT,
  SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE,
  TRIAL_ENDED_READ_ONLY_TITLE,
} from '../../src/lib/salon-read-only';
import { test, expect, type Page } from '../fixtures';
import { BASIC_OWNER_STORAGE_STATE } from '../global-setup';

// ---------------------------------------------------------------------------
// Zakup planu z trybu tylko do odczytu (sesja właściciela salonu Basic z seeda).
//
// Stan „tylko do odczytu” podstawiony w odpowiedzi /api/subscriptions/current
// (access.mode = read_only, okres próbny po terminie): baner panelu prowadzi do
// /dashboard/subscription. Baner czyta tylko `access`, ale strona subskrypcji
// rysuje blok zakupu z wiersza subskrypcji: salon seeda ma wiersz `active`, przy
// którym bloku zakupu nie ma. Test zakupu podstawia więc spójny wiersz okresu
// próbnego po terminie (trialing, `trialEndsAt` w przeszłości, bez Stripe) — tak
// wygląda salon w stanie `expired` (resolveSalonAccess); blok zakupu stoi wtedy
// w komunikacie okresu próbnego (TrialNotice, data-testid trial-notice).
// Na /pricing zalogowany salon widzi tylko „Kup w panelu” (bez zakupu
// i bez żądania checkout); w panelu zgoda na regulamin odblokowuje przycisk
// zakupu, a przycisk wysyła żądanie checkout z wersją regulaminu. Trasa checkout
// jest atrapą (route intercept): bez Stripe i bez zapisu w bazie. To, że trasa
// nie odmawia salonowi w trybie tylko do odczytu, sprawdza test jednostkowy
// trasy (__tests__/api/subscriptions-checkout.test.ts).
//
// Teksty banera pochodzą ze stałych (src/lib/salon-read-only.ts), nie z
// dosłownych zdań. Baner sprawdzamy w trzech stanach tylko do odczytu:
// expired i canceled (wezwanie do wykupu) oraz past_due (opłacenie faktury
// zamiast nowego zakupu, dług D-811-1). Testy nie są pomijane: zakup planu jest
// otwarty stałą w kodzie (isPlanPurchaseOpen()), a zamknięty zakup kończy się
// błędem asercji, nie pominięciem.
// ---------------------------------------------------------------------------

// Sesja właściciela salonu na planie Basic z jedną osobą przyjmującą: zakup Basic
// jest dla niego dostępny. Salon testowy (Pro) ma trzy osoby, a przy włączonych
// planach karta zakupu blokuje Basic powyżej limitu osób i wybiera Pro.
test.use({ storageState: BASIC_OWNER_STORAGE_STATE });

const CONSENT = /Akceptuję regulamin w wersji/;
const CHECKOUT_REDIRECT = '/dashboard/subscription?checkout=atrapa';

type ReadOnlyState = 'expired' | 'canceled' | 'past_due';

/**
 * Wiersz subskrypcji okresu próbnego po terminie (stan `expired`): trialing z datą
 * końca w przeszłości, bez subskrypcji Stripe. Daty stałe, 14 dni okresu próbnego.
 */
const TRIAL_ENDED_SUBSCRIPTION = {
  status: 'trialing',
  createdAt: '2025-12-18T00:00:00.000Z',
  trialEndsAt: '2026-01-01T00:00:00.000Z',
  stripeSubscriptionId: null,
} as const;

/**
 * Odpowiedź bieżącej subskrypcji z dostępem tylko do odczytu w danym stanie
 * (domyślnie okres próbny po terminie). `subscription` nadpisuje pola wiersza
 * subskrypcji salonu seeda (bez niego wiersz zostaje z seeda).
 */
async function stubReadOnlyAccess(
  page: Page,
  state: ReadOnlyState = 'expired',
  subscription?: typeof TRIAL_ENDED_SUBSCRIPTION,
) {
  await page.route('**/api/subscriptions/current', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    await route.fulfill({
      response,
      json: {
        ...json,
        ...(subscription
          ? { subscription: { ...json.subscription, ...subscription }, purchaseBlockedUntil: null }
          : {}),
        access: { state, mode: 'read_only', planSlug: null, until: null },
      },
    });
  });
}

/** Oczekiwany baner tylko do odczytu w danym stanie. */
const BANNER: Record<ReadOnlyState, { title: string; action: string; link: RegExp; noLink: RegExp }> = {
  expired: { title: TRIAL_ENDED_READ_ONLY_TITLE, action: READ_ONLY_PURCHASE_TEXT, link: /Wykup teraz/, noLink: /Szczegóły/ },
  canceled: { title: SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE, action: READ_ONLY_PURCHASE_TEXT, link: /Wykup teraz/, noLink: /Szczegóły/ },
  past_due: { title: SUBSCRIPTION_INACTIVE_READ_ONLY_TITLE, action: READ_ONLY_PAST_DUE_TEXT, link: /Szczegóły/, noLink: /Wykup teraz/ },
};

test.describe('Baner trybu tylko do odczytu przy otwartym zakupie', () => {
  for (const state of ['expired', 'canceled', 'past_due'] as const) {
    test(`stan ${state}: tytuł i dopisek ze stałych, odnośnik do panelu subskrypcji`, { tag: '@full' }, async ({ page }) => {
      await stubReadOnlyAccess(page, state);
      const expected = BANNER[state];

      await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
      const banner = page.getByTestId('dashboard-read-only-banner');
      await expect(banner).toBeVisible({ timeout: 15000 });
      await expect(banner).toContainText(expected.title);
      await expect(banner).toContainText(`${READ_ONLY_BANNER_TEXT} ${expected.action}`);
      await expect(banner.getByRole('link', { name: expected.link })).toHaveAttribute('href', '/dashboard/subscription');
      await expect(banner.getByRole('link', { name: expected.noLink })).toHaveCount(0);
    });
  }
});

test.describe('Zakup planu z trybu tylko do odczytu', () => {
  test('baner tylko do odczytu → panel; /pricing tylko „Kup w panelu” bez checkout; zgoda i zakup w panelu (atrapa)', { tag: '@full' }, async ({ page }) => {
    await stubReadOnlyAccess(page, 'expired', TRIAL_ENDED_SUBSCRIPTION);
    const checkoutBodies: unknown[] = [];
    await page.route('**/api/subscriptions/checkout', async (route) => {
      checkoutBodies.push(route.request().postDataJSON());
      await route.fulfill({ status: 200, json: { success: true, url: CHECKOUT_REDIRECT } });
    });

    // Baner trybu tylko do odczytu: tekst o zakupie i odnośnik do panelu subskrypcji.
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
    const banner = page.getByTestId('dashboard-read-only-banner');
    await expect(banner).toBeVisible({ timeout: 15000 });
    await expect(banner).toContainText(READ_ONLY_PURCHASE_TEXT);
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
    // Odnośnik na każdej karcie planu w sprzedaży i jeden pod kartami (dolna sekcja).
    await expect(panelLinks).toHaveCount(PLANS_ON_SALE.length + 1);
    for (const slug of PLANS_ON_SALE) {
      await expect(page.getByTestId(`plan-card-${slug}`).getByRole('link', { name: /Kup w panelu/ })).toHaveAttribute('href', '/dashboard/subscription');
    }
    await expect(page.getByTestId('plan-billing-note')).toHaveText(PLAN_BILLING_OPEN_TEXT);
    await expect(page.getByTestId('plan-purchase-closed')).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: CONSENT })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Wykup subskrypcję/ })).toHaveCount(0);
    expect(checkoutBodies).toHaveLength(0);

    // Zakup i zgoda w panelu: bez zgody przycisk nieaktywny, po zaznaczeniu wysyła checkout.
    await expect(async () => {
      await panelLinks.first().click({ timeout: 2000 });
      await expect(page).toHaveURL(/\/dashboard\/subscription$/, { timeout: 2000 });
    }).toPass({ timeout: 15000 });
    // Komunikat okresu próbnego po terminie: tytuł i zdanie o zakupie ze stałych, jedno miejsce zakupu w nim.
    const trialNotice = page.getByTestId('trial-notice');
    await expect(trialNotice).toBeVisible({ timeout: 15000 });
    await expect(trialNotice).toHaveAttribute('data-trial-ended', 'true');
    await expect(trialNotice).toContainText(TRIAL_ENDED_READ_ONLY_TITLE);
    await expect(trialNotice).toContainText(`${READ_ONLY_BANNER_TEXT} ${READ_ONLY_PURCHASE_TEXT}`);
    const purchase = trialNotice.getByTestId('panel-purchase');
    await expect(purchase).toBeVisible();
    await expect(page.getByTestId('panel-purchase')).toHaveCount(1);
    await expect(page.getByTestId('trial-purchase-closed')).toHaveCount(0);
    // Okres próbny już minął: bez zdania o przepadających dniach.
    await expect(purchase.getByTestId('checkout-trial-forfeit')).toHaveCount(0);
    const buyButton = purchase.getByRole('button', { name: /Wykup subskrypcję/ });
    await expect(buyButton).toBeDisabled();
    const consent = purchase.getByRole('checkbox', { name: CONSENT });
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
