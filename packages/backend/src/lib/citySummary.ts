import type { CityPage, CitySentence } from '@thailand-aq/types';
import type { CitySentenceKey } from '@thailand-aq/consts';
import { whoMultiple } from './cityAggregate.js';

type SummaryInput = Pick<
  CityPage,
  'name' | 'date' | 'pm25' | 'band' | 'stationCount' | 'whoMultiple' | 'drivers' | 'now'
>;

function sentence(key: CitySentenceKey, params: CitySentence['params']): CitySentence {
  return { key, params };
}

/**
 * The sentences about a city, as i18n keys with numbers. The level is now: the mean of the hourly
 * blends over the last 24 h, with the band the hero shows (the safety rule can raise it). Without
 * it, the level is the newest complete day's, dated. The drivers are always for the newest complete
 * day (`date`), so they carry it. They state what was measured and detected, never a place or a
 * culprit (docs/claude/explain.md has the wording rules the frontend's words follow): the params
 * are only numbers, the city, the date and a compass point.
 */
export function citySummary(page: SummaryInput): CitySentence[] {
  const level = levelSentence(page);
  if (level === null) return [];
  const { drivers, date } = page;
  const sentences = [level];
  if (!drivers) return sentences;

  if (drivers.originInDataArea === false) {
    sentences.push(sentence('city.summary.outsideArea', { date }));
  } else if (drivers.originInDataArea === true && drivers.upwindFireCount !== null) {
    sentences.push(
      drivers.upwindFireCount > 0
        ? sentence('city.summary.fires', { date, count: drivers.upwindFireCount })
        : sentence('city.summary.noFires', { date }),
    );
  }
  if (drivers.windFrom !== null && drivers.windSpeedKmh !== null) {
    sentences.push(
      sentence('city.summary.wind', {
        date,
        from: drivers.windFrom,
        speed: Math.round(drivers.windSpeedKmh),
      }),
    );
  }
  return sentences;
}

function levelSentence(page: SummaryInput): CitySentence | null {
  const { now } = page;
  if (now !== null) {
    const pm25 = Math.round(now.pm25 * 10) / 10;
    return sentence('city.summary.levelNow', {
      city: page.name,
      pm25,
      band: now.band,
      multiple: whoMultiple(pm25) ?? 0,
    });
  }
  if (page.pm25 === null || page.whoMultiple === null) return null;
  return sentence('city.summary.levelBlend', {
    city: page.name,
    date: page.date,
    pm25: page.pm25,
    ...(typeof page.band === 'number' ? { band: page.band } : {}),
    count: page.stationCount,
    multiple: page.whoMultiple,
  });
}
