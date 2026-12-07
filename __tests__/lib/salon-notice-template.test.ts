import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildSalonNotice,
  checkSalonNoticeData,
  CURRENT_SALON_NOTICE_TEMPLATE,
  isValidSalonLegalName,
  getSalonNoticeTemplate,
  SALON_NOTICE_TEMPLATES,
  type SalonNotice,
  type SalonNoticeData,
  type SalonNoticeModules,
  OPERATOR_EMAIL_DOMAINS,
} from "@/lib/legal/salon-notice";
import { SALON_NOTICE_V1 } from "@/lib/legal/salon-notice/v1";

const V1 = "klauzula-salonu.v1";
const NONE: SalonNoticeModules = { freeSlots: false, vouchers: false, visitPhotos: false };
const ALL: SalonNoticeModules = { freeSlots: true, vouchers: true, visitPhotos: true };

function data(over: Partial<SalonNoticeData> = {}): SalonNoticeData {
  return {
    legalName: "Anna Kowalska Studio Urody Anna Kowalska",
    salonName: "Studio Ania",
    email: "kontakt@studio-ania.example",
    address: "ul. Lipowa 1, 70-001 Szczecin",
    nip: "1234567890",
    phone: "+48 600 000 000",
    acceptedAt: new Date("2026-12-07T10:00:00Z"),
    ...over,
  };
}

function allText(notice: SalonNotice): string {
  const parts: string[] = [notice.title, ...notice.intro, ...notice.footer];
  for (const s of notice.sections) {
    parts.push(s.heading);
    for (const b of s.blocks) {
      if (b.kind === "paragraph") parts.push(b.text);
      else if (b.kind === "list") parts.push(...b.items);
      else parts.push(...b.columns, ...b.rows.flat());
    }
  }
  return parts.join("\n");
}

function firstBlock(notice: SalonNotice, index: number) {
  const block = notice.sections[index]?.blocks[0];
  if (!block) throw new Error("expected block");
  return block;
}

function firstText(notice: SalonNotice, index: number): string {
  const block = firstBlock(notice, index);
  if (block.kind !== "paragraph") throw new Error("expected paragraph");
  return block.text;
}

function build(over: Partial<SalonNoticeData> = {}, modules = NONE): SalonNotice {
  const notice = buildSalonNotice(V1, data(over), modules);
  if (!notice) throw new Error("expected notice");
  return notice;
}

describe("rejestr wersji", () => {
  it("bieżąca wersja jest w rejestrze", () => {
    expect(CURRENT_SALON_NOTICE_TEMPLATE).toBe(V1);
    expect(getSalonNoticeTemplate(V1)).toBe(SALON_NOTICE_TEMPLATES[V1]);
  });

  it("nieznana wersja albo klucz z prototypu daje null", () => {
    for (const id of ["klauzula-salonu.v2", "", "__proto__", "toString", "constructor"]) {
      expect(getSalonNoticeTemplate(id)).toBeNull();
      expect(buildSalonNotice(id, data(), ALL)).toBeNull();
    }
    expect(getSalonNoticeTemplate(undefined)).toBeNull();
  });

  it("wzór v1 jest zamrożony", () => {
    expect(Object.isFrozen(SALON_NOTICE_V1)).toBe(true);
    expect(Object.isFrozen(SALON_NOTICE_V1.sections[0]?.blocks)).toBe(true);
    expect(() => {
      (SALON_NOTICE_V1 as { title: string }).title = "x";
    }).toThrow();
  });

  it("treść v1 się nie zmienia (nowa treść = nowa wersja pliku)", () => {
    const hash = createHash("sha256").update(JSON.stringify(SALON_NOTICE_V1)).digest("hex");
    expect(hash).toBe("ab375f43f84c3d10cb7eb7f90b32a8ebaa4a3d24eeb5b834cdfc006b9a2273bf");
  });
});

describe("dane wymagane", () => {
  it.each([
    ["legalName", { legalName: "" }],
    ["legalName spacje", { legalName: "   " }],
    ["legalName null", { legalName: null }],
    ["salonName", { salonName: undefined }],
    ["email", { email: "" }],
    ["email bez @", { email: "kontakt" }],
    ["email ze spacją", { email: "a b@c.pl" }],
    ["acceptedAt", { acceptedAt: null }],
    ["acceptedAt zła data", { acceptedAt: new Date("x") }],
    ["za długa nazwa", { legalName: "a".repeat(201) }],
    ["za krótka nazwa", { legalName: " ab " }],
    ["nazwa bez litery", { legalName: "123 456" }],
    ["nazwa w dwóch liniach", { legalName: "Firma\nDruga linia" }],
    ["za długa nazwa salonu", { salonName: "a".repeat(301) }],
  ] as const)("brak: %s → null", (_label, over) => {
    expect(buildSalonNotice(V1, data(over as Partial<SalonNoticeData>), ALL)).toBeNull();
  });

  const nbsp = String.fromCharCode(0xa0);
  const operatorNames = [
    "MyHelper",
    "MyHelper.",
    " my-helper ",
    "ＭｙＨｅｌｐｅｒ",
    "AMD Dariusz Gradzik",
    `AMD ${nbsp} Dariusz${nbsp}Gradzik`,
    "AMD Dariusz Gradzik MyHelper",
    "AMD Dariusz Gradzik, MyHelper",
    "nordsignal",
  ];

  it.each(operatorNames)("MyHelper nigdy jako sprzedawca ani salon: %s", (name) => {
    expect(buildSalonNotice(V1, data({ legalName: name }), NONE)).toBeNull();
    expect(buildSalonNotice(V1, data({ salonName: name }), NONE)).toBeNull();
    expect(checkSalonNoticeData(data({ legalName: name })).missing).toEqual(["legalName", "operator"]);
    expect(checkSalonNoticeData(data({ salonName: name })).missing).toEqual(["salonName", "operator"]);
  });

  it("MyHelper nigdy jako kontakt e-mail", () => {
    for (const domain of OPERATOR_EMAIL_DOMAINS) {
      for (const email of [
        `osoba@${domain}`,
        `osoba@app.${domain}`,
        `osoba@${domain}.`,
        `osoba@${domain.toUpperCase()}`,
      ]) {
        expect(buildSalonNotice(V1, data({ email }), NONE)).toBeNull();
        expect(checkSalonNoticeData(data({ email })).missing).toEqual(["email", "operator"]);
      }
    }
  });

  it("słowo helper w nazwie salonu nie jest daną operatora", () => {
    const notice = build({ salonName: "Hair Helper Studio", legalName: "Anna Helper" });
    expect(notice.title).toBe("Jak Hair Helper Studio przetwarza Twoje dane");
  });

  it("kropka na końcu domeny e-maila salonu znika", () => {
    const notice = build({ email: "kontakt@studio-ania.example." });
    expect(allText(notice)).toContain("Kontakt w sprawie danych: kontakt@studio-ania.example, ");
  });

  it("bez adresu, NIP i telefonu publikuje się bez tych fragmentów", () => {
    const notice = build({ address: null, nip: "", phone: undefined });
    const admin = firstBlock(notice, 0);
    expect(admin).toEqual({
      kind: "paragraph",
      text:
        "Administratorem Twoich danych jest Anna Kowalska Studio Urody Anna Kowalska (salon Studio Ania). " +
        "Kontakt w sprawie danych: kontakt@studio-ania.example. Salon nie wyznaczył inspektora ochrony danych.",
    });
    expect(allText(notice)).not.toContain("NIP");
    expect(allText(notice)).not.toContain("tel.");
  });

  it("pełne dane administratora", () => {
    const admin = firstBlock(build(), 0);
    expect(admin).toEqual({
      kind: "paragraph",
      text:
        "Administratorem Twoich danych jest Anna Kowalska Studio Urody Anna Kowalska, ul. Lipowa 1, 70-001 Szczecin, " +
        "NIP 1234567890 (salon Studio Ania). Kontakt w sprawie danych: kontakt@studio-ania.example, tel. +48 600 000 000. " +
        "Salon nie wyznaczył inspektora ochrony danych.",
    });
  });
});

describe("checkSalonNoticeData", () => {
  it("komplet danych: ok, bez braków (data akceptacji niewymagana)", () => {
    expect(checkSalonNoticeData({ legalName: "Anna Kowalska", salonName: "Studio Ania", email: "a@b.example" })).toEqual({
      ok: true,
      missing: [],
    });
  });

  it.each([
    [{ legalName: null }, ["legalName"]],
    [{ legalName: "ab" }, ["legalName"]],
    [{ legalName: "12345" }, ["legalName"]],
    [{ salonName: "  " }, ["salonName"]],
    [{ email: "kontakt" }, ["email"]],
    [{ email: undefined }, ["email"]],
    [{ legalName: "", salonName: "", email: "" }, ["legalName", "salonName", "email"]],
  ] as const)("braki %o → %o", (over, missing) => {
    const result = checkSalonNoticeData(data(over as Partial<SalonNoticeData>));
    expect(result).toEqual({ ok: false, missing: [...missing] });
  });

  it("buildSalonNotice daje null dokładnie wtedy, gdy są braki", () => {
    for (const over of [{}, { legalName: "ab" }, { salonName: "MyHelper" }, { email: "x" }] as Partial<SalonNoticeData>[]) {
      const ok = checkSalonNoticeData(data(over)).ok;
      expect(buildSalonNotice(V1, data(over), NONE) !== null).toBe(ok);
    }
  });
});

describe("isValidSalonLegalName (decyzja CRCO)", () => {
  it.each([
    ["abc", true],
    ["  abc  ", true],
    ["a".repeat(200), true],
    ["Studio 1 sp. z o.o.", true],
    ["Łucja Żak", true],
    ["ab", false],
    ["a".repeat(201), false],
    ["123", false],
    ["--- ...", false],
    ["Firma\nX", false],
    ["Firma\tX", false],
    [`Firma${String.fromCharCode(0x202e)}X`, false],
    [`Firma${String.fromCharCode(0x200b)}X`, false],
    [null, false],
    [42, false],
  ] as const)("%o → %s", (value, expected) => {
    expect(isValidSalonLegalName(value)).toBe(expected);
  });
});

describe("treść stała", () => {
  it("tytuł, zakres, wersja i stopka", () => {
    const notice = build();
    expect(notice.templateId).toBe(V1);
    expect(notice.title).toBe("Jak Studio Ania przetwarza Twoje dane");
    expect(notice.intro).toEqual([
      "Ta informacja dotyczy danych, które salon przetwarza w systemie rezerwacji MyHelper.",
      "Wersja: 07.12.2026 (wzór klauzula-salonu.v1)",
    ]);
    expect(notice.footer).toEqual([
      "Administratorem danych jest salon wskazany w pkt 1. MyHelper udostępnia tę stronę na polecenie salonu.",
    ]);
    expect(notice.sections.map((s) => s.heading)).toEqual([
      "1. Administrator",
      "2. Cele i podstawy przetwarzania",
      "3. Odbiorcy",
      "4. Przekazywanie danych poza Europejski Obszar Gospodarczy",
      "5. Jak długo przechowujemy dane",
      "6. Twoje prawa",
      "7. Czy musisz podać dane",
      "8. Decyzje automatyczne",
    ]);
  });

  it("data wersji w strefie Warszawy", () => {
    const notice = build({ acceptedAt: new Date("2026-12-31T23:30:00Z") });
    expect(notice.intro[1]).toBe("Wersja: 01.01.2027 (wzór klauzula-salonu.v1)");
  });

  it("transfer poza EOG zawsze z nazwą Resend i DPF, także bez modułów", () => {
    const text = allText(build({}, NONE));
    expect(text).toContain("Resend (Plus Five Five, Inc., USA)");
    expect(text).toContain("2023/1795 (EU-U.S. Data Privacy Framework)");
    expect(text).toContain("Informacje o zdrowiu potrzebne do zabiegu");
    expect(text).toContain("ul. Stawki 2, 00-193 Warszawa");
    expect(text).toContain("Napisz do nas: kontakt@studio-ania.example.");
  });

  it.each([NONE, ALL])("MyHelper nigdy nie jest administratorem", (modules) => {
    const text = allText(build({}, modules)).toLowerCase();
    expect(text).not.toContain("administratorem jest myhelper");
    expect(text).not.toContain("administratorem danych jest myhelper");
    for (const sentence of text.split(".")) {
      if (sentence.includes("administrator")) {
        expect(sentence).not.toContain("myhelper");
      }
    }
  });

  it("formy neutralne płciowo", () => {
    const text = allText(build({}, ALL));
    for (const word of ["zmieniłeś", "zmieniłaś", "podałeś", "podałaś", "byłeś", "byłaś", "Pan ", "Pani ", "klientka", "klientki"]) {
      expect(text).not.toContain(word);
    }
  });

  it("tekst IOD należy do wersji v1", () => {
    expect(SALON_NOTICE_V1.constants.IOD).toBe("Salon nie wyznaczył inspektora ochrony danych.");
    expect(firstText(build(), 0)).toContain("Salon nie wyznaczył inspektora ochrony danych.");
  });

  it.each([
    ["NONE", NONE, "79cf9ae20b2d4cc94d372054da710fed4dc3a8d9ff68b25d9375316d4b1d306b"],
    ["ALL", ALL, "f5e46a63c0637caa57f7a95f8361e37d46eb02e06b59eb9e3fbf802afb9dd647"],
  ] as const)("wynik renderu v1 (%s) się nie zmienia", (_label, modules, expected) => {
    const hash = createHash("sha256").update(JSON.stringify(build({}, modules))).digest("hex");
    expect(hash).toBe(expected);
  });
});

describe("sekcje warunkowe", () => {
  const combos: SalonNoticeModules[] = [];
  for (const freeSlots of [false, true])
    for (const vouchers of [false, true])
      for (const visitPhotos of [false, true]) combos.push({ freeSlots, vouchers, visitPhotos });

  it.each(combos)("moduły %o", (modules) => {
    const text = allText(build({}, modules));
    expect(text).not.toContain("{");
    expect(text).not.toContain("}");
    expect(text.includes("Wiadomości o wolnych terminach")).toBe(modules.freeSlots);
    expect(text.includes("Sprzedaż i realizacja bonu")).toBe(modules.vouchers);
    expect(text.includes("Jeśli ktoś kupił dla Ciebie bon")).toBe(modules.vouchers);
    expect(text.includes("Bony: 5 lat od końca roku")).toBe(modules.vouchers);
    expect(text.includes("ani nie zamówisz bonu")).toBe(modules.vouchers);
    expect(text.includes("Pokazanie zdjęcia pracy")).toBe(modules.visitPhotos);
    expect(text.includes("Meta Platforms Ireland Limited")).toBe(modules.visitPhotos);
    expect(text.includes("Meta może przekazywać")).toBe(modules.visitPhotos);
    expect(text.includes("Zdjęcia z wizyty: 30 dni od dodania")).toBe(modules.visitPhotos);
    expect(text.includes("Zdjęcie pracy z wizyty, zanim zdecydujesz o zgodzie (do 30 dni)")).toBe(modules.visitPhotos);
    expect(text.includes("Osoby odwiedzające stronę salonu")).toBe(modules.visitPhotos);
    expect(text).toContain("Lista oczekujących: do usunięcia wpisu przez Ciebie albo salon, najpóźniej razem z kartoteką.");
    expect(text).toContain("Historia SMS-ów: 12 miesięcy od wysłania.");
    expect(text).not.toContain("e-maili: 12 miesięcy");
    expect(text).toContain("prawnie uzasadniony interes: zbieranie i pokazywanie opinii o usługach");
    expect(text).not.toContain("Lista oczekujących, opinie");
    expect(text).toContain("Resend");
  });

  it("zdanie o obowiązku podania danych bez bonów", () => {
    const s7 = firstBlock(build({}, NONE), 6);
    expect(s7).toEqual({
      kind: "paragraph",
      text: "Do rezerwacji potrzebujemy imienia i nazwiska oraz numeru telefonu. Bez nich nie zarezerwujesz wizyty. Zgody są dobrowolne.",
    });
  });

  it("transfer bez zdjęć", () => {
    const s4 = firstBlock(build({}, NONE), 3);
    expect(s4).toEqual({
      kind: "paragraph",
      text:
        "E-maile wysyła Resend (Plus Five Five, Inc., USA) na podstawie decyzji Komisji (UE) 2023/1795 " +
        "(EU-U.S. Data Privacy Framework). Pozostałe dane są przetwarzane w EOG.",
    });
  });

  it("moduł inny niż true (np. z JSON) traktowany jako wyłączony", () => {
    const modules = { freeSlots: "true", vouchers: 1, visitPhotos: null } as unknown as SalonNoticeModules;
    const text = allText(build({}, modules));
    expect(text).not.toContain("wolnych terminach");
    expect(text).not.toContain("bon");
    expect(text).not.toContain("Meta");
  });
});

describe("dane salonu jako czysty tekst", () => {
  it("znaczniki zostają dosłownie, bez pola HTML", () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(1)>';
    const notice = build({ salonName: evil, legalName: "Firma <b>X</b>" });
    expect(notice.title).toBe(`Jak ${evil} przetwarza Twoje dane`);
    expect(JSON.stringify(notice)).not.toMatch(/"html"/i);
    expect(allText(build())).not.toContain("<");
  });

  it("zmienna wpisana w dane nie jest podstawiana drugi raz", () => {
    const notice = build({ salonName: "{EMAIL}", legalName: "Firma {SPRZEDAWCA} {NIP}" });
    expect(notice.title).toBe("Jak {EMAIL} przetwarza Twoje dane");
    expect(allText(notice)).toContain("Administratorem Twoich danych jest Firma {SPRZEDAWCA} {NIP}, ");
  });

  it("łamanie wierszy i znaki sterujące nie tworzą nowego akapitu", () => {
    const ls = String.fromCharCode(0x2028);
    const nul = String.fromCharCode(0);
    const notice = build({ address: "ul. Lipowa 1\n\n## 9. Fałszywa sekcja" + ls + "X" + nul + "Y", phone: "\n" });
    const admin = firstText(notice, 0);
    expect(admin).toContain("ul. Lipowa 1 ## 9. Fałszywa sekcja X Y,");
    expect(admin).not.toContain("\n");
    expect(admin).not.toContain("tel.");
    expect(notice.sections).toHaveLength(8);
  });

  it("znaki bidi i zerowej szerokości są usuwane", () => {
    const c = (code: number) => String.fromCharCode(code);
    const salonName = `Studio${c(0x202e)} Ania${c(0x2066)}${c(0x2069)}${c(0x200b)}${c(0x200d)}${c(0xfeff)}`;
    const address = `ul.${c(0x202d)} Lipowa${c(0x200f)} 1${c(0x061c)}`;
    const notice = build({ salonName, address });
    expect(notice.title).toBe("Jak Studio Ania przetwarza Twoje dane");
    expect(firstText(notice, 0)).toContain(", ul. Lipowa 1, NIP");
    for (const code of [0x202e, 0x2066, 0x2069, 0x200b, 0x200d, 0xfeff, 0x202d, 0x200f, 0x061c]) {
      expect(JSON.stringify(notice)).not.toContain(c(code));
    }
  });

  it("nazwa z samych znaków niewidocznych to brak danej", () => {
    const invisible = String.fromCharCode(0x200b, 0x202e, 0x2066);
    expect(checkSalonNoticeData(data({ salonName: invisible })).missing).toEqual(["salonName"]);
  });

  it("dane tylko w polach salonu, nie we wzorze", () => {
    build({ salonName: "Salon A" });
    expect(JSON.stringify(SALON_NOTICE_V1)).not.toContain("Salon A");
  });
});
