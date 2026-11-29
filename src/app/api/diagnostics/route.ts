import { NextResponse } from "next/server";
import { checkVertexConfig } from "@/lib/ai/vertex-config";
import { requirePlatformAdmin, isAuthError } from "@/lib/auth-middleware";
import { resolveStorageDriver } from "@/lib/storage";
import { checkDatabase } from "@/lib/server/system";

type StatusLevel = "ok" | "warn" | "error";

interface DiagnosticsResponse {
  timestamp: string;
  env: {
    POSTGRES_URL: boolean;
    BETTER_AUTH_SECRET: boolean;
    GOOGLE_CLIENT_ID: boolean;
    GOOGLE_CLIENT_SECRET: boolean;
    GOOGLE_VERTEX_PROJECT: boolean;
    NEXT_PUBLIC_APP_URL: boolean;
  };
  database: {
    connected: boolean;
    schemaApplied: boolean;
    error?: string;
  };
  auth: {
    configured: boolean;
    routeResponding: boolean | null;
  };
  ai: {
    configured: boolean;
  };
  storage: {
    configured: boolean;
    type: "local" | "remote";
  };
  overallStatus: StatusLevel;
}

export async function GET(req: Request) {
  // Tylko admini platformy z ADMIN_EMAILS (nie user.role).
  const authResult = await requirePlatformAdmin();
  if (isAuthError(authResult)) return authResult;
  const env = {
    POSTGRES_URL: Boolean(process.env.POSTGRES_URL),
    BETTER_AUTH_SECRET: Boolean(process.env.BETTER_AUTH_SECRET),
    GOOGLE_CLIENT_ID: Boolean(process.env.GOOGLE_CLIENT_ID),
    GOOGLE_CLIENT_SECRET: Boolean(process.env.GOOGLE_CLIENT_SECRET),
    // Tylko obecność: identyfikator projektu chmury nie trafia do odpowiedzi.
    GOOGLE_VERTEX_PROJECT: Boolean(process.env.GOOGLE_VERTEX_PROJECT),
    NEXT_PUBLIC_APP_URL: Boolean(process.env.NEXT_PUBLIC_APP_URL),
  } as const;

  // Database checks with timeout
  let dbConnected = false;
  let schemaApplied = false;
  let dbError: string | undefined;
  if (env.POSTGRES_URL) {
    try {
      // Add timeout to prevent hanging on unreachable database
      const dbCheckPromise = (async () => {
        // Ping + tabela user (wyjście systemowe #193); brak połączenia → wyjątek.
        const check = await checkDatabase();
        dbConnected = check.connected;
        schemaApplied = check.schemaApplied;
        if (!schemaApplied && !dbError) {
          // If we can't query the user table, it's likely migrations haven't run
          dbError = "Schema not applied. Run: pnpm run db:migrate";
        }
      })();

      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error("Database connection timeout (5s)")), 5000)
      );

      await Promise.race([dbCheckPromise, timeoutPromise]);
    } catch {
      dbConnected = false;
      schemaApplied = false;

      // Provide user-friendly error messages
      dbError = "Database not connected. Please start your PostgreSQL database and verify your POSTGRES_URL in .env";
    }
  } else {
    dbConnected = false;
    schemaApplied = false;
    dbError = "POSTGRES_URL is not set";
  }

  // Auth route check: we consider the route responding if it returns any HTTP response
  // for /api/auth/session (status codes in the 2xx-4xx range are acceptable for readiness)
  const origin = (() => {
    try {
      return new URL(req.url).origin;
    } catch {
      return process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
    }
  })();

  let authRouteResponding: boolean | null = null;
  try {
    const res = await fetch(`${origin}/api/auth/session`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
    authRouteResponding = res.status >= 200 && res.status < 500;
  } catch {
    authRouteResponding = false;
  }

  const authConfigured =
    env.BETTER_AUTH_SECRET && env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET;
  // Bez wywołania modelu: ta sama kontrola co w getChatModel() (klucz w pliku,
  // brak projektu, zły format), z modułu bez importów, więc bez SDK Vertex AI.
  // Do odpowiedzi idzie tylko true/false, bez powodu i bez wartości projektu.
  const aiConfigured = checkVertexConfig().ok;

  // Storage configuration check
  // Sterownik magazynu (C2b): gcs/vercel-blob = trwały; local lub błąd konfiguracji = nie
  let storageConfigured: boolean;
  try {
    storageConfigured = resolveStorageDriver() !== "local";
  } catch {
    storageConfigured = false;
  }
  const storageType: "local" | "remote" = storageConfigured ? "remote" : "local";

  const overallStatus: StatusLevel = (() => {
    if (!env.POSTGRES_URL || !dbConnected || !schemaApplied) return "error";
    if (!authConfigured) return "error";
    // AI is optional; warn if not configured
    if (!aiConfigured) return "warn";
    return "ok";
  })();

  const body: DiagnosticsResponse = {
    timestamp: new Date().toISOString(),
    env,
    database: {
      connected: dbConnected,
      schemaApplied,
      ...(dbError !== undefined && { error: dbError }),
    },
    auth: {
      configured: authConfigured,
      routeResponding: authRouteResponding,
    },
    ai: {
      configured: aiConfigured,
    },
    storage: {
      configured: storageConfigured,
      type: storageType,
    },
    overallStatus,
  };

  return NextResponse.json(body, {
    status: 200,
  });
}
