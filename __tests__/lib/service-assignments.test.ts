/**
 * findSoleActiveProviderId — zapytanie o jedynego wykonawcę musi wykluczać
 * obie wartości roli recepcji ("receptionist" ze starszych danych i "reception"
 * z formularza), inaczej recepcja przejmuje usługi salonu (review PR #674, B1).
 */
import { describe, it, expect } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import {
  NON_PROVIDER_ROLES,
  findSoleActiveProviderId,
  type SalonTx,
} from "@/lib/server/service-assignments";

function fakeTx(rows: { id: string }[]) {
  const captured: { where?: SQL } = {};
  const chain = {
    from: () => chain,
    where: (condition: SQL) => {
      captured.where = condition;
      return chain;
    },
    limit: async () => rows,
  };
  const tx = { select: () => chain } as unknown as SalonTx;
  return { tx, captured };
}

describe("findSoleActiveProviderId", () => {
  it("wyklucza obie wartości roli recepcji w zapytaniu", async () => {
    const { tx, captured } = fakeTx([{ id: "e-1" }]);

    await findSoleActiveProviderId(tx, "salon-a");

    const { sql, params } = new PgDialect().sqlToQuery(captured.where as SQL);
    expect(sql).toContain("not in");
    expect(params).toEqual(expect.arrayContaining(["receptionist", "reception"]));
    expect([...NON_PROVIDER_ROLES].sort()).toEqual(["reception", "receptionist"]);
  });

  it("zwraca id jedynego wykonawcy, null przy 0 i 2+", async () => {
    expect(await findSoleActiveProviderId(fakeTx([{ id: "e-1" }]).tx, "s")).toBe("e-1");
    expect(await findSoleActiveProviderId(fakeTx([]).tx, "s")).toBeNull();
    expect(
      await findSoleActiveProviderId(fakeTx([{ id: "a" }, { id: "b" }]).tx, "s")
    ).toBeNull();
  });
});
