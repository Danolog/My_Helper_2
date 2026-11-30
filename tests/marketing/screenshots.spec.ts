import * as fs from 'fs';
import { randomInt } from 'node:crypto';
import * as path from 'path';
import { request } from '@playwright/test';
import {
  DEMO_OWNER_EMAIL,
  DEMO_SALON_ID,
  DEMO_SALON_NAME,
  demoOwnerPassword,
} from '../../scripts/seed-demo-constants';
import { test as base, expect, type Page } from '../fixtures';
import { isLocalBaseURL } from '../global-setup';

// ---------------------------------------------------------------------------
// Zrzuty ekranu do strony sprzedażowej (zadanie 3.8). NIE jest testem
// regresji: tag @screenshots jest poza @smoke i @full, więc quality-gate go
// nie uruchamia. Biegnie tylko w .github/workflows/screenshots.yml (CI z bazą
// po seedzie) i zapisuje pliki do screenshots/marketing/ (artefakt joba).
//
// Dane: scripts/seed-demo.ts — salon "Pracownia Urody Lena" z własną
// właścicielką (nie konto E2E z seed-test). Spec tylko czyta, niczego nie
// zapisuje w bazie (krok rezerwacji = sam wybór usługi).
// ---------------------------------------------------------------------------

const TAG = '@screenshots';
const OUT_DIR = path.resolve(__dirname, '../../screenshots/marketing');

const DESKTOP = { width: 1440, height: 900 } as const;
const PHONE = { width: 390, height: 844 } as const;

// Ostra grafika z telefonu: 2x tylko tu; komputer zostaje w 1x (1440x900 px).
const PHONE_DEVICE = { viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true } as const;

// Toasty (sonner) nie należą do produktu na zrzucie. Linia "teraz" w kalendarzu
// zostaje. Banery PWA i offline pojawiają się tylko na zdarzenie przeglądarki
// (beforeinstallprompt, nowa wersja SW, brak sieci) — w CI ich nie ma.
const HIDE_CSS = '[data-sonner-toaster] { display: none !important; }';

const SKELETONS = '[data-slot="loading-skeleton"], [data-slot="skeleton"], [role="status"][aria-busy="true"]';

/** Czeka na hydratację: zniknięcie szkieletów i załadowanie czcionek. */
async function waitUntilSettled(page: Page) {
  await expect(page.locator(SKELETONS), 'szkielety ładowania nadal widoczne').toHaveCount(0, { timeout: 30000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

async function shoot(page: Page, name: string) {
  await waitUntilSettled(page);
  await page.screenshot({
    path: path.join(OUT_DIR, `${name}.png`),
    scale: 'device',
    animations: 'disabled',
    caret: 'hide',
    style: HIDE_CSS,
  });
}

async function openToday(page: Page) {
  await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
  await expect(page.getByTestId('dashboard-title')).toBeVisible({ timeout: 30000 });
}

async function openCalendar(page: Page) {
  await page.goto('/dashboard/calendar', { waitUntil: 'domcontentloaded' });
  // Siatka dnia (komórki z data-time) pojawia się po pobraniu pracowników.
  await expect(page.locator('[data-time]').first()).toBeVisible({ timeout: 30000 });
}

/**
 * Sesja właścicielki salonu demo: jedno logowanie przez API na worker (jak
 * tests/global-setup.ts), zapisane do tests/.auth/demo-owner-<worker>.json.
 * Unikalny X-Forwarded-For z zakresu testowego (RFC 2544), bo Better Auth
 * limituje /sign-in per adres IP (por. tests/fixtures.ts).
 */
const test = base.extend<object, { demoStorageState: string }>({
  demoStorageState: [
    async ({}, use, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL;
      if (!isLocalBaseURL(baseURL)) throw new Error('Zrzuty tylko na lokalnym serwerze (BASE_URL localhost)');

      const statePath = path.resolve(__dirname, `../.auth/demo-owner-${workerInfo.workerIndex}.json`);
      fs.mkdirSync(path.dirname(statePath), { recursive: true });

      const api = await request.newContext({
        baseURL,
        extraHTTPHeaders: { 'X-Forwarded-For': `198.18.${randomInt(0, 256)}.${randomInt(1, 255)}` },
      });
      try {
        const response = await api.post('/api/auth/sign-in/email', {
          data: { email: DEMO_OWNER_EMAIL, password: demoOwnerPassword() },
        });
        if (!response.ok()) throw new Error(`Logowanie konta demo: HTTP ${response.status()}`);
        await api.storageState({ path: statePath });
      } finally {
        await api.dispose();
      }
      await use(statePath);
    },
    { scope: 'worker' },
  ],
});

test.use({ timezoneId: 'Europe/Warsaw', locale: 'pl-PL' });

test.describe('Zrzuty: panel salonu (jasny)', () => {
  test.use({ storageState: ({ demoStorageState }, provide) => provide(demoStorageState), colorScheme: 'light' });

  test.describe('komputer', () => {
    test.use({ viewport: DESKTOP });

    test('ekran Dziś', { tag: TAG }, async ({ page }) => {
      await openToday(page);
      await shoot(page, 'dzis-desktop-light');
    });

    test('kalendarz dnia', { tag: TAG }, async ({ page }) => {
      await openCalendar(page);
      await shoot(page, 'kalendarz-desktop-light');
    });

    test('lista klientów', { tag: TAG }, async ({ page }) => {
      await page.goto('/dashboard/clients', { waitUntil: 'domcontentloaded' });
      await expect(page.getByTestId('clients-list')).toBeVisible({ timeout: 30000 });
      await shoot(page, 'klienci-desktop-light');
    });
  });

  test.describe('telefon', () => {
    test.use(PHONE_DEVICE);

    test('kalendarz dnia', { tag: TAG }, async ({ page }) => {
      await openCalendar(page);
      await shoot(page, 'kalendarz-telefon-light');
    });
  });
});

test.describe('Zrzuty: panel salonu (ciemny)', () => {
  // next-themes: defaultTheme="system" — ciemny motyw z preferencji systemu.
  test.use({ storageState: ({ demoStorageState }, provide) => provide(demoStorageState), colorScheme: 'dark', viewport: DESKTOP });

  test('ekran Dziś', { tag: TAG }, async ({ page }) => {
    await openToday(page);
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await shoot(page, 'dzis-desktop-dark');
  });

  test('kalendarz dnia', { tag: TAG }, async ({ page }) => {
    await openCalendar(page);
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    await shoot(page, 'kalendarz-desktop-dark');
  });
});

test.describe('Zrzuty: portal klienta (jasny, bez logowania)', () => {
  test.use({ colorScheme: 'light' });

  async function openSalon(page: Page) {
    await page.goto(`/salons/${DEMO_SALON_ID}`, { waitUntil: 'load' });
    await expect(page.getByTestId('salon-page')).toBeVisible({ timeout: 30000 });
    await expect(page.getByText(DEMO_SALON_NAME, { exact: true }).first()).toBeVisible();
  }

  async function openBooking(page: Page) {
    await page.goto(`/salons/${DEMO_SALON_ID}/book`, { waitUntil: 'load' });
    await expect(page.getByTestId('booking-step-service')).toBeVisible({ timeout: 30000 });
  }

  test.describe('komputer', () => {
    test.use({ viewport: DESKTOP });

    test('wizytówka salonu', { tag: TAG }, async ({ page }) => {
      await openSalon(page);
      await shoot(page, 'wizytowka-desktop-light');
    });

    test('rezerwacja — wybór usługi', { tag: TAG }, async ({ page }) => {
      await openBooking(page);
      await shoot(page, 'rezerwacja-desktop-light');
    });
  });

  test.describe('telefon', () => {
    test.use(PHONE_DEVICE);

    test('wizytówka salonu', { tag: TAG }, async ({ page }) => {
      await openSalon(page);
      await shoot(page, 'wizytowka-telefon-light');
    });

    test('rezerwacja — wybór usługi', { tag: TAG }, async ({ page }) => {
      await openBooking(page);
      await shoot(page, 'rezerwacja-telefon-light');
    });
  });
});
