import * as fs from 'fs';
import * as path from 'path';
import { type FullConfig, request } from '@playwright/test';

/**
 * Sesje właścicieli z `scripts/seed-test.ts` zapisywane przed testami (logowanie
 * przez API). Specyfikacje biorą stąd ścieżkę pliku sesji, zamiast powtarzać napis.
 * - `owner.json`: salon testowy na planie Pro (pełny produkt; domyślna sesja
 *   projektów panelu w `playwright.config.ts`).
 * - `owner-basic.json`: salon na planie Basic z jedną osobą przyjmującą klientów
 *   (zakres Basic, zakup planu Basic, testy subskrypcji zakładające Basic).
 * Hasło jak w seedzie: wartość fikcyjna kont testowych lokalnej bazy i bazy CI.
 */
export const OWNER_STORAGE_STATE = 'tests/.auth/owner.json';
export const BASIC_OWNER_STORAGE_STATE = 'tests/.auth/owner-basic.json';

export type SeedOwnerSession = { email: string; password: string; file: string };

export const SEED_OWNER_SESSIONS: readonly SeedOwnerSession[] = [
  { email: 'owner@test.com', password: 'TestPassword123!', file: 'owner.json' },
  { email: 'owner-basic@test.com', password: 'TestPassword123!', file: 'owner-basic.json' },
];

// Hosty, na które globalSetup może wysłać logowanie konta testowego.
// Porównanie po sparsowanym hoście URL — nie podciągiem adresu.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * true tylko dla adresu, który parsuje się jako URL z hostem lokalnym.
 * Pusty, brakujący lub niesparsowalny adres = zdalny (fail-closed).
 */
export function isLocalBaseURL(baseURL: string | undefined): baseURL is string {
  if (!baseURL) return false;
  try {
    return LOCAL_HOSTS.has(new URL(baseURL).hostname);
  } catch {
    return false;
  }
}

/**
 * Global setup — creates an authenticated session via API call (no UI).
 * Saves cookies to storageState so dashboard/ai-tools tests skip login.
 *
 * Runs only against a local server. For any other target (e.g. the
 * post-deploy @production health checks) it sends no request and writes no
 * state file — those tests do not use a session.
 */
async function globalSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use?.baseURL;

  if (!isLocalBaseURL(baseURL)) {
    console.warn('[global-setup] Non-local target: owner sign-in skipped (no session state created)');
    return;
  }

  const authDir = path.join(__dirname, '.auth');
  if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });

  for (const session of SEED_OWNER_SESSIONS) {
    await signInOwner(baseURL, authDir, session);
  }
}

/** Logowanie jednego właściciela przez API (3 próby) i zapis jego sesji w `tests/.auth/<file>`. */
async function signInOwner(baseURL: string, authDir: string, session: SeedOwnerSession) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const apiContext = await request.newContext({ baseURL });

      const response = await apiContext.post('/api/auth/sign-in/email', {
        data: { email: session.email, password: session.password },
        headers: { 'Content-Type': 'application/json' },
      });

      if (!response.ok()) {
        const body = await response.text();
        throw new Error(`Sign-in API returned ${response.status()}: ${body}`);
      }

      // Extract set-cookie headers and build storageState
      const cookies: Array<{
        name: string;
        value: string;
        domain: string;
        path: string;
        httpOnly: boolean;
        secure: boolean;
        sameSite: 'Lax' | 'None' | 'Strict';
      }> = [];

      const setCookieHeaders = response.headersArray().filter(h => h.name.toLowerCase() === 'set-cookie');
      for (const header of setCookieHeaders) {
        const parts = header.value.split(';').map(p => p.trim());
        const nameValue = parts[0] ?? '';
        const eqIdx = nameValue.indexOf('=');
        const name = nameValue.substring(0, eqIdx);
        const value = nameValue.substring(eqIdx + 1);

        cookies.push({
          name,
          value,
          domain: 'localhost',
          path: '/',
          httpOnly: parts.some(p => p.toLowerCase() === 'httponly'),
          secure: parts.some(p => p.toLowerCase() === 'secure'),
          sameSite: 'Lax',
        });
      }

      const storageState = {
        cookies,
        origins: [],
      };

      const statePath = path.join(authDir, session.file);
      fs.writeFileSync(statePath, JSON.stringify(storageState, null, 2));

      console.log(`[global-setup] Owner session ${session.file} created via API (attempt ${attempt}, ${cookies.length} cookies)`);
      await apiContext.dispose();
      return;
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[global-setup] ${session.file}: attempt ${attempt} failed: ${msg}`);
      if (attempt === 3) {
        console.error(`[global-setup] ${session.file}: failed after 3 attempts`);
        throw error;
      }
      await new Promise(r => setTimeout(r, 3000 * attempt));
    }
  }
}

export default globalSetup;
