"use client";

import { Bell, CreditCard, MessageSquare, Save, CheckCircle } from "lucide-react";
import { useModuleEnabled } from "@/components/dashboard/modules-provider";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { SmsMode } from "@/lib/salon-phone-sms";
import type { NotificationChannelSettings } from "../_types";

/**
 * Opcje trybu SMS: w każdej krótko, kto wysyła i kto płaci. Tryb "provider"
 * (wysyłka przez MyHelper) mogą wybrać tylko salony, dla których serwer zgłasza
 * dostępną wysyłkę (`smsProviderAvailable`); pozostałe widzą go wyłączonego.
 */
const SMS_MODE_OPTIONS: { value: SmsMode; label: string; description: string }[] = [
  {
    value: "off",
    label: "Wyłączone",
    description: "Aplikacja nie przygotowuje ani nie wysyła SMS-ów do klientów. Nikt za nic nie płaci.",
  },
  {
    value: "phone",
    label: "Z telefonu salonu",
    description:
      "Aplikacja przygotuje treść SMS-a do wizyty, a Ty wyślesz go ze swojego telefonu jak zwykłą wiadomość. Klient zobaczy numer, z którego wysyłasz, i może na niego odpisać lub zadzwonić. Jeśli nie chcesz pokazywać prywatnego numeru, wysyłaj z telefonu salonu. MyHelper nie pobiera za to opłat, SMS rozlicza Twój operator.",
  },
  {
    value: "provider",
    label: "Automatycznie przez MyHelper",
    description:
      "MyHelper sam wyśle klientom SMS-y o wizytach, np. przypomnienie przed wizytą — nie musisz nic klikać. Nadawcą jest „MyHelper”, więc klient nie może na taki SMS odpisać. W okresie testów koszt SMS-ów pokrywa MyHelper.",
  },
];

/** Opis przy trybie "provider", gdy salon nie może go wybrać. */
const SMS_PROVIDER_SOON = "Wkrótce — pakiety SMS.";

/**
 * Opis, gdy salon ma zapisany tryb "provider", ale wysyłka przez MyHelper
 * jest dla niego wstrzymana: aplikacja działa wtedy jak w trybie "phone"
 * (`resolveSmsMode`).
 */
const SMS_PROVIDER_PAUSED =
  "Wysyłka automatyczna jest teraz wstrzymana. Do tego czasu aplikacja przygotuje SMS-y do wysłania z Twojego telefonu.";

interface NotificationTypeSettingsProps {
  channelSettings: NotificationChannelSettings;
  savingChannels: boolean;
  channelsSavedSuccessfully: boolean;
  onChannelChange: React.Dispatch<
    React.SetStateAction<NotificationChannelSettings>
  >;
  onSave: () => Promise<void>;
  /** Czy salon może wybrać tryb "provider" (z GET notification-type-settings). */
  smsProviderAvailable?: boolean;
}

export function NotificationTypeSettings({
  channelSettings,
  savingChannels,
  channelsSavedSuccessfully,
  onChannelChange,
  onSave,
  smsProviderAvailable = false,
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
        Wybierz, jakie kanały powiadomień mają być aktywne dla Twojego salonu.
      </p>
      <div className="space-y-4">
        {/* Przełącznik smsReminders ukryty: cron SMS 1h go nie czyta, a wysyłka przez MyHelper jest niedostępna (regulamin pkt 3, 12.4). Wraca razem z wysyłką przez dostawcę i podpięciem pod findDueSmsReminders. */}
        {/* Push Reminders */}
        {pushEnabled && (
          <div className="flex items-center justify-between p-4 bg-card text-card-foreground rounded-lg border">
            <div className="flex items-center gap-3">
              <Bell className="w-5 h-5 shrink-0 text-info" aria-hidden="true" />
              <div>
                <div className="font-medium">Powiadomienia Push</div>
                <div className="text-sm text-muted-foreground">
                  Wysyłaj push 1h i 24h przed wizytą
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
        <div className="flex items-center justify-between p-4 bg-card text-card-foreground rounded-lg border">
          <div className="flex items-center gap-3">
            <CreditCard className="w-5 h-5 shrink-0 text-info" aria-hidden="true" />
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
        className="mt-4 p-4 bg-card text-card-foreground rounded-lg border"
        data-testid="sms-mode-settings"
      >
        <legend className="sr-only">SMS do klientów</legend>
        <div className="flex items-center gap-3 mb-3">
          {/* shrink-0: obok długiego opisu flex ściskał ikonę do kilku pikseli. */}
          <MessageSquare className="w-5 h-5 shrink-0 text-info" aria-hidden="true" />
          <div>
            <div className="font-medium">SMS do klientów</div>
            <div className="text-sm text-muted-foreground">
              Wybierz, kto wysyła klientom SMS-y o wizytach, np. przypomnienie przed
              wizytą.
            </div>
          </div>
        </div>
        <div className="space-y-2">
          {SMS_MODE_OPTIONS.map((option) => {
            const checked = channelSettings.smsMode === option.value;
            const unavailable = option.value === "provider" && !smsProviderAvailable;
            const note = unavailable ? (checked ? SMS_PROVIDER_PAUSED : SMS_PROVIDER_SOON) : null;
            const noteId = note ? `sms-mode-${option.value}-note` : undefined;
            return (
              <label
                key={option.value}
                className={`flex items-start gap-3 p-3 rounded-md border has-[:checked]:border-info has-[:checked]:bg-info/5 ${
                  unavailable ? "cursor-not-allowed opacity-70" : "cursor-pointer"
                }`}
              >
                <input
                  type="radio"
                  name="smsMode"
                  value={option.value}
                  checked={checked}
                  disabled={unavailable}
                  aria-describedby={noteId}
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
                  {note && (
                    <span
                      id={noteId}
                      className="block text-sm font-medium mt-1"
                      data-testid={`sms-mode-${option.value}-note`}
                    >
                      {note}
                    </span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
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
