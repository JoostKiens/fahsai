import { pcdBandIndex } from '@thailand-aq/consts';
import type { CityIndex, CityIndexItem } from '@thailand-aq/types';
import { cacheGet, cacheSet } from '../cache/safe.js';
import { CITIES, type CityDef } from '../data/cities.js';
import {
  CITY_CACHE_TTL_SECONDS,
  DEGRADED_CACHE_TTL_SECONDS,
  cityDayFigures,
} from './buildCityPage.js';
import { fetchCityNow, fetchNewestBlendHour } from './fetchCityNow.js';
import { getLatestCompleteDate } from './latestDate.js';
import { logger } from './logger.js';

/**
 * The Redis key of the city list. As cityPageCacheKey: the newest blend hour is in it because a
 * blend lands at about :50, so the warm-up after it builds a new key, not the old list.
 */
export function cityIndexCacheKey({
  date,
  now,
  newestBlend,
}: {
  date: string | null;
  now: Date;
  newestBlend: string | null;
}): string {
  const blendHour =
    newestBlend === null ? 'none' : new Date(newestBlend).toISOString().slice(0, 13);
  return `cities:v1:${date ?? 'none'}:${now.toISOString().slice(0, 13)}:b${blendHour}`;
}

// Requests that arrive together share one build (per process).
const inFlight = new Map<string, Promise<CityIndex>>();

/**
 * Every city with the figure its page headlines: the hourly value (`now`) when there is one,
 * otherwise the day figure. A city whose figure fails to read has none, and `complete` is false;
 * such a list is cached for a minute, a complete one until the hour or the blend changes.
 */
export async function buildCityIndex(): Promise<CityIndex> {
  const now = new Date();
  const [date, newestBlend] = await Promise.all([
    getLatestCompleteDate().catch((err: unknown) => {
      logger.warn({ err }, 'city list: latest complete date not read');
      return undefined;
    }),
    fetchNewestBlendHour().catch((err: unknown) => {
      // the key then changes on the hour only
      logger.warn({ err }, 'city list: newest blend hour not read');
      return null;
    }),
  ]);
  const cacheKey = cityIndexCacheKey({ date: date ?? null, now, newestBlend });
  const running = inFlight.get(cacheKey);
  if (running) return running;

  const build = (async (): Promise<CityIndex> => {
    const cached = await cacheGet<CityIndex>(cacheKey);
    if (cached) return cached;
    const index = await readCityIndex(now, date);
    await cacheSet(cacheKey, index, {
      ex: index.complete ? CITY_CACHE_TTL_SECONDS : DEGRADED_CACHE_TTL_SECONDS,
    });
    return index;
  })().finally(() => inFlight.delete(cacheKey));
  inFlight.set(cacheKey, build);
  return build;
}

/** `date` undefined: the latest complete date could not be read. */
async function readCityIndex(now: Date, date: string | null | undefined): Promise<CityIndex> {
  // no complete day (or not known): every city page answers no_data, so no city has a figure and
  // the list is not held
  if (typeof date !== 'string') {
    const data = CITIES.map(({ slug, name, country }) => ({
      slug,
      name,
      country,
      pm25: null,
      band: null,
    }));
    return { data, complete: false };
  }
  // shortcut: a page whose measured stations or forecast fail to read drops its hourly value and
  // shows the day figure for a minute; the list keeps the hourly value
  const results = await Promise.allSettled(CITIES.map((city) => fetchCityNow(city.slug, now)));
  results.forEach((result, i) => {
    if (result.status === 'rejected') {
      logger.warn({ err: result.reason, slug: CITIES[i].slug }, 'city list: no hourly value');
    }
  });
  // as the page: no hourly value, or one that failed to read, falls back to the day figure
  const withoutNow = CITIES.filter((_, i) => {
    const result = results[i];
    return result.status === 'rejected' || result.value === null;
  });
  const dayFigures = await readDayFigures(withoutNow, date);

  const data = CITIES.map((city, i): CityIndexItem => {
    const result = results[i];
    const { slug, name, country } = city;
    if (result.status === 'fulfilled' && result.value !== null) {
      return { slug, name, country, pm25: result.value.pm25, band: result.value.band };
    }
    const pm25 = dayFigures.figures.get(slug) ?? null;
    return { slug, name, country, pm25, band: pm25 === null ? null : pcdBandIndex(pm25) };
  });
  const isEveryNowRead = results.every((result) => result.status === 'fulfilled');
  return { data, complete: isEveryNowRead && dayFigures.complete };
}

// The day figure, as the page falls back to it, for the cities with no hourly value.
async function readDayFigures(
  cities: CityDef[],
  date: string,
): Promise<{ figures: Map<string, number | null>; complete: boolean }> {
  if (cities.length === 0) return { figures: new Map(), complete: true };
  try {
    const { figures, complete } = await cityDayFigures(cities, date);
    return { figures: new Map(figures.map((city) => [city.slug, city.pm25])), complete };
  } catch (err) {
    logger.warn({ err }, 'city list: no day figures');
    return { figures: new Map(), complete: false };
  }
}
