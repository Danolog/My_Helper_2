/**
 * Strażnik publicznych zapisów w salonie demo.
 *
 * Salon demo jest na produkcji z publicznym linkiem, a jego kartotekę
 * pokazujemy innym właścicielkom. Każda trasa zapisu dostępna dla gościa albo
 * klienta portalu musi więc odmawiać salonowi demo (409 `DEMO_SALON`,
 * `isDemoSalon` + `demoSalonRefusal`) albo mieć wyjątek z uzasadnieniem niżej.
 *
 * Test czyta pliki tras (`src/app/api/**\/route.ts`) bez komentarzy i wybiera
 * kandydatki: eksport POST/PUT/PATCH/DELETE (funkcja, `export const X = …`,
 * `export const { GET, POST } = …` albo `export { h as POST }`), gdy trasa
 * - wpuszcza gościa (`getOptionalSession`, `withApiHandler` z `auth: "none"`),
 * - leży pod `/api/client/` (portal klienta), albo
 * - nie bierze salonu z sesji (`getSalonContext`, `requireSalonStaff`,
 *   `getUserSalon`/`getUserSalonId`, administrator, cron).
 *
 * Heurystyka nie musi być doskonała: ma zmusić autora nowej trasy do
 * świadomej decyzji. Nowa kandydatka spoza obu list = czerwony test.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/** Trasy zapisu, które odpowiadają salonowi demo 409 `DEMO_SALON`. */
const GUARDED: Record<string, string> = {
  "POST /api/appointments": "rezerwacja gościa i klienta portalu; personel salonu demo (sesja) przechodzi",
  "POST /api/deposits/blik-booking": "rezerwacja z zadatkiem BLIK; personel salonu demo przechodzi",
  "POST /api/deposits/create-session": "rezerwacja z zadatkiem online; personel salonu demo przechodzi",
  "POST /api/client/waiting-list": "zapis na listę oczekujących tworzy kartę klienta z e-mailem konta",
  "POST /api/client/waiting-list/[id]": "przyjęcie terminu z listy tworzy wizytę (odrzucenie przechodzi)",
  "POST /api/client/appointments/[id]/review": "opinia klienta o wizycie",
  "POST /api/salons/[id]/vouchers": "zamówienie bonu podarunkowego przez gościa (bez personelu: salon demo nie sprzedaje bonów)",
};

/** Kandydatki bez blokady demo — każda z uzasadnieniem, dlaczego jej nie potrzebuje. */
const EXCEPTIONS: Record<string, string> = {
  "POST /api/client/appointments/[id]/cancel":
    "działa tylko na wizycie przypisanej do konta i nie tworzy danych; w demo takiej wizyty nie da się mieć",
  "DELETE /api/client/waiting-list/[id]": "usuwa wpis konta, nie tworzy danych osobowych",
  "POST /api/narzedzia/opis-profilu":
    "darmowe narzędzie bez konta: nie dotyczy żadnego salonu (także demo) i niczego nie zapisuje w bazie, tylko liczniki limitu w Upstash",
  "POST /api/beta-signup":
    "zapis do bety bez konta: nie dotyczy żadnego salonu (także demo) i niczego nie zapisuje w bazie, tylko wiadomość do obsługi i licznik limitu",
  "POST /api/clients/[id]/consent-registry":
    "personel salonu z sesji (requireSalonStaff w openConsentPanel, src/lib/consents/panel.ts); gość nie ma dostępu",
  "POST /api/clients/[id]/consent-registry/withdraw":
    "personel salonu z sesji (requireSalonStaff w openConsentPanel, src/lib/consents/panel.ts); gość nie ma dostępu",
  "POST /api/w/cancel":
    "odwołuje tylko wizytę wskazaną tokenem i nie tworzy danych osobowych; token salonu demo powstaje wyłącznie w panelu (personel), bo rezerwacja online demo odmawia",
  "POST /api/consents/unsubscribe":
    "wycofuje zgodę wskazaną tokenem z wiadomości i nie tworzy danych; w demo wiadomości do klientów nie wychodzą",
  "POST /api/consents/unsubscribe/one-click":
    "wycofuje zgodę wskazaną tokenem z nagłówka List-Unsubscribe i nie tworzy danych; w demo wiadomości do klientów nie wychodzą",
  "POST /api/visit-photos/link":
    "decyzja i wycofanie zgody na zdjęcie wskazane tokenem; zdjęć w salonie demo nie ma (createVisitPhoto odmawia DEMO_SALON), więc nie ma też linków",
  "POST /api/visit-photos/link/photo": "tylko odczyt zdjęcia wskazanego tokenem; w salonie demo zdjęć nie ma",
  "POST /api/consents/confirm":
    "ustawia czas potwierdzenia na istniejącym wierszu zgody wskazanym tokenem, nie tworzy danych; rezerwacja online demo odmawia, więc zgody gościa w demo nie powstają",  "POST /api/favorites/salons": "zapisuje dane konta (ulubione), nie dane salonu",
  "DELETE /api/favorites/salons": "usuwa dane konta (ulubione), nie dane salonu",
  "POST /api/deposits/confirm": "symulator tylko lokalnie; na hostingu i w produkcji 404",
  "POST /api/stripe/webhook": "zdarzenia Stripe z podpisem, bez danych od gościa",
  "POST /api/register-subscription": "właściciel salonu (ownerId z sesji), nie gość",
  "PUT /api/salons/[id]": "edycja salonu tylko przez właściciela (ownerId z sesji)",
  "PUT /api/salons/[id]/slug": "tylko właściciel salonu (ownerId z sesji)",
  "PUT /api/salons/[id]/loyalty-settings": "tylko właściciel salonu (ownerId z sesji)",
  "PUT /api/salons/[id]/birthday-settings": "tylko właściciel salonu (ownerId z sesji)",
  "PUT /api/salons/[id]/notification-type-settings": "tylko właściciel salonu (ownerId z sesji)",
  "PUT /api/salons/[id]/we-miss-you-settings": "tylko właściciel salonu (ownerId z sesji)",
  "PUT /api/salons/[id]/modules": "tylko właściciel salonu (ownerId z sesji)",
  "POST /api/vouchers/definitions":
    "właścicielka salonu z sesji (requireSalonStaff w requireVoucherOwner, src/lib/server/voucher-definitions.ts); gość nie ma dostępu",
  "PUT /api/vouchers/definitions/[id]":
    "właścicielka salonu z sesji (requireSalonStaff w requireVoucherOwner, src/lib/server/voucher-definitions.ts); gość nie ma dostępu",
  "PATCH /api/vouchers/definitions/[id]":
    "właścicielka salonu z sesji (requireSalonStaff w requireVoucherOwner, src/lib/server/voucher-definitions.ts); gość nie ma dostępu",
  "POST /api/vouchers/[id]":
    "personel salonu z sesji (requireSalonStaff w requireVoucherStaff, src/lib/server/voucher-definitions.ts); gość nie ma dostępu",
  "POST /api/vouchers/sell":
    "personel salonu z sesji (requireSalonStaff w requireVoucherStaff, src/lib/server/voucher-definitions.ts); gość nie ma dostępu; personel salonu demo sprzedaje (prezentacja), e-maile z demo nie wychodzą",
  "POST /api/vouchers/redeem":
    "personel salonu z sesji (requireSalonStaff w requireVoucherStaff, src/lib/server/voucher-definitions.ts); gość nie ma dostępu, a kod szukany tylko w salonie z sesji",
  "POST /api/salons/[id]/vouchers/check":
    "tylko odczyt salda bonu po kodzie (podgląd „mam bon”), niczego nie tworzy, nie zapisuje ani nie wysyła",
  "PUT /api/vouchers/settings":
    "właścicielka salonu z sesji (requireSalonStaff w requireVoucherOwner, src/lib/server/voucher-definitions.ts); gość nie ma dostępu",
  "POST /api/gallery/upload": "plik zalogowanego użytkownika, bez zapisu w danych salonu",
  "POST /api/push/subscribe": "subskrypcja push urządzenia konta",
  "POST /api/push/unsubscribe": "subskrypcja push urządzenia konta",
  "POST /api/push/test": "test push na własne urządzenie; wysyłka w salonie demo i tak pominięta (lib/push.ts)",
  "POST /api/ai/search": "salon z sesji przez requireProAI",
  "POST /api/ai/image/enhance": "salon z sesji przez requireProAI",
  "POST /api/ai/business/chat": "salon z sesji przez requireProAI",
  "POST /api/auth/[...all]": "rejestracja i logowanie konta (Better Auth), bez danych salonu",
};

const API_DIR = join(process.cwd(), "src/app/api");

const MUTATION_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MUTATION_EXPORT =
  /export\s+(?:async\s+function\s+|function\s+|const\s+|let\s+|var\s+)(POST|PUT|PATCH|DELETE)\b/g;
/** `export const { GET, POST } = handler` (także `{ a: POST }`). */
const DESTRUCTURED_EXPORT = /export\s+(?:const|let|var)\s*\{([^}]*)\}\s*=/g;
/** `export { h as POST }`, `export { POST } from "…"`. */
const LIST_EXPORT = /export\s*(?:type\s*)?\{([^}]*)\}/g;
const GUEST_ENTRY = /getOptionalSession\(|auth:\s*"none"/;
const SESSION_SALON =
  /\b(?:getSalonContext|requireSalonStaff|getUserSalon|getUserSalonId|requirePlatformAdmin|requireAdmin|requireCronSecret)\s*\(|auth:\s*"cron"/;

/**
 * Źródło bez komentarzy `//` i `/* … *\/`; napisy i szablony zostają (`"//"` w adresie
 * to nie komentarz). Zakomentowany eksport albo strażnik nie mogą zmienić wyniku.
 */
function stripComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      out += " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      const start = i++;
      while (i < source.length && source[i] !== ch) i += source[i] === "\\" ? 2 : 1;
      out += source.slice(start, ++i);
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Nazwy eksportowane z listy `{ a, b as POST, c: PUT }` (nazwa po `as` albo po `:`). */
function exportedNames(list: string): string[] {
  return list
    .split(",")
    .map((entry) => entry.trim().split(/\s+as\s+|\s*:\s*/).at(-1)!.split("=")[0]!.trim())
    .filter(Boolean);
}

/** Metody zapisu eksportowane przez plik trasy (źródło bez komentarzy). */
function mutationMethods(source: string): string[] {
  const code = stripComments(source);
  const names = [
    ...[...code.matchAll(MUTATION_EXPORT)].map((m) => m[1]!),
    ...[...code.matchAll(DESTRUCTURED_EXPORT)].flatMap((m) => exportedNames(m[1]!)),
    ...[...code.matchAll(LIST_EXPORT)].flatMap((m) => exportedNames(m[1]!)),
  ];
  return [...new Set(names.filter((name) => MUTATION_METHODS.has(name)))];
}

/** Czy trasa zapisu jest kandydatką na publiczny zapis (zob. opis pliku). */
function isPublicWriteCandidate(apiPath: string, source: string): boolean {
  if (mutationMethods(source).length === 0) return false;
  const code = stripComments(source);
  if (GUEST_ENTRY.test(code)) return true;
  if (apiPath.startsWith("/api/client/")) return true;
  return !SESSION_SALON.test(code);
}

interface RouteFile {
  file: string;
  /** Ścieżka API z nawiasami segmentów dynamicznych, np. `/api/client/waiting-list/[id]`. */
  path: string;
}

function listRouteFiles(dir: string = API_DIR): RouteFile[] {
  const out: RouteFile[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listRouteFiles(full));
    else if (name === "route.ts") {
      const rel = relative(API_DIR, dir).split(sep).join("/");
      out.push({ file: full, path: rel ? `/api/${rel}` : "/api" });
    }
  }
  return out;
}

/** Kandydatki jako `METODA /ścieżka` z treścią pliku. */
function candidates(): Map<string, string> {
  const out = new Map<string, string>();
  for (const route of listRouteFiles()) {
    const source = readFileSync(route.file, "utf8");
    if (!isPublicWriteCandidate(route.path, source)) continue;
    // Bez komentarzy: zakomentowane `isDemoSalon(` nie może zaliczyć blokady niżej.
    for (const method of mutationMethods(source)) out.set(`${method} ${route.path}`, stripComments(source));
  }
  return out;
}

describe("heurystyka kandydatek (źródła syntetyczne)", () => {
  it("trasa bez salonu z sesji z POST → kandydatka", () => {
    const src = "export async function POST(req: Request) { await requireAuth(); await db.insert(x); }";
    expect(isPublicWriteCandidate("/api/nowa", src)).toBe(true);
  });

  it("wejście gościa wygrywa z salonem z sesji (rezerwacja: personel i gość w jednej trasie)", () => {
    const src = "export async function POST() { await getOptionalSession(); await getSalonContext(); }";
    expect(isPublicWriteCandidate("/api/rezerwacja", src)).toBe(true);
  });

  it("withApiHandler z auth: \"none\" i `export const` → kandydatka", () => {
    const src = 'export const PATCH = withApiHandler({ auth: "none" }, async () => { await getUserSalonId(); });';
    expect(isPublicWriteCandidate("/api/x", src)).toBe(true);
    expect(mutationMethods(src)).toEqual(["PATCH"]);
  });

  it("portal klienta → kandydatka nawet z salonem z sesji", () => {
    const src = "export async function DELETE() { await getUserSalonId(); }";
    expect(isPublicWriteCandidate("/api/client/cos", src)).toBe(true);
  });

  it("trasa panelu (salon z sesji) → nie", () => {
    for (const guard of ["getSalonContext()", "requireSalonStaff()", "getUserSalonId()", "requirePlatformAdmin()"]) {
      expect(isPublicWriteCandidate("/api/panel", `export async function PUT() { await ${guard}; }`)).toBe(false);
    }
    expect(isPublicWriteCandidate("/api/cron/x", 'export const POST = withApiHandler({ auth: "cron" }, h);')).toBe(false);
  });

  it("eksport destrukturyzowany i lista eksportu → metody zapisu (handler Better Auth)", () => {
    expect(mutationMethods("export const { GET, POST } = toNextJsHandler(auth);")).toEqual(["POST"]);
    expect(mutationMethods("export const { GET: g, a: PUT } = h;")).toEqual(["PUT"]);
    expect(mutationMethods("const h = f(); export { h as POST, h as GET };")).toEqual(["POST"]);
    expect(mutationMethods('export { DELETE } from "./inny";')).toEqual(["DELETE"]);
    expect(isPublicWriteCandidate("/api/auth/x", "export const { GET, POST } = toNextJsHandler(auth);")).toBe(true);
  });

  it("komentarze nie liczą się ani jako eksport, ani jako strażnik salonu", () => {
    expect(mutationMethods("// export async function POST() {}\n/* export const PUT = h; */ export function GET() {}")).toEqual([]);
    // Strażnik tylko w komentarzu: trasa nadal jest kandydatką.
    const src = "// await getSalonContext();\n/* requireSalonStaff() */ export async function POST() { await db.insert(x); }";
    expect(isPublicWriteCandidate("/api/nowa", src)).toBe(true);
    // „//” w napisie to nie komentarz: strażnik za adresem zostaje widoczny.
    const url = 'const u = "https://x.pl/a"; export async function POST() { await getSalonContext(); }';
    expect(isPublicWriteCandidate("/api/panel", url)).toBe(false);
    expect(stripComments("a /* b */ c // d\ne")).toBe("a   c \ne");
  });

  it("sam odczyt (GET) → nie", () => {
    expect(isPublicWriteCandidate("/api/client/x", "export async function GET() { await getOptionalSession(); }")).toBe(
      false
    );
  });
});

describe("publiczne trasy zapisu a salon demo (system plików)", () => {
  const found = candidates();

  it("lista kandydatek nie jest pusta (heurystyka nadal coś widzi)", () => {
    expect(found.size).toBeGreaterThanOrEqual(Object.keys(GUARDED).length);
  });

  it("każda kandydatka jest na liście blokad albo wyjątków", () => {
    const unknown = [...found.keys()].filter((key) => !(key in GUARDED) && !(key in EXCEPTIONS)).sort();
    expect(
      unknown,
      "Nowa publiczna trasa zapisu: dopisz isDemoSalon + demoSalonRefusal (409 DEMO_SALON) i dodaj ją do GUARDED albo uzasadnij wyjątek w EXCEPTIONS"
    ).toEqual([]);
  });

  it.each(Object.keys(GUARDED))("%s: trasa sprawdza isDemoSalon i odpowiada demoSalonRefusal", (key) => {
    const source = found.get(key);
    expect(source, `${key} nie jest już kandydatką albo nie istnieje — popraw listę GUARDED`).toBeDefined();
    expect(source).toMatch(/isDemoSalon\(/);
    expect(source).toMatch(/demoSalonRefusal\(/);
  });

  it("wyjątki nie są przestarzałe: każdy wskazuje istniejącą kandydatkę", () => {
    const stale = Object.keys(EXCEPTIONS).filter((key) => !found.has(key));
    expect(stale, "Usuń z EXCEPTIONS trasy, których już nie ma albo które nie są kandydatkami").toEqual([]);
  });

  it("listy są rozłączne, a każdy wpis ma uzasadnienie", () => {
    expect(Object.keys(GUARDED).filter((key) => key in EXCEPTIONS)).toEqual([]);
    for (const reason of [...Object.values(GUARDED), ...Object.values(EXCEPTIONS)]) {
      expect(reason.trim().length).toBeGreaterThan(10);
    }
  });
});