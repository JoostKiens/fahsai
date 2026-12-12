import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FetchFailure, SensorFetchResult } from '../utils/openaq.js';

vi.mock('node:timers/promises', () => ({ setTimeout: () => Promise.resolve() }));
vi.mock('../db/client.js', () => ({
  supabase: { from: () => ({ upsert: () => Promise.resolve({ error: null }) }) },
}));
vi.mock('../cache/safe.js', () => ({ cacheDel: () => Promise.resolve() }));
vi.mock('../utils/backfill.js', () => ({
  fetchAllPages: () =>
    Promise.resolve(
      Array.from({ length: 8 }, (_, i) => ({ id: String(i + 1), pm25_sensor_ids: [i + 100] })),
    ),
}));
const { fetchSensorDailyAverage } = vi.hoisted(() => ({
  fetchSensorDailyAverage: vi.fn<() => Promise<SensorFetchResult>>(),
}));
vi.mock('../utils/openaq.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/openaq.js')>()),
  fetchSensorDailyAverage,
}));

import { runStationReadingsIngest } from './station-readings-ingest.js';

const noLimit = { rateLimitRemaining: null, rateLimitResetMs: null };
const ok: SensorFetchResult = {
  readings: [{ value: 30, dateUtc: '2026-12-11T00:00:00Z' }],
  failed: false,
  ...noLimit,
};
const failed = (failure: FetchFailure): SensorFetchResult => ({
  readings: [],
  failed: true,
  failure,
  ...noLimit,
});

beforeEach(() => {
  vi.stubEnv('OPENAQ_API_KEY', 'secret-test-key');
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  fetchSensorDailyAverage.mockReset();
});

describe('runStationReadingsIngest breaker diagnostics', () => {
  it('attaches why each sensor failed to the abort error', async () => {
    const network: FetchFailure = {
      kind: 'network',
      error: 'ECONNRESET',
      attempts: 5,
      retryDelaysMs: [1],
    };
    const rateLimited: FetchFailure = {
      kind: 'rate-limited',
      status: 429,
      attempts: 5,
      retryDelaysMs: [2],
    };
    const serverError: FetchFailure = {
      kind: 'server-error',
      status: 502,
      attempts: 3,
      retryDelaysMs: [3],
    };
    fetchSensorDailyAverage
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce(failed(network))
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce(failed(rateLimited))
      .mockResolvedValueOnce(failed(serverError))
      .mockResolvedValueOnce(failed(network))
      .mockResolvedValueOnce(failed(rateLimited))
      .mockResolvedValueOnce(failed(serverError));

    const error = await runStationReadingsIngest('2026-12-11').catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /^\[station-readings-ingest\] Aborting: 5 consecutive/,
    );
    const timing = {
      durationMs: expect.any(Number) as number,
      finishedAt: expect.any(String) as string,
    };
    expect((error as { diagnostics: unknown }).diagnostics).toEqual({
      jobStartedAt: expect.any(String) as string,
      processed: 8,
      anySucceeded: true,
      failedTotal: 6,
      failures: [
        { id: 101, ...network, ...timing },
        { id: 103, ...rateLimited, ...timing },
        { id: 104, ...serverError, ...timing },
        { id: 105, ...network, ...timing },
        { id: 106, ...rateLimited, ...timing },
        { id: 107, ...serverError, ...timing },
      ],
    });
  });

  it('attaches the failures to the failure-ratio error when no 5 failed in a row', async () => {
    const network: FetchFailure = { kind: 'network', attempts: 5, retryDelaysMs: [1] };
    for (let i = 0; i < 8; i++) {
      fetchSensorDailyAverage.mockResolvedValueOnce(i % 4 === 0 ? failed(network) : ok);
    }

    const error = await runStationReadingsIngest('2026-12-11').catch((err: unknown) => err);

    expect((error as Error).message).toMatch(/^\[station-readings-ingest\] 2\/8 sensors failed/);
    expect((error as { diagnostics: unknown }).diagnostics).toMatchObject({
      processed: 8,
      anySucceeded: true,
      failedTotal: 2,
      failures: [{ id: 100 }, { id: 104 }],
    });
  });
});
