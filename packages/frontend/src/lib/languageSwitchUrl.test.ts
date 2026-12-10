import { describe, it, expect } from 'vitest';
import { isSwitch, languageSwitchUrl } from './languageSwitchUrl';

describe('languageSwitchUrl', () => {
  it('goes through the redirect at / with the chosen language', () => {
    expect(languageSwitchUrl('th', '')).toBe('/?lang=th');
    expect(languageSwitchUrl('en', '')).toBe('/?lang=en');
  });

  it('carries the map position, date and selection along', () => {
    expect(
      languageSwitchUrl('en', '?lat=15.5&lng=101&zoom=5.5&date=2026-10-20&sel=station%3A6123215'),
    ).toBe('/?lang=en&lat=15.5&lng=101&zoom=5.5&date=2026-10-20&sel=station%3A6123215');
  });

  it('keeps the query exactly as it was', () => {
    expect(languageSwitchUrl('th', '?sel=station:1&date=2026-10-20')).toBe(
      '/?lang=th&sel=station:1&date=2026-10-20',
    );
  });

  it('replaces a language already in the query', () => {
    expect(languageSwitchUrl('th', '?lang=en&zoom=5')).toBe('/?lang=th&zoom=5');
  });

  describe('on a page that is not the map', () => {
    it('asks for the same page in English', () => {
      expect(languageSwitchUrl('en', '', '/city/chiang-mai')).toBe(
        '/?lang=en&to=%2Fcity%2Fchiang-mai',
      );
    });

    // TODO(JOO-101): /th/city/[slug] will exist then; this becomes '/?lang=th&to=%2Fth%2Fcity%2Fchiang-mai'
    it('sends Thai to the Thai home page, as there is no Thai city page yet', () => {
      expect(languageSwitchUrl('th', '', '/city/chiang-mai')).toBe('/?lang=th&to=%2Fth%2F');
    });

    it('does the same on the list of cities', () => {
      expect(languageSwitchUrl('en', '', '/city')).toBe('/?lang=en&to=%2Fcity');
    });

    it('switches between the two haze guides', () => {
      expect(languageSwitchUrl('th', '', '/haze-guide')).toBe('/?lang=th&to=%2Fth%2Fhaze-guide');
      expect(languageSwitchUrl('en', '', '/th/haze-guide')).toBe('/?lang=en&to=%2Fhaze-guide');
    });

    it('does not add a target on the map pages', () => {
      expect(languageSwitchUrl('th', '', '/')).toBe('/?lang=th');
      expect(languageSwitchUrl('en', '', '/th/')).toBe('/?lang=en');
    });
  });
});

describe('isSwitch', () => {
  it('is false for the language a map page is already in', () => {
    expect(isSwitch('en', 'en', '/')).toBe(false);
    expect(isSwitch('th', 'th', '/th/')).toBe(false);
  });

  it('is true for the other language', () => {
    expect(isSwitch('th', 'en', '/')).toBe(true);
  });

  it('is false for the language a haze guide is already in', () => {
    expect(isSwitch('th', 'th', '/th/haze-guide')).toBe(false);
    expect(isSwitch('en', 'en', '/haze-guide')).toBe(false);
    expect(isSwitch('en', 'th', '/th/haze-guide')).toBe(true);
  });

  it('is true for English on a city page, which records it over a stored Thai preference', () => {
    expect(isSwitch('en', 'en', '/city/chiang-mai')).toBe(true);
  });
});
