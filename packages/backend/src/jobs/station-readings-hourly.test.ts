import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', () => ({ supabase: {} }));
// skip the retry backoff waits; the diagnostics still record how long each would have been
vi.mock('node:timers/promises', () => ({ setTimeout: () => Promise.resolve() }));

import { fetchLocationLatestPm25, type LatestPm25Result } from '../utils/openaq.js';
import {
  runStationReadingsHourlyIngest,
  type FootprintStation,
  type HourlyReadingRow,
} from './station-readings-hourly.js';

const NOW = new Date('2026-11-24T12:45:00Z');
const noLimit = { rateLimitRemaining: null, rateLimitResetMs: null };

const stations = (count: number): FootprintStation[] =>
  Array.from({ length: count }, (_, i) => ({ id: String(i + 1), pm25SensorIds: [i + 100] }));

const reading = (measuredAt: string, value = 40): LatestPm25Result => ({
  reading: { sensorId: 100, value, measuredAt },
  failed: false,
  ...noLimit,
});
const failure: LatestPm25Result = { reading: null, failed: true, ...noLimit };

function run(stationList: FootprintStation[], results: LatestPm25Result[]) {
  const stored: HourlyReadingRow[] = [];
  const fetchLatest = vi.fn<(s: FootprintStation) => Promise<LatestPm25Result>>();
  for (const result of results) fetchLatest.mockResolvedValueOnce(result);
  const promise = runStationReadingsHourlyIngest({
    now: NOW,
    stations: stationList,
    fetchLatest,
    store: {
      upsert: (rows) => {
        stored.push(...rows);
        return Promise.resolve();
      },
    },
    spacingMs: 0,
  });
  return { promise, stored, fetchLatest };
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('runStationReadingsHourlyIngest', () => {
  it('stores a fresh reading per station', async () => {
    const { promise, stored } = run(stations(1), [reading('2026-11-24T12:00:00Z')]);

    await promise;

    expect(stored).toEqual([
      { station_id: '1', measured_at: '2026-11-24T12:00:00Z', pm25: 40, sensor_id: 100 },
    ]);
  });

  it('skips readings older than 2 hours', async () => {
    const { promise, stored } = run(stations(1), [reading('2026-11-24T10:00:00Z')]);

    const result = await promise;

    expect(stored).toEqual([]);
    expect(result.stored).toBe(0);
  });

  it('counts a failed location and keeps going', async () => {
    const { promise, stored } = run(stations(2), [failure, reading('2026-11-24T12:00:00Z')]);

    const result = await promise;

    expect(result).toMatchObject({ queried: 2, failed: 1, stored: 1, aborted: false });
    expect(stored).toHaveLength(1);
  });

  it('counts a location that throws as failed instead of ending the run', async () => {
    const stored: HourlyReadingRow[] = [];
    const fetchLatest = vi
      .fn<(s: FootprintStation) => Promise<LatestPm25Result>>()
      .mockRejectedValueOnce(new Error('OpenAQ location 1 error: 410 Gone'))
      .mockResolvedValueOnce(reading('2026-11-24T12:00:00Z'));

    const result = await runStationReadingsHourlyIngest({
      now: NOW,
      stations: stations(2),
      fetchLatest,
      store: {
        upsert: (rows) => {
          stored.push(...rows);
          return Promise.resolve();
        },
      },
      spacingMs: 0,
    });

    expect(result).toMatchObject({ queried: 2, failed: 1, stored: 1 });
    expect(stored).toHaveLength(1);
  });

  it('stops after 5 failures in a row but still writes what it fetched', async () => {
    const { promise, stored, fetchLatest } = run(stations(8), [
      reading('2026-11-24T12:00:00Z'),
      failure,
      failure,
      failure,
      failure,
      failure,
    ]);

    const result = await promise;

    expect(result).toMatchObject({ aborted: true, failed: 5 });
    expect(fetchLatest).toHaveBeenCalledTimes(6);
    expect(stored).toHaveLength(1);
  });

  it('does nothing for no stations', async () => {
    const { promise, stored } = run([], []);

    expect(await promise).toEqual({ queried: 0, failed: 0, stored: 0, aborted: false });
    expect(stored).toEqual([]);
  });
});

describe('runStationReadingsHourlyIngest breaker diagnostics', () => {
  const API_KEY = 'secret-test-key';
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => vi.stubGlobal('fetch', fetchMock));
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
  });

  it('reports why each location failed when 5 in a row fail in different ways', async () => {
    const connectTimeout = new TypeError('fetch failed', {
      cause: new Error('Connect Timeout Error (attempted address: 1.2.3.4:443, timeout: 10000ms)'),
    });
    fetchMock.mockImplementation((input) => {
      const locationId = /locations\/(\d+)\//.exec(input as string)?.[1];
      switch (locationId) {
        case '1':
          return Promise.resolve(
            Response.json({
              results: [{ value: 40, datetime: { utc: '2026-11-24T12:00:00Z' }, sensorsId: 100 }],
            }),
          );
        case '2':
          return Promise.reject(connectTimeout);
        case '3':
          return Promise.resolve(
            new Response(null, { status: 429, headers: { 'retry-after': '30' } }),
          );
        case '4':
          return Promise.resolve(new Response(null, { status: 503 }));
        case '5':
          return Promise.resolve(new Response(null, { status: 410, statusText: 'Gone' }));
        default:
          return Promise.resolve(new Response('<html>not json</html>', { status: 200 }));
      }
    });

    const result = await runStationReadingsHourlyIngest({
      now: NOW,
      stations: stations(8),
      fetchLatest: (station) => fetchLocationLatestPm25(API_KEY, station.id, station.pm25SensorIds),
      store: { upsert: () => Promise.resolve() },
      spacingMs: 0,
    });

    expect(result).toMatchObject({ queried: 6, failed: 5, aborted: true });
    const timing = {
      durationMs: expect.any(Number) as number,
      finishedAt: expect.any(String) as string,
    };
    expect(result.diagnostics).toEqual({
      jobStartedAt: expect.any(String) as string,
      processed: 6,
      anySucceeded: true,
      failedTotal: 5,
      failures: [
        {
          id: '2',
          kind: 'timeout',
          error: 'Connect Timeout Error (attempted address: 1.2.3.4:443, timeout: 10000ms)',
          attempts: 5,
          retryDelaysMs: [2_000, 4_000, 8_000, 16_000],
          ...timing,
        },
        {
          id: '3',
          kind: 'rate-limited',
          status: 429,
          attempts: 5,
          retryDelaysMs: [10_000, 20_000, 40_000, 60_000],
          retryAfter: '30',
          ...timing,
        },
        {
          id: '4',
          kind: 'server-error',
          status: 503,
          attempts: 3,
          retryDelaysMs: [2_000, 4_000],
          ...timing,
        },
        { id: '5', kind: 'client-error', status: 410, attempts: 1, retryDelaysMs: [], ...timing },
        {
          id: '6',
          kind: 'parse',
          status: 200,
          error: expect.any(String) as string,
          attempts: 1,
          retryDelaysMs: [],
          ...timing,
        },
      ],
    });
    // the repo is public: the API key must never reach Rollbar
    expect(JSON.stringify(result.diagnostics)).not.toContain(API_KEY);
  });

  it('reports failures without a breaker trip too, for the failure-ratio error', async () => {
    const { promise } = run(stations(2), [failure, reading('2026-11-24T12:00:00Z')]);

    expect((await promise).diagnostics).toMatchObject({
      processed: 2,
      anySucceeded: true,
      failedTotal: 1,
      failures: [{ id: '1' }],
    });
  });

  it('leaves diagnostics out when nothing failed', async () => {
    const { promise } = run(stations(1), [reading('2026-11-24T12:00:00Z')]);

    expect((await promise).diagnostics).toBeUndefined();
  });
});
