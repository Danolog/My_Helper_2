import { test, expect } from '@playwright/test';
import { isLocalBaseURL } from '../global-setup';

/**
 * Production health checks — read-only tests only.
 * These run against the live deployment after each deploy: Vercel
 * (deployment_status, until C4) or Cloud Run (deploy-cloud-run.yml →
 * e2e-production.yml with base_url). BASE_URL selects the target.
 * They NEVER create users, modify data, or send emails.
 */

test.describe('Production Health Checks', () => {
  test('should load the home page', { tag: '@production' }, async ({ page }) => {
    await page.goto('/', { waitUntil: 'load' });
    await expect(page).toHaveTitle(/.+/);
    await expect(page.locator('body')).toBeVisible();
    // Strona glowna to oferta dla wlascicieli salonow (sekcja cennika).
    await expect(page.locator('#pricing')).toBeAttached({ timeout: 10000 });
  });

  test('should load the login page with form', { tag: '@production' }, async ({ page }) => {
    await page.goto('/login');
    // Wait for client component hydration (session check shows "Ladowanie..." first)
    await expect(page.locator('#email')).toBeVisible({ timeout: 10000 });
    await expect(page.locator('#password')).toBeVisible();
    await expect(page.getByRole('button', { name: /^zaloguj si[eę]$/i })).toBeVisible();
  });

  test('should load the registration page', { tag: '@production' }, async ({ page }) => {
    await page.goto('/register');
    // Dwa plany w sprzedaży: rejestracja zaczyna się od wyboru planu (Basic i Pro).
    await expect(page.getByRole('heading', { name: 'Wybierz plan dla siebie' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('plan-card-basic')).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('plan-card-pro')).toBeVisible();
    await expect(page.getByRole('button', { name: /^dalej$/i })).toBeVisible();
  });

  test('should return 200 from health endpoint', { tag: '@production' }, async ({ request }) => {
    const response = await request.get('/api/health');
    expect(response.status()).toBe(200);
  });

  test('salon list is frozen: /salons redirects to home page', { tag: '@production' }, async ({ page }) => {
    // Katalog salonow zamrozony — lista przekierowuje na strone glowna
    // (oferta dla salonow). Strona pojedynczego salonu dziala dalej.
    await page.goto('/salons', { waitUntil: 'load' });
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await expect(page.locator('body')).toBeVisible();
  });

  // Warunek 7 decyzji Ethana (flaga importu klientek): na hostingu import jest wyłączony
  // konstrukcyjnie. Smoke produkcyjny nie ma sesji (globalSetup loguje tylko lokalnie),
  // więc sprawdzamy bramkę tras: odpowiada 404 MODULE_DISABLED przed sprawdzeniem sesji
  // (src/lib/server/frozen-guard.ts). Tylko odczyt (GET), bez danych.
  // Każdy lokalny adres bazowy (localhost/127.0.0.1) pomija test: lokalny serwer może mieć import włączony celowo.
  test('client import is disabled: import API returns 404 MODULE_DISABLED', { tag: '@production' }, async ({ request, baseURL }) => {
    test.skip(
      isLocalBaseURL(baseURL),
      'lokalny serwer: import może być włączony przełącznikiem E2E — bramkę sprawdza tylko hosting'
    );
    for (const path of ['/api/clients/imports', '/api/clients/import/keys']) {
      const response = await request.get(path);
      expect(response.status(), path).toBe(404);
      expect(((await response.json()) as { code?: unknown }).code, path).toBe('MODULE_DISABLED');
    }
  });

  test('should load forgot password page', { tag: '@production' }, async ({ page }) => {
    await page.goto('/forgot-password');
    await expect(page.locator('body')).toBeVisible();
  });
});
