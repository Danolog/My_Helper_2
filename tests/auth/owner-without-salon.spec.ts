import type { Page } from '@playwright/test';
import { test, expect } from '../fixtures';
import { acceptLegalDocuments } from '../legal-acceptance';
import { TEST_PHONE } from '../../src/lib/test-phone';

/**
 * Konto bez salonu w panelu: ekran 1 kreatora 4.0 („Załóżmy Twój salon”)
 * zamiast przekierowania. Flaga ONBOARDING_WIZARD w CI włączona (krok E2E
 * w quality-gate.yml): po założeniu salonu twarde przejście
 * (window.location.replace) do kreatora /dashboard/start: ekran „Godziny”
 * zapisuje wykonawcę i tydzień (POST /api/employees, POST /api/work-schedules),
 * ekran „Gotowe” pokazuje link do rezerwacji. „Przejdź do panelu” ustawia
 * ciasteczko pominięcia i prowadzi na „Dziś”, a „Dziś” nie odsyła już do
 * kreatora (salon nadal bez usług).
 *
 * Tak wygląda właściciel po potwierdzeniu e-maila: konto istnieje, sesja jest,
 * salonu nie ma (rejestracja zakłada samo konto, salon powstaje dopiero w panelu). Wcześniej layout
 * panelu odsyłał go na /salons i nie miał jak założyć salonu.
 *
 * Konto testu powstaje przez /api/auth/sign-up/email w kontekście strony
 * (`page.request` dzieli ciasteczka ze stroną). W CI nie ma dostawcy poczty,
 * więc potwierdzanie e-maila jest wyłączone i rejestracja od razu daje sesję —
 * ten sam stan konta co po kliknięciu linku z e-maila, bez prawdziwej poczty.
 * Samego kliknięcia linku test nie odtwarza.
 *
 * Projekt `auth` (bez storageState): test nie może startować jako seedowany
 * właściciel. Własne konto testu, bo założenie salonu zmienia stan konta.
 *
 * Beta na zaproszenie: salon zakłada tylko konto z listy
 * BETA_ALLOWED_OWNER_EMAILS serwera. Test ścieżki udanej używa adresu z
 * E2E_INVITED_OWNER_EMAIL — workflow CI ustawia ten sam adres w obu zmiennych.
 * Bramka wymaga też potwierdzonego e-maila; bez poczty w CI konto testu ma
 * niepotwierdzony adres, więc workflow ustawia BETA_ALLOW_UNVERIFIED_OWNER=1
 * (przełącznik ignorowany na każdym hostingu).
 * Test odmowy używa losowego adresu spoza listy.
 */
const PANEL_PATHS = ['/dashboard', '/dashboard/clients'] as const;
const LAST_PANEL_PATH = PANEL_PATHS.at(-1) ?? '/dashboard';
const pathRegExp =(path: string) => new RegExp(`${path}$`);
const PASSWORD = 'NoSalonPass123!';
const SALON_NAME = 'Salon Testowy E2E';
// Numer z puli testowej: sendSms go blokuje (#75).
const SALON_PHONE = TEST_PHONE;

/**
 * Wypełnia ekran 1 (nazwa, branża „Paznokcie”, telefon) i akceptuje dokumenty.
 * Wpis i klik przed hydratacją przepadają: ponawiane, aż pola trzymają wartości.
 */
async function fillSetupScreen(page: Page) {
  const salonNameInput = page.getByLabel('Nazwa salonu');
  const nailsTile = page.getByRole('radio', { name: 'Paznokcie' });
  const phoneInput = page.getByLabel('Telefon salonu');
  await acceptLegalDocuments(page);
  await expect(async () => {
    await salonNameInput.fill(SALON_NAME);
    await nailsTile.check();
    await phoneInput.fill(SALON_PHONE);
    await expect(salonNameInput).toHaveValue(SALON_NAME, { timeout: 1000 });
    await expect(nailsTile).toBeChecked({ timeout: 1000 });
    await expect(phoneInput).toHaveValue(SALON_PHONE, { timeout: 1000 });
  }).toPass({ timeout: 15000 });
}

test.describe('Panel: konto bez salonu', () => {
  test(
    'rejestracja bez salonu -> /dashboard -> zakladanie salonu -> panel',
    { tag: '@full' },
    async ({ page, baseURL }) => {
      const origin = baseURL ?? 'http://localhost:3000';
      const email = process.env.E2E_INVITED_OWNER_EMAIL?.trim();
      if (!email) {
        expect(process.env.CI, 'CI: brak E2E_INVITED_OWNER_EMAIL (adres z listy bety)').toBeFalsy();
        test.skip(true, 'Brak E2E_INVITED_OWNER_EMAIL: adresu z listy BETA_ALLOWED_OWNER_EMAILS serwera');
        return;
      }

      // 1. Konto bez salonu, sesja w ciasteczkach kontekstu strony. Adres jest
      //    stały (z listy bety): przy ponownej próbie konto już istnieje —
      //    wtedy logowanie tym samym hasłem.
      const signUp = await page.request.post('/api/auth/sign-up/email', {
        data: { name: 'Bez Salonu E2E', email, password: PASSWORD },
        headers: { Origin: origin },
      });
      if (signUp.status() !== 200) {
        const signIn = await page.request.post('/api/auth/sign-in/email', {
          data: { email, password: PASSWORD },
          headers: { Origin: origin },
        });
        expect(signIn.status(), 'rejestracja albo logowanie konta testu').toBe(200);
      }

      const createHeading = page.getByRole('heading', { name: 'Załóżmy Twój salon' });
      const sidebar = page.locator('aside[aria-label="Panel nawigacyjny"]');
      const clientLink = page.getByRole('link', { name: /Jestem klientem/ });

      // Ponowienie (--retries=1) albo kolejny przebieg na tej samej bazie: konto
      // ze stałego adresu mogło już założyć salon w poprzedniej próbie (porażka
      // dopiero po kroku 3). Wtedy kroków 2–3 nie da się powtórzyć — sprawdzamy
      // tylko stan końcowy (krok 4): panel zamiast zakładania salonu.
      if (signUp.status() !== 200) {
        await page.goto(LAST_PANEL_PATH, { waitUntil: 'load' });
        await expect(sidebar.or(createHeading).first()).toBeVisible({ timeout: 15000 });
        if (await sidebar.isVisible()) {
          await expect(createHeading).toHaveCount(0);
          await expect(clientLink).toHaveCount(0);
          await expect(page).toHaveURL(pathRegExp(LAST_PANEL_PATH));
          return;
        }
      }

      // 2. /dashboard i dowolna podstrona: tylko zakładanie salonu, bez przekierowania.
      for (const path of PANEL_PATHS) {
        await page.goto(path, { waitUntil: 'load' });
        await expect(page).toHaveURL(pathRegExp(path));
        await expect(createHeading).toBeVisible({ timeout: 15000 });
        await expect(sidebar).toHaveCount(0);
        // Katalog salonów zamrożony: klient trafia do „Moich wizyt”.
        await expect(clientLink).toHaveAttribute('href', '/appointments');
      }

      // 3. Założenie salonu: nazwa, branża i telefon wymagane, bez wyboru planu
      //    (plan okresu próbnego ustawia serwer). Pola akceptacji regulaminu
      //    i DPA są tylko po publikacji dokumentów — zaznaczamy wszystkie, które są.
      const createButton = page.getByRole('button', { name: 'Zakładam salon' });
      await fillSetupScreen(page);

      const createResponse = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/register-subscription'
      );
      await createButton.click();
      expect((await createResponse).status(), 'zalozenie salonu').toBe(200);

      // 4. Twarde przejście do kreatora (flaga włączona): ekran godzin, bez
      //    paska bocznego panelu.
      const wizard = page.getByTestId('wizard-start');
      await expect(page).toHaveURL(pathRegExp('/dashboard/start'), { timeout: 30000 });
      await expect(wizard).toBeVisible({ timeout: 30000 });
      await expect(page.getByRole('heading', { name: 'Kiedy przyjmujesz?' })).toBeVisible();
      await expect(sidebar).toHaveCount(0);
      await expect(createHeading).toHaveCount(0);

      // 5. Godziny: tydzień pojawia się po wczytaniu pracowników (po hydratacji).
      //    Sobota do 15:00, „Dalej” zapisuje wykonawcę i grafik.
      await expect(page.getByText('Krok 2 z 3 · Godziny')).toBeVisible();
      const saturdayTo = page.getByRole('combobox', { name: 'Sobota, do' });
      await expect(saturdayTo).toHaveValue('14:00', { timeout: 15000 });
      await expect(async () => {
        await saturdayTo.selectOption('15:00');
        await expect(saturdayTo).toHaveValue('15:00', { timeout: 1000 });
      }).toPass({ timeout: 15000 });

      const employeeResponse = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/employees'
      );
      const scheduleResponse = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/work-schedules'
      );
      await page.getByRole('button', { name: 'Dalej' }).click();
      expect((await employeeResponse).status(), 'wykonawca z kreatora').toBe(201);
      const schedule = await scheduleResponse;
      expect(schedule.status(), 'grafik z kreatora').toBe(200);
      const scheduleBody = schedule.request().postDataJSON() as {
        schedules: Array<{ dayOfWeek: number; endTime: string; isDayOff: boolean }>;
      };
      expect(scheduleBody.schedules).toHaveLength(7);
      expect(scheduleBody.schedules.find((d) => d.dayOfWeek === 6)).toMatchObject({ endTime: '15:00', isDayOff: false });

      // 6. Gotowe: link do rezerwacji, „Kopiuj link” (schowek albo podpowiedź
      //    ręcznego kopiowania — zależnie od uprawnień przeglądarki).
      await expect(page.getByRole('heading', { name: 'Twój salon jest gotowy na rezerwacje' })).toBeVisible({
        timeout: 15000,
      });
      await expect(page.getByLabel('Twój link do rezerwacji')).toHaveValue(/\/s\/[^/]+$/, { timeout: 15000 });
      await expect(page.getByTestId('wizard-ready-hours-skipped')).toHaveCount(0);
      await page.getByRole('button', { name: 'Kopiuj link' }).click();
      await expect(
        page.getByRole('button', { name: 'Skopiowano ✓' }).or(page.getByText(/Zaznacz link i skopiuj/))
      ).toBeVisible();
      await expect(page.getByTestId('pwa-install-prompt')).toHaveCount(0);

      // 7. „Przejdź do panelu” → „Dziś” z panelem; kreator nie wraca ani od
      //    razu, ani po ponownym wejściu na /dashboard (ciasteczko pominięcia).
      const exitButton = page.getByRole('button', { name: 'Przejdź do panelu' });
      await exitButton.click();
      await expect(page).toHaveURL(pathRegExp('/dashboard'), { timeout: 15000 });
      await expect(sidebar).toBeVisible({ timeout: 30000 });
      await expect(wizard).toHaveCount(0);
      await expect(createHeading).toHaveCount(0);
      await expect(clientLink).toHaveCount(0);

      await page.goto('/dashboard', { waitUntil: 'load' });
      await expect(page).toHaveURL(pathRegExp('/dashboard'));
      await expect(sidebar).toBeVisible({ timeout: 15000 });
      await expect(wizard).toHaveCount(0);
    }
  );

  test(
    'konto spoza listy bety -> zakladanie salonu -> 403 i komunikat o zaproszeniu',
    { tag: '@full' },
    async ({ page, baseURL }) => {
      const origin = baseURL ?? 'http://localhost:3000';
      const email = `not-invited-e2e-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;

      const signUp = await page.request.post('/api/auth/sign-up/email', {
        data: { name: 'Bez Zaproszenia E2E', email, password: PASSWORD },
        headers: { Origin: origin },
      });
      expect(signUp.status(), 'rejestracja konta testu').toBe(200);

      await page.goto('/dashboard', { waitUntil: 'load' });
      await expect(page.getByRole('heading', { name: 'Załóżmy Twój salon' })).toBeVisible({ timeout: 15000 });

      const createButton = page.getByRole('button', { name: 'Zakładam salon' });
      await fillSetupScreen(page);

      const createResponse = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/register-subscription'
      );
      await createButton.click();
      expect((await createResponse).status(), 'zalozenie salonu poza lista bety').toBe(403);

      await expect(page.getByText(/tylko na zaproszenie/)).toBeVisible({ timeout: 15000 });
      await expect(page.locator('aside[aria-label="Panel nawigacyjny"]')).toHaveCount(0);
    }
  );
});