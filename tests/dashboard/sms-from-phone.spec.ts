import { TEST_PHONE_NUMBERS } from '../../src/lib/test-phone';
import { E2E_MARKER, e2eNotes } from '../e2e-cleanup';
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
//
// Odwołanie i przeniesienie w kalendarzu przy trybie „Z telefonu salonu” →
// osobny komunikat z linkiem sms: i treścią (odwołanie / nowy termin).
//
// Pulpit: wizyta jutro trafia na kartę „SMS do wysłania”, a po „Wysłane”
// znika (także po przeładowaniu — stan z serwera, reminder_sent_at). Edycja
// z tym samym startem jej nie przywraca; przeniesienie na nową godzinę tak.
//
// Izolacja trybu: `smsMode` to globalne ustawienie salonu seeda. Ten spec
// ustawia je jawnie na początku każdego testu i przywraca „off” w afterEach,
// testy idą po kolei (serial). Inne spec-e nie zależą od tego stanu: fixture
// (tests/fixtures.ts) podaje ich stronom tryb „off”, a tu włączamy prawdziwy
// odczyt (`realSmsMode`). Nowy spec nie może zakładać, że w bazie jest „off”.
// ---------------------------------------------------------------------------

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const SEED_CLIENT_ID = '00000000-0000-4000-8000-c10000000001'; // Maria Kaczmarek, +48 000 600 701
const SEED_CLIENT_PHONE = '+48000600701';
const SEED_SERVICE_ID = '00000000-0000-4000-8000-5e0000000001'; // Strzyzenie damskie, 60 min
const API_EMPLOYEE_ID = '00000000-0000-4000-8000-e00000000002'; // Marta Nowak
// Godzina i dzień, których nie używają inne spec-e (pojutrze, 17:00).
const SMS_DAY_OFFSET = 2;
const SMS_TIME = '17:00';
// Wizyta jutro dla karty „SMS do wysłania” (godzina bez wizyt innych spec-ów jutro).
const OUTBOX_DAY_OFFSET = 1;
const OUTBOX_TIME = '13:00';
const NOTES = e2eNotes('sms z telefonu');

const SLOT_MINUTES = 30;
const SMS_CANCELLED_TITLE = 'Wyślij klientowi SMS o odwołaniu';
const SMS_RESCHEDULED_TITLE = 'Wyślij klientowi SMS o nowym terminie';
const SENDER_NOTICE = 'SMS wyjdzie z Twojego telefonu lub połączonego z nim urządzenia.';

type ApiAppointment = { id: string; status: string; notes: string | null };

function dayInWarsaw(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw' }).format(d); // YYYY-MM-DD
}

async function csrfHeaders(page: Page): Promise<Record<string, string>> {
  const token = (await page.context().cookies()).find((c) => c.name === 'csrf-token')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(token) };
}

function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60000).toISOString();
}

/**
 * Anuluje pozostałości [E2E] po przerwanym przebiegu w tym samym terminie.
 * Wizyty bez znacznika nie rusza — wtedy test pada z opisem, zamiast po cichu
 * odwołać cudzą wizytę (jak clearE2eLeftovers w calendar-drag-drop.spec.ts).
 */
async function freeSlot(page: Page, startIso: string, endIso: string) {
  const params = new URLSearchParams({ salonId: SALON_ID, startDate: startIso, endDate: endIso, employeeId: API_EMPLOYEE_ID });
  const res = await page.request.get(`/api/appointments?${params}`);
  const body = await res.text();
  expect(res.status(), `lista wizyt w terminie: ${body}`).toBe(200);
  const list = (JSON.parse(body) as { data?: ApiAppointment[] }).data ?? [];
  const headers = await csrfHeaders(page);
  for (const a of list) {
    if (a.status === 'cancelled') continue;
    expect(a.notes?.startsWith(E2E_MARKER), `termin ${startIso} zajęty przez wizytę spoza E2E (${a.id})`).toBe(true);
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

/** Tryb zapisany przez API i potwierdzony odczytem — jawny stan na start testu. */
async function enableSmsMode(page: Page) {
  const res = await setSmsMode(page, 'phone');
  expect(res.status(), `tryb SMS phone: ${await res.text()}`).toBe(200);
  const mode = await page.request.get('/api/salon/sms-mode');
  expect((JSON.parse(await mode.text()) as { data: { smsMode: string } }).data.smsMode).toBe('phone');
}

/** Wizyta klientki seeda u Marty Nowak przez API; zwraca id. */
async function createSeedAppointment(page: Page, startIso: string): Promise<string> {
  const created = await page.request.post('/api/appointments', {
    headers: await csrfHeaders(page),
    data: {
      salonId: SALON_ID, employeeId: API_EMPLOYEE_ID, clientId: SEED_CLIENT_ID, serviceId: SEED_SERVICE_ID,
      startTime: startIso, endTime: addMinutes(startIso, 60), notes: NOTES,
    },
  });
  const createdBody = await created.text();
  expect(created.status(), `założenie wizyty przez API: ${createdBody}`).toBe(201);
  return (JSON.parse(createdBody) as { data: { id: string } }).data.id;
}

/**
 * Kalendarz na dniu wizyty (dziś + SMS_DAY_OFFSET w przeglądarce). Zegar
 * przeglądarki stoi (jak w calendar-drag-drop.spec.ts), więc dzień liczony
 * w teście i dzień otwarty w kalendarzu nie rozjadą się tuż przed północą.
 */
async function openCalendarOnSmsDay(page: Page): Promise<string> {
  await page.clock.setFixedTime(new Date());
  await page.goto('/dashboard/calendar', { waitUntil: 'load' });
  await expect(page.getByTestId('new-appointment-btn')).toBeVisible({ timeout: 30000 });
  const day = await page.evaluate((offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, SMS_DAY_OFFSET);
  return day;
}

/** Strzałka "dalej" obok "Dzisiaj" (ikona bez nazwy, jak w calendar-drag-drop.spec.ts). */
async function goForwardDays(page: Page, days: number) {
  for (let i = 0; i < days; i++) {
    await page.getByRole('button', { name: 'Dzisiaj', exact: true }).locator('xpath=following-sibling::button[1]').click();
  }
}

/** Komunikat sonnera z przyciskami SMS: link sms: z numerem klientki seeda; zwraca treść. */
async function expectSmsToast(page: Page, title: string): Promise<string> {
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: title });
  await expect(toast, `komunikat „${title}”`).toBeVisible({ timeout: 15000 });
  const open = toast.getByTestId('sms-from-phone-open');
  await expect(open).toHaveAttribute('href', new RegExp(`^sms:\\${SEED_CLIENT_PHONE}\\?`));
  await expect(toast.getByTestId('sms-from-phone-sender')).toHaveText(SENDER_NOTICE);
  await expect(toast).not.toContainText(/MyHelper/i);
  const href = (await open.getAttribute('href')) ?? '';
  return decodeURIComponent(href.split('&body=')[1] ?? '');
}

test.describe('SMS z telefonu salonu', () => {
  test.use({ timezoneId: 'Europe/Warsaw', permissions: ['clipboard-read', 'clipboard-write'], realSmsMode: true });
  // Wspólny, globalny tryb salonu: testy tego pliku po kolei, każdy ustawia go sam.
  test.describe.configure({ mode: 'serial' });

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

    const id = await createSeedAppointment(page, startIso);
    appointmentId = id;

    // 3. Szczegóły wizyty: link sms: z treścią (bez klikania w link).
    await page.goto(`/dashboard/appointments/${id}`, { waitUntil: 'load' });
    const open = page.getByTestId('sms-from-phone-open');
    await expect(open).toBeVisible({ timeout: 30000 });
    await expect(open).toHaveAttribute('href', /^sms:/);
    const href = (await open.getAttribute('href')) ?? '';
    expect(href.startsWith(`sms:${SEED_CLIENT_PHONE}?`)).toBe(true);
    expect(href).toContain('body=');
    await expect(page.getByTestId('sms-from-phone-sender')).toHaveText(SENDER_NOTICE);

    // 4. „Kopiuj treść” → toast (po hydracji przycisk ma handler).
    await expect(async () => {
      await page.getByTestId('sms-from-phone-copy').click();
      await expect(page.getByText('Skopiowano treść SMS').first()).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 15000 });
  });

  test('odwołanie w kalendarzu → komunikat z SMS o odwołaniu', { tag: '@smoke' }, async ({ page }) => {
    await enableSmsMode(page);
    const day = await openCalendarOnSmsDay(page);
    const startIso = await page.evaluate((l) => new Date(l).toISOString(), `${day}T${SMS_TIME}:00`);
    await freeSlot(page, startIso, addMinutes(startIso, 60));
    const id = await createSeedAppointment(page, startIso);
    appointmentId = id;

    await page.reload({ waitUntil: 'load' });
    await expect(page.getByTestId('new-appointment-btn')).toBeVisible({ timeout: 30000 });
    await goForwardDays(page, SMS_DAY_OFFSET);
    const card = page.locator(`[data-event-id="${id}"]`);
    await expect(card, 'wizyta w kalendarzu').toBeVisible({ timeout: 15000 });

    await card.getByTestId('cancel-event-btn').click();
    const dialog = page.getByTestId('cancel-appointment-dialog');
    await expect(dialog).toBeVisible({ timeout: 10000 });
    const confirm = dialog.getByTestId('confirm-cancel-btn');
    await expect(confirm).toBeEnabled({ timeout: 15000 });
    const deleted = page.waitForResponse((r) => r.url().includes(`/api/appointments/${id}`) && r.request().method() === 'DELETE');
    await confirm.click();
    const delRes = await deleted;
    expect(delRes.status(), `DELETE odwołania: ${await delRes.text()}`).toBe(200);
    // Wizyta już odwołana — afterEach nie anuluje jej drugi raz.
    appointmentId = null;

    const body = await expectSmsToast(page, SMS_CANCELLED_TITLE);
    expect(body).toContain('została odwołana');
    expect(body).toContain(`godz. ${SMS_TIME}`);
  });

  test('przeniesienie w kalendarzu → komunikat z SMS o nowym terminie', { tag: '@smoke' }, async ({ page }) => {
    await enableSmsMode(page);
    const day = await openCalendarOnSmsDay(page);
    const startIso = await page.evaluate((l) => new Date(l).toISOString(), `${day}T${SMS_TIME}:00`);
    // Wizyta 17:00–18:00, przeniesienie o 2 sloty: 18:00–19:00.
    await freeSlot(page, startIso, addMinutes(startIso, 120));
    const id = await createSeedAppointment(page, startIso);
    appointmentId = id;

    await page.reload({ waitUntil: 'load' });
    await expect(page.getByTestId('new-appointment-btn')).toBeVisible({ timeout: 30000 });
    await goForwardDays(page, SMS_DAY_OFFSET);
    const card = page.locator(`[data-event-id="${id}"]`);
    await expect(card, 'wizyta w kalendarzu').toBeVisible({ timeout: 15000 });
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));

    // Natywne HTML5 DnD myszą jak w calendar-drag-drop.spec.ts: chwyt 10 px pod
    // górną krawędzią karty, upuszczenie 2 sloty niżej (termin z przesunięcia karty).
    const slot = page.locator(`[data-employee-id="${API_EMPLOYEE_ID}"][data-time="${startIso}"]`);
    const slotBox = (await slot.boundingBox())!;
    const box = (await card.boundingBox())!;
    expect(box, 'karta wizyty ma wymiary na ekranie').not.toBeNull();
    const from = { x: box.x + 16, y: box.y + 10 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x, from.y + 5, { steps: 2 });
    await expect(card, 'przeciąganie karty się zaczęło').toHaveClass(/opacity-50/);
    await page.mouse.move(from.x, from.y + 2 * slotBox.height, { steps: 10 });
    await page.mouse.up();

    const newStart = addMinutes(startIso, 2 * SLOT_MINUTES);
    const dialog = page.getByRole('dialog', { name: 'Potwierdź zmianę terminu' });
    await expect(dialog, 'okno potwierdzenia po upuszczeniu').toBeVisible({ timeout: 10000 });
    const put = page.waitForResponse((r) => r.url().endsWith(`/api/appointments/${id}`) && r.request().method() === 'PUT');
    await dialog.getByRole('button', { name: 'Potwierdź zmianę' }).click();
    const putRes = await put;
    expect(putRes.status(), `PUT przeniesienia: ${await putRes.text()}`).toBe(200);
    expect(JSON.parse(putRes.request().postData() ?? '{}').startTime, 'nowy termin w PUT').toBe(newStart);

    const body = await expectSmsToast(page, SMS_RESCHEDULED_TITLE);
    expect(body).toContain('nowy termin:');
    const newHHMM = await page.evaluate((i) => new Date(i).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }), newStart);
    expect(body).toContain(`godz. ${newHHMM}`);
  });

  test('pulpit: wizyta jutro w „SMS do wysłania”, po „Wysłane” znika, po przeniesieniu wraca', { tag: '@smoke' }, async ({ page }) => {
    await enableSmsMode(page);
    const startIso = await page.evaluate((l) => new Date(l).toISOString(), `${dayInWarsaw(OUTBOX_DAY_OFFSET)}T${OUTBOX_TIME}:00`);
    // Koniec zakresu tuż przed końcem wizyty: wizyta innego spec-u stykająca się
    // z naszą (start o pełnej godzinie) nie trafi do sprzątania.
    await freeSlot(page, startIso, addMinutes(startIso, 59));
    const id = await createSeedAppointment(page, startIso);
    appointmentId = id;

    await page.goto('/dashboard', { waitUntil: 'load' });
    const card = page.getByTestId('sms-outbox');
    await expect(card, 'karta „SMS do wysłania”').toBeVisible({ timeout: 30000 });
    const row = card.locator(`[data-testid="sms-outbox-row"][data-appointment-id="${id}"]`);
    await expect(row, 'wizyta jutro na liście').toBeVisible({ timeout: 15000 });
    await expect(row).toContainText(OUTBOX_TIME);
    await expect(row.getByTestId('sms-from-phone-open')).toHaveAttribute('href', new RegExp(`^sms:\\${SEED_CLIENT_PHONE}\\?&body=`));
    await expect(card).not.toContainText(/MyHelper/i);

    // Karta renderuje się dopiero po odczycie trybu w przeglądarce, więc przycisk ma już handler.
    const handled = page.waitForResponse(
      (r) => r.url().endsWith(`/api/appointments/${id}/reminder-sms-handled`) && r.request().method() === 'POST',
    );
    await row.getByTestId('sms-outbox-mark-sent').click();
    const handledRes = await handled;
    expect(handledRes.status(), `„Wysłane”: ${await handledRes.text()}`).toBe(200);
    await expect(row, 'wiersz znika po „Wysłane”').toHaveCount(0);

    // Stan z serwera: po przeładowaniu wizyty nadal nie ma na liście.
    await page.reload({ waitUntil: 'load' });
    await expect(page.getByTestId('sms-outbox-count')).toBeVisible({ timeout: 30000 });
    await expect(page.locator(`[data-testid="sms-outbox-row"][data-appointment-id="${id}"]`)).toHaveCount(0);

    // Edycja z tym samym startem (jak dialog przy samej notatce): wizyta nie wraca.
    const headers = await csrfHeaders(page);
    const endIso = addMinutes(startIso, 60);
    const same = await page.request.put(`/api/appointments/${id}`, {
      headers,
      data: { startTime: startIso, endTime: endIso, notes: NOTES },
    });
    expect(same.status(), `edycja bez zmiany startu: ${await same.text()}`).toBe(200);
    await page.reload({ waitUntil: 'load' });
    await expect(page.getByTestId('sms-outbox-count')).toBeVisible({ timeout: 30000 });
    await expect(page.locator(`[data-testid="sms-outbox-row"][data-appointment-id="${id}"]`)).toHaveCount(0);

    // Przeniesienie: nowy start w obrębie własnego terminu (13:15–14:00), więc
    // bez kolizji z wizytami innych spec-ów jutro. Przypomnienie o dawnej
    // godzinie nie dotyczy nowej — wizyta wraca na listę.
    const movedStart = addMinutes(startIso, 15);
    const moved = await page.request.put(`/api/appointments/${id}`, {
      headers,
      data: { startTime: movedStart, endTime: endIso },
    });
    expect(moved.status(), `przeniesienie: ${await moved.text()}`).toBe(200);
    await page.reload({ waitUntil: 'load' });
    const movedRow = page.locator(`[data-testid="sms-outbox-row"][data-appointment-id="${id}"]`);
    await expect(movedRow, 'wizyta po przeniesieniu znowu na liście').toBeVisible({ timeout: 30000 });
    const movedHHMM = await page.evaluate((i) => new Date(i).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }), movedStart);
    await expect(movedRow).toContainText(movedHHMM);
  });
});
