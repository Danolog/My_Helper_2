/**
 * Treść potwierdzenia BLIK: dosłowne zdania i etykieta, skrót treści per wersja,
 * format wersji i otwarty zapis numeru (adres polityki prywatności z rejestru dokumentów).
 *
 * Mapa skrótów: nowa wersja treści = nowy wpis; istniejących wpisów się nie
 * edytuje. Zmiana zdania bez nowej wersji daje czerwony wynik.
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import {
  BLIK_CONSENT_LABEL,
  BLIK_CONSENT_SENTENCES,
  BLIK_CONSENT_VERSION,
  BLIK_CONSENT_VERSION_STALE,
  BLIK_PRIVACY_POLICY_HREF,
  BLIK_SETTINGS_NOT_AVAILABLE,
} from "@/lib/blik-consent";
import {
  isLegalPagePublished,
  LEGAL_DOCS_PUBLISHED,
  LEGAL_DOCUMENTS,
} from "@/lib/legal/documents";

const CONTENT_SHA256_BY_VERSION: Record<string, string> = {
  "2026-11-21": "9e41127a955cc8dc6910064cbcf828e475c0b244117703b407fa47f9553aecf9",
  "2026-11-23": "6563a6b1136268bbb312aa780cf3be42e9c4b64bb0fe552f9592deb2d455dbca",
  "2026-12-04": "57813d7dbbf096134a467e675b35bcc06bcd4f67876cc5b828d18dc03c19634e",
  "2026-12-06": "70147e480dee2b5258516f4ba4816195c0139421fd9313669f278fe2b1eba135",
};

function contentSha256(): string {
  return createHash("sha256")
    .update([...BLIK_CONSENT_SENTENCES, BLIK_CONSENT_LABEL].join("\n"), "utf8")
    .digest("hex");
}

describe("blik-consent", () => {
  it("8 zdań dosłownie", () => {
    expect([...BLIK_CONSENT_SENTENCES]).toEqual([
      "Ten numer telefonu będzie pokazywany jako numer do wpłaty zadatku BLIK.",
      "Zobaczy go każda osoba, która zarezerwuje w Twoim salonie wizytę z zadatkiem, także gość bez konta. MyHelper nie sprawdza, kim jest ta osoba.",
      "Numer pojawi się na ekranie po rezerwacji. Gotowe treści SMS, które wysyłasz ze swojego telefonu, nie zawierają tego numeru.",
      "SMS z danymi wpłaty, który MyHelper wysyła osobie rezerwującej, nie zawiera tego numeru: odsyła do numeru z ekranu rezerwacji.",
      "Numer możesz w każdej chwili usunąć w tym miejscu. Od tej chwili nie trafi do nowych rezerwacji. Nie usuniemy go z SMS-ów już wysłanych ani z historii powiadomień.",
      "Wpłaty przychodzą bezpośrednio na Twój telefon, poza MyHelper. Wpłatę oznaczasz w aplikacji sam.",
      "Najlepiej podaj numer służbowy, nie prywatny.",
      "W zakresie pokazywania numeru osobom rezerwującym administratorem danych jest MyHelper. Więcej informacji znajdziesz w polityce prywatności.",
    ]);
  });

  // SMS z danymi wpłaty (wysyłany przez dostawcę) nie zawiera numeru BLIK:
  // treść nie może obiecywać numeru w SMS-ie ani wymieniać dostawcy.
  it("SMS z danymi wpłaty: jedno zdanie, że nie zawiera numeru; bez nazwy dostawcy", () => {
    const paymentSmsSentences = BLIK_CONSENT_SENTENCES.filter((s) => /SMS z danymi wpłaty/.test(s));
    expect(paymentSmsSentences).toEqual([
      "SMS z danymi wpłaty, który MyHelper wysyła osobie rezerwującej, nie zawiera tego numeru: odsyła do numeru z ekranu rezerwacji.",
    ]);
    const all = BLIK_CONSENT_SENTENCES.join(" ");
    expect(all).not.toMatch(/SMSAPI|JustSend|bramk/i);
    expect(all).not.toMatch(/numer trafi też do SMS|w SMS-ie z danymi wpłaty|razem z numerem/);
  });

  it("SMS-y z telefonu salonu: treść mówi, że nie zawierają numeru", () => {
    expect(BLIK_CONSENT_SENTENCES[2]).toBe(
      "Numer pojawi się na ekranie po rezerwacji. Gotowe treści SMS, które wysyłasz ze swojego telefonu, nie zawierają tego numeru."
    );
  });

  it("etykieta pola dosłownie", () => {
    expect(BLIK_CONSENT_LABEL).toBe(
      "Rozumiem, że ten numer zobaczy każda osoba rezerwująca wizytę z zadatkiem, i chcę włączyć wpłaty BLIK na ten numer."
    );
  });

  it("treść nie przedstawia pola jako zgody: bez „Zgadzam się” i „zgoda RODO”", () => {
    for (const text of [...BLIK_CONSENT_SENTENCES, BLIK_CONSENT_LABEL]) {
      expect(text).not.toMatch(/zgadzam się/i);
      expect(text).not.toMatch(/zgod\p{L}*\s+RODO/iu);
    }
  });

  it("treść bez cudzysłowów „” i bez zbędnych spacji na brzegach", () => {
    for (const text of [...BLIK_CONSENT_SENTENCES, BLIK_CONSENT_LABEL]) {
      expect(text).not.toMatch(/[„”"]/);
      expect(text).toBe(text.trim());
    }
  });

  it("wersja w formacie YYYY-MM-DD i będąca prawdziwą datą", () => {
    expect(BLIK_CONSENT_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(`${BLIK_CONSENT_VERSION}T00:00:00.000Z`).toISOString().slice(0, 10)).toBe(
      BLIK_CONSENT_VERSION
    );
  });

  it("bieżąca wersja ma wpis w mapie skrótów, a skrót treści jest mu równy", () => {
    expect(CONTENT_SHA256_BY_VERSION).toHaveProperty(BLIK_CONSENT_VERSION);
    expect(contentSha256()).toBe(CONTENT_SHA256_BY_VERSION[BLIK_CONSENT_VERSION]);
  });

  it("adres polityki prywatności ustawiony — zapis numeru otwarty", () => {
    expect(BLIK_PRIVACY_POLICY_HREF).not.toBeNull();
    expect(BLIK_PRIVACY_POLICY_HREF).toBe(LEGAL_DOCUMENTS.privacy.href);
  });

  // Niezmiennik: adres polityki na karcie BLIK ustawia się jawnie, ale nigdy
  // przed publikacją polityki — inaczej link prowadziłby do strony 404.
  it("adres polityki ustawiony ⇒ polityka opublikowana i adres równy adresowi z rejestru", () => {
    if (BLIK_PRIVACY_POLICY_HREF !== null) {
      expect(LEGAL_DOCS_PUBLISHED).toBe(true);
      expect(LEGAL_DOCUMENTS.privacy.version).not.toBeNull();
      expect(isLegalPagePublished("privacy")).toBe(true);
      expect(BLIK_PRIVACY_POLICY_HREF).toBe(LEGAL_DOCUMENTS.privacy.href);
    }
  });

  it("kody odpowiedzi 409", () => {
    expect(BLIK_CONSENT_VERSION_STALE).toBe("BLIK_CONSENT_VERSION_STALE");
    expect(BLIK_SETTINGS_NOT_AVAILABLE).toBe("BLIK_SETTINGS_NOT_AVAILABLE");
  });
});
