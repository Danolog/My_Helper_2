/**
 * Zapis zdjęcia wizyty (`createVisitPhoto`, A4a) na PRAWDZIWYM Postgresie, w roli aplikacji
 * (`forSalon`: `SET LOCAL ROLE` + kontekst salonu pod RLS) — warunek E785-3, rec. #785:
 * 1. wizyta zakończona z tą samą kartą → `SELECT … FOR SHARE` w roli aplikacji przechodzi
 *    (uprawnienie i polityki RLS dla blokady wiersza), wiersz zdjęcia zapisany;
 * 2. zmiana karty wizyty zatwierdzona po wgraniu obiektu, a przed INSERT → FOREIGN_REFERENCE,
 *    brak wiersza, obiekt usunięty (`deletePrivate` z tą samą nazwą);
 * 3. wizyty innego salonu nie da się zablokować: `FOR SHARE` w kontekście salonu B nie widzi
 *    wizyty salonu A nawet bez warunku na salon (RLS), a `createVisitPhoto` salonu B z wizytą A
 *    → FOREIGN_REFERENCE bez zapisu do zasobnika.
 *
 * Zasobnik prywatny zmockowany (`uploadPrivate`, `deletePrivate` — spy); baza prawdziwa.
 * Dane: użytkownicy `it-vpcl-…`; reszta kaskadą z salonów w `afterAll`.
 * Uruchomienie: `pnpm test:pg` (CI). Wymaga bazy po `pnpm db:migrate`.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appointments, clients, employees, salons, user, visitPhotos } from "@/lib/schema";
import { forSalon } from "@/lib/server/repository";
import { createVisitPhoto, VisitPhotoError } from "@/lib/visit-photos/repository";
import { PHOTO_UPLOAD_STATEMENTS_VERSION } from "@/lib/visit-photos/staff-statements";

const h = await vi.hoisted(async () => (await import("./pg-harness")).createIntegrationDb());
const storage = vi.hoisted(() => ({ uploadPrivate: vi.fn(), deletePrivate: vi.fn() }));

vi.mock("@/lib/db", () => ({
  get db() {
    if (!h) throw new Error("INTEGRATION_POSTGRES_URL not set");
    return h.db;
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/storage-private", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage-private")>()),
  uploadPrivate: (...a: unknown[]) => storage.uploadPrivate(...a),
  deletePrivate: (...a: unknown[]) => storage.deletePrivate(...a),
}));

const RUN = randomUUID().slice(0, 8);
const OWNER_A = `it-vpcl-${RUN}-a`;
const OWNER_B = `it-vpcl-${RUN}-b`;

let salonA = "";
let salonB = "";
let employeeId = "";
let slot = 0;

const suite = h ? describe : describe.skip;

const errorCode = (e: unknown) => (e instanceof VisitPhotoError ? e.code : String(e));

async function newClient(): Promise<string> {
  const [row] = await h!.db.insert(clients).values({ salonId: salonA, firstName: "IT", lastName: "VPCL" }).returning({ id: clients.id });
  return row!.id;
}

/** Zakończona wizyta salonu A z kartą, każda w osobnym terminie. */
async function completedAppointment(clientId: string): Promise<string> {
  const start = new Date(Date.UTC(2020, 0, 1, 8) + slot++ * 3_600_000);
  const [row] = await h!.db
    .insert(appointments)
    .values({ salonId: salonA, employeeId, clientId, startTime: start, endTime: new Date(start.getTime() + 1_800_000), status: "completed" })
    .returning({ id: appointments.id });
  return row!.id;
}

const jpeg = () => sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } }).jpeg().toBuffer();

beforeAll(async () => {
  if (!h) return;
  const db = h.db;
  await db.insert(user).values([
    { id: OWNER_A, name: "IT VPCL A", email: `${OWNER_A}@example.invalid` },
    { id: OWNER_B, name: "IT VPCL B", email: `${OWNER_B}@example.invalid` },
  ]);
  const [a] = await db.insert(salons).values({ name: `IT VPCL A ${RUN}`, ownerId: OWNER_A }).returning({ id: salons.id });
  const [b] = await db.insert(salons).values({ name: `IT VPCL B ${RUN}`, ownerId: OWNER_B }).returning({ id: salons.id });
  salonA = a!.id;
  salonB = b!.id;
  const [e] = await db.insert(employees).values({ salonId: salonA, firstName: "IT", lastName: "VPCL" }).returning({ id: employees.id });
  employeeId = e!.id;
});

afterAll(async () => {
  if (!h) return;
  try {
    for (const id of [salonA, salonB]) if (id) await h.db.delete(salons).where(eq(salons.id, id));
    for (const id of [OWNER_A, OWNER_B]) await h.db.delete(user).where(eq(user.id, id));
  } finally {
    await h.end();
  }
});

beforeEach(() => {
  vi.stubEnv("VISIT_PHOTOS_ENABLED", "on");
  storage.uploadPrivate.mockReset().mockImplementation(async (_s: string, pathname: string) => ({ pathname }));
  storage.deletePrivate.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

suite("createVisitPhoto: FOR SHARE wizyty w roli aplikacji (E785-3)", () => {
  it("wizyta zakończona z tą samą kartą → wiersz zapisany z wizytą i kartą", async () => {
    const clientId = await newClient();
    const appointmentId = await completedAppointment(clientId);
    const row = await createVisitPhoto({ salonId: salonA, actorUserId: OWNER_A, appointmentId, clientId, employeeId, data: await jpeg(), statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION });
    expect(row).toMatchObject({ salonId: salonA, appointmentId, clientId, employeeId });
    const stored = await h!.db.select({ id: visitPhotos.id }).from(visitPhotos).where(eq(visitPhotos.id, row.id));
    expect(stored).toHaveLength(1);
    expect(storage.uploadPrivate).toHaveBeenCalledTimes(1);
    expect(storage.deletePrivate).not.toHaveBeenCalled();
  });

  it("zmiana karty wizyty zatwierdzona przed INSERT → FOREIGN_REFERENCE, brak wiersza, obiekt usunięty", async () => {
    const clientId = await newClient();
    const otherClientId = await newClient();
    const appointmentId = await completedAppointment(clientId);
    // Między wgraniem obiektu a transakcją zapisu recepcja przepina wizytę na inną kartę (zatwierdzone).
    storage.uploadPrivate.mockImplementationOnce(async (_s: string, pathname: string) => {
      await h!.db.update(appointments).set({ clientId: otherClientId }).where(eq(appointments.id, appointmentId));
      return { pathname };
    });
    await expect(
      createVisitPhoto({ salonId: salonA, actorUserId: OWNER_A, appointmentId, clientId, data: await jpeg(), statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION }).catch(errorCode)
    ).resolves.toBe("FOREIGN_REFERENCE");
    const rows = await h!.db.select({ id: visitPhotos.id }).from(visitPhotos).where(eq(visitPhotos.appointmentId, appointmentId));
    expect(rows).toEqual([]);
    expect(storage.deletePrivate).toHaveBeenCalledTimes(1);
    expect(storage.deletePrivate.mock.calls[0]![1]).toBe(storage.uploadPrivate.mock.calls[0]![1]);
  });

  it("wizyty innego salonu nie da się zablokować: FOR SHARE w salonie B nie widzi wizyty A (RLS), zapis → FOREIGN_REFERENCE", async () => {
    const clientId = await newClient();
    const appointmentId = await completedAppointment(clientId);
    // Bez warunku na salon: odcina wyłącznie RLS roli aplikacji.
    const lockedFromB = await forSalon(salonB).raw((tx) =>
      tx.select({ id: appointments.id }).from(appointments).where(eq(appointments.id, appointmentId)).for("share")
    );
    expect(lockedFromB).toEqual([]);
    // Kontrola: ta sama blokada w salonie A widzi wiersz.
    const lockedFromA = await forSalon(salonA).raw((tx) =>
      tx.select({ id: appointments.id }).from(appointments).where(eq(appointments.id, appointmentId)).for("share")
    );
    expect(lockedFromA).toEqual([{ id: appointmentId }]);

    await expect(
      createVisitPhoto({ salonId: salonB, actorUserId: OWNER_B, appointmentId, clientId, data: await jpeg(), statementsVersion: PHOTO_UPLOAD_STATEMENTS_VERSION }).catch(errorCode)
    ).resolves.toBe("FOREIGN_REFERENCE");
    expect(storage.uploadPrivate).not.toHaveBeenCalled();
  });
});
