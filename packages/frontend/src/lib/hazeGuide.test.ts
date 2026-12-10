import { describe, it, expect } from 'vitest';
import { createI18n } from '@/i18n-instance';
import { bandRange, guideFaq, guideJsonLd } from './hazeGuide';

describe('bandRange', () => {
  it('starts the lowest band at 0', () => {
    expect(bandRange(0)).toEqual({ min: '0', max: '15.0' });
  });

  it('starts each other band a tenth above the one below, as Air4Thai prints them', () => {
    expect(bandRange(1)).toEqual({ min: '15.1', max: '25.0' });
    expect(bandRange(3)).toEqual({ min: '37.6', max: '75.0' });
  });

  it('gives the top band no upper limit', () => {
    expect(bandRange(4)).toEqual({ min: '75.1', max: null });
  });
});

describe('guideFaq', () => {
  it.each(['en', 'th'] as const)(
    'gives eight answered questions, each with a source (%s)',
    (lang) => {
      const faq = guideFaq(createI18n(lang).t);
      expect(faq).toHaveLength(8);
      for (const { question, answer, sources } of faq) {
        expect(question).not.toMatch(/guide\.|advice\.|{{/);
        expect(answer).not.toMatch(/guide\.|advice\.|{{/);
        expect(sources.length).toBeGreaterThan(0);
      }
    },
  );

  it('lists the five PCD levels with their ranges', () => {
    const [levels] = guideFaq(createI18n('en').t);
    expect(levels.answer).toContain('Excellent 0–15.0');
    expect(levels.answer).toContain('Very Unhealthy 75.1 and above');
  });
});

describe('guideJsonLd', () => {
  it('is a FAQPage with the questions and answers the page shows', () => {
    const { t } = createI18n('en');
    const [page] = guideJsonLd(t) as [
      { '@type': string; mainEntity: { name: string; acceptedAnswer: { text: string } }[] },
    ];
    const faq = guideFaq(t);
    expect(page['@type']).toBe('FAQPage');
    expect(page.mainEntity.map(({ name }) => name)).toEqual(faq.map(({ question }) => question));
    expect(page.mainEntity[0].acceptedAnswer.text).toBe(faq[0].answer);
  });
});
