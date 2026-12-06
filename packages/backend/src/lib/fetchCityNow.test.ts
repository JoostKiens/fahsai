import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', () => ({ supabase: {} }));

import { cityForecastFromRows, cityNowFromRows } from './fetchCityNow.js';

const HOUR_MS = 3_600_000;
const NOW = new Date('2026-11-24T12:50:00Z');
const TOP_OF_HOUR = Date.parse('2026-11-24T12:00:00Z');

const row = (hoursAgo: number, pm25: number) => ({
  valid_at: new Date(TOP_OF_HOUR - hoursAgo * HOUR_MS).toISOString().replace('.000Z', '+00:00'),
  pm25,
  station_median: pm25,
  station_count: 3,
  station_weight: 0.6,
  cams_pm25: 20,
  excluded_station_ids: null as string[] | null,
});
// hours 23 to 0 ago, oldest first, as the query orders them
const day = (pm25: (hoursAgo: number) => number, newestHoursAgo = 0) =>
  Array.from({ length: 24 }, (_, i) => row(23 - i + newestHoursAgo, pm25(23 - i)));

describe('cityNowFromRows', () => {
  it('gives the stations the newest hour left out as faulty', () => {
    const rows = day(() => 20);
    rows[rows.length - 1] = { ...rows[rows.length - 1], excluded_station_ids: ['a', 'b'] };

    expect(cityNowFromRows(rows, NOW)?.latest.excludedStationIds).toEqual(['a', 'b']);
  });

  it('ends with the newest hour and means all of them', () => {
    const now = cityNowFromRows(
      day((hoursAgo) => (hoursAgo < 12 ? 40 : 20)),
      NOW,
    );

    expect(now).toEqual({
      pm25: 30,
      band: 2,
      isBandRaised: false,
      hours: 24,
      latest: {
        validAt: '2026-11-24T12:00:00.000Z',
        pm25: 40,
        stationCount: 3,
        stationWeight: 0.6,
        camsPm25: 20,
        excludedStationIds: [],
      },
    });
  });

  it('is null when the newest hour is more than 2 h old, so it cannot pass for today', () => {
    expect(
      cityNowFromRows(
        day(() => 30, 3),
        NOW,
      ),
    ).toBeNull();
  });

  it('is null with too few hours for a 24-hour value', () => {
    expect(cityNowFromRows(day(() => 30).slice(-6), NOW)).toBeNull();
  });

  it('is null without any hourly rows', () => {
    expect(cityNowFromRows([], NOW)).toBeNull();
  });
});

describe('cityForecastFromRows', () => {
  const forecastRow = (issuedAt: string, day: string, pm25: number) => ({
    issued_at: issuedAt,
    day,
    pm25,
    hours: 24,
    factor: 1.4,
  });
  const NEWEST = '2026-11-24T12:00:00+00:00';
  const OLDER = '2026-11-24T11:00:00+00:00';

  it('takes the newest issue only, banded per day', () => {
    const forecast = cityForecastFromRows(
      [
        forecastRow(NEWEST, '2026-11-25', 20),
        forecastRow(NEWEST, '2026-11-26', 40),
        forecastRow(OLDER, '2026-11-25', 99),
      ],
      NOW,
    );

    expect(forecast).toEqual({
      issuedAt: '2026-11-24T12:00:00.000Z',
      factor: 1.4,
      days: [
        { date: '2026-11-25', pm25: 20, band: 1, hours: 24 },
        { date: '2026-11-26', pm25: 40, band: 3, hours: 24 },
      ],
    });
  });

  it('takes today from the Bangkok date, not the UTC one', () => {
    // 18:00Z on 24 Nov is 01:00 on 25 Nov in Bangkok: 24 Nov is over
    const forecast = cityForecastFromRows(
      [forecastRow(NEWEST, '2026-11-24', 20), forecastRow(NEWEST, '2026-11-25', 40)],
      new Date('2026-11-24T18:00:00Z'),
    );

    expect(forecast?.days.map((d) => d.date)).toEqual(['2026-11-25']);
  });

  it('starts at today in Bangkok, leaving out the days already over', () => {
    // 12:50Z on 24 Nov is 19:50 on 24 Nov in Bangkok
    const forecast = cityForecastFromRows(
      [
        forecastRow(NEWEST, '2026-11-23', 10),
        forecastRow(NEWEST, '2026-11-24', 20),
        forecastRow(NEWEST, '2026-11-25', 40),
      ],
      NOW,
    );

    expect(forecast?.days.map((d) => d.date)).toEqual(['2026-11-24', '2026-11-25']);
  });

  it('is null without rows', () => {
    expect(cityForecastFromRows([], NOW)).toBeNull();
  });
});
