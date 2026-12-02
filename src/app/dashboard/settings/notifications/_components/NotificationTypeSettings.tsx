"use client";

import { Bell, CreditCard, MessageSquare, Smartphone, Save, CheckCircle } from "lucide-react";
import { useModuleEnabled } from "@/components/dashboard/modules-provider";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { SmsMode } from "@/lib/salon-phone-sms";
import type { NotificationChannelSettings } from "../_types";

/**
 * Opcje trybu SMS. Teksty nie mogą obiecywać, że MyHelper wysyła SMS:
 * w trybie "phone" wysyła salon ze swojego telefonu (regulamin pkt 3 i 12.4).
 */
const SMS_MODE_OPTIONS: { value: SmsMode; label: string; description: string }[] = [
  {
    value: "off",
    label: "Wyłączone",
    description: "Aplikacja nie przygotowuje SMS-ów do klientów.",
  },
  {
    value: "phone",
    label: "Z telefonu salonu",
    description:
      "Aplikacja przygotuje treść SMS-a do wizyty, a Ty wyślesz go ze swojego telefonu jak zwykłą wiadomość. MyHelper nie pobiera za to opłat, SMS rozlicza Twój operator.",
  },
];

interface NotificationTypeSettingsProps {
  channelSettings: NotificationChannelSettings;
  savingChannels: boolean;
  channelsSavedSuccessfully: boolean;
  onChannelChange: React.Dispatch<
    React.SetStateAction<NotificationChannelSettings>
  >;
  onSave: () => Promise<void>;
}

export function NotificationTypeSettings({
  channelSettings,
  savingChannels,
  channelsSavedSuccessfully,
  onChannelChange,
  onSave,
}: NotificationTypeSettingsProps) {
  // Push to modul pushNotifications z rejestru (src/lib/features.ts) —
  // wylaczony albo zamrozony chowa przelacznik.
  const pushEnabled = useModuleEnabled("pushNotifications");

  return (
    <div
      className="mb-6 border rounded-lg p-6 bg-info/10 border-info/40"
      data-testid="notification-channels-settings"
    >
      <div className="flex items-center gap-2 mb-4">
        <Bell className="w-5 h-5 text-info" />
        <h2 className="text-xl font-semibold text-info">
          Kanały powiadomień
        </h2>
      </div>
      <p className="text-sm text-muted-foreground mb-6">
        Wybierz jakie kanały powiadomień maja być aktywne dla Twojego salonu.
      </p>
      <div className="space-y-4">
        {/* SMS Reminders */}
        <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 rounded-lg border">
          <div className="flex items-center gap-3">
            <Smartphone className="w-5 h-5 text-info" />
            <div>
              <div className="font-medium">Przypomnienia SMS</div>
              <div className="text-sm text-muted-foreground">
                Wysyłaj SMS z przypomnieniem 1h przed wizyta
              </div>
            </div>
          </div>
          <Switch
            checked={channelSettings.smsReminders}
            onCheckedChange={(checked) =>
              onChannelChange((prev) => ({ ...prev, smsReminders: checked }))
            }
          />
        </div>
        {/* Push Reminders */}
        {pushEnabled && (
          <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 rounded-lg border">
            <div className="flex items-center gap-3">
              <Bell className="w-5 h-5 text-info" />
              <div>
                <div className="font-medium">Powiadomienia Push</div>
                <div className="text-sm text-muted-foreground">
                  Wysyłaj push 1h i 24h przed wizyta
                </div>
              </div>
            </div>
            <Switch
              checked={channelSettings.pushReminders}
              onCheckedChange={(checked) =>
                onChannelChange((prev) => ({ ...prev, pushReminders: checked }))
              }
            />
          </div>
        )}
        {/* Payment Confirmations */}
        <div className="flex items-center justify-between p-4 bg-white dark:bg-gray-900 rounded-lg border">
          <div className="flex items-center gap-3">
            <CreditCard className="w-5 h-5 text-info" />
            <div>
              <div className="font-medium">Potwierdzenia płatności</div>
              <div className="text-sm text-muted-foreground">
                Wysyłaj potwierdzenia po opłaceniu zadatku
              </div>
            </div>
          </div>
          <Switch
            checked={channelSettings.paymentConfirmations}
            onCheckedChange={(checked) =>
              onChannelChange((prev) => ({
                ...prev,
                paymentConfirmations: checked,
              }))
            }
          />
        </div>
      </div>
      {/* Tryb SMS do klientów (osobny klucz settingsJson.smsMode) */}
      <fieldset
        className="mt-4 p-4 bg-white dark:bg-gray-900 rounded-lg border"
        data-testid="sms-mode-settings"
      >
        <legend className="sr-only">SMS do klientów</legend>
        <div className="flex items-center gap-3 mb-3">
          <MessageSquare className="w-5 h-5 text-info" aria-hidden="true" />
          <div>
            <div className="font-medium">SMS do klientów</div>
            <div className="text-sm text-muted-foreground">
              Wiadomości o wizytach, np. przypomnienie dzień przed, wysyłasz ze
              swojego telefonu.
            </div>
          </div>
        </div>
        <div className="space-y-2">
          {SMS_MODE_OPTIONS.map((option) => (
            <label
              key={option.value}
              className="flex items-start gap-3 p-3 rounded-md border cursor-pointer has-[:checked]:border-info has-[:checked]:bg-info/5"
            >
              <input
                type="radio"
                name="smsMode"
                value={option.value}
                checked={channelSettings.smsMode === option.value}
                onChange={() =>
                  onChannelChange((prev) => ({ ...prev, smsMode: option.value }))
                }
                className="mt-1 accent-info"
                data-testid={`sms-mode-${option.value}`}
              />
              <span>
                <span className="block font-medium">{option.label}</span>
                <span className="block text-sm text-muted-foreground">
                  {option.description}
                </span>
              </span>
            </label>
          ))}
        </div>
        <p className="text-sm text-muted-foreground mt-3">
          Wysyłka SMS-ów przez MyHelper jest obecnie niedostępna.
        </p>
      </fieldset>
      <div className="flex items-center gap-3 pt-4">
        <Button
          onClick={onSave}
          disabled={savingChannels}
          className="bg-info text-info-foreground hover:bg-info/90"
          data-testid="save-channels-settings-btn"
        >
          {savingChannels ? (
            "Zapisywanie..."
          ) : channelsSavedSuccessfully ? (
            <>
              <CheckCircle className="w-4 h-4 mr-1" />
              Zapisano!
            </>
          ) : (
            <>
              <Save className="w-4 h-4 mr-1" />
              Zapisz ustawienia
            </>
          )}
        </Button>
        {channelsSavedSuccessfully && (
          <span
            className="text-sm text-success font-medium"
            data-testid="channels-save-success-message"
          >
            Ustawienia zostały zapisane pomyślnie
          </span>
        )}
      </div>
    </div>
  );
}
