import { TEST_PHONE_NUMBERS } from '../../src/lib/test-phone';
import { e2eNotes } from '../e2e-cleanup';
import { test, expect, type Page } from '../fixtures';

// ---------------------------------------------------------------------------
// SMS z telefonu salonu w szczegółach wizyty (właściciel z storageState).
//
// Włączenie trybu „Z telefonu salonu” w ustawieniach powiadomień → wizyta
// klientki seeda z numerem testowym (Maria Kaczmarek, +48 000 600 701) →
// przycisk „Otwórz SMS” ma link sms: z treścią, „Kopiuj treść” daje toast.
// Linku sms: nie klikamy: Playwright na komputerze i tak nic nie otworzy.
// Po teście tryb wraca na „off”, a wizyta jest anulowana (wiersz usuwa
// globalTeardown po znaczniku [E2E] w notes).
// ---------------------------------------------------------------------------

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const SEED_CLIENT_ID = '00000000-0000-4000-8000-c10000000001'; // Maria Kaczmarek, +48 000 600 701
const SEED_CLIENT_PHONE = '+48000600701';
const SEED_SERVICE_ID = '00000000-0000-4000-8000-5e0000000001'; // Strzyzenie damskie, 60 min
const API_EMPLOYEE_ID = '00000000-0000-4000-8000-e00000000002'; // Marta Nowak
// Godzina i dzień, których nie używają inne spec-e (pojutrze, 17:00).
const SMS_DAY_OFFSET = 2;
const SMS_TIME = '17:00';
const NOTES = e2eNotes('sms z telefonu');

type ApiAppointment = { id: string; status: string };

function dayInWarsaw(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(d); // YYYY-MM-DD
}

async function csrfHeaders(page: Page): Promise<Record<string, string>> {
  const token = (await page.context().cookies()).find((c) => c.name === 'csrf-token')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(token) };
}

/** Anuluje pozostałości po przerwanym przebiegu w tym samym terminie. */
async function freeSlot(page: Page, startIso: string, endIso: string) {
  const params = new URLSearchParams({ salonId: SALON_ID, startDate: startIso, endDate: endIso, employeeId: API_EMPLOYEE_ID });
  const res = await page.request.get(`/api/appointments?${params}`);
  const body = await res.text();
  expect(res.status(), `lista wizyt w terminie: ${body}`).toBe(200);
  const list = (JSON.parse(body) as { data?: ApiAppointment[] }).data ?? [];
  const headers = await csrfHeaders(page);
  for (const a of list) {
    if (a.status === 'cancelled') continue;
    const del = await page.request.delete(`/api/appointments/${a.id}`, { headers });
    expect(del.status(), `anulowanie pozostałości ${a.id}: ${await del.text()}`).toBe(200);
  }
}

/** Zapis samego trybu (osobny klucz settingsJson.smsMode; typy powiadomień bez zmian). */
async function setSmsMode(page: Page, smsMode: 'off' | 'phone') {
  return page.request.put(`/api/salons/${SALON_ID}/notification-type-settings`, {
    headers: await csrfHeaders(page),
    data: { smsMode },
  });
}

test.describe('SMS z telefonu salonu', () => {
  test.use({ timezoneId: 'Europe/Warsaw', permissions: ['clipboard-read', 'clipboard-write'] });

  let appointmentId: string | null = null;

  test.afterEach(async ({ page }) => {
    const reset = await setSmsMode(page, 'off');
    expect.soft(reset.status(), `sprzątanie: tryb SMS off: ${await reset.text()}`).toBe(200);

    const id = appointmentId;
    appointmentId = null;
    if (!id) return;
    const res = await page.request.delete(`/api/appointments/${id}`, { headers: await csrfHeaders(page) });
    expect.soft(res.status(), `sprzątanie: anulowanie wizyty ${id}: ${await res.text()}`).toBe(200);
  });

  test('włączenie trybu → link sms: z treścią i kopiowanie w szczegółach wizyty', { tag: '@smoke' }, async ({ page }) => {
    expect(TEST_PHONE_NUMBERS).toContain(SEED_CLIENT_PHONE);

    // 1. Ustawienia → Powiadomienia: tryb „Z telefonu salonu”.
    // Formularz klikamy dopiero po wczytaniu ustawień z bazy: wcześniejszy
    // wybór nadpisałby odczyt (tryb wróciłby na „off” przed zapisem).
    const settingsLoaded = page.waitForResponse(
      (r) => r.url().includes(`/api/salons/${SALON_ID}/notification-type-settings`) && r.request().method() === 'GET',
    );
    await page.goto('/dashboard/settings/notifications', { waitUntil: 'load' });
    expect((await settingsLoaded).status()).toBe(200);
    const phoneOption = page.getByTestId('sms-mode-phone');
    await expect(phoneOption).toBeVisible({ timeout: 30000 });
    // Klik przed hydracją nie zmienia stanu React — ponawiamy do skutku.
    await expect(async () => {
      await phoneOption.check();
      await expect(phoneOption).toBeChecked({ timeout: 1000 });
    }).toPass({ timeout: 15000 });
    const saved = page.waitForResponse(
      (r) => r.url().includes(`/api/salons/${SALON_ID}/notification-type-settings`) && r.request().method() === 'PUT',
    );
    await page.getByTestId('save-channels-settings-btn').click();
    const savedRes = await saved;
    const savedBody = await savedRes.text();
    expect(savedRes.status(), `zapis ustawień: ${savedBody}`).toBe(200);
    expect((JSON.parse(savedBody) as { data: { smsMode?: string } }).data.smsMode, `zapis ustawień: ${savedBody}`).toBe('phone');
    await expect(page.getByTestId('channels-save-success-message')).toBeVisible({ timeout: 15000 });

    const mode = await page.request.get('/api/salon/sms-mode');
    const modeBody = await mode.text();
    expect(mode.status(), `tryb SMS po zapisie: ${modeBody}`).toBe(200);
    expect((JSON.parse(modeBody) as { data: { smsMode: string } }).data.smsMode).toBe('phone');

    // 2. Wizyta klientki z numerem testowym (przez API).
    const startIso = await page.evaluate((l) => new Date(l).toISOString(), `${dayInWarsaw(SMS_DAY_OFFSET)}T${SMS_TIME}:00`);
    const endIso = new Date(new Date(startIso).getTime() + 60 * 60000).toISOString();
    await freeSlot(page, startIso, endIso);

    const created = await page.request.post('/api/appointments', {
      headers: await csrfHeaders(page),
      data: {
        salonId: SALON_ID, employeeId: API_EMPLOYEE_ID, clientId: SEED_CLIENT_ID, serviceId: SEED_SERVICE_ID,
        startTime: startIso, endTime: endIso, notes: NOTES,
      },
    });
    const createdBody = await created.text();
    expect(created.status(), `założenie wizyty przez API: ${createdBody}`).toBe(201);
    const id = (JSON.parse(createdBody) as { data: { id: string } }).data.id;
    appointmentId = id;

    // 3. Szczegóły wizyty: link sms: z treścią (bez klikania w link).
    await page.goto(`/dashboard/appointments/${id}`, { waitUntil: 'load' });
    const open = page.getByTestId('sms-from-phone-open');
    await expect(open).toBeVisible({ timeout: 30000 });
    await expect(open).toHaveAttribute('href', /^sms:/);
    const href = (await open.getAttribute('href')) ?? '';
    expect(href.startsWith(`sms:${SEED_CLIENT_PHONE}?`)).toBe(true);
    expect(href).toContain('body=');
    await expect(page.getByTestId('sms-from-phone-sender')).toHaveText('SMS wyjdzie z numeru tego telefonu.');

    // 4. „Kopiuj treść” → toast (po hydracji przycisk ma handler).
    await expect(async () => {
      await page.getByTestId('sms-from-phone-copy').click();
      await expect(page.getByText('Skopiowano treść SMS').first()).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
  });
});
