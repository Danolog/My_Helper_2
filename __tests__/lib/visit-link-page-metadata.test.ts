// @vitest-environment node
/**
 * W4: metadane strony `/w/<token>` są stałe — bez danych wizyty i salonu,
 * bez og:image (podgląd linku w komunikatorze nie zdradza terminu ani salonu),
 * robots index: false.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers()) }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/visit-link-view", () => ({
  VISIT_LINK_INVALID_MESSAGE: "x",
  VISIT_LINK_RATE_LIMIT_MESSAGE: "y",
  isVisitLinkIpBlocked: vi.fn(),
  logVisitLinkEvent: vi.fn(),
  lookupVisitLink: vi.fn(),
  recordVisitLinkFailure: vi.fn(),
  visitViewRateLimit: { check: vi.fn() },
}));
vi.mock("@/app/w/[token]/_components/cancel-visit", () => ({ CancelVisit: () => null }));

import { metadata } from "@/app/w/[token]/page";
import * as pageModule from "@/app/w/[token]/page";

const TITLE = "Twoja wizyta — MyHelper";

describe("/w/[token] — metadane (W4)", () => {
  it("stały tytuł absolutny i opis bez danych", () => {
    expect(metadata.title).toEqual({ absolute: TITLE });
    expect(metadata.description).toBe("Szczegóły wizyty w salonie.");
  });

  it("robots: index false, follow false (także googleBot)", () => {
    expect(metadata.robots).toMatchObject({ index: false, follow: false, googleBot: { index: false, follow: false } });
  });

  it("openGraph i twitter: tylko stały tytuł i opis, bez obrazów", () => {
    const og = metadata.openGraph as Record<string, unknown>;
    const tw = metadata.twitter as Record<string, unknown>;
    expect(og.title).toBe(TITLE);
    expect(tw.title).toBe(TITLE);
    expect(og).not.toHaveProperty("images");
    expect(tw).not.toHaveProperty("images");
    expect(og).not.toHaveProperty("url");
    expect(tw.card).toBe("summary");
  });

  it("metadane statyczne — strona nie eksportuje generateMetadata (zależnego od tokenu)", () => {
    expect(pageModule).not.toHaveProperty("generateMetadata");
  });
});
