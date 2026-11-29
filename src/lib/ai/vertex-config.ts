/**
 * Kontrola konfiguracji Vertex AI ze zmiennych środowiskowych: jedna reguła
 * dla `getChatModel()` (model.ts) i dla diagnostyki (/api/diagnostics), żeby
 * diagnostyka nie mówiła „skonfigurowane”, gdy model odmówi.
 *
 * Moduł celowo bez importów: diagnostyka nie może ładować SDK Vertex ani
 * ustawiać domyślnego dostawcy z model.ts.
 */

/**
 * Format identyfikatora projektu GCP: 6–30 znaków, małe litery, cyfry i łącznik,
 * na początku litera, bez łącznika na końcu. Projekt trafia do ścieżki adresu,
 * więc wartość spoza formatu (np. z `/` albo `?`) odrzucamy przed budową adresu.
 */
export const GCP_PROJECT_ID_PATTERN = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

/** Powód, dla którego konfiguracja Vertex AI nie nadaje się do użycia. */
export type VertexConfigProblem =
  | "key_file_credentials"
  | "missing_project"
  | "invalid_project";

export type VertexConfigResult =
  | { ok: true; project: string }
  | { ok: false; reason: VertexConfigProblem };

/**
 * Sprawdza konfigurację w stałej kolejności (pierwszy problem wygrywa):
 * 1. ustawiona zmienna z kluczem w pliku — ADC wybrałoby ją przed kontem usługi,
 * 2. brak albo pusty `GOOGLE_VERTEX_PROJECT` (workflow wdrożenia daje pusty
 *    napis, gdy zmienna repo jest pusta),
 * 3. projekt spoza formatu identyfikatora GCP.
 *
 * Wynik `ok: false` nie zawiera wartości zmiennych.
 */
export function checkVertexConfig(
  env: Record<string, string | undefined> = process.env,
): VertexConfigResult {
  // Biblioteka uwierzytelnienia Google czyta obie pisownie tej zmiennej.
  if (env.GOOGLE_APPLICATION_CREDENTIALS || env.google_application_credentials) {
    return { ok: false, reason: "key_file_credentials" };
  }

  const project = env.GOOGLE_VERTEX_PROJECT;
  if (!project) {
    return { ok: false, reason: "missing_project" };
  }
  if (!GCP_PROJECT_ID_PATTERN.test(project)) {
    return { ok: false, reason: "invalid_project" };
  }
  return { ok: true, project };
}
