import { defineConfig, devices } from '@playwright/test';

const isCI = !!process.env.CI;
const baseURL = process.env.BASE_URL || 'http://localhost:3000';
const isRemote = !baseURL.includes('localhost');

export default defineConfig({
  testDir: './tests',
  timeout: 30000,
  retries: isCI ? 1 : 2,
  workers: isCI ? 1 : 2,
  globalSetup: './tests/global-setup.ts',
  // #175: twarde usunięcie wizyt E2E ze znacznikiem [E2E] (tylko lokalna pos_dev / baza CI).
  globalTeardown: './tests/global-teardown.ts',
  // Zrzuty do strony sprzedażowej (@screenshots) wymagają salonu demo
  // (scripts/seed-demo.ts), więc zwykłe `pnpm test:e2e` ich nie uruchamia.
  // Tylko z SCREENSHOTS=1 (docs/marketing/zrzuty.md).
  // (spread, bo exactOptionalPropertyTypes nie przyjmuje grepInvert: undefined).
  ...(process.env.SCREENSHOTS ? {} : { grepInvert: /@screenshots/ }),
  reporter: [['html'], ['json', { outputFile: 'test-results.json' }]],
  use: {
    baseURL,
    screenshot: 'only-on-failure',
    video: isCI ? 'off' : 'retain-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    // Auth tests run WITHOUT storageState (they test the login form itself)
    {
      name: 'auth',
      testMatch: /auth\/.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    // Dashboard tests use owner session
    {
      name: 'dashboard',
      testMatch: /dashboard\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        storageState: 'tests/.auth/owner.json',
      },
    },
    // AI tools use owner session
    {
      name: 'ai-tools',
      testMatch: /ai-tools\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        storageState: 'tests/.auth/owner.json',
      },
    },
    // AI features smoke tests use owner session
    {
      name: 'ai-features',
      testMatch: /ai-features\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        storageState: 'tests/.auth/owner.json',
      },
    },
    // Panel na telefonie (375 px, dotyk), sesja właściciela z globalSetup.
    // Chromium z szerokością telefonu, nie profil iPhone'a: CI instaluje tylko
    // Chromium. Bez isMobile — przy nim Chromium oddala stronę szerszą niż ekran
    // i test poziomego przewijania mógłby przejść mimo przepełnienia.
    {
      name: 'mobile-dashboard',
      testMatch: /mobile\/.*\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 375, height: 812 },
        hasTouch: true,
        storageState: 'tests/.auth/owner.json',
      },
    },
    // Client portal — mixed auth (some tests need login, some don't)
    {
      name: 'client-portal',
      testMatch: /client-portal\/.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    // Zrzuty do strony sprzedażowej (@screenshots, tylko z SCREENSHOTS=1): workflow
    // Marketing Screenshots z gałęzi feat/zrzuty-ci (push na feat/zrzuty-*); poza main,
    // bo strażnik jobów z bazą (#190/#194). Instrukcja: docs/marketing/zrzuty.md.
    // Sesja właściciela ustawiana w spec tylko dla panelu — portal klienta bez logowania.
    {
      name: 'marketing',
      testMatch: /marketing\/.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
    // Regression, production, performance — no auth needed
    {
      name: 'other',
      testMatch: /(regression|production|performance)\/.*\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // Skip webServer when testing against a remote deployment
  ...(isRemote
    ? {}
    : {
        webServer: {
          command: isCI ? 'pnpm start' : 'pnpm dev',
          url: 'http://localhost:3000',
          reuseExistingServer: !isCI,
          timeout: isCI ? 60000 : 120000,
        },
      }),
});
