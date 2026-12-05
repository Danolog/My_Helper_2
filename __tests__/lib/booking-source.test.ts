import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BOOKING_SOURCES,
  BOOKING_SOURCE_PARAM,
  BOOKING_SOURCE_VALUES,
  bookingSourceField,
  bookingSourceFromSearch,
  bookingSourceLabel,
  isBookingSource,
  parseBookingSource,
  withBookingSource,
} from "@/lib/booking-source";
import { appointments } from "@/lib/schema";

describe("lista źródeł rezerwacji", () => {
  it("zawiera kanały z planu: link, QR, Google, Instagram, okienko, post, krąg, miasto, bon", () => {
    for (const v of ["link", "qr", "google", "instagram", "okienko", "post", "krag", "miasto", "bon"]) {
      expect(BOOKING_SOURCE_VALUES).toContain(v);
    }
  });

  it("wartości unikalne, małe litery ASCII (bez kodowania w adresie), etykiety po polsku niepuste", () => {
    expect(new Set(BOOKING_SOURCE_VALUES).size).toBe(BOOKING_SOURCE_VALUES.length);
    for (const { value, label } of BOOKING_SOURCES) {
      expect(value).toMatch(/^[a-z]+$/);
      expect(label.trim().length).toBeGreaterThan(0);
      expect(bookingSourceLabel(value)).toBe(label);
    }
  });

  it("parametr adresu nazywa się zrodlo", () => {
    expect(BOOKING_SOURCE_PARAM).toBe("zrodlo");
  });

  it("CHECK w schemacie wizyt ma dokładnie wartości z listy (jedno źródło prawdy)", () => {
    const check = getTableConfig(appointments).checks.find((c) => c.name === "appointments_booking_source_valid");
    expect(check).toBeDefined();
    const sqlText = new PgDialect().sqlToQuery(check!.value).sql;
    const quoted = [...sqlText.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(quoted).toEqual([...BOOKING_SOURCE_VALUES]);
  });
});

describe("parseBookingSource", () => {
  it("wartość z listy → ta sama wartość", () => {
    expect(parseBookingSource("instagram")).toBe("instagram");
    expect(parseBookingSource("qr")).toBe("qr");
  });

  it("wielkość liter i spacje na brzegach bez znaczenia", () => {
    expect(parseBookingSource(" Instagram ")).toBe("instagram");
    expect(parseBookingSource("QR")).toBe("qr");
  });

  it.each([
    ["nieznana wartość", "tiktok"],
    ["pusty tekst", ""],
    ["same spacje", "   "],
    ["identyfikator reklamowy", "fbclid=IwAR123"],
    ["bardzo długi tekst", "instagram".repeat(50)],
    ["wstrzyknięcie SQL", "instagram' OR '1'='1"],
  ])("%s → null", (_name, value) => {
    expect(parseBookingSource(value)).toBeNull();
  });

  it.each([undefined, null, 1, true, ["instagram"], { v: "instagram" }])("nie-tekst (%j) → null", (value) => {
    expect(parseBookingSource(value)).toBeNull();
  });

  it("isBookingSource: tylko dokładna wartość z listy", () => {
    expect(isBookingSource("bon")).toBe(true);
    expect(isBookingSource("Bon")).toBe(false);
    expect(isBookingSource(null)).toBe(false);
  });
});

describe("bookingSourceFromSearch", () => {
  it("czyta ?zrodlo= z tekstu adresu i z URLSearchParams", () => {
    expect(bookingSourceFromSearch("?zrodlo=google&motyw=granat")).toBe("google");
    expect(bookingSourceFromSearch(new URLSearchParams("zrodlo=bon"))).toBe("bon");
  });

  it("brak parametru albo wartość spoza listy → null", () => {
    expect(bookingSourceFromSearch("")).toBeNull();
    expect(bookingSourceFromSearch("?deposit=success")).toBeNull();
    expect(bookingSourceFromSearch("?zrodlo=spam")).toBeNull();
  });
});

describe("withBookingSource", () => {
  it("dopisuje źródło do adresu bez parametrów", () => {
    expect(withBookingSource("/salons/abc/book", "instagram")).toBe("/salons/abc/book?zrodlo=instagram");
  });

  it("zachowuje istniejące parametry i nadpisuje stare źródło", () => {
    expect(withBookingSource("/salons/abc?motyw=granat&zrodlo=qr", "post")).toBe(
      "/salons/abc?motyw=granat&zrodlo=post",
    );
  });

  it("bez źródła — adres bez zmian", () => {
    expect(withBookingSource("/salons/abc/book", null)).toBe("/salons/abc/book");
  });
});

describe("bookingSourceField (pole żądania)", () => {
  const schema = z.object({ bookingSource: bookingSourceField });

  it("wartość z listy przechodzi", () => {
    expect(schema.parse({ bookingSource: "krag" }).bookingSource).toBe("krag");
  });

  it("wartość spoza listy i nie-tekst → null, bez błędu walidacji", () => {
    expect(schema.safeParse({ bookingSource: "x".repeat(500) })).toMatchObject({ success: true, data: { bookingSource: null } });
    expect(schema.safeParse({ bookingSource: 42 })).toMatchObject({ success: true, data: { bookingSource: null } });
  });

  it("brak pola → brak źródła", () => {
    expect(schema.parse({}).bookingSource ?? null).toBeNull();
  });
});
