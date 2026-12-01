/**
 * Escapowanie wartości wstawianych do HTML składanego jako tekst
 * (potwierdzenie płatności, szablony e-maili).
 *
 * Zamienia pięć znaków, które mogą zamknąć tekst albo atrybut w cudzysłowie:
 * `&`, `<`, `>`, `"`, `'`. Wynik jest bezpieczny w treści elementu
 * i w wartości atrybutu ujętej w cudzysłów. Nie czyni bezpiecznym adresu
 * w `href`: schemat (np. `javascript:`) sprawdza `safeHttpUrl`.
 */
const HTML_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const HTML_SPECIAL_CHARS = /[&<>"']/g;

export function escapeHtml(value: string | number): string {
  return String(value).replace(HTML_SPECIAL_CHARS, (char) => HTML_ESCAPES[char] ?? char);
}

const ALLOWED_URL_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Zwraca adres bez zmian, gdy jest bezwzględnym adresem http(s); w każdym
 * innym przypadku (`javascript:`, `data:`, adres względny, śmieci) `null`.
 * Wynik nadal trzeba escapować przed wstawieniem do atrybutu.
 */
export function safeHttpUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return ALLOWED_URL_PROTOCOLS.has(parsed.protocol) ? url : null;
}
