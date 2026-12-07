import Image from "next/image";
import Link from "next/link";
import { ArrowRight, CircleHelp, Lightbulb, MapPin } from "lucide-react";
import { RoleGate } from "@/components/dashboard/role-gate";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requireDashboardAccess } from "@/lib/session";
import {
  FAQ,
  FEATURES,
  FEATURES_INTRO,
  HELP_INTRO,
  HELP_SECTIONS,
  MANUAL,
  MANUAL_INTRO,
  MODULE_BADGE,
  SCREENSHOT_HEIGHT,
  SCREENSHOT_WIDTH,
  START_INTRO,
  START_STEPS,
  type HelpLink,
  type HelpScreenshot,
} from "./content";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Pomoc — MyHelper",
};

/** Kolejność spisu treści = kolejność sekcji na stronie. */
const TABLE_OF_CONTENTS = [
  HELP_SECTIONS.start,
  HELP_SECTIONS.features,
  HELP_SECTIONS.manual,
  HELP_SECTIONS.faq,
];

/**
 * Pomoc dla właściciela salonu (`/dashboard/pomoc`): statyczna treść
 * z `content.ts`, bez odczytu danych salonu.
 *
 * Własna bramka (`requireDashboardAccess`), bo layout panelu nie przerywa
 * odpowiedzi dla konta bez salonu (pilnuje tego
 * `__tests__/app/dashboard-pages-guard.test.ts`). `RoleGate` trzyma tę samą
 * zasadę co menu: trasa bez wpisu w mapie ról jest tylko dla właściciela.
 */
export default async function HelpPage() {
  const { allowed } = await requireDashboardAccess();
  if (!allowed) return null;

  return (
    <RoleGate allow={["owner"]}>
      <div className="container mx-auto max-w-5xl p-6 space-y-12">
        <header className="space-y-2">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <CircleHelp className="h-6 w-6 text-primary" aria-hidden="true" />
            Pomoc
          </h1>
          <p className="text-muted-foreground">{HELP_INTRO}</p>
        </header>

        <TableOfContents />
        <StartSection />
        <FeaturesSection />
        <ManualSectionList />
        <FaqSection />
      </div>
    </RoleGate>
  );
}

function TableOfContents() {
  return (
    <nav aria-label="Spis treści" className="rounded-lg border bg-card p-5">
      <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
        Spis treści
      </h2>
      <ol className="grid gap-2 sm:grid-cols-2 list-decimal list-inside text-sm">
        {TABLE_OF_CONTENTS.map((section) => (
          <li key={section.id}>
            <a href={`#${section.id}`} className="font-medium text-primary hover:underline">
              {section.title}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Nagłówek sekcji z kotwicą; `scroll-mt` zostawia miejsce pod przyklejonym nagłówkiem na telefonie. */
function SectionHeading({ id, title, intro }: { id: string; title: string; intro: string }) {
  return (
    <div className="space-y-2">
      <h2 id={id} className="text-xl font-semibold scroll-mt-20">
        {title}
      </h2>
      <p className="text-muted-foreground">{intro}</p>
    </div>
  );
}

function PanelLink({ link }: { link: HelpLink }) {
  return (
    <Link
      href={link.href}
      className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
    >
      {link.label}
      <ArrowRight className="h-4 w-4" aria-hidden="true" />
    </Link>
  );
}

function Where({ children }: { children: string }) {
  return (
    <p className="flex items-start gap-2 text-sm">
      <MapPin className="h-4 w-4 mt-0.5 shrink-0 text-primary" aria-hidden="true" />
      <span>
        <span className="font-medium">Gdzie: </span>
        {children}
      </span>
    </p>
  );
}

function Screenshot({ shot }: { shot: HelpScreenshot }) {
  return (
    <figure className="space-y-2">
      <Image
        src={shot.src}
        alt={shot.alt}
        width={SCREENSHOT_WIDTH}
        height={SCREENSHOT_HEIGHT}
        sizes="(min-width: 1024px) 896px, 100vw"
        className="w-full h-auto rounded-lg border shadow-sm"
      />
      <figcaption className="text-xs text-muted-foreground">{shot.caption}</figcaption>
    </figure>
  );
}

function StartSection() {
  const { id, title } = HELP_SECTIONS.start;
  return (
    <section aria-labelledby={id} className="space-y-6">
      <SectionHeading id={id} title={title} intro={START_INTRO} />
      <ol className="space-y-4">
        {START_STEPS.map((step, index) => (
          <li key={step.id}>
            <Card>
              <CardHeader className="flex flex-row items-start gap-4 space-y-0">
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground text-sm font-bold"
                  aria-hidden="true"
                >
                  {index + 1}
                </span>
                <div className="space-y-1">
                  <CardTitle className="text-lg">
                    <span className="sr-only">Krok {index + 1}: </span>
                    {step.title}
                  </CardTitle>
                  <CardDescription>{step.what}</CardDescription>
                </div>
              </CardHeader>
              <CardContent className="space-y-3 sm:pl-[4.5rem]">
                <Where>{step.where}</Where>
                <PanelLink link={step.link} />
              </CardContent>
            </Card>
          </li>
        ))}
      </ol>
    </section>
  );
}

function FeaturesSection() {
  const { id, title } = HELP_SECTIONS.features;
  return (
    <section aria-labelledby={id} className="space-y-6">
      <SectionHeading id={id} title={title} intro={FEATURES_INTRO} />
      <ul className="grid gap-4 md:grid-cols-2">
        {FEATURES.map((feature) => (
          <li key={feature.id} className="flex">
            <Card className="flex w-full flex-col">
              <CardHeader className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-base">{feature.title}</CardTitle>
                  {feature.requiresModule && <Badge variant="secondary">{MODULE_BADGE}</Badge>}
                </div>
                <p className="flex items-start gap-2 text-sm font-medium">
                  <Lightbulb className="h-4 w-4 mt-0.5 shrink-0 text-primary" aria-hidden="true" />
                  <span>{feature.benefit}</span>
                </p>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3">
                <p className="text-sm text-muted-foreground">{feature.howTo}</p>
                <div className="mt-auto space-y-3">
                  <Where>{feature.where}</Where>
                  {feature.link && <PanelLink link={feature.link} />}
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ManualSectionList() {
  const { id, title } = HELP_SECTIONS.manual;
  return (
    <section aria-labelledby={id} className="space-y-6">
      <SectionHeading id={id} title={title} intro={MANUAL_INTRO} />
      <nav aria-label="Ekrany w instrukcji" className="flex flex-wrap gap-2">
        {MANUAL.map((item) => (
          <a
            key={item.id}
            href={`#instrukcja-${item.id}`}
            className="rounded-full border px-3 py-1 text-sm hover:bg-accent/50 transition-colors"
          >
            {item.title}
          </a>
        ))}
      </nav>
      <div className="space-y-6">
        {MANUAL.map((item) => (
          <Card key={item.id}>
            <CardHeader>
              <CardTitle id={`instrukcja-${item.id}`} className="text-lg scroll-mt-20">
                {item.title}
              </CardTitle>
              <CardDescription>{item.intro}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <ol className="list-decimal space-y-2 pl-5 text-sm">
                {item.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
              {item.tips && item.tips.length > 0 && (
                <ul className="space-y-1 rounded-md bg-muted p-3 text-sm text-muted-foreground">
                  {item.tips.map((tip) => (
                    <li key={tip}>{tip}</li>
                  ))}
                </ul>
              )}
              {item.screenshots?.map((shot) => (
                <Screenshot key={shot.src} shot={shot} />
              ))}
              {item.link && <PanelLink link={item.link} />}
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

function FaqSection() {
  const { id, title } = HELP_SECTIONS.faq;
  return (
    <section aria-labelledby={id} className="space-y-6">
      <SectionHeading
        id={id}
        title={title}
        intro="Kliknij pytanie, żeby zobaczyć odpowiedź."
      />
      <div className="divide-y rounded-lg border bg-card">
        {FAQ.map((item) => (
          <details key={item.question} className="group p-4">
            <summary className="cursor-pointer font-medium marker:text-primary">
              {item.question}
            </summary>
            <p className="mt-2 text-sm text-muted-foreground">{item.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
