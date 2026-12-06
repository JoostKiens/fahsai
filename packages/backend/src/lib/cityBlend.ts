import { pcdBandIndex } from '@thailand-aq/consts';
import { bangkokDateString } from '../utils/bkkDate.js';
import { haversineKm } from '../utils/geo.js';
import { median } from '../utils/median.js';
import { inverseDistanceMean, isStrongOutlierOf, withoutOutliers } from './analyzePeers.js';

// Explain's co-location threshold: stations this close measure the same air.
const CO_LOCATED_KM = 0.5;
// Station weight n / (n + PRIOR_STATIONS): CAMS counts as two stations' worth (decided 24 Nov).
const PRIOR_STATIONS = 2;
const HOUR_MS = 3_600_000;
// Below this many hours the mean is not a 24-hour value, so it is not banded on PCD's 24 h scale:
// after a deploy or an outage the page keeps the daily figure until enough hours are in.
export const MIN_ROLLING_HOURS = 18;
// Today so far: from 06:00 Bangkok time the day has a bar, labelled "so far" (decided 6 Dec).
// It is banded on the 24 h scale anyway, by choice: the "so far" label carries the caveat.
export const TODAY_MIN_HOURS = 6;

export type StationValue = {
  id: string;
  lat: number;
  lng: number;
  /** from the city centre */
  distanceKm: number;
  pm25: number;
};

export type CityBlend = {
  pm25: number;
  /** null when no station reported */
  stationPm25: number | null;
  /**
   * median of the stations (co-located ones merged, a faulty one of a pair left out), for the
   * safety rule; null without stations
   */
  stationMedian: number | null;
  /** stations after merging co-located ones and dropping outliers */
  stationCount: number;
  /** share of the station value in pm25, 0 to 1 */
  stationWeight: number;
  /** the stations left out as the faulty one of a disagreeing pair (withoutFaultyOfPair) */
  excludedStationIds: string[];
};

/**
 * One city's PM2.5 for one time step, from its stations' values and CAMS. The station value is
 * the distance-weighted mean of the stations left after merging co-located ones and dropping
 * outliers. The station share grows with the number of stations; with no stations it is CAMS
 * only, without CAMS it is stations only. Null when neither has a value.
 */
export function blendCityValue(
  stations: readonly StationValue[],
  camsPm25: number | null,
): CityBlend | null {
  const merged = mergeCoLocated(stations);
  // before the pair rule: CAMS picks which of a pair goes, so it must not lower the safety median
  const stationMedian = median(merged.map((s) => s.pm25));
  const paired = withoutFaultyOfPair(merged, camsPm25);
  const excludedStationIds = merged.filter((g) => !paired.includes(g)).flatMap((g) => g.ids);
  const kept = withoutOutliers(paired);
  const stationPm25 = inverseDistanceMean(
    kept.map((s) => ({ pm25: s.pm25, distKm: s.distanceKm })),
  );
  const stationCount = stationPm25 === null ? 0 : kept.length;

  if (stationPm25 === null) {
    return camsPm25 === null
      ? null
      : {
          pm25: camsPm25,
          stationPm25,
          stationMedian,
          stationCount,
          stationWeight: 0,
          excludedStationIds,
        };
  }
  if (camsPm25 === null) {
    return {
      pm25: stationPm25,
      stationPm25,
      stationMedian,
      stationCount,
      stationWeight: 1,
      excludedStationIds,
    };
  }

  const stationWeight = stationCount / (stationCount + PRIOR_STATIONS);
  return {
    pm25: stationWeight * stationPm25 + (1 - stationWeight) * camsPm25,
    stationPm25,
    stationMedian,
    stationCount,
    stationWeight,
    excludedStationIds,
  };
}

/**
 * With exactly two stations, withoutOutliers cannot judge (it needs three). Explain's
 * strong-outlier test, applied each way, says whether the two disagree, but not which one is
 * wrong: with one neighbour there is no majority. CAMS decides: the station further from it (by
 * ratio) is left out. Without CAMS, or when both are equally far from it, both stay.
 */
export function withoutFaultyOfPair<T extends { pm25: number }>(
  stations: readonly T[],
  camsPm25: number | null,
): T[] {
  if (stations.length !== 2) return [...stations];
  const [a, b] = stations;
  const isDisagreeing = isStrongOutlierOf(a.pm25, b.pm25) || isStrongOutlierOf(b.pm25, a.pm25);
  if (!isDisagreeing || camsPm25 === null || camsPm25 <= 0) return [a, b];
  const offCams = (s: T) => Math.abs(Math.log(s.pm25 / camsPm25));
  // equally far: nothing to tell them apart
  if (offCams(a) === offCams(b)) return [a, b];
  return offCams(a) > offCams(b) ? [b] : [a];
}

/**
 * Counts co-located stations once: each group is the stations within CO_LOCATED_KM of its nearest
 * member (nearest to the centre first), valued at their median.
 */
export function mergeCoLocated(
  stations: readonly StationValue[],
): (StationValue & { ids: string[] })[] {
  const groups: StationValue[][] = [];
  for (const station of [...stations].sort((a, b) => a.distanceKm - b.distanceKm)) {
    const group = groups.find(
      ([first]) => haversineKm(first.lat, first.lng, station.lat, station.lng) < CO_LOCATED_KM,
    );
    if (group) group.push(station);
    else groups.push([station]);
  }
  return groups.map((group) => ({
    ...group[0],
    pm25: median(group.map((s) => s.pm25)) ?? group[0].pm25,
    ids: group.map((s) => s.id),
  }));
}

export type CityHour = { pm25: number; stationMedian: number | null };

export type CityRollingValue = {
  /** mean of the hourly blends */
  pm25: number;
  /** PCD band index, 0 = Excellent … 4 = Very unhealthy */
  band: number;
  /** how many hourly values the mean holds, up to 24 */
  hours: number;
  /** the safety rule raised the band above the blend's own */
  isBandRaised: boolean;
};

/**
 * The headline value: the mean of the hourly blends over the last 24 h, banded as PCD does. Safety
 * rule: the band is never better than the band of the stations' median over the same hours, so
 * CAMS reading low in heavy haze cannot make a city look cleaner than its stations say. The caller
 * passes only the hours inside the window; null with fewer than `minHours` of them.
 */
export function cityRollingValue(
  hours: readonly CityHour[],
  minHours = MIN_ROLLING_HOURS,
): CityRollingValue | null {
  if (hours.length < minHours) return null;
  const pm25 = mean(hours.map((h) => h.pm25));
  const medians = hours.flatMap((h) => (h.stationMedian === null ? [] : [h.stationMedian]));
  const blendBand = pcdBandIndex(pm25);
  const stationBand = medians.length === 0 ? blendBand : pcdBandIndex(mean(medians));
  return {
    pm25,
    band: Math.max(blendBand, stationBand),
    hours: hours.length,
    isBandRaised: stationBand > blendBand,
  };
}

export type CityHourOfDay = CityHour & {
  /** the end of the hour the blend is for, ISO */
  validAt: string;
  stationCount: number;
  /** the stations' share of the blend, 0 to 1 */
  stationWeight: number;
};

export type CityBlendDay = {
  pm25: number;
  stationCount: number;
  /** hourly blends in the day's mean */
  hours: number;
  /** the stations' mean share of the day's blends, 0 to 1, to two decimals */
  stationWeight: number;
  /** PCD band index, after the safety rule: it can be worse than the band of pm25 */
  band: number;
  /** The end of the latest hour in the mean, ISO: for today, how far "so far" goes */
  until: string;
};

/**
 * The 7-day history from the hourly blends: per Bangkok day, the mean of its hourly blends, read as
 * cityRollingValue reads the last 24 h, so the number is always the blend. On a day the safety rule
 * raises, only the band is raised, as on the headline value. A day with fewer than
 * MIN_ROLLING_HOURS hours (TODAY_MIN_HOURS for `partialDate`, the day still going on), or with no
 * station in any hour (CAMS alone, a model figure that would pass for a measured one), is left out.
 */
export function cityDaysFromHours(
  hours: readonly CityHourOfDay[],
  { partialDate }: { partialDate?: string } = {},
): Map<string, CityBlendDay> {
  const byDate = new Map<string, CityHourOfDay[]>();
  for (const hour of hours) {
    // the hour ending at 00:00 belongs to the day before
    const date = bangkokDateString(Date.parse(hour.validAt) - HOUR_MS);
    byDate.set(date, [...(byDate.get(date) ?? []), hour]);
  }

  const days = new Map<string, CityBlendDay>();
  for (const [date, dayHours] of byDate) {
    const rolling = cityRollingValue(
      dayHours,
      date === partialDate ? TODAY_MIN_HOURS : MIN_ROLLING_HOURS,
    );
    const stationCount = Math.max(...dayHours.map((h) => h.stationCount));
    if (rolling === null || stationCount === 0) continue;
    days.set(date, {
      pm25: Math.round(rolling.pm25 * 10) / 10,
      stationCount,
      hours: rolling.hours,
      stationWeight: Math.round(mean(dayHours.map((h) => h.stationWeight)) * 100) / 100,
      band: rolling.band,
      until: new Date(Math.max(...dayHours.map((h) => Date.parse(h.validAt)))).toISOString(),
    });
  }
  return days;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}
