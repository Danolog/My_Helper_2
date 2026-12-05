import { test, expect, type Locator, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { E2E_MARKER } from '../e2e-cleanup';

/**
 * Import listy klientek na telefonie (375 px, dotyk) — projekt `mobile-dashboard`,
 * sesja właściciela z globalSetup (salon seeda z akceptacją DPA, `scripts/seed-test.ts`).
 *
 * Ekran jest za flagą serwera: w CI widoczny tylko dzięki `CLIENT_IMPORT_E2E=1` w env
 * kroków E2E (`src/lib/server/client-import-flag.ts`, poza hostingiem).
 *
 * Przepływ: kafelek „Wklej” → lista z nagłówkami → dopasowanie kolumn (kolumna „Alergie”
 * zablokowana i bez przykładów, „Notatki” włączone ręcznie) → podgląd → oba oświadczenia
 * → zapis → wynik → cofnięcie z „Historii importów”. Na każdym kroku: brak poziomego
 * przewijania, przyciski przepływu co najmniej 44×44 px, axe (WCAG 2.1 A/AA) bez naruszeń
 * serious/critical na ekranie importu.
 *
 * Dane: imiona z prefiksem [E2E], nazwisko i e-mail z identyfikatorem przebiegu
 * (@example.com), więc powtórka nie trafia na duplikaty poprzedniej. Sprzątanie: cofnięcie
 * w teście, a gdy test padnie wcześniej — cofnięcie przez API w afterEach.
 *
 * Limit 10 importów na salon w 24 h (`IMPORT_LIMITS.dailyImports`) liczy także importy
 * cofnięte. W CI baza jest świeża w każdym jobie, a test robi najwyżej 2 importy
 * (przebieg + 1 powtórka). Lokalnie limit może się wyczerpać — test wtedy się pomija
 * z wyjaśnieniem; w CI pada od razu z czytelnym komunikatem.
 */

const IMPORT_PAGE = '/dashboard/clients/import';
const IMPORT_URL = '/api/clients/import';
const HISTORY_URL = '/api/clients/imports';
const DAILY_IMPORT_LIMIT = 10; // IMPORT_LIMITS.dailyImports (src/lib/client-import/normalize.ts)
const MIN_TARGET_PX = 44;
/** MOVING_PERIOD_DAYS (src/components/dashboard/dashboard-moving-card.tsx): dni kafelka „Przeprowadzka” od założenia salonu. */
const MOVING_PERIOD_DAYS = 14;
const INVITE_ANCHOR = '#zaproszenia';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
/** Wartości kolumny „Alergie” — nie mogą pojawić się na ekranie w żadnym kroku. */
const ALLERGY_VALUES = ['lateks', 'orzechy'];

async function expectNoHorizontalScroll(page: Page, step: string) {
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `${step}: strona szersza niż ekran (${scrollWidth} > ${clientWidth})`).toBeLessThanOrEqual(clientWidth);
}

async function expectTouchTarget(target: Locator, name: string) {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  expect(box, `${name}: brak wymiarów`).not.toBeNull();
  expect(Math.round(box!.width), `${name}: szerokość`).toBeGreaterThanOrEqual(MIN_TARGET_PX);
  expect(Math.round(box!.height), `${name}: wysokość`).toBeGreaterThanOrEqual(MIN_TARGET_PX);
}

/**
 * axe tylko na ekranie importu (krok przepływu i historia): nawigacja panelu ma własne
 * testy, a jej naruszenia nie mogą maskować ani blokować tego ekranu.
 */
async function expectNoSeriousA11yViolations(page: Page, step: string, extra: string[] = []) {
  let axe = new AxeBuilder({ page })
    .include('[data-testid^="import-step-"]')
    .include('[data-testid="import-history"]');
  for (const selector of extra) axe = axe.include(selector);
  const results = await axe.withTags(AXE_TAGS).analyze();
  const serious = results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(serious, `${step}: naruszenia axe serious/critical`).toEqual([]);
}

async function expectStep(page: Page, step: string, extra: string[] = []) {
  await expectNoHorizontalScroll(page, step);
  await expectNoSeriousA11yViolations(page, step, extra);
}

async function expectNoAllergyValues(page: Page) {
  for (const value of ALLERGY_VALUES) {
    await expect(page.getByText(value)).toHaveCount(0);
  }
}

/** Cofnięcie paczki przez API (sprzątanie po teście przerwanym przed cofnięciem w UI). */
async function revertViaApi(page: Page, importId: string): Promise<number> {
  if (!page.url().startsWith('http')) await page.goto(IMPORT_PAGE, { waitUntil: 'load' });
  const csrf = (await page.context().cookies()).find((c) => c.name === 'csrf-token');
  const res = await page.request.delete(`${HISTORY_URL}/${encodeURIComponent(importId)}`, {
    headers: csrf ? { 'x-csrf-token': decodeURIComponent(csrf.value) } : {},
  });
  return res.status();
}

test.describe('Import klientek na telefonie (375 px)', () => {
  let importId: string | null = null;
  let reverted = false;

  test.beforeEach(() => {
    importId = null;
    reverted = false;
  });

  test.afterEach(async ({ page }) => {
    if (!importId || reverted) return;
    const status = await revertViaApi(page, importId);
    // 409 ALREADY_REVERTED: UI zdążyło cofnąć, zanim test padł — też posprzątane.
    if (status !== 200 && status !== 409) {
      console.warn(`[client-import e2e] sprzątanie: cofnięcie importu zwróciło ${status}; karty [E2E] zostały w salonie testowym`);
    }
  });

  test('wklejenie listy → zapis → cofnięcie z historii', { tag: '@smoke' }, async ({ page }) => {
    const run = `${Date.now().toString(36)}${test.info().retry}`;
    const lastName = `Mobilna${run}`;

    // Limit dobowy (liczy też cofnięte importy): pomiń lokalnie, pad w CI z powodem.
    const history = await page.request.get(HISTORY_URL);
    expect(history.status(), 'GET /api/clients/imports — czy CLIENT_IMPORT_E2E=1 jest w env serwera?').toBe(200);
    const items = ((await history.json()) as { data: { createdAt: string }[] }).data;
    const lastDay = items.filter((i) => Date.now() - new Date(i.createdAt).getTime() < 24 * 3_600_000).length;
    if (lastDay >= DAILY_IMPORT_LIMIT) {
      test.skip(!process.env.CI, `limit ${DAILY_IMPORT_LIMIT} importów/24 h w lokalnej bazie wyczerpany (${lastDay})`);
      throw new Error(`limit importów/24 h wyczerpany w bazie CI (${lastDay}) — baza miała być świeża`);
    }

    // Wejście z kartoteki (przycisk widoczny tylko przy włączonej fladze).
    await page.goto('/dashboard/clients', { waitUntil: 'load' });
    const entry = page.getByTestId('client-import-entry');
    await expectTouchTarget(entry, 'Przenieś klientki (kartoteka)');
    await entry.tap();
    await expect(page).toHaveURL((url) => url.pathname === IMPORT_PAGE);

    // Krok 1: kafelki pojawiają się dopiero po odpowiedzi /import/keys, czyli po hydratacji.
    const pasteTile = page.getByTestId('import-source-paste');
    await expect(pasteTile).toBeEnabled({ timeout: 15000 });
    await expect(page.getByTestId('import-dpa-required')).toHaveCount(0);
    await expectTouchTarget(pasteTile, 'kafelek Wklej');
    await expectStep(page, 'krok 1 (źródło)');
    await pasteTile.tap();

    // Krok 2: wklejenie listy z nagłówkami.
    const pasted = [
      'Imię;Nazwisko;E-mail;Alergie;Notatki',
      `${E2E_MARKER} Anna;${lastName};e2e-import-${run}-1@example.com;${ALLERGY_VALUES[0]};${E2E_MARKER} woli poranne terminy`,
      `${E2E_MARKER} Beata;${lastName};e2e-import-${run}-2@example.com;${ALLERGY_VALUES[1]};`,
    ].join('\n');
    await page.getByTestId('import-paste-input').fill(pasted);
    await page.getByTestId('import-paste-has-header').check();
    await expect(page.getByTestId('import-paste-has-header')).toBeChecked();
    const pasteSubmit = page.getByTestId('import-paste-submit');
    await expectTouchTarget(pasteSubmit, 'Dalej: dopasuj kolumny');
    await expectStep(page, 'krok 2 (wklejenie)');
    await pasteSubmit.tap();

    // Krok 3: dopasowanie kolumn.
    await expect(page.getByTestId('import-step-mapping')).toBeVisible();
    await expect(page.getByTestId('import-column-select-0')).toHaveValue('firstName');
    await expect(page.getByTestId('import-column-select-1')).toHaveValue('lastName');
    await expect(page.getByTestId('import-column-select-2')).toHaveValue('email');
    // „Alergie”: zablokowana, bez przykładów, z wyjaśnieniem.
    const allergies = page.getByTestId('import-column-3');
    await expect(allergies.getByRole('heading', { name: 'Alergie' })).toBeVisible();
    await expect(allergies.getByRole('list')).toHaveCount(0);
    await expect(allergies.getByText('Kolumna jest pusta.')).toHaveCount(0);
    await expect(page.getByTestId('import-column-select-3')).toBeDisabled();
    await expect(page.getByTestId('import-column-hint-3')).toContainText('Alergii nie przenosimy');
    await expectNoAllergyValues(page);
    // „Notatki”: domyślnie Pomiń, włączamy ręcznie (wtedy krok 5 ma drugie oświadczenie).
    await expect(page.getByTestId('import-column-select-4')).toHaveValue('');
    await page.getByTestId('import-column-select-4').selectOption('notes');
    await expect(page.getByTestId('import-column-select-4')).toHaveValue('notes');
    const mappingContinue = page.getByTestId('import-mapping-continue');
    await expectTouchTarget(mappingContinue, 'Dalej: podgląd');
    await expectStep(page, 'krok 3 (kolumny)');
    await mappingContinue.tap();

    // Krok 4: podgląd.
    await expect(page.getByTestId('import-preview')).toBeVisible();
    await expect(page.getByTestId('import-preview-to-send')).toHaveText('Do dodania: 2');
    await expectNoAllergyValues(page);
    const previewContinue = page.getByTestId('import-preview-continue');
    await expectTouchTarget(previewContinue, 'Dalej: potwierdzenie');
    await expectStep(page, 'krok 4 (podgląd)');
    await previewContinue.tap();

    // Krok 5: oświadczenia (klientki + notatki) i zapis.
    await expect(page.getByTestId('import-confirm')).toBeVisible();
    const submit = page.getByTestId('import-submit');
    await expect(submit).toBeDisabled();
    await page.getByTestId('import-statement-clients').check();
    await expect(submit).toBeDisabled(); // notatki zmapowane → drugie oświadczenie wymagane
    await page.getByTestId('import-statement-notes').check();
    await expect(submit).toBeEnabled();
    await expectTouchTarget(submit, 'Dodaj klientki');
    await expectStep(page, 'krok 5 (oświadczenia)');
    const [response] = await Promise.all([
      page.waitForResponse((r) => new URL(r.url()).pathname === IMPORT_URL && r.request().method() === 'POST'),
      submit.tap(),
    ]);
    expect(response.status()).toBe(200);
    const saved = ((await response.json()) as { data: { importId: string; added: number } }).data;
    importId = saved.importId;
    expect(saved.added).toBe(2);

    // Krok 6: wynik.
    await expect(page.getByTestId('import-result')).toBeVisible();
    await expect(page.getByTestId('import-result-added')).toContainText('2');
    await expectNoAllergyValues(page);
    await expectStep(page, 'krok 6 (wynik)');

    // Krok 6: zaproszenia. Kod QR koduje sam krótki adres salonu z seeda (bez znaczników).
    const mine = await page.request.get('/api/salons/mine');
    expect(mine.status()).toBe(200);
    const slug = ((await mine.json()) as { salon: { slug: string | null } }).salon.slug;
    expect(slug, 'salon seeda bez sluga — kit pokazałby tylko „Ustaw adres wizytówki”').toBeTruthy();
    const invite = page.getByTestId('import-invite');
    await expect(invite).toBeVisible();
    const qrPreview = invite.getByTestId('booking-link-qr-preview');
    await expect(qrPreview).toHaveAttribute('aria-label', new RegExp(`/s/${slug}$`));
    for (const [id, name] of [
      ['import-invite-copy-link', 'Kopiuj link'],
      ['import-invite-open', 'Otwórz'],
      ['import-invite-copy-post', 'Kopiuj post'],
      ['import-invite-copy-card', 'Kopiuj tekst kartki'],
      ['import-invite-copy-privacy', 'Kopiuj zdanie'],
      ['booking-link-qr-png', 'Pobierz kod QR'],
    ] as const) {
      await expectTouchTarget(invite.getByTestId(id), name);
    }
    // Treści schowka nie czytamy (uprawnienia zależą od silnika); treść sprawdzają testy komponentu.
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    const copyPost = invite.getByTestId('import-invite-copy-post');
    await copyPost.tap();
    await expect(copyPost).toContainText('Skopiowano');
    // Sekcja leży wewnątrz kroku przepływu, więc axe z expectStep już ją obejmuje.
    await expectStep(page, 'krok 6 (zaproszenia)');
    await expect(page.getByTestId('import-invite-later')).toHaveCount(0);

    // Historia importów: cofnięcie paczki z potwierdzeniem.
    const historyList = page.getByTestId('import-history');
    const item = historyList.getByTestId(`import-history-item-${importId}`);
    await expect(item).toBeVisible();
    const revert = item.getByTestId(`import-revert-${importId}`);
    await expectTouchTarget(revert, 'Cofnij ten import (historia)');
    await revert.tap();
    const confirmRevert = item.getByTestId(`import-revert-confirm-${importId}`);
    await expectTouchTarget(confirmRevert, 'Tak, cofnij import');
    await expectStep(page, 'historia (potwierdzenie cofnięcia)');
    const [revertResponse] = await Promise.all([
      page.waitForResponse(
        (r) => new URL(r.url()).pathname === `${HISTORY_URL}/${importId}` && r.request().method() === 'DELETE'
      ),
      confirmRevert.tap(),
    ]);
    expect(revertResponse.status()).toBe(200);
    reverted = true;
    await expect(item.getByTestId(`import-history-reverted-${importId}`)).toBeVisible();
    await expect(item.getByTestId(`import-revert-${importId}`)).toHaveCount(0);
    await expectStep(page, 'historia (po cofnięciu)');

    // Po „Przenieś kolejną listę” zaproszenia wracają jako zwinięta sekcja pod historią.
    await page.getByRole('button', { name: 'Przenieś kolejną listę' }).tap();
    const later = page.getByTestId('import-invite-later');
    await expect(later).toBeVisible();
    const summary = later.locator('summary');
    await expectTouchTarget(summary, 'Zaproszenia i wizytówka (summary)');
    await summary.tap();
    await expect(later.getByTestId('booking-link-qr')).toBeVisible();
    await expect(page.getByTestId('booking-link-qr')).toHaveCount(1);
    await expectNoHorizontalScroll(page, 'strona (zaproszenia po otwarciu)');
    await expectNoSeriousA11yViolations(page, 'strona (zaproszenia po otwarciu)', ['[data-testid="import-invite-later"]']);
  });

  // Bez importu: kafelek „Przeprowadzka” na „Dziś” → krok „Zaproś klientki” → strona importu z otwartą sekcją.
  test('„Dziś” → „Zaproś klientki” w kafelku Przeprowadzka → otwarta sekcja zaproszeń', { tag: '@smoke' }, async ({ page }) => {
    // Kafelek jest tylko przez MOVING_PERIOD_DAYS dni od założenia salonu. Seed tworzy salon bez created_at
    // (domyślnie chwila wstawienia), a przy kolejnym seedzie go nie zmienia. W CI każdy job ma świeżą bazę
    // (usługa postgres w quality-gate.yml), więc salon ma kilka minut. Lokalna baza bywa starsza — wtedy pomijamy.
    const mine = await page.request.get('/api/salons/mine');
    expect(mine.status()).toBe(200);
    const createdAt = ((await mine.json()) as { salon: { createdAt?: string | null } }).salon.createdAt ?? null;
    expect(createdAt, 'GET /api/salons/mine bez createdAt — kafelek nie ma z czego liczyć okresu').toBeTruthy();
    const ageDays = (Date.now() - Date.parse(createdAt!)) / 86_400_000;
    if (ageDays >= MOVING_PERIOD_DAYS) {
      test.skip(!process.env.CI, `salon seeda ma ${Math.floor(ageDays)} dni (lokalna baza), kafelek jest tylko przez ${MOVING_PERIOD_DAYS} dni`);
      throw new Error(`salon seeda w CI ma ${Math.floor(ageDays)} dni — baza miała być świeża`);
    }

    await page.goto('/dashboard', { waitUntil: 'load' });
    const card = page.getByTestId('dashboard-moving-card');
    await expect(card).toBeVisible({ timeout: 15000 });
    const inviteStep = card.getByRole('link', { name: 'Zaproś klientki' });
    await expectTouchTarget(inviteStep, 'Zaproś klientki (kafelek Przeprowadzka)');
    await inviteStep.tap();

    await expect(page).toHaveURL((url) => url.pathname === IMPORT_PAGE && url.hash === INVITE_ANCHOR);
    const later = page.getByTestId('import-invite-later');
    await expect(later).toHaveAttribute('open', '', { timeout: 15000 });
    await expect(later.getByTestId('import-invite')).toBeVisible();
    await expect(later.getByTestId('booking-link-qr')).toBeVisible();
    await expect(page.getByTestId('booking-link-qr')).toHaveCount(1);
    await expectNoHorizontalScroll(page, 'strona (zaproszenia z kafelka)');
    await expectNoSeriousA11yViolations(page, 'strona (zaproszenia z kafelka)', ['[data-testid="import-invite-later"]']);
  });
});
