import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isValidUuid } from "@/lib/api-validation";
import { isDemoSalon } from "@/lib/demo-salon";
import { getSalonNoticeTemplate, type SalonNoticeBlock } from "@/lib/legal/salon-notice";
import { readSalonWriteAccess } from "@/lib/salon-write-access";
import { buildHostedSalonNotice, readSalonNoticeRow } from "@/lib/server/salon-privacy-notice";

/**
 * `/salons/<id>/klauzula` — informacja salonu o przetwarzaniu danych klientów, przygotowana
 * przez MyHelpera według wzoru zaakceptowanego przez właściciela (`@/lib/legal/salon-notice`).
 * Administratorem jest salon; strona tylko pokazuje treść w jego imieniu.
 *
 * Renderowana przy każdym żądaniu (`force-dynamic`, bez pamięci podręcznej między salonami),
 * metadane stałe i noindex. Ta sama odpowiedź 404 (nie zdradza, czy salon istnieje) dla:
 * złego id, salonu demo, braku salonu, braku akceptacji albo wycofania, wersji wzoru spoza
 * rejestru, braku danych wymaganych (`buildSalonNotice` = null) i salonu tylko do odczytu
 * (wycofanie zawsze możliwe: wygasły dostęp zdejmuje stronę, decyzja CRCO).
 *
 * Dane salonu: jeden wiersz `salons` przez forSalon. Tekst wyłącznie jako węzły tekstowe;
 * linkami stają się tylko adresy zapisane w samym wzorze (np. lista podprocesorów), nigdy
 * adres wpisany przez salon.
 */
export const dynamic = "force-dynamic";

const TITLE = "Informacja o przetwarzaniu danych — MyHelper";
const DESCRIPTION = "Informacja salonu o przetwarzaniu danych klientów.";

export const metadata: Metadata = {
  title: { absolute: TITLE },
  description: DESCRIPTION,
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

type PageProps = { params: Promise<{ id: string }> };

/** Adresy https zapisane w treści wersji wzoru (bez kropki lub przecinka na końcu zdania). */
function templateLinks(templateId: string): string[] {
  const template = getSalonNoticeTemplate(templateId);
  if (!template) return [];
  const found = JSON.stringify(template).match(/https:\/\/[^\s"\\]+/g) ?? [];
  const links = found.map((url) => url.replace(/[.,;:)]+$/, ""));
  return [...new Set(links)].sort((a, b) => b.length - a.length);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Tekst z linkami tylko dla adresów ze wzoru. */
function Linked({ text, links }: { text: string; links: string[] }) {
  if (links.length === 0) return <>{text}</>;
  const parts = text.split(new RegExp(`(${links.map(escapeRegExp).join("|")})`));
  return (
    <>
      {parts.map((part, i) =>
        links.includes(part) ? (
          <a key={i} href={part} className="underline" rel="noopener noreferrer" target="_blank">
            {part}
          </a>
        ) : (
          part
        )
      )}
    </>
  );
}

function Block({ block, links }: { block: SalonNoticeBlock; links: string[] }) {
  if (block.kind === "paragraph") {
    return (
      <p>
        <Linked text={block.text} links={links} />
      </p>
    );
  }
  if (block.kind === "list") {
    return (
      <ul className="list-disc space-y-1 pl-6">
        {block.items.map((item, i) => (
          <li key={i}>
            <Linked text={item} links={links} />
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left text-sm">
        <thead>
          <tr>
            {block.columns.map((column, i) => (
              <th key={i} className="border p-2 font-semibold">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className="border p-2 align-top">
                  <Linked text={cell} links={links} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatDate(date: Date): string | null {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("pl-PL", {
    timeZone: "Europe/Warsaw",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

export default async function SalonNoticePage({ params }: PageProps) {
  const { id } = await params;
  if (!isValidUuid(id) || isDemoSalon(id)) notFound();

  const row = await readSalonNoticeRow(id);
  if (!row) notFound();
  const notice = buildHostedSalonNotice(id, row);
  if (!notice) notFound();
  if ((await readSalonWriteAccess(id)).mode !== "full") notFound();

  const links = templateLinks(notice.templateId);
  const lastChange = formatDate(row.updatedAt);

  return (
    <div className="container mx-auto max-w-3xl space-y-6 p-4 text-base leading-relaxed sm:p-6">
      <h1 className="text-2xl font-bold">{notice.title}</h1>
      {notice.intro.map((line, i) => (
        <p key={i} className="text-muted-foreground">
          <Linked text={line} links={links} />
        </p>
      ))}
      {lastChange && (
        <p className="text-muted-foreground" data-testid="salon-notice-last-change">
          Ostatnia zmiana danych salonu: {lastChange}
        </p>
      )}
      {notice.sections.map((section, i) => (
        <section key={i} className="space-y-3">
          <h2 className="text-lg font-semibold">{section.heading}</h2>
          {section.blocks.map((block, j) => (
            <Block key={j} block={block} links={links} />
          ))}
        </section>
      ))}
      {notice.footer.map((line, i) => (
        <p key={i} className="text-sm text-muted-foreground">
          <Linked text={line} links={links} />
        </p>
      ))}
    </div>
  );
}
