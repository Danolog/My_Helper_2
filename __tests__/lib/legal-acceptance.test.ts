/**
 * Reguła akceptacji regulaminu i umowy powierzenia przy zakładaniu salonu.
 *
 * Funkcje przyjmują stan (flagę i rejestr) jako parametry, więc test sprawdza
 * prawdziwą regułę przy obu wartościach flagi bez atrapy modułu dokumentów.
 */
import { describe, it, expect, expectTypeOf, vi } from "vitest";
import {
  LEGAL_ACCEPTANCE_REQUIRED_CODE,
  LegalDocumentsConfigError,
  checkLegalAcceptance,
  recordLegalAcceptances,
  requiredLegalVersions,
  type FormLegalAcceptanceSource,
  type LegalAcceptanceSource,
} from "@/lib/legal/acceptance";
import { LEGAL_DOCS_PUBLISHED, LEGAL_DOCUMENTS, type LegalDocuments } from "@/lib/legal/documents";
import { legalAcceptances } from "@/lib/schema";
import type { DbTx } from "@/lib/server/repository";

const TERMS_V = "2026-12-01";
const DPA_V = "2026-12-02";
const VERSIONED: LegalDocuments = {
  ...LEGAL_DOCUMENTS,
  terms: { ...LEGAL_DOCUMENTS.terms, version: TERMS_V },
  dpa: { ...LEGAL_DOCUMENTS.dpa, version: DPA_V },
};
const REQUIRED = { terms: TERMS_V, dpa: DPA_V };

describe("requiredLegalVersions", () => {
  it("wartości domyślne to flaga i rejestr z modułu", () => {
    expect(requiredLegalVersions()).toEqual(requiredLegalVersions(LEGAL_DOCS_PUBLISHED, LEGAL_DOCUMENTS));
  });

  it("flaga wyłączona przy rejestrze z modułu (dokumenty nieopublikowane) → akceptacja nie obowiązuje", () => {
    expect(requiredLegalVersions(false, LEGAL_DOCUMENTS)).toBeNull();
  });

  it("flaga wyłączona → null także przy ustalonych wersjach", () => {
    expect(requiredLegalVersions(false, VERSIONED)).toBeNull();
  });

  it("flaga włączona i obie wersje → bieżące wersje regulaminu i DPA", () => {
    expect(requiredLegalVersions(true, VERSIONED)).toEqual(REQUIRED);
  });

  it.each([
    ["terms", { ...VERSIONED, terms: { ...VERSIONED.terms, version: null } }],
    ["dpa", { ...VERSIONED, dpa: { ...VERSIONED.dpa, version: null } }],
  ] as const)("flaga włączona, %s bez wersji → błąd konfiguracji (rejestracja zablokowana)", (doc, docs) => {
    expect(() => requiredLegalVersions(true, docs)).toThrow(LegalDocumentsConfigError);
    expect(() => requiredLegalVersions(true, docs)).toThrow(doc);
  });
});

describe("checkLegalAcceptance", () => {
  it("akceptacja nie obowiązuje → ok bez wpisów, pola z żądania ignorowane", () => {
    expect(checkLegalAcceptance({}, null)).toEqual({ ok: true, acceptance: null });
    expect(
      checkLegalAcceptance({ termsVersion: "x", dpaVersion: "y", acceptanceSource: "registration" }, null)
    ).toEqual({ ok: true, acceptance: null });
  });

  it("obie bieżące wersje i źródło → akceptacja do zapisu", () => {
    expect(
      checkLegalAcceptance({ termsVersion: TERMS_V, dpaVersion: DPA_V, acceptanceSource: "create_salon" }, REQUIRED)
    ).toEqual({ ok: true, acceptance: { versions: REQUIRED, source: "create_salon" } });
  });

  it("brak obu wersji → odmowa z polami regulaminu i DPA oraz wymaganymi wersjami", () => {
    const r = checkLegalAcceptance({ acceptanceSource: "registration" }, REQUIRED);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.body.code).toBe(LEGAL_ACCEPTANCE_REQUIRED_CODE);
    expect(Object.keys(r.body.details).sort()).toEqual(["dpaVersion", "termsVersion"]);
    expect(r.body.requiredVersions).toEqual(REQUIRED);
  });

  it.each([
    ["tylko regulamin", { termsVersion: TERMS_V }, ["dpaVersion"]],
    ["tylko DPA", { dpaVersion: DPA_V }, ["termsVersion"]],
    ["nieaktualny regulamin", { termsVersion: "2026-01-01", dpaVersion: DPA_V }, ["termsVersion"]],
    ["nieaktualna DPA", { termsVersion: TERMS_V, dpaVersion: "2026-01-01" }, ["dpaVersion"]],
    ["wersje zamienione miejscami", { termsVersion: DPA_V, dpaVersion: TERMS_V }, ["dpaVersion", "termsVersion"]],
    ["wersja z białym znakiem", { termsVersion: ` ${TERMS_V}`, dpaVersion: DPA_V }, ["termsVersion"]],
  ])("%s → odmowa wskazująca pole", (_n, versions, fields) => {
    const r = checkLegalAcceptance({ ...versions, acceptanceSource: "registration" }, REQUIRED);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.body.details).sort()).toEqual(fields);
  });

  it("bieżące wersje bez źródła → odmowa", () => {
    const r = checkLegalAcceptance({ termsVersion: TERMS_V, dpaVersion: DPA_V }, REQUIRED);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.body.details)).toEqual(["acceptanceSource"]);
  });
});

describe("recordLegalAcceptances", () => {
  it("dwa wpisy (regulamin, DPA) z kontem, salonem, wersją i źródłem; czas nadaje baza", async () => {
    const values = vi.fn().mockResolvedValue(undefined);
    const insert = vi.fn(() => ({ values }));
    const tx = { insert } as unknown as DbTx;

    const ids = await recordLegalAcceptances(tx, {
      salonId: "salon-1",
      userId: "user-1",
      acceptance: { versions: REQUIRED, source: "registration" },
    });

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(legalAcceptances);
    expect(values).toHaveBeenCalledWith([
      { salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_V, source: "registration" },
      { salonId: "salon-1", userId: "user-1", document: "dpa", version: DPA_V, source: "registration" },
    ]);
    expect(ids).toEqual([]);
  });

  it("zakup planu (checkout) bez wersji DPA: jeden wpis regulaminu, bez DPA; zwraca id wpisu", async () => {
    const returning = vi.fn().mockResolvedValue([{ id: "acc-1", document: "terms" }]);
    const values = vi.fn(() => ({ returning }));
    const insert = vi.fn(() => ({ values }));
    const tx = { insert } as unknown as DbTx;

    const ids = await recordLegalAcceptances(tx, {
      salonId: "salon-1",
      userId: "user-1",
      acceptance: { source: "checkout", termsVersion: TERMS_V },
    });

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(legalAcceptances);
    expect(values).toHaveBeenCalledWith([
      { salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_V, source: "checkout" },
    ]);
    expect(returning).toHaveBeenCalledWith({ id: legalAcceptances.id, document: legalAcceptances.document });
    expect(ids).toEqual(["acc-1"]);
  });

  it("zakup planu (checkout) z wersją DPA: dwa wpisy (regulamin, DPA) w jednym insercie, źródło checkout; id regulaminu pierwsze bez względu na kolejność RETURNING", async () => {
    const returning = vi.fn().mockResolvedValue([
      { id: "acc-dpa", document: "dpa" },
      { id: "acc-terms", document: "terms" },
    ]);
    const values = vi.fn(() => ({ returning }));
    const insert = vi.fn(() => ({ values }));
    const tx = { insert } as unknown as DbTx;

    const ids = await recordLegalAcceptances(tx, {
      salonId: "salon-1",
      userId: "user-1",
      acceptance: { source: "checkout", termsVersion: TERMS_V, dpaVersion: DPA_V },
    });

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(legalAcceptances);
    expect(values).toHaveBeenCalledWith([
      { salonId: "salon-1", userId: "user-1", document: "terms", version: TERMS_V, source: "checkout" },
      { salonId: "salon-1", userId: "user-1", document: "dpa", version: DPA_V, source: "checkout" },
    ]);
    expect(ids).toEqual(["acc-terms", "acc-dpa"]);
  });

  it("checkout: brak wiersza regulaminu w RETURNING → pusta lista (trasa odmawia 500 bez Stripe)", async () => {
    const tx = {
      insert: () => ({ values: () => ({ returning: () => Promise.resolve([{ id: "acc-dpa", document: "dpa" }]) }) }),
    } as unknown as DbTx;
    const ids = await recordLegalAcceptances(tx, {
      salonId: "s",
      userId: "u",
      acceptance: { source: "checkout", termsVersion: TERMS_V, dpaVersion: DPA_V },
    });
    expect(ids).toEqual([]);
  });

  it("checkout: błąd zapisu leci do wołającego", async () => {
    const tx = {
      insert: () => ({ values: () => ({ returning: () => Promise.reject(new Error("db")) }) }),
    } as unknown as DbTx;
    await expect(
      recordLegalAcceptances(tx, {
        salonId: "s",
        userId: "u",
        acceptance: { source: "checkout", termsVersion: TERMS_V },
      })
    ).rejects.toThrow("db");
  });

  it("checkout jest źródłem rejestru, ale nie źródłem formularza zakładania salonu", () => {
    expectTypeOf<"checkout">().toMatchTypeOf<LegalAcceptanceSource>();
    expectTypeOf<FormLegalAcceptanceSource>().toEqualTypeOf<"registration" | "create_salon">();
    const twoDocumentsAsCheckout = {
      salonId: "s",
      userId: "u",
      // @ts-expect-error checkout zapisuje sam regulamin (termsVersion), bez wersji DPA
      acceptance: { versions: REQUIRED, source: "checkout" },
    } satisfies Parameters<typeof recordLegalAcceptances>[1];
    expect(twoDocumentsAsCheckout.acceptance.source).toBe("checkout");
  });

  it("błąd zapisu leci do wołającego (cofa jego transakcję)", async () => {
    const tx = {
      insert: () => ({ values: () => Promise.reject(new Error("db")) }),
    } as unknown as DbTx;
    await expect(
      recordLegalAcceptances(tx, {
        salonId: "s",
        userId: "u",
        acceptance: { versions: REQUIRED, source: "registration" },
      })
    ).rejects.toThrow("db");
  });
});
