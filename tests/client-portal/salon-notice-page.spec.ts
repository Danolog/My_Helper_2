import { test, expect } from '../fixtures';

// Ciasteczka CSRF (csrf-secret, csrf-token) uznane za niezbędne: art. 399 ust. 3 pkt 2 Pke; decyzja CRCO 08.12.2026 do #789.
//
// Strona `/salons/<id>/klauzula`: informacja salonu o przetwarzaniu danych, przygotowana przez
// MyHelpera po akceptacji właściciela. Klient bez konta (projekt client-portal biegnie bez
// storageState). Po `load` przeglądarka ma najwyżej dwa ciasteczka CSRF stawiane przez proxy:
// test łapie też ciasteczka z layoutu i skryptów klienta (ClientHeader/useSession, SW, PWA),
// których test proxy (__tests__/lib/proxy-salon-notice-page.test.ts) nie widzi. Trzecie
// ciasteczko czerwieni test: decyzja wraca do CRCO (wyjątek z Pke i wpis w polityce pkt 8).
//
// Dane: scripts/seed-test.ts — salon "Beauty Studio Demo" z akceptacją (settingsJson.hostedNotice,
// pełna nazwa firmy), salon po okresie próbnym bez akceptacji. Test tylko czyta.

const SALON_WITH_NOTICE = '00000000-0000-4000-8000-000000000001';
const SALON_WITHOUT_NOTICE = '00000000-0000-4000-8000-000000000002';
const SEED_LEGAL_NAME = 'Anna Testowa Beauty Studio Demo';
const ESSENTIAL_COOKIES = ['csrf-secret', 'csrf-token'];

test.describe('Portal: informacja salonu o danych /salons/<id>/klauzula', () => {
  test('salon z akceptacją → 200, noindex, tylko niezbędne ciasteczka', { tag: '@smoke' }, async ({ page, context }) => {
    const response = await page.goto(`/salons/${SALON_WITH_NOTICE}/klauzula`, { waitUntil: 'load' });
    expect(response?.status()).toBe(200);

    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText(SEED_LEGAL_NAME).first()).toBeVisible();

    const robots = await page.locator('meta[name="robots"]').evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute('content') ?? '')
    );
    expect(robots.length).toBeGreaterThan(0);
    for (const content of robots) {
      expect(content).toContain('noindex');
      expect(content).toContain('nofollow');
    }

    // Odpowiedź dokumentu: dokładnie dwa ciasteczka CSRF z proxy.
    const setCookieNames = (await response!.headersArray())
      .filter((header) => header.name.toLowerCase() === 'set-cookie')
      .map((header) => header.value.slice(0, header.value.indexOf('=')));
    expect([...new Set(setCookieNames)].sort()).toEqual([...ESSENTIAL_COOKIES].sort());

    // Cały kontekst przeglądarki po załadowaniu: podzbiór niezbędnych, bez trwałych.
    const cookies = await context.cookies();
    for (const cookie of cookies) {
      expect(ESSENTIAL_COOKIES, `ciasteczko spoza decyzji CRCO: ${cookie.name}`).toContain(cookie.name);
      expect(cookie.expires, `ciasteczko ${cookie.name} nie jest sesyjne`).toBe(-1);
    }
  });

  test('salon bez akceptacji → 404', { tag: '@smoke' }, async ({ page }) => {
    const response = await page.goto(`/salons/${SALON_WITHOUT_NOTICE}/klauzula`, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBe(404);
    await expect(page.getByText(SEED_LEGAL_NAME)).toHaveCount(0);
  });

  test('nieznany salon i zły identyfikator → 404', { tag: '@full' }, async ({ page }) => {
    const unknown = await page.goto('/salons/00000000-0000-4000-8000-0000000000ff/klauzula', { waitUntil: 'domcontentloaded' });
    expect(unknown?.status()).toBe(404);
    const invalid = await page.goto('/salons/nie-uuid/klauzula', { waitUntil: 'domcontentloaded' });
    expect(invalid?.status()).toBe(404);
  });
});
