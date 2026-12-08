import { gcsPublicTarget } from "./src/lib/gcs-config";
import { PROXY_CLIENT_MAX_BODY_BYTES } from "./src/lib/visit-photos/upload-limits";
import type { NextConfig } from "next";

/**
 * Zasobnik GCS dla `images.remotePatterns` (brief C, C2; #116 pkt 2).
 * Wpis zna tylko host `storage.googleapis.com` i ścieżkę `/<bucket>/**`.
 * `GCS_PUBLIC_BASE_URL` z innym hostem dałby adresy uploadów, których
 * `next/image` nie przepuści — obrazy przestałyby się wyświetlać bez błędu.
 * Do czasu wsparcia własnego hosta budowa się przerywa. Niepoprawny
 * `GCS_BUCKET`/`GCS_PUBLIC_BASE_URL` też przerywa budowę (lib/gcs-config).
 * Komunikat nie zawiera wartości zmiennej.
 */
const GCS_IMAGE_HOST = "storage.googleapis.com";
const gcsImageTarget = gcsPublicTarget(process.env);
if (gcsImageTarget && gcsImageTarget.host !== GCS_IMAGE_HOST) {
  throw new Error(
    `GCS_PUBLIC_BASE_URL: host other than ${GCS_IMAGE_HOST} is not supported by images.remotePatterns yet (#116)`,
  );
}

const nextConfig: NextConfig = {
  // TypeScript errors are checked during build
  typescript: {
    ignoreBuildErrors: false,
  },

  // Samodzielny serwer (.next/standalone/server.js) z minimalnym node_modules —
  // to uruchamia obraz Dockera na Cloud Run (Dockerfile, etap `runner`).
  // Do C4 standalone włącza WYŁĄCZNIE Dockerfile (BUILD_STANDALONE=1 w etapie
  // `builder`); Vercel i CI budują bez zmian. Warunek znika w C4 razem z
  // vercel.json. Strażnik: __tests__/lib/container-config.test.ts (G-C1).
  // Rozwinięcie zamiast `output: … : undefined` — exactOptionalPropertyTypes
  // nie pozwala przypisać jawnego undefined do pola opcjonalnego NextConfig.
  ...(process.env.BUILD_STANDALONE === "1" ? { output: "standalone" as const } : {}),

  // Prevent bundling of native Node.js modules (sharp) — on Vercel and in the
  // standalone container alike. Without this, Next.js tries to bundle sharp but
  // cannot include native binaries, causing image generation/enhancement to
  // silently fail in production.
  // exceljs ciągnie unzipper >=0.12.4 (poprawka GHSA-2756-j7rr-9464), a ten ma
  // leniwy require("@aws-sdk/client-s3"), którego Turbopack nie umie rozwiązać.
  // Po stronie serwera ładujemy exceljs wprost z node_modules, bez bundlowania.
  serverExternalPackages: ["sharp", "exceljs"],

  experimental: {
    // Proxy (src/proxy.ts) buforuje ciało żądań /api/* najwyżej do tego limitu,
    // a nadmiar ucina po cichu. Limit musi być wyższy niż limit wgrania zdjęcia
    // wizyty, żeby za duże ciało dawało w trasie 413, a nie 400 (W1, rec. #785).
    // Strażnik: __tests__/lib/visit-photo-upload-limits.test.ts.
    proxyClientMaxBodySize: PROXY_CLIENT_MAX_BODY_BYTES,
  },

  // Image optimization configuration
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "lh3.googleusercontent.com",
      },
      {
        protocol: "https",
        hostname: "avatars.githubusercontent.com",
      },
      {
        protocol: "https",
        hostname: "*.public.blob.vercel-storage.com",
      },
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      // Zasobnik GCS (brief C, C2) — tylko gdy GCS_BUCKET jest ustawiony przy
      // budowie (Dockerfile, build-arg). Wpis Vercel Blob wyżej zostaje do C4:
      // stare adresy w bazie mają się ładować do końca kroku D.
      ...(gcsImageTarget
        ? [
            {
              protocol: "https" as const,
              hostname: GCS_IMAGE_HOST,
              pathname: `/${gcsImageTarget.bucket}/**`,
            },
          ]
        : []),
    ],
  },

  // Enable compression
  compress: true,

  // Security headers
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          // CSP is set in middleware.ts with per-request nonce
        ],
      },
      {
        source: "/sw.js",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=0, must-revalidate",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
      // Adresy z tokenem jednorazowym Better Auth (reset hasła, weryfikacja
      // e-mail): bez nagłówka Referer, żeby adres z tokenem nie trafiał do
      // kolejnych żądań strony ani do logów żądań. Wpisy muszą stać PO "/(.*)"
      // (przy tym samym kluczu wygrywa ostatni), bez has/missing i poza
      // komentarzem blokowym — ten kształt sprawdza infra/gcp/logging.sh.
      // Strażnik: __tests__/lib/referrer-policy-headers.test.ts.
      {
        source: "/reset-password",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      {
        source: "/api/auth/reset-password/:token",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      {
        source: "/api/auth/verify-email",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      // Link „Twoja wizyta” z tokenem w ścieżce (src/app/w/[token]) — ta sama
      // reguła co wyżej. Osobny wpis X-Robots-Tag niżej: wpis no-referrer
      // ma tylko Referrer-Policy (kształt sprawdzany przez logging.sh).
      {
        source: "/w/:token",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      {
        source: "/w/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
        ],
      },
      // Stary link wypisania ze zgody (src/app/wypisz/[token], przekierowanie na
      // /wypisz#<token>) — token w ścieżce, te same dwie reguły co dla „Twoja wizyta”.
      {
        source: "/wypisz/:token",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      {
        source: "/wypisz/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
        ],
      },
      // Strona wypisania (src/app/wypisz) — token we fragmencie adresu, którego
      // przeglądarka nie wysyła; no-referrer i tak, bo strona trzyma token w pamięci (jak /zdjecie).
      // X-Robots-Tag daje wpis "/wypisz/:path*" wyżej (pasuje też do samego /wypisz).
      {
        source: "/wypisz",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      // Link potwierdzenia zgody (src/app/potwierdz/[token]) — te same dwie reguły.
      {
        source: "/potwierdz/:token",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      {
        source: "/potwierdz/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
        ],
      },
      // Strona zdjęcia wizyty (src/app/zdjecie, A4b) — token we fragmencie adresu, którego
      // przeglądarka nie wysyła; no-referrer i tak, bo strona trzyma token w pamięci.
      {
        source: "/zdjecie",
        headers: [
          {
            key: "Referrer-Policy",
            value: "no-referrer",
          },
        ],
      },
      {
        source: "/zdjecie/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
