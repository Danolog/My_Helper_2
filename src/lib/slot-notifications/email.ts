/**
 * Treść e-maila o okienku (wolnym terminie) do klientki ze zgodą „okienka”.
 * Numer wersji: `SLOT_OFFER_EMAIL_TEMPLATE_VERSION` — zmiana treści tutaj =
 * nowy numer (ślad wysyłki wskazuje, co klientka dostała).
 *
 * Warunki treści (ocena prawna okienek, warunki 3 i 5): nazwa salonu jako
 * nadawcy (temat i podpis), termin, link do rezerwacji i link wypisania
 * działający bez logowania; nic poza okienkiem tego salonu — bez reklamy
 * MyHelper i bez stopki MyHelper (dlatego własny układ, nie
 * `renderEmailLayout`). Teksty dla obu płci.
 *
 * Moduł czysty (bez bazy): adresy przychodzą gotowe.
 */
import { renderEmailButton } from "@/lib/email";
import { escapeHtml } from "@/lib/escape-html";

export interface SlotOfferEmailInput {
  salonName: string;
  /** `YYYY-MM-DD` w strefie salonu. */
  date: string;
  /** `HH:MM` na zegarze salonu. */
  time: string;
  /** Nazwa usługi albo null (termin na dowolną usługę, która się zmieści). */
  serviceName: string | null;
  /** Pełny link rezerwacji z `?zrodlo=okienko` (`slotAnnouncementUrl`). */
  bookingUrl: string;
  /** Pełny link `/wypisz#<token>` zgody, na podstawie której idzie wiadomość. */
  unsubscribeUrl: string;
}

export interface SlotOfferEmail {
  subject: string;
  html: string;
  text: string;
}

const BOOK_BUTTON_LABEL = "Zarezerwuj termin";

/** Dzień po polsku z dniem tygodnia, np. „środa, 9 grudnia”. Data liczona w UTC, bo to już dzień salonu. */
export function formatSlotDay(date: string): string {
  const [year = 0, month = 1, day = 1] = date.split("-").map(Number);
  return new Intl.DateTimeFormat("pl-PL", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

/** Jedno zdanie o terminie: „środa, 9 grudnia, godz. 14:00 (Manicure hybrydowy)”. */
export function slotOfferLabel(input: Pick<SlotOfferEmailInput, "date" | "time" | "serviceName">): string {
  const service = input.serviceName ? ` (${input.serviceName})` : "";
  return `${formatSlotDay(input.date)}, godz. ${input.time}${service}`;
}

/** Temat, HTML i tekst e-maila o okienku. */
export function renderSlotOfferEmail(input: SlotOfferEmailInput): SlotOfferEmail {
  const salon = input.salonName.trim();
  const label = slotOfferLabel(input);
  const subject = `${salon}: wolny termin — ${label}`;

  const intro = `W salonie ${salon} zwolnił się termin: ${label}.`;
  const firstCome = "Termin dostaje osoba, która pierwsza go zarezerwuje. Jeśli będzie już zajęty, po kliknięciu zobaczysz inne wolne godziny.";
  const why = `Ta wiadomość przychodzi, bo na wiadomości o wolnych terminach w salonie ${salon} została zapisana zgoda.`;
  const unsubscribe = "Nie chcesz takich wiadomości? Wypisz się tutaj (bez logowania):";

  const text = [
    "Dzień dobry,",
    "",
    intro,
    `Rezerwacja: ${input.bookingUrl}`,
    "",
    firstCome,
    "",
    salon,
    "",
    "—",
    why,
    `${unsubscribe} ${input.unsubscribeUrl}`,
  ].join("\n");

  const html = `<!doctype html>
<html lang="pl">
<body style="margin:0;padding:0;background:#f6f6f6;font-family:Arial,Helvetica,sans-serif;color:#111;">
  <div style="max-width:560px;margin:0 auto;padding:24px;background:#fff;">
    <p style="font-size:16px;margin:0 0 16px;">Dzień dobry,</p>
    <p style="font-size:16px;margin:0 0 8px;">${escapeHtml(intro)}</p>
    ${renderEmailButton(input.bookingUrl, BOOK_BUTTON_LABEL)}
    <p style="font-size:14px;margin:0 0 16px;">${escapeHtml(firstCome)}</p>
    <p style="font-size:14px;margin:0 0 24px;">${escapeHtml(salon)}</p>
    <hr style="border:none;border-top:1px solid #ddd;margin:24px 0;" />
    <p style="font-size:12px;color:#666;margin:0 0 8px;">${escapeHtml(why)}</p>
    <p style="font-size:12px;color:#666;margin:0;">${escapeHtml(unsubscribe)} <a href="${escapeHtml(input.unsubscribeUrl)}" style="color:#666;">Wypisz mnie</a></p>
  </div>
</body>
</html>`;

  return { subject, html, text };
}
