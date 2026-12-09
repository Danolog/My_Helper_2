/**
 * Teksty trybu tylko do odczytu zgodne z regulaminem pkt 12.9: „dane salonu zostają”,
 * bez obietnicy „dane są bezpieczne”.
 */
import { describe, expect, it } from "vitest";
import { READ_ONLY_BANNER_TEXT, salonReadOnlyMessage } from "@/lib/salon-read-only";

describe("teksty trybu tylko do odczytu", () => {
  it("baner: dane salonu zostają, bez „bezpieczne”", () => {
    expect(READ_ONLY_BANNER_TEXT).toMatch(/Dane salonu zostają/);
    expect(READ_ONLY_BANNER_TEXT).not.toMatch(/bezpieczn/i);
  });

  it("komunikat zapisu (personel): dane salonu zostają, bez „bezpieczne”", () => {
    const message = salonReadOnlyMessage("expired", "staff");
    expect(message).toMatch(/Dane salonu zostają/);
    expect(message).not.toMatch(/bezpieczn/i);
  });
});
