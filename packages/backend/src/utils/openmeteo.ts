import { setTimeout as sleep } from 'node:timers/promises';
import type { WeatherReading, PM25GridPoint } from '@thailand-aq/types';
import { describeFetchError } from './fetchError.js';
import {
  MS_PER_HOUR,
  AQ_STEP,
  AQ_LNG_MIN,
  AQ_LAT_MIN,
  AQ_LNG_COUNT,
  AQ_LAT_COUNT,
} from '@thailand-aq/consts';
import {
  WEATHER_STEP,
  WEATHER_LNG_MIN,
  WEATHER_LAT_MIN,
  WEATHER_LNG_COUNT,
  WEATHER_LAT_COUNT,
} from './computeStationWeather.js';

export class OpenMeteoHttpError extends Error {
  constructor(
    public readonly status: number,
    detail: string,
  ) {
    super(`Open-Meteo Air Quality API error: ${status} — ${detail}`);
    this.name = 'OpenMeteoHttpError';
  }
}

// Distinguishes the daily-quota 429 from other errors so a caller can skip retrying it:
// the quota resets at UTC midnight, so no retry within the run can succeed.
export class OpenMeteoDailyLimitError extends Error {
  constructor(reason: string) {
    super(`[openmeteo] daily API limit exceeded — aborting ingest run: "${reason}"`);
    this.name = 'OpenMeteoDailyLimitError';
  }
}

// ─── Weather grid ─────────────────────────────────────────────────────────────
//
// 0.4° grid over bbox [89,1,114,30] — matches the CAMS AQ grid resolution.
// 63 lng × 73 lat = 4,599 points per date. Grid constants shared with
// computeStationWeather.ts so both stay in lockstep.

// 300 locations per batch — the multi-location POST endpoint requires per-location
// arrays for timezone/start_date/end_date, so payload grows linearly with batch size.
// 500 caused 413; 300 keeps each POST body ~18 KB. 4,599 points → 16 batches of ≤300.
// Open-Meteo counts each location as a call (free tier: 600/min, 5k/hour, 10k/day), so a
// run costs 4,599 calls, as much as the CAMS grid; the two must not share an hour.
const WEATHER_BATCH_SIZE = 300;

// Pause must be ≥30s: 300 calls/batch ÷ 600 calls/min; 35s adds a margin (same as the AQ grid).
// 16 batches → 15 pauses × 35 s = ~9 min of pauses per run.
const WEATHER_BATCH_PAUSE_MS = 35_000;

// 14:00 BKK — peak daytime convective mixing, best for smoke transport
const HISTORICAL_HOUR_BKK = 14;

export type FetchWeatherGridOptions = {
  /** Bangkok calendar day (Asia/Bangkok, YYYY-MM-DD) — decides forecast vs archive API. */
  calendarDayBkk: string;
  /** Shared by every attempt of one run. Defaults to a fresh budget per call. */
  timeoutRetryBudget?: TimeoutRetryBudget;
};

interface OpenMeteoWeatherResult {
  latitude: number;
  longitude: number;
  hourly: {
    time: string[];
    wind_speed_10m: number[];
    wind_direction_10m: number[];
    relative_humidity_2m: number[];
  };
  daily: {
    time: string[];
    precipitation_sum: (number | null)[];
  };
}

// Max retries on 429 within a single batch call.
const WEATHER_429_MAX_RETRIES = 3;
// Fallback wait time when no header hint is available.
const WEATHER_429_FALLBACK_MS = 65_000;

const WEATHER_REQUEST_TIMEOUT_MS = 30_000;
// A timed-out batch is retried on its own, so the batches already fetched are kept. The retry
// spends that batch's 300 calls again. A full run is 4,599 of the 5,000 calls an hour, so one
// retry (4,899) fits and a second (5,199) would not: the whole run gets one timeout retry, not
// one per batch. A second stalled batch fails the run and the 02:00 or 05:00 UTC
// fallback fills the day.
// The retry waits one batch pause to stay under 600 calls a minute. Timeouts and 429s share the
// same attempt loop, so one batch sends at most WEATHER_429_MAX_RETRIES + 1 requests.
const WEATHER_TIMEOUT_MAX_RETRIES_PER_RUN = 1;

// Owns the count: a caller shares one budget between attempts (a restart after a 5xx starts a new
// grid fetch) and cannot overspend or reset it by accident.
export function createTimeoutRetryBudget(retries = WEATHER_TIMEOUT_MAX_RETRIES_PER_RUN) {
  let left = retries;
  return {
    tryUse(): boolean {
      if (left <= 0) return false;
      left -= 1;
      return true;
    },
  };
}

export type TimeoutRetryBudget = ReturnType<typeof createTimeoutRetryBudget>;
// The timeout retry of a recent past day goes to the forecast endpoint instead of the archive
// one (JOO-128: archive stalls come and go, the retry on the same host stalled too). Only a
// day up to this old: the forecast endpoint serves about the last 92 days, and archive and
// forecast were only compared for yesterday (identical wind, humidity and rain on one batch).
// The model behind an older day may differ, and one stored day then mixes two sources.
const WEATHER_FAILOVER_MAX_AGE_DAYS = 2;

export function isTimeoutError(err: unknown): err is Error {
  return err instanceof Error && err.name === 'TimeoutError';
}

function parseRateLimitReason(bodyText: string): string {
  try {
    return (JSON.parse(bodyText) as { reason?: string } | null)?.reason ?? '';
  } catch {
    return '';
  }
}

// Open-Meteo reports the budget of the current minute on every successful response. Logging it
// shows how much of the minute other traffic on our IP used (JOO-135): a first batch that starts
// below the full budget means the IP is shared. key=value so it can be grepped and parsed.
function logRateLimit(label: string, res: Response): void {
  const header = (name: string) => res.headers.get(name) ?? 'n/a';
  console.log(
    `[openmeteo] ${label} rate limit: cost=${header('x-ratelimit-cost')} remaining=${header('x-ratelimit-remaining')} limit=${header('x-ratelimit-limit')} window_s=${header('x-ratelimit-window')}`,
  );
}

// A failure to reach Open-Meteo or to finish a request in time, as opposed to an HTTP error.
export function isConnectionError(err: unknown): err is Error {
  return (
    isTimeoutError(err) ||
    (err instanceof Error &&
      (err.message.includes('fetch failed') || err.message.includes('ETIMEDOUT')))
  );
}

// Read inside the retried unit: the request's timeout signal also covers the body.
async function readBody(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch (err) {
    if (res.ok || isTimeoutError(err)) throw err;
    return '(unreadable)';
  }
}

async function fetchWeatherBatch(
  lats: number[],
  lngs: number[],
  date: string,
  {
    isToday,
    canFailOver,
    timeoutRetryBudget,
  }: { isToday: boolean; canFailOver: boolean; timeoutRetryBudget: TimeoutRetryBudget },
): Promise<WeatherReading[]> {
  const forecastUrl = 'https://api.open-meteo.com/v1/forecast';
  const baseUrl = isToday ? forecastUrl : 'https://archive-api.open-meteo.com/v1/archive';

  // Use POST so that large lat/lng arrays go in the JSON body rather than the URL.
  // GET with 1,000 locations produces ~11,000-char URLs which nginx rejects (414).
  const requestBody = JSON.stringify({
    latitude: lats,
    longitude: lngs,
    hourly: ['wind_speed_10m', 'wind_direction_10m', 'relative_humidity_2m'],
    daily: ['precipitation_sum'],
    start_date: lats.map(() => date),
    end_date: lats.map(() => date),
    timezone: lats.map(() => 'Asia/Bangkok'),
    wind_speed_unit: 'kmh',
  });

  let res: Response | undefined;
  let bodyText = '';
  // Only the timed-out batch switches endpoint. A 429 after the switch is waited out on the
  // forecast endpoint, as it would be on the archive one; whether the two hosts count calls
  // separately is not known, so the budget above assumes they share one.
  let url = baseUrl;
  for (let attempt = 0; attempt <= WEATHER_429_MAX_RETRIES; attempt++) {
    const startedAt = Date.now();
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: requestBody,
        signal: AbortSignal.timeout(WEATHER_REQUEST_TIMEOUT_MS),
      });
      bodyText = await readBody(res);
    } catch (err) {
      if (!isTimeoutError(err)) throw err;
      const canRetry = attempt < WEATHER_429_MAX_RETRIES && timeoutRetryBudget.tryUse();
      // Host and elapsed time help tell a slow endpoint from a stalled connection. The
      // final failure is logged too, so every timeout of a run shows up.
      const retryUrl = canFailOver ? forecastUrl : url;
      const retryHost = new URL(retryUrl).host;
      const retryWhere = retryUrl === url ? '' : ` on ${retryHost}`;
      console.warn(
        `[openmeteo] weather batch timed out after ${Date.now() - startedAt}ms on ${new URL(url).host}, ${canRetry ? `retrying${retryWhere} in ${Math.round(WEATHER_BATCH_PAUSE_MS / 1000)}s` : 'giving up'}`,
      );
      if (!canRetry) throw err;
      url = retryUrl;
      await sleep(WEATHER_BATCH_PAUSE_MS);
      continue;
    }

    if (res.status !== 429) {
      if (res.ok) logRateLimit('weather batch', res);
      break;
    }

    // Log every header on 429 so we can see what rate-limit info Open-Meteo exposes.
    const allHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      allHeaders[k] = v;
    });
    const reason = parseRateLimitReason(bodyText);
    console.warn(
      `[openmeteo] 429 weather batch (attempt ${attempt + 1}/${WEATHER_429_MAX_RETRIES + 1}), reason="${reason}", headers=${JSON.stringify(allHeaders)}`,
    );

    if (attempt >= WEATHER_429_MAX_RETRIES) break;

    if (/daily/i.test(reason)) {
      // Daily quota is exhausted — no point retrying until tomorrow.
      throw new OpenMeteoDailyLimitError(reason);
    }

    let delayMs: number;
    let delaySource: string;
    if (/minutely/i.test(reason)) {
      delayMs = 65_000;
      delaySource = 'minutely limit (65 s)';
    } else if (/hourly/i.test(reason)) {
      delayMs = 3_900_000; // 65 minutes
      delaySource = 'hourly limit (65 min)';
    } else {
      delayMs = WEATHER_429_FALLBACK_MS;
      delaySource = `unknown reason — fallback (${Math.round(WEATHER_429_FALLBACK_MS / 1000)} s)`;
    }
    console.warn(`[openmeteo] waiting ${Math.round(delayMs / 1000)}s: ${delaySource}`);

    await sleep(delayMs);
  }

  if (!res || !res.ok) {
    const status = res?.status ?? 0;
    const detail = (res ? bodyText : '(no response)').slice(0, 500);
    console.error(`[openmeteo] weather batch HTTP ${status}: ${detail}`);
    throw new OpenMeteoHttpError(status, detail || (res?.statusText ?? ''));
  }

  const raw = JSON.parse(bodyText) as OpenMeteoWeatherResult | OpenMeteoWeatherResult[];
  const results = Array.isArray(raw) ? raw : [raw];

  // Use the requested lat/lng (lats[i]/lngs[i]) rather than loc.latitude/loc.longitude.
  // The API snaps to its own internal grid and may return a slightly different float
  // (e.g. 13.7999997 instead of 13.8). Storing the requested coordinates keeps the DB
  // consistent with what our snap formula computes at query time.
  return results.map((loc, i) => {
    const idx = targetHourIndex(loc.hourly.time, HISTORICAL_HOUR_BKK);
    return {
      lat: lats[i],
      lng: lngs[i],
      wind_speed_kmh: loc.hourly.wind_speed_10m[idx] ?? 0,
      wind_direction_deg: loc.hourly.wind_direction_10m[idx] ?? 0,
      relative_humidity_2m: loc.hourly.relative_humidity_2m[idx] ?? null,
      precipitation_sum: loc.daily.precipitation_sum[0] ?? null,
    };
  });
}

export async function fetchWeatherGridForDate(
  date: string,
  options: FetchWeatherGridOptions,
): Promise<WeatherReading[]> {
  const isToday = date === options.calendarDayBkk;
  const ageDays = (Date.parse(options.calendarDayBkk) - Date.parse(date)) / 86_400_000;
  const canFailOver = ageDays >= 0 && ageDays <= WEATHER_FAILOVER_MAX_AGE_DAYS;
  const timeoutRetryBudget = options.timeoutRetryBudget ?? createTimeoutRetryBudget();

  // Build flat list of all grid points
  const allLats: number[] = [];
  const allLngs: number[] = [];
  for (let latIdx = 0; latIdx < WEATHER_LAT_COUNT; latIdx++) {
    for (let lngIdx = 0; lngIdx < WEATHER_LNG_COUNT; lngIdx++) {
      allLats.push(Math.round((WEATHER_LAT_MIN + latIdx * WEATHER_STEP) * 100) / 100);
      allLngs.push(Math.round((WEATHER_LNG_MIN + lngIdx * WEATHER_STEP) * 100) / 100);
    }
  }

  // Split into batches
  const batches: Array<{ lats: number[]; lngs: number[] }> = [];
  for (let i = 0; i < allLats.length; i += WEATHER_BATCH_SIZE) {
    batches.push({
      lats: allLats.slice(i, i + WEATHER_BATCH_SIZE),
      lngs: allLngs.slice(i, i + WEATHER_BATCH_SIZE),
    });
  }

  console.log(
    `[openmeteo] weather grid: ${allLats.length} points (${WEATHER_LNG_COUNT}×${WEATHER_LAT_COUNT}), ${batches.length} batches of ≤${WEATHER_BATCH_SIZE}`,
  );

  const results: WeatherReading[] = [];
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i];
    console.log(`[openmeteo] weather batch ${i + 1}/${batches.length} (${b.lats.length} points)`);
    const readings = await fetchWeatherBatch(b.lats, b.lngs, date, {
      isToday,
      canFailOver,
      timeoutRetryBudget,
    });
    results.push(...readings);
    if (i < batches.length - 1) await sleep(WEATHER_BATCH_PAUSE_MS);
  }

  return results;
}

// ─── AQ grid (PM2.5 from CAMS via Open-Meteo Air Quality API) ─────────────────

// 0.4° grid for PM2.5 — matches Open-Meteo CAMS native resolution
// bbox [89,1,114,30] → 63 × 73 = 4,599 points; 16 batches of 300.
// Open-Meteo free tier: 600 calls/min, 5k/hour, 10k/day — each location = 1 call.
// 4,599 calls per run = ~46% of daily budget; fine for once-daily scheduled ingest.
const AQ_LNG_POINTS = Array.from(
  { length: AQ_LNG_COUNT },
  (_, i) => Math.round((AQ_LNG_MIN + i * AQ_STEP) * 10) / 10,
);
const AQ_LAT_POINTS = Array.from(
  { length: AQ_LAT_COUNT },
  (_, i) => Math.round((AQ_LAT_MIN + i * AQ_STEP) * 10) / 10,
);

// 300 locations per request → 16 batches total.
// Pause must be ≥30s: 300 calls/batch ÷ 600 calls/min = 30s minimum; 35s adds safety margin.
const AQ_BATCH_SIZE = 300;
const AQ_BATCH_CONCURRENCY = 1;
const AQ_BATCH_PAUSE_MS = 35_000;
// Short retries handle transient spikes; last entry (10 min) covers quota window resets
const AQ_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 600_000];

interface OpenMeteoAQResult {
  latitude: number;
  longitude: number;
  hourly: {
    time: string[]; // 'YYYY-MM-DDTHH:MM'
    pm2_5: (number | null)[];
  };
}

async function fetchAQBatch(
  lats: number[],
  lngs: number[],
  date: string,
): Promise<PM25GridPoint[]> {
  const params = new URLSearchParams({
    latitude: lats.join(','),
    longitude: lngs.join(','),
    hourly: 'pm2_5',
    start_date: date,
    end_date: date,
    timezone: 'Asia/Bangkok',
  });

  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?${params.toString()}`;

  let res: Response | undefined;
  for (let attempt = 0; attempt <= AQ_RETRY_DELAYS_MS.length; attempt++) {
    const startedAt = Date.now();
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch (err) {
      // Timed here, not by the caller, so 429 sleeps above don't count toward the figure.
      console.warn(
        `[openmeteo] AQ fetch failed after ${Date.now() - startedAt}ms: ${describeFetchError(err) ?? (err as Error).message}`,
      );
      throw err;
    }
    if (res.status !== 429) {
      if (res.ok) logRateLimit('AQ batch', res);
      break;
    }

    const body = (await res.json().catch(() => null)) as { reason?: string } | null;
    const reason = body?.reason ?? '';
    let delay: number;
    let delaySource: string;
    if (/tomorrow|daily/i.test(reason)) {
      // Daily quota exhausted — no point retrying until UTC midnight
      console.warn(`[openmeteo] 429 daily limit: "${reason}" — skipping batch`);
      return [];
    } else if (/next hour/i.test(reason)) {
      const msUntilNextHour = MS_PER_HOUR - (Date.now() % MS_PER_HOUR) + 5_000; // +5s buffer
      delay = msUntilNextHour;
      delaySource = `body hint "next hour" (${Math.round(delay / 1000)}s until :00)`;
    } else if (/minute|minutely/i.test(reason)) {
      delay = 65_000; // 1 minute + 5s buffer
      delaySource = `body hint "minutely" (65s)`;
    } else {
      delay = AQ_RETRY_DELAYS_MS[attempt] ?? 0;
      delaySource = reason ? `body="${reason}", fallback` : 'fallback';
    }

    console.warn(
      `[openmeteo] 429 on AQ batch (attempt ${attempt + 1}/${AQ_RETRY_DELAYS_MS.length}), source=${delaySource}, waiting ${Math.round(delay / 1000)}s...`,
    );
    if (delay === 0) break;
    await sleep(delay);
  }

  if (!res?.ok) {
    const status = res?.status ?? 0;
    const body = res ? await res.text().catch(() => '') : '';
    const detail = body.slice(0, 300);
    console.error(`[openmeteo] AQ batch HTTP ${status}: ${detail}`);
    throw new OpenMeteoHttpError(status, detail || (res?.statusText ?? ''));
  }

  // API returns a single object when one location is requested, array for multiple.
  const raw = (await res.json()) as OpenMeteoAQResult | OpenMeteoAQResult[];
  const results = Array.isArray(raw) ? raw : [raw];

  return results
    .map((loc) => {
      const values = loc.hourly.pm2_5.filter((v): v is number => v !== null);
      if (values.length === 0) return null;
      const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
      return { lat: loc.latitude, lng: loc.longitude, pm25: Math.round(mean * 10) / 10 };
    })
    .filter((p): p is PM25GridPoint => p !== null);
}

export async function fetchAirQualityGrid(date: string): Promise<PM25GridPoint[]> {
  // Build flat list of all grid points
  const allLats: number[] = [];
  const allLngs: number[] = [];
  for (const lat of AQ_LAT_POINTS) {
    for (const lng of AQ_LNG_POINTS) {
      allLats.push(lat);
      allLngs.push(lng);
    }
  }

  // Split into batches
  const batches: Array<{ lats: number[]; lngs: number[] }> = [];
  for (let i = 0; i < allLats.length; i += AQ_BATCH_SIZE) {
    batches.push({
      lats: allLats.slice(i, i + AQ_BATCH_SIZE),
      lngs: allLngs.slice(i, i + AQ_BATCH_SIZE),
    });
  }

  console.log(
    `[openmeteo] AQ grid: ${allLats.length} points (${AQ_LNG_COUNT}×${AQ_LAT_COUNT}), ${batches.length} batches of ≤${AQ_BATCH_SIZE}`,
  );

  // Run batches sequentially with a polite pause between each to avoid burst rate-limiting.
  // 16 batches × 35 s = ~9 min total — acceptable for a background ingest job.
  // Each batch gets up to AQ_BATCH_CONNECT_RETRIES retries on ETIMEDOUT/connection errors
  // so that a transient rate-limit on one batch doesn't restart the whole 16-batch sequence.
  const AQ_BATCH_CONNECT_RETRIES = 3;
  const AQ_BATCH_CONNECT_RETRY_DELAY_MS = 60_000;

  const results: PM25GridPoint[] = [];
  for (let i = 0; i < batches.length; i += AQ_BATCH_CONCURRENCY) {
    if (i > 0) await sleep(AQ_BATCH_PAUSE_MS);
    const chunk = batches.slice(i, i + AQ_BATCH_CONCURRENCY);
    console.log(
      `[openmeteo] AQ batch ${i + 1}/${batches.length} (${chunk.reduce((n, b) => n + b.lats.length, 0)} points)`,
    );

    const chunkResults = await Promise.all(
      chunk.map(async (b) => {
        for (let attempt = 0; attempt <= AQ_BATCH_CONNECT_RETRIES; attempt++) {
          try {
            return await fetchAQBatch(b.lats, b.lngs, date);
          } catch (err) {
            if (!isConnectionError(err) || attempt >= AQ_BATCH_CONNECT_RETRIES) throw err;
            console.warn(
              `[openmeteo] batch ${i + 1} connection error (attempt ${attempt + 1}/${AQ_BATCH_CONNECT_RETRIES + 1}), retrying in ${AQ_BATCH_CONNECT_RETRY_DELAY_MS / 1000}s`,
            );
            await sleep(AQ_BATCH_CONNECT_RETRY_DELAY_MS);
          }
        }
        throw new Error('[openmeteo] unreachable');
      }),
    );

    for (const points of chunkResults) {
      results.push(...points);
    }
  }

  return results;
}

// ─── Shared time helpers ──────────────────────────────────────────────────────

// With timezone=Asia/Bangkok, Open-Meteo returns wall-clock-labeled hourly.time
// strings with no offset (e.g. "2026-07-16T14:00") — request and response share
// one named zone, so hour matching is a plain string comparison, no epoch math.
export function targetHourIndex(times: string[], hour: number): number {
  let best = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < times.length; i++) {
    const match = /T(\d{2}):/.exec(times[i]);
    if (!match) continue;
    const diff = Math.abs(Number(match[1]) - hour);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = i;
    }
  }
  return best;
}
