import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fake station_baseline table that records every upsert and can fail a fixed number of times.
const db = vi.hoisted(() => {
  const writes: string[] = [];
  const state = { failingUpserts: 0, errorCode: undefined as string | undefined };
  const from = () => ({
    upsert: () => {
      writes.push('upsert');
      if (state.failingUpserts > 0) {
        state.failingUpserts -= 1;
        return Promise.resolve({ error: { message: 'fetch failed', code: state.errorCode } });
      }
      return Promise.resolve({ error: null });
    },
  });
  return { writes, state, from };
});
vi.mock('../db/client.js', () => ({ supabase: { from: db.from } }));

import { runStationBaseline } from './station-baseline.js';

describe('runStationBaseline upsert retry', () => {
  beforeEach(() => {
    db.writes.length = 0;
    db.state.failingUpserts = 0;
    db.state.errorCode = undefined;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const baseOptions = {
    stations: [{ id: 's1', pm25_sensor_ids: [1] }],
    years: [],
    targetDoys: [100],
    currentYearReadings: new Map([['s1', new Map([[100, [10, 12, 14]]])]]),
    currentYear: 2026,
    existingDoys: new Map(),
  };

  it('retries a transient upsert failure (no Postgres error code) instead of aborting', async () => {
    vi.useFakeTimers();
    db.state.failingUpserts = 2;

    const attempt = runStationBaseline(baseOptions);
    await vi.advanceTimersByTimeAsync(30_000);
    const result = await attempt;

    expect(db.writes).toHaveLength(3); // 2 failed attempts + 1 success
    expect(result.totalUpserted).toBe(1);
  });

  it('still aborts immediately on a definitive constraint/schema error', async () => {
    db.state.failingUpserts = 1;
    db.state.errorCode = '23505'; // integrity constraint violation

    await expect(runStationBaseline(baseOptions)).rejects.toThrow(/Upsert failed: fetch failed/);

    expect(db.writes).toHaveLength(1);
  });
});
