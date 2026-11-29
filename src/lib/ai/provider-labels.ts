/**
 * Etykiety dostawców w raporcie zużycia AI (/dashboard/ai-usage). Osobny moduł,
 * bo plik strony nie może eksportować dodatkowych nazw, a test sprawdza mapę
 * importem. `provider-id.ts` nie ma importów, więc strona nie ładuje SDK.
 */
import { CHAT_PROVIDER_ID } from "@/lib/ai/provider-id";

export const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  google_imagen: "Google Imagen",
  google_veo: "Google Veo", // tylko dane historyczne (B4)
  sharp: "Sharp (serwer)",
  [CHAT_PROVIDER_ID]: "Google Vertex AI (Gemini)",
  openrouter: "OpenRouter (archiwum)", // tylko dane historyczne
};
