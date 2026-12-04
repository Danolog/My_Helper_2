import { describe, expect, it } from "vitest";
import { detectColumns } from "@/lib/client-import/columns";
import { ImportReadError, READER_LIMITS } from "@/lib/client-import/readers";
import { parseVCardText, readVCardBytes } from "@/lib/client-import/readers/vcard";

const crlf = (lines: string[]) => lines.join("\r\n") + "\r\n";

// Android (2.1): QUOTED-PRINTABLE z CHARSET, miękkie łamanie „=”, TEL;CELL,
// NOTE w QP z pułapką „TEL:” w kontynuacji, PHOTO base64 z liniami kontynuacji.
const ANDROID = crlf([
  "BEGIN:VCARD",
  "VERSION:2.1",
  "N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=C5=81=C4=99cka;=C5=BB=61neta;;;",
  "FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=C5=BB=61neta =C5=81=C4=99cka",
  "TEL;HOME:+48 22 111 22 33",
  "TEL;CELL;PREF:600-700-800",
  "EMAIL;HOME:zaneta@example.com",
  "NOTE;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:alergia na lateks =",
  "TEL:999888777",
  "PHOTO;ENCODING=BASE64;JPEG:/9j/4AAQSkZJRgABAQAAAQABAAD",
  " TEL:111222333AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  " AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "",
  "END:VCARD",
]);

// iPhone (3.0): zawijanie linii, grupy item1., type=CELL, ucieczki, NOTE i PHOTO.
const IPHONE = crlf([
  "BEGIN:VCARD",
  "VERSION:3.0",
  "PRODID:-//Apple Inc.//iPhone OS 17.0//EN",
  "N:Kowalska-Wiś;Agnie",
  " szka;;;",
  "FN:Agnieszka Kowalska-Wiśniewska",
  "ORG:Salon\\, Ania;",
  "item1.EMAIL;type=INTERNET;type=pref:agnieszka@exa",
  " mple.com",
  "item2.TEL;type=HOME;type=VOICE:22 333 44 55",
  "item3.TEL;type=CELL;type=VOICE;type=pref:+48 500 600 700",
  "NOTE:ciąża\\, uczulenie na henę",
  "PHOTO;ENCODING=b;TYPE=JPEG:/9j/4AAQSkZJRgABAQAAAQABAAD/4QBYRXhpZgAATU0AKgAAAAgA",
  " AgESAAMAAAABAAEAAIdpAAQAAAABAAAAJgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAA",
  "END:VCARD",
]);

// 4.0: tylko FN, TEL jako URI z TYPE w cudzysłowie, EMAIL.
const V4 = crlf([
  "BEGIN:VCARD",
  "VERSION:4.0",
  "FN:Ania paznokcie",
  'TEL;VALUE=uri;TYPE="voice,cell":tel:+48-600-111-222',
  "EMAIL;TYPE=work:ania@example.com",
  "END:VCARD",
]);

const SECRET_NOTES = ["alergia", "lateks", "ciąża", "uczulenie", "henę", "999888777", "111222333", "Salon"];

describe("vCard 2.1 / 3.0 / 4.0", () => {
  const t = parseVCardText(ANDROID + IPHONE + V4);

  it("trzy kontakty: imię, nazwisko, telefon (komórkowy), e-mail", () => {
    expect(t.headers).toEqual(["Imię", "Nazwisko", "Telefon", "E-mail"]);
    expect(t.rows).toEqual([
      ["Żaneta", "Łęcka", "600-700-800", "zaneta@example.com"],
      ["Agnieszka", "Kowalska-Wiś", "+48 500 600 700", "agnieszka@example.com"],
      ["Ania", "paznokcie", "+48-600-111-222", "ania@example.com"],
    ]);
  });

  it("NOTE, PHOTO, ORG i inne pola nie trafiają do wyniku (R-4)", () => {
    const json = JSON.stringify(t);
    for (const s of SECRET_NOTES) expect(json).not.toContain(s);
  });

  it("nagłówki rozpoznawane przez detectColumns", () => {
    expect(detectColumns(t.headers, t.rows).map((m) => m.field)).toEqual(["firstName", "lastName", "phone", "email"]);
  });

  it("QUOTED-PRINTABLE z CHARSET=windows-1250 i miękkim łamaniem", () => {
    const vcf = crlf([
      "BEGIN:VCARD",
      "VERSION:2.1",
      "N;CHARSET=windows-1250;ENCODING=QUOTED-PRINTABLE:=A3ukasiewicz;=8Cwi=EAtos=B3a=",
      "wa;;;",
      "TEL;VOICE:500600700",
      "END:VCARD",
    ]);
    expect(parseVCardText(vcf).rows).toEqual([["Świętosława", "Łukasiewicz", "500600700", ""]]);
  });

  it("bez komórkowego → pierwszy telefon; nieznany CHARSET → UTF-8", () => {
    const vcf = crlf([
      "BEGIN:VCARD",
      "VERSION:2.1",
      "N;CHARSET=x-nieznany;ENCODING=QUOTED-PRINTABLE:Nowak;Ola",
      "TEL;WORK:111",
      "TEL;HOME:222",
      "END:VCARD",
    ]);
    expect(parseVCardText(vcf).rows).toEqual([["Ola", "Nowak", "111", ""]]);
  });

  it("samo nazwisko w N → trafia do imienia; FN pierwsze wygrywa", () => {
    const vcf = crlf(["BEGIN:VCARD", "VERSION:3.0", "N:Kasia;;;;", "END:VCARD"]);
    expect(parseVCardText(vcf).rows).toEqual([["Kasia", "", "", ""]]);
  });

  it("kontakt bez imienia, telefonu i e-maila jest pomijany; linie poza kartą ignorowane", () => {
    const vcf = "TEL:123\n" + crlf(["BEGIN:VCARD", "VERSION:3.0", "NOTE:sama notatka", "END:VCARD"]) + V4.replace(/\r\n/g, "\n");
    expect(parseVCardText(vcf).rows).toEqual([["Ania", "paznokcie", "+48-600-111-222", "ania@example.com"]]);
  });

  it("bez kontaktów → EMPTY_FILE", () => {
    expect(() => parseVCardText("cokolwiek")).toThrow(ImportReadError);
    expect(() => readVCardBytes(new Uint8Array())).toThrow(ImportReadError);
  });

  it("2000 kontaktów przechodzi, 2001 → TOO_MANY_ROWS (kod bez wartości)", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `BEGIN:VCARD\r\nFN:K${i}\r\nEND:VCARD\r\n`).join("");
    expect(parseVCardText(many(READER_LIMITS.maxRows)).rows).toHaveLength(2000);
    try {
      parseVCardText(many(READER_LIMITS.maxRows + 1));
      expect.unreachable();
    } catch (e) {
      expect((e as ImportReadError).code).toBe("TOO_MANY_ROWS");
      expect((e as ImportReadError).message).toBe("TOO_MANY_ROWS");
    }
  });

  it("bajty: UTF-8 z BOM; ponad 25 MB → FILE_TOO_LARGE", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(IPHONE)]);
    expect(readVCardBytes(bytes).rows[0]?.[0]).toBe("Agnieszka");
    const big = new Uint8Array(READER_LIMITS.maxVCardBytes + 1);
    expect(() => readVCardBytes(big)).toThrow(expect.objectContaining({ code: "FILE_TOO_LARGE" }));
  });
});
