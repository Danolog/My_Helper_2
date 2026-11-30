"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRouter } from "next/navigation";
import { Menu, Scissors, LogOut } from "lucide-react";
import { UserProfile } from "@/components/auth/user-profile";
import { Button } from "@/components/ui/button";
import { ModeToggle } from "@/components/ui/mode-toggle";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useSession, signOut } from "@/lib/auth-client";
import { clientPortalHomeHref, clientPortalNavLinks } from "@/lib/site-nav-links";

export function ClientHeader() {
  const { data: session } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const handleSignOut = async () => {
    navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_CACHES" });
    await signOut();
    setOpen(false);
    router.replace("/");
    router.refresh();
  };

  const navLinks = clientPortalNavLinks(!!session);

  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(href + "/");

  return (
    <header className="sticky top-0 z-50 border-b bg-background/95 backdrop-blur">
      <div className="container mx-auto flex h-14 items-center justify-between px-4">
        {/* Logo */}
        <Link href={clientPortalHomeHref()} className="flex items-center gap-2 font-bold text-lg">
          <Scissors className="h-5 w-5 text-primary" />
          MyHelper
        </Link>

        {/* Desktop nav */}
        <nav className="hidden md:flex items-center gap-6">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={`text-sm transition-colors hover:text-primary ${
                isActive(link.href)
                  ? "text-primary font-medium"
                  : "text-muted-foreground"
              }`}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        {/* Desktop right side */}
        <div className="hidden md:flex items-center gap-3">
          <ModeToggle />
          {session ? (
            <UserProfile />
          ) : (
            <>
              <Button variant="outline" size="sm" asChild>
                <Link href="/portal/login">Zaloguj się</Link>
              </Button>
              <Button size="sm" asChild>
                <Link href="/portal/register">Zarejestruj się</Link>
              </Button>
            </>
          )}
        </div>

        {/* Mobile hamburger */}
        <div className="flex items-center gap-2 md:hidden">
          <ModeToggle />
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button variant="ghost" size="icon">
                <Menu className="h-5 w-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="right" className="w-72">
              <SheetHeader>
                <SheetTitle>Menu</SheetTitle>
              </SheetHeader>
              <nav className="flex flex-col gap-3 mt-6">
                {navLinks.map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    onClick={() => setOpen(false)}
                    className={`px-3 py-2 rounded-md text-sm ${
                      isActive(link.href)
                        ? "bg-primary/10 text-primary font-medium"
                        : "text-foreground hover:bg-muted"
                    }`}
                  >
                    {link.label}
                  </Link>
                ))}
                <div className="border-t pt-3 mt-3">
                  {session ? (
                    <div className="flex flex-col gap-2">
                      <div className="px-3 py-2 text-sm text-muted-foreground">
                        {session.user?.name || session.user?.email}
                      </div>
                      <Button
                        variant="outline"
                        className="justify-start gap-2 text-destructive hover:text-destructive"
                        onClick={handleSignOut}
                      >
                        <LogOut className="h-4 w-4" />
                        Wyloguj się
                      </Button>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <Button
                        variant="outline"
                        asChild
                        onClick={() => setOpen(false)}
                      >
                        <Link href="/portal/login">Zaloguj się</Link>
                      </Button>
                      <Button asChild onClick={() => setOpen(false)}>
                        <Link href="/portal/register">Zarejestruj się</Link>
                      </Button>
                    </div>
                  )}
                </div>
              </nav>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
