import { describe, expect, it } from 'vitest';
import { latestOfRegularStations, MIN_HOURS_REPORTED } from './regularStations.js';

const HOUR_MS = 3_600_000;
const UNTIL = new Date('2026-11-30T12:00:00Z');
const hoursAgo = (h: number) => new Date(UNTIL.getTime() - h * HOUR_MS).toISOString();

// one reading per hour, `count` hours ending `endHoursAgo` before UNTIL, newest valued `newest`
const reportsFor = (id: string, count: number, { newest = 20, endHoursAgo = 0 } = {}) =>
  Array.from({ length: count }, (_, i) => ({
    station_id: id,
    pm25: i === 0 ? newest : 10,
    measured_at: hoursAgo(endHoursAgo + i),
  }));

const latest = (readings: ReturnType<typeof reportsFor>, maxAgeMs = HOUR_MS) =>
  latestOfRegularStations(readings, { until: UNTIL, maxAgeMs });

describe('latestOfRegularStations', () => {
  it('gives a regular station its newest reading', () => {
    expect(latest(reportsFor('a', 24, { newest: 30 }))).toEqual(
      new Map([['a', { pm25: 30, measuredAt: UNTIL.toISOString() }]]),
    );
  });

  it('leaves out a station that reported fewer hours than the minimum', () => {
    const readings = [
      ...reportsFor('sporadic', MIN_HOURS_REPORTED - 1, { newest: 123 }),
      ...reportsFor('regular', MIN_HOURS_REPORTED),
    ];

    expect([...latest(readings).keys()]).toEqual(['regular']);
  });

  it('only counts the hours in the 24 before `until`', () => {
    // 5 hours inside the window, 10 more from 24 h ago and earlier
    const readings = [...reportsFor('a', 5), ...reportsFor('a', 10, { endHoursAgo: 24 })];

    expect(latest(readings).size).toBe(0);
  });

  it('leaves out a regular station with nothing recent enough', () => {
    expect(latest(reportsFor('a', 12, { endHoursAgo: 1 })).size).toBe(0);
    expect(latest(reportsFor('a', 12, { endHoursAgo: 1 }), 2 * HOUR_MS).size).toBe(1);
  });

  it('ignores readings after `until`', () => {
    const readings = [
      ...reportsFor('a', 12, { newest: 30 }),
      { station_id: 'a', pm25: 99, measured_at: hoursAgo(-1) },
    ];

    expect(latest(readings).get('a')?.pm25).toBe(30);
  });
});
