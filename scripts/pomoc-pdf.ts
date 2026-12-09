/**
 * Instrukcja obsługi MyHelper jako PDF do pobrania: `public/pomoc/myhelper-instrukcja.pdf`.
 *
 * Treść pochodzi wyłącznie z `src/app/dashboard/pomoc/content.ts` (wersja
 * dla właściciela, czyli całość), w tej samej kolejności sekcji co strona
 * `/dashboard/pomoc`. Linki do panelu nie trafiają do PDF jako klikalne
 * odnośniki: każdy wpis ma już pole „Gdzie” z opisem ścieżki w menu.
 *
 * Użycie: pnpm pomoc:pdf (po zmianie content.ts, zrzutów w public/pomoc albo
 * flagi PAID_TERMS_PUBLISHED — w metadanych PDF zapisuje się znacznik wersji treści).
 * Wymaga przeglądarki Chromium dla Playwright: pnpm exec playwright install chromium.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import {
  FAQ,
  FEATURES,
  FEATURES_INTRO,
  HELP_INTRO,
  HELP_SECTIONS,
  MANUAL,
  MANUAL_INTRO,
  MODULE_BADGE,
  START_INTRO,
  START_STEPS,
  helpPdfVersionKeyword,
  type HelpScreenshot,
} from "../src/app/dashboard/pomoc/content";

// fileURLToPath dla zgodności z tsx (import.meta.dirname bywa niezdefiniowane).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "../public");
const OUTPUT_PATH = path.join(PUBLIC_DIR, "pomoc", "myhelper-instrukcja.pdf");

const DOCUMENT_TITLE = "MyHelper — instrukcja obsługi dla salonu";
const FOOTER_LABEL = "MyHelper — instrukcja obsługi";
const FAQ_INTRO = "Odpowiedzi na pytania, które salony zadają najczęściej.";

/** Marginesy strony A4; dolny zostawia miejsce na stopkę z numerem strony. */
const PAGE_MARGIN = { top: "18mm", right: "16mm", bottom: "20mm", left: "16mm" } as const;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Zrzut jako data URI: HTML jest samodzielny, a Chromium nie potrzebuje dostępu do plików. */
function imageDataUri(src: HelpScreenshot["src"]): string {
  const filePath = path.join(PUBLIC_DIR, src);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Brak zrzutu ${src} w public/pomoc`);
  }
  return `data:image/jpeg;base64,${fs.readFileSync(filePath).toString("base64")}`;
}

/** Data wydania po polsku, np. „7 grudnia 2026”. */
function releaseDate(): string {
  return new Intl.DateTimeFormat("pl-PL", { day: "numeric", month: "long", year: "numeric" }).format(
    new Date()
  );
}

function where(text: string): string {
  return `<p class="where"><strong>Gdzie:</strong> ${escapeHtml(text)}</p>`;
}

function sectionHeading(id: string, title: string, intro: string): string {
  return `<h2 id="${id}">${escapeHtml(title)}</h2><p class="intro">${escapeHtml(intro)}</p>`;
}

function titlePage(): string {
  return `<section class="title-page">
  <p class="brand">MyHelper</p>
  <h1>${escapeHtml(DOCUMENT_TITLE)}</h1>
  <p class="lead">${escapeHtml(HELP_INTRO)}</p>
  <p class="date">Wydanie z dnia ${escapeHtml(releaseDate())}</p>
</section>`;
}

/** Spis treści z odnośnikami wewnątrz PDF; ekrany instrukcji jako druga warstwa. */
function tableOfContents(): string {
  const manualItems = MANUAL.map(
    (item) => `<li><a href="#instrukcja-${item.id}">${escapeHtml(item.title)}</a></li>`
  ).join("");
  const sections = Object.values(HELP_SECTIONS)
    .map((section) => {
      const nested = section.id === HELP_SECTIONS.manual.id ? `<ol class="toc-nested">${manualItems}</ol>` : "";
      return `<li><a href="#${section.id}">${escapeHtml(section.title)}</a>${nested}</li>`;
    })
    .join("");
  return `<section class="page"><h2>Spis treści</h2><ol class="toc">${sections}</ol></section>`;
}

function startSection(): string {
  const { id, title } = HELP_SECTIONS.start;
  const steps = START_STEPS.map(
    (step, index) => `<li class="card step">
  <span class="step-number">${index + 1}</span>
  <div>
    <h3>${escapeHtml(step.title)}</h3>
    <p>${escapeHtml(step.what)}</p>
    ${where(step.where)}
  </div>
</li>`
  ).join("");
  return `<section class="page">${sectionHeading(id, title, START_INTRO)}<ol class="cards">${steps}</ol></section>`;
}

function featuresSection(): string {
  const { id, title } = HELP_SECTIONS.features;
  const features = FEATURES.map(
    (feature) => `<li class="card">
  <h3>${escapeHtml(feature.title)}</h3>
  ${feature.requiresModule ? `<p class="badge">${escapeHtml(MODULE_BADGE)}</p>` : ""}
  <p class="benefit">${escapeHtml(feature.benefit)}</p>
  <p class="muted">${escapeHtml(feature.howTo)}</p>
  ${where(feature.where)}
</li>`
  ).join("");
  return `<section class="page">${sectionHeading(id, title, FEATURES_INTRO)}<ul class="cards">${features}</ul></section>`;
}

function screenshot(shot: HelpScreenshot): string {
  return `<figure>
  <img src="${imageDataUri(shot.src)}" alt="${escapeHtml(shot.alt)}" />
  <figcaption>${escapeHtml(shot.caption)}</figcaption>
</figure>`;
}

function manualSection(): string {
  const { id, title } = HELP_SECTIONS.manual;
  const items = MANUAL.map((item) => {
    const steps = item.steps.map((step) => `<li>${escapeHtml(step)}</li>`).join("");
    const tips =
      item.tips && item.tips.length > 0
        ? `<ul class="tips">${item.tips.map((tip) => `<li>${escapeHtml(tip)}</li>`).join("")}</ul>`
        : "";
    // Pierwszy zrzut trzyma się tekstu ekranu, żeby nie trafił na inną stronę niż jego opis.
    const [firstShot, ...otherShots] = item.screenshots ?? [];
    return `<article class="manual-item">
  <div class="keep-together">
    <h3 id="instrukcja-${item.id}">${escapeHtml(item.title)}</h3>
    <p class="muted">${escapeHtml(item.intro)}</p>
    <ol class="steps">${steps}</ol>
    ${tips}
    ${firstShot ? screenshot(firstShot) : ""}
  </div>
  ${otherShots.map(screenshot).join("")}
</article>`;
  }).join("");
  return `<section class="page">${sectionHeading(id, title, MANUAL_INTRO)}${items}</section>`;
}

function faqSection(): string {
  const { id, title } = HELP_SECTIONS.faq;
  const items = FAQ.map(
    (item) => `<div class="faq-item"><h3>${escapeHtml(item.question)}</h3><p>${escapeHtml(item.answer)}</p></div>`
  ).join("");
  return `<section class="page">${sectionHeading(id, title, FAQ_INTRO)}${items}</section>`;
}

const STYLES = `
  * { box-sizing: border-box; }
  html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    font-size: 10.5pt;
    line-height: 1.5;
    color: #1f2937;
  }
  h1, h2, h3 { color: #111827; line-height: 1.25; break-after: avoid; }
  h2 { font-size: 20pt; margin: 0 0 6pt; }
  h3 { font-size: 12.5pt; margin: 0 0 4pt; }
  p { margin: 0 0 6pt; }
  a { color: inherit; text-decoration: none; }
  .page { break-before: page; }
  .intro { color: #4b5563; margin-bottom: 14pt; }
  .muted { color: #4b5563; }
  .title-page {
    height: 250mm;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 8mm;
  }
  .title-page .brand { font-size: 14pt; font-weight: 700; color: #7c3aed; letter-spacing: 0.08em; text-transform: uppercase; }
  .title-page h1 { font-size: 30pt; margin: 0 0 16pt; }
  .title-page .lead { font-size: 13pt; color: #374151; max-width: 140mm; }
  .title-page .date { margin-top: 24pt; color: #6b7280; }
  .toc { font-size: 12pt; padding-left: 18pt; }
  .toc > li { margin-bottom: 8pt; font-weight: 600; }
  .toc-nested { font-weight: 400; font-size: 10.5pt; margin-top: 4pt; columns: 2; column-gap: 12mm; }
  .toc-nested li { break-inside: avoid; }
  .cards { list-style: none; padding: 0; margin: 0; }
  .card {
    border: 1px solid #e5e7eb;
    border-radius: 8px;
    padding: 10pt 12pt;
    margin-bottom: 8pt;
    break-inside: avoid;
  }
  .step { display: flex; gap: 10pt; align-items: flex-start; }
  .step-number {
    flex-shrink: 0;
    width: 20pt;
    height: 20pt;
    border-radius: 50%;
    background: #7c3aed;
    color: #ffffff;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .badge {
    display: inline-block;
    font-size: 8.5pt;
    background: #f3f4f6;
    border-radius: 999px;
    padding: 1pt 8pt;
  }
  .benefit { font-weight: 600; }
  .where { font-size: 9.5pt; margin-bottom: 0; }
  .manual-item { border-top: 1px solid #e5e7eb; padding-top: 10pt; margin-top: 12pt; }
  .manual-item:first-of-type { border-top: none; margin-top: 0; }
  .keep-together { break-inside: avoid; }
  .steps { padding-left: 16pt; margin: 6pt 0; }
  .steps li { margin-bottom: 3pt; }
  .tips { list-style: none; background: #f3f4f6; border-radius: 6px; padding: 6pt 10pt; color: #4b5563; margin: 6pt 0; }
  figure { margin: 8pt 0 0; break-inside: avoid; }
  figure img { width: 100%; height: auto; border: 1px solid #e5e7eb; border-radius: 6px; display: block; }
  figcaption { font-size: 8.5pt; color: #6b7280; margin-top: 3pt; }
  .faq-item { border-bottom: 1px solid #e5e7eb; padding: 8pt 0; break-inside: avoid; }
  .faq-item h3 { font-size: 11pt; }
`;

function buildHtml(): string {
  return `<!doctype html>
<html lang="pl">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(DOCUMENT_TITLE)}</title>
<style>${STYLES}</style>
</head>
<body>
${titlePage()}
${tableOfContents()}
${startSection()}
${featuresSection()}
${manualSection()}
${faqSection()}
</body>
</html>`;
}

/** Stopka Chromium: własne style, bo szablon nie dziedziczy CSS dokumentu. */
const FOOTER_TEMPLATE = `<div style="width: 100%; font-size: 8pt; color: #6b7280; text-align: center; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;">
  ${escapeHtml(FOOTER_LABEL)} · strona <span class="pageNumber"></span> z <span class="totalPages"></span>
</div>`;

/** Długość wpisu tabeli xref w PDF: zawsze 20 bajtów („nnnnnnnnnn ggggg n“ + spacja + LF). */
const XREF_OFFSET_DIGITS = 10;

/**
 * Dopisuje do PDF pole „Keywords” z wersją treści przez przyrostową aktualizację
 * (PDF 1.7, 7.5.6): nowy słownik Info, sekcja xref z jednym wpisem i trailer
 * z /Prev. Chromium nie pozwala ustawić Keywords przy page.pdf(), a dopisanie
 * na końcu pliku nie przesuwa istniejących obiektów, więc nie trzeba
 * przeliczać starej tabeli xref ani dodawać biblioteki do edycji PDF.
 */
function addVersionKeyword(pdfPath: string, keyword: string): void {
  const original = fs.readFileSync(pdfPath);
  const text = original.toString("latin1");
  const trailer = /trailer\s*<<([\s\S]*?)>>\s*startxref\s*(\d+)\s*%%EOF\s*$/.exec(text);
  const trailerDict = trailer?.[1] ?? "";
  const size = /\/Size (\d+)/.exec(trailerDict);
  const root = /\/Root (\d+ \d+ R)/.exec(trailerDict);
  const infoRef = /\/Info (\d+) (\d+) R/.exec(trailerDict);
  if (!trailer || !size || !root || !infoRef) {
    throw new Error("Nieoczekiwany trailer PDF z Chromium (oczekiwana tabela xref z /Size, /Root, /Info)");
  }
  const infoBody = new RegExp(`(?:^|\\n)${infoRef[1]} ${infoRef[2]} obj\\s*<<([\\s\\S]*?)>>\\s*endobj`).exec(text);
  if (!infoBody) throw new Error("Brak słownika Info w PDF z Chromium");

  const objectNumber = Number(size[1]);
  const separator = text.endsWith("\n") ? "" : "\n";
  const infoObject = `${separator}${objectNumber} 0 obj\n<<${infoBody[1]}\n/Keywords (${keyword})>>\nendobj\n`;
  const objectOffset = original.length + Buffer.byteLength(separator, "latin1");
  const xrefOffset = original.length + Buffer.byteLength(infoObject, "latin1");
  const update =
    infoObject +
    `xref\n${objectNumber} 1\n${String(objectOffset).padStart(XREF_OFFSET_DIGITS, "0")} 00000 n \n` +
    `trailer\n<</Size ${objectNumber + 1}\n/Root ${root[1]}\n/Info ${objectNumber} 0 R\n/Prev ${trailer[2]}>>\n` +
    `startxref\n${xrefOffset}\n%%EOF\n`;
  fs.writeFileSync(pdfPath, Buffer.concat([original, Buffer.from(update, "latin1")]));
}

async function generate(): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(buildHtml(), { waitUntil: "load" });
    await page.pdf({
      path: OUTPUT_PATH,
      format: "A4",
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: "<div></div>",
      footerTemplate: FOOTER_TEMPLATE,
      margin: PAGE_MARGIN,
    });
  } finally {
    await browser.close();
  }
  addVersionKeyword(OUTPUT_PATH, helpPdfVersionKeyword());
  const sizeKb = Math.round(fs.statSync(OUTPUT_PATH).size / 1024);
  console.log(`Zapisano ${path.relative(process.cwd(), OUTPUT_PATH)} (${sizeKb} KB)`);
}

generate().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
