import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PUBLIC_LINK_UNAVAILABLE_MESSAGE,
  getPublicAppOrigin,
  resolvePublicAppOrigin,
  usePublicAppOrigin,
} from "@/lib/public-app-origin";

/**
 * Jedno źródło adresu publicznego dla linku i kodu QR (PR-8c): zmienna
 * NEXT_PUBLIC_APP_URL, nigdy adres strony, na której jest panel.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("resolvePublicAppOrigin", () => {
  it.each([
    ["brak zmiennej", undefined, "app.example.com", null],
    ["pusty tekst", "", "app.example.com", null],
    ["same spacje", "   ", "app.example.com", null],
    ["nie adres", "not-a-url", "app.example.com", null],
    ["inny protokół", "ftp://app.example.com", "app.example.com", null],
    ["javascript:", "javascript:alert(1)", "app.example.com", null],
    ["https z ukośnikiem", "https://app.example.com/", "app.example.com", "https://app.example.com"],
    ["https ze ścieżką — ścieżka pominięta", "https://app.example.com/sciezka/dalej?x=1#y", "app.example.com", "https://app.example.com"],
    ["https z portem", "https://app.example.com:8443", "app.example.com", "https://app.example.com:8443"],
    ["http poza localhost", "http://app.example.com", "app.example.com", null],
    ["localhost przy stronie na localhost", "http://localhost:3000", "localhost", "http://localhost:3000"],
    ["localhost przy stronie na 127.0.0.1", "http://localhost:3000", "127.0.0.1", "http://localhost:3000"],
    ["localhost przy stronie nielokalnej", "http://localhost:3000", "app.example.com", null],
    ["localhost na serwerze (brak strony)", "http://localhost:3000", null, null],
    ["https://localhost przy stronie nielokalnej", "https://localhost", "app.example.com", null],
    ["127.0.0.1 przy stronie na 127.0.0.1", "http://127.0.0.1:8080", "127.0.0.1", "http://127.0.0.1:8080"],
    ["127.0.0.1 przy stronie nielokalnej", "http://127.0.0.1:8080", "app.example.com", null],
    ["adres prod na podglądzie z inną domeną", "https://app.example.com", "podglad.example.com", "https://app.example.com"],
    ["https na serwerze (brak strony)", "https://app.example.com", null, "https://app.example.com"],
  ] as const)("%s", (_name, raw, pageHostname, expected) => {
    expect(resolvePublicAppOrigin(raw, pageHostname)).toBe(expected);
  });

  it("wynik nie kończy się ukośnikiem i nie ma ścieżki", () => {
    const origin = resolvePublicAppOrigin("https://app.example.com/a/b/", "app.example.com");
    expect(origin).toBe("https://app.example.com");
    expect(origin).not.toMatch(/\/$/);
  });
});

describe("getPublicAppOrigin", () => {
  it("czyta NEXT_PUBLIC_APP_URL, a nie adres strony", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com/");
    expect(getPublicAppOrigin()).toBe("https://app.example.com");
    expect(getPublicAppOrigin()).not.toBe(window.location.origin);
  });

  it("pusta zmienna → null (bez domyślnego localhost)", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    expect(getPublicAppOrigin()).toBeNull();
  });

  it("localhost działa, gdy strona testowa też jest na localhost", () => {
    expect(window.location.hostname).toBe("localhost");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://localhost:3000");
    expect(getPublicAppOrigin()).toBe("http://localhost:3000");
  });

  it("http poza localhost → null", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "http://app.example.com");
    expect(getPublicAppOrigin()).toBeNull();
  });
});

describe("usePublicAppOrigin", () => {
  it("w przeglądarce zwraca adres ze zmiennej", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.com");
    const { result } = renderHook(() => usePublicAppOrigin());
    expect(result.current).toBe("https://app.example.com");
  });

  it("brak adresu → null", () => {
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
    const { result } = renderHook(() => usePublicAppOrigin());
    expect(result.current).toBeNull();
  });
});

describe("PUBLIC_LINK_UNAVAILABLE_MESSAGE", () => {
  it("nie zawiera adresu ani localhost", () => {
    expect(PUBLIC_LINK_UNAVAILABLE_MESSAGE).not.toMatch(/https?:\/\//);
    expect(PUBLIC_LINK_UNAVAILABLE_MESSAGE).not.toContain("localhost");
  });
});
