import type { CityIndexItem } from '@thailand-aq/types';
import { CITIES_URL } from '@/lib/cityPage';
import { fetchApi, type FetchOptions } from '@/lib/serverFetch';
import { SITE } from '@/lib/site';
import type { i18n } from 'i18next';

/**
 * The cities with the figure each page headlines, for the list of cities, from one request; null
 * when the list cannot be read. `complete` is false when the API could not read a city's figure, so
 * the caller can keep the answer out of the cache. A city with no reading yet is still complete.
 */
export async function fetchCityIndex(options: FetchOptions = {}): Promise<{
  cities: CityIndexItem[];
  complete: boolean;
} | null> {
  const answer = await fetchApi('/cities', options);
  const body = answer?.ok ? (answer.body as { data?: unknown; complete?: unknown } | null) : null;
  const data = body?.data;
  if (!Array.isArray(data) || !data.every(isCityListItem)) return null;
  const cities = data.map(({ slug, name, country, pm25, band }) => ({
    slug,
    name,
    country,
    pm25: typeof pm25 === 'number' ? pm25 : null,
    band: typeof band === 'number' ? band : null,
  }));
  // an API from before the figures (a deploy in progress) sends none: shown, but not held
  const hasFigures = data.every((item) => isNumberOrNull(item.pm25) && isNumberOrNull(item.band));
  return { cities, complete: hasFigures && body?.complete === true };
}

function isNumberOrNull(value: unknown): value is number | null {
  return value === null || typeof value === 'number';
}

function isCityListItem(
  value: unknown,
): value is { slug: string; name: string; country: string; pm25?: unknown; band?: unknown } {
  const item = value as Partial<Record<keyof CityIndexItem, unknown>> | null;
  return (
    typeof item?.slug === 'string' &&
    typeof item.name === 'string' &&
    typeof item.country === 'string'
  );
}

/** Structured data for the list of cities: the trail from Fahsai. */
export function cityIndexJsonLd(t: i18n['t']): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Fahsai', item: `${SITE}/` },
        { '@type': 'ListItem', position: 2, name: t('city.cities'), item: CITIES_URL },
      ],
    },
  ];
}
