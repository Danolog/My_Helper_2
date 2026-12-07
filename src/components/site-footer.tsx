import Link from "next/link";
import { Scissors } from "lucide-react";
import { isFreeToolsOn, isModuleFrozen } from "@/lib/features";
import { FREE_TOOLS_INDEX_PATH } from "@/lib/free-tools/catalog";
import { publishedLegalLinks } from "@/lib/legal/documents";

export function SiteFooter() {
  // Tylko opublikowane dokumenty: link do nieopublikowanego dawałby 404.
  const legalLinks = publishedLegalLinks();
  // Katalog salonów zamrożony (`salonCatalog`): bez linków do listy salonów
  // i strony dla klientów — obie przekierowują na stronę główną.
  const catalogOpen = !isModuleFrozen("salonCatalog");
  // Darmowe narzędzia za flagą `FREE_TOOLS`: bez niej strony dają 404.
  // Stopka na stronie statycznej ma stan flagi z chwili buildu (build jej
  // nie zna, więc link się nie pojawi) — strony sprzedażowe są force-dynamic.
  const freeToolsOn = isFreeToolsOn();

  return (
    <footer className="border-t bg-[oklch(0.22_0.03_55)]" role="contentinfo">
      <div className="container mx-auto px-4 py-8 md:py-12">
        {/* Mobile: compact single-column, Desktop: 4-column grid */}
        <div className="hidden md:grid md:grid-cols-4 gap-8">
          <div>
            <Link href="/" className="flex items-center gap-2 mb-3">
              <div className="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                <Scissors className="h-4 w-4 text-primary" />
              </div>
              <span className="font-[family-name:var(--font-playfair)] text-xl font-bold text-gradient-rose">
                MyHelper
              </span>
            </Link>
            <p className="text-sm text-[oklch(0.60_0.03_55)] leading-relaxed">
              System rezerwacji online dla salonów usługowych.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-sm mb-3 text-[oklch(0.95_0.01_70)]">Dla salonow</h3>
            <ul className="space-y-2 text-sm text-[oklch(0.60_0.03_55)]">
              <li><Link href="/register" className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Zarejestruj salon</Link></li>
              <li><Link href="/pricing" className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Cennik</Link></li>
              {freeToolsOn && (
                <li><Link href={FREE_TOOLS_INDEX_PATH} className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Darmowe narzędzia</Link></li>
              )}
              <li><Link href="/login" className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Logowanie</Link></li>
            </ul>
          </div>
          {catalogOpen && (
            <div>
              <h3 className="font-semibold text-sm mb-3 text-[oklch(0.95_0.01_70)]">Dla klientów</h3>
              <ul className="space-y-2 text-sm text-[oklch(0.60_0.03_55)]">
                <li><Link href="/salons" className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Przeglądaj salony</Link></li>
                <li><Link href="/dla-klientow" className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Portal klienta</Link></li>
              </ul>
            </div>
          )}
          {legalLinks.length > 0 && (
            <div>
              <h3 className="font-semibold text-sm mb-3 text-[oklch(0.95_0.01_70)]">Informacje</h3>
              <ul className="space-y-2 text-sm text-[oklch(0.60_0.03_55)]">
                {legalLinks.map((link) => (
                  <li key={link.key}>
                    <Link href={link.href} className="hover:text-[oklch(0.95_0.01_70)] transition-colors">{link.title}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Mobile: minimal footer */}
        <div className="flex flex-col items-center gap-3 md:hidden">
          <Link href="/" className="flex items-center gap-2">
            <div className="w-7 h-7 rounded-lg bg-primary/10 flex items-center justify-center">
              <Scissors className="h-3.5 w-3.5 text-primary" />
            </div>
            <span className="font-[family-name:var(--font-playfair)] text-lg font-bold text-gradient-rose">
              MyHelper
            </span>
          </Link>
          <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-[oklch(0.60_0.03_55)]">
            {catalogOpen && (
              <Link href="/salons" className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Salony</Link>
            )}
            <Link href="/pricing" className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Cennik</Link>
            {freeToolsOn && (
              <Link href={FREE_TOOLS_INDEX_PATH} className="hover:text-[oklch(0.95_0.01_70)] transition-colors">Darmowe narzędzia</Link>
            )}
            {legalLinks.map((link) => (
              <Link key={link.key} href={link.href} className="hover:text-[oklch(0.95_0.01_70)] transition-colors">{link.title}</Link>
            ))}
          </div>
        </div>

        <div className="border-t border-white/8 mt-6 md:mt-8 pt-4 md:pt-6 text-center text-xs md:text-sm text-[oklch(0.50_0.03_55)]">
          <p>&copy; {new Date().getFullYear()} MyHelper. Wszelkie prawa zastrzezone.</p>
        </div>
      </div>
    </footer>
  );
}
