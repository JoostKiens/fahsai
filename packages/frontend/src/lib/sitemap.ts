import type { CityListItem } from '@thailand-aq/types';
import { CITIES_URL, cityUrl } from '@/lib/cityPage';
import { GUIDE_ALTERNATES } from '@/lib/hazeGuide';
import { fetchApi, type FetchOptions } from '@/lib/serverFetch';
import { SITE } from '@/lib/site';

const MAP_ALTERNATES = [
  { hreflang: 'en', href: `${SITE}/` },
  { hreflang: 'th', href: `${SITE}/th/` },
  { hreflang: 'x-default', href: `${SITE}/` },
];

/** The cities that have a page, or null when the API cannot say. Never throws. */
export async function fetchCityList(options: FetchOptions = {}): Promise<CityListItem[] | null> {
  // the names only: answered at once, without the figures' database reads
  const answer = await fetchApi('/cities?figures=false', options);
  const data = (answer?.body as { data?: unknown } | null)?.data;
  return answer?.ok && Array.isArray(data) ? (data as CityListItem[]) : null;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// A page in both languages: an entry per language, each listing both (and the default)
function languagePairEntries(alternates: { hreflang: string; href: string }[]): string[] {
  const links = alternates
    .map(
      ({ hreflang, href }) =>
        `<xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}" />`,
    )
    .join('\n    ');
  return alternates
    .filter(({ hreflang }) => hreflang !== 'x-default')
    .map(
      ({ href }) => `  <url>
    <loc>${href}</loc>
    ${links}
  </url>`,
    );
}

/** sitemap.xml: the map and the haze guide in both languages, then a page per city. */
export function buildSitemap(citySlugs: string[]): string {
  const mapEntries = languagePairEntries(MAP_ALTERNATES);
  const guideEntries = languagePairEntries(GUIDE_ALTERNATES);
  const listEntry = `  <url>
    <loc>${CITIES_URL}</loc>
  </url>`;
  const cityEntries = citySlugs.map(
    (slug) => `  <url>
    <loc>${escapeXml(cityUrl(slug))}</loc>
  </url>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${[...mapEntries, ...guideEntries, listEntry, ...cityEntries].join('\n')}
</urlset>
`;
}
