// @vitest-environment node
// A node environment has no `document`, like Astro's server render.
import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import { I18nextProvider } from 'react-i18next';
import { createI18n } from '@/i18n-instance';
import { PmBarChart, type PmBarDay } from './PmBarChart';

const DAYS = [
  { date: '2026-11-01', pm25: 26, readingCount: 3 },
  { date: '2026-11-02', pm25: 0, readingCount: 0 },
  { date: '2026-11-03', pm25: 11, readingCount: 2 },
];

function render(barHeight?: number, scale?: 'epa' | 'pcd', days: PmBarDay[] = DAYS): string {
  return renderToString(
    <I18nextProvider i18n={createI18n('en')}>
      <PmBarChart days={days} barHeight={barHeight} scale={scale} />
    </I18nextProvider>,
  );
}

describe('PmBarChart on the server', () => {
  it('renders the day labels and the y-axis in the HTML', () => {
    const html = render();

    expect(html).toContain('>Sun<'); // 1 Nov 2026
    expect(html).toContain('>1/11<');
    expect(html).toContain('>3/11<');
    expect(html).toContain('>30<'); // niceMax of 26
    expect(html).not.toContain('µg/m³'); // the tooltip only exists after a pointer touches a bar
  });

  it('draws a bar only for a day with readings', () => {
    expect(render().match(/border-radius:5px 5px 0 0/g)).toHaveLength(2);
  });

  it('colours by US EPA unless asked for the PCD scale', () => {
    expect(render()).toContain('rgb(240,210,50)'); // 26 µg/m³: EPA Moderate
    const pcd = render(undefined, 'pcd');
    expect(pcd).toContain('rgb(255,255,0)'); // 26: PCD Moderate
    expect(pcd).toContain('rgb(59,204,255)'); // 11: PCD Excellent
    expect(pcd).not.toContain('rgb(240,210,50)');
  });

  it('colours a PCD bar by the band it is given, which the safety rule can raise', () => {
    const html = renderToString(
      <I18nextProvider i18n={createI18n('en')}>
        <PmBarChart
          days={[{ date: '2026-11-01', pm25: 30, readingCount: 1, band: 3 }]}
          scale="pcd"
        />
      </I18nextProvider>,
    );
    expect(html).toContain('rgb(255,162,0)'); // PCD Unhealthy, not the Moderate of 30
  });

  it('is 72 px tall by default and takes its height from barHeight', () => {
    expect(render()).toContain('height:104px'); // 72 + the day labels
    expect(render(140)).toContain('height:172px');
  });

  describe('the city page week, with today and the forecast', () => {
    const WEEK: PmBarDay[] = [
      { date: '2026-11-30', pm25: 20, readingCount: 9, band: 3 },
      { date: '2026-12-01', pm25: 20, readingCount: 9, variant: 'today' },
      { date: '2026-12-02', pm25: 20, readingCount: 1, variant: 'forecast' },
    ];

    it('colours a bar by the band it is given, which the safety rule can raise', () => {
      expect(render(undefined, 'pcd', WEEK)).toContain('rgb(255,162,0)'); // PCD Unhealthy
    });

    it('hatches and dashes a forecast bar, so it never reads as measured', () => {
      const html = render(undefined, 'pcd', WEEK);
      expect(html).toContain('repeating-linear-gradient');
      expect(html).toContain('dashed');
    });

    it('puts a strip under today that fills with its hours, and no label', () => {
      const html = render(undefined, 'pcd', [
        { date: '2026-12-01', pm25: 20, readingCount: 1, variant: 'today', hours: 6 },
      ]);
      expect(html).toContain('width:25%');
      expect(html).not.toContain('so far');
    });

    it('leaves a chart without today or a forecast as it was: no strip, no dashes', () => {
      const html = render();
      expect(html).not.toContain('dashed');
      expect(html).not.toContain('width:');
    });
  });
});
