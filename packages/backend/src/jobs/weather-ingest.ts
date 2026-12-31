import pRetry, { AbortError } from 'p-retry';
import { upsertError } from '../utils/upsertError';
import { describeFetchError } from '../utils/fetchError.js';
import { HISTORICAL_TTL_SECONDS } from '../cache/client.js';
import { cacheReplace } from '../cache/safe.js';
import { supabase } from '../db/client.js';
import { logEgressIp } from '../utils/egressIp.js';
import {
  createTimeoutRetryBudget,
  fetchWeatherGridForDate,
  isTimeoutError,
  OpenMeteoDailyLimitError,
  OpenMeteoHttpError,
} from '../utils/openmeteo.js';
import { precomputeStationWeather } from '../utils/computeStationWeather.js';
import { bangkokDateString, getYesterdayBkk } from '../utils/bkkDate.js';

const DB_BATCH_SIZE = 500;
// Full weather grid is 63×73 = 4,599 points. Require ≥90% before caching to Redis.
const MIN_COMPLETE_POINTS = 4000;

export function weatherCacheKey(date: string): string {
  return `weather:${date}`;
}

export function windCacheKey(date: string): string {
  return `weather:wind:${date}`;
}

export async function runWeatherIngest(date?: string): Promise<{ stored: number }> {
  // Default to yesterday (Bangkok calendar day): the 14:00 BKK snapshot for today
  // (BKK) doesn't exist yet when the cron runs (00:00/02:00 UTC = 07:00/09:00 BKK,
  // both before 14:00 BKK), so always request the prior, fully-elapsed BKK day.
  const calendarDayBkk = bangkokDateString();
  const targetDate = date ?? getYesterdayBkk();

  // Diagnostic only: it must not delay the ingest, and it never throws.
  void logEgressIp();
  // One budget for every attempt of this run: a restart after a 5xx must not get a fresh one.
  const timeoutRetryBudget = createTimeoutRetryBudget();
  console.log(`[weather-ingest] Fetching weather grid for ${targetDate} from Open-Meteo...`);
  const readings = await pRetry(
    async () => {
      try {
        return await fetchWeatherGridForDate(targetDate, { calendarDayBkk, timeoutRetryBudget });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[weather-ingest] fetch error: ${msg}`);
        // Abort only on permanent client errors (400–499, excluding 429).
        // 429 is handled with retries inside fetchWeatherBatch; let it propagate
        // to pRetry's exponential backoff if the internal retries are exhausted.
        if (
          err instanceof OpenMeteoHttpError &&
          err.status >= 400 &&
          err.status < 500 &&
          err.status !== 429
        )
          throw new AbortError(err);
        // A timeout that reaches here already failed its per-batch retries. Restarting the
        // grid would re-spend calls from batch 1 and can push the run over the hourly limit.
        if (isTimeoutError(err)) throw new AbortError(err);
        // The daily quota resets at UTC midnight: no retry within this run can succeed, and
        // restarting the grid would only re-spend calls on a request that will 429 again.
        if (err instanceof OpenMeteoDailyLimitError) throw new AbortError(err);
        throw err;
      }
    },
    {
      retries: 2,
      minTimeout: 60 * 1000,
      factor: 2,
      onFailedAttempt: ({ error, attemptNumber, retriesLeft }) => {
        const cause = describeFetchError(error);
        console.warn(
          `[weather-ingest] attempt ${attemptNumber} failed, ${retriesLeft} retries left: ${error.message}${cause ? ` (${cause})` : ''}`,
        );
      },
    },
  );
  console.log(`[weather-ingest] Fetched ${readings.length} grid points`);

  if (readings.length === 0) {
    console.warn(
      `[weather-ingest] No grid points returned — skipping writes to preserve existing data`,
    );
    return { stored: 0 };
  }

  // Persist to Supabase first — durable store must be written before the cache.
  // If Redis write fails after this, the API route will read from Supabase on cache
  // miss and repopulate Redis automatically.
  const rows = readings.map((r) => ({
    date: targetDate,
    lat: r.lat,
    lng: r.lng,
    wind_speed_kmh: r.wind_speed_kmh,
    wind_direction_deg: r.wind_direction_deg,
    relative_humidity_2m: r.relative_humidity_2m,
    precipitation_sum: r.precipitation_sum,
  }));

  for (let i = 0; i < rows.length; i += DB_BATCH_SIZE) {
    const batch = rows.slice(i, i + DB_BATCH_SIZE);
    const batchNum = Math.floor(i / DB_BATCH_SIZE) + 1;
    await pRetry(
      async () => {
        const { error } = await supabase
          .from('weather_readings')
          .upsert(batch, { onConflict: 'date,lat,lng', ignoreDuplicates: true });
        if (error)
          throw upsertError(
            error,
            `[weather-ingest] Supabase upsert failed (batch ${batchNum}): ${error.message}`,
          );
      },
      {
        retries: 3,
        minTimeout: 1000,
        factor: 2,
        onFailedAttempt: ({ error, attemptNumber, retriesLeft }) =>
          console.warn(
            `[weather-ingest] Supabase batch ${batchNum} attempt ${attemptNumber} failed, ${retriesLeft} retries left: ${error.message}`,
          ),
      },
    );
  }
  console.log(`[weather-ingest] Persisted ${readings.length} rows to weather_readings`);

  // Only act on complete grids — partial data from a rate-limited run must not poison
  // station_weather rows or the Redis cache.
  if (readings.length >= MIN_COMPLETE_POINTS) {
    try {
      await precomputeStationWeather(targetDate, readings);
    } catch (err) {
      console.error(
        `[weather-ingest] station_weather precompute failed:`,
        err instanceof Error ? err.message : String(err),
      );
    }

    const windReadings = readings.map((r) => ({
      lat: r.lat,
      lng: r.lng,
      wind_speed_kmh: r.wind_speed_kmh,
      wind_direction_deg: r.wind_direction_deg,
    }));
    const cached = await Promise.all([
      cacheReplace(weatherCacheKey(targetDate), readings, { ex: HISTORICAL_TTL_SECONDS }),
      cacheReplace(windCacheKey(targetDate), windReadings, { ex: HISTORICAL_TTL_SECONDS }),
    ]);
    if (cached.every(Boolean)) {
      console.log(
        `[weather-ingest] Stored in Redis as weather:${targetDate} and weather:wind:${targetDate} (TTL 7d)`,
      );
    }
  } else {
    console.warn(
      `[weather-ingest] Only ${readings.length} points — below threshold (${MIN_COMPLETE_POINTS}), skipping Redis write`,
    );
  }

  return { stored: readings.length };
}
