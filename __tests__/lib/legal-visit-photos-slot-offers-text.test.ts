/**
 * Dokumenty prawne (część bazowa, wersja 10.12.2026) opisują zdjęcia z wizyt i wiadomości
 * o wolnych terminach, które działają na produkcji: polityka prywatności, regulamin, umowa
 * powierzenia i wykaz podprocesorów. Ślad operacji na zdjęciach to dane MyHelper jako
 * administratora (wyjątek od usunięcia po końcu umowy), a zapis zgód to dane salonu.
 */
import { describe, expect, it } from "vitest";
import { DPA_CONTENT } from "@/lib/legal/content/dpa";
import { PRIVACY_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/privacy";
import { SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/subprocessors";
import { TERMS_CONTENT_WITHOUT_PAYMENTS } from "@/lib/legal/content/terms";
import {
  LEGAL_DOCUMENTS,
  PRIVACY_VERSION_WITHOUT_PAYMENTS,
  TERMS_VERSION_WITHOUT_PAYMENTS,
} from "@/lib/legal/documents";

const PRIVACY = PRIVACY_CONTENT_WITHOUT_PAYMENTS;
const TERMS = TERMS_CONTENT_WITHOUT_PAYMENTS;
const SUBPROCESSORS = SUBPROCESSORS_CONTENT_WITHOUT_PAYMENTS;
const HEADER = "Wersja: 10.12.2026 · obowiązuje od: 10.12.2026\n";
/** Polityka i wykaz podprocesorów mają nowszą wersję 11.12.2026 (pilotaż, Google Cloud Poland). */
const PRIVACY_HEADER = "Wersja: 11.12.2026 · obowiązuje od: 11.12.2026\n";

/** Fragment od nagłówka do następnego nagłówka podanego prefiksu. */
function section(content: string, heading: string, nextPrefix: string): string {
  const start = content.indexOf(heading);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const end = content.indexOf(nextPrefix, start + heading.length);
  return content.slice(start, end > start ? end : undefined);
}

describe("wersje pakietu", () => {
  it("regulamin i umowa powierzenia: 10.12.2026; polityka: 11.12.2026; wykaz: stan na 11.12.2026", () => {
    expect(TERMS.startsWith(HEADER)).toBe(true);
    expect(PRIVACY.startsWith(PRIVACY_HEADER)).toBe(true);
    expect(DPA_CONTENT.startsWith(HEADER)).toBe(true);
    expect(SUBPROCESSORS.startsWith("Stan na: 11.12.2026\n")).toBe(true);
    expect(TERMS_VERSION_WITHOUT_PAYMENTS).toBe("2026-12-10");
    expect(PRIVACY_VERSION_WITHOUT_PAYMENTS).toBe("2026-12-11");
    expect(LEGAL_DOCUMENTS.dpa.version).toBe("2026-12-10");
    expect(DPA_CONTENT).toContain("## Załącznik A. Podprocesorzy (stan na 10.12.2026)");
  });
});

describe("polityka prywatności", () => {
  it("marketing: nie twierdzi, że aplikacja niczego nie wysyła; wiadomości o wolnych terminach tylko za zgodą", () => {
    expect(PRIVACY).not.toContain("aplikacja na ich podstawie niczego nie wysyła");
    expect(PRIVACY).toContain(
      "Na polecenie salonu wysyłamy w jego imieniu wiadomości o wolnych terminach, tylko do klientów, którzy wyrazili na nie zgodę (pkt 2, „Wiadomości o wolnych terminach”)."
    );
    expect(PRIVACY).toContain("Zgody marketingowe zapisane w kartotece klienta nie uruchamiają żadnej wysyłki.");
  });

  it("sekcje zdjęć z wizyt i wiadomości o wolnych terminach przed funkcjami AI", () => {
    const photos = PRIVACY.indexOf("### Zdjęcia z wizyt (odpowiada salon)");
    const offers = PRIVACY.indexOf("### Wiadomości o wolnych terminach (odpowiada salon)");
    const ai = PRIVACY.indexOf("### Funkcje AI (odpowiada salon)");
    expect(photos).toBeGreaterThan(PRIVACY.indexOf("### Opinie (odpowiada salon)"));
    expect(offers).toBeGreaterThan(photos);
    expect(ai).toBeGreaterThan(offers);
    const photoSection = section(PRIVACY, "### Zdjęcia z wizyt (odpowiada salon)", "\n### ");
    expect(photoSection).toContain("Przed zapisem usuwamy z niego metadane");
    expect(photoSection).toContain("Funkcja nie służy do zdjęć, które pokazują stan zdrowia.");
    expect(section(PRIVACY, "### Wiadomości o wolnych terminach (odpowiada salon)", "\n### ")).toContain(
      "Każda wiadomość ma link wypisania, który działa bez logowania."
    );
  });

  it("dane salonu w pkt 1b obejmują zdjęcia i zgody", () => {
    const p1b = section(PRIVACY, "**b) Przetwarzamy dane w imieniu salonu.**", "\n\nW sprawie tych danych");
    expect(p1b).toContain("- zdjęć z wizyt i zgód na ich zachowanie i pokazanie,");
    expect(p1b).toContain("- zgód na wiadomości o wolnych terminach i wiadomości wysłanych na ich podstawie,");
  });

  it("ślad operacji na zdjęciach: dane MyHelper z podstawą, okresem 365 dni i bez adresu wprost", () => {
    const technical = section(PRIVACY, "### Dane techniczne (odpowiada MyHelper)", "\n## ");
    expect(technical).toContain("ślad operacji na zdjęciach z wizyt:");
    expect(technical).toContain("skrót kryptograficzny (HMAC) adresu e-mail odbiorcy, nie sam adres");
    expect(technical).toContain("adres IP osoby, która otwiera link w sprawie zgody");
    expect(PRIVACY).toMatch(/\| Ślad operacji na zdjęciach z wizyt .* \| art\. 6 ust\. 1 lit\. f .* \| MyHelper \|/);
    expect(PRIVACY).toContain("- **Ślad operacji na zdjęciach z wizyt:** 365 dni od zapisu, także po usunięciu salonu");
    expect(PRIVACY).toContain("- **Licznik linków w sprawie zgód (adres IP):** 1 minuta od pierwszego otwarcia");
  });

  it("cele salonu: zdjęcie przed decyzją, zgody, wiadomości i zapis zgód", () => {
    expect(PRIVACY).toContain("| Zdjęcie z wizyty do decyzji klienta (najdłużej 30 dni) | określa salon");
    expect(PRIVACY).toContain("| Wiadomości o wolnych terminach | art. 6 ust. 1 lit. a (zgoda klienta) i art. 398 Prawa komunikacji elektronicznej | salon |");
    expect(PRIVACY).toContain("| Zapis zgód i wysłanych wiadomości | art. 6 ust. 1 lit. c");
  });

  it("odbiorcy, okresy i prawa", () => {
    expect(PRIVACY).toContain("prośby o zgodę na zdjęcie z wizyty z linkiem do decyzji i do wycofania zgody oraz wiadomości salonów o wolnych terminach");
    expect(PRIVACY).toContain("korzystającej z opisu profilu z AI albo otwierającej link w sprawie zgody oraz skrót (HMAC)");
    expect(PRIVACY).toContain("- **Zdjęcie z wizyty:** do decyzji klienta, najdłużej 30 dni od dodania.");
    expect(PRIVACY).toContain("- **Zgody na zdjęcia i na wiadomości o wolnych terminach oraz zapis wysłanych wiadomości:**");
    expect(PRIVACY).toContain("Zgodę na zdjęcie z wizyty wycofujesz linkiem, który dostajesz po decyzji, albo w salonie.");
    expect(PRIVACY).toContain("(wizyty, kartoteka, lista oczekujących, opinie, bony podarunkowe, zdjęcia z wizyt i zgody)");
  });

  it("zmiany polityki: bez obietnicy zapowiedzi 14 dni w aplikacji; potwierdzenie numeru BLIK zostaje", () => {
    const p10 = section(PRIVACY, "## 10. Kontakt i zmiany polityki", "\n## ");
    expect(p10).not.toContain("co najmniej 14 dni przed jej wejściem w życie");
    expect(p10).toContain("Aktualną wersję polityki i jej datę zawsze znajdziesz na tej stronie.");
    expect(p10).toContain("Zmiana zasad pokazywania numeru BLIK wymaga ponownego potwierdzenia przez właściciela.");
  });
});

describe("regulamin", () => {
  it("pkt 3: zdjęcia pracy, wolne terminy i bony w usługach", () => {
    expect(TERMS).toContain("zdjęcia pracy z wizyt (pkt 11.9), ogłaszanie wolnych terminów i wiadomości e-mail o nich do klientów, którzy się na nie zgodzili (pkt 11.10)");
    expect(TERMS).toContain("listę oczekujących, bony podarunkowe i raporty zaawansowane;");
    expect(TERMS).toContain("decyzja o zgodzie na zdjęcie z wizyty i jej wycofanie przez link z wiadomości");
  });

  it("pkt 11.9 i 11.10: obowiązki salonu przy zdjęciach i wiadomościach o wolnych terminach", () => {
    const p11 = section(TERMS, "## 11. Obowiązki salonu", "\n## 12.");
    expect(p11).toContain("\n9. Salon robi zdjęcie pracy w Aplikacji tylko za wiedzą i zgodą klienta.");
    expect(p11).toContain("Funkcja nie służy do zdjęć, które pokazują stan zdrowia (np. zmiany skórne, blizny, objawy chorób).");
    expect(p11).toContain("\n10. Wiadomości o wolnych terminach są informacją handlową salonu.");
  });

  it("pkt 6.6: kopia danych obejmuje zapisane zgody klientów", () => {
    expect(TERMS).toContain("(m.in. kartoteka, wizyty, historia powiadomień i zapisane zgody klientów)");
  });
});

describe("umowa powierzenia", () => {
  it("§ 12 ust. 5: ślad operacji na zdjęciach jako wyjątek od usunięcia, 365 dni, bez zdjęcia", () => {
    const s12 = section(DPA_CONTENT, "## § 12.", "\n## § 13.");
    expect(s12).toContain(
      "5. Obowiązek usunięcia nie dotyczy danych, które MyHelper przechowuje jako administrator: zapisu akceptacji tej umowy i korespondencji w jej sprawie (§ 13 ust. 5) oraz śladu operacji na zdjęciach z wizyt"
    );
    expect(s12).toContain("przechowywanego 365 dni od zapisu w celu wykazania, kto miał dostęp do wizerunku, i obrony przed roszczeniami.");
    expect(s12).toContain("Nie dotyczy też danych, których przechowywania wymaga prawo UE albo polskie.");
    expect(s12).toContain("(m.in. kartoteka, wizyty, historia powiadomień i zapisy zgód)");
  });

  it("§ 3: ślad jako dane MyHelper; nowe kategorie osób; § 2 zakres", () => {
    expect(DPA_CONTENT).toContain("zapisy akceptacji dokumentów, ślad operacji na zdjęciach z wizyt (§ 12 ust. 5), dane techniczne");
    expect(DPA_CONTENT).toContain("| Klienci Salonu na zdjęciach pracy z wizyt |");
    expect(DPA_CONTENT).toContain("| Klienci Salonu ze zgodą na wiadomości o wolnych terminach |");
    expect(DPA_CONTENT).toContain("wysyłka w imieniu Salonu wiadomości o wolnych terminach (informacji handlowej Salonu)");
    expect(DPA_CONTENT).toContain("publikacja zdjęć w galerii Salonu na podstawie zgody klienta");
  });

  it("§ 6: okresy dla zdjęć i zgód; usunięcie klienta usuwa zdjęcia, zgody zostają bez powiązania", () => {
    const s6 = section(DPA_CONTENT, "## § 6.", "\n## § 7.");
    expect(s6).toContain("   8. **zdjęcie pracy z wizyty:**");
    expect(s6).toContain("   9. **zgody klientów na zdjęcia i na wiadomości o wolnych terminach oraz zapis wysłanych wiadomości:**");
    expect(s6).toContain("Zapisy zgód i wysłanych wiadomości zostają bez powiązania z kartoteką, przez okres z ust. 2 pkt 9.");
  });

  it("§ 11 ust. 7 i 8 oraz Resend w załączniku A", () => {
    const s11 = section(DPA_CONTENT, "## § 11. Obowiązki Salonu", "\n## § 12.");
    expect(s11).toContain("\n7. Salon robi zdjęcia pracy tylko za wiedzą i zgodą klienta");
    expect(s11).toContain("\n8. Salon jest nadawcą wiadomości o wolnych terminach");
    expect(DPA_CONTENT).toContain("| e-maile z Aplikacji, w tym wiadomości o wolnych terminach wysyłane w imieniu Salonu |");
    expect(DPA_CONTENT).toContain("treść wiadomości (w tym link do decyzji o zdjęciu z wizyty i do wycofania tej zgody, który pokazuje to zdjęcie)");
  });
});

describe("wykaz podprocesorów", () => {
  it("Resend i Upstash opisują linki w sprawie zgód", () => {
    expect(SUBPROCESSORS).toContain("| e-maile z aplikacji, w tym wiadomości salonów o wolnych terminach |");
    expect(SUBPROCESSORS).toContain("temat i treść wiadomości (w tym link do decyzji o zdjęciu z wizyty i do wycofania tej zgody, który pokazuje to zdjęcie)");
    expect(SUBPROCESSORS).toContain("albo otwierającej link w sprawie zgody (zdjęcie z wizyty, wypisanie z wiadomości) oraz skrót (HMAC)");
  });
});
