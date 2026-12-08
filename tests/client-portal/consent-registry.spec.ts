import * as path from 'path';
import { generateConfirmToken, hashConfirmToken } from '../../src/lib/consents/confirm-token';
import { consentContactHash } from '../../src/lib/consents/contact';
import { TEST_PHONE } from '../../src/lib/test-phone';
import { decideCleanupTarget, e2eGuestName, guardedCleanupClient, resolveCleanupUrl } from '../e2e-cleanup';
import { test, expect } from '../fixtures';
import type { Browser } from '@playwright/test';

// Rejestr zgód: pole „Chcę dostawać wiadomości o wolnych terminach w tym salonie”
// w podsumowaniu rezerwacji (zgoda gościa niepotwierdzona), strona potwierdzenia
// `/potwierdz/<token>` i strona wypisania `/wypisz/<token>` — obie bez logowania,
// zmiana stanu wyłącznie przyciskiem (POST), nigdy przy otwarciu.
// Flaga CONSENT_REGISTRY jest włączona w zadaniu smoke quality-gate.
//
// Dane: scripts/seed-test.ts — salon "Beauty Studio Demo", jedyna para usługa–pracownik
// z przypisaniem i grafikiem 08:00–20:00 na każdy dzień (E2E_DEPOSIT; zadatki są
// wyłączone w kodzie, więc rezerwacja idzie zwykłą ścieżką i pole zgody jest widoczne).
//
// Zapis do bazy: wizyta gościa (anulowana w afterEach, usuwana przez globalTeardown
// po znaczniku [E2E]) oraz karta klienta z numerem TEST_PHONE i wiersze zgody —
// karta jest jedna na numer (kolejne przebiegi biorą tę samą kartę), a zgoda kończy
// test wycofana linkiem. Stan wierszy czytamy z bazy serwera testów tym samym adresem i strażnikiem
// hosta co globalTeardown (tests/e2e-cleanup.ts).
//
// Link potwierdzenia z rezerwacji jedzie wyłącznie SMS-em, a w bazie leży tylko skrót tokenu:
// test nie ma go skąd wziąć (i tak ma być). SMS na numer testowy nie wychodzi, więc aplikacja
// unieważnia token tej zgody. Ścieżkę /potwierdz/ test sprawdza na własnym wierszu
// oczekującej zgody tej samej karty: token generuje test, do bazy wstawia jego skrót.

const SALON_ID = '00000000-0000-4000-8000-000000000001';
const SALON_NAME = 'Beauty Studio Demo';
const SERVICE_ID = '00000000-0000-4000-8000-5e0000000004';
const EMPLOYEE_ID = '00000000-0000-4000-8000-e00000000003';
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

  test('zgoda gościa: niepotwierdzona → potwierdzenie przyciskiem → aktywna; wypisanie tylko przyciskiem', { tag: '@smoke' }, async ({ page }) => {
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
    // W3: odnośnik przy polu prowadzi do klauzuli salonu z seeda, nie do polityki MyHelper.
    await expect(consentBlock.getByTestId('slot-offers-consent-notice')).toHaveAttribute(
      'href',
      'https://beautystudio.example/informacja-o-danych'
    );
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

    // Zgoda gościa z tej rezerwacji: wiersz po id wizyty (zapis zgody idzie przed SMS-em).
    const appointmentId = created!.json.data?.id ?? '';
    type ConsentRow = {
      id: string;
      client_id: string;
      confirm_token: string | null;
      unsubscribe_token: string;
      confirmed_at: Date | null;
      confirmed_via: string | null;
      withdrawn_at: Date | null;
      withdrawn_source: string | null;
      contact_hash: string | null;
    };
    const withDb = async <T>(fn: (sql: Awaited<ReturnType<typeof guardedCleanupClient>>) => Promise<T>): Promise<T> => {
      const sql = await guardedCleanupClient(dbUrl, process.env);
      try {
        return await fn(sql);
      } finally {
        await sql.end({ timeout: 5 });
      }
    };
    const bookingRow = await withDb(async (sql) => {
      const rows = await sql<ConsentRow[]>`
        select id, client_id, confirm_token, unsubscribe_token, confirmed_at, confirmed_via, withdrawn_at, withdrawn_source, contact_hash
        from client_consents
        where salon_id = ${SALON_ID} and appointment_id = ${appointmentId} and purpose = 'okienka' and channel = 'sms'`;
      return rows[0];
    });
    expect(bookingRow, 'zgoda SMS z rezerwacji w client_consents').toBeTruthy();
    // Gość: zgoda NIEPOTWIERDZONA (cudzy numer nie daje zgody). SMS na numer testowy nie wyszedł,
    // więc token potwierdzenia unieważniony: nie istnieje link, którego właściciel numeru nie dostał.
    expect(bookingRow!.confirmed_at).toBeNull();
    expect(bookingRow!.withdrawn_at).toBeNull();
    expect(bookingRow!.confirm_token, 'token potwierdzenia unieważniony po niewysłanym SMS-ie').toBeNull();
    // Zgoda wiąże numer z formularza (skrót E.164), nie późniejszy numer karty.
    const contactHash = consentContactHash('sms', TEST_PHONE);
    expect(bookingRow!.contact_hash, 'skrót numeru zgody').toBe(contactHash);

    // Własny wiersz oczekującej zgody tej karty: surowy token zna tylko test, w bazie skrót.
    const confirmToken = generateConfirmToken();
    const pendingId = await withDb(async (sql) => {
      const rows = await sql<{ id: string }[]>`
        insert into client_consents (salon_id, client_id, purpose, channel, source, content_version, unsubscribe_token, confirm_token, appointment_id, contact_hash)
        values (${SALON_ID}, ${bookingRow!.client_id}, 'okienka', 'sms', 'rezerwacja', 'okienka.zgoda.v1',
                ${generateConfirmToken()}, ${hashConfirmToken(confirmToken)}, ${appointmentId}, ${contactHash})
        returning id`;
      return rows[0]!.id;
    });
    const readRow = (): Promise<ConsentRow | undefined> =>
      withDb(async (sql) => {
        const rows = await sql<ConsentRow[]>`
          select id, client_id, confirm_token, unsubscribe_token, confirmed_at, confirmed_via, withdrawn_at, withdrawn_source, contact_hash
          from client_consents where id = ${pendingId}`;
        return rows[0];
      });

    // Potwierdzenie: otwarcie strony niczego nie zmienia; dopiero przycisk (POST).
    const confirmPage = await page.goto(`/potwierdz/${confirmToken}`, { waitUntil: 'load' });
    expect(confirmPage?.status()).toBe(200);
    expect(confirmPage?.headers()['referrer-policy'], 'Referrer-Policy strony potwierdzenia').toBe('no-referrer');
    const confirmButton = page.getByRole('button', { name: 'Potwierdzam, chcę dostawać wiadomości' });
    await expect(confirmButton).toBeEnabled();
    await expect(page.getByTestId('confirm-action')).toContainText(SALON_NAME);
    expect((await readRow())!.confirmed_at, 'GET /potwierdz nie potwierdza').toBeNull();
    await confirmButton.click();
    await expect(page.getByTestId('confirm-action-message')).toContainText(SALON_NAME);
    const active = await readRow();
    expect(active!.confirmed_at).not.toBeNull();
    expect(active!.confirmed_via).toBe('link');
    expect(active!.withdrawn_at).toBeNull();

    // Wypisanie: token we fragmencie (/wypisz#<token>). Dwa otwarcia niczego
    // nie zmieniają; wycofuje dopiero przycisk. Drugie otwarcie starym linkiem /wypisz/<token>
    // (wiadomości wysłane przed zmianą): przekierowanie na postać z fragmentem.
    const token = active!.unsubscribe_token;
    for (const [i, link] of [`/wypisz#${token}`, `/wypisz/${token}`].entries()) {
      // Pusta strona między otwarciami: przejście do tej samej ścieżki z innym fragmentem
      // przeglądarka robi bez ładowania dokumentu (goto zwróciłoby null).
      await page.goto('about:blank');
      const res = await page.goto(link, { waitUntil: 'load' });
      expect(res?.status()).toBe(200);
      expect(new URL(res!.url()).pathname, 'strona wypisania bez tokenu w ścieżce').toBe('/wypisz');
      expect(res?.headers()['referrer-policy'], 'Referrer-Policy strony wypisania').toBe('no-referrer');
      expect(res?.headers()['x-robots-tag'] ?? '', 'X-Robots-Tag strony wypisania').toMatch(/noindex/);
      await expect(page.getByRole('button', { name: 'Wypisz mnie' })).toBeEnabled();
      await expect(page.getByTestId('unsubscribe-action')).toContainText(SALON_NAME);
      // Strona czyści fragment z paska adresu (token nie zostaje w historii).
      expect(new URL(page.url()).hash, 'fragment wyczyszczony').toBe('');
      expect((await readRow())!.withdrawn_at, `otwarcie ${i + 1} (${i === 0 ? '#' : 'stary link'}) nie wycofuje`).toBeNull();
    }
    await page.getByRole('button', { name: 'Wypisz mnie' }).click();
    await expect(page.getByRole('heading', { name: 'Wypisano.' })).toBeVisible();
    await expect(page.getByTestId('unsubscribe-action-message')).toHaveText(
      `Nie dostaniesz już wiadomości o wolnych terminach od ${SALON_NAME}.`
    );
    // Bez danych klienta: ani imienia z formularza, ani numeru.
    await expect(page.locator('body')).not.toContainText(GUEST_NAME);
    await expect(page.locator('body')).not.toContainText('600 700');
    expect((await readRow())!.withdrawn_source).toBe('link');

    // Ponowne otwarcie wycofanej: od razu tekst po wypisaniu, bez przycisku.
    await page.goto('about:blank');
    await page.goto(`/wypisz#${token}`, { waitUntil: 'load' });
    await expect(page.getByRole('heading', { name: 'Wypisano.' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Wypisz mnie' })).toHaveCount(0);
  });

  test('zły token potwierdzenia: jeden tekst bez nazwy salonu', { tag: '@smoke' }, async ({ page }) => {
    for (const token of ['nie-ma-takiego-tokenu', 'A'.repeat(43)]) {
      const res = await page.goto(`/potwierdz/${token}`, { waitUntil: 'domcontentloaded' });
      expect(res?.status()).toBe(200);
      await expect(page.getByTestId('confirm-message')).toBeVisible();
      await expect(page.getByRole('button')).toHaveCount(0);
      await expect(page.locator('body')).not.toContainText(SALON_NAME);
    }
  });

  test('zły token wypisania: jeden tekst bez nazwy salonu', { tag: '@smoke' }, async ({ page }) => {
    for (const link of ['/wypisz#nie-ma-takiego-tokenu', `/wypisz#${'A'.repeat(43)}`, '/wypisz/nie-ma-takiego-tokenu', `/wypisz/${'A'.repeat(43)}`]) {
      await page.goto('about:blank');
      const res = await page.goto(link, { waitUntil: 'domcontentloaded' });
      expect(res?.status()).toBe(200);
      await expect(page.getByTestId('unsubscribe-message')).toHaveText(
        'Ten link wypisania nie działa. Sprawdź, czy skopiowano go w całości.'
      );
      await expect(page.getByRole('heading', { name: 'Wypisanie' })).toBeVisible();
      await expect(page.locator('body')).not.toContainText(SALON_NAME);
    }
  });
});
