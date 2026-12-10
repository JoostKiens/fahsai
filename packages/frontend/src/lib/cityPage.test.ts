// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import type { CityPage } from '@thailand-aq/types';
import { CITY_DRIVERS_DEADLINE_MS, CITY_PAGE_FETCH_TIMEOUT_MS } from '@thailand-aq/consts';
import {
  cityJsonLd,
  cityBreadcrumbs,
  cityMapLink,
  keyTiles,
  timeHtml,
  cityMeta,
  dayLabelHtml,
  fetchCityPage,
  formatDay,
  formatHour,
  listedMeasured,
  listedStations,
  howWeGotIt,
  nowWhoMultiple,
  summaryHtml,
  trendDays,
} from './cityPage';
import { createI18n } from '@/i18n-instance';

const PAGE: CityPage = {
  slug: 'chiang-mai',
  name: 'Chiang Mai',
  country: 'TH',
  lat: 18.7883,
  lng: 98.9853,
  zoom: 10,
  radiusKm: 20,
  date: '2026-11-03',
  pm25: 11,
  stationCount: 17,
  stations: [],
  trend: [],
  drivers: null,
  summary: [],
  nearby: [],
  whoMultiple: 0.7,
  now: null,
  measured: [],
  forecast: null,
};
const NO_DATA: CityPage = { ...PAGE, pm25: null, whoMultiple: null, stationCount: 0 };

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

function respond(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));
}

describe('fetchCityPage', () => {
  it('returns the page the API answers with', async () => {
    const fetchFn = respond(PAGE);

    const result = await fetchCityPage('chiang-mai', { fetchFn });

    expect(result).toEqual({ status: 'ok', page: PAGE });
    expect(urlOf(fetchFn.mock.calls[0][0])).toMatch(/\/cities\/chiang-mai$/);
  });

  it('takes 20 km for a page from an API that does not send the radius yet', async () => {
    // the JSON answer leaves out a field that is undefined
    const fetchFn = respond({ ...PAGE, radiusKm: undefined });

    expect(await fetchCityPage('chiang-mai', { fetchFn })).toEqual({
      status: 'ok',
      page: { ...PAGE, radiusKm: 20 },
    });
  });

  it('takes no hourly value for a page from an API that does not send it yet', async () => {
    const fetchFn = respond({ ...PAGE, now: undefined, measured: undefined });

    expect(await fetchCityPage('chiang-mai', { fetchFn })).toEqual({ status: 'ok', page: PAGE });
  });

  it('is unavailable when the hourly value has the wrong shape', async () => {
    const fetchFn = respond({ ...PAGE, now: { pm25: 'high' } });

    expect(await fetchCityPage('chiang-mai', { fetchFn })).toEqual({ status: 'unavailable' });
  });

  it('waits for the API longer than the backend waits for the drivers', async () => {
    // the drivers deadline plus the rest of a cold build; at or under it, a cold build shows the
    // "not available right now" page instead of the data
    expect(CITY_PAGE_FETCH_TIMEOUT_MS).toBeGreaterThanOrEqual(CITY_DRIVERS_DEADLINE_MS + 1000);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await fetchCityPage('chiang-mai', { fetchFn: respond(PAGE) });

      expect(timeout).toHaveBeenCalledWith(CITY_PAGE_FETCH_TIMEOUT_MS);
    } finally {
      timeout.mockRestore();
    }
  });

  it('escapes the slug, so a crafted path cannot reach another API route', async () => {
    const fetchFn = respond(PAGE);

    await fetchCityPage('../fires?x=1', { fetchFn });

    expect(urlOf(fetchFn.mock.calls[0][0])).toMatch(/\/cities\/\.\.%2Ffires%3Fx%3D1$/);
  });

  it('says not-found for an unknown city', async () => {
    expect(await fetchCityPage('atlantis', { fetchFn: respond({}, 404) })).toEqual({
      status: 'not-found',
    });
  });

  it.each([
    ['a server error', respond({}, 500)],
    ['a network failure', vi.fn<typeof fetch>(() => Promise.reject(new Error('down')))],
    ['a body that is not a city page', respond({ hello: 'world' })],
    ['a city page missing a field the page reads', respond({ ...PAGE, nearby: undefined })],
    ['a city page whose summary is not a list', respond({ ...PAGE, summary: 'x' })],
  ])('says unavailable, and does not throw, on %s', async (_name, fetchFn) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(await fetchCityPage('chiang-mai', { fetchFn })).toEqual({ status: 'unavailable' });
  });
});

describe('cityMapLink', () => {
  it('opens the map on the city and the page’s day', () => {
    expect(cityMapLink(PAGE)).toBe('/?lat=18.7883&lng=98.9853&zoom=10&date=2026-11-03');
  });
});

describe('cityMeta', () => {
  const { t } = createI18n('en');

  it('puts the city, the figure and the day in the title and description', () => {
    const meta = cityMeta(PAGE, t);

    expect(meta.title).toContain('Chiang Mai');
    expect(meta.title).toContain('11');
    expect(meta.description).toContain('2026-11-03');
    expect(meta.canonical).toBe('https://fahsai.fyi/city/chiang-mai');
  });

  it('names the hourly estimates, not a station median', () => {
    const meta = cityMeta(PAGE, t);

    expect(meta.description).toContain(
      'hourly estimates that combine ground stations with the CAMS model',
    );
    expect(meta.description).not.toContain('median');
  });

  it('does not say "today": the data is for the newest complete day, which can be yesterday', () => {
    const meta = cityMeta(PAGE, t);

    expect(`${meta.title} ${meta.description}`).not.toMatch(/today/i);
  });

  it('keeps a city with no reading in the index: that is a passing state, not a thin page', () => {
    const meta = cityMeta(NO_DATA, t);

    expect(meta).not.toHaveProperty('noindex');
    expect(meta.title).not.toContain('null');
  });
});

describe('cityJsonLd', () => {
  it('describes the breadcrumb, and the page with its place and the day it was updated', () => {
    const [crumbs, webPage] = cityJsonLd(PAGE, 'T', createI18n('en').t);

    expect(crumbs).toMatchObject({
      '@type': 'BreadcrumbList',
      itemListElement: [
        { position: 1, name: 'Fahsai', item: 'https://fahsai.fyi/' },
        { position: 2, name: 'Cities', item: 'https://fahsai.fyi/city' },
        { position: 3, name: 'Chiang Mai', item: 'https://fahsai.fyi/city/chiang-mai' },
      ],
    });
    expect(webPage).toMatchObject({
      '@type': 'WebPage',
      url: 'https://fahsai.fyi/city/chiang-mai',
      dateModified: '2026-11-03',
      about: {
        '@type': 'Place',
        name: 'Chiang Mai',
        geo: { latitude: 18.7883, longitude: 98.9853 },
      },
    });
  });

  it('has no Dataset: that is for the methodology page', () => {
    expect(JSON.stringify(cityJsonLd(PAGE, 'T', createI18n('en').t))).not.toContain('Dataset');
  });
});

describe('formatDay', () => {
  it('writes the day out in full', () => {
    expect(formatDay('2026-11-04')).toBe('4 Nov 2026');
  });
});

function station(id: string, name: string, pm25: number | null, lat = PAGE.lat, lng = PAGE.lng) {
  return { id, name, lat, lng, pm25, readingCount: pm25 === null ? 0 : 1 };
}

describe('listedStations', () => {
  it('keeps only stations that reported, highest first', () => {
    const page = {
      ...PAGE,
      stations: [station('a', 'A', 10), station('b', 'B', null), station('c', 'C', 30)],
    };

    expect(listedStations(page).map((s) => s.id)).toEqual(['c', 'a']);
  });

  it.each(['', '   ', "' '"])('drops a station whose name has no letter or digit (%j)', (name) => {
    const page = { ...PAGE, stations: [station('a', name, 10), station('b', 'Real', 12)] };

    expect(listedStations(page).map((s) => s.id)).toEqual(['b']);
  });

  it('keeps Thai names', () => {
    const page = { ...PAGE, stations: [station('a', 'สันโป่ง', 10)] };

    expect(listedStations(page)).toHaveLength(1);
  });

  it('gives the distance from the city centre in km, to one decimal, so same-named stations differ', () => {
    // 0.1° of latitude is 11.1 km, 0.2° is 22.2 km
    const page = {
      ...PAGE,
      stations: [
        station('a', 'สันโป่ง', 10, PAGE.lat + 0.1),
        station('b', 'สันโป่ง', 9, PAGE.lat + 0.2),
      ],
    };

    expect(listedStations(page).map((s) => s.distanceKm)).toEqual([11.1, 22.2]);
  });
});

describe('summaryHtml', () => {
  const t = ((key: string, params: Record<string, string | number> = {}) =>
    `${key}|${Object.entries(params)
      .map(([k, v]) => `${k}=${v}`)
      .join(',')}`) as never;
  const sentence = (key: string, params = {}) => ({ key, params });

  it('puts the day in a <time> element, and the PCD band next to the figure', () => {
    const page = {
      ...PAGE,
      summary: [sentence('city.summary.levelBlend', { date: '2026-11-03', pm25: 11 })],
    };

    const [html] = summaryHtml(page, t);

    expect(html).toContain('date=<time datetime="2026-11-03">3 Nov 2026</time>');
    expect(html).toContain('category=pcd.excellent');
  });

  it('gives a dated sentence its day as "yesterday" or "on", from the Bangkok date', () => {
    const page = { ...PAGE, summary: [sentence('city.summary.wind', { date: '2026-11-03' })] };
    // 4 Nov, 01:00 in Bangkok
    const [html] = summaryHtml(page, t, new Date('2026-11-03T18:00:00Z'));

    expect(html).toContain('day=city.dayYesterday|date=<time');
  });

  it('takes the band the API sent, which the safety rule can raise above the figure’s own', () => {
    const page = {
      ...PAGE,
      summary: [sentence('city.summary.levelNow', { pm25: 20, band: 3 })],
    };

    expect(summaryHtml(page, t)[0]).toContain('category=pcd.unhealthy');
  });

  it('shows the figure whole but bands it from the decimal', () => {
    const page = {
      ...PAGE,
      summary: [sentence('city.summary.levelBlend', { date: '2026-11-03', pm25: 25.4 })],
    };

    const [html] = summaryHtml(page, t);

    expect(html).toContain('pm25=25,'); // shown as 25
    expect(html).toContain('category=pcd.moderate'); // PCD: 25.1 and up is Moderate
  });

  it('escapes what the API sends, so a name cannot add markup', () => {
    const page = {
      ...PAGE,
      summary: [sentence('city.summary.wind', { from: '<img src=x>', speed: 5 })],
    };

    expect(summaryHtml(page, t)[0]).toContain('from=&lt;img src=x&gt;');
  });

  it('drops a sentence whose key is not plain words, so a key cannot add markup', () => {
    const page = { ...PAGE, summary: [sentence('<b>x</b>')] };

    expect(summaryHtml(page, t)).toEqual([]);
  });

  it('drops a sentence it has no words for, as from another API version', () => {
    const page = { ...PAGE, summary: [sentence('city.summary.level', { pm25: 11 })] };

    expect(summaryHtml(page, t)).toEqual([]);
  });

  it('gives a sentence without a date the page’s day, as from an API before JOO-148', () => {
    const page = { ...PAGE, summary: [sentence('city.summary.fires', { count: 3 })] };
    // 4 Nov in Bangkok; the page's day is 3 Nov
    const [html] = summaryHtml(page, t, new Date('2026-11-03T18:00:00Z'));

    expect(html).toContain('day=city.dayYesterday|date=<time');
  });
});

describe('trendDays', () => {
  it('keeps a day without a figure as a day without a bar', () => {
    const page = {
      ...PAGE,
      trend: [
        { date: '2026-11-02', pm25: null, stationCount: 0 },
        { date: '2026-11-03', pm25: 11, stationCount: 17 },
      ],
    };

    expect(trendDays(page)).toEqual([
      { date: '2026-11-02', pm25: 0, readingCount: 0 },
      { date: '2026-11-03', pm25: 11, readingCount: 1 },
    ]);
  });

  const FORECAST = {
    issuedAt: '2026-11-04T05:00:00Z',
    factor: 1,
    days: [
      { date: '2026-11-04', pm25: 35, band: 2, hours: 12 },
      { date: '2026-11-05', pm25: 40, band: 3, hours: 24 },
    ],
  };

  it('marks today as so far, with its hours, its own latest hour and the raised band', () => {
    const page = {
      ...PAGE,
      trend: [
        {
          date: '2026-11-04',
          kind: 'today' as const,
          pm25: 30,
          stationCount: 5,
          hours: 12,
          band: 2,
          until: '2026-11-04T05:00:00Z',
        },
      ],
    };

    expect(trendDays(page)).toEqual([
      {
        date: '2026-11-04',
        pm25: 30,
        readingCount: 1,
        variant: 'today',
        hours: 12,
        asOf: '2026-11-04T05:00:00Z',
        band: 2,
      },
    ]);
  });

  it('follows today with the forecast days after it', () => {
    const page = {
      ...PAGE,
      trend: [{ date: '2026-11-04', kind: 'today' as const, pm25: 30, stationCount: 5 }],
      forecast: FORECAST,
    };

    expect(trendDays(page).slice(1)).toEqual([
      { date: '2026-11-05', pm25: 40, readingCount: 1, variant: 'forecast', hours: 24, band: 3 },
    ]);
  });

  it('shows the forecast for the rest of today until today has a figure so far', () => {
    const page = {
      ...PAGE,
      trend: [{ date: '2026-11-04', kind: 'today' as const, pm25: null, stationCount: 0 }],
      forecast: FORECAST,
    };

    expect(trendDays(page)[0]).toEqual({
      date: '2026-11-04',
      pm25: 35,
      readingCount: 1,
      variant: 'forecast',
      hours: 12,
      band: 2,
    });
  });

  it('leaves out a forecast day the trend already has', () => {
    const page = {
      ...PAGE,
      trend: [{ date: '2026-11-04', pm25: 30, stationCount: 5 }],
      forecast: {
        issuedAt: '2026-11-04T05:00:00Z',
        factor: 1,
        days: [
          { date: '2026-11-04', pm25: 35, band: 2, hours: 10 },
          { date: '2026-11-05', pm25: 40, band: 2, hours: 24 },
        ],
      },
    };

    expect(trendDays(page).map(({ date }) => date)).toEqual(['2026-11-04', '2026-11-05']);
  });
});

describe('cityBreadcrumbs', () => {
  it('is Fahsai, the list of cities, then the city: what the structured data lists', () => {
    expect(cityBreadcrumbs(PAGE, createI18n('en').t)).toEqual([
      { name: 'Fahsai', url: 'https://fahsai.fyi/' },
      { name: 'Cities', url: 'https://fahsai.fyi/city' },
      { name: 'Chiang Mai', url: 'https://fahsai.fyi/city/chiang-mai' },
    ]);
  });
});

describe('timeHtml', () => {
  it('writes a day out inside a <time> element that carries the ISO date', () => {
    expect(timeHtml('2026-11-03')).toBe('<time datetime="2026-11-03">3 Nov 2026</time>');
  });
});

describe('keyTiles', () => {
  const drivers = {
    originInDataArea: true,
    upwindFireCount: 83,
    windSpeedKmh: 3.2,
    windFrom: 'SE',
    camsPm25: 18.4,
    baselineCategory: 'above' as const,
    representativeStationId: 'rep',
  };
  const withDrivers = (overrides = {}) => ({ ...PAGE, drivers: { ...drivers, ...overrides } });

  it('has a tile for each figure that is known', () => {
    expect(keyTiles(withDrivers())).toEqual([
      { kind: 'fires', count: 83 },
      { kind: 'wind', from: 'SE', speedKmh: 3, deg: 135 },
    ]);
  });

  it('leaves out the tile of a figure that is not known, rather than show a blank', () => {
    const tiles = keyTiles(withDrivers({ upwindFireCount: null, windFrom: null }));

    expect(tiles).toEqual([]);
  });

  it('keeps a fire count of 0: no detections is a figure', () => {
    expect(keyTiles(withDrivers({ upwindFireCount: 0 }))[0]).toEqual({
      kind: 'fires',
      count: 0,
    });
  });

  it('has no tiles when the page has no drivers', () => {
    expect(keyTiles(PAGE)).toEqual([]);
  });
});

describe('the hourly value', () => {
  const NOW: NonNullable<CityPage['now']> = {
    pm25: 45,
    band: 3,
    isBandRaised: false,
    hours: 24,
    latest: {
      validAt: '2026-11-24T06:00:00.000Z',
      pm25: 50,
      stationCount: 4,
      stationWeight: 0.67,
      camsPm25: 30,
    },
  };

  it('gives the hourly value in the title and description, not the daily one', () => {
    const meta = cityMeta({ ...PAGE, now: NOW }, createI18n('en').t);

    expect(meta.title).toBe('Chiang Mai air quality now: PM2.5 45 µg/m³ | Fahsai');
    expect(meta.description).toContain('last 24 hours: 45 µg/m³');
    expect(meta.description).not.toContain(String(PAGE.pm25));
  });

  it('dates the structured data by the latest hour', () => {
    const [, webPage] = cityJsonLd({ ...PAGE, now: NOW }, 'T', createI18n('en').t);

    expect(webPage).toMatchObject({ dateModified: NOW.latest.validAt });
  });

  it('takes no forecast from an API that does not send it yet', async () => {
    const fetchFn = respond({ ...PAGE, forecast: undefined });

    expect(await fetchCityPage('chiang-mai', { fetchFn })).toEqual({ status: 'ok', page: PAGE });
  });

  it('is unavailable when a forecast day has the wrong shape', async () => {
    const fetchFn = respond({
      ...PAGE,
      forecast: { issuedAt: NOW.latest.validAt, factor: 1, days: [{ date: '2026-11-24' }] },
    });

    expect(await fetchCityPage('chiang-mai', { fetchFn })).toEqual({ status: 'unavailable' });
  });

  it('is unavailable when a forecast lacks its hours or factor', async () => {
    const day = { date: '2026-11-24', pm25: 20, band: 1 };
    const withoutHours = respond({
      ...PAGE,
      forecast: { issuedAt: NOW.latest.validAt, factor: 1, days: [day] },
    });
    const withoutFactor = respond({
      ...PAGE,
      forecast: { issuedAt: NOW.latest.validAt, days: [{ ...day, hours: 24 }] },
    });

    expect(await fetchCityPage('chiang-mai', { fetchFn: withoutHours })).toEqual({
      status: 'unavailable',
    });
    expect(await fetchCityPage('chiang-mai', { fetchFn: withoutFactor })).toEqual({
      status: 'unavailable',
    });
  });

  it('formats the hour in Thai time', () => {
    expect(formatHour(NOW.latest.validAt)).toBe('13:00 ICT');
  });

  it('divides the 24-hour value by the WHO guideline', () => {
    expect(nowWhoMultiple(NOW)).toBe(3);
  });

  it('says how the latest hour was blended, with shares that add up to 100', () => {
    const latest = { ...NOW.latest, stationCount: 103, stationWeight: 0.981, camsPm25: 18.4 };

    expect(howWeGotIt(latest)[0]).toEqual({
      key: 'city.how.blend',
      params: { count: 103, stationShare: 98, camsShare: 2, cams: 18 },
    });
  });

  it('says stations only when CAMS has no value, and CAMS only when no station reported', () => {
    expect(howWeGotIt({ ...NOW.latest, camsPm25: null })[0].key).toBe('city.how.stationsOnly');
    expect(howWeGotIt({ ...NOW.latest, stationCount: 0, stationWeight: 0 })[0].key).toBe(
      'city.how.camsOnly',
    );
  });

  it('counts the stations left out as faulty, and says nothing of them when there are none', () => {
    const keys = (excludedStationIds?: string[]) =>
      howWeGotIt({ ...NOW.latest, excludedStationIds }).map(({ key }) => key);

    expect(keys(['a', 'b', 'c'])).toContain('city.how.excluded');
    expect(keys([])).not.toContain('city.how.excluded');
    expect(keys(undefined)).not.toContain('city.how.excluded');
  });

  it('lists measured stations highest first, with their distance', () => {
    const page: CityPage = {
      ...PAGE,
      stations: [
        { id: 'a', name: 'Near', lat: 18.7883, lng: 98.9853, pm25: 10, readingCount: 24 },
        { id: 'b', name: 'Far', lat: 18.8883, lng: 98.9853, pm25: 10, readingCount: 24 },
      ],
      measured: [
        { id: 'a', name: 'Near', pm25: 20, measuredAt: NOW.latest.validAt },
        { id: 'b', name: 'Far', pm25: 60, measuredAt: NOW.latest.validAt },
        { id: 'gone', name: 'Unknown', pm25: 99, measuredAt: NOW.latest.validAt },
      ],
    };

    expect(listedMeasured(page)).toEqual([
      { id: 'b', name: 'Far', pm25: 60, distanceKm: 11.1 },
      { id: 'a', name: 'Near', pm25: 20, distanceKm: 0 },
    ]);
  });
});

describe('dayLabelHtml', () => {
  const { t } = createI18n('en');

  it('says "yesterday" with the date when the day is yesterday in Bangkok', () => {
    // 4 Nov, 01:00 in Bangkok, still 3 Nov in UTC
    expect(dayLabelHtml('2026-11-03', t, new Date('2026-11-03T18:00:00Z'))).toBe(
      'yesterday (<time datetime="2026-11-03">3 Nov 2026</time>)',
    );
  });

  it('gives the date alone for an older day', () => {
    expect(dayLabelHtml('2026-11-02', t, new Date('2026-11-03T18:00:00Z'))).toBe(
      'on <time datetime="2026-11-02">2 Nov 2026</time>',
    );
  });
});
