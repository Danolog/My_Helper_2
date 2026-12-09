/**
 * SEC-A4b-1 na PRAWDZIWYM Postgresie: zmiana adresu e-mail na karcie przez
 * `PUT /api/clients/[id]` przy zdjęciu czekającym na decyzję.
 *
 * Dowody:
 * a) zmiana adresu przy oczekującym linku → link nieważny, wiadomość na POPRZEDNI adres
 *    (bez tokenu i bez linku do zdjęcia);
 * b) zdjęcie bez linku (jeszcze nie wysłanego) też daje wiadomość na poprzedni adres;
 * c) bez wiadomości: ten sam adres (inna wielkość liter), zmiana innych pól, karta bez
 *    zdjęć, zdjęcie z decyzją, karta bez poprzedniego adresu.
 *
 * Mocki: sesja, kontekst salonu, logger, `sendEmail`. `@/lib/db` → pula testu.
 * Uruchomienie: `pnpm test:pg` (CI). Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const ctl = vi.hoisted(() => ({ salonId: "", userId: "", sendEmail: vi.fn() }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/server/system/db-system", () => ({
  get dbSystem() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/auth-middleware", () => ({
  requireAuth: async () => ({ user: { id: ctl.userId } }),
  isAuthError: () => false,
}));
vi.mock("@/lib/salon-context", () => ({
  getSalonContext: async () => ({ salonId: ctl.salonId, role: "owner", employeeId: null, userId: ctl.userId }),
  hasFeatureAccess: async () => false,
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() } }));
vi.mock("@/lib/email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email")>()),
  sendEmail: (...a: unknown[]) => ctl.sendEmail(...a),
}));

import * as route from "@/app/api/clients/[id]/route";
import { consentContactHash } from "@/lib/consents/contact";
import { resetRecipientLimitsForTests } from "@/lib/email-recipient-limit";
import { clients, salons, user, visitPhotos } from "@/lib/schema";
import { decidePhotoLink, openPhotoLink } from "@/lib/visit-photos/public-link";
import { issuePhotoConsentLink, refusePhotoByStaff } from "@/lib/visit-photos/consents";
import { PHOTO_RECIPIENT_STATEMENT_VERSION } from "@/lib/visit-photos/staff-statements";
import { createMockRequest, createRouteParams, parseResponse } from "../api/helpers";

const suite = h ? describe : describe.skip;

const RUN = randomUUID().slice(0, 8);
const OWNER = `it-sec-a4b1-${RUN}`;
const HASH = "0123456789abcdef".repeat(4);
const OLD = "klientka@example.invalid";
const ISSUER = { actorUserId: OWNER, recipientConfirmed: true, statementVersion: PHOTO_RECIPIENT_STATEMENT_VERSION } as const;
let salonId = "";

const put = async (clientId: string, body: unknown) =>
  parseResponse<Record<string, unknown>>(
    await route.PUT(
      createMockRequest(`http://localhost/api/clients/${clientId}`, { method: "PUT", body }),
      createRouteParams(clientId)
    )
  );

async function newCard(email: string | null = OLD): Promise<string> {
  const [card] = await h!.db
    .insert(clients)
    .values({ salonId, firstName: "IT", lastName: `SEC-${RUN}`, email })
    .returning({ id: clients.id });
  return card!.id;
}

async function newPhoto(clientId: string): Promise<string> {
  // 0040: skrót adresu karty z chwili zdjęcia (jak createVisitPhoto).
  const [card] = await h!.db.select({ email: clients.email }).from(clients).where(eq(clients.id, clientId));
  const [row] = await h!.db
    .insert(visitPhotos)
    .values({
      salonId,
      clientId,
      objectName: `${salonId}/${randomUUID()}.jpg`,
      contentHash: HASH,
      clientEmailHash: consentContactHash("email", card?.email),
    })
    .returning({ id: visitPhotos.id });
  return row!.id;
}

/** Adresy, na które poszły wiadomości o zmianie adresu karty. */
function noticeRecipients(): string[] {
  return ctl.sendEmail.mock.calls
    .map((c) => c[0] as { to: string; subject: string })
    .filter((msg) => msg.subject.includes("zmiana adresu e-mail"))
    .map((msg) => msg.to);
}

suite("SEC-A4b-1: zmiana adresu na karcie przy zdjęciu czekającym na decyzję", () => {
  beforeAll(async () => {
    await h!.db.insert(user).values({ id: OWNER, name: "IT SEC A4b1", email: `${OWNER}@example.invalid` });
    const [s] = await h!.db.insert(salons).values({ name: `IT SEC A4b1 ${RUN}`, ownerId: OWNER, phone: "500600700" }).returning();
    salonId = s!.id;
  });

  afterAll(async () => {
    if (!h) return;
    try {
      if (salonId) await h.db.delete(salons).where(eq(salons.id, salonId));
      await h.db.delete(user).where(eq(user.id, OWNER));
    } finally {
      await h.end();
    }
  });

  beforeEach(() => {
    ctl.salonId = salonId;
    ctl.userId = OWNER;
    ctl.sendEmail.mockReset().mockResolvedValue({ success: true });
    // Wspólny limit wiadomości na odbiorcę (3/h): testy piszą wielokrotnie na ten sam adres.
    resetRecipientLimitsForTests();
    vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("a) oczekujący link: podmiana adresu → link nieważny, wiadomość na poprzedni adres bez tokenu", async () => {
    const clientId = await newCard();
    const photoId = await newPhoto(clientId);
    const { token } = await issuePhotoConsentLink(salonId, photoId, ISSUER);

    const res = await put(clientId, { email: "personel@example.invalid" });
    expect(res.status).toBe(200);
    expect(noticeRecipients()).toEqual([OLD]);
    const notice = ctl.sendEmail.mock.calls[0]![0] as { html: string; subject: string };
    expect(notice.html).not.toContain(token);
    expect(notice.html).not.toContain("/zdjecie");
    expect(notice.html).not.toContain("personel@example.invalid");

    await expect(openPhotoLink(token)).resolves.toEqual({ status: "invalid" });
    await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toEqual({ status: "invalid" });
    await refusePhotoByStaff(salonId, photoId, OWNER);
  });

  it("b) zdjęcie bez wysłanego linku: wiadomość na poprzedni adres; usunięcie adresu też", async () => {
    const clientId = await newCard();
    const photoId = await newPhoto(clientId);
    expect((await put(clientId, { email: null })).status).toBe(200);
    expect(noticeRecipients()).toEqual([OLD]);
    await refusePhotoByStaff(salonId, photoId, OWNER);
  });

  it("c) bez wiadomości: ten sam adres, inne pola, karta bez zdjęć, zdjęcie z decyzją, karta bez adresu", async () => {
    const withPhoto = await newCard();
    const pending = await newPhoto(withPhoto);
    expect((await put(withPhoto, { email: "KLIENTKA@Example.invalid" })).status).toBe(200);
    expect((await put(withPhoto, { notes: "notatka" })).status).toBe(200);
    expect(noticeRecipients()).toEqual([]);
    await refusePhotoByStaff(salonId, pending, OWNER);

    const noPhotos = await newCard();
    expect((await put(noPhotos, { email: "inny@example.invalid" })).status).toBe(200);

    const decidedCard = await newCard();
    const decidedPhoto = await newPhoto(decidedCard);
    const { token } = await issuePhotoConsentLink(salonId, decidedPhoto, ISSUER);
    await expect(decidePhotoLink(token, ["zdjecie_karta"])).resolves.toMatchObject({ status: "decided" });
    ctl.sendEmail.mockClear();
    expect((await put(decidedCard, { email: "inny@example.invalid" })).status).toBe(200);

    const noEmailCard = await newCard(null);
    const noEmailPhoto = await newPhoto(noEmailCard);
    expect((await put(noEmailCard, { email: "pierwszy@example.invalid" })).status).toBe(200);
    expect(noticeRecipients()).toEqual([]);
    await refusePhotoByStaff(salonId, noEmailPhoto, OWNER);
  });

  it("nieistniejąca karta → 404 bez wiadomości", async () => {
    expect((await put(randomUUID(), { email: "x@example.invalid" })).status).toBe(404);
    expect(ctl.sendEmail).not.toHaveBeenCalled();
  });
});
