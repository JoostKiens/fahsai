# ADR 0009 — Apply the DoH advice to today's PCD bands by colour

**Date:** 2026-12-10
**Status:** Accepted

## Context

The health advice on the city pages and the haze guide (JOO-111) quotes two official Thai sources:

- PCD, Air4Thai Table 1: advice for most people and for sensitive groups, per band of today's scale.
- The Department of Health (DoH) guide for early-childhood centres (December 2020, updated
  January 2021): advice for children per band (its Table 1), the clean room (appendix ข) and masks
  (appendix ง). PCD's advice says nothing about children, windows or masks by type; only DoH does.

The DoH guide uses PCD's band limits from before July 2023:

| Colour | DoH guide (µg/m³) | PCD since 3 July 2023 (µg/m³) |
| ------ | ----------------- | ----------------------------- |
| Blue   | 0–25              | 0–15.0                        |
| Green  | 26–37             | 15.1–25.0                     |
| Yellow | 38–50             | 25.1–37.5                     |
| Orange | 51–90             | 37.6–75.0                     |
| Red    | 91 and above      | 75.1 and above                |

The five names and colours did not change; the limits moved down. We found no DoH update that uses
the new limits (a January 2026 DoH seminar report mentions "new standards" but has no band table).

## Decision

Each DoH line applies to the band of the same colour on today's scale. The site shows one scale
only, so a reader at "Unhealthy (orange)" gets DoH's orange advice. Wherever DoH advice appears,
the page says so in a visible note (`advice.dohScaleNote`): the DoH guide uses PCD's earlier limits,
and the advice is for the band of the same colour.

## Alternatives considered

- **Band by the DoH limits.** The children's card would then disagree with the badge next to it: a
  reading of 45 µg/m³ is orange on the badge and yellow for DoH. Two scales on one page is what the
  PCD-only rule for public pages (see `docs/claude/frontend.md`) exists to prevent.
- **Leave DoH out.** Children, windows and masks would all show "No official advice", the parts
  parents most need.
- **Write our own advice for the new limits.** Every line must come from an official source; this
  would be advice with none.

## Consequences

- The DoH advice now applies at lower concentrations than DoH wrote it for, so it errs on the side of
  caution: orange advice starts at 37.6 µg/m³ instead of 51.
- When DoH publishes advice for the 2023 scale, replace the `advice.kids.*`, `advice.windows.*` and
  mask strings, and drop the note.
