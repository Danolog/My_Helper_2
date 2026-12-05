import { test, expect } from '../fixtures';

// Okienka: pasek „Wolne dziś i jutro” na stronie salonu i link z grafiki
// (`/s/<slug>?termin=…&zrodlo=okienko`), który otwiera rezerwację z terminem.
// Klient bez konta (projekt client-portal biegnie bez storageState).
// Flaga SLOT_ANNOUNCEMENTS jest włączona w zadaniu smoke quality-gate.
//
// Dane: scripts/seed-test.ts — salon "Beauty Studio Demo". Test tylko czyta.

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const SALON_SLUG = 'beauty-studio-demo';
// Jedyna para usługa–pracownik z przypisaniem (employeeServices) i grafikiem
// 08:00–20:00 na każdy dzień tygodnia w seedzie (E2E_DEPOSIT): pozostałe
// usługi seeda nie mają pracowników, więc rezerwacja nie doszłaby do terminu.
const SEED_SERVICE_ID = '00000000-0000-4000-8000-5e0000000004'; // 60 min
const SEED_EMPLOYEE_ID = '00000000-0000-4000-8000-e00000000003';
const SALON_TIME_ZONE = 'Europe/Warsaw';

/** Jutro na zegarze salonu jako YYYY-MM-DD. */
function tomorrowInSalonZone(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SALON_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [y, m, d] = parts.split('-').map(Number);
  const next = new Date(Date.UTC(y!, m! - 1, d! + 1));
  return next.toISOString().slice(0, 10);
}

test.describe('Portal: okienka — wolne terminy i link z grafiki', () => {
  test('pasek pokazuje wolne godziny, a godzina prowadzi do rezerwacji z terminem', { tag: '@smoke' }, async ({ page, request }) => {
    const api = await request.get(`/api/salons/${SALON_ID}/free-slots`);
    expect(api.status()).toBe(200);
    const body = (await api.json()) as { data: { days: { date: string; slots: { time: string }[] }[] } };
    const hasSlots = body.data.days.some((d) => d.slots.length > 0);

    await page.goto(`/salons/${SALON_ID}`, { waitUntil: 'domcontentloaded' });
    // Hydration: dane salonu pobiera komponent klienta.
    await expect(page.getByText('Beauty Studio Demo', { exact: true }).first()).toBeVisible({ timeout: 15000 });

    const heading = page.getByRole('heading', { name: 'Wolne dziś i jutro' });
    // Późnym wieczorem może nie być już wolnych godzin — wtedy pasek ma zniknąć.
    test.skip(!hasSlots, 'brak wolnych godzin dziś i jutro w danych seeda');
    await expect(heading).toBeVisible({ timeout: 15000 });

    const firstSlot = page.getByTestId('free-slots-bar-slot').first();
    await expect(firstSlot).toHaveAttribute('href', new RegExp(`/salons/${SALON_ID}/book\\?termin=`));
    await firstSlot.click();
    await expect(page).toHaveURL(/\/book\?termin=/);
    await expect(page.getByTestId('booking-step-service')).toBeVisible({ timeout: 15000 });
  });

  test('link z grafiki: /s/<slug>?termin=… otwiera rezerwację z usługą, pracownikiem i terminem', { tag: '@smoke' }, async ({ page }) => {
    const day = tomorrowInSalonZone();
    const query = new URLSearchParams({
      termin: `${day}T10:00`,
      usluga: SEED_SERVICE_ID,
      pracownik: SEED_EMPLOYEE_ID,
      zrodlo: 'okienko',
    });
    await page.goto(`/s/${SALON_SLUG}?${query.toString()}`, { waitUntil: 'domcontentloaded' });

    await expect(page).toHaveURL(new RegExp(`/salons/${SALON_ID}/book\\?termin=`));
    expect(new URL(page.url()).searchParams.get('zrodlo')).toBe('okienko');

    // Termin zaznaczony (podsumowanie godziny) albo — gdy ktoś go już zajął —
    // komunikat z prośbą o inną godzinę tego dnia.
    const selected = page.getByTestId('selected-slot-summary');
    const taken = page.getByTestId('requested-slot-taken');
    await expect(selected.or(taken)).toBeVisible({ timeout: 20000 });
    await expect(page.getByTestId('booking-date-input')).toHaveValue(day);
  });

  test('zły termin w linku → zwykła strona salonu', { tag: '@full' }, async ({ page }) => {
    await page.goto(`/s/${SALON_SLUG}?termin=jutro&zrodlo=okienko`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`/salons/${SALON_ID}\\?zrodlo=okienko$`));
  });
});
