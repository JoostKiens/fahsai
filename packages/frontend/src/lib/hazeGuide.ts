import { PCD_BAND_MAX_UGM3 } from '@thailand-aq/consts';
import type { Language } from '@/i18n-instance';
import { SITE } from '@/lib/site';

/** The haze guide (JOO-111), one page per language */
export const GUIDE_URLS: Record<Language, string> = {
  en: `${SITE}/haze-guide`,
  th: `${SITE}/th/haze-guide`,
};

/** hreflang alternates of the guide, English as the default */
export const GUIDE_ALTERNATES = [
  { hreflang: 'en', href: GUIDE_URLS.en },
  { hreflang: 'th', href: GUIDE_URLS.th },
  { hreflang: 'x-default', href: GUIDE_URLS.en },
];

/**
 * A PCD band's range as Air4Thai prints it, in µg/m³: "0–15.0", "15.1–25.0", … The top band has no
 * upper limit: `max` is null and the page says "75.1 and above".
 */
export function bandRange(band: number): { min: string; max: string | null } {
  const upper = PCD_BAND_MAX_UGM3[band];
  const min = band === 0 ? '0' : (PCD_BAND_MAX_UGM3[band - 1] + 0.1).toFixed(1);
  return { min, max: Number.isFinite(upper) ? upper.toFixed(1) : null };
}
