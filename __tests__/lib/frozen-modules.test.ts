/**
 * Strażnik zamrożenia modułów — rejestr (plan wejścia na rynek, krok B1).
 *
 * Jedynym nośnikiem reguły „ten moduł jest zamrożony” jest
 * `src/lib/features.ts`: flaga `hardOff` w `MODULES`, lista
 * `API_MODULE_PATTERNS` (które trasy API należą do modułu) i
 * `ROUTE_MODULE_MAP` (które strony panelu). Egzekutorzy (`src/proxy.ts`,
 * zamknięcie wizyty, interfejs) tylko rejestr wołają.
 *
 * Ten plik pilnuje samego rejestru:
 * - zbiór modułów zamrożonych jest dokładnie taki, jak postanowiono,
 * - zapis `true` w ustawieniach salonu sprzed zamrożenia nic nie odmraża,
 * - każda trasa API modułu zamrożonego jest pokryta wzorcem (test chodzi po
 *   systemie plików — nowa trasa w katalogu modułu bez wzorca = czerwono),
 * - żaden wzorzec nie jest martwy ani nie łapie tras sąsiednich,
 * - moduł odmrożony z zachowanymi wzorcami (zamknięta lista) ma trasy
 *   działające, a przywrócenie `hardOff` znowu je wszystkie zamraża.
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it, expect } from "vitest";
import {
  API_MODULE_PATTERNS,
  MODULES,
  TOGGLEABLE_MODULES,
  frozenModuleForApiPath,
  frozenModuleForPage,
  frozenModuleForPath,
  frozenModuleForPublicPage,
  isModuleFrozen,
  resolveModules,
  type ModuleKey,
} from "@/lib/features";

const ROOT = process.cwd();
const API_DIR = join(ROOT, "src/app/api");

/** Wszystkie pliki `route.ts` pod `src/app/api` jako ścieżki URL (`[id]` → `x1`). */
function listApiRoutes(dir: string = API_DIR): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...listApiRoutes(full));
    } else if (name === "route.ts") {
      const rel = relative(API_DIR, dir).split(sep).join("/");
      out.push(`/api/${rel}`.replace(/\[[^\]]+\]/g, "x1"));
    }
  }
  return out.sort();
}

const API_ROUTES = listApiRoutes();

/**
 * Po czym poznać, że katalog w `src/app/api` należy do modułu zamrożonego.
 * `null` = moduł nie ma w B1 blokady tras API (powód w komentarzu). Każdy
 * moduł `hardOff` musi mieć tu wpis — dodanie zamrożonego modułu bez decyzji,
 * co z jego trasami, czerwieni test kompletności.
 */
const API_DIR_NAMES: Record<string, RegExp | null> = {
  loyalty: /loyalty/,
  newsletters: /newsletter/,
  invoices: /invoice/,
  clientMarketing: /birthday|we-miss-you/,
  aiNotifications: /^\/api\/ai\/notifications(\/|$)/,
  // Moduły zamrożone wcześniej (kod kasowany w B3–B5) — trasy też są
  // blokowane: płatne generowanie mowy i wideo nie może być osiągalne.
  // B3: kod głosu usunięty — tras /api/ai/voice nie ma (removed-features.test.ts).
  voiceAi: null,
  // B4: wideo usunięte — tras /api/ai/video nie ma (removed-features.test.ts).
  videoGen: null,
  // B5: fiskalizacja usunięta — tras nie ma (removed-features.test.ts).
  fiscal: null,
  // B4: publikacja postów usunięta — tras nie ma (removed-features.test.ts).
  socialPosts: null,
  // Promocje złożone: trasy sprawdzające (2+1, happy hours, pakiet, pierwsza
  // wizyta) i rezerwacja pakietu. Lista i edycja promocji zostają.
  complexPromotions: /^\/api\/promotions\/check|\/book-package(\/|$)/,
  // Generowanie obrazów — każda trasa pod /api/ai/image poza enhance (galeria).
  imageGen: /^\/api\/ai\/image\/(?!enhance(\/|$))/,
  // Opinie: każda trasa z „review” w ścieżce — panel, portal klienta, AI
  // opinii. Publiczny katalog (`/api/salons/[id]`, profil pracownika) nie ma
  // „review” w ścieżce i zostaje; sam nie zwraca ocen (test niżej).
  reviews: /review/,
  // Katalog salonów: tylko lista (`GET /api/salons`). Strona salonu
  // (`/api/salons/[id]`), rezerwacja i wolne terminy zostają.
  salonCatalog: /^\/api\/salons$/,
  // Ulubione salony: cały katalog /api/favorites.
  favoriteSalons: /^\/api\/favorites(\/|$)/,
};

const FROZEN_KEYS = MODULES.filter((m) => m.hardOff).map((m) => m.key);

/**
 * Moduły odmrożone, których wzorce tras zostają w `API_MODULE_PATTERNS`:
 * ponowne zamrożenie to znowu tylko `hardOff` w rejestrze. Zamknięta lista —
 * moduł trafia tu świadomie, przy zdjęciu `hardOff`.
 * pushNotifications: odmrożony 07.12 (decyzja właściciela, test przypomnień
 * push przed udostępnieniem aplikacji); subskrypcje (/api/push/*) i crony
 * przypomnień push.
 */
const THAWED_API_DIR_NAMES: Record<string, RegExp> = {
  pushNotifications: /\/push(\/|-|$)/,
};

/** Tymczasowe przywrócenie `hardOff` modułowi odmrożonemu; po `fn` stan wraca. */
function withRefrozen(key: ModuleKey, fn: () => void): void {
  const entry = MODULES.find((m) => m.key === key) as { hardOff?: boolean | undefined };
  const before = entry.hardOff;
  entry.hardOff = true;
  try {
    fn();
  } finally {
    entry.hardOff = before;
  }
}

describe("rejestr modułów zamrożonych", () => {
  it("zamrożone są dokładnie te moduły", () => {
    expect([...FROZEN_KEYS].sort()).toEqual([
      "aiNotifications",
      "clientMarketing",
      "complexPromotions",
      "favoriteSalons",
      "fiscal",
      "imageGen",
      "invoices",
      "loyalty",
      "newsletters",
      "reviews",
      "salonCatalog",
      "socialPosts",
      "videoGen",
      "voiceAi",
    ]);
  });

  it("isModuleFrozen odpowiada fladze hardOff z rejestru", () => {
    for (const mod of MODULES) {
      expect(isModuleFrozen(mod.key), mod.key).toBe(mod.hardOff === true);
    }
    expect(isModuleFrozen("products")).toBe(false);
    expect(isModuleFrozen("promotions")).toBe(false);
    expect(isModuleFrozen("invoices")).toBe(true);
  });

  it("zapis true sprzed zamrożenia niczego nie odmraża", () => {
    const saved = Object.fromEntries(MODULES.map((m) => [m.key, true]));
    const state = resolveModules({ modules: saved });

    for (const key of FROZEN_KEYS) {
      expect(state[key], key).toBe(false);
    }
    // Kontrola dwustronna: moduły przełączalne zapis respektują.
    for (const mod of TOGGLEABLE_MODULES) {
      expect(state[mod.key], mod.key).toBe(true);
    }
  });

  it("moduły zamrożone nie mają przełącznika w ustawieniach", () => {
    const toggleable = TOGGLEABLE_MODULES.map((m) => m.key);
    for (const key of FROZEN_KEYS) {
      expect(toggleable).not.toContain(key);
    }
    expect(toggleable.sort()).toEqual([
      "giftVouchers",
      "products",
      "promotions",
      "pushNotifications",
      "reportsAdvanced",
      "waitingList",
    ]);
  });
});

describe("frozenModuleForApiPath", () => {
  it.each<[string, ModuleKey]>([
    ["/api/clients/abc/loyalty", "loyalty"],
    ["/api/clients/abc/loyalty/redeem", "loyalty"],
    ["/api/salons/abc/loyalty-settings", "loyalty"],
    ["/api/newsletters", "newsletters"],
    ["/api/newsletters/abc", "newsletters"],
    ["/api/newsletters/abc/send", "newsletters"],
    ["/api/newsletters/abc/recipients", "newsletters"],
    ["/api/ai/content/newsletter", "newsletters"],
    ["/api/invoices", "invoices"],
    ["/api/invoices/abc", "invoices"],
    ["/api/invoices/abc/send-email", "invoices"],
    ["/api/appointments/abc/invoice", "invoices"],
    ["/api/notifications/birthday", "clientMarketing"],
    ["/api/notifications/we-miss-you", "clientMarketing"],
    ["/api/salons/abc/birthday-settings", "clientMarketing"],
    ["/api/salons/abc/we-miss-you-settings", "clientMarketing"],
    ["/api/ai/notifications/personalize", "aiNotifications"],
    ["/api/promotions/check", "complexPromotions"],
    ["/api/promotions/check-happy-hours", "complexPromotions"],
    ["/api/promotions/check-package", "complexPromotions"],
    ["/api/promotions/check-first-visit", "complexPromotions"],
    ["/api/appointments/book-package", "complexPromotions"],
    ["/api/ai/image/generate", "imageGen"],
    ["/api/ai/image/banner", "imageGen"],
    ["/api/ai/image/service-illustration", "imageGen"],
    ["/api/reviews", "reviews"],
    ["/api/reviews/abc/moderate", "reviews"],
    ["/api/reviews/abc/respond", "reviews"],
    ["/api/client/reviews", "reviews"],
    ["/api/client/appointments/abc/review", "reviews"],
    ["/api/ai/content/generate-review-response", "reviews"],
    ["/api/ai/business/review-alerts", "reviews"],
    ["/api/salons", "salonCatalog"],
    ["/api/favorites/salons", "favoriteSalons"],
    ["/api/favorites/salons/check", "favoriteSalons"],
  ])("%s → %s", (path, module) => {
    expect(frozenModuleForApiPath(path)).toBe(module);
  });

  it.each([
    "/api/invoices/", // ukośnik końcowy
    "/api//invoices", // podwójny ukośnik
    "/api/%69nvoices", // litera zakodowana procentowo
    "/API/Invoices", // inna wielkość liter
    "/api/Clients/abc/Loyalty",
    "/api/invoices/abc/send-email/",
    "/api/clients/abc/loyalty/",
    "/api/salons/",
    "/API/Salons",
    "/api/Favorites/Salons",
  ])("warianty zapisu ścieżki też są zamrożone: %s", (path) => {
    expect(frozenModuleForApiPath(path)).not.toBeNull();
  });

  it.each([
    "/api/clients",
    "/api/clients/abc",
    "/api/clients/abc/appointments",
    "/api/salons/abc",
    "/api/salons/abc/modules",
    "/api/salons/abc/notification-type-settings",
    "/api/notifications",
    "/api/notifications/low-stock",
    "/api/cron/sms-reminders",
    "/api/cron/cleanup-pending-deposits",
    "/api/cron/cleanup-temporary-access",
    "/api/cron/push-reminders-48h",
    "/api/pushx",
    "/api/ai/content/generate-description",
    "/api/ai/videos",
    "/api/reviewsx",
    "/api/client/appointments/abc",
    "/api/client/appointments/abc/cancel",
    "/api/client/appointments/abc/reviewx",
    "/api/salons/abc/employees/def",
    "/api/ai/business/alerts",
    "/api/cron/sms-reminders",
    "/api/salons/abc/notification-type-settings",
    "/api/appointments/abc",
    "/api/appointments/abc/complete",
    "/api/ai/image/enhance",
    "/api/ai/image/enhance/",
    "/api/promotions",
    "/api/promotions/abc",
    "/api/promotions/checkout",
    "/api/promo-codes",
    "/api/promo-codes/validate",
    "/api/appointments/book-packagex",
    "/api/ai/image/generatex",
    "/api/ai/content/service-description",
    // Trasy analizy klienta już nie ma; test sprawdza tylko mapowanie w proxy.
    "/api/ai/clients/insights",
    "/api/invoicesx",
    "/api/subscription-plans",
    // Strona salonu i rezerwacja zostają mimo zamrożenia katalogu.
    "/api/salons/mine",
    "/api/salons/abc/services",
    "/api/salons/abc/employees",
    "/api/salonsx",
    "/api/available-slots",
    "/api/favoritesx",
    // Push odmrożony 07.12: subskrypcje i crony przypomnień działają.
    "/api/push/subscribe",
    "/api/push/unsubscribe",
    "/api/push/test",
    "/api/cron/push-reminders",
    "/api/cron/push-reminders-24h",
    "/dashboard/invoices",
    "/api/%zz", // niepoprawne kodowanie nie może wywrócić proxy
  ])("trasa sąsiednia przechodzi: %s", (path) => {
    expect(frozenModuleForApiPath(path)).toBeNull();
  });
});

describe("frozenModuleForPath — jedno pytanie o trasę API i stronę", () => {
  it.each<[string, "api" | "page", ModuleKey]>([
    ["/api/invoices", "api", "invoices"],
    ["/api/x/../invoices", "api", "invoices"],
    ["/api/./clients/abc/./loyalty/redeem", "api", "loyalty"],
    ["/api/x/%2e%2e/notifications/birthday", "api", "clientMarketing"],
    ["//api/newsletters", "api", "newsletters"],
    ["/api/%69nvoices/%zz", "api", "invoices"],
    ["/api\\invoices", "api", "invoices"],
    ["/dashboard/invoices", "page", "invoices"],
    ["/dashboard/x/../invoices/abc", "page", "invoices"],
    ["/dashboard/./settings/loyalty", "page", "loyalty"],
    ["//dashboard/content-generator/newsletters", "page", "newsletters"],
    ["/x/../dashboard/%69nvoices", "page", "invoices"],
  ])("%s → %s:%s", (path, kind, module) => {
    expect(frozenModuleForPath(path)).toEqual({ kind, module });
  });

  it.each([
    // `..` wychodzi z katalogu modułu zamrożonego — trasa sąsiednia działa
    "/api/invoices/../clients",
    "/api/clients/abc/loyalty/../appointments",
    "/dashboard/invoices/../clients",
    "/api/clients",
    "/dashboard",
    "/",
    "/api/%zz",
  ])("normalizacja nie blokuje tras sąsiednich: %s", (path) => {
    expect(frozenModuleForPath(path)).toBeNull();
  });

  // Wzorce sprawdzamy na OBU postaciach ścieżki — dosłownej (bez dekodowania)
  // i zdekodowanej. Blokada, jeśli pasuje którakolwiek: nie zgadujemy, którą
  // z nich wybierze router.
  it.each<[string, "api" | "page", ModuleKey]>([
    // pasuje tylko postać zdekodowana
    ["/%61pi/invoices", "api", "invoices"],
    ["/api%2Finvoices", "api", "invoices"],
    ["/api/x/..%2finvoices", "api", "invoices"],
    ["/api/x/%2e%2e/favorites/salons", "api", "favoriteSalons"],
    ["/dashboard%2Finvoices", "page", "invoices"],
    // pasuje tylko postać dosłowna (zakodowane `..` nie wyprowadza z modułu)
    ["/api/invoices/%2e%2e/clients", "api", "invoices"],
    ["/api/invoices/abc%2f..%2f..%2f..%2fclients", "api", "invoices"],
    ["/dashboard/invoices/%2e%2e/clients", "page", "invoices"],
  ])("jedna z dwóch postaci wystarcza: %s → %s:%s", (path, kind, module) => {
    expect(frozenModuleForPath(path)).toEqual({ kind, module });
  });

  it("frozenModuleForApiPath i frozenModuleForPage to to samo pytanie zawężone do rodzaju", () => {
    expect(frozenModuleForApiPath("/api/x/../invoices")).toBe("invoices");
    expect(frozenModuleForPage("/api/x/../invoices")).toBeNull();
    expect(frozenModuleForPage("/dashboard/x/../invoices")).toBe("invoices");
    expect(frozenModuleForApiPath("/dashboard/x/../invoices")).toBeNull();
  });
});

describe("frozenModuleForPublicPage — katalog i ulubione", () => {
  it.each<[string, ModuleKey]>([
    ["/salons", "salonCatalog"],
    ["/salons/", "salonCatalog"],
    ["/Salons", "salonCatalog"],
    ["//salons", "salonCatalog"],
    ["/%73alons", "salonCatalog"],
    ["/salons/abc/..", "salonCatalog"],
    ["/dla-klientow", "salonCatalog"],
    ["/favorites", "favoriteSalons"],
    ["/favorites/abc", "favoriteSalons"],
  ])("%s → %s", (path, module) => {
    expect(frozenModuleForPublicPage(path)).toBe(module);
    expect(frozenModuleForPath(path)).toEqual({ kind: "publicPage", module });
  });

  it.each([
    // Strona salonu i rezerwacja gościa zostają.
    "/salons/abc",
    "/salons/abc/book",
    "/salons/abc/services",
    "/salons/abc/employees",
    "/salons/abc/gallery",
    "/s/moj-salon",
    "/",
    "/salonsx",
    "/favoritesx",
    "/appointments",
    "/dla-salonow",
  ])("strona przechodzi: %s", (path) => {
    expect(frozenModuleForPublicPage(path)).toBeNull();
    expect(frozenModuleForPath(path)).toBeNull();
  });
});

describe("frozenModuleForPage", () => {
  it.each<[string, ModuleKey]>([
    ["/dashboard/invoices", "invoices"],
    ["/dashboard/invoices/abc", "invoices"],
    ["/dashboard/settings/loyalty", "loyalty"],
    ["/dashboard/content-generator/newsletters", "newsletters"],
    ["/dashboard/ai-assistant/voice", "voiceAi"],
    // B4: strony usunięte — otwarta karta dostaje przekierowanie, nie 404.
    ["/dashboard/content-generator/social-posts", "socialPosts"],
    ["/dashboard/content-generator/scheduled", "socialPosts"],
    ["/dashboard/content-generator/templates", "socialPosts"],
    ["/dashboard/content-generator/testimonials", "videoGen"],
    // B5: strona usunięta — otwarta karta dostaje przekierowanie, nie 404.
    ["/dashboard/settings/fiscal", "fiscal"],
    ["/dashboard/reviews", "reviews"],
    ["/dashboard/reviews/", "reviews"],
    ["/Dashboard/Invoices", "invoices"],
    ["/dashboard//invoices", "invoices"],
    ["/dashboard/%69nvoices", "invoices"],
  ])("%s → %s", (path, module) => {
    expect(frozenModuleForPage(path)).toBe(module);
  });

  it.each([
    "/dashboard",
    "/dashboard/clients",
    "/dashboard/notifications",
    "/dashboard/settings/notifications",
    "/dashboard/settings/modules",
    // Moduły przełączalne nie są egzekwowane w proxy (wymaga odczytu bazy).
    "/dashboard/products",
    "/dashboard/promotions",
    "/dashboard/promo-codes",
    "/dashboard/waiting-list",
  ])("strona rdzenia albo modułu przełączalnego przechodzi: %s", (path) => {
    expect(frozenModuleForPage(path)).toBeNull();
  });
});

describe("pokrycie tras API wzorcami (system plików)", () => {
  it("lista tras nie jest pusta i zawiera trasy rdzenia", () => {
    expect(API_ROUTES.length).toBeGreaterThan(100);
    expect(API_ROUTES).toContain("/api/clients/x1");
  });

  it("każdy moduł zamrożony ma decyzję, co z jego trasami API", () => {
    expect(Object.keys(API_DIR_NAMES).sort()).toEqual([...FROZEN_KEYS].sort());
  });

  it("każdy wzorzec wskazuje moduł zamrożony albo moduł z zamkniętej listy odmrożonych", () => {
    for (const { pattern, module } of API_MODULE_PATTERNS) {
      const allowed = isModuleFrozen(module) || module in THAWED_API_DIR_NAMES;
      expect(allowed, `${pattern} → ${module}`).toBe(true);
    }
  });

  it("lista odmrożonych z wzorcami: każdy moduł istnieje, nie jest zamrożony i ma wzorzec", () => {
    for (const key of Object.keys(THAWED_API_DIR_NAMES)) {
      expect(MODULES.some((m) => m.key === key), key).toBe(true);
      expect(isModuleFrozen(key as ModuleKey), key).toBe(false);
      expect(API_MODULE_PATTERNS.some((e) => e.module === key), key).toBe(true);
    }
  });

  it.each(Object.entries(THAWED_API_DIR_NAMES))(
    "moduł odmrożony %s: trasy działają, a przywrócenie hardOff zamraża każdą trasę jego katalogów",
    (module, dirName) => {
      const routes = API_ROUTES.filter((route) => dirName.test(route));
      expect(routes.length, `brak tras pasujących do ${dirName}`).toBeGreaterThan(0);
      for (const route of routes) {
        expect(frozenModuleForApiPath(route), route).toBeNull();
      }
      withRefrozen(module as ModuleKey, () => {
        for (const route of routes) {
          expect(frozenModuleForApiPath(route), route).toBe(module);
        }
      });
    }
  );

  const guarded = Object.entries(API_DIR_NAMES).filter(
    (entry): entry is [string, RegExp] => entry[1] !== null
  );

  it.each(guarded)(
    "każda trasa w katalogach modułu %s jest zamrożona",
    (module, dirName) => {
      const routes = API_ROUTES.filter((route) => dirName.test(route));
      expect(routes.length, `brak tras pasujących do ${dirName}`).toBeGreaterThan(0);
      for (const route of routes) {
        expect(frozenModuleForApiPath(route), route).toBe(module);
      }
    }
  );

  it("żaden wzorzec nie jest martwy — każdy łapie istniejącą trasę", () => {
    for (const { pattern } of API_MODULE_PATTERNS) {
      const hits = API_ROUTES.filter((route) => pattern.test(route));
      expect(hits.length, `wzorzec ${pattern} nie łapie żadnej trasy`).toBeGreaterThan(0);
    }
  });

  it("wzorce nie łapią tras spoza katalogów modułów zamrożonych", () => {
    const names = guarded.map(([, dirName]) => dirName);
    const collateral = API_ROUTES.filter(
      (route) =>
        frozenModuleForApiPath(route) !== null && !names.some((n) => n.test(route))
    );
    expect(collateral).toEqual([]);
  });
});