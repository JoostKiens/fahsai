# ADR 0001 — Ingest schedule: single-pass CAMS, two-pass OpenAQ

**Date:** 2026-05-17  
**Status:** Accepted

## Context

The `latest-date` gate requires three data sources to be complete for a UTC calendar date D before the UI shows it: CAMS PM2.5 grid (≥ 4,000 rows), fire points (≥ 1), and OpenAQ measurements (≥ 1).

Fire points for D are available by 10:00 UTC D. The bottleneck is OpenAQ measurements: BKK day D closes at 16:59 UTC D, after which OpenAQ needs time to finalise daily averages. The original single-pass schedule (`0 1 * * *` for AQ grid, `0 4 * * *` for measurements, both fetching yesterday) made D's data visible from 04:30 UTC D+1 = **11:30 BKK D+1** — too late for morning visitors.

The goal is to make yesterday's complete data visible by **07:00 BKK** (00:00 UTC).

## Decision

**CAMS PM2.5 grid (`cams-ingest`) — single pass at `0 23 * * *`**

Fetches today's UTC date via `ingest-cams-today.ts`. By 23:00 UTC the BKK day has closed 6 hours earlier and all CAMS model runs (00Z, 06Z, 12Z, 18Z) are complete. A second pass would be wasteful: CAMS is a deterministic model so the grid values for a given date do not change between runs, and the AQ API counts each of 4,599 grid points as one call (free-tier limit: 10,000/day). Two passes would consume 9,198/10,000 calls leaving no retry headroom.

**OpenAQ measurements (`station-readings-ingest`) — two passes**

| Pass   | Time (UTC)         | Target date   | Purpose                                                                                    |
| ------ | ------------------ | ------------- | ------------------------------------------------------------------------------------------ |
| Pass 1 | `0 23 * * *` on D  | D (today)     | Optimistic early write; makes data visible by ~23:30 UTC (06:30 BKK)                       |
| Pass 2 | `0 4 * * *` on D+1 | D (yesterday) | Safety net; overwrites any partial averages Pass 1 wrote before slow stations had reported |

Pass 1 uses `ingest-station-readings-today.ts` (explicit today date). Pass 2 uses the existing `ingest-station-readings.ts` (defaults to yesterday). The upsert uses `ignoreDuplicates: false` so Pass 2 always overwrites Pass 1 values with the fully-finalised daily average.

Unlike CAMS, OpenAQ daily averages are computed from station readings that trickle in — a value written at 23:00 UTC may be based on fewer hours than the finalized value available at 04:00 UTC D+1.

## Trade-offs considered

**Two passes for CAMS (rejected):** Would consume 92% of the Open-Meteo AQ API daily quota with no data-quality benefit, since CAMS values are deterministic per date.

**Single pass for OpenAQ at 23:00 UTC (rejected):** Simpler, but slow-reporting stations would be permanently missed with no correction path.

**Single pass for both at 04:00 UTC next day (status quo):** Reliable but data visible from 11:30 BKK — too late for morning visitors.

## Consequences

- `ingest-cams-today.ts` and `ingest-station-readings-today.ts` wrapper scripts added to `src/scripts/`.
- Railway: old `cams-ingest` cron (`0 1 * * *`) replaced by single `0 23 * * *` entry.
- Railway: `station-readings-ingest` gets a new `0 23 * * *` pass 1 entry; existing `0 4 * * *` becomes pass 2.
- Weather-ingest runs at `0 2 * * *` fetching yesterday; fallback at `0 5 * * *`. Moved from `0 8 * * *` so data is available by ~09:10 BKK instead of ~15:10 BKK. ERA5 archive API has a 5-day lag so data is from Open-Meteo's forecast API (NWP model, initialized from real observations) — never re-fetched with ERA5.
- CLAUDE.md cron table must stay in sync with the actual Railway schedule.

## Addendum (2026-10-05): failure handling in `station-readings-ingest`

Both passes run the same script, which used to throw on any non-429/404 HTTP error and only wrote to Supabase after fetching every sensor, so one OpenAQ 500 at sensor 471/708 lost the whole run.

Now a sensor that still fails after retries (network error, 429, 5xx) is skipped and counted. The run writes everything it collected, then exits non-zero only if more than **5%** of queried sensors failed (`MAX_FAILED_SENSOR_RATIO`), or if 5 sensors failed in a row (`CONSECUTIVE_FAILURE_ABORT`, a circuit breaker for outages and exhausted quota). 5% is a starting point (about 35 of ~700 sensors); revisit it with a few weeks of `N/M sensors failed` log lines. Details: `docs/claude/architecture.md`, "station-readings-ingest failure handling".

This does not change the two-pass schedule. Whether pass 2 (and the CAMS/weather fallback crons) should exist at all is tracked in JOO-86.

## Addendum (2026-10-06): schedule as currently deployed

Details above that have since changed (the decision itself, single-pass CAMS and two-pass OpenAQ, still stands):

- The `ingest-cams-today.ts` and `ingest-station-readings-today.ts` wrapper scripts no longer exist. Pass 1 now runs `ingest-station-readings.ts --today` (`railway:ingest:station-readings:today`), and CAMS runs `ingest-cams.ts` (`railway:ingest:cams:today`).
- CAMS also has a fallback cron, `ingest-cams-today-fallback.ts` at `0 1 * * *`, which re-ingests yesterday if `cams_grid` has fewer than 4,000 rows. It later moved to `0 3 * * *`, so it stays clear of the weather job and its fallback (ADR 0008).
- The weather-ingest fallback runs at `0 4 * * *`, not `0 5 * * *`.
- The `latest-date` gate now also requires weather (`weather_readings` ≥ 4,000 rows), so it checks four sources, not three.
- The schedule lives in `.railway/railway.ts` (Railway Infrastructure as Code); the cron table is in `docs/claude/architecture.md`, not CLAUDE.md.

## Addendum (2026-11-02): weather ingest moved to 00:00 UTC

This supersedes the weather times above (`0 2 * * *`, fallback `0 5`, later `0 4`). The `latest-date` gate waits for weather, and weather ran at `0 2 * * *`, so yesterday only appeared at about 09:10 BKK and the ~07:00 goal of this ADR was missed (JOO-119). Weather now runs at `0 0 * * *` and its fallback at `0 2 * * *`, so on a clean run yesterday appears at about 07:10 BKK.

- The ingest still targets the Bangkok calendar day before the one at run time. At 00:00 UTC that is the day that ended at 17:00 UTC, the same date the 02:00 run fetched, from the same Open-Meteo archive endpoint (which fills recent days from forecast models).
- Checked before moving: a full-grid fetch at 23:30 UTC for 2026-10-31 was identical to what the 02:00 run stored (all 4,599 points, every field). A fetch 14 hours after the 02:00 run for 2026-10-29 was also identical, so the archive does not revise these values within a day.
- Not earlier than 00:00: Open-Meteo counts each location as a call (600/min, 5,000/hour, 10,000/day, per IP), so the weather grid costs 4,599 calls, as much as CAMS at 23:00. Sharing CAMS's hour would hit the hourly limit; sharing its UTC day would leave no room for a retry. Open-Meteo doesn't document how a multi-location request counts or when the limits reset; the per-location count is from our production 429s on 2026-11-02, and the reset times are assumed to be the clock hour and UTC midnight.
- Superseded by [ADR 0008](0008-cams-from-copernicus-ads.md): CAMS no longer uses Open-Meteo, so the "not earlier than 00:00" limit above is gone and weather now runs at `0 23 * * *`.
- The weather batches were 5 s apart, which hit the minutely limit every few batches. They are now 35 s apart, like CAMS, so a run takes about 10 minutes.
- A 429 or a timeout still delays the day: `pRetry` re-fetches the whole grid, and an hourly 429 waits 65 minutes. The fallback stays 2 hours after the primary so it rarely starts while the primary is still waiting.

## Addendum (2026-12-31): second weather fallback at 05:00 UTC

The weather fallback now runs at `0 2,5 * * *`. On 2026-12-30 the 23:00 run hit Open-Meteo's daily limit and the 02:00 fallback timed out twice, so the day stayed empty until a manual rerun. Yesterday's weather is only fetched by these jobs, so a day that both miss is never filled.

- The 05:00 run skips the ingest if the day already has at least 4,000 rows.
- 05:00 is clear of the CAMS fallback (03:00), which also uses Open-Meteo's per-IP hourly limit, and a normal run of about 10 minutes ends before `pipeline-health` at 06:00.
- If weather and CAMS both fail, the 02:00, 03:00 and 05:00 runs together can need more than the 10,000 calls a day. Then the 05:00 run fails as it would have without this change.
