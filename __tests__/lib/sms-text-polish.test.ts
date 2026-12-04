/**
 * Alfabet SMS z telefonu salonu (`toPolishSmsText`): podstawowa tabela GSM-7
 * z polskimi literami i znakami „ ” –. Wszystko inne (emoji, znaki sterujące,
 * znaki niewidoczne i odwracające kierunek tekstu) znika, a litery z akcentem
 * spoza listy tracą akcent jak w `toGsm7Basic`.
 */
import { describe, expect, it } from "vitest";
import {
  clientNameForSms,
  ownerTextForSms,
  salonNameForSms,
  toGsm7Basic,
  toPolishSmsText,
  toSmsAlphabet,
} from "@/lib/sms-text";

const RLO = String.fromCodePoint(0x202e);
const ZWSP = String.fromCodePoint(0x200b);
const BEL = String.fromCodePoint(0x07);
const NBSP = String.fromCodePoint(0xa0);
const COMBINING_OGONEK = String.fromCodePoint(0x0328);

describe("toPolishSmsText", () => {
  it("zachowuje polskie litery (małe i wielkie) oraz „”–", () => {
    expect(toPolishSmsText("ąćęłńóśźż ĄĆĘŁŃÓŚŹŻ „Salon” – test")).toBe("ąćęłńóśźż ĄĆĘŁŃÓŚŹŻ „Salon” – test");
  });

  it("litera zapisana jako znak + ogonek łączący → jedna litera (NFC)", () => {
    expect(toPolishSmsText(`a${COMBINING_OGONEK}`)).toBe("ą");
  });

  it("litery z akcentem spoza listy tracą akcent jak w toGsm7Basic", () => {
    expect(toPolishSmsText("é")).toBe("e");
    expect(toPolishSmsText("ô")).toBe("o");
  });

  it("usuwa emoji, znak odwracający kierunek, spację zerowej szerokości i znaki sterujące", () => {
    expect(toPolishSmsText(`Ewa💅 ${RLO}Źródło${ZWSP}${BEL}`)).toBe("Ewa Źródło");
  });

  it("nowa linia i twarda spacja → spacja; spacje zwinięte i przycięte", () => {
    expect(toPolishSmsText(`  Salon\nŁucji${NBSP}${NBSP}Nowak  `)).toBe("Salon Łucji Nowak");
  });
});

describe("toSmsAlphabet i domyślny alfabet reguł", () => {
  it("wybiera funkcję według alfabetu", () => {
    expect(toSmsAlphabet("Źródło", "polish")).toBe("Źródło");
    expect(toSmsAlphabet("Źródło", "gsm7")).toBe(toGsm7Basic("Źródło"));
    expect(toSmsAlphabet("Źródło", "gsm7")).toBe("Zrodlo");
  });

  it("bez alfabetu reguły zostają przy GSM-7 (szablony dostawcy bez zmian)", () => {
    expect(clientNameForSms("Łucja")).toBe("Lucja");
    expect(salonNameForSms("Gabinet Źródło")).toBe("Gabinet Zrodlo");
    expect(ownerTextForSms("Gabinet Źródło", 40)).toBe("Gabinet Zrodlo");
  });

  it("alfabet polish: polskie litery w imieniu i nazwie salonu zostają, reguły adresu i cyfr bez zmian", () => {
    expect(clientNameForSms("Łucja", "polish")).toBe("Łucja");
    expect(clientNameForSms("Łucja 2", "polish")).toBe("");
    expect(clientNameForSms("www.zło.pl", "polish")).toBe("");
    expect(salonNameForSms("Gabinet Źródło", "polish")).toBe("Gabinet Źródło");
    expect(salonNameForSms("Uroda.com", "polish")).toBe("");
    expect(salonNameForSms(`Źródło ${"x".repeat(50)}`, "polish")).toBe(`Źródło ${"x".repeat(30)}...`);
  });
});
