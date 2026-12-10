import type { CityNow, CityPage, CitySentence, CityStationDay } from '@thailand-aq/types';
import {
  CITY_PAGE_FETCH_TIMEOUT_MS,
  CITY_SENTENCE_KEYS,
  MS_PER_DAY,
  WHO_PM25_24H_UGM3,
} from '@thailand-aq/consts';
import type { i18n } from 'i18next';
import { SITE } from '@/lib/site';
import { fetchApi, type FetchOptions } from '@/lib/serverFetch';
import type { PmBarDay } from '@/components/InfoPanel/PmBarChart';
import { compassToDeg } from '@/components/InfoPanel/utils.ambient';
import { PCD_BANDS, pm25ToPcdBand } from '@/utils/pcdBands';
import { dateLocale } from '@/utils/locale';

export type CityPageResult =
  { status: 'ok'; page: CityPage } | { status: 'not-found' } | { status: 'unavailable' };

/**
 * The data for a city page. Called while Astro renders, so it never throws: an unknown city is
 * `not-found` (the page answers 404) and anything else that goes wrong is `unavailable` (503).
 */
export async function fetchCityPage(
  slug: string,
  options: FetchOptions = {},
): Promise<CityPageResult> {
  // longer than the other pages' wait: a cold build of a city page can take most of the drivers deadline
  const answer = await fetchApi(`/cities/${encodeURIComponent(slug)}`, {
    timeoutMs: CITY_PAGE_FETCH_TIMEOUT_MS,
    ...options,
  });
  if (answer?.status === 404) return { status: 'not-found' };
  if (!answer?.ok) return { status: 'unavailable' };
  if (!isCityPage(answer.body)) {
    console.warn('[cityPage] the API sent something that is not a city page');
    return { status: 'unavailable' };
  }
  // shortcut: an API from before radiusKm or now/measured (deployed on its own, after this) gets
  // the defaults; drop them once that API is gone.
  const { radiusKm, now, measured, forecast } = answer.body;
  return {
    status: 'ok',
    page: {
      ...answer.body,
      radiusKm: radiusKm ?? 20,
      now: now ?? null,
      measured: measured ?? [],
      forecast: forecast ?? null,
    },
  };
}

// Everything the page reads, so a partial or changed answer is `unavailable` and not a crash
function isCityPage(body: unknown): body is CityPage {
  if (typeof body !== 'object' || body === null) return false;
  const page = body as Record<string, unknown>;
  const isNumberOrNull = (value: unknown) => value === null || typeof value === 'number';
  return (
    typeof page.slug === 'string' &&
    typeof page.name === 'string' &&
    typeof page.date === 'string' &&
    typeof page.lat === 'number' &&
    typeof page.lng === 'number' &&
    typeof page.zoom === 'number' &&
    (page.radiusKm === undefined || typeof page.radiusKm === 'number') &&
    typeof page.stationCount === 'number' &&
    isNumberOrNull(page.pm25) &&
    isNumberOrNull(page.whoMultiple) &&
    Array.isArray(page.stations) &&
    Array.isArray(page.trend) &&
    Array.isArray(page.summary) &&
    Array.isArray(page.nearby) &&
    (page.drivers === null || (typeof page.drivers === 'object' && page.drivers !== undefined)) &&
    (page.now === undefined || page.now === null || isCityNow(page.now)) &&
    (page.measured === undefined || Array.isArray(page.measured)) &&
    (page.forecast === undefined || page.forecast === null || isCityForecast(page.forecast))
  );
}

function isCityForecast(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const forecast = value as Record<string, unknown>;
  return (
    typeof forecast.issuedAt === 'string' &&
    typeof forecast.factor === 'number' &&
    Array.isArray(forecast.days) &&
    forecast.days.every(
      (day: unknown) =>
        typeof day === 'object' &&
        day !== null &&
        typeof (day as Record<string, unknown>).date === 'string' &&
        typeof (day as Record<string, unknown>).pm25 === 'number' &&
        typeof (day as Record<string, unknown>).band === 'number' &&
        typeof (day as Record<string, unknown>).hours === 'number',
    )
  );
}

function isCityNow(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const now = value as Record<string, unknown>;
  return (
    typeof now.pm25 === 'number' &&
    typeof now.band === 'number' &&
    typeof now.latest === 'object' &&
    now.latest !== null &&
    typeof (now.latest as Record<string, unknown>).validAt === 'string'
  );
}

/** A link to the map on this city, on the day the page is about. */
export function cityMapLink({ lat, lng, zoom, date }: CityPage): string {
  return `/?lat=${lat}&lng=${lng}&zoom=${zoom}&date=${date}`;
}

export const CITIES_URL = `${SITE}/city`;

export function cityUrl(slug: string): string {
  return `${SITE}/city/${slug}`;
}

/**
 * The head tags of a city page. With an hourly value they give that, the page's headline. Without
 * it, no "today": the figure is the newest complete day, which for part of every day is yesterday,
 * so the title and description say which day it is.
 */
export function cityMeta(page: CityPage, t: i18n['t']) {
  const { name, pm25, date, now } = page;
  if (now !== null) {
    const nowPm25 = Math.round(now.pm25);
    return {
      title: t('city.metaTitleNow', { name, pm25: nowPm25 }),
      description: t('city.metaDescriptionNow', { name, pm25: nowPm25 }),
      canonical: cityUrl(page.slug),
    };
  }
  return {
    title:
      pm25 === null
        ? t('city.metaTitleNoData', { name })
        : t('city.metaTitle', { name, pm25: Math.round(pm25), date }),
    description:
      pm25 === null
        ? t('city.metaDescriptionNoData', { name, date })
        : t('city.metaDescriptionBlend', { name, pm25: Math.round(pm25), date }),
    canonical: cityUrl(page.slug),
  };
}

/** The trail above the page: what is shown at the top of it, and what the structured data lists. */
export function cityBreadcrumbs(page: CityPage, t: i18n['t']): { name: string; url: string }[] {
  return [
    { name: 'Fahsai', url: `${SITE}/` },
    { name: t('city.cities'), url: CITIES_URL },
    { name: page.name, url: cityUrl(page.slug) },
  ];
}

/** Structured data for a city page: a breadcrumb, and the page with the place it is about. */
export function cityJsonLd(page: CityPage, title: string, t: i18n['t']): object[] {
  const url = cityUrl(page.slug);
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: cityBreadcrumbs(page, t).map(({ name, url: item }, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name,
        item,
      })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      url,
      name: title,
      // when the data the headline shows is from (the page itself is rebuilt hourly)
      dateModified: page.now?.latest.validAt ?? page.date,
      about: {
        '@type': 'Place',
        name: page.name,
        geo: { '@type': 'GeoCoordinates', latitude: page.lat, longitude: page.lng },
      },
    },
  ];
}

/** A day written out, for example 4 Nov 2026. */
export function formatDay(isoDate: string, lang = 'en'): string {
  return new Date(`${isoDate}T00:00:00Z`).toLocaleDateString(dateLocale(lang), {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

const EARTH_RADIUS_KM = 6371;

function distanceKm(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (to.lat - from.lat) * rad;
  const dLng = (to.lng - from.lng) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(from.lat * rad) * Math.cos(to.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

// OpenAQ has a station called ' ': no letter or digit says nothing to a reader
function isReadableName(name: string): boolean {
  return /[\p{L}\p{N}]/u.test(name);
}

/** A day as a <time> element: written out for people, ISO for machines. */
export function timeHtml(isoDate: string): string {
  return `<time datetime="${escapeHtml(isoDate)}">${escapeHtml(formatDay(isoDate))}</time>`;
}

/**
 * A past day as the page says it: "yesterday (5 Dec)" when it is yesterday in Bangkok, otherwise
 * "on 5 Dec", with the day in a <time> element. The date stays next to "yesterday": ISR serves a
 * page for up to an hour, so a page built before midnight still names the right day.
 */
export function dayLabelHtml(isoDate: string, t: i18n['t'], now = new Date()): string {
  const today = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - MS_PER_DAY)
    .toISOString()
    .slice(0, 10);
  const key = isoDate === yesterday ? 'city.dayYesterday' : 'city.dayOn';
  return t(key, { date: timeHtml(isoDate) });
}

export interface ListedStation {
  id: string;
  name: string;
  pm25: number;
  /** From the city centre, to one decimal */
  distanceKm: number;
}

/**
 * The stations behind the city's figure, highest first. A station whose name has no letter or digit
 * (OpenAQ has one called ' ') says nothing to a reader, so it is left out of the list; its readings
 * still count in the figure.
 */
export function listedStations(page: CityPage): ListedStation[] {
  return page.stations
    .filter((s): s is CityStationDay & { pm25: number } => s.pm25 !== null)
    .filter((s) => isReadableName(s.name))
    .map((s) => ({
      id: s.id,
      name: s.name,
      pm25: s.pm25,
      distanceKm: Math.round(distanceKm(page, s) * 10) / 10,
    }))
    .sort((a, b) => b.pm25 - a.pm25);
}

/**
 * The stations' latest measured hourly values, for the measured section; as listedStations. The
 * position comes from the day's station list, which holds every footprint station.
 */
export function listedMeasured(page: CityPage): ListedStation[] {
  const positions = new Map(page.stations.map((s) => [s.id, s]));
  return page.measured
    .filter((s) => isReadableName(s.name))
    .flatMap((s) => {
      const position = positions.get(s.id);
      if (position === undefined) return [];
      const km = Math.round(distanceKm(page, position) * 10) / 10;
      return [{ id: s.id, name: s.name, pm25: s.pm25, distanceKm: km }];
    })
    .sort((a, b) => b.pm25 - a.pm25);
}

/** The headline value divided by the WHO 24-hour guideline, to one decimal, as the API does. */
export function nowWhoMultiple(now: CityNow): number {
  return Math.round((now.pm25 / WHO_PM25_24H_UGM3) * 10) / 10;
}

type Sentence = { key: string; params: Record<string, number> };

/**
 * "How we got this number": the latest hour's inputs, as i18n keys with their values. The shares
 * are whole percentages that add up to 100.
 */
export function howWeGotIt(latest: CityNow['latest']): Sentence[] {
  const excluded = latest.excludedStationIds?.length ?? 0;
  return [
    inputsSentence(latest),
    ...(excluded > 0 ? [{ key: 'city.how.excluded', params: { count: excluded } }] : []),
    { key: 'city.how.mean', params: {} },
  ];
}

function inputsSentence({ stationCount, stationWeight, camsPm25 }: CityNow['latest']): Sentence {
  if (camsPm25 === null) return { key: 'city.how.stationsOnly', params: { count: stationCount } };
  const cams = Math.round(camsPm25);
  if (stationCount === 0) return { key: 'city.how.camsOnly', params: { cams } };
  const stationShare = Math.round(stationWeight * 100);
  return {
    key: 'city.how.blend',
    params: { count: stationCount, stationShare, camsShare: 100 - stationShare, cams },
  };
}

/** The time of day in Thailand, for example "13:00 ICT". */
export function formatHour(iso: string, lang = 'en'): string {
  const time = new Date(iso).toLocaleTimeString(dateLocale(lang), {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Bangkok',
  });
  return `${time} ICT`;
}

/** A day of the chart and its table: the past week, today so far, then the forecast days. */
export type TrendRow = {
  date: string;
  variant: 'past' | 'today' | 'forecast';
  pm25: number | null;
  stationCount: number;
  band?: number;
  hours?: number;
  stationWeight?: number;
  until?: string;
};

export function trendRows({ trend, forecast }: Pick<CityPage, 'trend' | 'forecast'>): TrendRow[] {
  const forecastRows = (forecast?.days ?? []).map(({ date, pm25, band, hours }): TrendRow => ({
    date,
    variant: 'forecast',
    pm25,
    stationCount: 0,
    band,
    hours,
  }));
  const forecastOn = new Map(forecastRows.map((row) => [row.date, row]));
  const days = trend.map(({ kind, ...day }): TrendRow => {
    // until today has a figure so far, it shows the forecast for the hours left
    const todayForecast =
      kind === 'today' && day.pm25 === null ? forecastOn.get(day.date) : undefined;
    return todayForecast ?? { ...day, variant: kind === 'today' ? 'today' : 'past' };
  });
  const lastDate = trend.at(-1)?.date ?? '';
  // an API from before today was in the trend sends today as a forecast day only
  return [...days, ...forecastRows.filter(({ date }) => date > lastDate)];
}

/** The rows as the bar chart takes them: a day without a figure has no bar, not a bar of 0. */
export function trendDays(page: Pick<CityPage, 'trend' | 'forecast'>): PmBarDay[] {
  return trendRows(page).map(({ date, pm25, variant, band, hours, until }) => ({
    date,
    pm25: pm25 ?? 0,
    // the chart only asks whether a day has a figure
    readingCount: pm25 === null ? 0 : 1,
    ...(variant === 'past' ? {} : { variant, hours }),
    // the end of the day's own latest hour, so the tooltip's time and the bar cover the same hours
    ...(variant === 'today' && until !== undefined ? { asOf: until } : {}),
    ...(band === undefined ? {} : { band }),
  }));
}

// only the keys this frontend has words for: anything else (markup, or a key from an API version
// before or after this one) is not put in the page
const SENTENCE_KEYS: ReadonlySet<string> = new Set(CITY_SENTENCE_KEYS);

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export type KeyTile =
  | { kind: 'fires'; count: number }
  | { kind: 'wind'; from: string; speedKmh: number; deg: number | null };

/** The figures under the headline, one tile each; a figure that is not known has no tile. */
export function keyTiles(page: CityPage): KeyTile[] {
  const { drivers } = page;
  if (!drivers) return [];
  const tiles: KeyTile[] = [];
  if (drivers.upwindFireCount !== null)
    tiles.push({ kind: 'fires', count: drivers.upwindFireCount });
  if (drivers.windFrom !== null && drivers.windSpeedKmh !== null) {
    tiles.push({
      kind: 'wind',
      from: drivers.windFrom,
      speedKmh: Math.round(drivers.windSpeedKmh),
      deg: compassToDeg(drivers.windFrom),
    });
  }
  return tiles;
}

/**
 * The page's summary sentences as HTML, for `set:html`: a dated sentence gets its day as a <time>
 * element (`date`) and as "yesterday (5 Dec)" or "on 5 Dec" (`day`), and the level sentence gets
 * the PCD category: the band the API sent, else the band of the figure. Every value the API sent
 * is escaped.
 */
export function summaryHtml(page: CityPage, t: i18n['t'], now = new Date()): string[] {
  return page.summary.flatMap(({ key, params }: CitySentence) => {
    if (!SENTENCE_KEYS.has(key)) return [];

    const values: Record<string, string | number> = {};
    for (const [name, value] of Object.entries(params)) {
      values[name] = typeof value === 'string' ? escapeHtml(value) : value;
    }
    // an API from before the sentences carried their day: they are about the page's day
    const date = typeof params.date === 'string' ? params.date : page.date;
    values.date = timeHtml(date);
    values.day = dayLabelHtml(date, t, now);
    const isLevel = key === 'city.summary.levelNow' || key === 'city.summary.levelBlend';
    if (isLevel && typeof params.pm25 === 'number') {
      // the API's band can be raised above the figure's own (the safety rule), as the hero shows it
      const band =
        (typeof params.band === 'number' ? PCD_BANDS[params.band] : undefined) ??
        pm25ToPcdBand(params.pm25);
      values.category = t(band.key as never);
      values.pm25 = Math.round(params.pm25); // shown whole, banded from the decimal
    }
    return [t(key as never, values)];
  });
}
