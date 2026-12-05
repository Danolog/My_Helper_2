/**
 * Grafika wolnego terminu (okienka) do relacji na Instagramie i statusu na
 * WhatsAppie: format 9:16, nazwa salonu, dzień i godzina, krótki adres salonu.
 * Powstaje w przeglądarce z szablonu (canvas), bez modelu AI i bez zapytań do
 * serwera. Na grafice nie ma żadnych danych klientów ani cen.
 *
 * Treść (`slotGraphicContent`) i nazwa pliku są czyste i testowane; rysowanie
 * (`renderSlotGraphicPng`) wymaga przeglądarki.
 */
import { displayTime, slotDateLong } from "@/lib/slot-announcements/slot-labels";

/** Relacja na Instagramie i status na WhatsAppie: 1080 × 1920 px (9:16). */
export const SLOT_GRAPHIC_WIDTH = 1080;
export const SLOT_GRAPHIC_HEIGHT = 1920;

/** Margines boczny tekstu. */
const SIDE_MARGIN = 96;
/** Najdłuższa nazwa salonu i usługi na grafice — dłuższa jest skracana wielokropkiem. */
export const SLOT_GRAPHIC_MAX_NAME_LENGTH = 60;

const COLORS = {
  backgroundTop: "#1f1b2e",
  backgroundBottom: "#4a3b73",
  accent: "#f5c26b",
  text: "#ffffff",
  muted: "#d9d2f0",
} as const;

const FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

export interface SlotGraphicInput {
  salonName: string;
  /** `YYYY-MM-DD` w strefie salonu. */
  date: string;
  /** `HH:MM` na zegarze salonu. */
  time: string;
  /** Nazwa usługi albo null („dowolna, która się zmieści”). */
  serviceName: string | null;
  /** Pełny link okienka; na grafice widać go bez protokołu i parametrów. */
  url: string;
}

export interface SlotGraphicContent {
  heading: string;
  day: string;
  time: string;
  service: string | null;
  salonName: string;
  linkLabel: string;
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

/** Adres do przepisania z grafiki: host i ścieżka, bez protokołu i parametrów. */
export function displayLink(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`.replace(/\/$/, "");
  } catch {
    return url.replace(/^https?:\/\//, "").split("?")[0] ?? url;
  }
}

export function slotGraphicContent(input: SlotGraphicInput): SlotGraphicContent {
  const day = slotDateLong(input.date);
  return {
    heading: "Wolne okienko",
    day: day.charAt(0).toUpperCase() + day.slice(1),
    time: displayTime(input.time),
    service: input.serviceName ? truncate(input.serviceName, SLOT_GRAPHIC_MAX_NAME_LENGTH) : null,
    salonName: truncate(input.salonName, SLOT_GRAPHIC_MAX_NAME_LENGTH),
    linkLabel: displayLink(input.url),
  };
}

/** Np. `okienko-2026-12-06-1400.png`. */
export function slotGraphicFileName(date: string, time: string): string {
  return `okienko-${date}-${time.replace(":", "")}.png`;
}

/** Tekst do udostępnienia razem z grafiką (link klikalny w wiadomości). */
export function slotShareText(content: SlotGraphicContent, url: string): string {
  const service = content.service ? ` — ${content.service}` : "";
  return `${content.heading}: ${content.day}, ${content.time}${service}. Zarezerwuj: ${url}`;
}

/** Dzieli tekst na linie mieszczące się w `maxWidth` (najwyżej `maxLines`). */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = `${kept[maxLines - 1]}…`;
  return kept;
}

function drawCentered(
  ctx: CanvasRenderingContext2D,
  text: string,
  y: number,
  font: string,
  color: string,
  lineHeight: number,
  maxLines = 2,
): number {
  ctx.font = font;
  ctx.fillStyle = color;
  const lines = wrapLines(ctx, text, SLOT_GRAPHIC_WIDTH - SIDE_MARGIN * 2, maxLines);
  lines.forEach((line, i) => ctx.fillText(line, SLOT_GRAPHIC_WIDTH / 2, y + i * lineHeight));
  return y + lines.length * lineHeight;
}

/** Rysuje grafikę i zwraca PNG. Błąd płótna = odrzucona obietnica. */
export function renderSlotGraphicPng(content: SlotGraphicContent): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = SLOT_GRAPHIC_WIDTH;
    canvas.height = SLOT_GRAPHIC_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      reject(new Error("canvas 2d niedostępny"));
      return;
    }

    const gradient = ctx.createLinearGradient(0, 0, 0, SLOT_GRAPHIC_HEIGHT);
    gradient.addColorStop(0, COLORS.backgroundTop);
    gradient.addColorStop(1, COLORS.backgroundBottom);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, SLOT_GRAPHIC_WIDTH, SLOT_GRAPHIC_HEIGHT);
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";

    // Górna i dolna część zostawiają miejsce na pasek i pole odpowiedzi relacji.
    drawCentered(ctx, content.salonName, 330, `600 64px ${FONT_FAMILY}`, COLORS.muted, 80);
    drawCentered(ctx, content.heading.toUpperCase(), 640, `700 72px ${FONT_FAMILY}`, COLORS.accent, 88, 1);
    drawCentered(ctx, content.day, 780, `600 76px ${FONT_FAMILY}`, COLORS.text, 92);
    drawCentered(ctx, content.time, 1080, `800 260px ${FONT_FAMILY}`, COLORS.text, 260, 1);
    if (content.service) {
      drawCentered(ctx, content.service, 1230, `500 60px ${FONT_FAMILY}`, COLORS.muted, 76);
    }

    // Krótki adres w ramce u dołu — do przepisania albo naklejki z linkiem w relacji.
    ctx.font = `600 52px ${FONT_FAMILY}`;
    const label = wrapLines(ctx, content.linkLabel, SLOT_GRAPHIC_WIDTH - SIDE_MARGIN * 2 - 80, 1)[0] ?? "";
    const boxWidth = Math.min(SLOT_GRAPHIC_WIDTH - SIDE_MARGIN * 2, ctx.measureText(label).width + 80);
    const boxX = (SLOT_GRAPHIC_WIDTH - boxWidth) / 2;
    ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
    ctx.fillRect(boxX, 1480, boxWidth, 110);
    ctx.fillStyle = COLORS.text;
    ctx.fillText(label, SLOT_GRAPHIC_WIDTH / 2, 1554);
    drawCentered(ctx, "Zarezerwuj online", 1400, `500 48px ${FONT_FAMILY}`, COLORS.muted, 60, 1);

    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("canvas nie zwrócił obrazu"));
    }, "image/png");
  });
}
