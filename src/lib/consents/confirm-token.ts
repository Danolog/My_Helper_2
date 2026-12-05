/**
 * Token potwierdzenia zgody gościa (`/potwierdz/<token>`).
 *
 * Surowy token istnieje tylko w pamięci żądania rezerwacji: trafia wyłącznie
 * do treści SMS-a wysłanego na numer, którego dotyczy zgoda. W bazie
 * (`client_consents.confirm_token`) leży jego skrót SHA-256, więc odczyt
 * tabeli (rola aplikacji, kopia zapasowa, panel) nie daje linku, którym
 * dałoby się potwierdzić cudzą zgodę „jako klient”.
 *
 * Wyszukiwanie po skrócie (równość na indeksie unikalnym) nie wymaga
 * porównania stałego w czasie: czas odpowiedzi zależy co najwyżej od skrótu,
 * a ze skrótu nie da się odtworzyć tokenu (256 losowych bitów).
 */
import { createHash, randomBytes } from "node:crypto";
import { CONSENT_CONFIRM_TOKEN_PATTERN } from "./constants";

/** Długość tokenu w bajtach (base64url: 43 znaki). */
const CONFIRM_TOKEN_BYTES = 32;

/** Nowy surowy token potwierdzenia: 256 losowych bitów z generatora kryptograficznego. */
export function generateConfirmToken(): string {
  return randomBytes(CONFIRM_TOKEN_BYTES).toString("base64url");
}

/**
 * Skrót tokenu do zapisu i wyszukiwania: SHA-256 w base64url. Ma ten sam
 * kształt co token (43 znaki), więc CHECK formatu kolumny obejmuje oba.
 */
export function hashConfirmToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("base64url");
}

/** Czy napis ma kształt tokenu potwierdzenia (sprawdzane przed bazą). */
export function isConfirmTokenShape(token: unknown): token is string {
  return typeof token === "string" && CONSENT_CONFIRM_TOKEN_PATTERN.test(token);
}
