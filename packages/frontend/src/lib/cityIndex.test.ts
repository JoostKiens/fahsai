// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';
import { createI18n } from '@/i18n-instance';
import { cityIndexJsonLd, fetchCityIndex } from './cityIndex';

const LIST = [
  { slug: 'bangkok', name: 'Bangkok', country: 'TH', pm25: 22, band: 1 },
  { slug: 'lampang', name: 'Lampang', country: 'TH', pm25: null, band: null },
];

function fakeFetch(answer: () => Response) {
  return vi.fn<typeof fetch>(() => Promise.resolve(answer()));
}

describe('fetchCityIndex', () => {
  it('gives each city its figure and band from one request', async () => {
    const fetchFn = fakeFetch(() => Response.json({ data: LIST, complete: true }));

    expect(await fetchCityIndex({ fetchFn })).toEqual({ cities: LIST, complete: true });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('is incomplete when the API could not read a figure', async () => {
    const fetchFn = fakeFetch(() => Response.json({ data: LIST, complete: false }));

    expect((await fetchCityIndex({ fetchFn }))?.complete).toBe(false);
  });

  it('is incomplete when the API does not say it is complete', async () => {
    const fetchFn = fakeFetch(() => Response.json({ data: LIST }));

    expect((await fetchCityIndex({ fetchFn }))?.complete).toBe(false);
  });

  it('lists the cities without figures, incomplete, from an API that sends none', async () => {
    const fetchFn = fakeFetch(() =>
      Response.json({
        data: [{ slug: 'bangkok', name: 'Bangkok', country: 'TH' }],
        complete: true,
      }),
    );

    expect(await fetchCityIndex({ fetchFn })).toEqual({
      cities: [{ slug: 'bangkok', name: 'Bangkok', country: 'TH', pm25: null, band: null }],
      complete: false,
    });
  });

  it('is null when a city has no slug', async () => {
    const fetchFn = fakeFetch(() =>
      Response.json({ data: [{ name: 'Bangkok', country: 'TH' }], complete: true }),
    );

    expect(await fetchCityIndex({ fetchFn })).toBeNull();
  });

  it('is null when the list cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(
      await fetchCityIndex({ fetchFn: fakeFetch(() => new Response(null, { status: 500 })) }),
    ).toBeNull();
  });
});

describe('cityIndexJsonLd', () => {
  it('is the trail Fahsai, Cities', () => {
    expect(JSON.stringify(cityIndexJsonLd(createI18n('en').t))).toContain(
      'https://fahsai.fyi/city',
    );
  });
});
