// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

/**
 * Service worker a link „Twoja wizyta” (`/w/<token>`, warunek Ryana B2):
 * - reguła nawigacji (NetworkFirst, pamięć `pages-*`) nie obejmuje `/w/`,
 *   więc strona z terminem, salonem i tokenem nie zostaje w Cache Storage;
 * - ekran offline (`setCatchHandler`, odczyt `pages-*`) nie dotyczy `/w/`;
 * - CACHE_VERSION podbita (v5), żeby aktywacja usunęła wpisy zapisane przez v4.
 *
 * Plik sw.js uruchamiany w atrapie środowiska workera: przechwycone
 * `registerRoute` i `setCatchHandler`, bez prawdziwego Workboxa.
 */

const SW_SOURCE = readFileSync(join(process.cwd(), "public", "sw.js"), "utf8");
const TOKEN = "AbCdEfGhIjKlMnOpQr_-12";
const ORIGIN = "https://app.example.pl";

type Matcher = (ctx: { request: { mode?: string; method?: string; destination?: string }; url: URL }) => boolean;
type Route = { match: Matcher; handler: { opts?: { cacheName?: string } } };

function loadSw() {
  const routes: Route[] = [];
  let catchHandler: ((ctx: { request: { destination: string; url: string } }) => Promise<unknown>) | null = null;
  class Strategy {
    constructor(public opts: { cacheName?: string }) {}
  }
  class Plugin {}
  const workbox = {
    setConfig: () => {},
    routing: {
      registerRoute: (match: Matcher, handler: Route["handler"]) => routes.push({ match, handler }),
      setCatchHandler: (fn: typeof catchHandler) => {
        catchHandler = fn;
      },
    },
    strategies: { CacheFirst: Strategy, NetworkFirst: Strategy, StaleWhileRevalidate: Strategy },
    expiration: { ExpirationPlugin: Plugin },
    cacheableResponse: { CacheableResponsePlugin: Plugin },
  };
  const offline = { offline: true };
  const cache = { match: vi.fn(async () => offline), add: vi.fn() };
  const caches = { open: vi.fn(async () => cache), keys: vi.fn(async () => []), delete: vi.fn() };
  const self = { addEventListener: () => {}, location: { origin: ORIGIN } };
  // Plik z repozytorium (public/sw.js) w osobnym kontekście VM z atrapą globali workera.
  runInNewContext(SW_SOURCE, { self, importScripts: () => {}, workbox, caches, console: { log: () => {} }, URL, Response });
  const pages = routes.find((r) => r.handler.opts?.cacheName?.startsWith("pages-"));
  return { routes, pages, catchHandler: catchHandler!, caches, cache, offline };
}

const nav = (path: string) => ({ request: { mode: "navigate", method: "GET", destination: "document" }, url: new URL(path, ORIGIN) });

describe("sw.js — link „Twoja wizyta” poza pamięcią podręczną", () => {
  it("CACHE_VERSION podbita do v5 (aktywacja usuwa pages-v4 z zapisanymi stronami /w/)", () => {
    expect(SW_SOURCE).toMatch(/const CACHE_VERSION = "v5";/);
  });

  it("reguła stron (pages-*) obejmuje zwykłe nawigacje, ale nie /w/<token>", () => {
    const { pages } = loadSw();
    expect(pages).toBeDefined();
    expect(pages!.handler.opts!.cacheName).toBe("pages-v5");
    expect(pages!.match(nav("/dashboard"))).toBe(true);
    expect(pages!.match(nav("/s/salon-ewa"))).toBe(true);
    expect(pages!.match(nav(`/w/${TOKEN}`))).toBe(false);
    expect(pages!.match(nav(`/w/${TOKEN}/`))).toBe(false);
    expect(pages!.match(nav(`/w/${TOKEN}?_rsc=1`))).toBe(false);
    expect(pages!.match(nav("/w"))).toBe(false);
  });

  it("żadna reguła nie łapie nawigacji /w/<token> (strona zawsze z sieci)", () => {
    const { routes } = loadSw();
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) expect(route.match(nav(`/w/${TOKEN}`))).toBe(false);
  });

  it("ekran offline: zwykła strona → /offline z pages-*, /w/<token> → błąd bez odczytu pamięci", async () => {
    const { catchHandler, caches, offline } = loadSw();
    expect(await catchHandler({ request: { destination: "document", url: `${ORIGIN}/dashboard` } })).toBe(offline);
    expect(caches.open).toHaveBeenCalledWith("pages-v5");

    caches.open.mockClear();
    const res = (await catchHandler({ request: { destination: "document", url: `${ORIGIN}/w/${TOKEN}` } })) as Response;
    expect(res.type).toBe("error");
    expect(caches.open).not.toHaveBeenCalled();
  });
});
