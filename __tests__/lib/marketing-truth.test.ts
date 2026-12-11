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
import { CHEAP_AI_FEATURES, PLAN_AI_LIMITS, type CheapAIFeature } from "@/lib/ai/plan-ai-limits";
import { MODULES, isDepositEnabled } from "@/lib/features";
import { AI_TOPIC } from "../helpers/ai-topic";
import { BASIC_EMPLOYEE_LIMIT, PLAN_FEATURE_KEYS } from "@/lib/plan-access";
import {
  PLAN_AI_FEATURE_ROWS,
  PLAN_FEATURES,
  PLAN_FEATURE_ROWS,
  PLAN_SUMMARY,
  featuresFor,
  proOnlyFeatures,
} from "@/lib/plan-features";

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

// Pliki, które pokazują ofertę planów: strona sprzedażowa, cennik, zdanie
// o okresie próbnym (także w rejestracji, która nie ma już wyboru planu),
// panel subskrypcji, bramka planu Pro.
const SUBSCRIPTION_DIR = "src/app/dashboard/subscription/_components";
const PLAN_OFFER_FILES = [
  ...SALES_FILES,
  "src/app/(site)/pricing/page.tsx",
  "src/app/(site)/pricing/_components/PricingPlans.tsx",
  "src/components/auth/_components/StepAccountDetails.tsx",
  "src/lib/trial-offer.ts",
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

    // Salon na zrzutach jest fikcyjny (scripts/seed-demo.ts). Dopisek przy
    // zrzutach nie jest wymagany (decyzja właściciela): fikcyjny adres salonu
    // demo pilnuje test niżej.

    it("seed salonu demo ma jawnie fikcyjny adres", () => {
      // Dane salonu demo (z adresem) powstają w generatorze; seed-demo.ts tylko je zapisuje.
      const seed = read("scripts/seed-demo-data.ts");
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
    const file = "src/app/(site)/pricing/_components/PricingPlans.tsx";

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

    it("bramka huba AI: opis z PLAN_SUMMARY.pro, bez obietnicy treści marketingowych", () => {
      const source = stripComments(read("src/app/dashboard/ai-assistant/page.tsx"));
      expect(source).toMatch(/featureDescription=\{PLAN_SUMMARY\.pro\}/);
      expect(source).not.toMatch(/tre[śs]ci marketingow/i);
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

    it("opisy usług (jedyne, co zostało z „AI content”) są w planie Basic, nie jako różnica Pro", () => {
      expect(PLAN_FEATURES.basic.some((row) => /opis\w* us[łl]ug/i.test(row))).toBe(true);
      expect(proOnlyFeatures().some((row) => /opis\w* us[łl]ug/i.test(row))).toBe(false);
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
      ["src/app/(site)/dla-salonow/_components/DlaSalonowPricing.tsx", /\bfeaturesFor\(/],
      ["src/app/(site)/pricing/_components/PricingPlans.tsx", /\bfeaturesFor\(/],
      // Korzyści planu Pro na bramce huba AI.
      ["src/app/dashboard/ai-assistant/page.tsx", /\bproOnlyFeatures\(/],
    ];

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

    it("cennik renderuje PlanNetPriceHeadline (netto z gwiazdką) i nie ma tekstu „PLN / mies.”", () => {
      const source = code("src/app/(site)/pricing/_components/PricingPlans.tsx");
      expect(source).toMatch(/<PlanNetPriceHeadline\b/);
      expect(source).not.toMatch(/PLN\s*\/\s*mies/);
    });

    // Strony publiczne z kartami planów (cennik i sekcja cennika strony głównej).
    const PUBLIC_PRICING_FILES = [
      "src/app/(site)/pricing/_components/PricingPlans.tsx",
      "src/app/(site)/dla-salonow/_components/DlaSalonowPricing.tsx",
    ];
    /** Kod bez komentarzy i bez linii importu (ścieżka „@/lib/ai/…” to nie tekst). */
    const codeWithoutImports = (relPath: string) =>
      code(relPath).replace(/^import[\s\S]*?from\s+["'][^"']+["'];?\s*$/gm, "");

    it.each(PUBLIC_PRICING_FILES)(
      "%s: pełne listy z featuresFor (z wierszami AI), nie skróty ani lista z API",
      (file) => {
        const source = code(file);
        expect(source).toMatch(/\bfeaturesFor\(/);
        expect(source).not.toMatch(/\bplanHighlights\(|\bproOnlyFeatures\(|\bPLAN_FEATURES\b|\bPLAN_SUMMARY\b|\.slice\(/);
        // Ethan E2 (#637): lista funkcji nie przychodzi wprost z GET /api/subscription-plans.
        expect(source).not.toMatch(/\.features\b/);
      },
    );

    it.each(PUBLIC_PRICING_FILES)(
      "%s: w kodzie nie ma tekstu o planie Pro ani AI (nazwa planu z API, zastrzeżenie AI ze stałej)",
      (file) => {
        expect(codeWithoutImports(file)).not.toMatch(/\bPro\b|["']pro["']|\bAI\b|asystent/i);
      },
    );

    it("cennik /pricing czyta wyłącznik AI na serwerze przy każdym żądaniu", () => {
      const source = code("src/app/(site)/pricing/page.tsx");
      expect(source).not.toMatch(/["']use client["']/);
      expect(source).toMatch(/aiInPlanOpen=\{isAIInPlanOpen\(\)\}/);
      expect(source).toMatch(/export const dynamic = "force-dynamic"/);
    });

    it("strona główna przekazuje wyłącznik AI do sekcji cennika przy każdym żądaniu", () => {
      const source = code("src/app/(site)/page.tsx");
      expect(source).toMatch(/<DlaSalonowPricing aiInPlanOpen=\{isAIInPlanOpen\(\)\} \/>/);
      expect(source).toMatch(/export const dynamic = "force-dynamic"/);
    });

    // Rejestracja nie ma wyboru planu: okres próbny zakłada serwer na
    // SOLD_PLAN_SLUG. Ani rejestracja, ani cennik nie mogą obiecywać planu Pro
    // w okresie próbnym ani nieść planu w adresie rejestracji.
    const REGISTRATION_FILES = [
      "src/app/(auth)/register/page.tsx",
      "src/components/auth/registration-flow.tsx",
      "src/components/auth/_hooks/use-registration.ts",
      "src/components/auth/_components/StepAccountDetails.tsx",
      "src/components/auth/_components/StepConfirmation.tsx",
    ];

    it("rejestracja bez kroku wyboru planu: plik kroku i moduł planu w adresie nie istnieją", () => {
      expect(existsSync(join(ROOT, "src/components/auth/_components/StepPlanSelection.tsx"))).toBe(false);
      expect(existsSync(join(ROOT, "src/lib/registration-plan.ts"))).toBe(false);
    });

    it.each(REGISTRATION_FILES)(
      "%s: bez planu Pro, cen, opisów planów i parametru planu w adresie",
      (file) => {
        expect(codeWithoutImports(file)).not.toMatch(
          /\bPro\b|["']pro["']|PLAN_SUMMARY|PlanPriceHeadline|priceMonthly|\?plan=|searchParams|selectedPlan/,
        );
      },
    );

    it.each([...PUBLIC_PRICING_FILES, "src/components/auth/_components/StepAccountDetails.tsx"])(
      "%s: zdanie o okresie próbnym z trialOfferText(), linki rejestracji bez planu",
      (file) => {
        const source = codeWithoutImports(file);
        expect(source).toMatch(/\{trialOfferText\(\)\}/);
        expect(source).not.toMatch(/\/register\?plan=|\/register\$\{|register\?\$\{/);
        expect(source).not.toMatch(/okres[a-z]* próbn[a-z]* bez zobowiązań|pełne AI/);
      },
    );

    it("sekcja cennika /dla-salonow renderuje PlanNetPriceHeadline (netto z gwiazdką) i nie ma tekstu „PLN / mies.”", () => {
      const source = code("src/app/(site)/dla-salonow/_components/DlaSalonowPricing.tsx");
      expect(source).toMatch(/<PlanNetPriceHeadline\b/);
      expect(source).not.toMatch(/PLN\s*\/\s*mies/);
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

describe("cena planu: cennik netto z gwiazdką i przypisem VAT, zakup brutto", () => {
  const code = (relPath: string) => stripComments(read(relPath));

  const SOURCE_FILE = /\.(ts|tsx)$/;
  const sourceFiles = readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" })
    .filter((f) => SOURCE_FILE.test(f))
    .map((f) => join("src", f));

  const COMPONENT_FILE = join("src", "components", "subscription", "plan-price-headline.tsx");
  const PRICE_LIB_FILE = join("src", "lib", "plan-price.ts");

  const PRICING_FILE = join("src", "app", "(site)", "pricing", "_components", "PricingPlans.tsx");
  const HOME_PRICING_FILE = join("src", "app", "(site)", "dla-salonow", "_components", "DlaSalonowPricing.tsx");
  const CARD_FILE = join(SUBSCRIPTION_DIR, "current-plan-card.tsx");
  // Blok zakupu w panelu (okres próbny, brak subskrypcji, anulowana): kwota brutto
  // nad polem zgody. trial-notice.tsx, no-subscription.tsx i plan-actions.tsx pokazują cenę tylko przez niego.
  const PANEL_PURCHASE_FILE = join(SUBSCRIPTION_DIR, "panel-purchase.tsx");
  const ACTIONS_FILE = join(SUBSCRIPTION_DIR, "plan-actions.tsx");
  // Wybór planu w bloku zakupu: ceny netto z gwiazdką i przypis (własny albo karty planu).
  const PLAN_CHOICE_FILE = join(SUBSCRIPTION_DIR, "plan-choice.tsx");

  /**
   * Plik pokazuje cenę, gdy renderuje komponent albo importuje jego nazwę.
   * Import łapie wywołanie przez alias (`import { planPriceHeadline as h }`)
   * i przekazanie funkcji dalej, bo nazwa oryginału stoi w klamrach importu.
   */
  const NET_IMPORT = /import\s*\{[^}]*\bPlanNetPriceHeadline\b[^}]*\}\s*from/;
  const showsNetPrice = (source: string) =>
    /<PlanNetPriceHeadline\b/.test(source) || NET_IMPORT.test(source);
  const GROSS_IMPORT = /import\s*\{[^}]*\b(?:planPriceHeadline|PlanPriceHeadline)\b[^}]*\}\s*from/;
  const showsGrossPrice = (source: string) =>
    /(?<!function )\bplanPriceHeadline\(/.test(source) ||
    /<PlanPriceHeadline\b/.test(source) ||
    GROSS_IMPORT.test(source);

  const netFiles = sourceFiles.filter((f) => f !== COMPONENT_FILE && showsNetPrice(code(f)));
  const grossFiles = sourceFiles.filter((f) => f !== COMPONENT_FILE && showsGrossPrice(code(f)));

  const NET_FOOTNOTE = /\{PRICE_NET_FOOTNOTE\}|<PlanNetPriceFootnote\b/;
  const GROSS_FOOTNOTE = /\{PRICE_VAT_FOOTNOTE\}|<PlanPriceFootnote\b/;

  /** Miejsca zakupu: pole zgody na regulamin i kwota brutto, którą pobierze płatność. */
  const PURCHASE_FILES = [PANEL_PURCHASE_FILE];

  it("cena netto z gwiazdką jest na cenniku, stronie głównej, karcie planu i przy wyborze planu w panelu (rejestracja bez cen)", () => {
    expect(netFiles).toEqual(expect.arrayContaining([PRICING_FILE, HOME_PRICING_FILE, CARD_FILE, PLAN_CHOICE_FILE]));
    expect(netFiles.filter((f) => f.includes(join("components", "auth")))).toEqual([]);
    expect(grossFiles.filter((f) => f.includes(join("components", "auth")))).toEqual([]);
  });

  // Każde miejsce z ceną z gwiazdką ma na dole przypis „* Ceny netto. Do ceny doliczamy 23% VAT.”.
  it.each(netFiles.map((f) => [f]))("%s pokazuje przypis o cenach netto i VAT", (file) => {
    expect(code(file)).toMatch(NET_FOOTNOTE);
  });

  it("przypis o cenach netto stoi za kartami (na dole cennika)", () => {
    // Karta planu w panelu: kolejność w DOM sprawdza SubscriptionPanelPrice.test.tsx
    // (zaplanowane obniżenie jest osobnym komponentem niżej w pliku).
    for (const file of [PRICING_FILE, HOME_PRICING_FILE]) {
      const source = code(file);
      const footnoteAt = source.search(/<PlanNetPriceFootnote\b/);
      const lastPriceAt = source.lastIndexOf("<PlanNetPriceHeadline");
      expect(footnoteAt).toBeGreaterThan(lastPriceAt);
    }
  });

  // Cennik nie pokazuje kwoty brutto ani przypisu o cenach brutto.
  it.each([PRICING_FILE, HOME_PRICING_FILE])("%s: bez kwoty brutto i bez przypisu o cenach brutto", (file) => {
    const source = code(file);
    expect(showsGrossPrice(source)).toBe(false);
    expect(source).not.toMatch(GROSS_FOOTNOTE);
  });

  // Kwota brutto (tyle pobierze płatność) tylko tam, gdzie salon kupuje plan
  // (przy polu zgody na regulamin) oraz w polu „Kwota” karty opłaconej subskrypcji.
  it("kwota brutto planu tylko w miejscach zakupu z polem zgody i w „Kwota” karty planu", () => {
    expect(grossFiles.sort()).toEqual([...PURCHASE_FILES, CARD_FILE].sort());
    for (const file of PURCHASE_FILES) {
      expect(code(file)).toMatch(/<CheckoutTermsConsentField\b/);
    }
  });

  it("akcje planu nie pokazują cen same: zakup z wyborem planu tylko przez blok zakupu", () => {
    const source = code(ACTIONS_FILE);
    expect(showsGrossPrice(source)).toBe(false);
    expect(showsNetPrice(source)).toBe(false);
    expect(source).toMatch(/<PanelPurchase\b/);
  });

  it("blok zakupu nie pokazuje ceny netto sam: ceny netto stoją przy wyborze planu", () => {
    expect(showsNetPrice(code(PANEL_PURCHASE_FILE))).toBe(false);
    expect(code(PANEL_PURCHASE_FILE)).toMatch(/<PlanChoice\b/);
    expect(showsGrossPrice(code(PLAN_CHOICE_FILE))).toBe(false);
  });

  it("strażnik kwot łapie „49 zł/miesiąc” i przepuszcza „49 zł netto”", () => {
    const pattern = /\b(?:49|79) zł(?! netto)/;
    expect(pattern.test(stripComments('<p>49 zł/miesiąc</p>'))).toBe(true);
    expect(pattern.test(stripComments('<p>79 zł</p>'))).toBe(true);
    expect(pattern.test(stripComments('<p>79 zł*</p>'))).toBe(true);
    expect(pattern.test(stripComments('<p>49 zł netto + 23% VAT</p>'))).toBe(false);
    expect(pattern.test(stripComments('<p>149 zł</p>'))).toBe(false);
  });

  it("strażnik widzi wywołanie przez alias importu", () => {
    const aliased = 'import { planPriceHeadline as h } from "@/lib/plan-price";\nh(49);';
    expect(showsGrossPrice(stripComments(aliased))).toBe(true);
    const aliasedNet = 'import { PlanNetPriceHeadline as N } from "@/components/subscription/plan-price-headline";';
    expect(showsNetPrice(stripComments(aliasedNet))).toBe(true);
  });

  // Plik z ceną planu nie składa kwoty sam: tylko komponenty z plan-price-headline.tsx.
  it.each([...new Set([...netFiles, ...grossFiles])].map((f) => [f]))(
    "%s składa cenę planu tylko przez komponenty ceny",
    (file) => {
      expect(code(file)).not.toMatch(
        /\bplanPriceText\(|\bplanGrossText\(|\bplanGrossWithNetText\(|\bgrossGrosze\(|\bformatZl\(|\bplanNetStarText\(/
      );
    }
  );

  it("cenę z gwiazdką (planNetStarText), brutto bez dopisku (planPriceMonthly) i sam dopisek (planPriceBreakdown) składają tylko komponenty ceny", () => {
    const users = sourceFiles.filter(
      (f) =>
        f !== COMPONENT_FILE &&
        f !== PRICE_LIB_FILE &&
        /\bplanPriceMonthly\b|\bplanPriceBreakdown\b|\bplanNetStarText\b/.test(code(f))
    );
    expect(users).toEqual([]);
  });

  // Kwota planu wpisana na sztywno: netto bez słowa „netto” albo brutto
  // przepisane z decyzji zamiast policzone z PLANS. Komentarze się nie liczą.
  it("w src nie ma kwoty planu 49/79 zł bez dopisku „netto” ani wpisanej kwoty brutto 60,27/97,17 zł", () => {
    const netWithoutLabel = sourceFiles.filter((f) => /\b(?:49|79) zł(?! netto)/.test(code(f)));
    const grossLiteral = sourceFiles.filter((f) => /\b(?:60,27|97,17) zł/.test(code(f)));
    expect(netWithoutLabel).toEqual([]);
    expect(grossLiteral).toEqual([]);
  });

  // „PLN / mies.” i „zł / mies.” to stary format ceny, często bez „netto”.
  it("w src nie ma ceny w formacie „PLN / mies.” ani „zł / mies.”", () => {
    const offenders = sourceFiles.filter((f) => /(?:PLN|zł)\s*\/\s*mies\b/.test(code(f)));
    expect(offenders).toEqual([]);
  });

  // Kwota z wyrażenia i dopisany ukośnik („{kwota} / mies.”, „{x}/miesiąc”)
  // omija regułę wyżej, bo przed ukośnikiem nie stoi „PLN” ani „zł”. W
  // interfejsie cenę miesięczną składają tylko komponenty ceny.
  it("w plikach .tsx „/ mies.” i „/miesiąc” stoją tylko w komponentach ceny", () => {
    const offenders = sourceFiles.filter(
      (f) => f.endsWith(".tsx") && f !== COMPONENT_FILE && /\/\s*mies(?:\.|iąc)/.test(code(f))
    );
    expect(offenders).toEqual([]);
  });

  it.each(["src/app/layout.tsx", "src/app/manifest.ts"])(
    "%s: opis strony z ceną netto + VAT przez planPriceText, jak cennik",
    (file) => {
      const source = code(file);
      expect(source).toMatch(/\bplanPriceText\(PLANS\.basic\.priceMonthly\)/);
      expect(source).not.toMatch(/\bplanGrossWithNetText\(|\bplanGrossText\(|\bgrossGrosze\(/);
    }
  );
});

/**
 * Listy funkcji a cennik (Basic 49 zł netto: tanie AI z limitem wywołań;
 * Pro 79 zł netto: pozostałe AI z miesięcznym limitem użycia). Warunki
 * recenzji ryzyka (M3 z #628): Basic wymienia trzy tanie funkcje i limit,
 * lista Pro nie przedstawia tanich funkcji jako różnicy planów, Pro mówi
 * o limicie bez kwot w USD. SMS nie jest w cenie planu.
 */
describe("listy funkcji a poziomy AI planów", () => {
  /** Po czym poznać w tekście każdą tanią funkcję AI (`CHEAP_AI_FEATURES`). */
  const CHEAP_FEATURE_TEXT: Record<CheapAIFeature, RegExp> = {
    search: /wyszukiw/i,
    generate_description: /opis\w* us[łl]ug/i,
    photo_caption: /podpis\w* zdj[ęe]/i,
  };
  const ALL_TEXTS = [...PLAN_FEATURES.basic, ...PLAN_FEATURES.pro, ...Object.values(PLAN_SUMMARY)];

  it("mapa tekstów tanich funkcji obejmuje dokładnie CHEAP_AI_FEATURES", () => {
    expect(Object.keys(CHEAP_FEATURE_TEXT).sort()).toEqual([...CHEAP_AI_FEATURES].sort());
  });

  it("Basic: jeden wiersz AI wymienia każdą tanią funkcję i limit wywołań z PLAN_AI_LIMITS", () => {
    const aiRows = PLAN_FEATURES.basic.filter((row) => /\bAI\b/.test(row));
    expect(aiRows).toHaveLength(1);
    const [row] = aiRows as [string];
    for (const feature of CHEAP_AI_FEATURES) expect(row).toMatch(CHEAP_FEATURE_TEXT[feature]);
    expect(row).toContain(`do ${PLAN_AI_LIMITS.basic.monthlyCalls} wywołań/mies.`);
  });

  it("Pro: funkcje tylko w Pro nie wymieniają tanich funkcji Basic", () => {
    for (const row of proOnlyFeatures()) {
      for (const feature of CHEAP_AI_FEATURES) {
        expect(row, `${row}: ${feature}`).not.toMatch(CHEAP_FEATURE_TEXT[feature]);
      }
    }
  });

  it("Pro: lista i opis mówią o miesięcznym limicie użycia AI", () => {
    expect(proOnlyFeatures().some((row) => /miesi[ęe]czn\w* limit/i.test(row))).toBe(true);
    expect(PLAN_SUMMARY.pro).toMatch(/miesi[ęe]czn\w* limit/i);
  });

  it("Pro: podsumowanie wizyty opisane jako opcja salonu, domyślnie wyłączona", () => {
    const row = proOnlyFeatures().find((r) => /podsumowan/i.test(r));
    expect(row).toMatch(/opcja salonu/);
    expect(row).toMatch(/domy[śs]lnie wy[łl][ąa]czon/);
  });

  it.each(ALL_TEXTS)("„%s”: bez kwot w USD", (text) => {
    expect(text).not.toMatch(/USD|\$|dolar/i);
  });

  it.each(ALL_TEXTS)("„%s”: bez SMS w cenie planu", (text) => {
    expect(text).not.toMatch(/\bSMS/i);
  });

  it("PLAN_AI_FEATURE_ROWS to dokładnie wiersze list z „AI”", () => {
    const aiRows = [...PLAN_FEATURES.basic, ...PLAN_FEATURES.pro].filter((row) => /\bAI\b/.test(row));
    expect([...PLAN_AI_FEATURE_ROWS].sort()).toEqual(aiRows.sort());
  });

  it.each(["basic", "pro"] as const)(
    "featuresFor(%s): pełna lista stron publicznych ma wiersze AI planu, a o AI mówią tylko one",
    (slug) => {
      const rows = featuresFor(slug, null);
      expect(rows.some((row) => PLAN_AI_FEATURE_ROWS.includes(row))).toBe(true);
      for (const row of rows) {
        if (AI_TOPIC.test(row)) expect(PLAN_AI_FEATURE_ROWS).toContain(row);
      }
    },
  );

  it("opis Basic nie mówi o AI (wybór planu w rejestracji jest publiczny)", () => {
    expect(PLAN_SUMMARY.basic).not.toMatch(AI_TOPIC);
  });
});

describe("zakres planów: listy funkcji a bramki planu", () => {
  /** Po czym poznać w tekście funkcję, której nie ma w planie Basic. */
  const PRO_MODULE_TEXT = /magazyn|rabat|promocj|raport\w* zaawansowan/i;
  const basicRows: readonly string[] = PLAN_FEATURES.basic;
  const proRows: readonly string[] = PLAN_FEATURES.pro;

  it("Basic nie wymienia magazynu, rabatów ani raportów zaawansowanych", () => {
    for (const row of basicRows) expect(row, row).not.toMatch(PRO_MODULE_TEXT);
    expect(PLAN_SUMMARY.basic).not.toMatch(PRO_MODULE_TEXT);
  });

  it("Pro wymienia magazyn, rabaty i kody rabatowe oraz raporty zaawansowane", () => {
    expect(proRows.some((row) => /magazyn/i.test(row))).toBe(true);
    expect(proRows.some((row) => /kody rabatowe/i.test(row))).toBe(true);
    expect(proRows.some((row) => /raporty zaawansowane/i.test(row))).toBe(true);
    expect(PLAN_SUMMARY.pro).toMatch(/magazyn/i);
    expect(PLAN_SUMMARY.pro).toMatch(/kody rabatowe/i);
    expect(PLAN_SUMMARY.pro).toMatch(/raporty zaawansowane/i);
  });

  it("liczba osób w wierszu i opisie Basic to BASIC_EMPLOYEE_LIMIT", () => {
    const limitRows = basicRows.filter((row) => /os[óo]b\w* przyjmuj/i.test(row));
    expect(limitRows).toHaveLength(1);
    expect(limitRows[0]).toContain(`Do ${BASIC_EMPLOYEE_LIMIT} osób przyjmujących klientów`);
    expect(PLAN_SUMMARY.basic).toContain(`najwyżej ${BASIC_EMPLOYEE_LIMIT} osób przyjmujących klientów`);
  });

  it("mapa „funkcja planu → wiersz” obejmuje dokładnie PLAN_FEATURE_KEYS", () => {
    expect(Object.keys(PLAN_FEATURE_ROWS).sort()).toEqual([...PLAN_FEATURE_KEYS].sort());
  });

  it.each(PLAN_FEATURE_KEYS)("funkcja %s ma wiersz w Pro i nie ma go w Basic", (feature) => {
    const row = PLAN_FEATURE_ROWS[feature];
    expect(proOnlyFeatures()).toContain(row);
    expect(basicRows).not.toContain(row);
  });

  it("Basic nie obiecuje „pełnego” zarządzania salonem (Pro ma więcej)", () => {
    for (const text of [...basicRows, PLAN_SUMMARY.basic]) expect(text, text).not.toMatch(/pe[łl]ne zarz[ąa]dzanie/i);
  });
});
