import type {
  CityDrivers,
  CityForecast,
  CityNearby,
  CityNow,
  CityPage,
  CityStationHour,
} from '@thailand-aq/types';
import { CITY_DRIVERS_DEADLINE_MS, MS_PER_DAY } from '@thailand-aq/consts';
import { cacheGet, cacheSet } from '../cache/safe.js';
import { logger } from './logger.js';
import { supabase } from '../db/client.js';
import { CITIES, findCity, type CityDef } from '../data/cities.js';
import { bangkokDateString, bangkokMidnightIso, bangkokMidnightUtcMs } from '../utils/bkkDate.js';
import { fetchAllPages } from '../utils/backfill.js';
import { haversineKm } from '../utils/geo.js';
import { offsetDate } from '../utils/trajectory.js';
import { AppError } from './app-error.js';
import { fetchCityCamsAt } from './fetchCityCams.js';
import { computeScientificContext } from './computeScientificContext.js';
import { driversFromContext, pickRepresentativeStation } from './cityDrivers.js';
import {
  blendTrend,
  cityDay,
  lastDays,
  stationDayMeans,
  whoMultiple,
  type Reading,
} from './cityAggregate.js';
import { cityDaysFromHours, type CityBlendDay } from './cityBlend.js';
import { cityPageCacheKey } from './cityPageCacheKey.js';
import { citySummary } from './citySummary.js';
import type { StationNearCity } from './cityStations.js';
import {
  fetchCityForecast,
  fetchCityHours,
  fetchCityNow,
  fetchMeasuredStations,
  fetchNewestBlend,
} from './fetchCityNow.js';
import { fetchCityStations } from './fetchCityStations.js';
import { getLatestCompleteDate } from './latestDate.js';

const PAGE_SIZE = 1000;
// PostgREST takes the ids in the URL, so a long list goes in chunks.
const STATION_ID_CHUNK = 100;
export const TREND_DAYS = 7;
export const NEARBY_MAX_KM = 250;
export const NEARBY_LIMIT = 4;
// The same as the page's ISR: a station that reports late shows up within the hour.
export const CITY_CACHE_TTL_SECONDS = 60 * 60;

interface ReadingRow {
  station_id: string;
  value: number;
  measured_at: string;
}

// The readings of these stations on the Bangkok days from `fromDate` to `toDate`, both included.
async function fetchReadings(
  stationIds: string[],
  fromDate: string,
  toDate: string,
): Promise<Reading[]> {
  const from = bangkokMidnightIso(fromDate);
  const until = bangkokMidnightIso(bangkokDateString(bangkokMidnightUtcMs(toDate) + MS_PER_DAY));
  const readings: Reading[] = [];
  for (let i = 0; i < stationIds.length; i += STATION_ID_CHUNK) {
    const ids = stationIds.slice(i, i + STATION_ID_CHUNK);
    const rows = await fetchAllPages<ReadingRow>(
      (rangeFrom, rangeTo) =>
        supabase
          .from('station_readings')
          .select('station_id, value, measured_at')
          .in('station_id', ids)
          .gte('measured_at', from)
          .lt('measured_at', until)
          .order('id')
          .range(rangeFrom, rangeTo),
      PAGE_SIZE,
    );
    readings.push(
      ...rows.map((row) => ({
        stationId: row.station_id,
        measuredAt: row.measured_at,
        value: row.value,
      })),
    );
  }
  return readings;
}

// The cities the page links to: the nearest few within reach, nearest first.
function nearbyCandidates(city: CityDef): CityDef[] {
  return CITIES.filter((other) => other.slug !== city.slug)
    .map((other) => ({ other, km: haversineKm(city.lat, city.lng, other.lat, other.lng) }))
    .filter(({ km }) => km <= NEARBY_MAX_KM)
    .sort((a, b) => a.km - b.km || a.other.slug.localeCompare(b.other.slug))
    .slice(0, NEARBY_LIMIT)
    .map(({ other }) => other);
}

export type CityHeadlineFigure = {
  pm25: number | null;
  /** PCD band index of pm25, after the safety rule; null with pm25 */
  band: number | null;
};

/**
 * Each city's headline figure, as its page gives it: the hourly value (`now`) when there is one,
 * otherwise the newest complete day's blend figure. A city whose figure fails to read has none, and
 * `complete` is false.
 */
export async function cityHeadlineFigures(
  cities: readonly CityDef[],
  now: Date,
  date: string,
): Promise<{ figures: Map<string, CityHeadlineFigure>; complete: boolean }> {
  // shortcut: a page whose measured stations or forecast fail to read drops its hourly value and
  // shows the day figure for a minute; this keeps the hourly value
  const results = await Promise.allSettled(cities.map((city) => fetchCityNow(city.slug, now)));
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      logger.warn({ err: result.reason, slug: cities[i].slug }, 'city figures: no hourly value');
    }
  });
  // as the page: no hourly value, or one that failed to read, falls back to the day figure
  const withoutNow = cities.filter((_, i) => {
    const result = results[i];
    return result.status === 'rejected' || result.value === null;
  });
  const dayFigures = await readDayFigures(withoutNow, date);

  const figures = new Map(
    cities.map((city, i): [string, CityHeadlineFigure] => {
      const result = results[i];
      if (result.status === 'fulfilled' && result.value !== null) {
        return [city.slug, { pm25: result.value.pm25, band: result.value.band }];
      }
      return [city.slug, dayFigures.figures.get(city.slug) ?? { pm25: null, band: null }];
    }),
  );
  const isEveryNowRead = results.every((result) => result.status === 'fulfilled');
  return { figures, complete: isEveryNowRead && dayFigures.complete };
}

// The day figure, as the page falls back to it, for the cities with no hourly value.
async function readDayFigures(
  cities: readonly CityDef[],
  date: string,
): Promise<{ figures: Map<string, CityHeadlineFigure>; complete: boolean }> {
  if (cities.length === 0) return { figures: new Map(), complete: true };
  try {
    const { figures, complete } = await cityDayFigures(cities, date);
    return {
      figures: new Map(figures.map(({ slug, pm25, band }) => [slug, { pm25, band: band ?? null }])),
      complete,
    };
  } catch (err) {
    logger.warn({ err }, 'city figures: no day figures');
    return { figures: new Map(), complete: false };
  }
}

/**
 * The cities' figures for one day, as each city's own page gives it: the blend day, or null when
 * the hourly blends do not cover it. `complete` is false when a city's blend day could not be read.
 */
async function cityDayFigures(
  candidates: readonly CityDef[],
  date: string,
): Promise<{ figures: CityNearby[]; complete: boolean }> {
  const hourlyByCity = await Promise.all(
    candidates.map((candidate) => buildHourlyTrendDays(candidate.slug, [date])),
  );
  return {
    figures: candidates.map((candidate, i) => ({
      slug: candidate.slug,
      name: candidate.name,
      pm25: hourlyByCity[i].days.get(date)?.pm25 ?? null,
      band: hourlyByCity[i].days.get(date)?.band ?? null,
    })),
    complete: hourlyByCity.every((hourly) => hourly.complete),
  };
}

// The context is the heaviest part of a page (a peer query over all stations, three wind and three
// CAMS grids, a fire query), and the page does not depend on it: CITY_DRIVERS_DEADLINE_MS after the
// build started, the page goes without.
// A page that lacks something a failure kept from it is kept for a minute, not the hour.
export const DEGRADED_CACHE_TTL_SECONDS = 60;

export interface BuildCityPageOptions {
  driversDeadlineMs?: number;
}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`took longer than ${ms} ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

// What the day's trajectory and fires say, from the station that stands for the city. `complete` is
// false when something could not be read (the context, the CAMS value or the fire data), as opposed
// to there being nothing to say.
async function buildDrivers(
  city: CityDef,
  day: ReturnType<typeof cityDay>,
  date: string,
  now: Date,
  deadlineMs: number,
): Promise<{ drivers: CityDrivers | null; complete: boolean }> {
  const station = pickRepresentativeStation(day.stations, day.pm25);
  if (!station) return { drivers: null, complete: true };

  const [context, cams] = await Promise.allSettled([
    withDeadline(computeScientificContext(station.id, station.lat, station.lng, date), deadlineMs),
    fetchCityCamsAt(city.slug, now),
  ]);
  if (cams.status === 'rejected') {
    logger.warn({ err: cams.reason, slug: city.slug, date }, 'city page: no CAMS value');
  }
  if (context.status === 'rejected') {
    logger.warn({ err: context.reason, slug: city.slug, date }, 'city page: no drivers');
    return { drivers: null, complete: false };
  }
  if (context.value === null) return { drivers: null, complete: true };

  const fireDataMissing = context.value.transport?.fire.dataAvailable === false;
  return {
    drivers: driversFromContext(
      context.value,
      station.id,
      cams.status === 'fulfilled' ? cams.value : null,
    ),
    complete: cams.status === 'fulfilled' && !fireDataMissing,
  };
}

// The hourly value and the measured stations. A failure leaves the page on yesterday's value, as a
// failed drivers read does, with `complete` false so the page is kept for a minute only.
async function buildNow(
  city: CityDef,
  near: StationNearCity[],
  now: Date,
  excludedStationIds: readonly string[],
): Promise<{
  now: CityNow | null;
  measured: CityStationHour[];
  forecast: CityForecast | null;
  complete: boolean;
}> {
  try {
    const [cityNow, measured, forecast] = await Promise.all([
      fetchCityNow(city.slug, now),
      fetchMeasuredStations(near, now),
      fetchCityForecast(city.slug, now),
    ]);
    // the newest blend's left-out stations, so the list never shows one the value left out
    const listed = measured.filter((s) => !excludedStationIds.includes(s.id));
    return { now: cityNow, measured: listed, forecast, complete: true };
  } catch (err) {
    logger.warn({ err, slug: city.slug }, 'city page: no hourly value');
    return { now: null, measured: [], forecast: null, complete: false };
  }
}

// The trend days the hourly blends cover. A failure leaves only the trend on the station days, with
// `complete` false so the page is kept for a minute only.
async function buildHourlyTrendDays(
  slug: string,
  dates: string[],
  partialDate?: string,
): Promise<{ days: Map<string, CityBlendDay>; complete: boolean }> {
  const since = bangkokMidnightIso(dates[0]);
  const until = bangkokMidnightIso(offsetDate(dates[dates.length - 1], 1));
  try {
    const hours = await fetchCityHours(slug, since, until);
    return { days: cityDaysFromHours(hours, { partialDate }), complete: true };
  } catch (err) {
    logger.warn({ err, slug }, 'city page: no hourly trend');
    return { days: new Map(), complete: false };
  }
}

// Requests that arrive together for the same page share one build (per process).
const inFlight = new Map<string, Promise<CityPage>>();

/**
 * The page of one city for the newest complete Bangkok day, or null for a slug that is not in the
 * list. Throws a no_data error when there is no complete day. Cached until the hour changes (at most
 * an hour), or a minute when part of it could not be read.
 */
export async function buildCityPage(
  slug: string,
  { driversDeadlineMs = CITY_DRIVERS_DEADLINE_MS }: BuildCityPageOptions = {},
): Promise<CityPage | null> {
  // the drivers deadline counts from here: the reads before the drivers spend the same budget
  const startedAt = Date.now();
  const city = findCity(slug);
  if (!city) return null;

  const date = await getLatestCompleteDate();
  if (date === null)
    throw new AppError({ code: 'no_data', message: 'No complete day of data yet' });

  const now = new Date();
  const newestBlend = await fetchNewestBlend(slug).catch((err: unknown) => {
    // the key then changes on the hour only, as before the hourly blend existed
    logger.warn({ err, slug }, 'city page: newest blend hour not read');
    return null;
  });
  const cacheKey = cityPageCacheKey(slug, date, { now, newestBlend: newestBlend?.validAt ?? null });
  const running = inFlight.get(cacheKey);
  if (running) return running;

  const build = (async (): Promise<CityPage> => {
    const cached = await cacheGet<CityPage>(cacheKey);
    if (cached) return cached;

    const near = await fetchCityStations(city);
    // the seven calendar days before today, then today so far, whatever the newest complete day:
    // the blends cover each day within the hour after it ends
    const today = bangkokDateString(now);
    const dates = [...lastDays(offsetDate(today, -1), TREND_DAYS), today];
    const means = stationDayMeans(
      await fetchReadings(
        near.map((station) => station.id),
        date,
        date,
      ),
    );
    const day = cityDay(near, means, date);
    // neither needs the other
    const [{ drivers, complete }, nearby, hourly, hourlyTrend, ownDay] = await Promise.all([
      buildDrivers(city, day, date, now, Math.max(0, driversDeadlineMs - (Date.now() - startedAt))),
      cityHeadlineFigures(nearbyCandidates(city), now, date),
      buildNow(city, near, now, newestBlend?.excludedStationIds ?? []),
      buildHourlyTrendDays(city.slug, dates, today),
      // a stalled pipeline, or a date cached across Bangkok midnight, puts the day before the window
      dates.includes(date) ? null : buildHourlyTrendDays(city.slug, [date]),
    ]);
    // the day's figure from the same series as its bar in the trend; never the stations' median
    const blendDay = (ownDay ?? hourlyTrend).days.get(date);
    const pm25 = blendDay?.pm25 ?? null;
    const headline = {
      name: city.name,
      date,
      pm25,
      band: blendDay?.band ?? null,
      // shortcut: always 'blend', so a frontend from before JOO-148 keeps the blend copy; drop it
      // once that frontend is gone
      pm25Source: 'blend' as const,
      stationCount: blendDay?.stationCount ?? 0,
      whoMultiple: whoMultiple(pm25),
      drivers,
      now: hourly.now,
    };

    const page: CityPage = {
      slug: city.slug,
      name: city.name,
      country: city.country,
      lat: city.lat,
      lng: city.lng,
      zoom: city.zoom,
      radiusKm: city.radiusKm,
      date,
      pm25: headline.pm25,
      band: headline.band,
      pm25Source: headline.pm25Source,
      stationCount: headline.stationCount,
      stations: day.stations,
      trend: blendTrend(dates, hourlyTrend.days, today),
      drivers,
      summary: citySummary(headline),
      nearby: nearbyCandidates(city).map(({ slug, name }) => ({
        slug,
        name,
        ...(nearby.figures.get(slug) ?? { pm25: null, band: null }),
      })),
      whoMultiple: headline.whoMultiple,
      now: hourly.now,
      measured: hourly.measured,
      forecast: hourly.forecast,
    };
    // awaited: the hourly job's warm-up (refreshCityPages.ts) relies on the page being cached once
    // this answers; cacheSet never throws
    await cacheSet(cacheKey, page, {
      ex:
        complete &&
        hourly.complete &&
        hourlyTrend.complete &&
        (ownDay?.complete ?? true) &&
        nearby.complete
          ? CITY_CACHE_TTL_SECONDS
          : DEGRADED_CACHE_TTL_SECONDS,
    });
    return page;
  })().finally(() => inFlight.delete(cacheKey));
  inFlight.set(cacheKey, build);
  return build;
}
