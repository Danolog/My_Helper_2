/**
 * Teksty zaproszeń po imporcie klientek (spec PR-8 v2, sekcja 3 i 6.3).
 * Złote brzmienia A, B i D są wpisane w test w całości: zmiana A albo D
 * wymaga zgody Ryana, zmiana B zgody Mili — test ma wtedy świadomie czerwienieć.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isInviteKitShown } from "@/app/dashboard/clients/import/_components/ImportResultStep";
import {
  INVITE_CARD_TEMPLATE,
  INVITE_POST_TEMPLATE,
  INVITE_READ_ONLY_MESSAGE,
  PRIVACY_SENTENCE_TEMPLATE,
  inviteCardText,
  invitePostText,
  privacySentenceText,
} from "@/lib/client-import/invite-texts";
import type { ImportResult } from "@/lib/client-import/submit";
import { LEGAL_DOCUMENTS, isLegalPagePublished } from "@/lib/legal/documents";
import { ONLINE_BOOKING_UNAVAILABLE_MESSAGE } from "@/lib/salon-read-only";

const LINK = "https://example.test/s/salon-anna";

const GOLDEN_A =
  "Od dziś zapisujecie się do nas przez nowy kalendarz: https://example.test/s/salon-anna. Widzicie wolne terminy i umawiacie się o każdej porze. Umówione wizyty zostają bez zmian. Pytania? Piszcie śmiało.";
const GOLDEN_B = "Umów kolejną wizytę — zeskanuj kod telefonem.\n\nhttps://example.test/s/salon-anna";
const GOLDEN_D =
  "Dane naszych klientek i klientów (imię, nazwisko, telefon, e-mail, terminy i historia wizyt, notatki, a za zgodą klienta także informacje o alergiach) przechowujemy w aplikacji do rezerwacji MyHelper. Jej dostawca przetwarza te dane wyłącznie w naszym imieniu, na podstawie umowy powierzenia, i nie używa ich do własnych celów. Dane są przechowywane w Polsce (Google Cloud, Warszawa). E-maile wysyłane z aplikacji obsługuje firma Resend z USA, na podstawie decyzji Komisji Europejskiej o odpowiednim stopniu ochrony danych (EU-U.S. Data Privacy Framework). Pełna lista firm, które pomagają dostawcy aplikacji: https://example.test/podprocesorzy.";

describe("P8-4 — złote brzmienia A, B i D (spec sekcja 12 po „Zmianach v3.1”)", () => {
  it("A: wariant „do nas”, bez przypomnienia i bez nazwy aplikacji", () => {
    expect(invitePostText(LINK)).toBe(GOLDEN_A);
    expect(INVITE_POST_TEMPLATE).not.toMatch(/przypomn/i);
    expect(INVITE_POST_TEMPLATE).not.toContain("do mnie");
    expect(INVITE_POST_TEMPLATE).not.toContain("MyHelper");
  });

  it("B: zdanie bez „sama”, pusta linia i link; bez nazwy aplikacji", () => {
    expect(inviteCardText(LINK)).toBe(GOLDEN_B);
    expect(INVITE_CARD_TEMPLATE).not.toContain("sama");
    expect(INVITE_CARD_TEMPLATE).not.toContain("MyHelper");
  });

  it("D: brzmienie zatwierdzone przez Ryana", () => {
    expect(privacySentenceText("https://example.test")).toBe(GOLDEN_D);
  });

  it("komunikat trybu tylko do odczytu mówi do właścicielki, nie do klientki (Mila M-5 pkt 2)", () => {
    expect(INVITE_READ_ONLY_MESSAGE).toBe(
      "Rezerwacje online są wstrzymane, dopóki panel jest w trybie tylko do odczytu, więc nie pokazujemy zaproszeń. Wrócą tu, gdy panel znów będzie w pełni dostępny."
    );
    expect(INVITE_READ_ONLY_MESSAGE).not.toBe(ONLINE_BOOKING_UNAVAILABLE_MESSAGE);
  });
});

describe("P8-3 — podstawienie linku i originu", () => {
  it.each(["https://example.test", "https://example.test/", "https://example.test//"])(
    "origin %s: link do /podprocesorzy bez podwójnego ukośnika",
    (origin) => {
      expect(privacySentenceText(origin)).toBe(GOLDEN_D);
    }
  );

  it("żaden tekst nie zostawia nawiasów kwadratowych", () => {
    for (const text of [invitePostText(LINK), inviteCardText(LINK), privacySentenceText("https://example.test")]) {
      expect(text).not.toContain("[");
      expect(text).not.toContain("]");
    }
  });

  it("szablony mają dokładnie jedno miejsce na link", () => {
    expect(INVITE_POST_TEMPLATE.split("[link]")).toHaveLength(2);
    expect(INVITE_CARD_TEMPLATE.split("[link]")).toHaveLength(2);
    expect(PRIVACY_SENTENCE_TEMPLATE.split("[link do /podprocesorzy]")).toHaveLength(2);
  });

  it("adres ze znakami wzorca zamiany („$&”) wstawiany dosłownie", () => {
    expect(invitePostText("https://example.test/s/a$&b")).toContain("kalendarz: https://example.test/s/a$&b.");
  });
});

describe("P8-14 — link w D z rejestru dokumentów prawnych (Ryan R-3)", () => {
  it("strona podprocesorów jest opublikowana", () => {
    expect(isLegalPagePublished("subprocessors")).toBe(true);
  });

  it("ścieżka linku pochodzi z LEGAL_DOCUMENTS.subprocessors.href", () => {
    expect(privacySentenceText("https://example.test")).toContain(
      `https://example.test${LEGAL_DOCUMENTS.subprocessors.href}.`
    );
  });
});

describe("P8-5 — tekstu C nie ma w kodzie importu", () => {
  const DIRS = ["src/lib/client-import", "src/app/dashboard/clients/import"];
  const FORBIDDEN = ["Zapisy na wizyty są teraz pod linkiem", "Dzień dobry, tu"];

  function files(dir: string): string[] {
    return readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
      .filter((f) => /\.(ts|tsx)$/.test(f))
      .map((f) => `${dir}/${f.split("\\").join("/")}`);
  }

  it("żaden plik nie zawiera zdań tekstu C", () => {
    const all = DIRS.flatMap(files);
    expect(all).toContain("src/lib/client-import/invite-texts.ts");
    expect(all).toContain("src/app/dashboard/clients/import/_components/ImportInviteKit.tsx");
    const hits = all.filter((f) => {
      const source = readFileSync(join(process.cwd(), f), "utf8");
      return FORBIDDEN.some((phrase) => source.includes(phrase));
    });
    expect(hits).toEqual([]);
  });
});

describe("isInviteKitShown — warunek widoczności zaproszeń na kroku 6", () => {
  const base: ImportResult = {
    importId: "9a9a9a9a-1b1b-4c2c-8d3d-4e4e4e4e4e4e",
    added: 2,
    duplicates: 0,
    duplicateByName: 0,
    rejected: 0,
    notesSkipped: 0,
    rejectedRows: [],
    replayed: false,
    revertedAt: null,
  };

  it("dodano > 0: widoczne", () => {
    expect(isInviteKitShown(base)).toBe(true);
  });

  it("dodano 0: niewidoczne", () => {
    expect(isInviteKitShown({ ...base, added: 0, duplicates: 2 })).toBe(false);
  });

  it("powtórka niecofniętej paczki z dodanymi: widoczne", () => {
    expect(isInviteKitShown({ ...base, replayed: true, duplicateByName: null, notesSkipped: null })).toBe(true);
  });

  it("powtórka cofniętej paczki: niewidoczne", () => {
    expect(
      isInviteKitShown({
        ...base,
        replayed: true,
        duplicateByName: null,
        notesSkipped: null,
        revertedAt: "2026-12-03T10:00:00.000Z",
      })
    ).toBe(false);
  });
});
