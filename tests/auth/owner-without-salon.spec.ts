import type { Browser, Page, Response } from '@playwright/test';
import { test, expect } from '../fixtures';
import { acceptLegalDocuments } from '../legal-acceptance';
import { TEST_PHONE } from '../../src/lib/test-phone';

/**
 * Konto bez salonu w panelu: ekran 1 kreatora 4.0 („Załóżmy Twój salon”)
 * zamiast przekierowania. Flaga ONBOARDING_WIZARD w CI włączona (krok E2E
 * w quality-gate.yml): po założeniu salonu twarde przejście
 * (window.location.replace) do kreatora /dashboard/start: ekran „Godziny”
 * zapisuje wykonawcę i tydzień (POST /api/employees, POST /api/work-schedules),
 * ekran „Usługi” zapisuje 4 pozycje z listy Paznokci (POST /api/services po
 * jednej, cena z przecinkiem znormalizowana), ekran „Gotowe” pokazuje link do
 * rezerwacji i zostaje po odświeżeniu, a ten link otwarty przez klientkę bez
 * konta pokazuje zapisaną usługę i wolne terminy w godzinach z ekranu 2. „Przejdź do panelu” ustawia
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

/** Najbliższa sobota po dzisiejszym dniu w Warszawie (YYYY-MM-DD), nigdy dzisiaj. */
function nextSaturdayInWarsaw(): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  const daysAhead = (6 - date.getUTCDay() + 7) % 7 || 7;
  date.setUTCDate(date.getUTCDate() + daysAhead);
  return date.toISOString().slice(0, 10);
}

/**
 * Link z „Gotowe” otwarty przez klientkę bez konta (osobny kontekst, bez sesji
 * właściciela): `/s/<slug>` → strona salonu → rezerwacja. Usługa z kreatora
 * jest na liście, przypisana do osoby z ekranu 2 (zapis bez employeeIds),
 * a w sobotę są wolne terminy do 15:00 (godziny z ekranu 2; domyślnie 14:00).
 * Dane salonu na stronie rezerwacji mogą być w pamięci podręcznej do 30 s —
 * cały przebieg ponawiany do 35 s.
 */
async function expectFreeSlotsFromBookingLink(browser: Browser, origin: string, bookingPath: string, serviceName: string) {
  const context = await browser.newContext({ baseURL: origin, timezoneId: 'Europe/Warsaw' });
  try {
    const guest = await context.newPage();
    await guest.goto(bookingPath, { waitUntil: 'load' });
    await expect(guest).toHaveURL(/\/salons\/[^/]+$/, { timeout: 15000 });
    const salonPath = new URL(guest.url()).pathname;
    const saturday = nextSaturdayInWarsaw();

    await expect(async () => {
      await guest.goto(`${salonPath}/book`, { waitUntil: 'load' });
      const service = guest.locator('[data-testid^="booking-service-option-"]').filter({ hasText: serviceName });
      await expect(service, `usługa „${serviceName}” na stronie rezerwacji`).toBeVisible({ timeout: 5000 });
      await service.getByText(serviceName, { exact: true }).click();
      const employee = guest.locator('[data-testid^="booking-employee-option-"]');
      await expect(employee, 'usługa przypisana do osoby z ekranu 2').toHaveCount(1, { timeout: 5000 });
      await employee.click();
      await guest.getByTestId('booking-date-input').fill(saturday);
      await expect(guest.getByTestId('time-slots-grid')).toBeVisible({ timeout: 5000 });
      // 60 min: ostatni wolny termin 14:00 tylko przy końcu pracy 15:00 z ekranu 2.
      await expect(guest.getByTestId('time-slot-14:00')).toBeVisible({ timeout: 1000 });
      await expect(guest.getByTestId('time-slot-14:15')).toHaveCount(0);
    }).toPass({ timeout: 35000 });
  } finally {
    await context.close();
  }
}

/**
 * Wypełnia ekran 1 (nazwa, branża — domyślnie „Paznokcie”, telefon) i akceptuje
 * dokumenty. Wpis i klik przed hydratacją przepadają: ponawiane, aż pola
 * trzymają wartości.
 */
async function fillSetupScreen(page: Page, industry = 'Paznokcie') {
  const salonNameInput = page.getByLabel('Nazwa salonu');
  const nailsTile = page.getByRole('radio', { name: industry });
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
  // Dwa pierwsze testy dzielą jedno konto z listy bety: zawsze po kolei w jednym
  // procesie, także przy fullyParallel. Tryb 'default' (nie 'serial'): porażka
  // jednego nie pomija drugiego, a każdy sam ustala stan konta i salonu.
  test.describe.configure({ mode: 'default' });

  test(
    'rejestracja bez salonu -> /dashboard -> zakladanie salonu -> panel',
    { tag: '@full' },
    async ({ page, baseURL, browser }) => {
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

      // 6. Usługi (Paznokcie, „Z listy”): 4 pierwsze pozycje zaznaczone, ceny
      //    puste — wpisujemy (jedna z przecinkiem). „Dodaj usługi (4)” zapisuje
      //    je po jednej, bez employeeIds (trasa przypisze jedynego wykonawcę).
      await expect(page.getByRole('heading', { name: 'Co oferujesz?' })).toBeVisible({ timeout: 15000 });
      await expect(page.getByText('Krok 3 z 3 · Usługi')).toBeVisible();
      await expect(page.getByRole('radio', { name: 'Z listy' })).toBeChecked({ timeout: 15000 });
      await expect(page.getByTestId('wizard-services-hours-missing')).toHaveCount(0);
      const prices = [
        ['Manicure hybrydowy', '120,50'],
        ['Manicure klasyczny', '70'],
        ['Uzupełnienie żelu', '150'],
        ['Pedicure hybrydowy', '140'],
      ] as const;
      for (const [name, price] of prices) {
        const priceInput = page.getByRole('textbox', { name: `Cena: ${name}` });
        await expect(async () => {
          await priceInput.fill(price);
          await expect(priceInput).toHaveValue(price, { timeout: 1000 });
        }).toPass({ timeout: 15000 });
      }

      const servicePosts: Array<{ status: number; body: Record<string, unknown> }> = [];
      const collectServicePost = (r: Response) => {
        if (r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/services') {
          servicePosts.push({ status: r.status(), body: r.request().postDataJSON() as Record<string, unknown> });
        }
      };
      page.on('response', collectServicePost);
      await page.getByRole('button', { name: 'Dodaj usługi (4)' }).click();

      // 7. Gotowe: link do rezerwacji, „Kopiuj link” (schowek albo podpowiedź
      //    ręcznego kopiowania — zależnie od uprawnień przeglądarki).
      const readyHeading = page.getByRole('heading', { name: 'Twój salon jest gotowy na rezerwacje' });
      await expect(readyHeading).toBeVisible({ timeout: 30000 });
      page.off('response', collectServicePost);
      expect(servicePosts.map((p) => p.status), 'usługi z kreatora').toEqual([201, 201, 201, 201]);
      expect(servicePosts.map((p) => p.body.name)).toEqual(prices.map(([name]) => name));
      expect(servicePosts[0]?.body).toMatchObject({ basePrice: 120.5, baseDuration: 60 });
      expect(servicePosts.some((p) => 'employeeIds' in p.body)).toBe(false);

      // Odświeżenie na „Gotowe” zostaje na „Gotowe”.
      await expect(page).toHaveURL(/krok=gotowe/);
      await page.reload({ waitUntil: 'load' });
      await expect(readyHeading).toBeVisible({ timeout: 30000 });
      await expect(page.getByLabel('Twój link do rezerwacji')).toHaveValue(/\/s\/[^/]+$/, { timeout: 15000 });
      await expect(page.getByTestId('wizard-ready-hours-skipped')).toHaveCount(0);
      await page.getByRole('button', { name: 'Kopiuj link' }).click();
      await expect(
        page.getByRole('button', { name: 'Skopiowano ✓' }).or(page.getByText(/Zaznacz link i skopiuj/))
      ).toBeVisible();
      await expect(page.getByTestId('pwa-install-prompt')).toHaveCount(0);

      // 7a. Link z „Gotowe” u klientki: usługa z kreatora i wolne terminy
      //     w godzinach z ekranu 2 (ponawianie do 35 s).
      const bookingLink = await page.getByLabel('Twój link do rezerwacji').inputValue();
      await expectFreeSlotsFromBookingLink(browser, origin, new URL(bookingLink).pathname, prices[0][0]);

      // 8. „Przejdź do panelu” → „Dziś” z panelem; kreator nie wraca ani od
      //    razu, ani po ponownym wejściu na /dashboard (salon ma już usługi).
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
    'kreator: branza „Inne” -> usługi recznie -> Gotowe',
    { tag: '@full' },
    async ({ page, baseURL }) => {
      const origin = baseURL ?? 'http://localhost:3000';
      const email = process.env.E2E_INVITED_OWNER_EMAIL?.trim();
      if (!email) {
        expect(process.env.CI, 'CI: brak E2E_INVITED_OWNER_EMAIL (adres z listy bety)').toBeFalsy();
        test.skip(true, 'Brak E2E_INVITED_OWNER_EMAIL: adresu z listy BETA_ALLOWED_OWNER_EMAILS serwera');
        return;
      }

      // Jedno konto z listy bety na bazę: zwykle salon założył już test wyżej
      // (Paznokcie) — wtedy branża zmieniana na „Inne” przez PUT salonu.
      // Bez salonu (np. test wyżej padł przed założeniem) — zakładamy go z „Inne”.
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

      const mine = await page.request.get('/api/salons/mine');
      expect(mine.status(), 'odczyt salonu konta testu').toBe(200);
      const salon = ((await mine.json()) as { salon: { id: string; name: string } | null }).salon;
      if (salon) {
        // Zapis przez API przechodzi przez CSRF w proxy: najpierw strona panelu
        // (ustawia ciasteczko csrf-token), potem token w nagłówku.
        await page.goto('/dashboard', { waitUntil: 'domcontentloaded' });
        const csrfToken = (await page.context().cookies()).find((c) => c.name === 'csrf-token')?.value ?? '';
        expect(csrfToken, 'ciasteczko csrf-token po wejściu na panel').not.toBe('');
        const update = await page.request.put(`/api/salons/${salon.id}`, {
          data: { name: salon.name, industryType: null },
          headers: { Origin: origin, 'x-csrf-token': decodeURIComponent(csrfToken) },
        });
        expect(update.status(), 'zmiana branży na „Inne”').toBe(200);
      } else {
        await page.goto('/dashboard', { waitUntil: 'load' });
        await expect(page.getByRole('heading', { name: 'Załóżmy Twój salon' })).toBeVisible({ timeout: 15000 });
        await fillSetupScreen(page, 'Inne');
        const createResponse = page.waitForResponse(
          (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/register-subscription'
        );
        await page.getByRole('button', { name: 'Zakładam salon' }).click();
        expect((await createResponse).status(), 'zalozenie salonu z branza Inne').toBe(200);
        await expect(page).toHaveURL(pathRegExp('/dashboard/start'), { timeout: 30000 });
      }

      // Kreator otwarty ręcznie: ekran startowy zależy od tego, co salon już ma
      // (godziny, usługi). Do ekranu „Usługi” przez „Ustawię później” albo „Wstecz”.
      await page.goto('/dashboard/start', { waitUntil: 'load' });
      const servicesHeading = page.getByRole('heading', { name: 'Co oferujesz?' });
      const hoursList = page.getByRole('list', { name: 'Godziny pracy' });
      const readyHeading = page.getByRole('heading', { name: 'Twój salon jest gotowy na rezerwacje' });
      await expect(servicesHeading.or(hoursList).or(readyHeading).first()).toBeVisible({ timeout: 30000 });
      if (await hoursList.isVisible()) {
        await page.getByRole('button', { name: 'Ustawię później' }).click();
      } else if (await readyHeading.isVisible()) {
        await page.getByRole('button', { name: 'Wstecz' }).click();
      }
      await expect(servicesHeading).toBeVisible({ timeout: 15000 });

      // „Inne”: od razu „Ręcznie”, bez przełącznika i bez listy branży.
      await expect(
        page.getByText('Wpisz usługi, na które klientki mogą się umawiać. Wystarczy jedna — resztę dodasz później.')
      ).toBeVisible({ timeout: 15000 });
      await expect(page.getByRole('radio')).toHaveCount(0);
      const nameInputs = page.getByRole('textbox', { name: 'Nazwa usługi' });
      await expect(nameInputs).toHaveCount(1);

      // Nazwa niepowtarzalna: kolejny przebieg na tej samej bazie nie trafia na duplikat.
      const serviceName = `Konsultacja E2E ${Date.now()}`;
      const priceInput = page.getByRole('textbox', { name: `Cena: ${serviceName}` });
      await expect(async () => {
        await nameInputs.first().fill(serviceName);
        await expect(nameInputs.first()).toHaveValue(serviceName, { timeout: 1000 });
        await priceInput.fill('80');
        await expect(priceInput).toHaveValue('80', { timeout: 1000 });
      }).toPass({ timeout: 15000 });

      const serviceResponse = page.waitForResponse(
        (r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/services'
      );
      await page.getByRole('button', { name: 'Dodaj usługi (1)' }).click();
      const created = await serviceResponse;
      expect(created.status(), 'usługa wpisana ręcznie').toBe(201);
      expect(created.request().postDataJSON()).toMatchObject({ name: serviceName, basePrice: 80, baseDuration: 60 });
      await expect(readyHeading).toBeVisible({ timeout: 30000 });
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