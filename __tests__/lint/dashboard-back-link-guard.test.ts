/**
 * Jeden wzorzec powrotu w panelu (zgłoszenie: „Dashboard”, „Powrót” i sama
 * strzałka na różnych stronach, wszystkie do „Dziś”).
 *
 * Zasada:
 * - strony pierwszego poziomu (pozycje menu bocznego) nie mają przycisku
 *   powrotu — nawigacją jest menu, okruszki zostają;
 * - podstrony wracają do rodzica jednym komponentem `BackLink`
 *   (`src/components/dashboard/back-link.tsx`) albo przez `PageShell`
 *   z `backHref`, który renderuje ten sam komponent.
 *
 * Strażnik skanuje `src/app/dashboard`: brak ręcznych linków ze strzałką
 * `<ArrowLeft` i brak etykiet „Dashboard”/„Powrót do dashboardu” poza listą
 * wyjątków. Wyjątek znika z listy, gdy strona przejdzie na `BackLink` —
 * test pilnuje, żeby lista nie zawierała już naprawionych plików.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const DASHBOARD_DIR = "src/app/dashboard";
const SIDEBAR = "src/components/dashboard/dashboard-sidebar.tsx";

const NEXT_STEP = "podstrona poza zakresem pierwszego kroku — przejdzie na BackLink w kolejnym";

/** Pliki, które jeszcze mają ręczny link ze strzałką `<ArrowLeft`. */
const ARROW_LEFT_EXCEPTIONS: Record<string, string> = {
  "src/app/dashboard/ai-assistant/business/page.tsx": NEXT_STEP,
  "src/app/dashboard/ai-assistant/trends/page.tsx": NEXT_STEP,
  "src/app/dashboard/ai-recommendations/page.tsx": NEXT_STEP,
  "src/app/dashboard/ai-usage/page.tsx": NEXT_STEP,
  "src/app/dashboard/content-generator/page.tsx": NEXT_STEP,
  "src/app/dashboard/content-generator/newsletters/_components/newsletter-header.tsx": NEXT_STEP,
  "src/app/dashboard/employees/add/page.tsx": NEXT_STEP,
  "src/app/dashboard/employees/[id]/schedule/_components/schedule-header.tsx": NEXT_STEP,
  "src/app/dashboard/invoices/[id]/page.tsx": NEXT_STEP,
  "src/app/dashboard/products/[id]/page.tsx": NEXT_STEP,
  "src/app/dashboard/promo-codes/_components/PromoCodesHeader.tsx": NEXT_STEP,
  "src/app/dashboard/services/[id]/_components/service-header.tsx": NEXT_STEP,
  "src/app/dashboard/subscription/payments/page.tsx":
    "strona płatności — zmiany tylko w pełnym procesie z recenzją płatności",
};

/** Pliki, które jeszcze mają etykietę „Dashboard” na linku do pulpitu. */
const LABEL_EXCEPTIONS: Record<string, string> = {
  "src/app/dashboard/subscription/success/page.tsx":
    "przycisk po opłaceniu subskrypcji (nie powrót z nagłówka); strona płatności — pełny proces",
};

const ARROW_LEFT_ELEMENT = /<ArrowLeft\b/;
const DASHBOARD_LABELS = [
  />\s*Dashboard\s*</,
  /^\s*Dashboard\s*$/m,
  /^\s*Powr[óo]t\s*$/m,
  /Powr[óo]t do (dashboardu|pulpitu)/i,
];

function dashboardFiles(): string[] {
  return readdirSync(join(process.cwd(), DASHBOARD_DIR), { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".tsx"))
    .map((f) => `${DASHBOARD_DIR}/${f.split("\\").join("/")}`)
    .sort();
}

function read(file: string): string {
  return readFileSync(join(process.cwd(), file), "utf8");
}

/**
 * Strony pierwszego poziomu wprost z menu bocznego (PRIMARY_NAV + MORE_NAV),
 * żeby lista nie rozjechała się z nawigacją. „Dziś” (/dashboard) pomijamy —
 * jego katalog obejmuje cały panel.
 */
function firstLevelSections(): string[] {
  const hrefs = [...read(SIDEBAR).matchAll(/href: "\/dashboard\/([a-z-]+)"/g)].map((m) => m[1]!);
  return [...new Set(hrefs)].sort();
}

describe("jeden wzorzec powrotu w panelu", () => {
  const files = dashboardFiles();

  it("skan widzi strony panelu", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(firstLevelSections()).toEqual(
      expect.arrayContaining(["calendar", "clients", "results", "settings", "booking", "subscription"]),
    );
  });

  it("brak ręcznych linków ze strzałką poza BackLink (oprócz wyjątków)", () => {
    const offenders = files.filter((f) => !(f in ARROW_LEFT_EXCEPTIONS) && ARROW_LEFT_ELEMENT.test(read(f)));
    expect(offenders).toEqual([]);
  });

  it("brak etykiet „Dashboard” / „Powrót do dashboardu” (oprócz wyjątków)", () => {
    const offenders = files.filter(
      (f) => !(f in LABEL_EXCEPTIONS) && DASHBOARD_LABELS.some((re) => re.test(read(f))),
    );
    expect(offenders).toEqual([]);
  });

  it.each(Object.keys(ARROW_LEFT_EXCEPTIONS))("wyjątek %s nadal dotyczy (inaczej usuń go z listy)", (f) => {
    expect(ARROW_LEFT_ELEMENT.test(read(f))).toBe(true);
  });

  it.each(Object.keys(LABEL_EXCEPTIONS))("wyjątek etykiety %s nadal dotyczy", (f) => {
    expect(DASHBOARD_LABELS.some((re) => re.test(read(f)))).toBe(true);
  });

  it.each(firstLevelSections())("strona pierwszego poziomu /dashboard/%s nie ma przycisku powrotu", (section) => {
    const dir = `${DASHBOARD_DIR}/${section}/`;
    // Sama strona i jej komponenty nagłówka (bez podstron w podkatalogach).
    const own = files.filter(
      (f) => f === `${dir}page.tsx` || (f.startsWith(`${dir}_components/`) && f.slice(dir.length + 12).indexOf("/") === -1),
    );
    expect(own).toContain(`${dir}page.tsx`);
    const withBack = own.filter((f) => /<BackLink\b|\bbackHref=/.test(read(f)));
    expect(withBack).toEqual([]);
  });
});
