// @vitest-environment node
// Portal klientki nie pokazuje notatek personelu ani historii zabiegu
// (ADR-002 §2.5): martwe karty usunięte, strona ich nie importuje,
// a trasa szczegółu wizyty nie zwraca kluczy notes i treatment.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const PAGE_DIR = path.join(ROOT, "src/app/(client)/appointments/[id]");
const ROUTE = path.join(ROOT, "src/app/api/client/appointments/[id]/route.ts");

function stripComments(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, before: string) => before + blank(m.slice(before.length)));
}

describe("portal klientki: bez notatek personelu i historii zabiegu", () => {
  it("pliki kart notatek nie istnieją", () => {
    expect(fs.existsSync(path.join(PAGE_DIR, "_components/appointment-notes-card.tsx"))).toBe(false);
    expect(fs.existsSync(path.join(PAGE_DIR, "_components/treatment-notes-card.tsx"))).toBe(false);
  });

  it("strona szczegółu wizyty nie importuje komponentów notatek ani historii zabiegu", () => {
    const code = stripComments(fs.readFileSync(path.join(PAGE_DIR, "page.tsx"), "utf8"));
    expect(code).not.toMatch(/notes-card|NotesCard|TreatmentInfo|treatment/i);
  });

  it("typy strony nie niosą pól notes ani treatment", () => {
    const code = stripComments(fs.readFileSync(path.join(PAGE_DIR, "_types.ts"), "utf8"));
    expect(code).not.toMatch(/\bnotes\b|\btreatment\b|TreatmentInfo/);
  });

  it("trasa szczegółu wizyty nie zwraca kluczy notes ani treatment", () => {
    const code = stripComments(fs.readFileSync(ROUTE, "utf8"));
    expect(code).not.toMatch(/^\s*(notes|treatment)\s*:/m);
    expect(code).not.toMatch(/treatmentHistory/);
  });
});
