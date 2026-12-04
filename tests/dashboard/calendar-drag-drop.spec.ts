import { E2E_MARKER, e2eNotes } from '../e2e-cleanup';
import { test, expect, type Page } from '../fixtures';

// ---------------------------------------------------------------------------
// Kalendarz: przeniesienie wizyty przeciągnięciem (PR #603).
//
// Testy jednostkowe (__tests__/components/CalendarDragDrop.test.tsx) nie liczą
// układu, więc slot pod kursorem sprawdza dopiero prawdziwa przeglądarka:
// natywne HTML5 DnD (page.mouse w Chromium odpala dragstart/dragover/drop),
// prawdziwy PUT /api/appointments/[id] i odczyt z bazy po przeładowaniu.
//
// Dane: wizyta przez API u Marty Nowak (bez grafiku — każda godzina przyjmuje
// upuszczenie), znacznik [E2E] w notes (globalTeardown usuwa wiersz, #175),
// afterEach anuluje. Godziny poza tymi z appointments.spec.ts (08/10/12/14/19).
// ---------------------------------------------------------------------------

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const SEED_CLIENT_ID = '00000000-0000-4000-8000-c10000000001'; // Maria Kaczmarek
const SEED_SERVICE_ID = '00000000-0000-4000-8000-5e0000000001'; // Strzyzenie damskie, 60 min
const EMPLOYEE_ID = '00000000-0000-4000-8000-e00000000002'; // Marta Nowak, bez grafiku
const SLOT_MINUTES = 30;

type ApiAppointment = { id: string; status: string; startTime: string; endTime: string; employeeId: string; notes: string | null };

async function csrfHeaders(page: Page): Promise<Record<string, string>> {
  const token = (await page.context().cookies()).find((c) => c.name === 'csrf-token')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(token) };
}

/**
 * Data lokalna (kontekst = Europe/Warsaw) jutra albo dnia przyszłego tygodnia, liczona w przeglądarce.
 * Zegar przeglądarki stoi (freezeBrowserDate), więc "jutro" i dzień, na którym otwiera się kalendarz,
 * nie rozjadą się przy przebiegu tuż przed północą.
 */
async function localDate(page: Page, which: 'tomorrow' | { nextWeekDay: number }): Promise<string> {
  return page.evaluate((w) => {
    const d = new Date();
    if (w === 'tomorrow') {
      d.setDate(d.getDate() + 1);
    } else {
      // Poniedziałek bieżącego tygodnia (jak getStartOfWeek), +7 dni, + dzień tygodnia (0 = pon)
      const day = d.getDay();
      d.setDate(d.getDate() + (day === 0 ? -6 : 1 - day) + 7 + w.nextWeekDay);
    }
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }, which);
}

/**
 * Zatrzymuje Date w przeglądarce na chwili startu testu (timery chodzą dalej). Dzień liczony raz:
 * kalendarz otwiera się na "dziś" z new Date(), a spec liczy od niego "jutro" i "przyszły tydzień";
 * bez tego przebieg o 23:59:5x czasu warszawskiego mógłby otworzyć kalendarz już na nowym dniu,
 * a strzałka "dalej" przeskoczyłaby o dzień za daleko. Terminy wizyt leżą co najmniej jutro po
 * 15:00, więc serwer z prawdziwym zegarem nadal widzi je w przyszłości.
 */
async function freezeBrowserDate(page: Page) {
  await page.clock.setFixedTime(new Date());
}

async function localToIso(page: Page, local: string): Promise<string> {
  return page.evaluate((l) => new Date(l).toISOString(), local);
}

function addMinutes(iso: string, minutes: number): string {
  return new Date(new Date(iso).getTime() + minutes * 60000).toISOString();
}

/** "HH:MM" z ISO w strefie przeglądarki, jak na karcie wizyty. */
async function hhmm(page: Page, iso: string): Promise<string> {
  return page.evaluate((i) => new Date(i).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' }), iso);
}

async function listActive(page: Page, startIso: string, endIso: string): Promise<ApiAppointment[]> {
  const params = new URLSearchParams({ salonId: SALON_ID, startDate: startIso, endDate: endIso, employeeId: EMPLOYEE_ID });
  const res = await page.request.get(`/api/appointments?${params}`);
  const body = await res.text();
  expect(res.status(), `lista wizyt w terminie: ${body}`).toBe(200);
  return ((JSON.parse(body) as { data?: ApiAppointment[] }).data ?? []).filter((a) => a.status !== 'cancelled');
}

/**
 * Zwalnia termin z pozostałości po przerwanym przebiegu (aktywna wizyta [E2E] dałaby 409).
 * Wizyty bez znacznika nie rusza — wtedy test pada z opisem, zamiast anulować cudzą wizytę.
 */
async function clearE2eLeftovers(page: Page, startIso: string, endIso: string) {
  const headers = await csrfHeaders(page);
  for (const a of await listActive(page, startIso, endIso)) {
    expect(a.notes?.startsWith(E2E_MARKER), `termin ${startIso} zajęty przez wizytę spoza E2E (${a.id})`).toBe(true);
    const del = await page.request.delete(`/api/appointments/${a.id}`, { headers });
    expect(del.status(), `anulowanie pozostałości ${a.id}: ${await del.text()}`).toBe(200);
  }
}

async function createAppointment(page: Page, startIso: string, label: string): Promise<string> {
  const endIso = addMinutes(startIso, 60);
  const res = await page.request.post('/api/appointments', {
    headers: await csrfHeaders(page),
    data: {
      salonId: SALON_ID, employeeId: EMPLOYEE_ID, clientId: SEED_CLIENT_ID, serviceId: SEED_SERVICE_ID,
      startTime: startIso, endTime: endIso, notes: e2eNotes(label),
    },
  });
  const body = await res.text();
  expect(res.status(), `założenie wizyty przez API: ${body}`).toBe(201);
  return (JSON.parse(body) as { data: { id: string } }).data.id;
}

async function getAppointment(page: Page, id: string): Promise<ApiAppointment> {
  const res = await page.request.get(`/api/appointments/${id}`);
  const body = await res.text();
  expect(res.status(), `odczyt wizyty ${id}: ${body}`).toBe(200);
  return (JSON.parse(body) as { data: ApiAppointment }).data;
}

async function openCalendar(page: Page) {
  await page.goto('/dashboard/calendar', { waitUntil: 'domcontentloaded' });
  // Przycisk "Nowa wizyta" renderuje się po hydracji i pobraniu sesji salonu.
  await expect(page.getByTestId('new-appointment-btn')).toBeVisible({ timeout: 30000 });
}

/** Strzałka "dalej" obok "Dzisiaj" (ikona bez nazwy, jak w appointments.spec.ts). */
async function clickNext(page: Page) {
  await page.getByRole('button', { name: 'Dzisiaj', exact: true }).locator('xpath=following-sibling::button[1]').click();
}

/**
 * Natywne HTML5 DnD myszą: chwyt karty grabY px pod jej górną krawędzią (domyślnie 10 px,
 * 16 px od lewej, poza przyciskami w prawym górnym rogu), upuszczenie w punkcie (x, y).
 * Krokowy ruch, żeby Chromium wysłał dragover nad kolumną przed drop.
 */
async function dragCardTo(page: Page, card: ReturnType<Page['locator']>, to: { x: number; y: number }, grabY = 10) {
  // Po zamknięciu okna potwierdzenia Radix zdejmuje pointer-events: none z <body> dopiero po
  // odmontowaniu okna. Wciśnięcie myszy w tej chwili nie trafia w kartę i przeciąganie nie rusza.
  await expect(page.getByRole('dialog'), 'żadne okno nie zasłania kalendarza').toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.body).pointerEvents), { message: '<body> przyjmuje mysz' })
    .not.toBe('none');
  const box = await boxOf(card, 'karta wizyty');
  const from = { x: box.x + 16, y: box.y + grabY };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + 5, { steps: 2 });
  // dragstart doszedł do karty (useDraggable przyciemnia przeciąganą kartę)
  await expect(card, 'przeciąganie karty się zaczęło').toHaveClass(/opacity-50/);
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

/** Potwierdza okno przeniesienia; sprawdza nowy termin w oknie i odpowiedź PUT. */
async function confirmReschedule(page: Page, id: string, newStartHHMM: string, newEndHHMM: string) {
  const dialog = page.getByRole('dialog', { name: 'Potwierdź zmianę terminu' });
  await expect(dialog, 'okno potwierdzenia po upuszczeniu').toBeVisible({ timeout: 10000 });
  await expect(dialog).toContainText(`${newStartHHMM} - ${newEndHHMM}`);
  const put = page.waitForResponse((r) => r.url().endsWith(`/api/appointments/${id}`) && r.request().method() === 'PUT');
  await dialog.getByRole('button', { name: 'Potwierdź zmianę' }).click();
  const res = await put;
  expect(res.status(), `PUT przeniesienia: ${await res.text()}`).toBe(200);
  await expect(dialog).toBeHidden();
}

/**
 * Wymiary elementu po wyrenderowaniu. Kalendarz po przeniesieniu nie robi aktualizacji
 * optymistycznej: karta zostaje w starym miejscu do odpowiedzi GET /api/appointments
 * (fetchAppointments w use-calendar-data.ts), a w widoku tygodnia zmiana dnia przenosi ją
 * do innej kolumny (nowy element). Między tymi chwilami boundingBox() może dać null.
 */
async function boxOf(loc: ReturnType<Page['locator']>, what: string) {
  await expect(loc, what).toBeVisible();
  let box: Awaited<ReturnType<typeof loc.boundingBox>> = null;
  await expect
    .poll(async () => (box = await loc.boundingBox()) !== null, { message: `${what}: wymiary na ekranie` })
    .toBe(true);
  return box!;
}

/** Karta stoi na slocie: jej górna krawędź = górna krawędź slotu (pozycja z układu, nie tylko tekst). */
async function expectCardOnSlot(card: ReturnType<Page['locator']>, slot: ReturnType<Page['locator']>) {
  await expect
    .poll(async () => {
      const [c, s] = await Promise.all([card.boundingBox(), slot.boundingBox()]);
      return c && s ? Math.round(Math.abs(c.y - s.y)) : -1;
    }, { message: 'górna krawędź karty na wysokości docelowego slotu' })
    .toBeLessThanOrEqual(2);
}

/**
 * Karta w kolumnie slotu: środek karty poziomo w granicach slotu. W widoku tygodnia sloty
 * 16:00 środy i czwartku leżą na tej samej wysokości, więc samo expectCardOnSlot przechodzi
 * od razu na starej karcie w środzie, zanim kalendarz pobierze wizyty po PUT.
 */
async function expectCardInSlotColumn(card: ReturnType<Page['locator']>, slot: ReturnType<Page['locator']>, message: string) {
  await expect
    .poll(async () => {
      const [c, s] = await Promise.all([card.boundingBox(), slot.boundingBox()]);
      if (!c || !s) return false;
      const mid = c.x + c.width / 2;
      return mid > s.x && mid < s.x + s.width;
    }, { message })
    .toBe(true);
}

test.describe('Kalendarz — przeniesienie wizyty przeciągnięciem', () => {
  test.use({ timezoneId: 'Europe/Warsaw' });

  let createdIds: string[] = [];
  test.afterEach(async ({ page }) => {
    const ids = createdIds;
    createdIds = [];
    if (ids.length === 0) return;
    const headers = await csrfHeaders(page);
    for (const id of ids) {
      const res = await page.request.delete(`/api/appointments/${id}`, { headers });
      expect.soft(res.status(), `sprzątanie: anulowanie wizyty ${id}: ${await res.text()}`).toBe(200);
    }
  });

  test('widok dnia: przeciągnięcie w dół, także na własną kartę, zmienia godziny', { tag: '@smoke' }, async ({ page }) => {
    await freezeBrowserDate(page);
    await openCalendar(page);
    const day = await localDate(page, 'tomorrow');
    const startIso = await localToIso(page, `${day}T15:00:00`);
    // Wizyta 15:00–16:00, potem 15:30–16:30, 16:30–17:30, na końcu 17:00–18:00
    await clearE2eLeftovers(page, startIso, addMinutes(startIso, 180));
    const id = await createAppointment(page, startIso, 'kalendarz DnD dzień');
    createdIds.push(id);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('new-appointment-btn')).toBeVisible({ timeout: 30000 });
    await clickNext(page);
    const card = page.locator(`[data-event-id="${id}"]`);
    await expect(card, 'wizyta na jutrzejszym kalendarzu').toBeVisible({ timeout: 15000 });
    await expect(card).toHaveAttribute('data-status', 'scheduled');
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));

    const slotAt = (iso: string) => page.locator(`[data-employee-id="${EMPLOYEE_ID}"][data-time="${iso}"]`);
    await expectCardOnSlot(card, slotAt(startIso));

    await test.step('o 1 slot — upuszczenie nad samą kartą (60 min = 2 sloty)', async () => {
      const box = await boxOf(card, 'karta wizyty');
      const slotBox = await boxOf(slotAt(startIso), 'slot startu');
      // Punkt upuszczenia leży na przeciąganej karcie, nie na slocie: kolumna liczy slot z wysokości kursora.
      const to = { x: box.x + 16, y: box.y + 10 + slotBox.height };
      const onCard = await page.evaluate(
        ({ x, y, cardId }) => document.elementFromPoint(x, y)?.closest('[data-event-id]')?.getAttribute('data-event-id') === cardId,
        { x: to.x, y: to.y, cardId: id }
      );
      expect(onCard, 'punkt upuszczenia na karcie wizyty').toBe(true);
      await dragCardTo(page, card, to);

      const newStart = addMinutes(startIso, SLOT_MINUTES);
      await confirmReschedule(page, id, await hhmm(page, newStart), await hhmm(page, addMinutes(newStart, 60)));
      await expect(card).toContainText(`${await hhmm(page, newStart)} - ${await hhmm(page, addMinutes(newStart, 60))}`);
      await expectCardOnSlot(card, slotAt(newStart));
    });

    const midStart = addMinutes(startIso, 3 * SLOT_MINUTES);
    await test.step('o 2 sloty — upuszczenie na wolny slot pod kartą', async () => {
      const box = await boxOf(card, 'karta wizyty');
      const slotBox = await boxOf(slotAt(addMinutes(startIso, SLOT_MINUTES)), 'slot +30 min');
      await dragCardTo(page, card, { x: box.x + 16, y: box.y + 10 + 2 * slotBox.height });

      await confirmReschedule(page, id, await hhmm(page, midStart), await hhmm(page, addMinutes(midStart, 60)));
      await expect(card).toContainText(`${await hhmm(page, midStart)} - ${await hhmm(page, addMinutes(midStart, 60))}`);
      await expectCardOnSlot(card, slotAt(midStart));
    });

    // Termin liczony z przesunięcia karty, nie z miejsca chwytu (recenzja PR #603, MEDIUM-1)
    const finalStart = addMinutes(midStart, SLOT_MINUTES);
    await test.step('chwyt w dolnej połowie karty: bez ruchu nic, o 1 slot w dół — +30 min', async () => {
      const box = await boxOf(card, 'karta wizyty');
      const slotBox = await boxOf(slotAt(midStart), 'slot +90 min');
      // Drugi slot wizyty 60 min, z dala od dolnej krawędzi karty
      const grabY = slotBox.height + slotBox.height / 2;
      expect(box.height, 'karta wizyty 60 min sięga do drugiego slotu').toBeGreaterThan(grabY);

      // Puszczenie prawie w miejscu chwytu (ten sam slot): ten sam termin, okno się nie otwiera
      await dragCardTo(page, card, { x: box.x + 16, y: box.y + grabY + 3 }, grabY);
      const dialog = page.getByRole('dialog', { name: 'Potwierdź zmianę terminu' });
      await expect(card, 'koniec przeciągania').not.toHaveClass(/opacity-50/);
      await page.waitForTimeout(500);
      await expect(dialog, 'bez zmiany terminu nie ma okna potwierdzenia').toBeHidden();
      await expectCardOnSlot(card, slotAt(midStart));

      await dragCardTo(page, card, { x: box.x + 16, y: box.y + grabY + slotBox.height }, grabY);
      await confirmReschedule(page, id, await hhmm(page, finalStart), await hhmm(page, addMinutes(finalStart, 60)));
      await expect(card).toContainText(`${await hhmm(page, finalStart)} - ${await hhmm(page, addMinutes(finalStart, 60))}`);
      await expectCardOnSlot(card, slotAt(finalStart));
    });

    await test.step('po przeładowaniu: nowe godziny z bazy', async () => {
      const saved = await getAppointment(page, id);
      expect(new Date(saved.startTime).toISOString()).toBe(finalStart);
      expect(new Date(saved.endTime).toISOString()).toBe(addMinutes(finalStart, 60));
      expect(saved.employeeId).toBe(EMPLOYEE_ID);

      await openCalendar(page);
      await clickNext(page);
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect(card).toContainText(`${await hhmm(page, finalStart)} - ${await hhmm(page, addMinutes(finalStart, 60))}`);
    });
  });

  test('widok tygodnia: przeciągnięcie na inny dzień, ten sam pracownik', { tag: '@smoke' }, async ({ page }) => {
    await freezeBrowserDate(page);
    await openCalendar(page);
    // Przyszły tydzień: środa -> czwartek, 16:00 (zawsze w przyszłości i w jednym tygodniu)
    const wed = await localDate(page, { nextWeekDay: 2 });
    const thu = await localDate(page, { nextWeekDay: 3 });
    const startIso = await localToIso(page, `${wed}T16:00:00`);
    const targetIso = await localToIso(page, `${thu}T16:00:00`);
    await clearE2eLeftovers(page, startIso, addMinutes(startIso, 60));
    await clearE2eLeftovers(page, targetIso, addMinutes(targetIso, 60));
    const id = await createAppointment(page, startIso, 'kalendarz DnD tydzień');
    createdIds.push(id);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByTestId('new-appointment-btn')).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: 'Tydzień', exact: true }).click();
    await clickNext(page);

    const card = page.locator(`[data-event-id="${id}"]`);
    await expect(card, 'wizyta w przyszłym tygodniu').toBeVisible({ timeout: 15000 });
    await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));

    // W widoku tygodnia sloty mają data-time dnia (bez data-employee-id).
    const sourceSlot = page.locator(`[data-slot-index][data-time="${startIso}"]`);
    const targetSlot = page.locator(`[data-slot-index][data-time="${targetIso}"]`);
    await expect(targetSlot, 'slot czwartku 16:00 w siatce tygodnia').toHaveCount(1);
    await expectCardOnSlot(card, sourceSlot);

    await expectCardInSlotColumn(card, sourceSlot, 'przed przeciągnięciem karta w kolumnie środy');

    const t = await boxOf(targetSlot, 'slot czwartku 16:00');
    await dragCardTo(page, card, { x: t.x + t.width / 2, y: t.y + 10 });

    await confirmReschedule(page, id, await hhmm(page, targetIso), await hhmm(page, addMinutes(targetIso, 60)));
    // Najpierw kolumna (dzień), potem wysokość (godzina): sama wysokość zgadza się już na starej karcie w środzie.
    await expectCardInSlotColumn(card, targetSlot, 'karta w kolumnie czwartku');
    await expectCardOnSlot(card, targetSlot);

    const saved = await getAppointment(page, id);
    expect(new Date(saved.startTime).toISOString()).toBe(targetIso);
    expect(new Date(saved.endTime).toISOString()).toBe(addMinutes(targetIso, 60));
    expect(saved.employeeId, 'ten sam pracownik po przeniesieniu').toBe(EMPLOYEE_ID);
  });
});
