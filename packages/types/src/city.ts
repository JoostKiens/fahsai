/** One city in the list the city pages are built from. */
export interface CityListItem {
  slug: string;
  name: string;
  country: string;
}

/** One city in the city list, with the figure its page headlines */
export interface CityIndexItem extends CityListItem {
  /** The page's headline: the mean of the last 24 h of blends, else the day figure; or null */
  pm25: number | null;
  /** PCD band index of pm25, 0 = Excellent … 4 = Very unhealthy, after the safety rule; null too */
  band: number | null;
}

/** The city list; `complete` is false when a city's figure could not be read */
export interface CityIndex {
  data: CityIndexItem[];
  complete: boolean;
}

export interface CityStationDay {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** The station's mean PM2.5 for the day (µg/m³), null when it has no reading that day */
  pm25: number | null;
  readingCount: number;
}

export interface CityTrendDay {
  date: string;
  /** 'today': the day still going on, its mean so far; absent before JOO-148 */
  kind?: 'past' | 'today';
  /**
   * The mean of the day's hourly blends when at least 18 hours are stored (6 for today); otherwise
   * null
   */
  pm25: number | null;
  /**
   * The most stations any hour's blend used, after co-located stations are merged and outliers
   * dropped; 0 on a day without a figure
   */
  stationCount: number;
  /** Hourly blends in the day's mean; absent on a day without a figure */
  hours?: number;
  /** The stations' mean share of the day's blends, 0 to 1; absent on a day without a figure */
  stationWeight?: number;
  /**
   * PCD band index, after the safety rule (it can be worse than the band of pm25); absent on a day
   * without a figure
   */
  band?: number;
  /** The end of the latest hour in the day's mean (ISO); absent on a day without a figure */
  until?: string;
}

import type { BaselineCategory } from './baseline';

/** What the day's trajectory and fires say; null on the page when it could not be computed */
export interface CityDrivers {
  /** False when the air's path went outside the area the data covers; null when not known */
  originInDataArea: boolean | null;
  /** Fires detected along the path; null when the path left the data area or is not known */
  upwindFireCount: number | null;
  windSpeedKmh: number | null;
  /** The compass point the wind came from, for example NNE */
  windFrom: string | null;
  camsPm25: number | null;
  /** How the reading compares with the season; null when it is normal or the data is thin */
  baselineCategory: Exclude<BaselineCategory, 'normal'> | null;
  representativeStationId: string;
}

/** A nearby city with the figure its own page headlines */
export interface CityNearby {
  slug: string;
  name: string;
  pm25: number | null;
  /** PCD band index of pm25, after the safety rule; null with pm25; absent before JOO-148 */
  band?: number | null;
}

/** One sentence of a city page's summary: an i18n key and the values to put in it */
export interface CitySentence {
  key: string;
  params: Record<string, string | number>;
}

/** The latest hourly blend the headline value ends with */
export interface CityNowLatest {
  /** End of the hour (ISO), as OpenAQ stamps it: 12:00 covers 11:00–12:00 */
  validAt: string;
  pm25: number;
  /** Stations in the blend, after merging co-located ones and dropping outliers */
  stationCount: number;
  /** The stations' share of the blend, 0 to 1; the rest is CAMS */
  stationWeight: number;
  camsPm25: number | null;
  /** The stations left out as faulty; absent before JOO-148 */
  excludedStationIds?: string[];
}

/** The modelled value close to now: stations and CAMS, blended every hour */
export interface CityNow {
  /** Mean of the hourly blends over the last 24 h (µg/m³) */
  pm25: number;
  /** PCD band index, 0 = Excellent … 4 = Very unhealthy, after the safety rule */
  band: number;
  /** The safety rule raised the band to the band of the stations' median */
  isBandRaised: boolean;
  /** Hourly values in the mean, up to 24 */
  hours: number;
  latest: CityNowLatest;
}

/** One Bangkok day of the forecast */
export interface CityForecastDay {
  /** YYYY-MM-DD, Bangkok time */
  date: string;
  /** Mean of the anchored hourly forecast (µg/m³) */
  pm25: number;
  /** PCD band index of pm25, 0 = Excellent … 4 = Very unhealthy */
  band: number;
  /** Forecast hours in the mean: fewer for today, which only counts the hours still to come */
  hours: number;
}

/** CAMS forecast scaled to the latest hourly blend: a model estimate */
export interface CityForecast {
  /** The blend hour it is anchored to (ISO) */
  issuedAt: string;
  /** blend / CAMS for that hour, clamped to 0.5–2 */
  factor: number;
  /** Today (if any hours are left), then the next days, in order */
  days: CityForecastDay[];
}

/** A station's latest measured hourly value */
export interface CityStationHour {
  id: string;
  name: string;
  pm25: number;
  /** End of the measured hour (ISO) */
  measuredAt: string;
}

/** Always 'blend' since JOO-148; 'stations' (the stations' median) is no longer sent */
export type CityPm25Source = 'blend' | 'stations';

export interface CityPage extends CityListItem {
  lat: number;
  lng: number;
  /** The map zoom the "open in map" link uses */
  zoom: number;
  /** The footprint: stations within this distance of the centre (km) count for the city */
  radiusKm: number;
  /** The Bangkok day all figures are for (the newest complete day) */
  date: string;
  /**
   * The day's figure, as in the trend: the mean of the day's hourly blends when at least 18 hours are
   * stored; otherwise null
   */
  pm25: number | null;
  /** PCD band index of pm25, after the safety rule; null with pm25; absent before JOO-148 */
  band?: number | null;
  /** Where pm25 comes from; absent on pages built before it existed, which were all 'stations' */
  pm25Source?: CityPm25Source;
  /** As CityTrendDay.stationCount for the same day */
  stationCount: number;
  stations: CityStationDay[];
  /** The seven calendar days before today (Bangkok), oldest first, then today so far */
  trend: CityTrendDay[];
  drivers: CityDrivers | null;
  /** Dated, neutral sentences about the day; empty when no station reported */
  summary: CitySentence[];
  nearby: CityNearby[];
  /** pm25 divided by the WHO 24-hour guideline, to one decimal; null when pm25 is null */
  whoMultiple: number | null;
  /** The modelled value close to now; null before the first hourly blend or when it can't be read */
  now: CityNow | null;
  /** The latest measured hourly value of each station that reported in the last 2 h, nearest first */
  measured: CityStationHour[];
  /** The forecast issued in the last 2 h; null when there is none */
  forecast: CityForecast | null;
}
