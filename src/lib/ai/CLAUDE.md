## AI Features

Dostęp do AI: `hasAIAccess()` — pełny dostęp salonu (okres próbny, opłacona subskrypcja, okres łaski, do końca okresu po anulowaniu) przy `AI_IN_PLAN=on`, inaczej tylko Pro. Bramka `requireProAI()` (nazwa historyczna) po stronie serwera, `ProPlanGate` według `aiAvailable` po stronie klienta. Procedura flagi: `docs/runbook-ai-in-plan.md`.

### Shared Utilities (`src/lib/ai/`)
- `model.ts` — getChatModel() (jedyne miejsce wyboru modelu: Gemini 3.8 Flash na Vertex AI, lokalizacja `eu` na stałe, konto usługi przez ADC; thinkingLevel `low` wbudowany w model przez middleware), aiErrorResponse() (błędy dostawcy przed odpowiedzią → polski tekst, kod `AI_*`), aiErrorMessage() (ten sam log i tekst dla błędu w trakcie strumienia), contentFilterTransform() (filtr treści dostawcy → błąd z polskim tekstem), assertUsableFinish(). Wołają go czat asystenta (`POST /api/ai/business/chat` przez `business/chat.ts`), podsumowanie wizyty, wyszukiwanie (`search.ts` dostaje model od trasy), opis usługi i podpis zdjęcia, a z funkcji wyłączonych w kodzie: odpowiedź na opinię, alerty opinii, personalizacja powiadomień, newsletter, życzenia urodzinowe, wiadomości „tęsknimy” (`/api/notifications/we-miss-you`) i polecenia do grafik (generowanie obrazu z `autoPrompt`, baner, ilustracja usługi; sam obraz nadal Imagen). Innej drogi do modelu tekstu nie ma: OpenRouter usunięty razem z paczką `@openrouter/ai-sdk-provider` (strażnik w `__tests__/lib/removed-features.test.ts`). `CHAT_PROVIDER_ID` (`"vertex"`, re-eksport z `provider-id.ts`) — dostawca w rejestrze użycia AI i w kluczu kosztu `COST_MAP`. Zakres zależy od flagi `AI_IN_PLAN`.
- `provider-id.ts` — `CHAT_PROVIDER_ID`, moduł bez importów: `helpers.ts` (zapis użycia) i `usage-limits.ts` (budżet, czytany przez bramkę planu) biorą stałą stąd, nie z `model.ts`, więc bramka nie ładuje SDK Vertexa (strażnik w `__tests__/lib/track-ai-usage.test.ts`).
- `vertex-config.ts` — checkVertexConfig(env): klucz w pliku → `key_file_credentials`, brak/pusty projekt → `missing_project`, zły format → `invalid_project` (w tej kolejności). Moduł bez importów; z niego korzystają `getChatModel()` i `ai.configured` w `/api/diagnostics` (diagnostyka nie ładuje SDK).
- `provider-labels.ts` — PROVIDER_LABELS dla `/dashboard/ai-usage` (klucz `[CHAT_PROVIDER_ID]`, archiwalna etykieta `openrouter`).
- `search.ts` — parseSearchIntent(model, query): odpowiedź urwana na limicie (`finishReason: "length"`), zablokowana albo bez poprawnego JSON → `null` (panel zostaje przy zwykłym wyszukiwaniu); w logu tylko powód, nigdy treść odpowiedzi. searchByIntent(salonId, intent, planScope) — zapytania przez `forSalon`; bez funkcji `inventory` w zakresie (`planAllows`) grupa produktów jest pusta, bez zapytania do `products` (trasa czyta zakres przez `getSalonPlanScope`).
- `untrusted-data.ts` — wrapUntrustedData(tag, content): dane wpisane przez salon lub użytkownika w znacznikach `<tag>…</tag>` (`<`/`>`, znaki, które po NFKC stają się nawiasem, i znaki tylko podobne do nawiasu → `‹`/`›`, znak po znaku; samotne surogaty → U+FFFD, cały blok Tags U+E0000–U+E007F usuwany, także w flagach regionów (zostaje czarna flaga); reszta treści bez zmian). Nazwa znacznika jako stała przy trasie; prompt systemowy mówi, że treść w znacznikach to dane, nie polecenia. Wiadomości użytkownika w czacie nie są owijane.
- `helpers.ts` — pomocniki AI, bez klienta żadnego dostawcy: requireProAI(), isProAIError() (re-eksport z `gate.ts`), getSalonContext(), parseJSON(), trackAIUsage() (nowe wiersze tylko z dostawcami z `TRACKED_AI_USAGE_PROVIDERS`, bez `openrouter`; stare wiersze `text:openrouter` nadal liczą się do budżetu). Trasy z modelem tekstu nie wołają trackAIUsage() wprost, tylko przez withCountedModelCall() z `counted-model-call.ts`.
- `counted-model-call.ts` — zasada liczenia zużycia: każde wywołanie, na które model odpowiedział, zużywa limit, także odpowiedź bezużyteczna (filtr treści, ucięcie, pusta, zły JSON, intencja `null`) i błąd trasy po odpowiedzi. withCountedModelCall(salonId, feature, call, { isUsable }) zapisuje dokładnie jeden wiersz na wywołanie, w metadanych tylko `outcome: "ok" | "unusable"` (bez treści). Bez zapisu tylko isNoModelResponseError() — zamknięta lista: `APICallError` 5xx/429 albo bez statusu z przyczyną sieciową rozpoznaną po typie i kodzie (`fetch failed`, `ECONNRESET`, `UND_ERR_*` itd.; brak statusu sam nie wystarcza), także jako ostatni błąd `RetryError` (tak samo odmowa sufitu jako ostatni błąd `RetryError`: ponowienie zatrzymane przed wysłaniem); `AbortError`/`TimeoutError`; odmowa sufitu dziennego (`AIDailyLimitError`) i brak konfiguracji (`AIUnavailableError`). Każdy inny wyjątek się liczy (fail-closed); nowa pozycja na liście wymaga zgody CTO. Osobny moduł, bo `helpers.ts` nie importuje SDK ani `model.ts`. Używają go wszystkie trasy z modelem tekstu; wyjątki: czat (zapis przed strumieniem przez trackAIUsage(), id wiersza do dopisania tokenów) i wiersz obrazu baneru. Strażnik: reguły 4a–4d w `__tests__/api/ai-gate-guard.test.ts` (4d: najwyżej jedno wywołanie modelu w funkcji podanej pomocnikowi).
- `elevenlabs.ts` — createElevenLabsClient(), DEFAULT_VOICE_ID, DEFAULT_TTS_MODEL
- `google-imagen.ts` — createGoogleAIClient(), generateImage(), IMAGE_STYLE_PRESETS, IMAGE_SIZES
- `google-veo.ts` — startVideoGeneration(), checkVideoStatus(), VEO_MODEL
- `twilio.ts` — createTwilioClient(), getTwilioPhoneNumber(), isTwilioConfigured()

### AI API Endpoints
| Endpoint | Purpose |
|----------|---------|
| POST /api/ai/appointments/auto-summary | AI summary after appointment completion |
| POST /api/ai/search | Natural language search (Cmd+K) |
| POST /api/ai/notifications/personalize | Personalize notification messages |
| POST /api/ai/voice/tts | ElevenLabs Text-to-Speech |
| POST /api/ai/voice/stt | ElevenLabs Speech-to-Text |
| POST /api/ai/voice/interpret-command | Voice command interpretation |
| POST /api/ai/image/generate | Google Imagen image generation |
| POST /api/ai/image/enhance | Sharp photo enhancement (7 presets) |
| POST /api/ai/image/banner | Promotional banner (AI bg + text overlay) |
| POST /api/ai/image/service-illustration | Service placeholder illustration |
| POST /api/ai/video/generate | Google Veo async video generation |
| GET /api/ai/video/status/[taskId] | Video generation polling |
| POST /api/ai/video/story | Animated Instagram Stories (9:16) |
| POST /api/ai/video/testimonial-template | Video testimonial text scripts |
| GET /api/ai/usage | AI cost monitoring stats |
| POST /api/narzedzia/opis-profilu | Darmowe narzędzie bez konta: 3 propozycje opisu profilu na Instagram (≤150 znaków). Poza `/api/ai/`, bez `requireProAI` i bez wiersza zużycia (brak salonu). Kolejność: flagi `FREE_TOOLS` + `FREE_TOOL_AI` (404) → limit ciała 2 KB, Zod, pole pułapka (400) → `checkFreeToolAILimit()` z `src/lib/free-tools/ai-limit.ts` (429/503, fail-closed) → `getChatModel()` → jedno `generateText` (`maxOutputTokens` 900, `expectJson`). Prompt i parser w `src/lib/free-tools/profile-description.ts`. Log bez IP i treści. Strażnik: reguła 8 w `__tests__/api/ai-gate-guard.test.ts` (`ANONYMOUS_FREE_TOOL_ROUTES`) |
| POST /api/ai/voice/twilio/webhook | Twilio incoming call handler |
| POST /api/ai/voice/twilio/status | Twilio call status callback |

### AI Components
- `VoiceTextarea` — Textarea with ElevenLabs mic button
- `ReadAloudButton` — TTS playback button
- `VoiceCommandButton` — Floating mic for voice commands
- `ImageGenerator` — Social media graphics generator
- `VideoGenerator` — Promotional video clips (Veo)
- `StoryGenerator` — Animated Instagram Stories
- `TestimonialTemplate` — Video testimonial scripts
- `BannerGenerator` — Promotional banners
- `PhotoEnhanceDialog` — Gallery photo enhancement

### AI Hooks
- `useVoiceInput` — MediaRecorder + ElevenLabs STT
- `useTextToSpeech` — ElevenLabs TTS playback
- `useAISearch` — Debounced natural language search (>3 words)

## Environment Variables (AI)

```
GOOGLE_VERTEX_PROJECT                 # projekt GCP dla Vertex AI (na Cloud Run z vars.GCP_PROJECT_ID); brak = AI_UNAVAILABLE
GOOGLE_APPLICATION_CREDENTIALS        # NIE ustawiac — obecnosc wylacza AI (getChatModel() odmawia)
AI_GLOBAL_DAILY_REQUEST_LIMIT         # sufit wywolan modelu na dobe dla calej aplikacji (global-limit.ts, middleware w getChatModel()); domyslnie 2000
FREE_TOOL_AI                          # "on" = opis profilu z AI bez konta (razem z FREE_TOOLS); domyslnie wylaczone
FREE_TOOL_AI_DAILY_LIMIT              # dzienna pula opisu profilu dla wszystkich adresow (ai-limit.ts); domyslnie 100, musi byc < 10% AI_GLOBAL_DAILY_REQUEST_LIMIT
ELEVENLABS_API_KEY                    # ElevenLabs voice AI (TTS, STT)
GOOGLE_AI_API_KEY                     # Google Imagen + Veo (images, video)
TWILIO_ACCOUNT_SID                    # Twilio telephony (optional)
TWILIO_AUTH_TOKEN                     # Twilio telephony (optional)
TWILIO_PHONE_NUMBER                   # Twilio phone number (optional)
```
