const LOG = '[refresh-city-pages]';
const SITE = 'https://fahsai.fyi';
const API = 'https://api-server-service-production.up.railway.app';
const REVALIDATE_TIMEOUT_MS = 15_000;
// Longer than the page's own 4 s wait for the API: a cold build of a big city takes more.
const WARM_TIMEOUT_MS = 30_000;

/**
 * Asks Vercel to rebuild each city page and then the list of cities (ISR on-demand revalidation),
 * so they show the blend just stored instead of waiting up to an hour. The new blend hour is in the
 * API's cache keys (cityPageCacheKey.ts, cityIndexCacheKey in buildCityIndex.ts), so the API's
 * first build after the blend is cold; it is requested first, without the page's short timeout, so
 * Vercel's rebuild finds it cached. A page that fails to refresh still refreshes within the hour,
 * so failures are logged, not thrown.
 */
export async function refreshCityPages({
  slugs,
  bypassToken,
  fetchFn = fetch,
}: {
  slugs: readonly string[];
  /** ISR bypass token shared with Vercel; undefined skips the refresh */
  bypassToken: string | undefined;
  fetchFn?: typeof fetch;
}): Promise<{ revalidated: string[]; failed: string[] }> {
  if (slugs.length === 0) return { revalidated: [], failed: [] };
  if (bypassToken === undefined || bypassToken === '') {
    console.warn(`${LOG} ISR_BYPASS_TOKEN is not set: pages refresh within the hour instead`);
    return { revalidated: [], failed: [] };
  }

  const revalidated: string[] = [];
  const failed: string[] = [];
  // every city page reads the list, with 1.5 s to wait, so the API builds it before them
  await warmApi('city', '/cities', fetchFn);
  // the cities, then the list of cities, which shows each city's figure
  const pages = [
    ...slugs.map((slug) => ({
      label: slug,
      apiPath: `/cities/${slug}`,
      pagePath: `/city/${slug}`,
    })),
    { label: 'city', apiPath: '/cities', pagePath: '/city' },
  ];
  for (const { label, apiPath, pagePath } of pages) {
    await warmApi(label, apiPath, fetchFn);
    if (await revalidate(label, pagePath, { bypassToken, fetchFn })) revalidated.push(label);
    else failed.push(label);
  }
  console.log(`${LOG} revalidated ${revalidated.length}/${pages.length} city pages`);
  return { revalidated, failed };
}

/** Asks Vercel to rebuild one page; false (and a warning) when it did not. */
async function revalidate(
  label: string,
  pagePath: string,
  { bypassToken, fetchFn }: { bypassToken: string; fetchFn: typeof fetch },
): Promise<boolean> {
  try {
    const res = await fetchFn(`${SITE}${pagePath}`, {
      method: 'HEAD',
      headers: { 'x-prerender-revalidate': bypassToken },
      signal: AbortSignal.timeout(REVALIDATE_TIMEOUT_MS),
    });
    if (!res.ok) console.warn(`${LOG} ${label}: HTTP ${res.status}`);
    return res.ok;
  } catch (err) {
    console.warn(`${LOG} ${label}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Builds the API's answer into its cache. A failure is only logged: the rebuild may still work. */
async function warmApi(label: string, apiPath: string, fetchFn: typeof fetch): Promise<void> {
  try {
    const res = await fetchFn(`${API}/api/v1${apiPath}`, {
      signal: AbortSignal.timeout(WARM_TIMEOUT_MS),
    });
    // read to the end, so the socket is free again before the next request
    await res.arrayBuffer();
    if (!res.ok) console.warn(`${LOG} ${label}: API answered ${res.status}`);
  } catch (err) {
    console.warn(`${LOG} ${label}: API ${err instanceof Error ? err.message : String(err)}`);
  }
}
