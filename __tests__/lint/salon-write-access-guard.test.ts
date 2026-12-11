// @vitest-environment node
/**
 * Strażnik trybu tylko do odczytu salonu (decyzja D2): każda metoda zapisu
 * (POST/PUT/PATCH/DELETE) trasy w `src/app/api/**` woła
 * `requireWritableSalon` z `@/lib/salon-write-access` — albo stoi na jawnej
 * liście wyjątków z uzasadnieniem.
 *
 * Powód: po końcu okresu próbnego salon dalej tworzył wizyty (scenariusz 4.1,
 * 03.12), bo stan dostępu (`getSalonAccess`) czytały tylko AI i teksty. Nowa
 * trasa zapisu bez bramki czerwieni ten test.
 *
 * Mechanizm: plik trasy parsuje kompilator TS. Dla każdej eksportowanej metody
 * zapisu (`export async function POST`, `export const POST = …`,
 * `export const { POST } = …`) zbieramy jej kod i — przechodnio — kod
 * funkcji i stałych z najwyższego poziomu pliku, do których się odwołuje
 * (np. `export const PATCH = (...a) => moderateReview(...a)`). Bramka liczy
 * się, gdy plik importuje `requireWritableSalon` z `@/lib/salon-write-access`
 * (bez zmiany nazwy) i ten kod ją woła. Trasy AI liczą się też przez
 * `requireProAI` / `requireProPlan` z `@/lib/ai/gate`: bramka AI wpuszcza
 * tylko salon z pełnym dostępem (`aiAccessFor`: `mode !== "full"` → brak AI).
 * Metoda re-eksportowana z innego modułu (`export { POST } from …`) nie
 * jest analizowana i liczy się jako brak bramki.
 *
 * Granica: strażnik sprawdza OBECNOŚĆ wywołania, nie jego miejsce. Że odmowa
 * 403 SALON_READ_ONLY zapada przed zapisem, potwierdzają testy tras
 * (`__tests__/api/appointments.test.ts`, blok „salon tylko do odczytu”, oraz
 * `__tests__/pg/salon-read-only-booking.pg.test.ts`), nie ten plik.
 *
 * Kontrakt: wpis do EXCEPTIONS tylko z uzasadnieniem. Wyjątek martwy (brak
 * trasy albo metody, albo metoda woła już bramkę) też czerwieni test.
 *
 * Wąskie wyjątki w trasie (CONDITIONAL_GATES): metoda woła bramkę na ścieżce
 * domyślnej i dopiero przy odmowie przepuszcza jeden opisany przypadek. Nie
 * stoi w EXCEPTIONS (dla strażnika ma bramkę); lista opisuje, co przepuszcza,
 * a test pilnuje, że bramka w niej nie zniknęła. Zachowanie sprawdzają testy tras.
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const API_DIR = "src/app/api";
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Bramki uznawane przez strażnika: moduł → nazwy funkcji. */
const GATES: Record<string, readonly string[]> = {
  "@/lib/salon-write-access": ["requireWritableSalon"],
  // Bramka AI odmawia salonowi bez pełnego dostępu (aiAccessFor w @/lib/subscription).
  "@/lib/ai/gate": ["requireProAI", "requireProPlan"],
  // Ta sama bramka AI re-eksportowana bez zmiany nazwy (`export { … } from "@/lib/ai/gate"`);
  // z tego modułu importują ją trasy /api/ai/*.
  "@/lib/ai/helpers": ["requireProAI", "requireProPlan"],
  // Bramki trasy zapisu z planem: odmawiają trybu tylko do odczytu tą samą odpowiedzią
  // co requireWritableSalon (jeden odczyt subskrypcji); requireWritablePlanFeature potem
  // sprawdza plan, requireWritableSalonPlanScope oddaje zakres dla kroku zależnego od planu.
  "@/lib/server/plan-gate": ["requireWritablePlanFeature", "requireWritableSalonPlanScope"],
};

const CANCEL_OWN_VISIT =
  "klientka odwołuje istniejącą wizytę: salon w trybie tylko do odczytu nie obsłuży tego w panelu, a wizyta nie powinna przepaść bez uprzedzenia; nic nie tworzy";
const CRON = "zadanie systemowe (CRON_SECRET) na istniejących danych: przypomnienia i sprzątanie, bez decyzji salonu";
const SUBSCRIPTION = "zakup i obsługa subskrypcji — droga wyjścia z trybu tylko do odczytu";
const OWN_ACCOUNT = "konto użytkownika (urządzenia, ulubione), nie dane salonu";

/**
 * Metody zapisu bez bramki, klucz `<plik trasy>#<METODA>`. Każda albo nie
 * zapisuje danych salonu, albo musi działać także w trybie tylko do odczytu.
 */
const EXCEPTIONS: Record<string, string> = {
  // Administrator platformy (requirePlatformAdmin) zmienia plan salonu.
  "src/app/api/admin/salon-plans/route.ts#POST": "administrator platformy ustawia plan salonu — droga wyjścia z trybu tylko do odczytu",
  "src/app/api/admin/salon-trial/route.ts#POST":
    "administrator platformy przedłuża okres próbny salonu (porozumienie z salonem bety) — droga wyjścia z trybu tylko do odczytu po końcu okresu próbnego",
  "src/app/api/admin/salon-pilot/route.ts#POST":
    "administrator platformy włącza albo wyłącza pilotaż salonu (po akceptacji warunków przez salon) — włączenie wydłuża okres próbny, więc to też droga wyjścia z trybu tylko do odczytu",
  "src/app/api/seed/route.ts#POST": "administrator platformy (requirePlatformAdmin), dane testowe",
  // Darmowe narzędzie bez konta: POST z tekstem do modelu, bez salonu i bez zapisu w bazie.
  "src/app/api/narzedzia/opis-profilu/route.ts#POST":
    "opis profilu z AI bez konta — nie ma salonu ani zapisu w bazie (tylko liczniki limitu w Upstash)",
  // Zapis do bety ze strony /beta (kod QR): bez konta i salonu, wiadomość do obsługi zamiast zapisu.
  // Test: __tests__/api/beta-signup.test.ts.
  "src/app/api/beta-signup/route.ts#POST": "zapis do bety bez konta — nie ma salonu ani zapisu w bazie (tylko wiadomość do obsługi)",
  // POST tylko dlatego, że kod bonu nie może trafić do adresu URL; trasa niczego nie zapisuje.
  "src/app/api/salons/[id]/vouchers/check/route.ts#POST":
    "podgląd salda bonu po kodzie („mam bon”) — tylko odczyt, bez zapisu; działa także w trybie tylko do odczytu",
  // Better Auth: logowanie, wylogowanie, reset i zmiana własnego hasła.
  "src/app/api/auth/[...all]/route.ts#POST": "logowanie, wylogowanie i zmiana własnego hasła (Better Auth) — konto, nie dane salonu",
  "src/app/api/register-subscription/route.ts#POST": "rejestracja salonu i start okresu próbnego (akceptacje dokumentów przy rejestracji)",
  // Klientka w portalu.
  "src/app/api/client/appointments/[id]/cancel/route.ts#POST": CANCEL_OWN_VISIT,
  "src/app/api/client/appointments/[id]/review/route.ts#POST":
    "opinia klientki o odbytej wizycie — jej treść, nie zapis salonu; moderacja i odpowiedź salonu są za bramką",
  "src/app/api/client/waiting-list/[id]/route.ts#DELETE": "klientka wypisuje się z listy oczekujących — usuwa własny wpis, nic nie tworzy",
  // Link „Twoja wizyta” (bez konta): odwołanie to prawo klientki, nie praca salonu.
  // Test trybu tylko do odczytu: __tests__/api/w-cancel.test.ts.
  "src/app/api/w/cancel/route.ts#POST": CANCEL_OWN_VISIT,
  // Rejestr zgód: wycofanie zgody klienta przez personel zmniejsza przetwarzanie i musi działać zawsze.
  // Test: __tests__/api/client-consent-registry.test.ts.
  // Linki zgody z wiadomości (bez konta): wypisanie to prawo klienta; potwierdzenie to decyzja
  // klienta o własnej zgodzie zapisanej wcześniej (nic nowego nie tworzy, salon w trybie tylko do
  // odczytu i tak niczego nie wysyła). Testy: __tests__/api/consents-link-routes.test.ts.
  "src/app/api/consents/unsubscribe/route.ts#POST":
    "wypisanie linkiem z wiadomości — prawo klienta, ogranicza przetwarzanie, działa zawsze; nic nie tworzy",
  // Test: __tests__/api/consents-one-click-unsubscribe.test.ts.
  "src/app/api/consents/unsubscribe/one-click/route.ts#POST":
    "wypisanie jednym kliknięciem z programu pocztowego (RFC 8058) — prawo klienta, ogranicza przetwarzanie, działa zawsze; nic nie tworzy",
  // Strona zdjęcia wizyty (bez konta, A4b): decyzja i wycofanie to prawa klientki o jej wizerunku;
  // odmowa i wycofanie usuwają zdjęcie (muszą działać zawsze), zgoda dotyczy zdjęcia już
  // zrobionego przez salon. Miniatura: POST tylko dlatego, że token nie może trafić do adresu.
  // Testy: __tests__/api/visit-photo-link-routes.test.ts.
  "src/app/api/visit-photos/link/route.ts#POST":
    "decyzja albo wycofanie zgody klientki na zdjęcie linkiem — jej prawo (art. 7 ust. 3); odmowa i wycofanie usuwają zdjęcie, działa zawsze",
  "src/app/api/visit-photos/link/photo/route.ts#POST":
    "podgląd zdjęcia po tokenie z treści żądania — tylko odczyt, bez zapisu; działa także w trybie tylko do odczytu",
  "src/app/api/consents/confirm/route.ts#POST":
    "potwierdzenie przez klienta jego własnej, wcześniej zapisanej zgody — jeden znacznik czasu na istniejącym wierszu, nic nie tworzy",  "src/app/api/clients/[id]/consent-registry/withdraw/route.ts#POST":
    "wycofanie zgody klienta to jego prawo — ogranicza przetwarzanie, działa także w trybie tylko do odczytu; nic nie tworzy",
  // Ręczne unieważnienie linków do wizyty: zmniejsza dostęp (wyciek linku), działa zawsze.
  // Test: __tests__/api/appointment-visit-links.test.ts.
  "src/app/api/appointments/[id]/visit-links/route.ts#DELETE":
    "unieważnienie linków „Twoja wizyta” ogranicza dostęp do wizyty (wyciek linku) i musi działać zawsze; nic nie tworzy",
  "src/app/api/favorites/salons/route.ts#POST": OWN_ACCOUNT,
  "src/app/api/favorites/salons/route.ts#DELETE": OWN_ACCOUNT,
  "src/app/api/push/subscribe/route.ts#POST": OWN_ACCOUNT,
  "src/app/api/push/unsubscribe/route.ts#POST": OWN_ACCOUNT,
  "src/app/api/push/test/route.ts#POST": OWN_ACCOUNT,
  // Płatności i subskrypcja.
  "src/app/api/deposits/confirm/route.ts#POST":
    "symulator potwierdzenia zadatku tylko na lokalnym pnpm dev; na hostingu i w produkcji 404 (potwierdza wyłącznie podpisany webhook Stripe)",
  "src/app/api/stripe/webhook/route.ts#POST": "zdarzenia Stripe (podpisane), m.in. wykup planu, który przywraca pełny dostęp",
  "src/app/api/subscriptions/cancel/route.ts#POST": SUBSCRIPTION,
  "src/app/api/subscriptions/checkout/route.ts#POST": SUBSCRIPTION,
  "src/app/api/subscriptions/confirm/route.ts#POST": SUBSCRIPTION,
  "src/app/api/subscriptions/downgrade/route.ts#POST": SUBSCRIPTION,
  "src/app/api/subscriptions/downgrade/route.ts#DELETE": SUBSCRIPTION,
  "src/app/api/subscriptions/renew/route.ts#POST": SUBSCRIPTION,
  // RODO i ograniczanie dostępu: musi działać zawsze.
  "src/app/api/clients/[id]/route.ts#DELETE":
    "usunięcie albo anonimizacja karty klientki na jej żądanie (RODO art. 17) nie może czekać na wykup planu",
  // Zdjęcie wizyty: usunięcie (obiekt, potem wiersz) zmniejsza przetwarzanie danych klientki.
  // Test: __tests__/api/visit-photos-id.test.ts.
  "src/app/api/visit-photos/[id]/route.ts#DELETE":
    "usunięcie zdjęcia wizyty (RODO art. 17) ogranicza przetwarzanie i nie może czekać na wykup planu; nic nie tworzy",
  // Cofnięcie importu klientek (spec „Przeprowadzka”, sekcja 13; R-5, E-6). Import (POST
  // /api/clients/import) zostaje za bramką. Test: __tests__/api/clients-imports.test.ts.
  "src/app/api/clients/imports/[id]/route.ts#DELETE":
    "cofnięcie importu tylko usuwa karty z paczki i zapisuje, kto i kiedy cofnął; nic nie tworzy (precedens: clients/[id]#DELETE)",
  "src/app/api/clients/[id]/consents/route.ts#PUT":
    "zapis zgody albo jej wycofania (RODO art. 7 ust. 3) nie może czekać na wykup planu",
  "src/app/api/temporary-access/route.ts#DELETE": "odebranie czasowego dostępu zmniejsza uprawnienia",
  // Bez zapisu danych salonu.
  "src/app/api/promo-codes/validate/route.ts#POST": "tylko sprawdza kod rabatowy, niczego nie zapisuje",
  "src/app/api/invoices/[id]/send-email/route.ts#POST":
    "doręczenie klientce istniejącej faktury — jak eksport danych, niczego nie tworzy",
  "src/app/api/gallery/upload/route.ts#POST":
    "sam plik w magazynie bez rekordu; zdjęcie trafia do galerii salonu dopiero przez POST /api/gallery (za bramką)",
  // Zadania systemowe.
  "src/app/api/cron/cleanup-expired-auth/route.ts#POST": CRON,
  "src/app/api/cron/cleanup-pending-deposits/route.ts#POST": CRON,
  "src/app/api/cron/cleanup-temporary-access/route.ts#POST": CRON,
  "src/app/api/cron/push-reminders/route.ts#POST": CRON,
  "src/app/api/cron/push-reminders-24h/route.ts#POST": CRON,
  "src/app/api/cron/sms-balance/route.ts#POST": CRON,
  "src/app/api/cron/sms-deletions/route.ts#POST": CRON,
  "src/app/api/cron/sms-reminders/route.ts#POST": CRON,
  // Bony B2: trasa sama sprawdza dostęp każdego salonu (readSalonWriteAccess) i pomija salony
  // tylko do odczytu, zanim wygasi ich zamówienia.
  "src/app/api/cron/voucher-orders-expiry/route.ts#POST": CRON,
  "src/app/api/notifications/birthday/route.ts#POST": CRON,
  "src/app/api/notifications/low-stock/route.ts#POST": CRON,
  "src/app/api/notifications/we-miss-you/route.ts#POST": CRON,
  "src/app/api/reminders/appointment/route.ts#POST": CRON,
};

/**
 * Metody z bramką i wąskim wyjątkiem w trybie tylko do odczytu (decyzja COO
 * 04.12, część A). Klucz `<plik trasy>#<METODA>` → co przepuszcza i dlaczego.
 */
const CONDITIONAL_GATES: Record<string, string> = {
  "src/app/api/appointments/[id]/deposit/route.ts#POST":
    "oznaczenie wpłaty BLIK tylko przy wizycie utworzonej przed końcem pełnego dostępu (salonFullAccessEndedAt): pieniądze klientki są już u salonu; cofnięcie (DELETE) i nowsze wizyty → 403. Test: __tests__/api/appointments-deposit-mark.test.ts",
  "src/app/api/appointments/[id]/route.ts#DELETE":
    "odwołanie istniejącej wizyty przez salon — metoda zmienia tylko status na cancelled (bez pól z body); odmowa bramki wyłącza zaproszenia listy oczekujących; PUT (inne pola) zostaje za bramką. Test: __tests__/api/appointments.test.ts",
  "src/app/api/appointments/[id]/visit-links/route.ts#POST":
    "wydanie linku „Twoja wizyta” do SMS-a: przy odmowie bramki 200 z visitLink: null i bez zapisu (SMS idzie z linkiem do strony salonu). Test: __tests__/api/appointment-visit-links.test.ts",
  // Opinie bez wyjątku: publikuje się tylko opinia zatwierdzona przez salon
  // (insert ze statusem pending, publiczne odczyty filtrują approved), więc po
  // okresie próbnym nic nowego nie trafia na stronę bez decyzji salonu.
};

const CONTRACT =
  "metoda zapisu nie woła requireWritableSalon() z @/lib/salon-write-access: dodaj bramkę zaraz po ustaleniu salonu" +
  " (403 SALON_READ_ONLY przed zapisem) albo wpis do EXCEPTIONS z uzasadnieniem";

const rel = (abs: string) => path.relative(ROOT, abs).split(path.sep).join("/");

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/^route\.tsx?$/.test(e.name)) acc.push(p);
  }
  return acc;
}

type MethodAnalysis = { file: string; method: string; gated: boolean };

function hasExportModifier(node: ts.Node): boolean {
  return (ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

/** Nazwy bramek zaimportowane w pliku (bez zmiany nazwy, nie jako typ). */
function importedGates(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    const allowed = GATES[st.moduleSpecifier.text];
    const bindings = st.importClause?.namedBindings;
    if (!allowed || st.importClause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const el of bindings.elements) {
      if (!el.isTypeOnly && el.propertyName === undefined && allowed.includes(el.name.text)) names.add(el.name.text);
    }
  }
  return names;
}

/** Funkcje i stałe z najwyższego poziomu pliku: nazwa → węzeł z kodem. */
function topLevelDeclarations(sf: ts.SourceFile): Map<string, ts.Node> {
  const decls = new Map<string, ts.Node>();
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name) decls.set(st.name.text, st);
    if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name) && d.initializer) decls.set(d.name.text, d.initializer);
      }
    }
  }
  return decls;
}

/** Czy kod `root` (z funkcjami pliku, do których się odwołuje) woła którąś z bramek. */
function reachesGate(root: ts.Node, decls: Map<string, ts.Node>, gates: Set<string>): boolean {
  const seen = new Set<ts.Node>();
  const queue: ts.Node[] = [root];
  while (queue.length > 0) {
    const node = queue.shift()!;
    if (seen.has(node)) continue;
    seen.add(node);
    let found = false;
    const visit = (n: ts.Node) => {
      if (found) return;
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && gates.has(n.expression.text)) {
        found = true;
        return;
      }
      if (ts.isIdentifier(n)) {
        const target = decls.get(n.text);
        if (target && !seen.has(target)) queue.push(target);
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    if (found) return true;
  }
  return false;
}

/** Metody zapisu eksportowane przez plik trasy i to, czy dochodzą do bramki. */
function analyzeRouteSource(file: string, text: string): MethodAnalysis[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const gates = importedGates(sf);
  const decls = topLevelDeclarations(sf);
  const result: MethodAnalysis[] = [];
  const add = (method: string, root: ts.Node | null) => {
    if (!WRITE_METHODS.has(method)) return;
    result.push({ file, method, gated: root !== null && gates.size > 0 && reachesGate(root, decls, gates) });
  };

  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name && hasExportModifier(st)) add(st.name.text, st);
    if (ts.isVariableStatement(st) && hasExportModifier(st)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) add(d.name.text, d.initializer ?? null);
        // `export const { GET, POST } = toNextJsHandler(auth)` — kod wspólny dla metod.
        if (ts.isObjectBindingPattern(d.name)) {
          for (const el of d.name.elements) if (ts.isIdentifier(el.name)) add(el.name.text, d.initializer ?? null);
        }
      }
    }
    // `export { POST }` albo `export { POST } from "…"`: lokalne idą do deklaracji, obce — bez analizy.
    if (ts.isExportDeclaration(st) && st.exportClause && ts.isNamedExports(st.exportClause) && !st.isTypeOnly) {
      for (const el of st.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text;
        add(el.name.text, st.moduleSpecifier ? null : (decls.get(local) ?? null));
      }
    }
  }
  return result;
}

const methods = walk(path.join(ROOT, API_DIR)).flatMap((abs) => analyzeRouteSource(rel(abs), fs.readFileSync(abs, "utf8")));
const key = (m: MethodAnalysis) => `${m.file}#${m.method}`;

describe("strażnik trybu tylko do odczytu (requireWritableSalon w trasach zapisu)", () => {
  it("skan widzi trasy zapisu salonu i rezerwacji online", () => {
    expect(methods.map(key)).toEqual(
      expect.arrayContaining([
        "src/app/api/appointments/route.ts#POST",
        "src/app/api/appointments/[id]/route.ts#PUT",
        "src/app/api/deposits/blik-booking/route.ts#POST",
        "src/app/api/auth/[...all]/route.ts#POST",
      ]),
    );
  });

  it("każda metoda zapisu woła requireWritableSalon() albo jest wyjątkiem", () => {
    const violations = methods.filter((m) => !m.gated && !(key(m) in EXCEPTIONS)).map(key);
    expect(violations, CONTRACT).toEqual([]);
  });

  it.each([
    "src/app/api/appointments/route.ts#POST",
    "src/app/api/appointments/book-package/route.ts#POST",
    "src/app/api/deposits/blik-booking/route.ts#POST",
    "src/app/api/deposits/create-session/route.ts#POST",
    "src/app/api/client/waiting-list/route.ts#POST",
    "src/app/api/client/waiting-list/[id]/route.ts#POST",
    "src/app/api/clients/route.ts#POST",
    "src/app/api/services/route.ts#POST",
    "src/app/api/salons/[id]/route.ts#PUT",
    // Opinie: moderacja i odpowiedź zostają za bramką (opinie publikują się dopiero po akceptacji salonu).
    "src/app/api/reviews/[id]/moderate/route.ts#PATCH",
    "src/app/api/reviews/[id]/respond/route.ts#PATCH",
    "src/app/api/reviews/[id]/respond/route.ts#DELETE",
  ])("%s ma bramkę i nie jest wyjątkiem", (k) => {
    expect(methods.find((m) => key(m) === k)).toMatchObject({ gated: true });
    expect(EXCEPTIONS).not.toHaveProperty(k);
  });

  it.each(Object.keys(CONDITIONAL_GATES))("wąski wyjątek %s woła bramkę na ścieżce domyślnej", (k) => {
    expect(methods.find((m) => key(m) === k), `${k} nie istnieje albo nie woła requireWritableSalon()`).toMatchObject({
      gated: true,
    });
    expect(EXCEPTIONS).not.toHaveProperty(k);
    expect(CONDITIONAL_GATES[k]!.length).toBeGreaterThan(0);
  });

  it.each(Object.keys(EXCEPTIONS))("wyjątek %s nie jest martwy (metoda istnieje i nie woła bramki)", (k) => {
    const m = methods.find((x) => key(x) === k);
    expect(m, `wyjątek ${k} nie istnieje — usuń go z EXCEPTIONS`).toBeDefined();
    expect(m!.gated, `${k} woła już requireWritableSalon() — usuń go z EXCEPTIONS`).toBe(false);
  });
});

describe("strażnik trybu tylko do odczytu — przypadki kontrolne na fiksturach w pamięci", () => {
  const FIXTURE = "src/app/api/fixture/route.ts";
  const IMPORT = 'import { requireWritableSalon } from "@/lib/salon-write-access";\n';
  const gatedOf = (source: string, method = "POST") => analyzeRouteSource(FIXTURE, source).find((m) => m.method === method)?.gated;

  it.each([
    ["metoda bez bramki", IMPORT + "export async function POST() { return null; }\n"],
    ["bramka tylko w GET", IMPORT + "export async function GET() { await requireWritableSalon('s'); }\nexport async function POST() { return null; }\n"],
    ["bramka bez importu z @/lib/salon-write-access", "const requireWritableSalon = async (s: string) => null;\nexport async function POST() { return requireWritableSalon('s'); }\n"],
    ["bramka pod zmienioną nazwą", 'import { requireWritableSalon as gate } from "@/lib/salon-write-access";\nexport async function POST() { return gate("s"); }\n'],
    ["metoda re-eksportowana z innego modułu", 'export { POST } from "@/lib/other-route";\n'],
  ])("czerwone: %s", (_name, source) => {
    expect(gatedOf(source)).toBe(false);
  });

  it.each([
    ["funkcja trasy", IMPORT + "export async function POST() { const r = await requireWritableSalon('s'); if (r) return r; }\n"],
    ["withApiHandler", IMPORT + "const w = (o: unknown, h: () => unknown) => h;\nexport const POST = w({}, async () => requireWritableSalon('s'));\n"],
    ["lokalny pomocnik", IMPORT + "async function change() { return requireWritableSalon('s'); }\nexport async function POST() { return change(); }\n"],
    ["pomocnik przez stałą", IMPORT + "const save = async () => requireWritableSalon('s');\nexport const PATCH = (...a: unknown[]) => save();\n", "PATCH"],
    ["bramka AI", 'import { requireProAI } from "@/lib/ai/gate";\nexport async function POST() { return requireProAI({}); }\n'],
    ["bramka AI przez @/lib/ai/helpers", 'import { requireProAI } from "@/lib/ai/helpers";\nexport async function POST() { return requireProAI({}); }\n'],
  ])("zielone: %s", (_name, source, method = "POST") => {
    expect(gatedOf(source, method)).toBe(true);
  });
});

describe("@/lib/ai/helpers jako bramka", () => {
  it("re-eksportuje requireProAI i requireProPlan wprost z @/lib/ai/gate (bez własnej implementacji)", () => {
    const helpers = fs.readFileSync(path.join(ROOT, "src/lib/ai/helpers.ts"), "utf8");
    const reexport = /export\s*\{([^}]*)\}\s*from\s*"@\/lib\/ai\/gate"/.exec(helpers);
    const names = (reexport?.[1] ?? "").split(",").map((s) => s.trim());
    expect(names).toEqual(expect.arrayContaining(["requireProAI", "requireProPlan"]));
  });
});
