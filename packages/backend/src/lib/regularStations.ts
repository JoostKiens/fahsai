const HOUR_MS = 3_600_000;
// The window the reporting count is taken over, and how many of its hours a station must report;
// also how many hours the ingest itself must have run in it for the count to mean anything.
// A station silent most of the day that sends one value is too sporadic to trust (JOO-140: a
// school sensor in Lampang sent 892.7 and 123 µg/m³, 11 hours apart, and nothing in between).
export const REPORTING_WINDOW_HOURS = 24;
export const MIN_HOURS_REPORTED = 6;

export type HourlyReading = { station_id: string; pm25: number; measured_at: string };

/**
 * Each station's newest reading at or before `until` and no older than `maxAgeMs`, for the
 * stations that reported in at least MIN_HOURS_REPORTED clock hours of the REPORTING_WINDOW_HOURS
 * before `until`. The hours with any reading at all stand for the hours the ingest ran: after an
 * outage of our own ingest left fewer than MIN_HOURS_REPORTED of them, every station counts as
 * regular. `readings` must cover the window.
 */
export function latestOfRegularStations(
  readings: readonly HourlyReading[],
  { until, maxAgeMs }: { until: Date; maxAgeMs: number },
): Map<string, { pm25: number; measuredAt: string }> {
  const untilMs = until.getTime();
  const windowStart = untilMs - REPORTING_WINDOW_HOURS * HOUR_MS;
  const hoursReported = new Map<string, Set<number>>();
  const ingestHours = new Set<number>();
  const latest = new Map<string, { pm25: number; measuredAt: string; ms: number }>();
  for (const r of readings) {
    const ms = Date.parse(r.measured_at);
    if (ms <= windowStart || ms > untilMs) continue;
    // the clock hour a reading belongs to, by its end: 11:38 counts for the hour ending 12:00
    const hour = Math.ceil(ms / HOUR_MS);
    ingestHours.add(hour);
    hoursReported.set(r.station_id, (hoursReported.get(r.station_id) ?? new Set()).add(hour));
    const current = latest.get(r.station_id);
    if (ms > untilMs - maxAgeMs && (current === undefined || ms > current.ms)) {
      latest.set(r.station_id, { pm25: r.pm25, measuredAt: new Date(ms).toISOString(), ms });
    }
  }
  const isCountMeaningful = ingestHours.size >= MIN_HOURS_REPORTED;
  const result = new Map<string, { pm25: number; measuredAt: string }>();
  for (const [id, { pm25, measuredAt }] of latest) {
    const isRegular = (hoursReported.get(id)?.size ?? 0) >= MIN_HOURS_REPORTED;
    if (isRegular || !isCountMeaningful) result.set(id, { pm25, measuredAt });
  }
  return result;
}
