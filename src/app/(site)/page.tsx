import { DlaSalonowCta } from "./dla-salonow/_components/DlaSalonowCta";
import { DlaSalonowFeatures } from "./dla-salonow/_components/DlaSalonowFeatures";
import { DlaSalonowHero } from "./dla-salonow/_components/DlaSalonowHero";
import { DlaSalonowPricing } from "./dla-salonow/_components/DlaSalonowPricing";

/**
 * Strona główna `/` — strona sprzedażowa dla właścicieli salonów. Bez wyboru
 * roli i bez sekcji dla klientów: lista salonów jest zamrożona
 * (`salonCatalog` w src/lib/features.ts), a klient rezerwuje z linku
 * swojego salonu. Dawny adres `/dla-salonow` przekierowuje tutaj.
 *
 * Obrazy to prawdziwe zrzuty aplikacji z public/marketing/ (dane
 * scripts/seed-demo.ts). Zrzuty robi workflow Marketing Screenshots z gałęzi
 * feat/zrzuty-ci (start po wypchnięciu feat/zrzuty-*); poza main, bo strażnik jobów z bazą
 * (#190/#194). Instrukcja: docs/marketing/zrzuty.md.
 */
export default function Home() {
  return (
    <div className="flex-1">
      <DlaSalonowHero />
      <DlaSalonowFeatures />
      <DlaSalonowPricing />
      <DlaSalonowCta />
    </div>
  );
}
