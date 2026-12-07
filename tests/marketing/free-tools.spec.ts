import { test, expect } from '../fixtures';

// ---------------------------------------------------------------------------
// Darmowe narzędzia bez konta (flaga FREE_TOOLS=on w kroku E2E Smoke, CI).
// Strony publiczne, bez sesji. Wszystko liczy się w przeglądarce — test
// sprawdza też, że narzędzia nie wysyłają żadnego żądania POST.
// Hydratacja: wpisywanie ponawiane w toPass, bo przed hydratacją React nie
// obsługuje pól i wynik by się nie pojawił.
// ---------------------------------------------------------------------------

const NBSP = String.fromCharCode(0xa0);

test.describe('Darmowe narzędzia bez konta', () => {
  test('kalkulator pustych terminów liczy stratę miesięczną i roczną', { tag: '@smoke' }, async ({ page }) => {
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST') posts.push(request.url());
    });

    await page.goto('/narzedzia/kalkulator-pustych-terminow', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: /Ile tracisz na pustych terminach/ })).toBeVisible({ timeout: 15000 });

    const values: Array<[string, string]> = [
      ['Liczba stanowisk', '2'],
      ['Godziny pracy w tygodniu', '40'],
      ['Średni czas wizyty', '60'],
      ['Średnia cena wizyty', '120'],
      ['Odsetek pustych terminów', '15'],
      ['Odsetek nieprzyjść', '5'],
    ];
    await expect(async () => {
      for (const [label, value] of values) {
        await page.getByLabel(label, { exact: true }).fill(value);
      }
      await expect(page.getByTestId('empty-slots-monthly')).toHaveText(`8${NBSP}008${NBSP}zł`, { timeout: 2000 });
    }).toPass({ timeout: 15000 });
    await expect(page.getByTestId('empty-slots-yearly')).toHaveText(`96${NBSP}096${NBSP}zł`);

    await expect(page.getByTestId('free-tool-signup-link')).toHaveAttribute('href', '/register?ref=narzedzie-kalkulator');
    expect(posts).toEqual([]);
  });

  test('generator cennika: podgląd z dopiskiem, pobranie PDF i grafiki', { tag: '@smoke' }, async ({ page }) => {
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST') posts.push(request.url());
    });

    await page.goto('/narzedzia/generator-cennika', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: 'Generator cennika' })).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId('price-list-footer-note')).toContainText('Cennik przygotowany w MyHelper');

    const firstRow = page.getByTestId('price-list-row').first();
    await expect(async () => {
      await page.getByLabel('Nazwa salonu (opcjonalnie)').fill('Studio Ania');
      await firstRow.getByLabel('Nazwa usługi').fill('Strzyżenie damskie');
      await firstRow.getByLabel('Cena (zł)').fill('120');
      await firstRow.getByLabel('Czas (min, opcjonalnie)').fill('60');
      await expect(page.getByTestId('price-list-preview')).toContainText('Strzyżenie damskie', { timeout: 2000 });
    }).toPass({ timeout: 15000 });
    await expect(page.getByTestId('price-list-footer')).toHaveText('Cennik przygotowany w MyHelper');

    const pdfDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Pobierz PDF do druku' }).click();
    expect((await pdfDownload).suggestedFilename()).toBe('cennik-studio-ania.pdf');

    const imageDownload = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Pobierz grafikę na Instagram' }).click();
    expect((await imageDownload).suggestedFilename()).toBe('cennik-studio-ania.png');

    await expect(page.getByTestId('free-tool-signup-link')).toHaveAttribute('href', '/register?ref=narzedzie-cennik');
    expect(posts).toEqual([]);
  });

  test('strona zbiorcza: lista narzędzi, link w stopce, adres kanoniczny', { tag: '@smoke' }, async ({ page }) => {
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST') posts.push(request.url());
    });

    await page.goto('/narzedzia', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1, name: 'Darmowe narzędzia dla salonu' })).toBeVisible({ timeout: 15000 });
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/narzedzia$/);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', /\/narzedzia$/);
    await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Darmowe narzędzia' }).first()).toHaveAttribute('href', '/narzedzia');

    const list = page.getByTestId('free-tools-list');
    await list.getByRole('link', { name: /Generator cennika/ }).click();
    await expect(page).toHaveURL(/\/narzedzia\/generator-cennika$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Generator cennika' })).toBeVisible({ timeout: 15000 });
    expect(posts).toEqual([]);
  });

  test('utm kampanii z adresu wygrywa ze źródłem narzędzia', { tag: '@smoke' }, async ({ page }) => {
    await page.goto('/narzedzia/generator-cennika?utm_source=fb&utm_campaign=zima', { waitUntil: 'domcontentloaded' });
    // Przed hydratacją link ma źródło narzędzia; po niej — parametry z adresu.
    await expect(page.getByTestId('free-tool-signup-link')).toHaveAttribute(
      'href',
      '/register?utm_source=fb&utm_campaign=zima',
      { timeout: 15000 }
    );
  });

  test('mapa strony zawiera narzędzia przy włączonej fladze', { tag: '@smoke' }, async ({ request }) => {
    const response = await request.get('/sitemap.xml');
    expect(response.ok()).toBe(true);
    const body = await response.text();
    for (const path of ['/narzedzia', '/narzedzia/generator-cennika', '/narzedzia/kalkulator-pustych-terminow']) {
      expect(body).toContain(`${path}</loc>`);
    }
  });
});
