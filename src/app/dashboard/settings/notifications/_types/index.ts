import { DEFAULT_SMS_MODE, type SmsMode } from "@/lib/salon-phone-sms";

export interface BirthdaySettings {
  enabled: boolean;
  giftType: "discount" | "product";
  discountPercentage: number;
  productName: string;
  customMessage: string;
  autoSend: boolean;
}

export interface WeMissYouSettings {
  enabled: boolean;
  inactiveDays: number;
  customMessage: string;
  includeBookingLink: boolean;
  autoSend: boolean;
}

export interface NotificationChannelSettings {
  smsReminders: boolean;
  pushReminders: boolean;
  paymentConfirmations: boolean;
  /** Tryb SMS do klientów (osobny klucz settingsJson.smsMode). */
  smsMode: SmsMode;
}

/** Default values for birthday notification settings */
export const DEFAULT_BIRTHDAY_SETTINGS: BirthdaySettings = {
  enabled: false,
  giftType: "discount",
  discountPercentage: 10,
  productName: "",
  customMessage:
    "Wszystkiego najlepszego z okazji urodzin, {imie}! {salon} życzy Ci wspaniałego dnia!",
  autoSend: false,
};

/** Default values for we-miss-you notification settings */
export const DEFAULT_WE_MISS_YOU_SETTINGS: WeMissYouSettings = {
  enabled: false,
  inactiveDays: 30,
  customMessage:
    "Cześć {imie}! Dawno Cię u nas nie widzieliśmy w {salon}. Minęło już {dni} dni od Twojej ostatniej wizyty. Tęsknimy! Zarezerwuj wizytę i wróć do nas.",
  includeBookingLink: true,
  autoSend: false,
};

/** Default values for notification channel settings */
export const DEFAULT_CHANNEL_SETTINGS: NotificationChannelSettings = {
  smsReminders: true,
  pushReminders: false,
  paymentConfirmations: true,
  smsMode: DEFAULT_SMS_MODE,
};
