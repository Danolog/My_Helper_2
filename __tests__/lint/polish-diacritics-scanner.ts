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
 *   - szablony z tagiem (`sql\`…\``),
 *   - pojedyncze „słowa” o kształcie identyfikatora albo ścieżki
 *     (bez spacji, ze znakiem `/ _ . : = ? # @ -`), np. `"/dashboard/uslugi"`.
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
];

const INDICATOR_RE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${INDICATOR_WORDS.join("|")})(?![\\p{L}\\p{N}_])`,
  "giu",
);

/**
 * Literał bez spacji ze znakiem `/ _ : = ? # @` albo z kropką lub łącznikiem
 * między znakami słowa (`a.b`, `raport-uslug`) to identyfikator, ścieżka albo
 * slug. „Ladowanie...” (kropki na końcu) zostaje tekstem.
 */
function isIdentifierLike(text: string): boolean {
  if (/\s/.test(text)) return false;
  return /[/_:=?#@]/.test(text) || /[\p{L}\p{N}][.-][\p{L}\p{N}]/u.test(text);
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
export function findIndicatorWords(text: string): string[] {
  return Array.from(text.matchAll(INDICATOR_RE), (m) => m[0]);
}

function isJsxAttributeTechnical(name: ts.JsxAttributeName): boolean {
  const attr = ts.isIdentifier(name) ? name.text : `${name.namespace.text}:${name.name.text}`;
  return TECHNICAL_JSX_ATTRIBUTES.has(attr) || attr.startsWith("data-");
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
    return node.text;
  }
  if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
    const template = node.parent.kind === ts.SyntaxKind.TemplateExpression ? node.parent : node.parent.parent;
    if (template && ts.isTaggedTemplateExpression(template.parent)) return null;
    // Części szablonu bez spacji (`raport-uslug-${od}.csv`) to nazwy plików, ścieżki i klucze.
    if (isIdentifierLike(node.text)) return null;
    return node.text;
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

/** Trafienia słów-wskaźników w źródle jednego pliku. */
export function scanSource(source: string, fileName: string): DiacriticsHit[] {
  return collectUserTexts(source, fileName).flatMap(({ line, text }) =>
    findIndicatorWords(text).map((word) => ({ line, word })),
  );
}
