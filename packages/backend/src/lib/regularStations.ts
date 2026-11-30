const HOUR_MS = 3_600_000;
// The window the reporting count is taken over, and how many of its hours a station must report.
// A station silent most of the day that sends one value is too sporadic to trust (JOO-140: a
// school sensor in Lampang sent 892.7 and 123 µg/m³, 11 hours apart, and nothing in between).
export const REPORTING_WINDOW_HOURS = 24;
export const MIN_HOURS_REPORTED = 6;

export type HourlyReading = { station_id: string; pm25: number; measured_at: string };

/**
 * Each station's newest reading at or before `until` and no older than `maxAgeMs`, for the
 * stations that reported at least MIN_HOURS_REPORTED hours in the REPORTING_WINDOW_HOURS before
 * `until`. `readings` hold one row per station and hour, and must cover that window.
 */
export function latestOfRegularStations(
  readings: readonly HourlyReading[],
  { until, maxAgeMs }: { until: Date; maxAgeMs: number },
): Map<string, { pm25: number; measuredAt: string }> {
  const untilMs = until.getTime();
  const windowStart = untilMs - REPORTING_WINDOW_HOURS * HOUR_MS;
  const hoursReported = new Map<string, number>();
  const latest = new Map<string, { pm25: number; measuredAt: string; ms: number }>();
  for (const r of readings) {
    const ms = Date.parse(r.measured_at);
    if (ms <= windowStart || ms > untilMs) continue;
    hoursReported.set(r.station_id, (hoursReported.get(r.station_id) ?? 0) + 1);
    const current = latest.get(r.station_id);
    if (ms > untilMs - maxAgeMs && (current === undefined || ms > current.ms)) {
      latest.set(r.station_id, { pm25: r.pm25, measuredAt: new Date(ms).toISOString(), ms });
    }
  }
  const result = new Map<string, { pm25: number; measuredAt: string }>();
  for (const [id, { pm25, measuredAt }] of latest) {
    if ((hoursReported.get(id) ?? 0) >= MIN_HOURS_REPORTED) result.set(id, { pm25, measuredAt });
  }
  return result;
}
