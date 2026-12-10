import { describe, it, expect } from 'vitest';
import th from '@/locales/th.json';
import { adviceForBand, verdictKey, type AdviceCard } from './healthAdvice';

const BANDS = [0, 1, 2, 3, 4];

function keysOf(card: AdviceCard): string[] {
  const lineKeys = card.lines.flatMap(({ group, text }) => [group, text]);
  return card.note === undefined
    ? [card.titleKey, ...lineKeys]
    : [card.titleKey, card.note, ...lineKeys];
}

describe('adviceForBand', () => {
  it.each(BANDS)('gives the four cards in order for band %i', (band) => {
    expect(adviceForBand(band).map(({ id }) => id)).toEqual([
      'exercise',
      'mask',
      'windows',
      'kids',
    ]);
  });

  it.each(BANDS)('has Thai text for every key of band %i', (band) => {
    const missing = adviceForBand(band)
      .flatMap(keysOf)
      .filter((key) => !(key in th));

    expect(missing).toEqual([]);
  });

  it.each(BANDS)('cites a source on every card of band %i that gives advice', (band) => {
    const unsourced = adviceForBand(band).filter(
      ({ lines, sources }) =>
        lines.some(({ text }) => text !== 'advice.none') && sources.length === 0,
    );

    expect(unsourced).toEqual([]);
  });

  it.each([0, 1, 2])('has no official window advice below orange (band %i)', (band) => {
    const windows = adviceForBand(band).find(({ id }) => id === 'windows');

    expect(windows?.lines.map(({ text }) => text)).toEqual(['advice.none']);
  });

  it('tells everyone to stop outdoor activities at the top band', () => {
    const exercise = adviceForBand(4).find(({ id }) => id === 'exercise');

    expect(exercise?.lines[0]).toEqual({
      group: 'advice.group.everyone',
      text: 'advice.exercise.b4.everyone',
    });
  });

  it('notes the DoH scale on the windows card when it gives DoH advice', () => {
    const windows = (band: number) => adviceForBand(band).find(({ id }) => id === 'windows');
    expect(windows(3)?.note).toBe('advice.dohScaleNote');
    expect(windows(1)?.note).toBeUndefined();
  });

  it('notes the DoH scale on the children card', () => {
    expect(adviceForBand(3).find(({ id }) => id === 'kids')?.note).toBe('advice.dohScaleNote');
  });

  it('clamps a band outside 0–4', () => {
    expect(adviceForBand(7)).toEqual(adviceForBand(4));
  });
});

describe('verdictKey', () => {
  it('gives one verdict per band', () => {
    expect(new Set(BANDS.map(verdictKey)).size).toBe(5);
  });

  it('clamps a negative band to the lowest', () => {
    expect(verdictKey(-1)).toBe('advice.verdict.0');
  });
});
