import type { Meta, StoryObj } from '@storybook/react-vite';
import type { StationDayHistory } from '@thailand-aq/types';
import { expect, within } from 'storybook/test';
import historyResponse from './fixtures/2026-10-24/history-saraphi.json';
import { PmBarChart, type PmBarDay } from './PmBarChart';

const saraphiWeek: StationDayHistory[] = historyResponse.days;

const meta = {
  component: PmBarChart,
  args: { days: saraphiWeek },
} satisfies Meta<typeof PmBarChart>;

export default meta;
type Story = StoryObj<typeof meta>;

// The info panel's content width and bar height.
export const Panel: Story = {
  decorators: [
    (Story) => (
      <div className="w-80">
        <Story />
      </div>
    ),
  ],
};

// The city page's chart: taller bars, in the page's content width.
export const CityPage: Story = {
  args: { barHeight: 140 },
  decorators: [
    (Story) => (
      <div className="w-[560px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvas, userEvent }) => {
    const [lastBarLabel] = canvas.getAllByText('24 Oct');
    await userEvent.hover(lastBarLabel);
    await expect(await within(document.body).findByText('22')).toHaveTextContent('22 µg/m³');
  },
};

// The city page's week since JOO-148: seven past days, today so far, then two forecast days.
// 30 Nov is raised by the safety rule: its number is the blend (24), its colour the stations' band.
// Today has 21 of its 24 hours, to 21:00 ICT: the strip under it is that share of the day.
const cityWeek: PmBarDay[] = [
  { date: '2026-11-29', pm25: 24.4, readingCount: 101 },
  { date: '2026-11-30', pm25: 24, readingCount: 101, band: 2 },
  { date: '2026-12-01', pm25: 30.6, readingCount: 101 },
  { date: '2026-12-02', pm25: 32.1, readingCount: 101 },
  { date: '2026-12-03', pm25: 33, readingCount: 101 },
  { date: '2026-12-04', pm25: 24.7, readingCount: 101 },
  { date: '2026-12-05', pm25: 31, readingCount: 101 },
  {
    date: '2026-12-06',
    pm25: 39.4,
    readingCount: 101,
    variant: 'today',
    hours: 21,
    asOf: '2026-12-06T14:00:00Z',
  },
  { date: '2026-12-07', pm25: 23, readingCount: 1, variant: 'forecast', hours: 24 },
  { date: '2026-12-08', pm25: 25.4, readingCount: 1, variant: 'forecast', hours: 24 },
];

export const CityWithForecast: Story = {
  args: { days: cityWeek, barHeight: 140, scale: 'pcd' },
  decorators: [
    (Story) => (
      <div className="w-[560px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvas, userEvent }) => {
    await userEvent.hover(canvas.getByText('6'));
    await expect(
      await within(document.body).findByText('So far, to 21:00 ICT'),
    ).toBeInTheDocument();
    await userEvent.hover(canvas.getByText('7'));
    await expect(await within(document.body).findByText('Forecast')).toBeInTheDocument();
  },
};

// Before 06:00 Bangkok time today has too few hours for a figure: it shows the forecast for the
// hours left instead.
export const CityEarlyMorning: Story = {
  args: {
    days: cityWeek.map((day): PmBarDay =>
      day.variant === 'today'
        ? { date: day.date, pm25: 36, readingCount: 1, variant: 'forecast', hours: 19 }
        : day,
    ),
    barHeight: 140,
    scale: 'pcd',
  },
  decorators: CityWithForecast.decorators,
  play: async ({ canvas, userEvent }) => {
    await userEvent.hover(canvas.getByText('6'));
    await expect(
      await within(document.body).findByText('Forecast for the rest of the day'),
    ).toBeInTheDocument();
  },
};

// Ten bars on a phone: the labels give the day, and the month where it changes.
export const CityWithForecastMobile: Story = {
  args: { days: cityWeek, barHeight: 140, scale: 'pcd' },
  decorators: [
    (Story) => (
      <div className="w-[328px]">
        <Story />
      </div>
    ),
  ],
  play: async ({ canvas }) => {
    await expect(canvas.getByText('29 Nov')).toBeVisible();
    await expect(canvas.getByText('1 Dec')).toBeVisible();
    await expect(canvas.getByText('30')).toBeVisible();
  },
};

// Eight bars on a phone, when no forecast was issued: the labels give the day, as with ten.
export const CityWithoutForecastMobile: Story = {
  args: {
    days: cityWeek.filter((day) => day.variant !== 'forecast'),
    barHeight: 140,
    scale: 'pcd',
  },
  decorators: CityWithForecastMobile.decorators,
  play: async ({ canvas }) => {
    await expect(canvas.getByText('29 Nov')).toBeVisible();
    await expect(canvas.getByText('30')).toBeVisible();
  },
};
