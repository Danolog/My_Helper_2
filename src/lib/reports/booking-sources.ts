import {
  BOOKING_SOURCES,
  NO_BOOKING_SOURCE_LABEL,
  isBookingSource,
  type BookingSource,
} from "@/lib/booking-source";

/** Wiersz raportu: źródło z listy albo „none” (rezerwacja online bez znacznika). */
export interface BookingSourceRow {
  source: BookingSource | "none";
  label: string;
  count: number;
  /** Udział w rezerwacjach online okresu, w procentach z jednym miejscem po przecinku. */
  share: string;
}

export interface CountRow {
  source: string | null;
  count: number;
}

function share(count: number, total: number): string {
  return total > 0 ? ((count / total) * 100).toFixed(1) : "0.0";
}

/**
 * Wiersze w stałej kolejności listy (także z zerami, żeby salon widział, które
 * kanały nic nie dały) i na końcu „bez oznaczenia”. Wartość spoza listy (nie
 * powinna istnieć — pilnuje jej CHECK) liczy się jako brak oznaczenia.
 */
export function buildBookingSourceRows(rows: CountRow[]): {
  total: number;
  withSource: number;
  bySource: BookingSourceRow[];
} {
  const counts = new Map<BookingSource | "none", number>();
  for (const row of rows) {
    const key = isBookingSource(row.source) ? row.source : "none";
    counts.set(key, (counts.get(key) ?? 0) + Number(row.count));
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const none = counts.get("none") ?? 0;

  const bySource: BookingSourceRow[] = BOOKING_SOURCES.map(({ value, label }) => {
    const count = counts.get(value) ?? 0;
    return { source: value, label, count, share: share(count, total) };
  });
  bySource.push({ source: "none", label: NO_BOOKING_SOURCE_LABEL, count: none, share: share(none, total) });

  return { total, withSource: total - none, bySource };
}
