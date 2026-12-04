import { describe, expect, it } from "vitest";
import type { RawImportRow } from "@/lib/client-import/columns";
import { buildExistingClientKeys } from "@/lib/client-import/normalize";
import { classifyImportRows } from "@/lib/client-import/rows";

let n = 1;
const row = (r: Omit<RawImportRow, "rowNumber">): RawImportRow => ({ rowNumber: ++n, ...r });

describe("classifyImportRows — pojedynczy wiersz", () => {
  it("happy path: polskie znaki, telefon i e-mail znormalizowane", () => {
    const { rows, counts } = classifyImportRows([
      row({ firstName: "Żaneta", lastName: "Łęcka-Ćwik", phone: "+48 600-700-800", email: " Zaneta@Example.PL " }),
    ]);
    expect(rows[0]).toMatchObject({
      status: "ready",
      client: {
        firstName: "Żaneta",
        lastName: "Łęcka-Ćwik",
        phone: "+48600700800",
        email: "zaneta@example.pl",
        notes: null,
      },
      keys: { phone: "+48600700800", email: "zaneta@example.pl" },
      errors: [],
      warnings: [],
      duplicateOfRow: null,
    });
    expect(counts).toMatchObject({ ready: 1, readyWithWarnings: 0, invalid: 0 });
  });

  it("„Imię i nazwisko”: pierwszy wyraz = imię, reszta = nazwisko; nadmiar spacji", () => {
    const { rows } = classifyImportRows([row({ fullName: "  Anna   Maria  Kowalska ", phone: "600700800" })]);
    expect(rows[0]?.client).toMatchObject({ firstName: "Anna", lastName: "Maria Kowalska" });
  });

  it("jeden wyraz → imię, nazwisko puste, uwaga „bez nazwiska”", () => {
    const { rows } = classifyImportRows([row({ fullName: "Ania", phone: "600700800" })]);
    expect(rows[0]).toMatchObject({ status: "ready", client: { firstName: "Ania", lastName: "" } });
    expect(rows[0]?.warnings).toContain("noLastName");
  });

  it("kolumny Imię/Nazwisko mają pierwszeństwo przed „Imię i nazwisko”", () => {
    const { rows } = classifyImportRows([row({ firstName: "Ola", fullName: "Inna Osoba", email: "ola@example.pl" })]);
    expect(rows[0]?.client).toMatchObject({ firstName: "Ola", lastName: "" });
  });

  it("zagraniczny numer → uwaga", () => {
    const { rows, counts } = classifyImportRows([row({ firstName: "Greta", phone: "+49 151 1234567" })]);
    expect(rows[0]).toMatchObject({ status: "ready", client: { phone: "+491511234567" } });
    expect(rows[0]?.warnings).toContain("foreignPhone");
    expect(counts.readyWithWarnings).toBe(1);
  });

  it("kryterium 5: „12345” bez e-maila → do poprawy", () => {
    const { rows } = classifyImportRows([row({ firstName: "Ewa", phone: "12345" })]);
    expect(rows[0]).toMatchObject({ status: "invalid", client: null, errors: ["unreadablePhone"] });
  });

  it("nieczytelny telefon, ale poprawny e-mail → zapis bez telefonu z uwagą", () => {
    const { rows } = classifyImportRows([row({ firstName: "Ewa", phone: "12345", email: "ewa@example.pl" })]);
    expect(rows[0]).toMatchObject({ status: "ready", client: { phone: null, email: "ewa@example.pl" } });
    expect(rows[0]?.warnings).toContain("phoneSkipped");
  });

  it("błędny e-mail nie odrzuca klientki", () => {
    const { rows } = classifyImportRows([row({ firstName: "Iza", phone: "600700800", email: "iza@" })]);
    expect(rows[0]).toMatchObject({ status: "ready", client: { email: null, phone: "+48600700800" } });
    expect(rows[0]?.warnings).toEqual(["noLastName", "emailSkipped"]);
  });

  it("samo imię bez kontaktu → do zapisu z uwagą", () => {
    const { rows } = classifyImportRows([row({ firstName: "Basia", lastName: "Z zeszytu" })]);
    expect(rows[0]).toMatchObject({ status: "ready", client: { phone: null, email: null } });
    expect(rows[0]?.warnings).toEqual(["noContact"]);
  });

  it.each([
    [{ lastName: "Nowak", phone: "600700800" }],
    [{ firstName: "   ", phone: "600700800" }],
    [{ fullName: " ", phone: "600700800" }],
  ])("brak imienia → do poprawy (%j)", (r) => {
    const { rows } = classifyImportRows([row(r)]);
    expect(rows[0]?.status).toBe("invalid");
    expect(rows[0]?.errors).toContain("missingFirstName");
  });

  it("limity 200 znaków na imię i nazwisko (granica)", () => {
    const ok = classifyImportRows([row({ firstName: "a".repeat(200), lastName: "b".repeat(200), phone: "600700800" })]);
    expect(ok.rows[0]?.status).toBe("ready");
    const bad = classifyImportRows([row({ firstName: "a".repeat(201), lastName: "b".repeat(201), phone: "600700800" })]);
    expect(bad.rows[0]).toMatchObject({ status: "invalid", errors: ["firstNameTooLong", "lastNameTooLong"] });
  });

  it("kody błędów i uwag nie zawierają wartości z wiersza", () => {
    const { rows } = classifyImportRows([row({ firstName: "Ewa", phone: "12345", email: "zly" })]);
    const text = JSON.stringify([rows[0]?.errors, rows[0]?.warnings]);
    expect(text).not.toContain("Ewa");
    expect(text).not.toContain("12345");
    expect(text).not.toContain("zly");
  });

  it("pusta lista", () => {
    expect(classifyImportRows([])).toEqual({
      rows: [],
      counts: { ready: 0, duplicateInFile: 0, duplicateExisting: 0, invalid: 0, readyWithWarnings: 0, notesSkipped: 0 },
    });
  });
});

describe("classifyImportRows — notatki", () => {
  it("bez oświadczenia notatka nie trafia do zapisu", () => {
    const { rows } = classifyImportRows([row({ firstName: "Ania", phone: "600700800", notes: "lubi kawę" })]);
    expect(rows[0]?.client?.notes).toBeNull();
    expect(rows[0]?.warnings).not.toContain("notesHealthSkipped");
  });

  it("kryterium 8: „uczulona na lateks” → klientka dodana, notatka pominięta, uwaga", () => {
    const { rows, counts } = classifyImportRows(
      [row({ firstName: "Ania", phone: "600700800", notes: "uczulona na lateks" })],
      { includeNotes: true }
    );
    expect(rows[0]).toMatchObject({ status: "ready", client: { notes: null } });
    expect(rows[0]?.warnings).toContain("notesHealthSkipped");
    expect(counts.notesSkipped).toBe(1);
  });

  it("„Aleksandra” w notatce trafia w filtr (zachowawczo)", () => {
    const { rows } = classifyImportRows(
      [row({ firstName: "Ola", phone: "600700800", notes: "siostra Aleksandry" })],
      { includeNotes: true }
    );
    expect(rows[0]?.client?.notes).toBeNull();
    expect(rows[0]?.warnings).toContain("notesHealthSkipped");
  });

  it("imię „Aleksandra” nie jest filtrowane (filtr tylko na notatce)", () => {
    const { rows } = classifyImportRows([row({ firstName: "Aleksandra", phone: "600700800" })], { includeNotes: true });
    expect(rows[0]).toMatchObject({ status: "ready", client: { firstName: "Aleksandra" } });
  });

  it("zwykła notatka zostaje", () => {
    const { rows } = classifyImportRows(
      [row({ firstName: "Ola", phone: "600700800", notes: "  kolor 7.1, rano  " })],
      { includeNotes: true }
    );
    expect(rows[0]?.client?.notes).toBe("kolor 7.1, rano");
  });

  it("notatka 1000 znaków zostaje, 1001 obcięta z uwagą", () => {
    const at = classifyImportRows([row({ firstName: "Ola", phone: "600700800", notes: "x".repeat(1000) })], {
      includeNotes: true,
    });
    expect(at.rows[0]?.client?.notes).toHaveLength(1000);
    expect(at.rows[0]?.warnings).not.toContain("notesTruncated");
    const over = classifyImportRows([row({ firstName: "Ola", phone: "600700800", notes: "x".repeat(1001) })], {
      includeNotes: true,
    });
    expect(over.rows[0]?.client?.notes).toHaveLength(1000);
    expect(over.rows[0]?.warnings).toContain("notesTruncated");
  });

  it("słowo o zdrowiu za limitem 1000 znaków też jest wyłapane", () => {
    const { rows } = classifyImportRows(
      [row({ firstName: "Ola", phone: "600700800", notes: `${"x".repeat(1000)} astma` })],
      { includeNotes: true }
    );
    expect(rows[0]?.client?.notes).toBeNull();
    expect(rows[0]?.warnings).toContain("notesHealthSkipped");
  });

  it("tryb serwera: za długa notatka → do poprawy", () => {
    const { rows } = classifyImportRows([row({ firstName: "Ola", phone: "600700800", notes: "x".repeat(1001) })], {
      includeNotes: true,
      notesOverflow: "invalid",
    });
    expect(rows[0]).toMatchObject({ status: "invalid", errors: ["notesTooLong"] });
  });
});

describe("classifyImportRows — duplikaty", () => {
  it("kryterium 6: ten sam numer dwa razy w pliku → drugi „Duplikat w pliku”", () => {
    const a = row({ firstName: "Ania", phone: "600 700 800" });
    const b = row({ firstName: "Anka", phone: "0048600700800" });
    const { rows, counts } = classifyImportRows([a, b]);
    expect(rows.map((r) => r.status)).toEqual(["ready", "duplicateInFile"]);
    expect(rows[1]?.duplicateOfRow).toBe(a.rowNumber);
    expect(counts).toMatchObject({ ready: 1, duplicateInFile: 1 });
  });

  it("ten sam e-mail bez względu na wielkość liter → duplikat w pliku", () => {
    const { rows } = classifyImportRows([
      row({ firstName: "Ania", email: "ania@example.pl" }),
      row({ firstName: "Ania", phone: "500600700", email: "ANIA@example.pl " }),
    ]);
    expect(rows[1]?.status).toBe("duplicateInFile");
  });

  it("kryterium 6: numer w kartotece zapisany ze spacjami → „Już w kartotece”", () => {
    const existing = buildExistingClientKeys([{ phone: "600 700 800", email: null }]);
    const { rows, counts } = classifyImportRows([row({ firstName: "Ania", phone: "+48600700800" })], { existing });
    expect(rows[0]?.status).toBe("duplicateExisting");
    expect(rows[0]?.client).not.toBeNull();
    expect(counts.duplicateExisting).toBe(1);
  });

  it("e-mail w kartotece innymi literami → „Już w kartotece”", () => {
    const existing = buildExistingClientKeys([{ email: "Ania@Example.pl" }]);
    const { rows } = classifyImportRows([row({ firstName: "Ania", email: "ania@example.pl" })], { existing });
    expect(rows[0]?.status).toBe("duplicateExisting");
  });

  it("ponowne wczytanie tego samego pliku nie dodaje nikogo", () => {
    const file = [
      row({ firstName: "Ania", phone: "600700800" }),
      row({ firstName: "Ola", email: "ola@example.pl" }),
    ];
    const first = classifyImportRows(file);
    const saved = first.rows.filter((r) => r.status === "ready").map((r) => r.client!);
    const existing = buildExistingClientKeys(saved);
    const second = classifyImportRows(file, { existing });
    expect(second.counts).toMatchObject({ ready: 0, duplicateExisting: 2 });
  });

  it("wiersz z kartoteki nie blokuje kolejnych jako duplikat w pliku (oba „Już w kartotece”)", () => {
    const existing = buildExistingClientKeys([{ phone: "600700800" }]);
    const { rows } = classifyImportRows(
      [row({ firstName: "A", phone: "600700800" }), row({ firstName: "B", phone: "600 700 800" })],
      { existing }
    );
    expect(rows.map((r) => r.status)).toEqual(["duplicateExisting", "duplicateExisting"]);
  });

  it("wiersz do poprawy nie rejestruje klucza — następny poprawny zostaje", () => {
    const { rows } = classifyImportRows([
      row({ lastName: "Bez imienia", phone: "600700800" }),
      row({ firstName: "Ania", phone: "600700800" }),
    ]);
    expect(rows.map((r) => r.status)).toEqual(["invalid", "ready"]);
  });

  it("dopasowanie po telefonie albo e-mailu (krzyżowo)", () => {
    const { rows } = classifyImportRows([
      row({ firstName: "Ania", phone: "600700800" }),
      row({ firstName: "Ola", email: "ola@example.pl" }),
      row({ firstName: "X", phone: "500600700", email: "ola@example.pl" }),
    ]);
    expect(rows[2]).toMatchObject({ status: "duplicateInFile", duplicateOfRow: rows[1]?.rowNumber });
  });

  it("ta sama osoba bez kontaktu → tylko uwaga „możliwy duplikat”", () => {
    const { rows, counts } = classifyImportRows([
      row({ firstName: "Basia", lastName: "Nowak" }),
      row({ fullName: "basia  NOWAK" }),
    ]);
    expect(rows.map((r) => r.status)).toEqual(["ready", "ready"]);
    expect(rows[0]?.warnings).not.toContain("possibleDuplicate");
    expect(rows[1]?.warnings).toContain("possibleDuplicate");
    expect(counts.ready).toBe(2);
  });
});
