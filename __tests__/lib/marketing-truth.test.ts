/**
 * Strażnik „prawdy w marketingu” (plan wejścia na rynek: B9, zadanie 1.3).
 *
 * Teksty sprzedażowe nie mogą obiecywać funkcji, które są wyłączone globalnie
 * (`hardOff` w `src/lib/features.ts`), zadatków płatnych online (decyzja D1)
 * ani powoływać się na zmyślony dowód społeczny (liczba salonów, oceny,
 * opinie). Test czyta źródła stron i pilnuje, żeby te obietnice nie wróciły.
 *
 * Nie mogą też obiecywać funkcji, których w kodzie w ogóle nie ma (analiza
 * sentymentu opinii).
 *
 * Lista modułów zamrożonych pochodzi z rejestru (`MODULES` z flagą `hardOff`),
 * nie z tego pliku. Tu żyje tylko mapa „moduł zamrożony → po czym poznać jego
 * obietnicę w tekście” (`FROZEN_MODULE_PROMISES`); test kompletności pada,
 * gdy rejestr i mapa się rozjadą.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { MODULES, isDepositEnabled } from "@/lib/features";
import { PLAN_FEATURES, PLAN_SUMMARY } from "@/lib/plan-features";

const ROOT = process.cwd();
const read = (relPath: string) => readFileSync(join(ROOT, relPath), "utf8");

/**
 * Źródło bez komentarzy `//` i `/* *\/`. Skaner idzie znak po znaku i omija
 * literały napisów ('…', "…", `…`), więc „/*” albo „//” w napisie (glob
 * ścieżki, adres URL) nie zjada kodu za sobą, jak robiło to wyrażenie
 * regularne. Zwykły napis kończy się najpóźniej na końcu linii, żeby
 * niedomknięty cudzysłów (np. apostrof w tekście JSX) nie połknął reszty
 * pliku. Nie rozpoznaje literałów wyrażeń regularnych ani backticka wewnątrz
 * `${…}` — w plikach, które sprawdza ten strażnik, ich nie ma.
 */
function stripComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '"' || ch === "'" || ch === "`") {
      const start = i;
      i++;
      while (i < source.length && source[i] !== ch) {
        if (ch !== "`" && source[i] === "\n") break;
        if (source[i] === "\\") i++;
        i++;
      }
      i++;
      out += source.slice(start, i);
    } else if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
    } else if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

const SALES_DIR = "src/app/(site)/dla-salonow/_components";
// Strona sprzedażowa jest na `/` (`(site)/page.tsx`); `/dla-salonow`
// przekierowuje tam, a sekcje zostały w `dla-salonow/_components`.
const SALES_FILES = [
  "src/app/(site)/page.tsx",
  "src/app/(site)/dla-salonow/page.tsx",
  ...readdirSync(join(ROOT, SALES_DIR)).map((f) => `${SALES_DIR}/${f}`),
];

// Pliki, które pokazują ofertę planów: strona sprzedażowa, cennik, wybór
// planu przy rejestracji, panel subskrypcji, bramka planu Pro.
const SUBSCRIPTION_DIR = "src/app/dashboard/subscription/_components";
const PLAN_OFFER_FILES = [
  ...SALES_FILES,
  "src/app/(site)/pricing/page.tsx",
  "src/components/auth/_components/StepPlanSelection.tsx",
  "src/components/dashboard/create-salon-prompt.tsx",
  "src/components/subscription/pro-plan-gate.tsx",
  ...readdirSync(join(ROOT, SUBSCRIPTION_DIR)).map((f) => `${SUBSCRIPTION_DIR}/${f}`),
];

const VOICE = /g[łl]osow|odbieranie po[łl][ąa]cze[ńn]/i;
const VIDEO = /wideo|video/i;
const SOCIAL_POSTS = /post(y|[óo]w)\b[^"\n]*social/i;
const FISCAL = /drukark[ąa] fiskaln/i;
const ONLINE_DEPOSITS = /Stripe \+ Blik|p[łl]atno[śs]ci zadatk[óo]w|zadatk[óo]w przez Stripe/i;
// Zadatek jest wyłączony w całej aplikacji (`isDepositEnabled()`), więc oferta
// planów nie może go obiecywać w żadnej postaci — także „ustalanego przez salon”.
const ANY_DEPOSIT = /zadat/i;
// Analizy sentymentu nie ma w kodzie: `grep -rniE "sentyment|sentiment" src`
// nie znajduje żadnej implementacji.
const SENTIMENT = /sentyment|sentiment/i;
// Odpowiedzi na opinie AI tylko generuje, na żądanie właściciela (przycisk
// „Generuj odpowiedz AI” w `src/app/dashboard/reviews/page.tsx`); zapisuje je
// człowiek. Nic nie odpowiada automatycznie — nie ma takiego zadania cron.
const AUTO_REVIEW_REPLIES = /automatyczn[a-z]* odpowied/i;
// Znaczek przy planie nie może twierdzić nic o popularności (nie mamy liczb,
// które by to pokrywały) ani oceniać planu („Polecany” — ocena bez podstaw
// przy planie trzy razy droższym). Znaczek opisuje różnicę: „Z asystentem AI”.
const POPULARITY_CLAIM =
  /najpopularniejsz|najcz[ęe]stszy wyb[óo]r|najcz[ęe][śs]ciej wybieran|polecan/i;
const FAKE_SOCIAL_PROOF = /setek salon|Tester Beta|zadowolonych w[łl]a[śs]cicieli|>4[.,]9</i;
// „Asystent AI content” obiecywał generowanie treści marketingowych. Po
// zamrożeniu newsletterów i postów social zostaje z niego tylko generowanie
// opisów usług — i tak ma się to nazywać.
const AI_CONTENT =
  /asystent\w*\s+(AI\s+)?content|content\s+marketing|generowani[ea]\s+tre[śs]ci/i;

/**
 * Po czym poznać w tekście obietnicę modułu zamrożonego. Klucze muszą być
 * dokładnie zbiorem modułów `hardOff` z rejestru — zamrożenie nowego modułu
 * bez wzorca albo odmrożenie bez zdjęcia wzorca czerwieni test kompletności.
 */
const FROZEN_MODULE_PROMISES: Record<string, RegExp> = {
  voiceAi: VOICE,
  videoGen: VIDEO,
  socialPosts: SOCIAL_POSTS,
  fiscal: FISCAL,
  loyalty: /lojalno[śs]ciow|punkt(y|[óo]w) za wizyt/i,
  newsletters: /newsletter/i,
  invoices: /faktur/i,
  clientMarketing: /urodzin|t[ęe]sknimy/i,
  aiNotifications: /powiadomie\S+ (pisan|generowan|personalizowan)\S+ przez AI/i,
  // `(?<!\.)` — wywołanie `router.push(...)` to kod, nie obietnica.
  pushNotifications: /(?<!\.)\bpush\b/i,
  complexPromotions: /happy\s*hours|pakiet\w*\s+us[łl]ug|\b2\s*\+\s*1\b|pierwsz\w+ wizyt/i,
  imageGen: /baner|ilustracj|grafik\w* (AI|do post)|generowani\w* (obraz|grafik)|\bImagen\b/i,
  reviews: /opini|recenzj/i,
  // Katalog salonów: klient nie znajdzie salonu w MyHelper, tylko z linku salonu.
  salonCatalog: /katalog\w* salon|przegl[ąa]da\w* salon|znajd\w* salon|wyszukiw\w* salon/i,
  favoriteSalons: /ulubion/i,
};

/**
 * Wyjątki od wzorców modułów zamrożonych w plikach oferty — z powodem.
 * Wpis zwalnia jeden plik z jednego wzorca, nic więcej.
 */
const FROZEN_PROMISE_EXCEPTIONS: Record<string, string[]> = {};

// Huby panelu z kafelkami funkcji i bramką planu Pro.
const HUB_FILES = [
  "src/app/dashboard/ai-assistant/page.tsx",
  "src/app/dashboard/content-generator/page.tsx",
];

/**
 * Źródło huba bez importów i bez kafelków ukrytych przez rejestr: kafelek
 * z `module: "<klucz zamrożony>"` nie jest pokazywany (filtr `modules[...]`),
 * więc jego tekst nie jest obietnicą. Wszystko inne użytkownik widzi.
 */
function visibleHubText(relPath: string): string {
  return read(relPath)
    .replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/\{[^{}]*?module: "(\w+)",\s*\}/g, (tile, key: string) =>
      (FROZEN_MODULE_KEYS as string[]).includes(key) ? "" : tile
    );
}

const FROZEN_MODULE_KEYS = MODULES.filter((m) => m.hardOff).map((m) => m.key);

function expectNoMatch(relPath: string, pattern: RegExp) {
  const match = read(relPath).match(pattern);
  expect(match?.[0], `${relPath} zawiera „${match?.[0]}”`).toBeUndefined();
}

describe("prawda w marketingu", () => {
  it("każdy moduł zamrożony w rejestrze ma wzorzec obietnicy — i żaden inny", () => {
    // Lista modułów pochodzi z rejestru. Jeśli moduł zostanie zamrożony albo
    // odmrożony, mapę wzorców trzeba świadomie zaktualizować razem z tekstami.
    expect(FROZEN_MODULE_KEYS.length).toBeGreaterThan(0);
    expect(Object.keys(FROZEN_MODULE_PROMISES).sort()).toEqual([...FROZEN_MODULE_KEYS].sort());
  });

  describe("strona sprzedażowa /dla-salonow", () => {
    it.each(SALES_FILES)("%s nie obiecuje wyłączonych funkcji", (file) => {
      expectNoMatch(file, VOICE);
      expectNoMatch(file, VIDEO);
      expectNoMatch(file, SOCIAL_POSTS);
      expectNoMatch(file, FISCAL);
      expectNoMatch(file, ONLINE_DEPOSITS);
      expectNoMatch(file, /Stripe/);
    });

    it.each(SALES_FILES)("%s nie zawiera zmyślonego dowodu społecznego", (file) => {
      expectNoMatch(file, FAKE_SOCIAL_PROOF);
      expectNoMatch(file, /30\+/);
      expectNoMatch(file, /ekskluzywny dost[ęe]p/i);
    });

    // Obrazy strony to prawdziwe zrzuty aplikacji z public/marketing/
    // (workflow Marketing Screenshots z gałęzi feat/zrzuty-ci, docs/marketing/zrzuty.md).
    // Literówka w ścieżce dałaby pusty
    // kadr bez błędu budowy, a zdjęcia z banku nie pokazują produktu.
    const MARKETING_IMAGE = /["'`](\/marketing\/[^"'`]+)["'`]/g;
    const marketingImages = SALES_FILES.flatMap((file) =>
      [...read(file).matchAll(MARKETING_IMAGE)].map((m) => [file, m[1]!] as [string, string]),
    );

    it("strona pokazuje zrzuty z /marketing/ (strażnik, żeby test nie przechodził pusto)", () => {
      expect(marketingImages.length).toBeGreaterThanOrEqual(5);
    });

    // Salon na zrzutach jest fikcyjny (scripts/seed-demo.ts). Bez dopisku
    // czytelnik uznałby go za istniejącego klienta — zmyślony dowód społeczny.
    const DEMO_NOTE = "Salon demonstracyjny, dane przykładowe.";
    const filesWithShots = [...new Set(marketingImages.map(([file]) => file))];

    it("strażnik dopisku ma pliki do sprawdzenia", () => {
      expect(filesWithShots.length).toBeGreaterThanOrEqual(2);
    });

    it.each(filesWithShots)("%s: przy zrzutach jest dopisek o salonie demonstracyjnym", (file) => {
      expect(read(file)).toContain(DEMO_NOTE);
    });

    it("seed salonu demo ma jawnie fikcyjny adres", () => {
      const seed = read("scripts/seed-demo.ts");
      expect(seed).toMatch(/address: "ul\. Przykładowa 1, 00-000 Miasto"/);
      expect(seed).not.toMatch(/Długa 14|31-147|Kraków/);
    });

    it.each(marketingImages)("%s: obraz %s istnieje w public", (_file, src) => {
      expect(existsSync(join(ROOT, "public", src))).toBe(true);
    });

    it.each(SALES_FILES)("%s nie używa zdjęć stockowych", (file) => {
      expectNoMatch(file, /hero-salon\.jpg|salon-stylist\.jpg|unsplash/i);
    });

    it("sekcja opinii jest usunięta", () => {
      expect(existsSync(join(ROOT, SALES_DIR, "DlaSalonowTestimonials.tsx"))).toBe(false);
      expectNoMatch("src/app/(site)/dla-salonow/page.tsx", /Testimonials/);
      expectNoMatch("src/app/(site)/page.tsx", /Testimonials/);
    });
  });

  describe("cennik /pricing", () => {
    const file = "src/app/(site)/pricing/page.tsx";

    it("nie obiecuje wyłączonych funkcji ani zadatków online", () => {
      expectNoMatch(file, VOICE);
      expectNoMatch(file, VIDEO);
      expectNoMatch(file, SOCIAL_POSTS);
      expectNoMatch(file, FISCAL);
      expectNoMatch(file, ONLINE_DEPOSITS);
      expectNoMatch(file, /Widget planowania/i);
    });
  });

  describe("rejestracja i logowanie", () => {
    it("panel boczny nie powołuje się na setki salonów ani zmyśloną opinię", () => {
      const file = "src/app/(auth)/layout.tsx";
      expectNoMatch(file, /setek salon[óo]w/i);
      expectNoMatch(file, /Anna K\./);
      expectNoMatch(file, /&ldquo;/);
    });
  });

  describe("panel: subskrypcja i hub AI", () => {
    it("dialogi zmiany planu nie wspominają asystenta głosowego", () => {
      expectNoMatch("src/app/dashboard/subscription/_components/plan-actions.tsx", VOICE);
    });

    it("kafelek generatora treści i bramka Pro nie obiecują wideo ani postów social", () => {
      const source = read("src/app/dashboard/ai-assistant/page.tsx");
      // Kafelek asystenta głosowego zostaje w kodzie, ale jest ukryty flagą
      // modułu voiceAi (hardOff) — sprawdzamy pozostałe teksty.
      const withoutVoiceTile = source.replace(/\{\s*icon: Mic,[\s\S]*?module: "voiceAi",\s*\},/, "");
      expect(withoutVoiceTile).not.toMatch(VOICE);
      expect(withoutVoiceTile).not.toMatch(VIDEO);
      expect(withoutVoiceTile).not.toMatch(/Posty social/i);
    });

    it("bramka Pro generatora treści nie obiecuje postów social ani widgetu planowania", () => {
      const source = read("src/app/dashboard/content-generator/page.tsx");
      const gate = source.slice(source.indexOf("proBenefits"));
      expect(gate).not.toMatch(SOCIAL_POSTS);
      expect(gate).not.toMatch(/Widget planowania/i);
    });

    it("bramka Pro kosztów AI nie obiecuje wideo", () => {
      const source = read("src/app/dashboard/ai-usage/page.tsx");
      const gate = source.slice(source.indexOf("proBenefits"));
      expect(gate).not.toMatch(VIDEO);
    });
  });

  describe("moduły zamrożone w tekstach oferty i w hubach panelu", () => {
    it.each(PLAN_OFFER_FILES)("%s nie obiecuje funkcji modułu zamrożonego", (file) => {
      for (const key of FROZEN_MODULE_KEYS) {
        if (FROZEN_PROMISE_EXCEPTIONS[file]?.includes(key)) continue;
        expectNoMatch(file, FROZEN_MODULE_PROMISES[key]!);
      }
    });

    it.each(PLAN_OFFER_FILES)("%s nie obiecuje „asystenta AI content”", (file) => {
      expectNoMatch(file, AI_CONTENT);
    });

    it("wyjątki dotyczą istniejących plików i kluczy zamrożonych", () => {
      for (const [file, keys] of Object.entries(FROZEN_PROMISE_EXCEPTIONS)) {
        expect(PLAN_OFFER_FILES, file).toContain(file);
        for (const key of keys) {
          expect(FROZEN_MODULE_KEYS as string[], key).toContain(key);
          // Wyjątek bez trafienia jest martwy — trzeba go usunąć.
          expect(read(file), `${file}: ${key}`).toMatch(FROZEN_MODULE_PROMISES[key]!);
        }
      }
    });

    it.each(HUB_FILES)("%s: widoczne kafelki i bramka Pro nie obiecują funkcji zamrożonych", (file) => {
      const visible = visibleHubText(file);
      // Kontrola, że filtr nie wyciął całego pliku.
      expect(visible).toMatch(/ProPlanGate/);
      // Szablony treści prowadzą wyłącznie do zamrożonych newsletterów —
      // kafelek jest schowany razem z nimi, a szablonów nie obiecujemy.
      expect(visible).not.toMatch(/szablon/i);
      for (const key of FROZEN_MODULE_KEYS) {
        const match = visible.match(FROZEN_MODULE_PROMISES[key]!);
        expect(match?.[0], `${file} obiecuje moduł zamrożony ${key}: „${match?.[0]}”`).toBeUndefined();
      }
    });
  });

  describe("teksty zmienione przy zamrożeniu mają polskie znaki", () => {
    it.each<[string, string]>([
      [
        "src/app/dashboard/settings/page.tsx",
        "Kanały powiadomień: przypomnienia SMS i potwierdzenia płatności",
      ],
      [
        "src/app/dashboard/settings/notifications/page.tsx",
        "Przejdź do strony powiadomień, aby sprawdzić wysłane powiadomienia",
      ],
      [
        "src/app/dashboard/subscription/_components/plan-actions.tsx",
        "Funkcje planu Pro, które stracisz",
      ],
    ])("%s zawiera „%s”", (file, text) => {
      expect(read(file)).toContain(text);
    });
  });

  describe("oferta planów: cennik, rejestracja, panel subskrypcji", () => {
    it.each(PLAN_OFFER_FILES)("%s nie obiecuje analizy sentymentu", (file) => {
      expectNoMatch(file, SENTIMENT);
    });

    it.each(PLAN_OFFER_FILES)("%s nie obiecuje automatycznych odpowiedzi na opinie", (file) => {
      expectNoMatch(file, AUTO_REVIEW_REPLIES);
    });

    it.each(PLAN_OFFER_FILES)("%s nie twierdzi, że któryś plan jest najpopularniejszy ani polecany", (file) => {
      expectNoMatch(file, POPULARITY_CLAIM);
    });

    it.each(PLAN_OFFER_FILES)("%s nie obiecuje zadatków, dopóki są wyłączone", (file) => {
      if (isDepositEnabled()) return;
      expectNoMatch(file, ANY_DEPOSIT);
    });
  });

  describe("listy funkcji planów (źródło dla tabeli subscription_plans)", () => {
    const all = [...PLAN_FEATURES.basic, ...PLAN_FEATURES.pro];

    it.each([...all, PLAN_SUMMARY.basic, PLAN_SUMMARY.pro])("„%s” nie obiecuje wyłączonej funkcji", (feature) => {
      for (const key of FROZEN_MODULE_KEYS) {
        expect(feature, `moduł zamrożony: ${key}`).not.toMatch(FROZEN_MODULE_PROMISES[key]!);
      }
      expect(feature).not.toMatch(AI_CONTENT);
      expect(feature).not.toMatch(/Stripe|Blik/i);
      expect(feature).not.toMatch(/Widget planowania/i);
      expect(feature).not.toMatch(SENTIMENT);
      expect(feature).not.toMatch(AUTO_REVIEW_REPLIES);
      expect(feature).not.toMatch(POPULARITY_CLAIM);
      if (!isDepositEnabled()) expect(feature).not.toMatch(ANY_DEPOSIT);
    });

    it("plan Pro nadal obiecuje generowanie opisów usług (jedyne, co zostało z „AI content”)", () => {
      expect(PLAN_FEATURES.pro).toContain("Generowanie opisów usług");
    });

    it("plan Pro zaczyna się od wiersza, który filtruje dialog upgrade'u", () => {
      // plan-actions.tsx pomija dokładnie ten tekst na liście „Dodatkowe funkcje".
      expect(PLAN_FEATURES.pro[0]).toBe("Wszystko z planu Basic");
    });

    it("oba plany mają niepuste listy bez duplikatów", () => {
      expect(PLAN_FEATURES.basic.length).toBeGreaterThan(0);
      expect(PLAN_FEATURES.pro.length).toBeGreaterThan(0);
      expect(new Set(all).size).toBe(all.length);
    });

    // Każde miejsce, które pokazuje albo zapisuje listę funkcji planu, woła
    // `src/lib/plan-features.ts` — import ORAZ wywołanie, nie samo słowo
    // w komentarzu. Że pokazane pozycje są równe wynikowi tych funkcji,
    // sprawdza `__tests__/components/PlanFeaturesSingleSource.test.tsx`.
    const CONSUMERS: Array<[file: string, call: RegExp]> = [
      ["src/app/api/subscription-plans/route.ts", /\bfeaturesFor\(|PLAN_FEATURES\.(basic|pro)/],
      ["src/app/api/subscriptions/current/route.ts", /\bfeaturesFor\(/],
      // Seed zapisuje plany przez scripts/seed-plans.ts (seed-test.ts tylko woła seedPlans — pilnuje __tests__/lib/seed-plans.test.ts).
      ["scripts/seed-plans.ts", /PLAN_FEATURES\[slug\]|PLAN_FEATURES\.(basic|pro)/],
      ["src/app/(site)/dla-salonow/_components/DlaSalonowPricing.tsx", /\bplanHighlights\(/],
      ["src/app/(site)/pricing/page.tsx", /\bfeaturesFor\(/],
      ["src/components/dashboard/create-salon-prompt.tsx", /\bplanHighlights\(/],
      ["src/app/dashboard/subscription/_components/plan-actions.tsx", /\bproOnlyFeatures\(/],
      ["src/components/auth/_components/StepPlanSelection.tsx", /PLAN_SUMMARY\.(basic|pro)/],
    ];

    it("wybór planu przy rejestracji bierze opisy planów z PLAN_SUMMARY, nie z ręki", () => {
      const source = read("src/components/auth/_components/StepPlanSelection.tsx");
      expect(source).toMatch(/\{PLAN_SUMMARY\.basic\}/);
      expect(source).toMatch(/\{PLAN_SUMMARY\.pro\}/);
      expect(source).not.toMatch(/Pe[łl]ne zarz[ąa]dzanie salonem|Pe[łl]na funkcjonalno[śs][ćc]/);
    });

    /** Źródło bez komentarzy (stripComments): słowo w komentarzu nie jest wywołaniem. */
    const code = (relPath: string) => stripComments(read(relPath));

    it.each(CONSUMERS)("%s importuje i woła jedno źródło list funkcji", (file, call) => {
      const source = code(file);
      expect(source).toMatch(/from ["'](@\/lib\/plan-features|\.\.\/src\/lib\/plan-features)["']/);
      expect(source).toMatch(call);
    });

    it.each(CONSUMERS)("%s nie ma listy funkcji wpisanej ręcznie", (file) => {
      const source = code(file);
      // Ręczna kopia: tablica napisów pod kluczem `features` albo wiersz
      // tabeli porównania `{ name: "…", basic: …, pro: … }`.
      expect(source).not.toMatch(/features:\s*\[\s*["'`]/);
      expect(source).not.toMatch(/name:\s*["'`][^"'`]+["'`],\s*basic:/);
    });

    it("cennik renderuje PlanPriceHeadline i nie ma tekstu „PLN / mies.”", () => {
      const source = code("src/app/(site)/pricing/page.tsx");
      expect(source).toMatch(/<PlanPriceHeadline\b/);
      expect(source).not.toMatch(/PLN\s*\/\s*mies/);
    });

    it("cennik nie wspomina planu Pro ani AI", () => {
      const source = code("src/app/(site)/pricing/page.tsx");
      expect(source).not.toMatch(/\bPro\b|["']pro["']|\bAI\b|asystent/i);
    });

    it("sekcja cennika /dla-salonow renderuje PlanPriceHeadline i nie ma tekstu „PLN / mies.”", () => {
      const source = code("src/app/(site)/dla-salonow/_components/DlaSalonowPricing.tsx");
      expect(source).toMatch(/<PlanPriceHeadline\b/);
      expect(source).not.toMatch(/PLN\s*\/\s*mies/);
    });

    it("sekcja cennika /dla-salonow nie wspomina planu Pro ani AI", () => {
      const source = code("src/app/(site)/dla-salonow/_components/DlaSalonowPricing.tsx");
      expect(source).not.toMatch(/\bPro\b|["']pro["']|\bAI\b|asystent/i);
    });
  });
});

describe("stripComments (pomocnik strażnika)", () => {
  it("usuwa komentarze // i /* */, zostawia kod", () => {
    expect(stripComments("a(); // planPriceHeadline(1)\nb(); /* planPriceHeadline(2) */ c();")).toBe(
      "a(); \nb();  c();"
    );
  });

  it("nie zjada kodu między „/*” w napisie a późniejszym „*/”", () => {
    const source = 'const glob = "src/**/*.tsx"; planPriceHeadline(x); /* koniec */';
    expect(stripComments(source)).toContain("planPriceHeadline(x)");
  });

  it("„//” w napisie (adres URL) nie jest komentarzem", () => {
    expect(stripComments('fetch("https://x.pl"); planPriceHeadline(x);')).toContain("planPriceHeadline(x)");
  });

  it("niedomknięty apostrof kończy się na końcu linii", () => {
    expect(stripComments("<p>Don't</p>\nplanPriceHeadline(x);")).toContain("planPriceHeadline(x)");
  });
});

describe("cena netto na kartach planu", () => {
  const code = (relPath: string) => stripComments(read(relPath));

  const SOURCE_FILE = /\.(ts|tsx)$/;
  const sourceFiles = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
    .filter((f) => SOURCE_FILE.test(f))
    .map((f) => join("src", f));

  const COMPONENT_FILE = join("src", "components", "subscription", "plan-price-headline.tsx");
  const PRICE_LIB_FILE = join("src", "lib", "plan-price.ts");

  /**
   * Plik pokazuje cenę z gwiazdką, gdy woła planPriceHeadline() (także jako
   * `moduł.planPriceHeadline(`), renderuje <PlanPriceHeadline> albo importuje
   * którąś z tych nazw. Import łapie wywołanie przez alias
   * (`import { planPriceHeadline as h }`) i przekazanie funkcji dalej, bo nazwa
   * oryginału stoi w klamrach importu.
   */
  const PRICE_IMPORT = /import\s*\{[^}]*\b(?:planPriceHeadline|PlanPriceHeadline)\b[^}]*\}\s*from/;
  const showsPrice = (source: string) =>
    /(?<!function )\bplanPriceHeadline\(/.test(source) ||
    /<PlanPriceHeadline\b/.test(source) ||
    PRICE_IMPORT.test(source);
  const headlineFiles = sourceFiles.filter((f) => f !== COMPONENT_FILE && showsPrice(code(f)));

  const FOOTNOTE = /\{PRICE_NET_FOOTNOTE\}|<PlanPriceFootnote\b/;

  /**
   * Komponenty z ceną bez własnego przypisu, bo zawsze stoją w karcie, która
   * go renderuje: plik → karta-rodzic i znacznik komponentu w niej.
   */
  const RENDERED_INSIDE: Record<string, { parent: string; tag: RegExp }> = {
    [join(SUBSCRIPTION_DIR, "trial-notice.tsx")]: {
      parent: join(SUBSCRIPTION_DIR, "current-plan-card.tsx"),
      tag: /<TrialNotice\b/,
    },
  };

  it("cena z gwiazdką jest co najmniej na cenniku, /dla-salonow, w rejestracji, w oknie tworzenia salonu i w panelu subskrypcji", () => {
    expect(headlineFiles).toEqual(
      expect.arrayContaining([
        join("src", "app", "(site)", "pricing", "page.tsx"),
        join("src", "app", "(site)", "dla-salonow", "_components", "DlaSalonowPricing.tsx"),
        join("src", "components", "auth", "_components", "StepPlanSelection.tsx"),
        join("src", "components", "auth", "_components", "StepAccountDetails.tsx"),
        join("src", "components", "auth", "_components", "StepConfirmation.tsx"),
        join("src", "components", "dashboard", "create-salon-prompt.tsx"),
        join(SUBSCRIPTION_DIR, "current-plan-card.tsx"),
        join(SUBSCRIPTION_DIR, "trial-notice.tsx"),
        join(SUBSCRIPTION_DIR, "plan-actions.tsx"),
      ])
    );
  });

  it("strażnik widzi wywołanie przez alias importu", () => {
    const aliased = 'import { planPriceHeadline as h } from "@/lib/plan-price";\nh(49);';
    expect(showsPrice(stripComments(aliased))).toBe(true);
  });

  // Cena z gwiazdką bez przypisu „*ceny netto” byłaby ceną bez dopisku netto.
  it.each(headlineFiles.map((f) => [f]))("%s pokazuje przypis „*ceny netto”", (file) => {
    const inside = RENDERED_INSIDE[file];
    if (inside) {
      const parent = code(inside.parent);
      expect(parent).toMatch(inside.tag);
      expect(parent).toMatch(FOOTNOTE);
      return;
    }
    expect(code(file)).toMatch(FOOTNOTE);
  });

  it("wyjątki RENDERED_INSIDE to pliki z ceną (bez martwych wpisów)", () => {
    for (const file of Object.keys(RENDERED_INSIDE)) {
      expect(headlineFiles).toContain(file);
    }
  });

  it.each(headlineFiles.map((f) => [f]))("%s nie podaje stawki VAT ani kwoty brutto", (file) => {
    const source = code(file);
    expect(source).not.toMatch(/\bplanPriceText\(|\bplanGrossText\(|VAT|brutto/);
  });

  it("cenę bez gwiazdki (planPriceMonthly) składa tylko PlanPriceHeadline", () => {
    const users = sourceFiles.filter(
      (f) => f !== COMPONENT_FILE && f !== PRICE_LIB_FILE && /\bplanPriceMonthly\b/.test(code(f))
    );
    expect(users).toEqual([]);
  });

  // „PLN / mies.” i „zł / mies.” to stary format ceny, często bez „netto”.
  it("w src nie ma ceny w formacie „PLN / mies.” ani „zł / mies.”", () => {
    const offenders = sourceFiles.filter((f) => /(?:PLN|zł)\s*\/\s*mies\b/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  // Kwota z wyrażenia i dopisany ukośnik („{kwota} / mies.”, „{x}/miesiąc”)
  // omija regułę wyżej, bo przed ukośnikiem nie stoi „PLN” ani „zł”. W
  // interfejsie cenę miesięczną składa tylko PlanPriceHeadline.
  it("w plikach .tsx „/ mies.” i „/miesiąc” stoją tylko w PlanPriceHeadline", () => {
    const offenders = sourceFiles.filter(
      (f) => f.endsWith(".tsx") && f !== COMPONENT_FILE && /\/\s*mies(?:\.|iąc)/.test(code(f))
    );
    expect(offenders).toEqual([]);
  });

  it.each(["src/app/layout.tsx", "src/app/manifest.ts"])(
    "%s: opis strony z ceną przez planNetText, bez stawki VAT",
    (file) => {
      const source = code(file);
      expect(source).toMatch(/\bplanNetText\(/);
      expect(source).not.toMatch(/\bplanPriceText\(|VAT/);
    }
  );
});
