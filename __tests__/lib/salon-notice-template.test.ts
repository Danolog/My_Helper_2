import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildSalonNotice,
  CURRENT_SALON_NOTICE_TEMPLATE,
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
    expect(hash).toBe("3b9075c837b6c41a095025cde3eed69f94ce6a1b20314b288967d7feb3762661");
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
    ["za długa nazwa", { legalName: "a".repeat(301) }],
  ] as const)("brak: %s → null", (_label, over) => {
    expect(buildSalonNotice(V1, data(over as Partial<SalonNoticeData>), ALL)).toBeNull();
  });

  it("MyHelper nigdy jako sprzedawca ani kontakt", () => {
    expect(buildSalonNotice(V1, data({ legalName: "MyHelper" }), NONE)).toBeNull();
    expect(buildSalonNotice(V1, data({ legalName: "AMD Dariusz Gradzik" }), NONE)).toBeNull();
    for (const domain of OPERATOR_EMAIL_DOMAINS) {
      expect(buildSalonNotice(V1, data({ email: `osoba@${domain}` }), NONE)).toBeNull();
      expect(buildSalonNotice(V1, data({ email: `osoba@app.${domain}` }), NONE)).toBeNull();
    }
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

  it("wszystkie zmienne podstawione", () => {
    expect(allText(build({}, ALL))).not.toContain("{");
    expect(allText(build({}, NONE))).not.toContain("}");
  });
});

describe("sekcje warunkowe", () => {
  const combos: SalonNoticeModules[] = [];
  for (const freeSlots of [false, true])
    for (const vouchers of [false, true])
      for (const visitPhotos of [false, true]) combos.push({ freeSlots, vouchers, visitPhotos });

  it.each(combos)("moduły %o", (modules) => {
    const text = allText(build({}, modules));
    expect(text.includes("Wiadomości o wolnych terminach")).toBe(modules.freeSlots);
    expect(text.includes("Sprzedaż i realizacja bonu")).toBe(modules.vouchers);
    expect(text.includes("Jeśli ktoś kupił dla Ciebie bon")).toBe(modules.vouchers);
    expect(text.includes("Bony: do wykorzystania")).toBe(modules.vouchers);
    expect(text.includes("ani nie zamówisz bonu")).toBe(modules.vouchers);
    expect(text.includes("Pokazanie zdjęcia pracy")).toBe(modules.visitPhotos);
    expect(text.includes("Meta Platforms Ireland Limited")).toBe(modules.visitPhotos);
    expect(text.includes("Meta może przekazywać")).toBe(modules.visitPhotos);
    expect(text.includes("Zdjęcia z wizyty:")).toBe(modules.visitPhotos);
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
    const notice = build({ legalName: "Firma\n\n## 9. Fałszywa sekcja" + ls + "X" + nul + "Y", phone: "\n" });
    const admin = firstText(notice, 0);
    expect(admin).toContain("Firma ## 9. Fałszywa sekcja X Y,");
    expect(admin).not.toContain("\n");
    expect(admin).not.toContain("tel.");
    expect(notice.sections).toHaveLength(8);
  });

  it("dane tylko w polach salonu, nie we wzorze", () => {
    build({ salonName: "Salon A" });
    expect(JSON.stringify(SALON_NOTICE_V1)).not.toContain("Salon A");
  });
});
