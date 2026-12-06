import { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion } from 'motion/react';
import { useTranslation } from 'react-i18next';
import type { StationDayHistory } from '@thailand-aq/types';
import { TWEEN_ENTER } from '@/utils/animation';
import { pm25ToRgb, pm25ToSoftRgb, type RGB } from '@/utils/aqiColors';
import { PCD_BANDS, pm25ToPcdBand } from '@/utils/pcdBands';
import { niceMax } from '@/utils/niceMax';
import { dateLocale } from '@/utils/locale';

/** The bar height the info panel uses, in px */
export const DEFAULT_BAR_H = 72;
// two lines: the weekday, then day/month
export const DAY_LABEL_H = 32;
const HOURS_PER_DAY = 24;

/** A day as its short label, for example 24 Oct */
export function formatDayLabel(isoDate: string, locale: string): string {
  return new Date(isoDate + 'T00:00:00Z').toLocaleDateString(locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/**
 * What a bar needs of a day; a day without readings (readingCount 0) keeps its label, no bar.
 * `variant` places the day in time: over ('past', the default), today so far, which has a strip
 * under it that fills with the day's hours, or a forecast, which is hatched and outlined so it
 * never reads as measured. `band` colours a PCD bar when the safety rule raised it above the band
 * of pm25.
 */
export type PmBarDay = Pick<StationDayHistory, 'date' | 'pm25' | 'readingCount'> & {
  variant?: 'past' | 'today' | 'forecast';
  band?: number;
  /** Hours in the figure: today's so far, or a forecast's (under 24: the rest of the day) */
  hours?: number;
  /** Today: the end of the latest hour in the figure (ISO), for the tooltip */
  asOf?: string;
};

type Tooltip = { value: number; note?: string; x: number; y: number };

function BarTooltip({ value, note, x, y }: Tooltip) {
  return createPortal(
    <div
      className="fixed z-60 pointer-events-none"
      style={{ left: x, top: y, transform: 'translate(-50%, calc(-100% - 6px))' }}
    >
      <motion.div
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: 4 }}
        transition={TWEEN_ENTER}
        className="bg-zinc-950 border border-zinc-800 text-zinc-100 text-[11px] font-semibold tabular-nums px-2 py-1 rounded shadow-lg whitespace-nowrap"
      >
        {Math.round(value)} <span className="font-normal opacity-60">µg/m³</span>
        {note && <div className="font-normal text-zinc-400">{note}</div>}
      </motion.div>
    </div>,
    document.body,
  );
}

/** The fill and the edge colour of a bar */
function barColors(pm25: number, scale: 'epa' | 'pcd', band?: number): [RGB, RGB] {
  if (scale === 'pcd') {
    const { rgb } = (band === undefined ? undefined : PCD_BANDS[band]) ?? pm25ToPcdBand(pm25);
    return [rgb, rgb];
  }
  return [pm25ToSoftRgb(pm25), pm25ToRgb(pm25)];
}

/**
 * A bar per day for PM2.5, coloured by category, with a y-axis, day labels and a value tooltip on
 * hover or tap. The bars are plain markup, so it renders on the server; the tooltip only exists
 * once a pointer has touched a bar.
 */
export function PmBarChart({
  days,
  barHeight = DEFAULT_BAR_H,
  scale = 'epa',
}: {
  days: PmBarDay[];
  /** The colour scale: the map's US EPA, or the Thai PCD scale the public pages use */
  scale?: 'epa' | 'pcd';
  /** Height of the tallest possible bar, in px */
  barHeight?: number;
}) {
  const { t, i18n } = useTranslation();
  const locale = dateLocale(i18n.language);

  function noteFor({ variant, hours, asOf }: PmBarDay): string | undefined {
    // since midnight, not the last 24 h of the hero; and not "today": ISR serves a page for up to
    // an hour, so one built before midnight is read after
    // without asOf (an API from before it sent the day's last hour) the note names no time
    if (variant === 'today') {
      return asOf === undefined
        ? t('pmChart.sinceMidnight')
        : t('pmChart.sinceMidnightTo', { time: formatHourIct(asOf, locale) });
    }
    if (variant !== 'forecast') return undefined;
    return hours !== undefined && hours < HOURS_PER_DAY
      ? t('pmChart.forecastRestOfDay')
      : t('pmChart.forecast');
  }

  const maxPm25 = niceMax(Math.max(...days.map((d) => d.pm25), 1)).max;
  const [tooltip, setTooltip] = useState<Tooltip | null>(null);
  const [activeDate, setActiveDate] = useState<string | null>(null);
  const chartRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!activeDate) return;
    function onTouchStart(e: TouchEvent) {
      if (!chartRef.current?.contains(e.target as Node)) {
        setTooltip(null);
        setActiveDate(null);
      }
    }
    // The tooltip is fixed at viewport coordinates from the tap, so any scroll strands it. Scroll
    // events don't bubble, so listen in the capture phase to catch the panel's own scroll container.
    function dismiss() {
      setTooltip(null);
      setActiveDate(null);
    }
    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('scroll', dismiss, { capture: true, passive: true });
    return () => {
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('scroll', dismiss, { capture: true });
    };
  }, [activeDate]);

  useEffect(() => {
    return () => {
      setTooltip(null);
      setActiveDate(null);
    };
  }, []);

  return (
    <>
      {tooltip && <BarTooltip {...tooltip} />}

      {/* PM2.5 bar chart */}
      <div className="flex items-stretch gap-1">
        <div
          className="flex flex-col justify-between text-[11px] text-zinc-500 font-mono text-right shrink-0"
          style={{ paddingBottom: `${DAY_LABEL_H}px` }}
        >
          <span>{Math.round(maxPm25)}</span>
          <span>0</span>
        </div>
        <div
          ref={chartRef}
          className="flex items-end gap-1.5 flex-1"
          style={{ height: `${barHeight + DAY_LABEL_H}px` }}
        >
          {days.map((day) => {
            const { date, pm25: val, readingCount, variant = 'past', band, hours } = day;
            const barH =
              readingCount > 0 ? Math.max(2, Math.round((val / maxPm25) * barHeight)) : 0;
            const [[sr, sg, sb], [r, g, b]] = barColors(val, scale, band);
            const isActive = activeDate === date;
            const hasData = readingCount > 0;
            const isForecast = variant === 'forecast';
            const edge = `1px ${isForecast ? 'dashed' : 'solid'} rgb(${r},${g},${b})`;
            const fill = isForecast
              ? `repeating-linear-gradient(135deg, rgba(${sr},${sg},${sb},0.45) 0 3px, transparent 3px 7px)`
              : `linear-gradient(to bottom, rgba(${sr},${sg},${sb},0.7), rgba(${sr},${sg},${sb},0.1))`;

            const note = noteFor(day);

            return (
              <div
                key={date}
                className="flex flex-col items-center flex-1 min-w-0"
                onPointerEnter={(e) => {
                  if (e.pointerType !== 'mouse' || !hasData) return;
                  const col = e.currentTarget.getBoundingClientRect();
                  setTooltip({
                    value: val,
                    note,
                    x: col.left + col.width / 2,
                    y: col.top + (barHeight - barH),
                  });
                  setActiveDate(date);
                }}
                onPointerLeave={(e) => {
                  if (e.pointerType !== 'mouse') return;
                  setTooltip(null);
                  setActiveDate(null);
                }}
                onPointerDown={(e) => {
                  if (e.pointerType === 'mouse' || !hasData) return;
                  if (isActive) {
                    setTooltip(null);
                    setActiveDate(null);
                  } else {
                    const col = e.currentTarget.getBoundingClientRect();
                    setTooltip({
                      value: val,
                      note,
                      x: col.left + col.width / 2,
                      y: col.top + (barHeight - barH),
                    });
                    setActiveDate(date);
                  }
                }}
              >
                <div
                  className="relative w-full"
                  style={{
                    height: `${barH}px`,
                    marginTop: `${barHeight - barH}px`,
                    ...(hasData
                      ? {
                          background: fill,
                          borderLeft: edge,
                          borderTop: edge,
                          borderRight: edge,
                          borderRadius: '5px 5px 0 0',
                        }
                      : {}),
                  }}
                >
                  {variant === 'today' && hasData && hours !== undefined && (
                    // the share of the day the figure covers so far
                    <div
                      aria-hidden="true"
                      className="absolute inset-x-0 -bottom-[3px] h-[2px] bg-zinc-700"
                    >
                      <div
                        className="h-full"
                        style={{
                          width: `${Math.min(1, hours / HOURS_PER_DAY) * 100}%`,
                          background: `rgb(${r},${g},${b})`,
                        }}
                      />
                    </div>
                  )}
                </div>
                <span className="mt-1 flex flex-col items-center leading-tight whitespace-nowrap">
                  <span className={`text-[11px] ${hasData ? 'text-zinc-300' : 'text-zinc-500'}`}>
                    {formatWeekday(date, locale)}
                  </span>
                  <span className="text-[10px] text-zinc-500">{formatDayMonth(date)}</span>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** The end of an hour (ISO) as a time in Thailand, for example "13:00 ICT" */
function formatHourIct(iso: string, locale: string): string {
  const time = new Date(iso).toLocaleTimeString(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'Asia/Bangkok',
  });
  return `${time} ICT`;
}

/** The weekday of a day, for example "Wed" */
function formatWeekday(isoDate: string, locale: string): string {
  return new Date(isoDate + 'T00:00:00Z').toLocaleDateString(locale, {
    weekday: 'short',
    timeZone: 'UTC',
  });
}

/** A day as day/month, for example "6/12" */
function formatDayMonth(isoDate: string): string {
  return `${Number(isoDate.slice(8, 10))}/${Number(isoDate.slice(5, 7))}`;
}
