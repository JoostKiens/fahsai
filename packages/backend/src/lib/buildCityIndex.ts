import type { CityIndex, CityIndexItem } from '@thailand-aq/types';
import { cacheGet, cacheSet } from '../cache/safe.js';
import { CITIES } from '../data/cities.js';
import {
  CITY_CACHE_TTL_SECONDS,
  DEGRADED_CACHE_TTL_SECONDS,
  cityHeadlineFigures,
} from './buildCityPage.js';
import { fetchNewestBlendHour } from './fetchCityNow.js';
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
  const { figures, complete } = await cityHeadlineFigures(CITIES, now, date);
  const data = CITIES.map(({ slug, name, country }): CityIndexItem => ({
    slug,
    name,
    country,
    ...(figures.get(slug) ?? { pm25: null, band: null }),
  }));
  return { data, complete };
}
