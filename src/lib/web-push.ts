/**
 * Czy klucze VAPID są skonfigurowane.
 *
 * Wysyłka push jest wyłącznie w `lib/push.ts` (`sendPushNotification`):
 * tam są zamrożenie modułu, blokada salonu demo i zapis w `notifications`.
 * Nie dodawać tu drugiej drogi wysyłki, bo ominęłaby te blokady.
 */
export function isPushConfigured(): boolean {
  return !!(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}
