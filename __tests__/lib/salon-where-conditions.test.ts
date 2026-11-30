/**
 * Testy helpera warunku salonu (./salon-where-conditions).
 *
 * Węzły atrap `eq`/`and` budowane wprost (jak zwracają je atrapy w testach
 * tras), pozostałe warunki (`sql`, `gte`, `or`) z prawdziwego drizzle-orm.
 * Helper ma przepuścić poprawny warunek salonu i złapać obejście: fragment
 * z OR, fragment spoza listy, nieczytelny fragment, nieznany węzeł.
 */
import { gte, or, sql } from "drizzle-orm";
import { describe, it, expect } from "vitest";
import { appointments, clients } from "@/lib/schema";
import {
  expectSalonCondition,
  fragmentText,
  salonEqualities,
  unevaluatedFragments,
  UNREADABLE_FRAGMENT,
} from "./salon-where-conditions";

const SALON_A = "salon-A";
const SALON_B = "salon-B";
const SALON_COLUMN = "clients.salon_id";
const SINCE = new Date("2026-11-01T00:00:00Z");
const STARTED_SINCE = '"appointments"."start_time" >= $1';

/** Węzły jak z atrap w testach tras. */
const eq = (column: unknown, value: unknown) => ({ op: "eq", column, value });
const and = (...conditions: unknown[]) => ({ op: "and", conditions });

describe("expectSalonCondition — przepuszcza poprawny warunek", () => {
  it("sama równość kolumny salonu", () => {
    expect(() =>
      expectSalonCondition(eq(clients.salonId, SALON_A), SALON_COLUMN, SALON_A),
    ).not.toThrow();
  });

  it("and z równością salonu i innymi równościami", () => {
    const where = and(eq(clients.salonId, SALON_A), eq(clients.email, "a@example.test"));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).not.toThrow();
  });

  it("and z fragmentem z allowedFragments", () => {
    const where = and(eq(clients.salonId, SALON_A), gte(appointments.startTime, SINCE));

    expect(() =>
      expectSalonCondition(where, SALON_COLUMN, SALON_A, { allowedFragments: [STARTED_SINCE] }),
    ).not.toThrow();
  });

  it("undefined w and (pomijane jak w prawdziwym and)", () => {
    const where = and(eq(clients.salonId, SALON_A), undefined);

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).not.toThrow();
  });
});

describe("expectSalonCondition — łapie obejście warunku salonu", () => {
  it("surowy sql z OR true obok poprawnej równości", () => {
    const where = and(eq(clients.salonId, SALON_A), sql`${clients.email} IS NULL OR true`);

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /fragmenty WHERE spoza allowedFragments/,
    );
  });

  it("sql z OR nie przechodzi, gdy dozwolony jest tylko jego początek", () => {
    const where = and(
      eq(clients.salonId, SALON_A),
      sql`${appointments.startTime} >= ${SINCE} OR true`,
    );

    expect(() =>
      expectSalonCondition(where, SALON_COLUMN, SALON_A, { allowedFragments: [STARTED_SINCE] }),
    ).toThrow(/fragmenty WHERE spoza allowedFragments/);
  });

  it("prawdziwe or() z równością salonu w środku — brak równości salonu na wierzchu", () => {
    const where = and(or(eq(clients.salonId, SALON_A) as never, sql`true`));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /równość salonu w WHERE/,
    );
  });

  it("prawdziwe or() obok poprawnej równości salonu", () => {
    const where = and(eq(clients.salonId, SALON_A), or(sql`true`, sql`false`));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /fragmenty WHERE spoza allowedFragments/,
    );
  });

  it("eq z surowym sql w wartości obok poprawnej równości salonu", () => {
    const where = and(eq(clients.salonId, SALON_A), eq(clients.email, sql`'x' OR true`));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /fragmenty WHERE spoza allowedFragments/,
    );
  });

  it("eq z surowym sql w kolumnie obok poprawnej równości salonu", () => {
    const where = and(eq(clients.salonId, SALON_A), eq(sql`true OR true`, 1));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /fragmenty WHERE spoza allowedFragments/,
    );
  });

  it("eq z obiektem spoza drizzle w wartości jest nieczytelny", () => {
    const where = and(eq(clients.salonId, SALON_A), eq(clients.email, { toString: () => "x" }));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /fragmenty WHERE spoza allowedFragments/,
    );
  });

  it("nieznany węzeł (np. or z atrapy) obok równości salonu", () => {
    const where = and(eq(clients.salonId, SALON_A), { op: "or", conditions: [sql`true`] });

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /fragmenty WHERE spoza allowedFragments/,
    );
  });

  it("fragment spoza allowedFragments (bez OR) też czerwony", () => {
    const where = and(eq(clients.salonId, SALON_A), gte(appointments.startTime, SINCE));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /fragmenty WHERE spoza allowedFragments/,
    );
  });

  it("nieczytelny fragment nie przechodzi, nawet wpisany na listę", () => {
    const broken = sql`${{
      getSQL: () => {
        throw new Error("nie do wyrenderowania");
      },
    }}`;
    const where = and(eq(clients.salonId, SALON_A), broken);

    expect(fragmentText(broken)).toBe(UNREADABLE_FRAGMENT);
    expect(() =>
      expectSalonCondition(where, SALON_COLUMN, SALON_A, {
        allowedFragments: [UNREADABLE_FRAGMENT],
      }),
    ).toThrow(/fragmenty WHERE spoza allowedFragments/);
  });

  it("cały WHERE jako surowy sql — brak równości salonu z atrapy", () => {
    const where = sql`${clients.salonId} = ${SALON_A} OR true`;

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow(
      /równość salonu w WHERE/,
    );
  });

  it("brak warunku", () => {
    expect(() => expectSalonCondition(undefined, SALON_COLUMN, SALON_A)).toThrow();
  });

  it("kolumna salonu porównana z innym salonem", () => {
    expect(() =>
      expectSalonCondition(eq(clients.salonId, SALON_B), SALON_COLUMN, SALON_A),
    ).toThrow();
  });

  it("salonId wołającego porównany z inną kolumną", () => {
    expect(() =>
      expectSalonCondition(eq(clients.id, SALON_A), SALON_COLUMN, SALON_A),
    ).toThrow();
  });

  it("dwie równości kolumny salonu (druga z innym salonem)", () => {
    const where = and(eq(clients.salonId, SALON_A), eq(clients.salonId, SALON_B));

    expect(() => expectSalonCondition(where, SALON_COLUMN, SALON_A)).toThrow();
  });
});

describe("części helpera", () => {
  it("fragmentText renderuje SQL z wartościami jako $n", () => {
    expect(fragmentText(gte(appointments.startTime, SINCE))).toBe(STARTED_SINCE);
    expect(fragmentText(sql`${clients.email} IS NULL OR true`)).toBe('"clients"."email" IS NULL OR true');
  });

  it("fragmentText: obiekt, który nie jest SQL, jest nieczytelny", () => {
    expect(fragmentText({ op: "or" })).toBe(UNREADABLE_FRAGMENT);
  });

  it("unevaluatedFragments zbiera fragmenty także z zagnieżdżonych and", () => {
    const fragment = sql`true`;
    const where = and(eq(clients.salonId, SALON_A), and(fragment, undefined));

    expect(unevaluatedFragments(where)).toEqual([fragment]);
    expect(unevaluatedFragments(undefined)).toEqual([]);
  });

  it("unevaluatedFragments renderuje eq z sql jak prawdziwe eq", () => {
    const where = and(eq(clients.salonId, SALON_A), eq(clients.email, sql`'x' OR true`));

    expect(unevaluatedFragments(where).map(fragmentText)).toEqual(['"clients"."email" = \'x\' OR true']);
  });

  it("unevaluatedFragments pomija eq kolumny z wartością, datą i inną kolumną", () => {
    const where = and(
      eq(clients.salonId, SALON_A),
      eq(clients.email, null),
      eq(appointments.startTime, SINCE),
      eq(appointments.clientId, clients.id),
    );

    expect(unevaluatedFragments(where)).toEqual([]);
  });

  it("salonEqualities pomija nieznane węzły zamiast brać je za eq", () => {
    const where = and(eq(clients.salonId, SALON_A), { op: "or", column: clients.salonId, value: SALON_A });

    expect(salonEqualities(where)).toEqual([{ column: SALON_COLUMN, value: SALON_A }]);
  });
});
