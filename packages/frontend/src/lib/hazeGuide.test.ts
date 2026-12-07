import { describe, it, expect } from 'vitest';
import { bandRange } from './hazeGuide';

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
