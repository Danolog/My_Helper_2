import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { IMPORT_LIMITS } from "@/lib/client-import/normalize";
import {
  CLIENTS_STATEMENT_TEXT,
  CONSENTS_NOT_TRANSFERRED_TEXT,
  IMPORT_STATEMENT_VERSION,
  ISSUE_CODE_TEXTS,
  KEYS_ERROR_TEXT,
  NOTES_STATEMENT_TEXT,
  REVERT_ERROR_TEXTS,
  SUBMIT_ERROR_TEXTS,
  duplicatesHeadingText,
  revertConfirmText,
  revertDoneText,
  revertErrorText,
  submitErrorText,
  type SubmitErrorKind,
} from "@/lib/client-import/review-texts";

/**
 * Teksty importu klientek: wersja oświadczeń związana z ich brzmieniem
 * (recenzja #693, Ryan N-1), liczby limitów z jednej stałej (Leo N-2)
 * i jedno zdanie „spróbuj ponownie” w komunikatach błędów (Mila U-2).
 */

/**
 * Skrót brzmienia oświadczeń dla każdej wersji, która trafiła do
 * `client_imports.statement_version`. Zmieniasz tekst oświadczenia?
 * 1. podbij `IMPORT_STATEMENT_VERSION` (np. data zmiany),
 * 2. dopisz tu nową wersję z nowym skrótem (stare wpisy zostają jako ślad).
 * Zmiana tekstu bez nowej wersji = czerwony test.
 */
const STATEMENT_TEXT_SHA256: Record<string, string> = {
  "oswiadczenia-2026-12-04": "b4c54a09b68bd3eac84af761aac8257a98eca4ad70bda7b518df2da9b191845a",
};

function statementsSha256(texts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(texts)).digest("hex");
}

const CURRENT = [CLIENTS_STATEMENT_TEXT, NOTES_STATEMENT_TEXT, CONSENTS_NOT_TRANSFERRED_TEXT] as const;

describe("wersja oświadczeń a ich brzmienie", () => {
  it("bieżąca wersja ma zapisany skrót i zgadza się on z brzmieniem tekstów", () => {
    expect(STATEMENT_TEXT_SHA256).toHaveProperty([IMPORT_STATEMENT_VERSION]);
    expect(statementsSha256(CURRENT)).toBe(STATEMENT_TEXT_SHA256[IMPORT_STATEMENT_VERSION]);
  });

  it("predykat łapie zmianę jednego znaku w każdym z trzech tekstów", () => {
    const expected = STATEMENT_TEXT_SHA256[IMPORT_STATEMENT_VERSION];
    for (let i = 0; i < CURRENT.length; i++) {
      const changed = CURRENT.map((t, j) => (j === i ? `${t} ` : t));
      expect(statementsSha256(changed)).not.toBe(expected);
    }
  });

  it("każda wersja ma inny skrót (nowa wersja = nowe brzmienie)", () => {
    const hashes = Object.values(STATEMENT_TEXT_SHA256);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it("format wersji: oswiadczenia-RRRR-MM-DD", () => {
    expect(IMPORT_STATEMENT_VERSION).toMatch(/^oswiadczenia-\d{4}-\d{2}-\d{2}$/);
  });
});

describe("liczby limitów w tekstach biorą się ze stałych serwera", () => {
  it("limit kart salonu", () => {
    expect(SUBMIT_ERROR_TEXTS.CLIENT_LIMIT).toContain(`ponad ${IMPORT_LIMITS.salonMaxClients} klientek`);
  });

  it("limit importów na dobę (okno 24 h, bez „dzisiaj/jutro”)", () => {
    expect(SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT).toContain(`${IMPORT_LIMITS.dailyImports} importów`);
    expect(SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT).toMatch(/ostatniej doby/);
    expect(SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT).not.toMatch(/dzisiaj|jutro/i);
  });

  it("limit wierszy w kodzie TOO_MANY_ROWS", () => {
    expect(ISSUE_CODE_TEXTS.TOO_MANY_ROWS).toBe(`ponad ${IMPORT_LIMITS.maxRows} wierszy`);
  });

  it("żaden tekst błędu zapisu nie ma liczby wpisanej na sztywno poza stałymi", () => {
    const allowed = [String(IMPORT_LIMITS.salonMaxClients), String(IMPORT_LIMITS.dailyImports)];
    for (const text of Object.values(SUBMIT_ERROR_TEXTS)) {
      for (const n of text.match(/\d+/g) ?? []) expect(allowed).toContain(n);
    }
  });
});

describe("komunikaty błędów: jedno zdanie o ponowieniu", () => {
  const count = (s: string) => (s.match(/Spróbuj ponownie/g) ?? []).length;

  it.each(Object.keys(SUBMIT_ERROR_TEXTS) as SubmitErrorKind[])("%s: najwyżej jedno „Spróbuj ponownie”", (kind) => {
    expect(count(submitErrorText(kind, null))).toBeLessThanOrEqual(1);
    expect(count(submitErrorText(kind, 7200))).toBeLessThanOrEqual(1);
  });

  it("limit dobowy: Retry-After w tekście, a bez niego „później”", () => {
    expect(submitErrorText("IMPORT_DAILY_LIMIT", 7200)).toBe(
      `${SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT} Spróbuj ponownie za ok. 2 godz.`
    );
    expect(submitErrorText("IMPORT_DAILY_LIMIT", null)).toBe(`${SUBMIT_ERROR_TEXTS.IMPORT_DAILY_LIMIT} Spróbuj ponownie później.`);
  });

  it("429 bez kodu: ogólny tekst bez liczby importów", () => {
    expect(submitErrorText("TOO_MANY_REQUESTS", null)).toBe(`${SUBMIT_ERROR_TEXTS.TOO_MANY_REQUESTS} Spróbuj ponownie za chwilę.`);
    expect(SUBMIT_ERROR_TEXTS.TOO_MANY_REQUESTS).not.toMatch(/\d/);
  });

  it("IMPORT_BUSY: z Retry-After i bez", () => {
    expect(submitErrorText("IMPORT_BUSY", 5)).toBe(`${SUBMIT_ERROR_TEXTS.IMPORT_BUSY} Spróbuj ponownie za ok. 5 s.`);
    expect(submitErrorText("IMPORT_BUSY", null)).toBe(`${SUBMIT_ERROR_TEXTS.IMPORT_BUSY} Spróbuj ponownie za chwilę.`);
    expect(revertErrorText("IMPORT_BUSY", 5)).toBe(`${REVERT_ERROR_TEXTS.IMPORT_BUSY} Spróbuj ponownie za ok. 5 s.`);
    expect(revertErrorText("IMPORT_BUSY", null)).toBe(`${REVERT_ERROR_TEXTS.IMPORT_BUSY} Spróbuj ponownie za chwilę.`);
  });

  it("SALON_READ_ONLY: stały tekst serwera zamiast naszego, bez doklejania", () => {
    expect(submitErrorText("SALON_READ_ONLY", null, "Panel tylko do odczytu")).toBe("Panel tylko do odczytu");
    expect(submitErrorText("SALON_READ_ONLY", null)).toBe(SUBMIT_ERROR_TEXTS.SALON_READ_ONLY);
  });

  it("sieć i 5xx: nie obiecują, że nic nie zapisano; wskazują »Dodaj« i mówią, że nie dodamy drugi raz", () => {
    for (const text of [SUBMIT_ERROR_TEXTS.NETWORK, SUBMIT_ERROR_TEXTS.SERVER]) {
      expect(text).toMatch(/nie wiemy, czy/);
      // Pod komunikatem są dwa przyciski: tekst wskazuje ten właściwy (recenzja #694, Mila).
      expect(text).toContain("Kliknij jeszcze raz »Dodaj« poniżej — nie dodamy nikogo drugi raz.");
      expect(text).not.toMatch(/tym przyciskiem/);
      expect(text).not.toMatch(/Nic nie zostało/);
    }
    // Sieć: bez sprzeczności „nie połączyło się, ale może zapisało” (recenzja #694, Mila).
    expect(SUBMIT_ERROR_TEXTS.NETWORK).toMatch(/^Połączenie z serwerem zerwało się/);
  });

  it("błąd kluczy kartoteki: bez „spróbuj ponownie” w tekście (przycisk stoi pod nim)", () => {
    expect(KEYS_ERROR_TEXT).not.toMatch(/spróbuj ponownie/i);
    expect(KEYS_ERROR_TEXT).toMatch(/Wczytana lista czeka — nie musisz jej wczytywać od nowa\.$/);
  });
});

describe("cofnięcie i podgląd: brzmienia z recenzji #693 i #697 (Mila)", () => {
  it("potwierdzenie cofnięcia: „do N”, zgody, zmiany w usuwanych kartach bez „Twoje”", () => {
    expect(revertConfirmText(184)).toBe(
      "Usuniemy z kartoteki klientki dodane tym importem (do 184). Zostaną te, które mają już wizyty, zgody albo inne dane. Zmiany w usuwanych kartach też znikną."
    );
    expect(revertConfirmText(184)).not.toMatch(/Twoje|zmieniałaś/);
  });

  it("wynik cofnięcia przy zerze usuniętych: bez „usunęliśmy 0”, odmiana dla 1 i wielu", () => {
    expect(revertDoneText(0, 3)).toBe(
      "Nie usunęliśmy żadnej karty: 3 klientki z tego importu mają wizyty albo inne dane i zostają w kartotece."
    );
    expect(revertDoneText(0, 1)).toBe(
      "Nie usunęliśmy żadnej karty: jedna karta z tego importu ma wizyty albo inne dane i zostaje w kartotece."
    );
    expect(revertDoneText(0, 3)).not.toMatch(/usunęliśmy 0/);
    expect(revertDoneText(5, 0)).toBe("Cofnęliśmy import: usunęliśmy 5 klientek.");
    expect(revertDoneText(181, 3)).toBe(
      "Cofnęliśmy import: usunęliśmy 181 klientek. 3 klientki zostają w kartotece, bo mają wizyty albo inne dane."
    );
  });

  it("nagłówek Duplikatów: rozbicie na kartotekę i plik, bez części z zerem", () => {
    expect(duplicatesHeadingText(10, 2)).toBe("Duplikaty: 12 (10 już w kartotece, 2 w pliku)");
    expect(duplicatesHeadingText(10, 0)).toBe("Duplikaty: 10 (10 już w kartotece)");
    expect(duplicatesHeadingText(0, 2)).toBe("Duplikaty: 2 (2 w pliku)");
    expect(duplicatesHeadingText(0, 0)).toBe("Duplikaty: 0");
  });
});
