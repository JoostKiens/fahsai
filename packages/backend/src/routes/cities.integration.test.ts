import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CityIndex, CityPage } from '@thailand-aq/types';
import { clearTables, seed } from '../test/integration/db.js';
import { buildTestApp } from '../test/test-app.js';
import { FULL_CONTEXT } from '../test/fixtures/scientific-context.js';
import { buildCityPage } from '../lib/buildCityPage.js';
import { fetchCityCamsAt } from '../lib/fetchCityCams.js';
import { fetchCityHours, fetchCityNow } from '../lib/fetchCityNow.js';
import { citiesRoutes } from './cities.js';
import { bangkokMidnightUtcMs, getYesterdayBkk } from '../utils/bkkDate.js';
import { offsetDate } from '../utils/trajectory.js';

const { redisGet, redisSet } = vi.hoisted(() => ({ redisGet: vi.fn(), redisSet: vi.fn() }));
vi.mock('../cache/client.js', () => ({ redis: { get: redisGet, set: redisSet } }));

// What counts as a complete day is tested in latest-date.integration.test.ts; here it is given.
const { getLatestCompleteDate } = vi.hoisted(() => ({ getLatestCompleteDate: vi.fn() }));
vi.mock('../lib/latestDate.js', () => ({
  getLatestCompleteDate,
  LATEST_DATE_LOOKBACK_DAYS: 7,
}));

// The context has its own tests; here it is given, so what is checked is the choice of station and
// what the page takes from it.
const { computeScientificContext } = vi.hoisted(() => ({ computeScientificContext: vi.fn() }));
vi.mock('../lib/computeScientificContext.js', () => ({ computeScientificContext }));

vi.mock('../lib/fetchCityCams.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/fetchCityCams.js')>();
  return { fetchCityCamsAt: vi.fn(actual.fetchCityCamsAt) };
});

vi.mock('../lib/fetchCityNow.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/fetchCityNow.js')>();
  return {
    ...actual,
    fetchCityNow: vi.fn(actual.fetchCityNow),
    fetchCityHours: vi.fn(actual.fetchCityHours),
  };
});

// The newest complete day: yesterday in Bangkok, as the trend is the calendar days before today.
// Set again before each test, so a run across Bangkok midnight moves it with the trend window.
let DATE = getYesterdayBkk();
const dayBefore = (days: number) => offsetDate(DATE, -days);
// One degree of latitude is about 111.2 km.
const KM = 1 / 111.2;
const CHIANG_MAI = { lat: 18.7883, lng: 98.9853 };
const LAMPHUN = { lat: 18.5745, lng: 99.0087 };
const BANGKOK = { lat: 13.7563, lng: 100.5018 };
const HOUR_MS = 3_600_000;

// The hour the page reads, and the next one too, so a test that runs across the hour still finds it.
function seedCamsNow(citySlug: string, pm25: number, hoursAhead = [0, 1]) {
  const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
  return seed(
    'city_cams_hourly',
    hoursAhead.map((hours) => ({
      city_slug: citySlug,
      valid_at: new Date(thisHour + hours * HOUR_MS).toISOString(),
      pm25,
      run_at: new Date(thisHour - 12 * HOUR_MS).toISOString(),
      lead_hour: 12 + hours,
    })),
  );
}

function station(id: string, centre: { lat: number; lng: number }, kmNorth = 0) {
  return {
    id,
    name: `Station ${id}`,
    lat: centre.lat + kmNorth * KM,
    lng: centre.lng,
    country: 'TH',
    provider: 'OpenAQ',
  };
}

// A day's reading, at 12:00 Bangkok time.
function reading(stationId: string, date: string, value: number) {
  return { station_id: stationId, value, measured_at: `${date}T05:00:00Z` };
}

// The 24 hourly blends of one Bangkok day, so the day has a blend figure.
function blendDayOn(citySlug: string, date: string, pm25: number) {
  const midnight = bangkokMidnightUtcMs(date);
  return Array.from({ length: 24 }, (_, i) => ({
    city_slug: citySlug,
    valid_at: new Date(midnight + (i + 1) * HOUR_MS).toISOString(),
    pm25,
    station_median: pm25,
    station_count: 4,
    station_weight: 2 / 3,
    cams_pm25: pm25,
  }));
}

async function get(url: string) {
  const app = buildTestApp();
  void app.register(citiesRoutes, { prefix: '/api/v1' });
  const res = await app.inject({ method: 'GET', url });
  await app.close();
  return res;
}

describe('GET /api/v1/cities against a real database', () => {
  beforeEach(async () => {
    DATE = getYesterdayBkk();
    await clearTables();
    redisGet.mockReset().mockResolvedValue(null);
    redisSet.mockReset().mockResolvedValue('OK');
    getLatestCompleteDate.mockReset().mockResolvedValue(DATE);
    computeScientificContext.mockReset().mockResolvedValue(null);
    // back to the real query
    vi.mocked(fetchCityNow).mockReset();
    vi.mocked(fetchCityHours).mockReset();
  });

  describe('/cities', () => {
    const thisHour = () => Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    // 24 hourly blends up to this hour, so the city has an hourly value
    const lastDayOfBlends = (
      citySlug: string,
      pm25: number,
      stationMedian = pm25,
      until = thisHour(),
    ) =>
      Array.from({ length: 24 }, (_, hoursAgo) => ({
        city_slug: citySlug,
        valid_at: new Date(until - hoursAgo * HOUR_MS).toISOString(),
        pm25,
        station_median: stationMedian,
        station_count: 2,
        station_weight: 0.5,
        cams_pm25: pm25,
      }));
    const byCity = (index: CityIndex) =>
      Object.fromEntries(index.data.map(({ slug, pm25, band }) => [slug, [pm25, band]]));

    it('lists the cities with their slug, name and country', async () => {
      const res = await get('/api/v1/cities');

      expect(res.statusCode).toBe(200);
      const { data } = res.json<CityIndex>();
      expect(data.map((city) => city.slug)).toEqual([
        'bangkok',
        'chiang-mai',
        'chiang-rai',
        'lampang',
        'lamphun',
      ]);
      expect(data[1]).toMatchObject({ slug: 'chiang-mai', name: 'Chiang Mai', country: 'TH' });
    });

    it('with figures=false, gives the names only without reading the database', async () => {
      const res = await get('/api/v1/cities?figures=false');

      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('public, max-age=300');
      expect(res.json<CityIndex>().data[1]).toEqual({
        slug: 'chiang-mai',
        name: 'Chiang Mai',
        country: 'TH',
      });
      expect(res.json<CityIndex>()).not.toHaveProperty('complete');
      expect(getLatestCompleteDate).not.toHaveBeenCalled();
      expect(fetchCityNow).not.toHaveBeenCalled();
    });

    it('gives each city the figure and band its page headlines', async () => {
      await seed('city_pm25_hourly', blendDayOn('lamphun', DATE, 33));
      // Chiang Mai's blends read 20 (band 1), its stations 40 (band 3): the band is raised, as on the page
      await seed('city_pm25_hourly', lastDayOfBlends('chiang-mai', 20, 40));

      const res = await get('/api/v1/cities');

      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('public, max-age=300');
      const index = res.json<CityIndex>();
      expect(index.complete).toBe(true);
      expect(byCity(index)).toEqual({
        bangkok: [null, null],
        'chiang-mai': [20, 3], // the hourly value
        'chiang-rai': [null, null],
        lampang: [null, null],
        lamphun: [33, 2], // no hourly value: the blend day, and its band
      });
    });

    it('matches what each city page headlines', async () => {
      await seed('city_pm25_hourly', blendDayOn('lamphun', DATE, 33));
      await seed('city_pm25_hourly', lastDayOfBlends('chiang-mai', 20, 40));

      const index = (await get('/api/v1/cities')).json<CityIndex>();
      const chiangMai = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();
      const lamphun = (await get('/api/v1/cities/lamphun')).json<CityPage>();

      expect(byCity(index)['chiang-mai']).toEqual([chiangMai.now?.pm25, chiangMai.now?.band]);
      expect(byCity(index).lamphun[0]).toBe(lamphun.pm25);
    });

    it('caches the list for the hour under a key with the newest blend hour', async () => {
      // one hour for the seed and the expected key, so a run across the hour still passes
      const hour = thisHour();
      await seed('city_pm25_hourly', lastDayOfBlends('chiang-mai', 20, 20, hour));

      await get('/api/v1/cities');

      const blendHour = new Date(hour).toISOString().slice(0, 13);
      expect(redisSet).toHaveBeenCalledWith(
        expect.stringMatching(
          new RegExp(`^cities:v1:${DATE}:\\d{4}-\\d{2}-\\d{2}T\\d{2}:b${blendHour}$`),
        ),
        expect.objectContaining({ complete: true }),
        { ex: 3600 },
      );
    });

    it('serves a cached list without reading the database', async () => {
      const cached: CityIndex = {
        data: [{ slug: 'chiang-mai', name: 'Cached', country: 'TH', pm25: 7, band: 0 }],
        complete: true,
      };
      redisGet.mockImplementation((key: string) =>
        Promise.resolve(key.startsWith(`cities:v1:${DATE}:`) ? cached : null),
      );

      const res = await get('/api/v1/cities');

      expect(res.json()).toEqual(cached);
      expect(fetchCityNow).not.toHaveBeenCalled();
    });

    it('falls back to the day figure, says the list is incomplete, and caches it for a minute when a value fails', async () => {
      await seed('city_pm25_hourly', [
        ...blendDayOn('chiang-mai', DATE, 45),
        ...lastDayOfBlends('lamphun', 30),
      ]);
      vi.mocked(fetchCityNow).mockImplementation(async (slug, now) => {
        if (slug === 'chiang-mai') throw new Error('supabase down');
        const actual =
          await vi.importActual<typeof import('../lib/fetchCityNow.js')>('../lib/fetchCityNow.js');
        return actual.fetchCityNow(slug, now);
      });

      const res = await get('/api/v1/cities');

      expect(res.statusCode).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const index = res.json<CityIndex>();
      expect(index.complete).toBe(false);
      // as its page falls back when the hourly value fails
      expect(byCity(index)['chiang-mai']).toEqual([45, 3]);
      expect(byCity(index).lamphun).toEqual([30, 2]);
      expect(redisSet.mock.calls.map((call: unknown[]) => call[2])).toEqual([{ ex: 60 }]);
    });

    it('says the list is incomplete when a blend day could not be read', async () => {
      await seed('city_pm25_hourly', blendDayOn('lamphun', DATE, 33));
      vi.mocked(fetchCityHours).mockRejectedValue(new Error('timeout'));

      const index = (await get('/api/v1/cities')).json<CityIndex>();

      // never the stations' median in its place
      expect(byCity(index).lamphun).toEqual([null, null]);
      expect(index.complete).toBe(false);
    });

    it('still lists the cities, without figures and not to be held, when no day has complete data', async () => {
      getLatestCompleteDate.mockResolvedValue(null);
      // an hourly value does not count either: the city's page answers no_data
      await seed('city_pm25_hourly', lastDayOfBlends('chiang-mai', 20));

      const res = await get('/api/v1/cities');

      expect(res.headers['cache-control']).toBe('no-store');
      const index = res.json<CityIndex>();
      expect(index.complete).toBe(false);
      expect(index.data.every((city) => city.pm25 === null && city.band === null)).toBe(true);
    });
  });

  describe('/cities/:slug', () => {
    async function seedChiangMai() {
      await seed('stations', [
        station('near', CHIANG_MAI, 1),
        station('mid', CHIANG_MAI, 10),
        station('edge', CHIANG_MAI, 15),
        station('too-far', CHIANG_MAI, 30),
        station('lamphun', LAMPHUN),
        station('bangkok', BANGKOK),
      ]);
      await seed('station_readings', [
        reading('near', DATE, 10),
        reading('mid', DATE, 20),
        reading('edge', DATE, 30),
        reading('too-far', DATE, 999),
        reading('lamphun', DATE, 33),
        reading('bangkok', DATE, 41),
        // the three days before: only two stations report
        reading('near', dayBefore(1), 14),
        reading('mid', dayBefore(1), 18),
        reading('near', dayBefore(2), 50),
        // the four days before that: nobody
      ]);
    }

    it('gives no figure without blends, never the stations’ median, and lists the stations within 20 km', async () => {
      await seedChiangMai();

      const res = await get('/api/v1/cities/chiang-mai');

      expect(res.statusCode).toBe(200);
      const page = res.json<CityPage>();
      expect(page).toMatchObject({
        slug: 'chiang-mai',
        name: 'Chiang Mai',
        country: 'TH',
        zoom: 10,
        radiusKm: 20,
        date: DATE,
        pm25: null,
        stationCount: 0,
        whoMultiple: null,
        drivers: null,
      });
      expect(page.stations.map((s) => [s.id, s.pm25])).toEqual([
        ['near', 10],
        ['mid', 20],
        ['edge', 30],
      ]);
      // the trend is the hourly blends only, and there are none
      // then today so far
      expect(page.trend.map((day) => [day.date, day.pm25, day.stationCount])).toEqual(
        [6, 5, 4, 3, 2, 1, 0, -1].map((days) => [dayBefore(days), null, 0]),
      );
      expect(page.trend.at(-1)?.kind).toBe('today');
      expect(page.summary).toEqual([]);
      // every city within 250 km, nearest first; a city without blends has no figure
      expect(page.nearby).toEqual([
        { slug: 'lamphun', name: 'Lamphun', pm25: null, band: null },
        { slug: 'lampang', name: 'Lampang', pm25: null, band: null },
        { slug: 'chiang-rai', name: 'Chiang Rai', pm25: null, band: null },
      ]);
    });

    it('takes a trend day from the hourly blends once they cover it', async () => {
      await seedChiangMai();
      // 00:00 in Bangkok on the day before DATE; the hour ending then belongs to the day before that
      const midnight = bangkokMidnightUtcMs(dayBefore(1));
      await seed(
        'city_pm25_hourly',
        Array.from({ length: 25 }, (_, i) => ({
          city_slug: 'chiang-mai',
          valid_at: new Date(midnight + i * HOUR_MS).toISOString(),
          pm25: i === 0 ? 300 : 42,
          station_median: 42,
          station_count: 4,
          station_weight: 2 / 3,
          cams_pm25: 42,
        })),
      );

      const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

      expect(page.trend.slice(4, 7).map((day) => [day.date, day.pm25, day.stationCount])).toEqual([
        [dayBefore(2), null, 0], // one hour is too few, and the stations' median never stands in
        [dayBefore(1), 42, 4],
        [DATE, null, 0],
      ]);
      // the page's own day has no hourly blends: it has no figure
      expect(page).toMatchObject({ pm25: null, stationCount: 0 });
    });

    it('gives the day figure of a newest complete day older than the trend', async () => {
      // a stalled pipeline: the newest complete day is a week before the trend's first
      const stalled = dayBefore(7);
      getLatestCompleteDate.mockResolvedValue(stalled);
      await seedChiangMai();
      await seed('city_pm25_hourly', blendDayOn('chiang-mai', stalled, 45));

      const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

      expect(page).toMatchObject({ date: stalled, pm25: 45, stationCount: 4 });
      expect(page.trend.map((day) => day.date)).not.toContain(stalled);
    });

    it('takes the day’s figure from the hourly blends once they cover the day', async () => {
      await seedChiangMai();
      // Lamphun's station reads 33; its own page shows its blend day, 60
      await seed('city_pm25_hourly', [
        ...blendDayOn('chiang-mai', DATE, 45),
        ...blendDayOn('lamphun', DATE, 60),
      ]);

      const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

      expect(page).toMatchObject({
        pm25: 45,
        pm25Source: 'blend',
        stationCount: 4,
        whoMultiple: 3,
      });
      expect(page.trend.at(-2)).toEqual({
        date: DATE,
        kind: 'past',
        pm25: 45,
        stationCount: 4,
        hours: 24,
        stationWeight: 0.67,
        band: 3,
        // the hour ending at the next Bangkok midnight, the last of blendDayOn's
        until: new Date(bangkokMidnightUtcMs(DATE) + 24 * HOUR_MS).toISOString(),
      });
      // levelNow instead when the test runs in the 2 h after Bangkok midnight, when DATE's last blends
      // are recent enough to be the hourly value
      expect(['city.summary.levelBlend', 'city.summary.levelNow']).toContain(page.summary[0].key);
      // its blend day, or its hourly value in the 2 h after Bangkok midnight: both read 60
      expect(page.nearby[0]).toEqual({ slug: 'lamphun', name: 'Lamphun', pm25: 60, band: 3 });
    });

    it('caches the page for the day and hour under its own key', async () => {
      await seedChiangMai();

      await get('/api/v1/cities/chiang-mai');

      expect(redisSet).toHaveBeenCalledWith(
        expect.stringMatching(
          new RegExp(`^city:v7:chiang-mai:${DATE}:\\d{4}-\\d{2}-\\d{2}T\\d{2}:bnone$`),
        ),
        expect.objectContaining({ slug: 'chiang-mai', pm25: null }),
        { ex: 3600 },
      );
    });

    it('gives the hourly value of the last 24 h and each station’s latest measured hour', async () => {
      await seedChiangMai();
      const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
      const at = (hoursAgo: number) => new Date(thisHour - hoursAgo * HOUR_MS).toISOString();
      const blend = (citySlug: string, hoursAgo: number, pm25: number) => ({
        city_slug: citySlug,
        valid_at: at(hoursAgo),
        pm25,
        station_median: pm25,
        station_count: 2,
        station_weight: 0.5,
        cams_pm25: 18,
      });
      await seed('city_pm25_hourly', [
        blend('chiang-mai', 24, 300), // outside the 24 h window
        // hours 23 to 12 ago at 20, hours 11 to 0 ago at 40: mean 30
        ...Array.from({ length: 24 }, (_, hoursAgo) =>
          blend('chiang-mai', hoursAgo, hoursAgo < 12 ? 40 : 20),
        ),
        blend('lamphun', 0, 90), // another city
      ]);
      const hourly = (stationId: string, hoursAgo: number, pm25: number) => ({
        station_id: stationId,
        measured_at: at(hoursAgo),
        pm25,
        sensor_id: 1,
      });
      // 6 hours or more each, so none is left out as sporadic
      const history = (stationId: string, fromHoursAgo: number) =>
        Array.from({ length: 6 }, (_, i) => hourly(stationId, fromHoursAgo + i, 20));
      await seed('station_readings_hourly', [
        ...history('near', 2),
        hourly('near', 1, 22),
        hourly('near', 0, 25),
        ...history('mid', 3), // its latest, 3 h ago, is older than 2 h
        hourly('too-far', 0, 99), // outside the footprint
      ]);

      const res = await get('/api/v1/cities/chiang-mai');

      expect(res.statusCode).toBe(200);
      const page = res.json<CityPage>();
      expect(page.now).toEqual({
        pm25: 30,
        band: 2,
        isBandRaised: false,
        hours: 24,
        latest: {
          validAt: at(0),
          pm25: 40,
          stationCount: 2,
          stationWeight: 0.5,
          camsPm25: 18,
          excludedStationIds: [],
        },
      });
      expect(page.measured).toEqual([
        { id: 'near', name: 'Station near', pm25: 25, measuredAt: at(0) },
      ]);
    });

    it('leaves out of the measured list the stations the newest blend left out', async () => {
      await seedChiangMai();
      const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
      const at = (hoursAgo: number) => new Date(thisHour - hoursAgo * HOUR_MS).toISOString();
      await seed('city_pm25_hourly', [
        {
          city_slug: 'chiang-mai',
          valid_at: at(0),
          pm25: 20,
          station_median: 20,
          station_count: 1,
          station_weight: 1 / 3,
          cams_pm25: 18,
          excluded_station_ids: ['near'],
        },
      ]);
      await seed(
        'station_readings_hourly',
        ['near', 'mid'].flatMap((stationId) =>
          Array.from({ length: 6 }, (_, hoursAgo) => ({
            station_id: stationId,
            measured_at: at(hoursAgo),
            pm25: 20,
            sensor_id: 1,
          })),
        ),
      );

      const res = await get('/api/v1/cities/chiang-mai');

      expect(res.json<CityPage>().measured.map((s) => s.id)).toEqual(['mid']);
    });

    it('gives the newest forecast issued in the last 2 h', async () => {
      await seedChiangMai();
      const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
      const at = (hoursAgo: number) => new Date(thisHour - hoursAgo * HOUR_MS).toISOString();
      // today and the next two Bangkok days, from the test's clock
      const day = (offset: number) =>
        new Date(Date.now() + 7 * HOUR_MS + offset * 24 * HOUR_MS).toISOString().slice(0, 10);
      const row = (hoursAgo: number, offset: number, pm25: number) => ({
        city_slug: 'chiang-mai',
        issued_at: at(hoursAgo),
        day: day(offset),
        pm25,
        hours: 24,
        factor: 1.5,
        cams_run_at: at(12),
      });
      await seed('city_forecast_daily', [
        row(0, 0, 20),
        row(0, 1, 30),
        row(0, 2, 80),
        row(1, 0, 99), // an older issue
      ]);

      const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

      expect(page.forecast).toEqual({
        issuedAt: at(0),
        factor: 1.5,
        days: [
          { date: day(0), pm25: 20, band: 1, hours: 24 },
          { date: day(1), pm25: 30, band: 2, hours: 24 },
          { date: day(2), pm25: 80, band: 4, hours: 24 },
        ],
      });
    });

    it('caches the page under a new key once a new blend lands', async () => {
      await seedChiangMai();
      const thisHour = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
      const blendAt = (hoursAgo: number) => ({
        city_slug: 'chiang-mai',
        valid_at: new Date(thisHour - hoursAgo * HOUR_MS).toISOString(),
        pm25: 20,
        station_count: 0,
        station_weight: 0,
      });
      await seed('city_pm25_hourly', [blendAt(1)]);
      await get('/api/v1/cities/chiang-mai');
      await seed('city_pm25_hourly', [blendAt(0)]);
      await get('/api/v1/cities/chiang-mai');

      const keys = redisSet.mock.calls.map(([key]) => String(key));
      expect(keys).toHaveLength(2);
      expect(keys[0]).not.toBe(keys[1]);
      expect(keys[1]).toMatch(new RegExp(`:b${new Date(thisHour).toISOString().slice(0, 13)}$`));
    });

    it('has no hourly value before the first blend', async () => {
      await seedChiangMai();

      const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

      expect(page).toMatchObject({ now: null, measured: [], forecast: null });
    });

    it('serves a cached page without reading the database', async () => {
      const cached: CityPage = {
        slug: 'chiang-mai',
        name: 'Cached',
        country: 'TH',
        lat: 18.7883,
        lng: 98.9853,
        zoom: 10,
        radiusKm: 20,
        date: DATE,
        pm25: 7,
        stationCount: 1,
        stations: [],
        trend: [],
        drivers: null,
        summary: [],
        nearby: [],
        whoMultiple: 0.5,
        now: null,
        measured: [],
        forecast: null,
      };
      redisGet.mockImplementation((key: string) =>
        Promise.resolve(key.startsWith(`city:v7:chiang-mai:${DATE}:`) ? cached : null),
      );

      const res = await get('/api/v1/cities/chiang-mai');

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(cached);
    });

    it('answers 200 with no figure when no station reported that day', async () => {
      await seed('stations', [station('near', CHIANG_MAI, 1)]);

      const res = await get('/api/v1/cities/chiang-mai');

      expect(res.statusCode).toBe(200);
      const page = res.json<CityPage>();
      expect(page).toMatchObject({ pm25: null, stationCount: 0, whoMultiple: null, summary: [] });
      expect(page.stations.map((s) => [s.id, s.pm25, s.readingCount])).toEqual([['near', null, 0]]);
      expect(page.trend.every((day) => day.pm25 === null)).toBe(true);
    });

    it('takes the drivers from the context of the station closest to the stations’ median', async () => {
      await seedChiangMai();
      await seed('city_pm25_hourly', blendDayOn('chiang-mai', DATE, 45));
      await seedCamsNow('chiang-mai', 37.5);
      computeScientificContext.mockResolvedValue(FULL_CONTEXT);

      const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

      // the readings are 10, 20 and 30: their median is 20, so the station reading 20 stands for it
      expect(computeScientificContext).toHaveBeenCalledWith(
        'mid',
        expect.closeTo(CHIANG_MAI.lat + 10 * KM, 4),
        CHIANG_MAI.lng,
        DATE,
      );
      // after the level sentence (levelBlend, or levelNow just after Bangkok midnight)
      expect(page.summary.slice(1).map((sentence) => sentence.key)).toEqual([
        'city.summary.fires',
        'city.summary.wind',
      ]);
      expect(page.drivers).toEqual({
        originInDataArea: true,
        upwindFireCount: 34,
        windSpeedKmh: 12.4,
        windFrom: 'NNE',
        camsPm25: 37.5,
        baselineCategory: 'above',
        representativeStationId: 'mid',
      });
    });

    it('gives no CAMS figure when no hour is stored for the city', async () => {
      await seedChiangMai();
      // a later hour and another city do not stand in for this one
      await seedCamsNow('chiang-mai', 50, [3]);
      await seedCamsNow('lamphun', 50);
      computeScientificContext.mockResolvedValue(FULL_CONTEXT);

      const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

      expect(page.drivers?.camsPm25).toBeNull();
    });

    it('still gives the page, without drivers, when the context fails', async () => {
      await seedChiangMai();
      computeScientificContext.mockRejectedValue(new Error('context failed'));

      const res = await get('/api/v1/cities/chiang-mai');

      expect(res.statusCode).toBe(200);
      expect(res.json<CityPage>()).toMatchObject({ pm25: null, drivers: null });
    });

    // A page that lacks what a blip kept from it must not stay for the hour
    describe('when part of the day could not be read', () => {
      const cachedFor = () => redisSet.mock.calls.map((call: unknown[]) => call[2]);

      it('caches the page for a minute, not an hour, when the context failed', async () => {
        await seedChiangMai();
        computeScientificContext.mockRejectedValue(new Error('context failed'));

        await get('/api/v1/cities/chiang-mai');

        expect(cachedFor()).toEqual([{ ex: 60 }]);
      });

      it('keeps the drivers when only the CAMS lookup fails, without a CAMS figure, for a minute', async () => {
        await seedChiangMai();
        computeScientificContext.mockResolvedValue(FULL_CONTEXT);
        vi.mocked(fetchCityCamsAt).mockRejectedValueOnce(new Error('cams down'));

        const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

        expect(page.drivers).toMatchObject({ upwindFireCount: 34, camsPm25: null });
        expect(cachedFor()).toEqual([{ ex: 60 }]);
      });

      it('says nothing about fires, and caches for a minute, when the fire data was not read', async () => {
        await seedChiangMai();
        const transport = FULL_CONTEXT.transport!;
        computeScientificContext.mockResolvedValue({
          ...FULL_CONTEXT,
          transport: {
            ...transport,
            fire: { ...transport.fire, pathFireCount: 0, dataAvailable: false },
          },
        });

        const page = (await get('/api/v1/cities/chiang-mai')).json<CityPage>();

        expect(page.drivers?.upwindFireCount).toBeNull();
        expect(page.summary.map((sentence) => sentence.key)).not.toContain('city.summary.noFires');
        expect(cachedFor()).toEqual([{ ex: 60 }]);
      });

      it('gives up on the drivers after the deadline, and the page still comes', async () => {
        await seedChiangMai();
        computeScientificContext.mockReturnValue(new Promise(() => undefined));

        const page = await buildCityPage('chiang-mai', { driversDeadlineMs: 20 });

        expect(page).toMatchObject({ pm25: null, drivers: null });
        expect(cachedFor()).toEqual([{ ex: 60 }]);
      });

      it('counts the drivers deadline from the start of the build', async () => {
        await seedChiangMai();
        // not at once: an already resolved context would win the race against a 0 ms deadline
        computeScientificContext.mockReturnValue(
          new Promise((resolve) => setTimeout(() => resolve(FULL_CONTEXT), 50)),
        );
        // the reads before the drivers seem to take the whole deadline
        const startedAt = Date.now();
        const clock = vi
          .spyOn(Date, 'now')
          .mockReturnValueOnce(startedAt)
          .mockReturnValue(startedAt + 1000);

        try {
          const page = await buildCityPage('chiang-mai', { driversDeadlineMs: 1000 });

          expect(page).toMatchObject({ drivers: null });
        } finally {
          clock.mockRestore();
        }
      });

      it('caches a complete page for the hour', async () => {
        await seedChiangMai();
        computeScientificContext.mockResolvedValue(FULL_CONTEXT);

        await get('/api/v1/cities/chiang-mai');

        expect(cachedFor()).toEqual([{ ex: 3600 }]);
      });
    });

    it('builds a page once for requests that arrive together', async () => {
      await seedChiangMai();
      computeScientificContext.mockResolvedValue(FULL_CONTEXT);

      const [first, second] = await Promise.all([
        buildCityPage('chiang-mai'),
        buildCityPage('chiang-mai'),
      ]);

      expect(computeScientificContext).toHaveBeenCalledTimes(1);
      expect(second).toBe(first);
    });

    it('does not ask for a context when no station reported', async () => {
      await seed('stations', [station('near', CHIANG_MAI, 1)]);

      await get('/api/v1/cities/chiang-mai');

      expect(computeScientificContext).not.toHaveBeenCalled();
    });

    it('answers 404 not_found for a city that is not in the list', async () => {
      const res = await get('/api/v1/cities/atlantis');

      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'not_found' });
    });

    it('answers 404 no_data when no day has complete data', async () => {
      getLatestCompleteDate.mockResolvedValue(null);

      const res = await get('/api/v1/cities/chiang-mai');

      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'no_data' });
    });

    it('only lists cities within 250 km as nearby, nearest first', async () => {
      await seedChiangMai();

      const bangkok = (await get('/api/v1/cities/bangkok')).json<CityPage>();

      expect(bangkok.nearby).toEqual([]);
    });
  });
});
