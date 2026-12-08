// @vitest-environment node
/**
 * Proxy na stronie informacji salonu `/salons/<id>/klauzula` (`src/proxy.ts`).
 *
 * Ciasteczka CSRF (csrf-secret, csrf-token) uznane za niezbędne: art. 399 ust. 3 pkt 2 Pke; decyzja CRCO 08.12.2026 do #789.
 *
 * Strona przechodzi bez sesji (o 200/404 decyduje sama strona). Proxy stawia przy pierwszym
 * GET/HEAD dokładnie dwa ciasteczka CSRF: sesyjne (bez Max-Age i Expires), SameSite=Strict,
 * Path=/; csrf-secret z HttpOnly, csrf-token bez. Trzecie ciasteczko albo trwałe ciasteczko
 * czerwieni ten test: wtedy decyzja wraca do CRCO (wyjątek z Pke i wpis w polityce pkt 8).
 */
import { NextRequest } from "next/server";
import { describe, it, expect } from "vitest";
import { CSRF_SECRET_COOKIE, CSRF_TOKEN_COOKIE } from "@/lib/csrf";
import { DEMO_SALON_ID } from "@/lib/demo-salon";
import { proxy } from "@/proxy";

const ORIGIN = "http://localhost:3000";
const SALON = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PATHS = [
  ["poprawny uuid", `/salons/${SALON}/klauzula`],
  ["salon demo", `/salons/${DEMO_SALON_ID}/klauzula`],
  ["zły uuid", "/salons/nie-uuid/klauzula"],
] as const;

function request(path: string, method: string, cookie?: string) {
  return new NextRequest(`${ORIGIN}${path}`, { method, headers: cookie ? { cookie } : {} });
}

/** Nagłówki Set-Cookie jako mapa nazwa → atrybuty (małe litery, bez wartości). */
function setCookies(response: Response): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...attrs] = line.split(";").map((part) => part.trim());
    const name = pair!.slice(0, pair!.indexOf("="));
    out.set(name, attrs.map((a) => a.toLowerCase()));
  }
  return out;
}

const hasAttr = (attrs: string[], name: string) => attrs.some((a) => a === name || a.startsWith(name + "="));

describe("proxy: strona informacji salonu, ciasteczka", () => {
  describe.each(PATHS)("%s", (_label, path) => {
    it.each(["GET", "HEAD"])("%s bez ciasteczek → przepuszczone, CSP, dokładnie dwa ciasteczka CSRF sesyjne", async (method) => {
      const response = await proxy(request(path, method));

      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'self'");

      const cookies = setCookies(response);
      expect([...cookies.keys()].sort()).toEqual([CSRF_SECRET_COOKIE, CSRF_TOKEN_COOKIE].sort());
      for (const [, attrs] of cookies) {
        expect(attrs).toContain("samesite=strict");
        expect(attrs).toContain("path=/");
        expect(hasAttr(attrs, "max-age")).toBe(false);
        expect(hasAttr(attrs, "expires")).toBe(false);
      }
      expect(cookies.get(CSRF_SECRET_COOKIE)).toContain("httponly");
      expect(cookies.get(CSRF_TOKEN_COOKIE)).not.toContain("httponly");
    });

    it.each(["GET", "HEAD"])("%s z istniejącym csrf-secret → zero Set-Cookie", async (method) => {
      const response = await proxy(request(path, method, `${CSRF_SECRET_COOKIE}=istniejacy`));

      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.getSetCookie()).toEqual([]);
    });
  });
});
