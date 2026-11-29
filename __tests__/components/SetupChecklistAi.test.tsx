/**
 * SetupChecklist — pozycja AI wskazuje konfigurację Vertex AI
 * (GOOGLE_VERTEX_PROJECT + konto usługi), nie klucz dawnego dostawcy.
 */
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SetupChecklist } from "@/components/setup-checklist";

const AI_HINT = "Set GOOGLE_VERTEX_PROJECT for AI (Vertex AI via service account, no API key)";

function diagnostics(aiConfigured: boolean) {
  return {
    timestamp: new Date().toISOString(),
    env: {
      POSTGRES_URL: true,
      BETTER_AUTH_SECRET: true,
      GOOGLE_CLIENT_ID: true,
      GOOGLE_CLIENT_SECRET: true,
      GOOGLE_VERTEX_PROJECT: aiConfigured,
      NEXT_PUBLIC_APP_URL: true,
    },
    database: { connected: true, schemaApplied: true },
    auth: { configured: true, routeResponding: true },
    ai: { configured: aiConfigured },
    storage: { configured: false, type: "local" },
    overallStatus: aiConfigured ? "ok" : "warn",
  };
}

function mockDiagnostics(aiConfigured: boolean) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => diagnostics(aiConfigured) })
  );
}

describe("SetupChecklist — AI", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("brak konfiguracji AI => wskazówka GOOGLE_VERTEX_PROJECT i konto usługi", async () => {
    mockDiagnostics(false);
    render(<SetupChecklist />);
    expect(await screen.findByText(AI_HINT)).toBeInTheDocument();
    expect(screen.queryByText(/OPENROUTER/)).not.toBeInTheDocument();
  });

  it("AI skonfigurowane => bez wskazówki", async () => {
    mockDiagnostics(true);
    render(<SetupChecklist />);
    await waitFor(() => expect(screen.getByText("5/5 completed")).toBeInTheDocument());
    expect(screen.queryByText(AI_HINT)).not.toBeInTheDocument();
  });

  it("błąd diagnostyki => komunikat błędu, pozycja AI niespełniona", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 403 }));
    render(<SetupChecklist />);
    expect(await screen.findByText("HTTP 403")).toBeInTheDocument();
    // Bez danych pozycja AI nie jest „ok”, więc wskazówka jest widoczna.
    expect(screen.getByText(AI_HINT)).toBeInTheDocument();
  });
});
