// Health advice per PCD band (JOO-111), for the city pages and the haze guide. Every line quotes or
// shortens an official source; a cell no source covers says so (advice.none) instead of inventing
// advice. The Thai strings are the source text, the English a close translation.
//
// PCD: Air4Thai "ข้อมูลดัชนีคุณภาพอากาศ", Table 1 (general public and sensitive groups per band).
// DoH: กรมอนามัย, "แนวทางการป้องกันและดูแลสุขภาพจากฝุ่นละอองขนาดไม่เกิน 2.5 ไมครอน สำหรับ
// สถานพัฒนาเด็กปฐมวัย" (Dec 2020, updated Jan 2021): Table 1 for children, appendix ข for the clean
// room, appendix ง for masks, and its measures for orange and red for doors and windows. Its band
// limits are PCD's pre-2023 ones; each line is applied to the band of the same colour today
// (advice.dohScaleNote).
import type en from '@/locales/en.json';

export type AdviceKey = Extract<keyof typeof en, `advice.${string}`>;

export type AdviceSourceId = 'pcd' | 'doh' | 'epa' | 'dohSeminar';

export const ADVICE_SOURCES: Record<AdviceSourceId, { url: string; labelKey: AdviceKey }> = {
  pcd: { url: 'https://air4thai.pcd.go.th/webV3/#/AQIInfo', labelKey: 'advice.source.pcd' },
  doh: {
    url: 'https://hia.anamai.moph.go.th/web-upload/12xb1c83353535e43f224a05e184d8fd75a/m_magazine/35644/2924/file_download/afa9e7cdcb54dd9be0b2cb3d7bb1abfe.pdf',
    labelKey: 'advice.source.doh',
  },
  // the haze guide only: masks that do not protect, and none for children under 2
  epa: {
    url: 'https://www.epa.gov/wildfires/reduce-your-smoke-exposure',
    labelKey: 'advice.source.epa',
  },
  // the haze guide's FAQ only: speakers' views at a DoH seminar, not DoH guidance
  dohSeminar: {
    url: 'https://hia.anamai.moph.go.th/web-upload/12xb1c83353535e43f224a05e184d8fd75a/m_magazine/35644/6057/file_download/ec571d48c34f21b70c2bf8e6517f791b.pdf',
    labelKey: 'advice.source.dohSeminar',
  },
};

export type AdviceCardId = 'exercise' | 'mask' | 'windows' | 'kids';

export interface AdviceLine {
  /** Who the line is for: an advice.group.* key */
  group: AdviceKey;
  text: AdviceKey;
}

export interface AdviceCard {
  id: AdviceCardId;
  titleKey: AdviceKey;
  lines: AdviceLine[];
  /** Empty when no source covers the band (the card then says advice.none) */
  sources: AdviceSourceId[];
  note?: AdviceKey;
}

const NONE: AdviceLine[] = [{ group: 'advice.group.everyone', text: 'advice.none' }];
const WHICH_MASK: AdviceLine = { group: 'advice.group.whichMask', text: 'advice.mask.which' };

// Indexed by PCD band: 0 = Excellent … 4 = Very unhealthy
const EXERCISE: AdviceLine[][] = [
  [{ group: 'advice.group.everyone', text: 'advice.exercise.b0.everyone' }],
  [
    { group: 'advice.group.general', text: 'advice.exercise.b1.general' },
    { group: 'advice.group.sensitive', text: 'advice.exercise.b1.sensitive' },
  ],
  [
    { group: 'advice.group.general', text: 'advice.exercise.b2.general' },
    { group: 'advice.group.sensitive', text: 'advice.exercise.b2.sensitive' },
  ],
  [
    { group: 'advice.group.general', text: 'advice.exercise.b3.general' },
    { group: 'advice.group.sensitive', text: 'advice.exercise.b3.sensitive' },
  ],
  [
    { group: 'advice.group.everyone', text: 'advice.exercise.b4.everyone' },
    { group: 'advice.group.chronic', text: 'advice.exercise.b4.chronic' },
  ],
];

// PCD says nothing about masks below Moderate, and nothing for most people at Moderate
const MASK: AdviceLine[][] = [
  NONE,
  NONE,
  [
    { group: 'advice.group.general', text: 'advice.none' },
    { group: 'advice.group.sensitive', text: 'advice.mask.outdoors' },
    WHICH_MASK,
  ],
  [
    { group: 'advice.group.general', text: 'advice.mask.outdoors' },
    { group: 'advice.group.sensitive', text: 'advice.mask.outdoors' },
    WHICH_MASK,
  ],
  [{ group: 'advice.group.everyone', text: 'advice.mask.ifOutdoors' }, WHICH_MASK],
];

// DoH ties its measures to orange and red
const WINDOWS_ORANGE_RED: AdviceLine[] = [
  { group: 'advice.group.general', text: 'advice.windows.close' },
  { group: 'advice.group.sensitive', text: 'advice.windows.cleanRoom' },
];
const WINDOWS: AdviceLine[][] = [NONE, NONE, NONE, WINDOWS_ORANGE_RED, WINDOWS_ORANGE_RED];

const KIDS: AdviceLine[][] = [
  [{ group: 'advice.group.children', text: 'advice.kids.normal' }],
  [
    { group: 'advice.group.children', text: 'advice.kids.normal' },
    { group: 'advice.group.childrenIll', text: 'advice.kids.b1.ill' },
  ],
  [
    { group: 'advice.group.children', text: 'advice.kids.b2.all' },
    { group: 'advice.group.childrenIll', text: 'advice.kids.b2.ill' },
  ],
  [
    { group: 'advice.group.children', text: 'advice.kids.b3.all' },
    { group: 'advice.group.childrenIll', text: 'advice.kids.b3.ill' },
  ],
  [{ group: 'advice.group.children', text: 'advice.kids.b4.all' }],
];

const VERDICTS: AdviceKey[] = [
  'advice.verdict.0',
  'advice.verdict.1',
  'advice.verdict.2',
  'advice.verdict.3',
  'advice.verdict.4',
];

/** The four advice cards for a PCD band index (0–4; out-of-range values are clamped). */
export function adviceForBand(band: number): AdviceCard[] {
  const b = clampBand(band);
  const mask = MASK[b];
  const hasWindowsAdvice = WINDOWS[b] !== NONE;
  return [
    { id: 'exercise', titleKey: 'advice.card.exercise', lines: EXERCISE[b], sources: ['pcd'] },
    {
      id: 'mask',
      titleKey: 'advice.card.mask',
      lines: mask,
      sources: mask === NONE ? [] : ['pcd', 'doh'],
    },
    {
      id: 'windows',
      titleKey: 'advice.card.windows',
      lines: WINDOWS[b],
      sources: hasWindowsAdvice ? ['doh'] : [],
      // DoH's orange and red measures, applied by colour to today's bands (ADR 0009)
      ...(hasWindowsAdvice && { note: 'advice.dohScaleNote' as const }),
    },
    {
      id: 'kids',
      titleKey: 'advice.card.kids',
      lines: KIDS[b],
      sources: ['doh'],
      note: 'advice.dohScaleNote',
    },
  ];
}

/** The one-line verdict under the hero's number: PCD's general-public line, shortened. */
export function verdictKey(band: number): AdviceKey {
  return VERDICTS[clampBand(band)];
}

function clampBand(band: number): number {
  return Math.min(Math.max(Math.round(band), 0), VERDICTS.length - 1);
}
