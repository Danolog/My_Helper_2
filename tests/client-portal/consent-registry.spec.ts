import * as path from 'path';
import { TEST_PHONE } from '../../src/lib/test-phone';
import { decideCleanupTarget, e2eGuestName, guardedCleanupClient, resolveCleanupUrl } from '../e2e-cleanup';
import { test, expect } from '../fixtures';
import type { Browser } from '@playwright/test';

// Rejestr zgód: pole „Chcę dostawać wiadomości o wolnych terminach w tym salonie”
// w podsumowaniu rezerwacji i strona wypisania `/wypisz/<token>` bez logowania.
// Flaga CONSENT_REGISTRY jest włączona w zadaniu smoke quality-gate.
//
// Dane: scripts/seed-test.ts — salon "Beauty Studio Demo", jedyna para usługa–pracownik
// z przypisaniem i grafikiem 08:00–20:00 na każdy dzień (E2E_DEPOSIT; zadatki są
// wyłączone w kodzie, więc rezerwacja idzie zwykłą ścieżką i pole zgody jest widoczne).
//
// Zapis do bazy: wizyta gościa (anulowana w afterEach, usuwana przez globalTeardown
// po znaczniku [E2E]) oraz karta klienta z numerem TEST_PHONE i wiersze zgody —
// karta jest jedna na numer (kolejne przebiegi biorą tę samą kartę), a zgoda kończy
// test wycofana linkiem. Token wypisania czytamy z bazy serwera testów tym samym
// adresem i strażnikiem hosta co globalTeardown (tests/e2e-cleanup.ts); zapytanie tylko czyta.

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const SALON_NAME = 'Beauty Studio Demo';
const SERVICE_ID = '00000000-0000-4000-8000-5e0000000004';
const EMPLOYEE_ID = '00000000-0000-4000-8000-e00000000003';
const TEST_PHONE_E164 = '+48000600700';
const GUEST_NAME = e2eGuestName('Zgoda');
const CONSENT_LABEL = 'Chcę dostawać wiadomości o wolnych terminach w tym salonie';

type CreatedAppointmentJson = { success: boolean; data?: { id?: string }; error?: string };

function tomorrowInWarsaw(): string {
  const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(d); // YYYY-MM-DD
}

/** Anuluje wizyty jako właściciel salonu (portal biegnie bez sesji właściciela). */
async function cancelAsOwner(browser: Browser, baseURL: string, appointmentIds: string[]) {
  const context = await browser.newContext({ storageState: 'tests/.auth/owner.json', baseURL });
  try {
    const page = await context.newPage();
    await page.goto('/dashboard', { waitUntil: 'domcontentloaded' }); // ustawia ciasteczka CSRF
    const token = (await context.cookies()).find((c) => c.name === 'csrf-token')?.value ?? '';
    for (const id of appointmentIds) {
      const res = await page.request.delete(`/api/appointments/${id}`, { headers: { 'x-csrf-token': decodeURIComponent(token) } });
      expect.soft(res.status(), `sprzątanie: anulowanie wizyty ${id}: ${await res.text()}`).toBe(200);
    }
  } finally {
    await context.close();
  }
}

test.describe('Portal: zgoda na wiadomości o wolnych terminach i wypisanie linkiem', () => {
  test.use({ timezoneId: 'Europe/Warsaw' });

  let createdAppointmentIds: string[] = [];
  test.afterEach(async ({ browser, baseURL }) => {
    const ids = createdAppointmentIds;
    createdAppointmentIds = [];
    if (ids.length > 0) await cancelAsOwner(browser, baseURL!, ids);
  });

  test('gość zaznacza zgodę przy rezerwacji, a link wypisania ją wycofuje (dwa otwarcia, ten sam tekst)', { tag: '@smoke' }, async ({ page }) => {
    const dbUrl = resolveCleanupUrl(process.env, path.resolve(__dirname, '..', '..', '.env.local'));
    const target = decideCleanupTarget(dbUrl);
    if (!target.run) {
      expect(process.env.CI, `CI: test wypisania musi czytać bazę serwera testów (${target.reason})`).toBeFalsy();
      test.skip(true, target.reason);
      return;
    }

    let created: { status: number; json: CreatedAppointmentJson; body: Record<string, unknown> } | null = null;
    await page.route('**/api/appointments', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
      const response = await route.fetch();
      created = { status: response.status(), json: await response.json(), body };
      if (created.json.data?.id) createdAppointmentIds.push(created.json.data.id);
      await route.fulfill({ response });
    });

    await page.goto(`/salons/${SALON_ID}/book`, { waitUntil: 'load' });

    // Hydration: lista usług renderuje się po pobraniu salonu w komponencie klienta.
    const serviceOption = page.getByTestId(`booking-service-option-${SERVICE_ID}`);
    await expect(serviceOption, 'brak usługi z seeda (E2E_DEPOSIT)').toBeVisible({ timeout: 15000 });
    await serviceOption.click();
    await page.getByTestId(`booking-employee-option-${EMPLOYEE_ID}`).click();

    await page.getByTestId('booking-date-input').fill(tomorrowInWarsaw());
    await expect(page.getByTestId('time-slots-grid')).toBeVisible({ timeout: 15000 });
    // Ostatni wolny termin: inne testy smoke biorą pierwszy, więc mniejsze ryzyko kolizji przy 4 workerach.
    const slot = page.locator('[data-testid^="time-slot-"]:not([disabled])').last();
    await expect(slot, 'brak wolnego terminu jutro — sprawdź grafik z seeda (08:00-20:00, 7 dni)').toBeVisible();
    await slot.click();

    const bookButton = page.getByTestId('book-appointment-btn');
    await expect(bookButton).toBeVisible({ timeout: 10000 });

    // Pole zgody: domyślnie niezaznaczone, z nazwą salonu w treści.
    const consentBlock = page.getByTestId('slot-offers-consent');
    await expect(consentBlock).toBeVisible();
    await expect(consentBlock).toContainText(SALON_NAME);
    const consent = page.getByRole('checkbox', { name: CONSENT_LABEL });
    await expect(consent).not.toBeChecked();
    await consent.click();
    await expect(consent).toBeChecked();

    await page.getByPlaceholder(/Twoje imi[eę]/).fill(GUEST_NAME);
    await page.getByPlaceholder('+48 123 456 789').fill(TEST_PHONE);
    await bookButton.click();

    await expect.poll(() => created, { timeout: 15000 }).not.toBeNull();
    expect(created!.status, `POST /api/appointments: ${JSON.stringify(created!.json)}`).toBe(201);
    expect(created!.body.slotOffersConsent, 'formularz wysyła zgodę tylko po zaznaczeniu').toBe(true);
    await expect(page.getByRole('heading', { name: /wizyta zarezerwowana/i })).toBeVisible({ timeout: 10000 });

    // Token aktywnej zgody SMS karty z numerem testowym (zapis zgody jest po zapisie wizyty).
    // Numer na karcie bywa zapisany ze spacjami (karty z panelu), stąd porównanie samych cyfr.
    const sql = await guardedCleanupClient(dbUrl, process.env);
    let token = '';
    try {
      const rows = await sql<{ unsubscribe_token: string }[]>`
        select cc.unsubscribe_token from client_consents cc
        join clients c on c.id = cc.client_id
        where cc.salon_id = ${SALON_ID} and regexp_replace(c.phone, '[^0-9+]', '', 'g') = ${TEST_PHONE_E164}
          and cc.purpose = 'okienka' and cc.channel = 'sms' and cc.withdrawn_at is null
        order by cc.granted_at desc
        limit 1`;
      token = rows[0]?.unsubscribe_token ?? '';
    } finally {
      await sql.end({ timeout: 5 });
    }
    expect(token, 'aktywna zgoda SMS z rezerwacji w client_consents').toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Wypisanie: od razu przy otwarciu, bez logowania; nagłówki bez Referera i bez indeksowania.
    const first = await page.goto(`/wypisz/${token}`, { waitUntil: 'domcontentloaded' });
    expect(first?.status()).toBe(200);
    expect(first?.headers()['referrer-policy'], 'Referrer-Policy strony wypisania').toBe('no-referrer');
    expect(first?.headers()['x-robots-tag'] ?? '', 'X-Robots-Tag strony wypisania').toMatch(/noindex/);
    await expect(page.getByRole('heading', { name: 'Wypisano.' })).toBeVisible();
    const message = page.getByTestId('unsubscribe-message');
    await expect(message).toHaveText(`Nie dostaniesz już wiadomości o wolnych terminach od ${SALON_NAME}.`);
    // Bez danych klienta: ani imienia z formularza, ani numeru.
    await expect(page.locator('body')).not.toContainText(GUEST_NAME);
    await expect(page.locator('body')).not.toContainText('600 700');

    // Drugie otwarcie: ten sam tekst (idempotentne).
    await page.goto(`/wypisz/${token}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Wypisano.' })).toBeVisible();

    const check = await guardedCleanupClient(dbUrl, process.env);
    try {
      const rows = await check<{ withdrawn_source: string | null }[]>`
        select withdrawn_source from client_consents where unsubscribe_token = ${token}`;
      expect(rows.map((r) => r.withdrawn_source)).toEqual(['link']);
    } finally {
      await check.end({ timeout: 5 });
    }
  });

  test('zły token wypisania: jeden tekst bez nazwy salonu', { tag: '@smoke' }, async ({ page }) => {
    for (const token of ['nie-ma-takiego-tokenu', 'A'.repeat(43)]) {
      const res = await page.goto(`/wypisz/${token}`, { waitUntil: 'domcontentloaded' });
      expect(res?.status()).toBe(200);
      await expect(page.getByTestId('unsubscribe-message')).toHaveText(
        'Ten link wypisania nie działa. Sprawdź, czy skopiowano go w całości.'
      );
      await expect(page.getByRole('heading', { name: 'Wypisanie' })).toBeVisible();
      await expect(page.locator('body')).not.toContainText(SALON_NAME);
    }
  });
});
