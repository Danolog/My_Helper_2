import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * Ramki na prawdziwe zrzuty aplikacji (public/marketing/; robi je workflow
 * Marketing Screenshots z gałęzi feat/zrzuty-ci, start po wypchnięciu feat/zrzuty-*; poza main,
 * bo strażnik jobów z bazą #190/#194; docs/marketing/zrzuty.md). Wymiary to wymiary plików PNG —
 * next/image rezerwuje miejsce i nie przesuwa układu przy wczytaniu.
 */
const DESKTOP_SIZE = { width: 1440, height: 900 } as const;
const PHONE_SIZE = { width: 780, height: 1688 } as const;

type ShotProps = {
  src: string;
  alt: string;
  /** Wariant do ciemnego motywu; bez niego jasny zrzut zostaje w obu motywach. */
  darkSrc?: string;
  sizes: string;
  /** Preload (Next 16 `preload`, dawne `priority`) — tylko obraz LCP w hero. */
  preload?: boolean;
  className?: string;
};

/**
 * Jasny i ciemny zrzut przełączane klasą `dark` (next-themes), a nie
 * `prefers-color-scheme`: motyw strony może być wybrany ręcznie.
 *
 * Preload dostaje tylko wariant jasny. Ciemny jest lazy: ukryty (`display:none`)
 * obraz lazy przeglądarka pobiera dopiero, gdy stanie się widoczny, więc w jasnym
 * motywie nie ściągamy drugiego pliku na ścieżce LCP. Koszt: w ciemnym motywie
 * hero ładuje się bez preloadu.
 */
function ThemedImage({ src, darkSrc, alt, sizes, preload = false, size }: ShotProps & { size: { width: number; height: number } }) {
  const common = { alt, sizes, width: size.width, height: size.height, className: "h-auto w-full" };
  if (!darkSrc) return <Image src={src} {...common} preload={preload} />;
  return (
    <>
      <Image src={src} {...common} preload={preload} className={cn(common.className, "dark:hidden")} />
      <Image src={darkSrc} {...common} loading="lazy" className={cn(common.className, "hidden dark:block")} />
    </>
  );
}

export function DesktopShot({ className, ...props }: ShotProps) {
  return (
    <div className={cn("overflow-hidden rounded-2xl border border-border bg-card shadow-[var(--shadow-warm-lg)]", className)}>
      <div className="flex items-center gap-1.5 border-b border-border px-4 py-2.5" aria-hidden="true">
        <span className="size-2.5 rounded-full bg-border" />
        <span className="size-2.5 rounded-full bg-border" />
        <span className="size-2.5 rounded-full bg-border" />
      </div>
      <ThemedImage {...props} size={DESKTOP_SIZE} />
    </div>
  );
}

export function PhoneShot({ className, ...props }: ShotProps) {
  return (
    <div className={cn("overflow-hidden rounded-[2rem] border-[6px] border-foreground/85 bg-card shadow-[var(--shadow-warm-xl)]", className)}>
      <ThemedImage {...props} size={PHONE_SIZE} />
    </div>
  );
}
