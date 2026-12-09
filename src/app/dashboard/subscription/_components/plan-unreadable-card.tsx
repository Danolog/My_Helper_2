"use client";

import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { pastDueNoticeText, statusColor, statusLabel } from "../_types";
import type { AccessData, SubscriptionData } from "../_types";

interface PlanUnreadableCardProps {
  subscription: SubscriptionData;
  access: AccessData | null;
  purchaseBlockedUntil: string | null;
}

/**
 * Wiersz subskrypcji bez odczytanego planu (plan = null, np. plan usunięty):
 * status, informacja o braku planu i kontakt. Bez przycisków zmiany planu.
 */
export function PlanUnreadableCard({
  subscription,
  access,
  purchaseBlockedUntil,
}: PlanUnreadableCardProps) {
  return (
    <Card data-testid="plan-unreadable">
      <CardHeader>
        <div className="flex items-center justify-between">
          <div>
            <CardTitle className="text-xl">Subskrypcja</CardTitle>
            <CardDescription>
              Nie można odczytać planu tej subskrypcji.
            </CardDescription>
          </div>
          <Badge className={statusColor(subscription.status)}>
            {statusLabel(subscription.status)}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {subscription.status === "past_due" && (
          <div className="flex items-start gap-3 p-4 rounded-lg bg-amber-50 border border-amber-200 dark:bg-amber-950/20 dark:border-amber-800">
            <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <p className="text-sm font-medium text-amber-800 dark:text-amber-200">
                Zaległa płatność
              </p>
              <p className="text-sm text-amber-600 dark:text-amber-300">
                {pastDueNoticeText(access, purchaseBlockedUntil)}
              </p>
            </div>
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          Nie można odczytać planu, więc zmiana planu w panelu jest niedostępna.
          Skontaktuj się z obsługą: {SUPPORT_CONTACT}.
        </p>
      </CardContent>
    </Card>
  );
}
