import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, CreditCard, ShieldAlert } from "lucide-react";
import { SalonPlansTable, type SalonPlanRow } from "@/components/admin/salon-plans-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { requirePlatformAdmin, isAuthError } from "@/lib/auth-middleware";
// Lista wielu salonów naraz: nazwane wyjście puli systemowej, dopiero po
// sprawdzeniu administratora platformy.
import { listSalonPlansForAdmin } from "@/lib/server/system";

/**
 * /admin/plany — przełącznik planu salonu (Basic/Pro) dla administratora
 * platformy. Sprawdzenie po stronie serwera tą samą bramką co trasa API
 * (`requirePlatformAdmin`, lista `ADMIN_EMAILS`): właściciel salonu spoza listy
 * widzi „Brak dostępu”, a lista salonów nie jest nawet czytana.
 */
export default async function AdminPlansPage() {
  const authResult = await requirePlatformAdmin();
  if (isAuthError(authResult)) {
    if (authResult.status === 401) redirect("/login?returnTo=/admin/plany");
    return <AccessDenied />;
  }

  const entries = await listSalonPlansForAdmin();
  // Daty jako napisy ISO — ten sam kształt, co odpowiedź POST w komponencie klienta.
  const rows: SalonPlanRow[] = entries.map((e) => ({
    ...e,
    trialEndsAt: e.trialEndsAt ? e.trialEndsAt.toISOString() : null,
    pilotEndsAt: e.pilotEndsAt ? e.pilotEndsAt.toISOString() : null,
  }));

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl">
      <div className="flex items-center gap-4 mb-8">
        <div className="flex items-center justify-center w-12 h-12 rounded-xl bg-primary/10">
          <CreditCard className="h-7 w-7 text-primary" />
        </div>
        <div>
          <h1 className="text-3xl font-bold">Plany salonów</h1>
          <p className="text-muted-foreground">
            Zmiana planu, przedłużenie okresu próbnego i pilotaż bez płatności. Subskrypcje ze Stripe są wyłączone.
          </p>
        </div>
      </div>

      <SalonPlansTable initialRows={rows} />

      <div className="mt-8">
        <Button asChild variant="outline">
          <Link href="/admin">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Powrót do panelu administracyjnego
          </Link>
        </Button>
      </div>
    </div>
  );
}

function AccessDenied() {
  return (
    <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center p-4">
      <Card className="w-full max-w-md text-center">
        <CardHeader>
          <div className="flex justify-center mb-4">
            <div className="flex items-center justify-center w-16 h-16 rounded-full bg-destructive/10">
              <ShieldAlert className="h-8 w-8 text-destructive" />
            </div>
          </div>
          <CardTitle className="text-2xl">Brak dostępu</CardTitle>
          <CardDescription className="text-base">
            Ta strona jest dostępna tylko dla administratora platformy.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link href="/dashboard">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Przejdź do panelu
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
