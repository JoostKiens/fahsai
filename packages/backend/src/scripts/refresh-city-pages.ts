import { CITIES } from '../data/cities.js';
import { refreshCityPages } from '../lib/refreshCityPages.js';
import { reportError, waitForRollbar } from '../lib/rollbar.js';

// On the hour: the city pages' cache keys carry the UTC hour (cityPageCacheKey.ts), so each page
// is cold from :00 until the hourly ingest's refresh at about :50. Building them here keeps a
// visitor from waiting on a cold build, which can take longer than the page waits for the API.
try {
  const { revalidated, failed } = await refreshCityPages({
    slugs: CITIES.map((city) => city.slug),
    bypassToken: process.env.ISR_BYPASS_TOKEN,
  });
  console.log('[refresh-city-pages] done', { revalidated, failed });
  await waitForRollbar();
  process.exit(failed.length === 0 ? 0 : 1);
} catch (err) {
  reportError(err);
  console.error('[refresh-city-pages] failed', err);
  await waitForRollbar();
  process.exit(1);
}
