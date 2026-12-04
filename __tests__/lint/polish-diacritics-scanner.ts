/**
 * Skaner polskich słów zapisanych bez ogonków („Blad”, „usluga”, „Nie udalo sie”)
 * w tekstach plików TS/TSX. Używany przez strażnika
 * `__tests__/lint/polish-diacritics-guard.test.ts`.
 *
 * Skanowane są wyłącznie treści literałów napisowych ('…', "…", `…` bez
 * tagu) i tekst JSX. Komentarze, identyfikatory i nazwy typów nie są tekstem,
 * więc ich nie widać. Pomijane są też literały, które nie trafiają do
 * użytkownika, tylko pełnią rolę klucza albo wartości technicznej:
 *   - klucze obiektów (`{ "uslugi": 1 }`) i nazwy w `obj["uslugi"]`,
 *   - ścieżki importów i eksportów, typy literalne (`type T = "uslugi"`),
 *   - porównania (`x === "uslugi"`, `case "uslugi":`, `"uslugi" in obj`),
 *   - techniczne atrybuty JSX (`className`, `href`, `value`, `data-*`…),
 *   - nazwa pliku w `filename=` (nagłówek `Content-Disposition` celowo w ASCII),
 *   - szablony z tagiem (`sql\`…\``),
 *   - pojedyncze „słowa” o kształcie identyfikatora albo ścieżki
 *     (bez spacji, ze znakiem `/ _ . : = ? # @ -`), np. `"/dashboard/uslugi"`.
 *     Interpunkcja na końcu etykiety („Blad:”, „Usun?”, „Ladowanie...”)
 *     i ukośnik między słowami z wielkiej litery („Usun/Edytuj”) zostają tekstem.
 *
 * Wyjątek dla jednej linii: komentarz `// polish-diacritics-ignore` (albo
 * `/* polish-diacritics-ignore *\/`) w tej samej linii lub
 * `// polish-diacritics-ignore-next-line` w linii powyżej. Wartości
 * porównywane z danymi z API/DB i poprawne skróty (np. „sie” = sierpień)
 * nie są poprawiane pod strażnika — oznacz je wyjątkiem.
 *
 * Lista słów-wskaźników zawiera tylko formy, które bez ogonków nie istnieją
 * ani po polsku, ani po angielsku (np. „bled” odpada — to angielskie słowo,
 * „zostali” i „usunie” odpadają — to poprawna polszczyzna).
 */
import ts from "typescript";

/**
 * Wzorce słów-wskaźników (bez rozróżniania wielkości liter). Każdy wzorzec musi
 * pasować do całego słowa; `[a-z]*` dopuszcza końcówki odmiany.
 */
export const INDICATOR_WORDS: readonly string[] = [
  // błąd, usuń, się, już, może, więcej, proszę, jeśli, także, również, niż
  "blad",
  "bled(?:u|y|ow|em|zie|ne|ny|na|nie|nych|nego|nej|nym)",
  "usun",
  "usunac",
  "usunie[ct][a-z]*",
  "sie",
  "juz",
  "moze",
  "wiecej",
  "prosze",
  "jesli",
  "takze",
  "rowniez",
  "niz",
  // usługa, klientów, pracowników, płatność, hasło, została, wiadomość, źródło
  "uslug[a-z]*",
  "klientow",
  "pracownikow",
  "produktow",
  "kosztow",
  "przychod",
  "przychodow",
  "platn[a-z]*",
  "oplat[a-z]*",
  "zaplac[a-z]*",
  "has(?:lo|la|el|lem|le)",
  "zosta(?:l|la|lo|ly)",
  "wiadomosc[a-z]*",
  "zrodl[a-z]*",
  "zrodel",
  // dziś, dzień, tydzień, miesiąc, zarządzaj, pomyślnie, wyświetl, załaduj
  "dzis",
  "dzien",
  "tydzien",
  "miesi[ae]c[a-z]*",
  "zarzadz[a-z]*",
  "pomysln[a-z]*",
  "wyswietl[a-z]*",
  "zalad[a-z]*",
  "udalo",
  "wystapi[a-z]*",
  "sprobuj",
  "sprobowac",
  "zmien",
  "zmienic",
  "sprawdz",
  "wysl[a-z]*",
  "wysyl[a-z]*",
  "ustawien",
  "uzytkownik[a-z]*",
  "wlasciciel[a-z]*",
  "dostep[a-z]*",
  "domysln[a-z]*",
  "ponizej",
  "powyzej",
  "nastepn[a-z]*",
  "ktor[a-z]*",
  // średnia, łącznie, porównanie, całkowity, wpływ, odwołanie, powód, zł
  "sredni[a-z]*",
  "laczn[a-z]*",
  "porown[a-z]*",
  "calkowit[a-z]*",
  "calosc[a-z]*",
  "wplyw[a-z]*",
  "odwol[a-z]*",
  "powod",
  "powodow",
  "marza",
  "wizyte",
  "godzine",
  "zl",
  // rzeczowniki na -ość bez ogonków: wartosc, ilosc, popularnosc, skutecznosci…
  "[a-z]+osc(?:i|ia|iach|iami)?",
  // zużycie, bieżący, śledź, szczegółowy, rozkład
  "zuzy[a-z]*",
  "biezac[a-z]*",
  "sledz[a-z]*",
  "szczegol[a-z]*",
  "rozklad[a-z]*",
  // zdjęcie, połączenie, zostaną, przegląd, materiałów, obsługa, potwierdzić
  "zdjec[a-z]*",
  "polacz[a-z]*",
  // tylko „zostaną/zostanę” — „zostanie”, „zostaniesz” to poprawna polszczyzna
  "zostan[ae]",
  "przeglad[a-z]*",
  "material(?:ow|u)",
  "obslug[a-z]*",
  "potwierdzic",
];

/**
 * Dodatkowe słowa-wskaźniki dla modułów pilnowanych bez bazy (zero trafień):
 * teksty AI biznesowego. Poza tymi ścieżkami ich nie liczymy, żeby nie ruszać
 * bazy zapadki — to ta sama lista co wyżej plus formy, które tam występowały
 * w komunikatach alertów, rekomendacji i promptów.
 */
export const STRICT_EXTRA_INDICATOR_WORDS: readonly string[] = [
  // ostrzeżenie, odśwież, gwałtowny, krótkoterminowy, następujące, wymagają
  "ostrzezen[a-z]*",
  "odswiez[a-z]*",
  "gwalt[a-z]*",
  "krotk[a-z]*",
  "nastepuj[a-z]*",
  "wymagaja",
  "zmiane",
  "wymagajac[a-z]*",
  "uzupelni[a-z]*",
  "spadl[a-z]*",
  "spadly",
  "wzrosl[a-z]*",
  "wzrosly",
  "dzialan[a-z]*",
  "dzial[a-z]*",
  "wskaznik[a-z]*",
  "najblizsz[a-z]*",
  "najblizsze",
  "branzow[a-z]*",
  "rozwa[a-z]z[a-z]*",
  "rozwaaz",
  "zadn[a-z]*",
  "zeby",
  "beda",
  "bedzie[a-z]*",
  "byc",
  "czesc",
  "czest[a-z]*",
  "duzo",
  "duz[a-z]",
  "kazd[a-z]*",
  "wyglad[a-z]*",
  "swietn[a-z]*",
  "zmniejsz[a-z]*",
  "obciaz[a-z]*",
  "przeciaz[a-z]*",
  "obniz[a-z]*",
  "podwyz[a-z]*",
  "doswiadcz[a-z]*",
  "doswiadczen[a-z]*",
  "roznic[a-z]*",
  "rownomiern[a-z]*",
  "nierown[a-z]*",
  "zachec[a-z]*",
  "tesknil[a-z]*",
  "poprawic",
  "poczatek",
  "dluz[a-z]*",
  "dlug[a-z]*",
  "terminow",
  "wizyte",
  "wlacz",
  "zamow",
  "otworz",
  "przejdz",
  "wprowadz",
  "wskaz",
  "wskazal",
  "pokaz",
  "pokazuj[a-z]*",
  "poswiec",
  "oceniaja",
  "oplat[a-z]*",
  "jestes",
  "jezyk[a-z]*",
  "udalo",
  "pelnej",
  "pelna",
  "stalych",
  "stracic",
  "straciles",
  "dodac",
  "pobrac",
  "naprawic",
  "podjac",
  "zostac",
  "odzyskac",
  "odstraszac",
  "wypelnic",
  "wynagrodzic",
  "[a-z]*(?:ow|yw)ac",
  "mog[la]",
  "moga",
  "sa",
  "mialo",
  "miedzy",
  "wczesniej",
  "malo",
  "twoj",
  "nieokreslon[a-z]*",
  "okreslono",
  "ladowanie",
  "ukonczon[a-z]*",
  "szczegolow[a-z]*",
  "rozmowe",
  "wyczysc",
];

const buildIndicatorRe = (words: readonly string[]) =>
  new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.join("|")})(?![\\p{L}\\p{N}_])`, "giu");

const INDICATOR_RE = buildIndicatorRe(INDICATOR_WORDS);
const STRICT_INDICATOR_RE = buildIndicatorRe([...INDICATOR_WORDS, ...STRICT_EXTRA_INDICATOR_WORDS]);

/** Końcowa interpunkcja etykiety: „Blad:”, „Usun?”, „Ladowanie...”. */
const TRAILING_LABEL_PUNCTUATION_RE = /[.:?!]+$/u;

/** Alternatywy w etykiecie: słowa z wielkiej litery rozdzielone ukośnikiem („Usun/Edytuj”). */
const SLASH_SEPARATED_LABEL_RE = /^\p{Lu}\p{Ll}*(?:\/\p{Lu}\p{Ll}*)+$/u;

/**
 * Literał bez spacji ze znakiem `/ _ : = ? # @` albo z kropką lub łącznikiem
 * między znakami słowa (`a.b`, `raport-uslug`) to identyfikator, ścieżka albo
 * slug. Przed sprawdzeniem zdejmujemy interpunkcję z końca, więc „Blad:”
 * i „Ladowanie...” zostają tekstem; „Usun/Edytuj” też, ale „/api/uslugi”
 * i „dashboard/uslugi” nie.
 */
function isIdentifierLike(text: string): boolean {
  if (/\s/.test(text)) return false;
  const core = text.replace(TRAILING_LABEL_PUNCTUATION_RE, "");
  if (/[_:=?#@]/.test(core)) return true;
  if (core.includes("/") && !SLASH_SEPARATED_LABEL_RE.test(core)) return true;
  return /[\p{L}\p{N}][.-][\p{L}\p{N}]/u.test(core);
}

/** Atrybuty JSX niosące wartości techniczne, nie tekst dla użytkownika. */
const TECHNICAL_JSX_ATTRIBUTES = new Set([
  "className",
  "href",
  "id",
  "key",
  "name",
  "type",
  "value",
  "defaultValue",
  "htmlFor",
  "src",
  "role",
  "variant",
  "size",
  "rel",
  "target",
  "method",
  "action",
  "as",
  "form",
  "mode",
  "side",
  "align",
  "orientation",
  "dataKey",
  "nameKey",
  "stackId",
  "testId",
]);

/**
 * Nazwa pliku w nagłówku `Content-Disposition` (`filename="raport-uslug-…csv"`,
 * także `filename*=`). ASCII jest tu celowe. Wartość w cudzysłowie
 * kończy się na zamykającym cudzysłowie; bez zamknięcia w tym samym fragmencie
 * (szablon `filename="raport-${od}.csv"`) obejmuje tylko do spacji albo `;`,
 * żeby reszta tekstu zostawała sprawdzona.
 */
const FILENAME_PARAMETER_RE = /filename\*?=(?:"[^"]*"|"?[^\s;"]*)/giu;

const COMPARISON_OPERATORS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.InKeyword,
]);

export interface DiacriticsHit {
  /** Numer linii (od 1). */
  line: number;
  /** Trafione słowo, tak jak w pliku. */
  word: string;
}

/** Słowa-wskaźniki w jednym fragmencie tekstu. */
export function findIndicatorWords(text: string, re: RegExp = INDICATOR_RE): string[] {
  return Array.from(text.matchAll(re), (m) => m[0]);
}

function isJsxAttributeTechnical(name: ts.JsxAttributeName): boolean {
  const attr = ts.isIdentifier(name) ? name.text : `${name.namespace.text}:${name.name.text}`;
  return TECHNICAL_JSX_ATTRIBUTES.has(attr) || attr.startsWith("data-");
}

/** Tekst bez nazw plików z `filename=`; reszta fragmentu zostaje sprawdzona. */
function withoutFilenameParameters(text: string): string {
  return text.replace(FILENAME_PARAMETER_RE, " ");
}

/** Czy literał jest kluczem, porównaniem albo wartością techniczną (nie tekstem UI). */
function isTechnicalPosition(node: ts.Node): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (
    (ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isEnumMember(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  if (ts.isComputedPropertyName(parent)) return true;
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return true;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent)) return true;
  if (ts.isExternalModuleReference(parent) || ts.isImportTypeNode(parent)) return true;
  if (ts.isLiteralTypeNode(parent)) return true;
  if (ts.isCaseClause(parent) && parent.expression === node) return true;
  if (ts.isBinaryExpression(parent) && COMPARISON_OPERATORS.has(parent.operatorToken.kind)) return true;
  if (ts.isJsxAttribute(parent) && isJsxAttributeTechnical(parent.name)) return true;
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
    if (ts.isIdentifier(callee) && callee.text === "require") return true;
  }
  return false;
}

/** Fragmenty tekstu literału / JSX, które widzi użytkownik (puste = do pominięcia). */
function userTextOf(node: ts.Node): string | null {
  if (ts.isJsxText(node)) return node.text;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    if (ts.isNoSubstitutionTemplateLiteral(node) && ts.isTaggedTemplateExpression(node.parent)) return null;
    if (isTechnicalPosition(node)) return null;
    if (isIdentifierLike(node.text)) return null;
    return withoutFilenameParameters(node.text);
  }
  if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    const template = node.parent.kind === ts.SyntaxKind.TemplateExpression ? node.parent : node.parent.parent;
    if (template && ts.isTaggedTemplateExpression(template.parent)) return null;
    // Części szablonu bez spacji (`raport-uslug-${od}.csv`) to nazwy plików, ścieżki i klucze.
    if (isIdentifierLike(node.text)) return null;
    return withoutFilenameParameters(node.text);
  }
  return null;
}

export interface UserText {
  /** Numer linii początku fragmentu (od 1). */
  line: number;
  /** Zakres fragmentu w źródle (z cudzysłowami), `[start, end)`. */
  start: number;
  end: number;
  /** Treść fragmentu (bez cudzysłowów, z rozwiniętymi sekwencjami ucieczki). */
  text: string;
}

/** Fragmenty tekstu dla użytkownika w źródle jednego pliku; `fileName` decyduje o trybie TSX. */
export function collectUserTexts(source: string, fileName: string): UserText[] {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const texts: UserText[] = [];
  const visit = (node: ts.Node) => {
    const text = userTextOf(node);
    if (text) {
      const start = node.getStart(sf);
      texts.push({ line: sf.getLineAndCharacterOfPosition(start).line + 1, start, end: node.getEnd(), text });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return texts;
}

/** Komentarz-wyjątek: `// polish-diacritics-ignore` lub `…-ignore-next-line` (także w `/* … *\/`). */
const IGNORE_COMMENT_RE = /\/[/*]\s*polish-diacritics-ignore(-next-line)?(?![\w-])/;

/** Numery linii (od 1) wyłączonych komentarzem-wyjątkiem. */
function ignoredLines(source: string): Set<number> {
  const ignored = new Set<number>();
  source.split("\n").forEach((text, index) => {
    const match = IGNORE_COMMENT_RE.exec(text);
    if (!match) return;
    const line = index + 1;
    ignored.add(match[1] ? line + 1 : line);
  });
  return ignored;
}

/** Trafienia słów-wskaźników w źródle jednego pliku. */
export function scanSource(source: string, fileName: string, re: RegExp = INDICATOR_RE): DiacriticsHit[] {
  const ignored = ignoredLines(source);
  return collectUserTexts(source, fileName)
    .filter(({ line }) => !ignored.has(line))
    .flatMap(({ line, text }) => findIndicatorWords(text, re).map((word) => ({ line, word })));
}

/** To samo co `scanSource`, z rozszerzoną listą słów (ścieżki bez bazy zapadki). */
export function scanSourceStrict(source: string, fileName: string): DiacriticsHit[] {
  return scanSource(source, fileName, STRICT_INDICATOR_RE);
}
