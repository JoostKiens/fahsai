import { describe, expect, it } from 'vitest';
import {
  blendCityValue,
  cityDaysFromHours,
  cityRollingValue,
  mergeCoLocated,
  MIN_ROLLING_HOURS,
  withoutFaultyOfPair,
  type StationValue,
} from './cityBlend.js';

const CENTRE = { lat: 18.79, lng: 98.98 };
// about 1.1 km north of the centre per 0.01 degree
const station = (pm25: number, northDeg: number): StationValue => ({
  id: `${pm25}@${northDeg}`,
  lat: CENTRE.lat + northDeg,
  lng: CENTRE.lng,
  distanceKm: Math.abs(northDeg) * 111.2,
  pm25,
});

describe('blendCityValue', () => {
  it('uses CAMS only when no station reports', () => {
    expect(blendCityValue([], 30)).toEqual({
      pm25: 30,
      stationPm25: null,
      stationMedian: null,
      stationCount: 0,
      stationWeight: 0,
      excludedStationIds: [],
    });
  });

  it('uses the stations only when CAMS has no value', () => {
    expect(blendCityValue([station(50, 0.01)], null)).toMatchObject({
      pm25: 50,
      stationWeight: 1,
    });
  });

  it('returns null when neither has a value', () => {
    expect(blendCityValue([], null)).toBeNull();
  });

  it('gives one station a third of the weight', () => {
    const blend = blendCityValue([station(60, 0.01)], 30);
    expect(blend?.stationWeight).toBeCloseTo(1 / 3);
    expect(blend?.pm25).toBeCloseTo(40);
  });

  it('gives the stations more weight as more report', () => {
    const three = [station(60, 0.01), station(60, 0.05), station(60, 0.1)];
    const blend = blendCityValue(three, 30);
    expect(blend?.stationWeight).toBeCloseTo(0.6);
    expect(blend?.pm25).toBeCloseTo(48);
  });

  it('drops an outlying station before blending', () => {
    const stations = [station(40, 0.01), station(44, 0.05), station(42, 0.1), station(400, 0.15)];
    const blend = blendCityValue(stations, null);
    expect(blend?.stationCount).toBe(3);
    expect(blend?.pm25).toBeLessThan(45);
  });
});

describe('mergeCoLocated', () => {
  it('counts stations within 0.5 km of each other once, at their median', () => {
    const merged = mergeCoLocated([station(40, 0.01), station(50, 0.012), station(30, 0.1)]);
    expect(merged.map((s) => s.pm25)).toEqual([45, 30]);
  });

  it('keeps stations further apart separate', () => {
    expect(mergeCoLocated([station(40, 0.01), station(50, 0.02)])).toHaveLength(2);
  });
});

describe('cityRollingValue', () => {
  const hour = (pm25: number, stationMedian: number | null = null) => ({ pm25, stationMedian });
  // a full day of the same hour, so each test is about one rule
  const day = (pm25: number, stationMedian: number | null = null) =>
    Array.from({ length: 24 }, () => hour(pm25, stationMedian));

  it('bands the mean of the hourly blends', () => {
    // mean 30: Moderate (25.1–37.5)
    expect(cityRollingValue([...day(20).slice(12), ...day(40).slice(12)])).toEqual({
      pm25: 30,
      band: 2,
      hours: 24,
      isBandRaised: false,
    });
  });

  it("raises the band to the stations' median band", () => {
    // blend mean 30 is Moderate; station median mean 60 is Unhealthy
    expect(cityRollingValue(day(30, 60))).toMatchObject({ pm25: 30, band: 3, isBandRaised: true });
  });

  it("never lowers the band below the blend's own", () => {
    expect(cityRollingValue(day(60, 10))).toMatchObject({ band: 3, isBandRaised: false });
  });

  it('ignores hours without stations for the safety rule', () => {
    const hours = [...day(30, null).slice(0, 12), ...day(30, 80).slice(0, 12)];
    expect(cityRollingValue(hours)?.band).toBe(4);
  });

  it(`needs ${MIN_ROLLING_HOURS} hours to be a 24-hour value`, () => {
    expect(cityRollingValue(day(30).slice(0, MIN_ROLLING_HOURS))).not.toBeNull();
    expect(cityRollingValue(day(30).slice(0, MIN_ROLLING_HOURS - 1))).toBeNull();
  });

  it('returns null without any hours', () => {
    expect(cityRollingValue([])).toBeNull();
  });
});

describe('withoutFaultyOfPair', () => {
  const pm25s = (stations: { pm25: number }[]) => stations.map((s) => s.pm25);

  it('drops the station CAMS disagrees with most when the two disagree', () => {
    // Lampang, 30 Nov 12:00Z: a sporadic school sensor beside Mae Moh, CAMS 12.6
    expect(pm25s(withoutFaultyOfPair([{ pm25: 123 }, { pm25: 21.8 }], 12.6))).toEqual([21.8]);
    expect(pm25s(withoutFaultyOfPair([{ pm25: 21.8 }, { pm25: 123 }], 100))).toEqual([123]);
  });

  it('lets CAMS decide when only one of the two fails the test', () => {
    // 90 / 40 = 2.25 fails the test; 40 / 90 = 0.44 does not. CAMS backs the 90.
    expect(pm25s(withoutFaultyOfPair([{ pm25: 90 }, { pm25: 40 }], 90))).toEqual([90]);
    expect(pm25s(withoutFaultyOfPair([{ pm25: 90 }, { pm25: 40 }], 40))).toEqual([40]);
  });

  it('keeps both when CAMS is equally far from each', () => {
    // 20 is half of 40, 80 twice it
    expect(pm25s(withoutFaultyOfPair([{ pm25: 20 }, { pm25: 80 }], 40))).toEqual([20, 80]);
  });

  it('keeps both when the two disagree and CAMS has no value', () => {
    expect(pm25s(withoutFaultyOfPair([{ pm25: 123 }, { pm25: 21.8 }], null))).toEqual([123, 21.8]);
    expect(pm25s(withoutFaultyOfPair([{ pm25: 90 }, { pm25: 40 }], null))).toEqual([90, 40]);
  });

  it('keeps both when they differ by less than 20', () => {
    expect(pm25s(withoutFaultyOfPair([{ pm25: 36 }, { pm25: 17 }], 10))).toEqual([36, 17]);
  });

  it('keeps both when both are below 35', () => {
    expect(pm25s(withoutFaultyOfPair([{ pm25: 34 }, { pm25: 5 }], 5))).toEqual([34, 5]);
  });

  it('leaves one station, or three, to the other rules', () => {
    expect(pm25s(withoutFaultyOfPair([{ pm25: 500 }], 10))).toEqual([500]);
    const three = [{ pm25: 500 }, { pm25: 20 }, { pm25: 22 }];
    expect(pm25s(withoutFaultyOfPair(three, 10))).toEqual([500, 20, 22]);
  });
});

describe('blendCityValue with two disagreeing stations', () => {
  it('leaves the faulty one out of the value, and names it', () => {
    const blend = blendCityValue([station(123, 0.01), station(21.8, 0.05)], 12.6);

    expect(blend).toMatchObject({
      stationPm25: 21.8,
      stationCount: 1,
      excludedStationIds: ['123@0.01'],
    });
  });

  it('keeps the dropped station in the safety median, so CAMS cannot lower the band', () => {
    // heavy haze, CAMS low: the pair rule drops the 150, the median still sees it
    const blend = blendCityValue([station(150, 0.01), station(60, 0.05)], 50);

    expect(blend).toMatchObject({ stationCount: 1, stationMedian: 105 });
  });

  it('names every station of a co-located group it leaves out', () => {
    // two stations 0.1 km apart count as one group, at their median 120
    const blend = blendCityValue([station(118, 0.01), station(122, 0.011), station(20, 0.05)], 15);

    expect(blend?.excludedStationIds.sort()).toEqual(['118@0.01', '122@0.011']);
  });

  it('names no station when nothing is left out', () => {
    expect(blendCityValue([station(30, 0.01), station(25, 0.05)], 20)?.excludedStationIds).toEqual(
      [],
    );
  });
});

describe('cityDaysFromHours', () => {
  // Bangkok is UTC+7: 2026-11-27 00:00 BKK is 2026-11-26 17:00Z
  const BKK_MIDNIGHT_MS = Date.parse('2026-11-26T17:00:00Z');
  const HOUR_MS = 3_600_000;
  // the hourly blend that ends `n` hours after Bangkok midnight of 27 Nov
  const hourEnding = (n: number, pm25: number, stationMedian: number | null = null) => ({
    validAt: new Date(BKK_MIDNIGHT_MS + n * HOUR_MS).toISOString(),
    pm25,
    stationMedian,
    stationCount: 3,
    stationWeight: 0.6,
  });
  const fullDay = (pm25: number, stationMedian: number | null = null) =>
    Array.from({ length: 24 }, (_, i) => hourEnding(i + 1, pm25, stationMedian));

  it('gives a day the mean of its hourly blends', () => {
    expect(cityDaysFromHours(fullDay(30.04)).get('2026-11-27')).toEqual({
      pm25: 30,
      stationCount: 3,
      hours: 24,
      stationWeight: 0.6,
      band: 2,
      until: new Date(BKK_MIDNIGHT_MS + 24 * HOUR_MS).toISOString(),
    });
  });

  it('gives the end of the latest hour in the mean, so today says how far it goes', () => {
    const hours = fullDay(30).slice(0, 6).reverse();

    expect(cityDaysFromHours(hours, { partialDate: '2026-11-27' }).get('2026-11-27')?.until).toBe(
      new Date(BKK_MIDNIGHT_MS + 6 * HOUR_MS).toISOString(),
    );
  });

  it("gives the stations' mean share of the day's blends, to two decimals", () => {
    const hours = fullDay(30).map((h, i) => ({ ...h, stationWeight: i < 12 ? 0.5 : 0.8333 }));
    expect(cityDaysFromHours(hours).get('2026-11-27')?.stationWeight).toBe(0.67);
  });

  it('gives the day still going on a figure from 6 hours, and not from fewer', () => {
    const sixHours = fullDay(30).slice(0, 6);

    expect(
      cityDaysFromHours(sixHours, { partialDate: '2026-11-27' }).get('2026-11-27')?.hours,
    ).toBe(6);
    expect(cityDaysFromHours(sixHours.slice(0, 5), { partialDate: '2026-11-27' }).size).toBe(0);
    expect(cityDaysFromHours(sixHours).size).toBe(0);
  });

  it('counts the hours in the mean', () => {
    expect(cityDaysFromHours(fullDay(30).slice(0, 20)).get('2026-11-27')?.hours).toBe(20);
  });

  it('leaves out a day with fewer than MIN_ROLLING_HOURS hours', () => {
    expect(cityDaysFromHours(fullDay(30).slice(0, MIN_ROLLING_HOURS - 1)).size).toBe(0);
  });

  it('counts the hour ending at midnight for the day before', () => {
    const days = cityDaysFromHours([hourEnding(0, 99), ...fullDay(30)]);
    expect(days.get('2026-11-27')?.pm25).toBe(30);
  });

  it('keeps the blend on a day the safety rule raises, and raises only the band', () => {
    // blend mean 30 is Moderate; station median mean 60 is Unhealthy
    expect(cityDaysFromHours(fullDay(30, 60)).get('2026-11-27')).toMatchObject({
      pm25: 30,
      band: 3,
    });
  });

  it('takes the most stations any hour of the day had', () => {
    const hours = fullDay(30).map((h, i) => ({ ...h, stationCount: i === 5 ? 7 : 2 }));
    expect(cityDaysFromHours(hours).get('2026-11-27')?.stationCount).toBe(7);
  });

  it('leaves out a day no station took part in: CAMS alone is not shown as a measured figure', () => {
    const hours = fullDay(30).map((h) => ({ ...h, stationMedian: null, stationCount: 0 }));
    expect(cityDaysFromHours(hours).size).toBe(0);
  });

  it('gives no days without hours', () => {
    expect(cityDaysFromHours([]).size).toBe(0);
  });
});
