/**
 * Źródło rejestracji w adresie (`src/lib/registration-params.ts`, spec
 * kreatora 7.1): biała lista parametrów, wzór wartości, doklejanie do ścieżki
 * względnej bez otwartego przekierowania, rodzaj źródła do `salon_created`.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  REGISTRATION_PARAM_KEYS,
  currentRegistrationParams,
  hasRegistrationParams,
  isSafeRelativePath,
  isValidRegistrationParam,
  pickRegistrationParams,
  registrationHref,
  registrationSourceKind,
  withRegistrationParams,
} from "@/lib/registration-params";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

describe("isValidRegistrationParam", () => {
  it.each(["a", "partner-anna", "utm_2026.zima", "A".repeat(64)])("przyjmuje %s", (value) => {
    expect(isValidRegistrationParam(value)).toBe(true);
  });

  it.each([
    ["pusty", ""],
    ["65 znaków", "A".repeat(65)],
    ["spacja", "a b"],
    ["polskie znaki", "żółw"],
    ["znaczniki", "<script>"],
    ["ukośnik", "a/b"],
    ["małpa (e-mail)", "a@b.pl"],
    ["liczba", 123],
    ["null", null],
  ])("odrzuca: %s", (_n, value) => {
    expect(isValidRegistrationParam(value)).toBe(false);
  });
});

describe("pickRegistrationParams", () => {
  it("tylko parametry z białej listy, po filtrze wzoru", () => {
    expect(
      pickRegistrationParams("?ref=partner&utm_source=fb&utm_medium=%3Cx%3E&utm_campaign=zima&code=K1&email=a%40b.pl&token=t")
    ).toEqual({ ref: "partner", utm_source: "fb", utm_campaign: "zima", code: "K1" });
  });

  it("URLSearchParams i obiekt searchParams strony (tablica → pierwsza wartość)", () => {
    expect(pickRegistrationParams(new URLSearchParams("ref=a&ref=b"))).toEqual({ ref: "a" });
    expect(pickRegistrationParams({ ref: ["a", "b"], code: "K1", other: "x" })).toEqual({ ref: "a", code: "K1" });
  });

  it("brak wejścia → pusty obiekt", () => {
    expect(pickRegistrationParams(null)).toEqual({});
    expect(pickRegistrationParams(undefined)).toEqual({});
    expect(pickRegistrationParams("")).toEqual({});
  });

  it("lista kluczy jest zamknięta (5 parametrów)", () => {
    expect(REGISTRATION_PARAM_KEYS).toEqual(["ref", "utm_source", "utm_medium", "utm_campaign", "code"]);
  });
});

describe("hasRegistrationParams", () => {
  it("pusty → false, z jednym kluczem → true", () => {
    expect(hasRegistrationParams({})).toBe(false);
    expect(hasRegistrationParams({ utm_medium: "cpc" })).toBe(true);
  });
});

describe("isSafeRelativePath", () => {
  it.each(["/dashboard", "/dashboard?x=1", "/register#top"])("bezpieczna: %s", (path) => {
    expect(isSafeRelativePath(path)).toBe(true);
  });

  it.each(["//evil.com", "https://evil.com/dashboard", "dashboard", "/\\evil.com", "javascript:alert(1)"])(
    "niebezpieczna: %s",
    (path) => {
      expect(isSafeRelativePath(path)).toBe(false);
    }
  );
});

describe("withRegistrationParams", () => {
  it("dokleja parametry w stałej kolejności", () => {
    expect(withRegistrationParams("/dashboard", { code: "K1", ref: "p" })).toBe("/dashboard?ref=p&code=K1");
  });

  it("zachowuje inne parametry i hash ścieżki; ten sam klucz nadpisany, nie zdublowany", () => {
    expect(withRegistrationParams("/dashboard/start?krok=gotowe&ref=stary#x", { ref: "nowy" })).toBe(
      "/dashboard/start?krok=gotowe&ref=nowy#x"
    );
  });

  it("bez parametrów → ścieżka bez zmian", () => {
    expect(withRegistrationParams("/dashboard", {})).toBe("/dashboard");
  });

  it("ścieżka niebezpieczna → bez zmian (nie staje się adresem obcego hosta)", () => {
    expect(withRegistrationParams("//evil.com", { ref: "p" })).toBe("//evil.com");
    expect(withRegistrationParams("https://evil.com", { ref: "p" })).toBe("https://evil.com");
  });

  it("wartość spoza wzoru przekazana bez filtra jest pomijana", () => {
    expect(withRegistrationParams("/dashboard", { ref: "<x>", code: "K1" })).toBe("/dashboard?code=K1");
  });

  it("wynik zawsze względny: zaczyna się od jednego ukośnika", () => {
    const out = withRegistrationParams("/register", { utm_source: "fb" });
    expect(out.startsWith("/")).toBe(true);
    expect(out.startsWith("//")).toBe(false);
  });
});

describe("registrationHref", () => {
  it("bez źródła w adresie: parametry domyślne strony", () => {
    expect(registrationHref("/register", "?x=1", { ref: "narzedzie-cennik" })).toBe("/register?ref=narzedzie-cennik");
  });

  it("źródło w adresie wygrywa w całości, bez mieszania z domyślnymi", () => {
    expect(registrationHref("/register", "?utm_source=fb", { ref: "narzedzie-cennik" })).toBe("/register?utm_source=fb");
    expect(registrationHref("/register", "?ref=partner&code=ABC", { ref: "narzedzie-cennik" })).toBe(
      "/register?ref=partner&code=ABC"
    );
  });

  it("wartości spoza wzoru odrzucone: zła w adresie nie blokuje domyślnych, zła domyślna nie trafia do adresu", () => {
    expect(registrationHref("/register", "?ref=%3Cscript%3E", { ref: "narzedzie-cennik" })).toBe(
      "/register?ref=narzedzie-cennik"
    );
    expect(registrationHref("/register", "", { ref: "zły ref" })).toBe("/register");
    expect(registrationHref("/register", "", null)).toBe("/register");
  });
});

describe("currentRegistrationParams", () => {
  it("czyta adres bieżącej strony", () => {
    window.history.replaceState(null, "", "/dla-salonow?utm_source=fb&x=1");
    expect(currentRegistrationParams()).toEqual({ utm_source: "fb" });
  });
});

describe("registrationSourceKind", () => {
  it.each([
    [null, "brak"],
    [{}, "brak"],
    [{ utm_source: "fb" }, "utm"],
    [{ ref: "p", utm_source: "fb" }, "ref"],
    [{ ref: "p", code: "K1" }, "code"],
  ] as const)("%j → %s", (source, kind) => {
    expect(registrationSourceKind(source)).toBe(kind);
  });

  it("ścieżka, która po normalizacji zaczyna się od // (inny host), nie jest bezpieczna i wraca bez zmian", () => {
    const params = { ref: "partner-1" };
    for (const path of ["/a/..//evil.example.com", "/./..//evil.example.com/x", "/a/b/../..//evil.example.com"]) {
      expect(isSafeRelativePath(path)).toBe(false);
      const out = withRegistrationParams(path, params);
      expect(out).toBe(path);
      expect(out.startsWith("//")).toBe(false);
    }
  });
});
