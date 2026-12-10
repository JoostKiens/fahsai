import { PCD_BAND_MAX_UGM3 } from '@thailand-aq/consts';
import type { i18n } from 'i18next';
import type { Language } from '@/i18n-instance';
import type { AdviceKey, AdviceSourceId } from '@/lib/healthAdvice';
import { PCD_BANDS } from '@/utils/pcdBands';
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

/** A band's range for the page: "15.1–25.0", or "75.1 and above" for the top band */
export function bandRangeText(t: i18n['t'], band: number): string {
  const { min, max } = bandRange(band);
  return max === null ? t('guide.table.above', { min }) : `${min}–${max}`;
}

export interface FaqItem {
  question: string;
  answer: string;
  sources: AdviceSourceId[];
}

const UNHEALTHY = 3;

/**
 * The guide's questions, as text. The page shows them and the FAQPage JSON-LD repeats them word for
 * word. Answers reuse the advice and guide strings where they exist, so there is one copy of each.
 */
export function guideFaq(t: i18n['t']): FaqItem[] {
  const label = (band: number): string => t(PCD_BANDS[band].key as never);
  const levels = PCD_BANDS.map((_, index) => `${label(index)} ${bandRangeText(t, index)}`).join(
    ', ',
  );
  const unhealthy = label(UNHEALTHY);
  const line = (group: AdviceKey, text: AdviceKey) => `${t(group)}: ${t(text)}`;
  return [
    {
      question: t('guide.faq.levels.q'),
      answer: t('guide.faq.levels.a', { levels }),
      sources: ['pcd'],
    },
    {
      question: t('guide.faq.mask.q'),
      answer: `${t('advice.mask.which')} ${t('guide.masks.noProtection')}`,
      sources: ['doh', 'epa'],
    },
    {
      question: t('guide.faq.fit.q'),
      answer: `${t('guide.fit.check')} ${t('guide.fit.unwell')}`,
      sources: ['doh'],
    },
    {
      question: t('guide.faq.children.q'),
      answer: `${t('guide.masks.under2')} ${t('guide.faq.children.a')}`,
      sources: ['epa', 'dohSeminar'],
    },
    {
      question: t('guide.faq.windows.q'),
      answer: `${t('guide.faq.windows.a', { level: unhealthy })} ${t('advice.dohScaleNote')}`,
      sources: ['doh'],
    },
    {
      question: t('guide.faq.cleanRoom.q'),
      answer: `${t('guide.indoor.choose')} ${t('guide.faq.cleanRoom.a')}`,
      sources: ['doh'],
    },
    {
      question: t('guide.faq.exercise.q', { level: unhealthy }),
      answer: `${line('advice.group.general', 'advice.exercise.b3.general')} ${line('advice.group.sensitive', 'advice.exercise.b3.sensitive')}`,
      sources: ['pcd'],
    },
    {
      question: t('guide.faq.doctor.q'),
      answer: t('guide.faq.doctor.a'),
      sources: ['doh'],
    },
  ];
}

/** FAQPage structured data for the guide: the questions as the page shows them. */
export function guideJsonLd(t: i18n['t']): object[] {
  return [
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: guideFaq(t).map(({ question, answer }) => ({
        '@type': 'Question',
        name: question,
        acceptedAnswer: { '@type': 'Answer', text: answer },
      })),
    },
  ];
}
