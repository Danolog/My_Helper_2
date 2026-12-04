import { describe, expect, it } from "vitest";
import {
  HEALTH_TERM_STEMS,
  IMPORT_LIMITS,
  buildExistingClientKeys,
  contactlessNameKey,
  containsHealthTerm,
  emailDedupKey,
  foldForMatch,
  normalizeImportEmail,
  normalizeImportPhone,
  phoneDedupKey,
} from "@/lib/client-import/normalize";
import { normalizePolishPhoneNumber } from "@/lib/phone";

const BOM = "\u{feff}";
const NBSP = "\u{a0}";
const ZWSP = "\u{200b}";

describe("normalizeImportPhone", () => {
  it.each([
    ["600700800"],
    ["600 700 800"],
    ["600-700-800"],
    ["600.700.800"],
    ["(600) 700 800"],
    ["+48600700800"],
    ["+48 600-700-800"],
    ["+48 (600) 700 800"],
    ["0048600700800"],
    ["0048 600 700 800"],
    ["48600700800"],
    [`  600${NBSP}700${NBSP}800  `],
    [`${BOM}600700800`],
    ["600\u{2013}700\u{2013}800"],
  ])("polski %j → +48600700800", (raw) => {
    expect(normalizeImportPhone(raw)).toEqual({ e164: "+48600700800", foreign: false });
  });

  it.each([
    ["+49 151 1234567", "+491511234567"],
    ["0049 151 1234567", "+491511234567"],
    ["+380 67 123 4567", "+380671234567"],
    ["+1 (212) 555-0100", "+12125550100"],
    ["+4412345", "+4412345"],
  ])("zagraniczny %j → %s", (raw, e164) => {
    expect(normalizeImportPhone(raw)).toEqual({ e164, foreign: true });
  });

  it.each([
    [""],
    ["   "],
    ["12345"],
    ["60070080"],
    ["6007008001"],
    ["12345678901"],
    ["0600700800"],
    ["012345678"],
    ["+48 600 700 80"],
    ["+48 600 700 8000"],
    ["0048 60070080"],
    ["+123456"],
    ["+1234567890123456"],
    ["+0123456789"],
    ["tel. 600700800"],
    ["600700800, 500600700"],
    ["600700800 wew. 12"],
    ["brak"],
    ["+"],
    ["00"],
  ])("odrzuca %j", (raw) => {
    expect(normalizeImportPhone(raw)).toBeNull();
  });

  it("null i undefined → null", () => {
    expect(normalizeImportPhone(null)).toBeNull();
    expect(normalizeImportPhone(undefined)).toBeNull();
  });

  it("normalizePolishPhoneNumber bez zmian (0048 i 48 nadal odrzucane)", () => {
    expect(normalizePolishPhoneNumber("600 700 800")).toBe("+48600700800");
    expect(normalizePolishPhoneNumber("0048600700800")).toBeNull();
    expect(normalizePolishPhoneNumber("48600700800")).toBeNull();
  });
});

describe("normalizeImportEmail", () => {
  it("przycina i zmienia na małe litery", () => {
    expect(normalizeImportEmail("  Anna.Kowalska@Example.PL ")).toBe("anna.kowalska@example.pl");
    expect(normalizeImportEmail(`${BOM}ania@example.com`)).toBe("ania@example.com");
    expect(normalizeImportEmail(`ania@exa${ZWSP}mple.com`)).toBe("ania@example.com");
  });

  it.each([[""], ["   "], ["ania"], ["ania@"], ["@example.pl"], ["ania kowalska@example.pl"], ["ania@example"]])(
    "błędny %j → null",
    (raw) => {
      expect(normalizeImportEmail(raw)).toBeNull();
    }
  );

  it("za długi → null", () => {
    const local = "a".repeat(64);
    const long = `${local}@${"b".repeat(IMPORT_LIMITS.emailMaxLength)}.pl`;
    expect(normalizeImportEmail(long)).toBeNull();
  });

  it("null i undefined → null", () => {
    expect(normalizeImportEmail(null)).toBeNull();
    expect(normalizeImportEmail(undefined)).toBeNull();
  });
});

describe("klucze duplikatów", () => {
  it("emailDedupKey nie sprawdza formatu", () => {
    expect(emailDedupKey(" Stary@Adres ")).toBe("stary@adres");
    expect(emailDedupKey("  ")).toBeNull();
    expect(emailDedupKey(null)).toBeNull();
  });

  it("phoneDedupKey sprowadza zapis kartoteki do E.164", () => {
    expect(phoneDedupKey("600 700 800")).toBe("+48600700800");
    expect(phoneDedupKey("+48600700800")).toBe("+48600700800");
    expect(phoneDedupKey("abc")).toBeNull();
  });

  it("buildExistingClientKeys pomija puste i nieczytelne", () => {
    const keys = buildExistingClientKeys([
      { phone: "600 700 800", email: "Ania@Example.pl" },
      { phone: null, email: null },
      { phone: "xx", email: "" },
      { phone: "+49 151 1234567" },
    ]);
    expect([...keys.phones].sort()).toEqual(["+48600700800", "+491511234567"]);
    expect([...keys.emails]).toEqual(["ania@example.pl"]);
  });
});

describe("foldForMatch", () => {
  it("usuwa polskie znaki, także ł, i zmienia na małe", () => {
    expect(foldForMatch("ŁUSZCZYCA, Ciąża, żółć, Źródło")).toBe("luszczyca, ciaza, zolc, zrodlo");
  });
});

describe("containsHealthTerm", () => {
  it.each([
    ["uczulona na lateks"],
    ["Alergia na hennę"],
    ["CIĄŻA 5 mies."],
    ["łuszczyca skóry głowy"],
    ["nadciśnienie"],
    ["bierze leki na tarczycę"],
    ["po operacji kolana"],
    ["Izotek do marca"],
    ["żylaki"],
    ["złamana ręka"],
    ["trądzik"],
    [`aler${ZWSP}gia`],
    ["ＡＬＥＲＧＩＡ"],
  ])("trafia %j", (text) => {
    expect(containsHealthTerm(text)).toBe(true);
  });

  it("zachowawczo: „Aleksandra” i „lekko” trafiają w rdzeń „lek”", () => {
    expect(containsHealthTerm("Aleksandra lubi kawę")).toBe(true);
    expect(containsHealthTerm("lekko falowane")).toBe(true);
  });

  it.each([["lubi krótkie paznokcie"], ["kolor 7.1, zawsze rano"], ["Basia, polecona przez Ewę"], [""]])(
    "nie trafia %j",
    (text) => {
      expect(containsHealthTerm(text)).toBe(false);
    }
  );

  it("null i undefined → false", () => {
    expect(containsHealthTerm(null)).toBe(false);
    expect(containsHealthTerm(undefined)).toBe(false);
  });

  it("rdzenie są już złożone (małe litery, bez polskich znaków)", () => {
    for (const stem of HEALTH_TERM_STEMS) expect(foldForMatch(stem)).toBe(stem);
    expect(HEALTH_TERM_STEMS).toHaveLength(35);
  });
});

describe("contactlessNameKey", () => {
  it("wielkość liter, polskie znaki i „ł” nie mają znaczenia", () => {
    expect(contactlessNameKey("Łucja", "Żółkiewska")).toBe("lucja zolkiewska");
    expect(contactlessNameKey("LUCJA", "zolkiewska")).toBe("lucja zolkiewska");
  });

  it("podwójne i twarde spacje, znaki niewidoczne, spacje na brzegach", () => {
    expect(contactlessNameKey(`  Anna${NBSP}Maria `, `Kowal${ZWSP}ska   `)).toBe("anna maria kowalska");
    expect(contactlessNameKey(`Anna ${ZWSP} `, "Nowak")).toBe("anna nowak");
  });

  it("puste nazwisko → samo imię; puste oba → null", () => {
    expect(contactlessNameKey("Anna", "")).toBe("anna");
    expect(contactlessNameKey("Anna", null)).toBe("anna");
    expect(contactlessNameKey(" ", undefined)).toBeNull();
    expect(contactlessNameKey(null, null)).toBeNull();
  });

  it("bez zamiany kolejności imienia i nazwiska", () => {
    expect(contactlessNameKey("Anna", "Nowak")).not.toBe(contactlessNameKey("Nowak", "Anna"));
  });
});
