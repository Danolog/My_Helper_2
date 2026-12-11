import {
  BASIC_EMPLOYEE_LIMIT,
  EMPLOYEE_LIMIT_REACHED_CODE,
  PLAN_UPGRADE_REQUIRED_CODE,
} from '../../src/lib/plan-access';
import { e2eEmployeeFirstName } from '../e2e-cleanup';
import { test, expect, type Page } from '../fixtures';
import { BASIC_OWNER_STORAGE_STATE } from '../global-setup';

// ---------------------------------------------------------------------------
// Zakres planu Basic na prawdziwej bazie (przełącznik PLAN_TIERS_ENFORCED włączony).
//
// Sesja właściciela trzeciego salonu seeda: aktywny Basic, jedna osoba
// przyjmująca klientów (właścicielka). Magazyn, rabaty i raport zaawansowany
// pokazują kartę „Dostępne w planie Pro” zamiast treści, trasa magazynu odmawia
// 403 PLAN_UPGRADE_REQUIRED, a dodanie osoby ponad limit Basic kończy się 403
// EMPLOYEE_LIMIT_REACHED. Testy jednostkowe sprawdzają te bramki na atrapach;
// tu dowód, że działają na bazie po seedzie i w zbudowanej aplikacji.
// ---------------------------------------------------------------------------

test.use({ storageState: BASIC_OWNER_STORAGE_STATE });

/** Salon Basic z seeda (scripts/seed-test.ts; testy nie importują seeda — łączy się z bazą). */
const BASIC_SALON_ID = '00000000-0000-4000-8000-000000000003';

/** Napis oznaczenia na karcie funkcji Pro (PRO_FEATURE_BADGE w src/components/subscription/pro-plan-gate.tsx). */
const PRO_BADGE = 'Dostępne w planie Pro';

/** Imię osób dodawanych przez test, ze znacznikiem E2E (nazwisko z numerem kolejnym). */
const ADDED_FIRST_NAME = e2eEmployeeFirstName('Basic');

const RECEPTION_ROLES = ['reception', 'receptionist'];

async function csrfHeaders(page: Page): Promise<Record<string, string>> {
  const token = (await page.context().cookies()).find((c) => c.name === 'csrf-token')?.value ?? '';
  return { 'x-csrf-token': decodeURIComponent(token) };
}

/** Aktywne osoby przyjmujące klientów w salonie Basic (bez recepcji). */
async function activeBookableStaff(page: Page): Promise<number> {
  const res = await page.request.get('/api/employees?activeOnly=true');
  expect(res.status(), `lista osób: ${await res.text()}`).toBe(200);
  const list = (await res.json()).data as { role: string | null }[];
  return list.filter((e) => !RECEPTION_ROLES.includes(e.role ?? 'employee')).length;
}

async function addPerson(page: Page, lastName: string) {
  return page.request.post('/api/employees', {
    headers: await csrfHeaders(page),
    data: { salonId: BASIC_SALON_ID, firstName: ADDED_FIRST_NAME, lastName },
  });
}

test.describe('Plan Basic: funkcje Pro i limit osób', () => {
  const PRO_PAGES = [
    { path: '/dashboard/products', feature: 'inventory', title: 'Magazyn' },
    { path: '/dashboard/promotions', feature: 'promotions', title: 'Rabaty i kody rabatowe' },
    { path: '/dashboard/reports/monthly-comparison', feature: 'reportsAdvanced', title: 'Raporty zaawansowane' },
  ] as const;

  for (const { path, feature, title } of PRO_PAGES) {
    test(`${path}: karta „${PRO_BADGE}” zamiast treści`, { tag: '@full' }, async ({ page }) => {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      const card = page.getByTestId(`plan-pro-card-${feature}`);
      await expect(card).toBeVisible({ timeout: 15000 });
      await expect(card).toContainText(title);
      await expect(card).toContainText(PRO_BADGE);
      await expect(card.getByRole('link', { name: 'Zobacz plan Pro' })).toHaveAttribute('href', '/dashboard/subscription');
      await expect(page.locator('body')).not.toContainText(/Internal Server Error/i);
    });
  }

  test('GET /api/products: 403 PLAN_UPGRADE_REQUIRED', { tag: '@full' }, async ({ page }) => {
    const res = await page.request.get('/api/products');
    expect(res.status()).toBe(403);
    expect(await res.json()).toMatchObject({ success: false, code: PLAN_UPGRADE_REQUIRED_CODE, feature: 'inventory' });
  });

  test(`osoby przyjmujące: do ${BASIC_EMPLOYEE_LIMIT} przechodzą, kolejna 403 EMPLOYEE_LIMIT_REACHED`, { tag: '@full' }, async ({ page }) => {
    await page.goto('/dashboard/employees', { waitUntil: 'domcontentloaded' }); // ciasteczko CSRF

    // Seed: jedna osoba (właścicielka). Ponowiony test może zastać osobę dodaną
    // w pierwszej próbie, więc salon jest dopełniany do limitu, a nie zawsze o jedną.
    let staff = await activeBookableStaff(page);
    expect(staff).toBeGreaterThanOrEqual(1);
    expect(staff).toBeLessThanOrEqual(BASIC_EMPLOYEE_LIMIT);
    while (staff < BASIC_EMPLOYEE_LIMIT) {
      const created = await addPerson(page, `Osoba ${staff + 1}`);
      expect(created.status(), `dodanie osoby ${staff + 1}: ${await created.text()}`).toBe(201);
      staff += 1;
    }
    expect(await activeBookableStaff(page)).toBe(BASIC_EMPLOYEE_LIMIT);

    const refused = await addPerson(page, `Osoba ${BASIC_EMPLOYEE_LIMIT + 1}`);
    expect(refused.status()).toBe(403);
    expect(await refused.json()).toMatchObject({ success: false, code: EMPLOYEE_LIMIT_REACHED_CODE, limit: BASIC_EMPLOYEE_LIMIT });
    // Odmowa niczego nie zapisała.
    expect(await activeBookableStaff(page)).toBe(BASIC_EMPLOYEE_LIMIT);
  });
});
