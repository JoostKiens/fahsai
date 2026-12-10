import { CITIES } from '../data/cities.js';
import { refreshCityPages } from '../lib/refreshCityPages.js';
import { reportError, waitForRollbar } from '../lib/rollbar.js';

// Just after the hour: the city pages' cache keys carry the UTC hour (cityPageCacheKey.ts), so each
// page is cold from :00 until the hourly ingest's refresh at about :50. Building them here keeps a
// visitor from waiting on a cold build, which can take longer than the page waits for the API.
try {
  // refreshCityPages skips quietly without it: fine for the ingest, not for this job
  const bypassToken = process.env.ISR_BYPASS_TOKEN;
  if (!bypassToken) throw new Error('[refresh-city-pages] ISR_BYPASS_TOKEN env var is required');
  const { revalidated, failed } = await refreshCityPages({
    slugs: CITIES.map((city) => city.slug),
    bypassToken,
  });
  console.log('[refresh-city-pages] done', { revalidated, failed });
  if (failed.length > 0)
    throw new Error(`[refresh-city-pages] not refreshed: ${failed.join(', ')}`);
  await waitForRollbar();
  process.exit(0);
} catch (err) {
  reportError(err);
  console.error('[refresh-city-pages] failed', err);
  await waitForRollbar();
  process.exit(1);
}
