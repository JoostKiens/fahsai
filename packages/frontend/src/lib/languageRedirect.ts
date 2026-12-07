import type { Language } from '@/i18n-instance';
import { searchWithoutParams } from '@/lib/langParam';
import { isSwitchTarget } from '@/lib/languageSwitchUrl';

const ENGLISH_PAGE = '/';
const THAI_PAGE = '/th/';

interface Input {
  url: URL;
  /** The value of the language-preference cookie, if there is one */
  cookieLang: string | undefined;
  /** The Accept-Language request header */
  acceptLanguage: string | null;
}

export interface LanguageRedirect {
  /** Where to send the visitor: a path with the query, to be used with a 302 */
  location: string;
  /** The language to store as the visitor's preference; null leaves the stored one alone */
  rememberAs: Language | null;
}

/**
 * The language redirect (see CONTEXT.md): what to do with a request for the English entry page.
 * In order: a `?lang=` from the language switch is recorded and followed (to its `?to=` page when
 * it names one on this site); otherwise the stored
 * preference decides; with none, the browser's top language does. Only the switch records a
 * preference. Any other address is left alone: the address a visitor asked for wins. Returns null
 * when the English page should be served as it is.
 */
export function resolveLanguageRedirect({
  url,
  cookieLang,
  acceptLanguage,
}: Input): LanguageRedirect | null {
  if (url.pathname !== ENGLISH_PAGE) return null;

  const chosen = new URLSearchParams(url.search).get('lang');
  if (isLanguage(chosen)) {
    const page =
      sameSitePath(new URLSearchParams(url.search).get('to')) ??
      (chosen === 'th' ? THAI_PAGE : ENGLISH_PAGE);
    return { location: page + searchWithoutParams(url.search, ['lang', 'to']), rememberAs: chosen };
  }

  const wantsThai = isLanguage(cookieLang) ? cookieLang === 'th' : prefersThai(acceptLanguage);
  return wantsThai ? { location: THAI_PAGE + url.search, rememberAs: null } : null;
}

// The page the language switch asked for (`to`), when it is one a switch can ask for: the Thai home
// page, a city page or the haze guide. Nothing wider: no query or fragment to clash with the rest
// of the query, and no path of the API or the build, let alone another site.
function sameSitePath(to: string | null): string | null {
  return to !== null && isSwitchTarget(to) ? to : null;
}

function isLanguage(value: string | null | undefined): value is Language {
  return value === 'en' || value === 'th';
}

// The language the browser asks for most (highest q, the first listed on a tie), the way
// navigator.language was used before the server decided; true when that is Thai.
function prefersThai(header: string | null): boolean {
  if (!header) return false;
  let best: { tag: string; q: number } | null = null;
  for (const part of header.split(',')) {
    const [rawTag = '', ...params] = part.trim().split(';');
    const tag = rawTag.trim().toLowerCase();
    if (!tag || tag === '*') continue;
    const quality = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const q = quality === undefined ? 1 : Number(quality.slice(2));
    if (!Number.isFinite(q) || q <= 0) continue;
    if (!best || q > best.q) best = { tag, q };
  }
  return best?.tag.split(/[-_]/)[0] === 'th';
}
