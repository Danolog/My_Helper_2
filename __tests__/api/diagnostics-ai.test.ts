/**
 * GET /api/diagnostics — konfiguracja AI (Vertex AI).
 *
 * `ai.configured` i `env.GOOGLE_VERTEX_PROJECT` to wyłącznie true/false:
 * identyfikator projektu chmury nie może trafić do odpowiedzi.
 * `ai.configured` liczy ta sama kontrola co getChatModel() (vertex-config.ts):
 * klucz w pliku albo projekt w złym formacie => false. Klucz
 * dawnego dostawcy (OpenRouter) nie występuje w raporcie.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { GET } from "@/app/api/diagnostics/route";

const { mockGetSession } = vi.hoisted(() => ({ mockGetSession: vi.fn() }));

vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers()) }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mockGetSession } } }));

const ADMIN = "admin@example.com";
/** Wartość-znacznik: nie może wystąpić nigdzie w treści odpowiedzi. */
const PROJECT_MARKER = "marker-vertex-project-7731";

const SAVED = {
  ADMIN_EMAILS: process.env.ADMIN_EMAILS,
  POSTGRES_URL: process.env.POSTGRES_URL,
  GOOGLE_VERTEX_PROJECT: process.env.GOOGLE_VERTEX_PROJECT,
  GOOGLE_APPLICATION_CREDENTIALS: process.env.GOOGLE_APPLICATION_CREDENTIALS,
  google_application_credentials: process.env.google_application_credentials,
};

function restore(name: keyof typeof SAVED) {
  const value = SAVED[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

async function callAsAdmin(): Promise<{ status: number; text: string; body: Record<string, unknown> }> {
  const res = await GET(new Request("http://localhost/api/diagnostics"));
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Record<string, unknown> };
}

describe("GET /api/diagnostics — konfiguracja AI", () => {
  beforeEach(() => {
    mockGetSession.mockReset();
    process.env.ADMIN_EMAILS = ADMIN;
    mockGetSession.mockResolvedValue({ user: { id: "u-admin", email: ADMIN, emailVerified: true } });
    // Bez bazy i bez sieci: raport z samego env, fetch trasy auth odrzucony.
    delete process.env.POSTGRES_URL;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    delete process.env.google_application_credentials;
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    (Object.keys(SAVED) as Array<keyof typeof SAVED>).forEach(restore);
  });

  it("ustawiony GOOGLE_VERTEX_PROJECT => ai.configured true, w odpowiedzi tylko true, bez wartości", async () => {
    process.env.GOOGLE_VERTEX_PROJECT = PROJECT_MARKER;
    const { status, text, body } = await callAsAdmin();
    expect(status).toBe(200);
    expect(body.ai).toEqual({ configured: true });
    expect((body.env as Record<string, unknown>).GOOGLE_VERTEX_PROJECT).toBe(true);
    expect(text).not.toContain(PROJECT_MARKER);
  });

  it("brak GOOGLE_VERTEX_PROJECT => ai.configured false", async () => {
    delete process.env.GOOGLE_VERTEX_PROJECT;
    const { status, body } = await callAsAdmin();
    expect(status).toBe(200);
    expect(body.ai).toEqual({ configured: false });
    expect((body.env as Record<string, unknown>).GOOGLE_VERTEX_PROJECT).toBe(false);
  });

  it("pusty GOOGLE_VERTEX_PROJECT (pusta zmienna repo w workflow) => ai.configured false", async () => {
    process.env.GOOGLE_VERTEX_PROJECT = "";
    const { body } = await callAsAdmin();
    expect(body.ai).toEqual({ configured: false });
  });

  it("projekt w złym formacie => ai.configured false (model by odmówił), wartość nie trafia do odpowiedzi", async () => {
    const badProject = "Marker/Bad-Project-7731";
    process.env.GOOGLE_VERTEX_PROJECT = badProject;
    const { status, text, body } = await callAsAdmin();
    expect(status).toBe(200);
    expect(body.ai).toEqual({ configured: false });
    // Pole env mówi tylko o obecności zmiennej, nie o jej poprawności.
    expect((body.env as Record<string, unknown>).GOOGLE_VERTEX_PROJECT).toBe(true);
    expect(text).not.toContain(badProject);
    expect(text).not.toContain("Marker");
    expect(text).not.toContain("invalid_project");
  });

  it.each([["GOOGLE_APPLICATION_CREDENTIALS"], ["google_application_credentials"]])(
    "ustawione %s przy poprawnym projekcie => ai.configured false, bez powodu w odpowiedzi",
    async (name) => {
      process.env.GOOGLE_VERTEX_PROJECT = PROJECT_MARKER;
      process.env[name] = "/tmp/example-key.json";
      const { status, text, body } = await callAsAdmin();
      expect(status).toBe(200);
      expect(body.ai).toEqual({ configured: false });
      expect(text).not.toContain(PROJECT_MARKER);
      expect(text).not.toContain("example-key");
      expect(text).not.toContain("key_file_credentials");
    },
  );

  it("trasa liczy AI przez vertex-config i nie importuje model.ts ani SDK Vertex", () => {
    const source = readFileSync(join(process.cwd(), "src/app/api/diagnostics/route.ts"), "utf8");
    expect(source).toContain('from "@/lib/ai/vertex-config"');
    expect(source).not.toMatch(/["'`]@\/lib\/ai\/model["'`]/);
    expect(source).not.toMatch(/["'`]@ai-sdk\//);
  });

  it("odpowiedź nie zawiera klucza dawnego dostawcy, a wartości env to wyłącznie boolean", async () => {
    process.env.GOOGLE_VERTEX_PROJECT = PROJECT_MARKER;
    const { text, body } = await callAsAdmin();
    expect(text).not.toContain("OPENROUTER");
    for (const [name, value] of Object.entries(body.env as Record<string, unknown>)) {
      expect(typeof value, name).toBe("boolean");
    }
  });
});
