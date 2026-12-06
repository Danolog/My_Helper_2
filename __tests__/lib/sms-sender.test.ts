/**
 * Nadpis nadawcy SMS salonu: generator propozycji z nazwy salonu
 * (`suggestSmsSender`) i walidator wpisu właściciela (`validateSmsSender`).
 * Reguły ze specyfikacji SMS przez JustSend, sekcja c: maks. 11 znaków, tylko
 * A–Z, a–z, cyfry i spacja, co najmniej jedna litera, bez polskich liter
 * (walidator odrzuca, nie poprawia), lista zakazana instytucji i nazw
 * systemowych; generator usuwa słowa ogólne, potem spacje, potem obcina.
 */
import { describe, it, expect } from "vitest";
import {
  isForbiddenSmsSender,
  SMS_SENDER_MAX,
  suggestSmsSender,
  validateSmsSender,
  type SmsSenderRejection,
} from "@/lib/sms-sender";

describe("validateSmsSender: poprawne nadpisy", () => {
  it.each(["Ewa", "Salon Ewa", "Uroda Ani", "Nails4You", "A1", "STUDIOANIA", "abcdefghijk", "Ola i Ewa"])(
    "%j → ok",
    (sender) => {
      expect(validateSmsSender(sender)).toEqual({ ok: true });
    }
  );
});

describe("validateSmsSender: odrzucenia (bez poprawiania)", () => {
  it.each([
    ["pusty", "", "empty"],
    ["spacja na początku", " Ewa", "spacing"],
    ["spacja na końcu", "Ewa ", "spacing"],
    ["podwójna spacja", "Ola  Ewa", "spacing"],
    ["polska litera", "Łąka", "polish_letters"],
    ["polska litera w środku", "Salon Ośka", "polish_letters"],
    ["kropka", "Uroda.Ani", "invalid_chars"],
    ["myślnik", "Uroda-Ani", "invalid_chars"],
    ["apostrof", "Ola's", "invalid_chars"],
    ["litera spoza ASCII", "Café", "invalid_chars"],
    ["emoji", "Ewa💅", "invalid_chars"],
    ["znak rozszerzenia GSM", "Ewa€", "invalid_chars"],
    ["tabulator", "Ola\tEwa", "invalid_chars"],
    ["nowa linia", "Ola\nEwa", "invalid_chars"],
    ["12 znaków", "abcdefghijkl", "too_long"],
    ["same cyfry (wygląda na numer)", "600700800", "no_letter"],
    ["numer z +48", "48600700800", "no_letter"],
    ["cyfry i spacje", "600 700 80", "no_letter"],
  ] as const)("%s (%j) → %s", (_n, sender, reason: SmsSenderRejection) => {
    expect(validateSmsSender(sender)).toEqual({ ok: false, reason });
  });

  it("limit to 11 znaków", () => {
    expect(SMS_SENDER_MAX).toBe(11);
    expect(validateSmsSender("a".repeat(11))).toEqual({ ok: true });
    expect(validateSmsSender("a".repeat(12))).toEqual({ ok: false, reason: "too_long" });
  });
});

describe("validateSmsSender: lista zakazana", () => {
  it.each([
    // nazwy wprost wymienione w specyfikacji
    "MyHelper", "MYHELPER", "My Helper", "Info", "INFO", "SMS", "Policja", "Bank", "Gov",
    // banki
    "PKO", "PKO BP", "PKOBP", "Pekao", "mBank", "ING", "Santander", "Millennium", "Alior Bank", "Revolut", "BNP",
    // płatności
    "BLIK", "PayPal", "Przelewy24",
    // urzędy
    "ZUS", "KRUS", "NFZ", "US", "mObywatel", "GovPL", "Urzad", "UrzadSkarb", "Komornik", "Sad",
    // operatorzy
    "Orange", "Play", "Plus", "TMobile", "T Mobile", "Heyah",
    // kurierzy i platformy
    "InPost", "DPD", "DHL", "GLS", "UPS", "PocztaPol", "Poczta", "Kurier", "Allegro", "OLX", "Paczka",
    // dostawca i konkurencja
    "JustSend", "Booksy",
    // słowa wiadomości systemowych
    "Alert", "Doplata", "Platnosc", "Weryfikacja", "Komunikat", "Informacja", "Promocja",
    // słowo zakazane jako część nadpisu
    "Salon Info", "Bank Urody", "SMS Ewa", "Ewa Bank",
    // cyfry zamiast liter
    "P0LICJA", "B4NK", "1NFO", "5MS", "Z U S",
    // zwykłe słowa będące markami — zakazane jako cały nadpis
    "Kas", "Nest", "Velo", "Virgin", "BOS", "Credit", "PLAY", "P L U S", "Pl4y", "0range",
    // energia, platformy, banki (najczęstsze podszycia wg CERT Polska)
    "PGE", "PGE Obrot", "Tauron", "TauronDom", "Energa", "Enea", "Vinted", "Netflix", "iPKO", "BPS", "Bank BPS",
    // fragment od początku do końca słów
    "Tau Ron", "Net Flix", "My Helper A",
  ])("%j → forbidden", (sender) => {
    expect(validateSmsSender(sender)).toEqual({ ok: false, reason: "forbidden" });
    expect(isForbiddenSmsSender(sender)).toBe(true);
  });

  it.each(["Zusia", "Paczkowska", "Ewa Plusik", "Usmiech", "Kasia", "Ingrid", "Playa", "Orangeria", "Lipko", "Enerdzia"])(
    "%j → dozwolony (skrót zakazany tylko jako całe słowo)",
    (sender) => {
      expect(isForbiddenSmsSender(sender)).toBe(false);
    }
  );

  it.each([
    "Beauty Plus", "Studio Plus", "Beauty Nest", "Hair Play", "Kas Nails", "Us Nails", "Orange Hair",
    "Velo Nails", "Virgin Hair", "Bos Hair", "Credit Spa", "Salon Plus", "Play Brow",
    "P1us Nails",
  ])("%j → dozwolony (słowo-marka obok słowa salonowego)", (sender) => {
    expect(isForbiddenSmsSender(sender)).toBe(false);
    expect(validateSmsSender(sender)).toEqual({ ok: true });
  });

  it.each([
    "Plus", "Orange Pl", "Play Gsm", "Plus Gsm", "Orange 24", "Virgin Mob", "Credit Ewa", "Kas Ewa",
    "Us Ewa", "Nest Bank", "Velo Ewa", "Bos Ewa", "Ewa Plus", "Pl4y Gsm", "0range Pl", "Plus Nailss",
    // „med” i „clinic” nie są słowami salonowymi (podszycie pod placówkę medyczną)
    "Plus Med", "Credit Med", "Play Clinic",
  ])("%j → forbidden (słowo-marka bez słowa salonowego)", (sender) => {
    expect(isForbiddenSmsSender(sender)).toBe(true);
    expect(validateSmsSender(sender)).toEqual({ ok: false, reason: "forbidden" });
  });

  it("\"Virgin Mobile\" → zakazany (walidator odrzuca już za długość)", () => {
    expect(isForbiddenSmsSender("Virgin Mobile")).toBe(true);
    expect(validateSmsSender("Virgin Mobile")).toEqual({ ok: false, reason: "too_long" });
  });

  it.each(["Ewa Plusik", "Playa Ewa", "Orangeria", "Kasia Ewa", "Usmiech"])(
    "%j → dozwolony (słowo-marka tylko jako fragment innego słowa)",
    (sender) => {
      expect(isForbiddenSmsSender(sender)).toBe(false);
    }
  );

  it.each([
    // operatorzy sklejeni z cyframi albo końcówką
    "OrangePl", "PlusGsm", "Play24", "Plus24", "Orange24", "VirginMob",
    // kurierzy, banki, urzędy sklejeni z cyframi albo słowem zakazanym
    "DHL24", "UPS24", "DHLPaczka", "PKO24", "IPKO24", "PKOInfo", "ZUSInfo", "DPDInfo", "NFZ24", "InfoZUS",
    "USInfo", "KasInfo",
  ])("%j → forbidden (słowo z listy sklejone z cyframi, końcówką albo słowem z listy)", (sender) => {
    expect(isForbiddenSmsSender(sender)).toBe(true);
    expect(validateSmsSender(sender)).toEqual({ ok: false, reason: "forbidden" });
  });

  it.each(["PayPaI", "AIior", "BIik", "OIx"])("%j → forbidden (wielkie I zamiast l)", (sender) => {
    expect(isForbiddenSmsSender(sender)).toBe(true);
    expect(validateSmsSender(sender)).toEqual({ ok: false, reason: "forbidden" });
  });

  it.each(["Zusia", "Kasia", "Usmiech", "Ingrid", "Playa", "Orangeria", "Lipko", "Ida Nails", "Iza Hair"])(
    "%j → dozwolony (sklejenie z listą, wielkie I)",
    (sender) => {
      expect(isForbiddenSmsSender(sender)).toBe(false);
      expect(validateSmsSender(sender)).toEqual({ ok: true });
    }
  );

  it.each(["Ali Ora", "Nails Ms", "Go Vanessa", "Ol Xena", "Bob Ankara", "Ewa Lior", "Pe Kaola"])(
    "%j → dozwolony (fragment przez granicę słów niezgodną z marką)",
    (sender) => {
      expect(isForbiddenSmsSender(sender)).toBe(false);
      expect(validateSmsSender(sender)).toEqual({ ok: true });
    }
  );

  it.each([
    // granica słów w nadpisie tam, gdzie dzieli się marka — także ze startem w środku słowa
    "Xm Bank", "M Bank", "Mbank Hair", "Xing Bank", "Xt Mobile", "Bet Mobile", "Xmy Helper", "Xpko Bp",
    "Xjust Send", "Xin Post", "Xpay Pal", "Xnet Flix", "Am Obywatel", "Xt Mo Bile", "X7 Mobile",
    // pełne słowa na obu końcach fragmentu
    "Ali Or", "Al Ior", "S Ms", "Pe Kao",
  ])("%j → forbidden (fragment przez granicę słów zgodną z marką)", (sender) => {
    expect(isForbiddenSmsSender(sender)).toBe(true);
    expect(validateSmsSender(sender)).toEqual({ ok: false, reason: "forbidden" });
  });
});

describe("suggestSmsSender: propozycja z nazwy salonu", () => {
  it.each([
    // mieści się — bez zmian poza transliteracją
    ["Salon Ewa", "Salon Ewa"],
    ["Studio Ania", "Studio Ania"],
    ["Łąka", "Laka"],
    ["Żaneta Śliwa", "ZanetaSliwa"],
    // ponad 11: najpierw słowa ogólne
    ["Salon Urody Ewa", "Urody Ewa"],
    ["Studio Fryzur Ania", "Fryzur Ania"],
    ["Gabinet Kosmetyczny Ola", "KosmetycznyOla".slice(0, 11)],
    ["Beauty Studio Magda", "Magda"],
    ["SALON BEAUTY Kasia", "Kasia"],
    // potem spacje, potem obcięcie
    ["Salon Fryzjerski Monika", "FryzjerskiM"],
    ["Pracownia Urody Ewelina", "PracowniaUr"],
    ["Ania i Ola Fryzjerki", "AniaiOlaFry"],
    // znaki spoza bezpiecznego zestawu → spacja, apostrof usunięty
    ["Uroda.Ani", "Uroda Ani"],
    ["Studio-Ania", "Studio Ania"],
    ["Ola's Nails", "Olas Nails"],
    ["Ewa & Kasia", "Ewa Kasia"],
    ["„Ewa”", "Ewa"],
    ["Ewa 💅", "Ewa"],
    ["  Ewa\n Nails  ", "Ewa Nails"],
    // tylko słowa ogólne — zostają (nic innego nie ma)
    ["Salon Beauty Studio", "SalonBeauty"],
    // cyfry zostają, gdy jest litera
    ["Nails 4 You", "Nails 4 You"],
    // zwykłe słowo-marka jako część nazwy nie blokuje propozycji
    ["Studio Plus", "Studio Plus"],
    ["Ali Ora", "Ali Ora"],
  ] as const)("%j → %j", (name, expected) => {
    const sender = suggestSmsSender(name);
    expect(sender).toBe(expected);
    expect(validateSmsSender(sender!)).toEqual({ ok: true });
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["pusty napis", ""],
    ["same spacje", "   "],
    ["same emoji", "💇‍♀️💅"],
    ["same znaki specjalne", "*** ---"],
    ["same cyfry (wygląda na numer)", "600 700 800"],
    ["nazwa z listy zakazanej", "Bank Urody"],
    ["nazwa systemowa", "MyHelper"],
    ["słowo-marka jako cała propozycja", "Salon Plus Beauty Studio"],
    ["słowo-marka bez słowa salonowego po usunięciu słów ogólnych", "Beauty Plus Ewa"],
    ["marka podszywana", "Salon Tauron"],
    ["zakazane po obcięciu i usunięciu słów ogólnych", "Salon Policja Kobiet"],
    ["alfabet niełaciński", "Салон"],
  ] as const)("%s → brak propozycji", (_n, name) => {
    expect(suggestSmsSender(name)).toBeNull();
  });

  it("propozycja nigdy nie przekracza 11 znaków i zawsze przechodzi walidację", () => {
    const names = [
      "Salon Kosmetyczny Pod Złotym Grzebieniem",
      "Gabinet Masażu i Rehabilitacji Ewa Nowak",
      "Studio Paznokci",
      "Beauty Room by Ola",
      "x".repeat(100),
      "A B C D E F G H I J K L M",
    ];
    for (const name of names) {
      const sender = suggestSmsSender(name);
      expect(sender, name).not.toBeNull();
      expect(sender!.length, name).toBeLessThanOrEqual(11);
      expect(validateSmsSender(sender!), name).toEqual({ ok: true });
    }
  });
});
