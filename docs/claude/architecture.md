# Architecture — data sources, ingestion, API routes

## Architecture principle

**The frontend never calls third-party APIs directly.** All external data is fetched
by backend scheduled jobs, stored in Supabase and/or cached in Redis, and served to
the frontend through our own Fastify API. This decouples the UI from rate limits and
keeps API keys server-side.

---

## Data sources and ingestion

### NASA FIRMS — active fire points (VIIRS)

- Source: `https://firms.modaps.eosdis.nasa.gov/api/area/csv/{MAP_KEY}/VIIRS_NOAA21_NRT/{bbox}/1/{date}`
  (switched from Suomi-NPP to NOAA-21 in migration 019; existing SNPP rows were dropped)
- Bounding box: `89,1,114,30` — matches viewport MAX_BOUNDS (covers Myanmar, Thailand, Laos,
  Cambodia, Vietnam, Malaysia, and partial India/China/Bangladesh)
- Schedule: twice daily (0 10,23 \* \* \*) — last satellite pass lands ~06:12 UTC, usually in
  DB by ~09:00 UTC. The 23:00 run re-fetches the same date for days FIRMS publishes late.
  Fires don't gate `/api/latest-date`: 0 detections can be a real day (rain, cloud cover)
- Daytime detections only (`daynight = 'D'`): the ~18 UTC night pass is filtered out at ingest.
  This is for consistency (the dataset has always been the morning pass, and fire pressure /
  `/api/explain` counts are calibrated on it), not because night detections are bad data.
- Storage: Supabase `fire_points` table (plain `lat`/`lng` columns — the PostGIS `location`
  geography column was dropped in migration 020, and the `postgis` extension itself in 021)
- Cache: Redis `fires:date:{date}` TTL 7d
- License: NASA open data, no redistribution restrictions
- Key field: `frp` (Fire Radiative Power in MW) — use to scale point size in the UI

### OpenAQ — PM2.5 station readings

- Source: OpenAQ v3 API `https://api.openaq.org/v3/`
- Endpoints:
  - `/v3/locations` — monthly station sync, populates `pm25_sensor_ids`; `datetimeLast` is used only to skip stale locations
  - `/v3/sensors/{id}/hours/daily` — daily averages per sensor; `/days` endpoint is confirmed
    broken (ignores date filters); `/hours/daily` requires local timezone offset in datetime params
- Parameters: `pm25` only
- Schedule: two-pass daily (see ingestion jobs below)
- Storage: Supabase `stations` + `station_readings` tables
- Cache: Redis `station-readings:latest:{param}:{date|current}` TTL 7d
- License: CC BY 4.0 — attribution required in UI
- Note: check the `attribution` field in API responses — some Thai stations have their own requirements

### Open-Meteo — weather grid

- Source: `https://api.open-meteo.com/v1/forecast` (today) /
  `https://archive-api.open-meteo.com/v1/archive` (past dates)
- A batch that times out is retried after a 35 s pause, but the whole run gets only one such
  retry, shared by every attempt of the run: a second stalled batch fails the run and the 02:00
  or 05:00 UTC fallback fills the day. For a day up to 2 days old the retry goes to the forecast
  endpoint, so one stored day can mix sources; the log line says `retrying on api.open-meteo.com`. Older days retry
  on the archive endpoint.
- Rate-limit visibility: every successful Open-Meteo batch logs the budget of the current minute:
  `[openmeteo] weather batch rate limit: cost=300.0 remaining=300.0 limit=600.0 window_s=60`
  (`n/a` for a header the response lacks; the 429 path logs all headers instead). A first batch that
  starts below the full 600 means other traffic uses our IP. Each weather and CAMS job logs
  `[egress-ip] <address>` once at the start, without waiting for it. The hour and day counters are
  fixed windows (they reset at the clock hour and the day boundary, assumed UTC), per IP. With CAMS
  on the Copernicus ADS a clean day is 4,599 of 10,000 calls (weather only). A run of the
  Open-Meteo CAMS fallback adds another 4,599 (9,198 on a day when both run). An hour with one run
  leaves 401 of 5,000.
- Parameters:
  - Hourly snapshot at 07:00 UTC (14:00 BKK): `wind_speed_10m`, `wind_direction_10m`, `relative_humidity_2m`
  - Daily aggregate: `precipitation_sum`
- No API key required
- Grid: 0.4° spacing over bbox `[89,1,114,30]` → 63 × 73 = 4,599 points per date.
  Fetched in 16 batches of ≤300 with 35 s between batches (~10 min total).
  Batch size capped at 300 — payload grows linearly; 500 caused 413 errors (confirmed May 2026).
  Free tier counts each location as a call (600/min, 5,000/hour, 10,000/day, per IP), so a run
  costs 4,599 calls, as did the CAMS grid when it came from Open-Meteo (seen in production 429s,
  2026-11-02).
  429 backoff: 65 s for minutely, 65 min for hourly, abort with exit code 1 for daily.
- Schedule: daily (0 0 \* \* \* UTC)
- Storage:
  - Supabase `weather_readings` (persistent, 140-day retention) + Redis `weather:{date}` TTL 7d
    and `weather:wind:{date}` TTL 7d. Ingest writes to both. Wind route checks Redis first;
    on miss reads from Supabase. ERA5 reanalysis (CDS API) is used to backfill dates prior to
    the weather-ingest cron start date — all data (Open-Meteo + ERA5) is stored at 0.4°
    resolution. Run: `pnpm --filter backend run backfill:weather -- --start=YYYY-MM-DD --end=YYYY-MM-DD`
  - Supabase `station_weather` — pre-computed per-station per-day weather, populated by
    `weather-ingest` after the grid is stored. **No Redis layer** — queried directly from
    Supabase by the history endpoint.
- Coordinate storage: ingest stores the **requested** grid lat/lng (lats[i]/lngs[i] from the
  batch arrays), NOT the API-response coordinates. The API may return slightly different floats
  (e.g. 13.7999997 vs 13.8); using requested coords ensures stored values match the snap formula exactly.
- License: CC BY 4.0 — attribution link required in UI footer
- Consumed by: wind particle layer + station InfoPanel's 5-day weather table

### Copernicus ADS — PM2.5 gridded model (CAMS)

Source of the PM2.5 grid since the switch recorded in [ADR 0008](../adr/0008-cams-from-copernicus-ads.md).

- Source: Copernicus Atmosphere Data Store, dataset `cams-global-atmospheric-composition-forecasts`
  (ECMWF), `https://ads.atmosphere.copernicus.eu/api/retrieve/v1`. Variable
  `particulate_matter_2.5um`, GRIB edition 1, hourly fields on a 0.4° grid (about 45 km), runs at
  00 and 12 UTC. Key `ADS_API_KEY`, sent as `PRIVATE-TOKEN` to the ADS only, never to the host the
  file is downloaded from. A job still unfinished after 60 minutes (the fallback cron runs 4 hours after the job) is cancelled with
  `DELETE /jobs/{id}` (best effort, not yet checked against the real ADS), so it does not stay in
  the ADS queue.
- A Bangkok day D is 24 hourly instants, 17:00 UTC on D-1 to 16:00 UTC on D. Two runs cover it
  (`CAMS_RUNS`, `utils/camsAds.ts`): the 12 UTC run of D-1 for lead hours 5 to 11, and the 00 UTC
  run of D for lead hours 0 to 16. The 00 UTC run is published by 10:00 UTC, 13 hours before the
  23:00 UTC job. These are forecast hours, not measurements (Open-Meteo's past values are too).
- Area `[30.4, 88.8, 0.8, 114]`, one ring wider than our grid: our points sit 0.2° off the CAMS
  nodes (89.2°E, 1.2°N), so the edge points need the cell beyond them.
- A job makes the two requests in parallel (submit, poll, download; about 25 s for a day). Each
  request has timeouts and retries on connection errors, 5xx and 429; other 4xx errors and a failed
  ADS job fail at once. Then `utils/grib1.ts` decodes the files (edition 1, simple packing, no
  bitmap, regular lat/lng grid; anything else throws), `utils/camsAdsGrid.ts` requires exactly one
  field for each of hours 5 to 28, and `utils/camsResample.ts` takes the mean over the 24 hours,
  converts kg/m³ to µg/m³, and sets each of our 4,599 points to the mean of the four surrounding
  CAMS cells, rounded to 0.1.
- Source switch: `CAMS_SOURCE=ads|openmeteo`; unset means `ads`; any other value throws. The
  fallback cron always passes `openmeteo`.
- Fallback source: Open-Meteo Air Quality, `https://air-quality-api.open-meteo.com/v1/air-quality`
  (`pm2_5` hourly, daily mean per point, 16 batches of 300, 35 s apart, 429 backoff, no key,
  4,599 calls).
- Schedule: daily (0 23 \* \* \* UTC)
- Storage: Supabase `cams_grid` + Redis `cams:pm25:{YYYY-MM-DD}` TTL 7d. Route checks Redis
  first; on miss reads from Supabase. Ingest writes to both. Pruned after 140 days.
- Both sources **replace the day**: once the job holds the full grid (4,599 points) it deletes
  the date's `cams_grid` rows, then inserts; a failed insert is retried. Open-Meteo stores its own rounding of the coordinates
  (29.800003), the ADS path stores 29.8, so the `(date, lat, lng)` upsert key never matches across
  sources. This also covers the fallback running after an ADS run that died mid-insert. A partial
  fetch deletes nothing and only adds rows (`ignoreDuplicates: true`).
- License: CC BY 4.0, credit to Copernicus CAMS / ECMWF, marked as modified (daily mean,
  resampled). The ADS publishes no required sentence beyond the licence. Open-Meteo stays credited
  for wind and weather.
- Script: `pnpm --filter backend run ingest:cams YYYY-MM-DD`
- Daily summary: cams-ingest also stores the day's 95th-percentile PM2.5 in `cams_daily_summary`
  (gated on a complete grid). Backfill: `pnpm --filter backend run backfill:cams-summary -- --start=YYYY-MM-DD --end=YYYY-MM-DD`.
  Served by `GET /api/cams/summary` (below) to draw the time scrubber's gradient line chart.
- Per city: `ingest:city-cams` (jobs/city-cams.ts) stores hourly values per city for lead hours 0
  to 120 of the newest run in `city_cams_hourly`, read by the city pages and blended hourly with
  the stations into `city_pm25_hourly` (`ingest:station-readings-hourly`). See the cron list below.

---

## Scheduled ingestion jobs (Railway cron)

Each job's core logic is a module in `packages/backend/src/jobs/`; Railway cron invokes a thin
CLI entrypoint in `packages/backend/src/scripts/` (e.g. `scripts/ingest-fires.ts`) that calls into
the matching `jobs/` module. Schedules and start commands live in Railway Infrastructure as Code at
`.railway/railway.ts` (one file, all services; Railway's service names differ from the job
names below, e.g. `ingest-station-readings pass 1`). Preview changes with `railway config plan`
and apply with `railway config apply` (needs `railway link` to the `fahsai` project). Env vars
stay in the Railway dashboard (`preserve()` in the file, never inlined). Editing a service's
start command or schedule in the dashboard and in the file are the same setting, so `plan`
shows any drift. Cron services set `restartPolicyType: "NEVER"` (a failed run is not retried
until the next scheduled run); the API server leaves the restart policy at Railway's default
(On Failure, 10 retries), since declaring the default in the file leaves a permanent no-op
diff in `plan` (Railway stores defaults as null). A service omitted from the file is deleted on `apply`. For anything
else see https://docs.railway.com (search "Infrastructure as Code"). All times are UTC.

```
fires-ingest           — daily     (0 10,23 * * *) fetches VIIRS (NOAA-21 NRT) data for TODAY; last
  ingest-fires                                     pass lands ~06:12 UTC, in DB by ~09:00, so 10:00
                                                    usually has the complete day.
                                                    Daytime rows only (daynight = 'D').
                                                    Second run at 23:00, same UTC date: catches
                                                    the morning pass when FIRMS publishes it
                                                    after 10:00 UTC.
                                                    Duplicates are skipped, so normal days add 0 rows.
                                                    0 daytime rows → Rollbar warning.

stations-ingest        — monthly   (0 22 4 * *)    fetches OpenAQ locations by bbox, upserts stations
  ingest-stations                                   including pm25_sensor_ids and datetime_last;
                                                    skips locations where datetimeLast > 30 days

cams-ingest            — daily     (0 23 * * *)    fetches the CAMS PM2.5 grid for TODAY via
  ingest-cams                                       ingest-cams.ts from the Copernicus ADS
  ingest-cams-today-fallback                        (CAMS_SOURCE, default ads; two runs, see the ADS
                                                    section above); single pass — CAMS is
                                                    deterministic so values don't change between runs;
                                                    grid visible by ~23:30 UTC (06:30 BKK).
                                                    Fallback runs at (0 3 * * *): targets yesterday
                                                    (already next calendar day); re-ingests from
                                                    Open-Meteo if cams_grid has < 4,000 rows for that
                                                    date. Needs ADS_API_KEY on the ingest-cams service;
                                                    without it the job fails and the fallback runs.

city-cams-ingest       — 4×/day  (30 0,11,12,23 * * *) hourly CAMS PM2.5 per city from the newest run
  ingest-city-cams                                  (run time + 10 h; runs appear after 9.7 to 10.4 h,
                                                    JOO-142): lead hours 0 to 120, each the mean of the
                                                    cells the city footprint overlaps, weighted by area
                                                    (lib/cityCams.ts). Replaces the stored run in
                                                    city_cams_hourly (upsert, then delete older runs).
                                                    Skips a run already stored in full; a run the ADS
                                                    does not hold yet (HTTP 400) exits 0, and the slot
                                                    an hour later retries. On the half hour, clear of
                                                    ingest-cams (23:00) on the same ADS key. A run
                                                    older than 24 h is a pipeline-health problem.
                                                    ADS_API_KEY references ingest-cams's variable.

station-readings-hourly — hourly  (45 * * * *)  latest hourly PM2.5 of every footprint station with a
  ingest-station-readings-hourly                PM2.5 sensor via /locations/{id}/latest (freshest
                                                PM2.5 sensor; older than 2 h skipped) into
                                                station_readings_hourly, then the hourly city blend
                                                (lib/cityBlend.ts) into city_pm25_hourly: each
                                                station's newest reading in the hour ending at the
                                                top of the hour, paired with CAMS valid_at that
                                                hour (and its run_at). Station weight
                                                n / (n + 2). Left out: a station with fewer than
                                                6 of the last 24 clock hours, unless the ingest
                                                itself ran fewer (lib/regularStations.ts); and of
                                                exactly 2 stations that disagree (explain's
                                                strong-outlier test, either way), the one further
                                                from CAMS, stored in excluded_station_ids; none
                                                without CAMS. The safety median keeps it. A
                                                location that errors (any status)
                                                counts as failed; 5 in a row stop the ingest. Blends
                                                even after a bad ingest, then exits non-zero above
                                                10% failed locations. Then the forecast
                                                (lib/cityForecast.ts) into city_forecast_daily:
                                                factor = clamp(blend / CAMS, 0.5, 2) for the latest
                                                hour, times the mean of the later CAMS hours per
                                                Bangkok day, for today (hours still to come) and the
                                                next 2 days. Pruned after 30 days. The blend rows
                                                are stored after the forecast. Last, per city, it
                                                GETs the API's /cities/{slug} (a cold build), then
                                                asks Vercel to rebuild /city/{slug} (HEAD with
                                                x-prerender-revalidate: ISR_BYPASS_TOKEN; skipped
                                                when unset); then the same for /cities and /city.
                                                A failed refresh is logged only. The API's page and
                                                list cache keys hold the newest blend hour, so the
                                                rebuild never gets a pre-blend page.

refresh-city-pages — hourly  (1 * * * *)  the same refresh as the end of station-readings-hourly,
  refresh-city-pages                       for every city: the keys also hold the UTC hour, so
                                           every page goes cold at :00 (:01 misses the daily jobs
                                           at :00). Needs only ISR_BYPASS_TOKEN; an unset token or
                                           a failed page is reported to Rollbar and exits non-zero.

station-readings-ingest (pass 1) — daily (0 23 * * *)  reads pm25_sensor_ids from stations, fetches pm25
  ingest-station-readings --today                       daily averages for TODAY via /hours/daily;
                                                        BKK day closes 16:59 UTC — 6h processing buffer;
                                                        station_readings visible by ~23:30 UTC (06:30 BKK).

station-readings-ingest (pass 2) — daily (0 4 * * *)   fetches pm25 daily averages for YESTERDAY as safety
  ingest-station-readings                               net; overwrites any partial values pass 1 wrote
                                                        before all stations had reported
                                                        (ignoreDuplicates: false). Same script as pass 1,
                                                        run without the --today flag.
                                                        Despite the "TODAY"/"YESTERDAY" labels,
                                                        both passes resolve to the same Bangkok
                                                        calendar date under this schedule; pass 2
                                                        is a same-day overwrite, not a different day.

station-fire-pressure-ingest — daily (30 4 * * *)      its own Railway cron (ingest-station-fire-pressure),
  ingest-station-fire-pressure                          not part of station-readings-ingest. Computes 75 km
                                                        radius fire pressure scores for all active stations
                                                        and upserts to station_fire_pressure for YESTERDAY.
                                                        Scheduled 30 min after station-readings-ingest pass 2
                                                        so pass 2's overwrite has landed first.

station-baseline-ingest — daily (40 4 * * *)           its own Railway cron (ingest-station-baseline). Fills
  ingest-station-baseline                               in station_baseline rows that don't exist yet (e.g. a
                                                        newer station whose curve stops mid-year), using only
                                                        that year's station_readings values (no S3 access) for
                                                        the day-of-year ± 7 window around yesterday. Must run
                                                        after station-readings-ingest pass 2, since it reads
                                                        yesterday's value straight from station_readings.
                                                        Rows the last full backfill already computed (with a
                                                        proper multi-year pool) are left untouched, not
                                                        recomputed from a single year's data. A full re-backfill
                                                        (backfill:station-baseline) remains manual/one-off.

weather-ingest        — daily     (0 23 * * *)   fetches Open-Meteo weather grid for YESTERDAY at
  ingest-weather                                  07:00 UTC snapshot via the archive API (which
  ingest-weather-today-fallback                   fills recent days from NWP forecast models, not
                                                  ERA5 reanalysis); upserts to Supabase
                                                  weather_readings and Redis (weather:{date} +
                                                  weather:wind:{date}, TTL 7d). After storing the
                                                  grid, pre-computes station_weather for all known
                                                  stations. Uses paginated
                                                  .range() queries to bypass Supabase 1000-row cap.
                                                  Runs in the same hour as ingest-cams (23:00
                                                  UTC); the ADS path uses none of Open-Meteo's
                                                  per-IP calls (5,000/hour, 10,000/day).
                                                  Data visible by ~23:30 UTC (06:30 BKK).
                                                  Fallback runs at (0 2,5 * * *): checks row count
                                                  for yesterday; re-ingests if < 4,000 rows.

prune                 — daily     (0 2 * * *)    deletes fire_points, station_readings, cams_grid,
                                                  weather_readings, station_weather,
                                                  station_fire_pressure, cams_daily_summary
                                                  rows > 140 days

pipeline-health       — daily     (0 6 * * *)    after the last ingest for yesterday. Checks that
                                                  yesterday is complete (the /latest-date gate,
                                                  lib/dayCompleteness.ts) and that API_BASE_URL/health
                                                  reports db and cache up, and that the newest
                                                  city_cams_hourly run is less than 24 h old; each problem goes to
                                                  Rollbar. Then pings HEALTHCHECK_PING_URL
                                                  (Healthchecks.io, /fail on a problem), so a missing
                                                  run (Railway stopped) also emails an alert.
                                                  Every cron reports its own failures to Rollbar.

backfill-weather      — one-off   (manual)        ERA5 reanalysis backfill for weather_readings.
  backfill:weather                                Single CDS API request for full date range → one
                                                  NetCDF → Python parse (era5-parse.py) → resample
                                                  0.25°→0.4° → upsert + station_weather pre-computation.
                                                  Skip dates with ≥ 4,000 existing rows. No Redis writes.
                                                  Run: pnpm --filter backend run backfill:weather \
                                                       -- --start=YYYY-MM-DD --end=YYYY-MM-DD
```

The UI shows the most recent date where all three gating sources have complete data
(cams_grid ≥ 4,000 rows, station_readings ≥ 1, weather_readings ≥ 4,000 rows),
served by `GET /api/latest-date`. Fires are not gated: a day with 0 detections is valid, and
both fires runs finish before the other sources land.
The date typically becomes available at ~23:30 UTC (06:30 BKK), when the last of cams_grid,
station_readings and weather_readings lands (all three start at 23:00 UTC).
The 30-minute `latest-complete-date` cache can add up to half an hour.
If station-readings-ingest pass 1 misses slow-reporting stations, pass 2 fills gaps at ~04:30 UTC (11:30 BKK).
See `docs/adr/0001-two-pass-ingest-schedule.md`.

Each script exits with code 0 on success and non-zero on failure. Retry logic is implemented
within the script (`p-retry`, typically 3 retries with exponential backoff, where applicable).

### station-readings-ingest failure handling

One flaky OpenAQ sensor must not discard the rest of the run (a single 5xx once crashed pass 2 at
sensor 471/708 and lost every reading fetched so far), so failures are skipped and counted:

- `fetchSensorDailyAverage` (`utils/openaq.ts`) retries network errors (4x), 429s (4x, waiting for
  the rate-limit reset) and 5xx responses (2x, 2s then 4s backoff), then returns `failed: true`.
  Other 4xx (bad API key, bad request) still throw: that is a config bug, not a flaky sensor.
- `failed` is only set when the fetch gave up. 404, no rows, null value and stale-date responses
  are legitimately empty (`failed: false`) and are not counted.
- **Failure threshold, `MAX_FAILED_SENSOR_RATIO = 0.05`** (`jobs/station-readings-ingest.ts`): the
  run exits non-zero (so Rollbar is notified) only when MORE than 5% of queried sensors failed,
  about 35 of ~700. A few failures are normal OpenAQ noise; more means the day's data is
  meaningfully incomplete. Below the threshold the run exits 0 and logs `N/M sensors failed (x%)`.
- **Circuit breaker, `CONSECUTIVE_FAILURE_ABORT = 5`**: five failures in a row stop the run early,
  because each failure costs seconds of backoff and an outage would otherwise take all ~700
  sensors (delaying fire-pressure at 04:30 and baseline at 04:40 UTC, which read this job's
  output). It also covers exhausted hourly quota (don't hammer OpenAQ).
- **Order: write, then throw.** Readings collected before a threshold or breaker failure are
  upserted and the Redis keys invalidated first; the error is thrown last. A non-zero exit
  therefore means "ran, but incomplete", not "wrote nothing".

See `docs/adr/0001-two-pass-ingest-schedule.md` (failure handling addendum). A broader
consolidation of ingest retry strategy is tracked in Linear JOO-86.

---

## API routes (Fastify backend)

All routes return JSON. All accept a `bbox` query param where spatial filtering is needed
(format: `west,south,east,north`, default: `89,1,114,30`).

Every error sent on purpose is `{ error, code }` (see `docs/claude/conventions.md`, "API
errors"). A 404 on a date-keyed route means there is no data for that date (`code: 'no_data'`);
an unknown resource or route is `code: 'not_found'`. An invalid `bbox` is a 400. `/health` and
`/api/rollbar` keep their own shapes.

**Versioning.** The data routes are served under `/api/v1`. The same handlers are also mounted at
`/api` (no version) for the published `fahsai-mcp-server`, which calls those paths: they are left out of
the OpenAPI document, have no sunset date, and `routes/api-versions.integration.test.ts` pins that the
two answer identically. `/health` and `/api/rollbar` are not versioned. Route files declare paths
without the prefix (`'/fires'`); `registerRoutes` (`routes/index.ts`) adds it, so a new data route
must also be added to its `dataRoutes` list. In prose, `/api/explain` is shorthand for that route.

The routes are described by TypeBox schemas and the OpenAPI document generated from them is
served at `/docs` (page) and `/docs/json`. See `docs/claude/conventions.md`, "Route schemas".

```
GET /api/v1/fires?date=YYYY-MM-DD&bbox=...
  Returns fire points for a given date. Checks Redis first, falls back to Supabase.
  No confidence-based filtering server-side -- all fires are returned; the frontend
  renders low-confidence points at half alpha instead of excluding them.

GET /api/v1/fires/range?start=YYYY-MM-DD&end=YYYY-MM-DD&bbox=...
  Returns fire points for a date range (used by time scrubber). Max 10 days.

GET /api/v1/station-readings/latest?bbox=...&date=YYYY-MM-DD
  Returns latest PM2.5 measurement per station (pm25 is the only parameter).
  date is optional: when provided, queries that day's window; when absent, queries last 24h.
  Redis first (key: station-readings:latest:pm25:{date|current}), then Supabase.
  Supabase query is paginated (PAGE_SIZE=1000, .range()) to bypass the server-side row cap —
  do NOT remove the pagination or stations will silently disappear from the map.

GET /api/v1/station-readings/history?station_id=...&hours=24
  Returns the PM2.5 time series for a single station. hours defaults to 24, max 168 (7 days), and may be a fraction.

GET /api/v1/stations/:stationId/history?days=7&date=YYYY-MM-DD
  Returns `days` daily rows (oldest-first, default 7, max 30) ending on `date` (BKK timezone,
  defaults to today).
  Each row: { date, pm25, readingCount, weather: { windSpeedKmh, windDirectionDeg,
  precipitationSumMm, relativeHumidity2m } | null, baseline: BaselineStat | null }.
  pm25 is the day's latest reading, not a mean, despite the field name's implication.
  Parallel DB round-trip: station_readings + station_weather + station_baseline.
  No Redis caching -- browser Cache-Control + TanStack Query (staleTime: Infinity) handle
  client-side caching. Weather comes from station_weather (pre-computed at ingest time),
  NOT from weather_readings -- do not add weather_readings lookups here.

GET /api/v1/stations/:stationId/baseline
  Returns all seasonal baseline rows for a station (365 rows, one per calendar day),
  ordered by (month, day). Each row: { month, day, medianPm25, p25Pm25, p75Pm25, n }.
  Also returns { minYear, maxYear } aggregated (min/max) across all rows, since individual
  rows can carry different ranges once the daily gap-fill job creates single-year rows.
  HTTP Cache-Control: public, max-age=21600 (6h). No Redis layer -- data is near-static,
  fetched once per station via useStationBaseline (staleTime: Infinity).
  Kept fresh day-to-day by the station-baseline-ingest cron (see above); full re-backfill
  is manual: pnpm --filter backend run backfill:station-baseline -- --start=YYYY --end=YYYY

GET /api/v1/stations?bbox=...&q=...
  Returns all stations with their available parameters. bbox filters by
  lat/lng bounds (defaults to Thailand plus neighboring countries if
  omitted); q optionally filters by case-insensitive substring match on
  station name. Both compose as AND when given together.

GET /api/v1/stations/:id
  Returns a single station's metadata: { id, name, lat, lng, country, provider }.
  404 { error: 'Station not found', code: 'not_found' } for an unknown id -- unlike /:id/history and
  /:id/baseline, which never resolve station identity and return 200 with empty/
  placeholder data for unknown ids. No date param, no data-availability check --
  this only answers "does this station id exist, and where is it."
  No Redis layer, no Cache-Control -- mirrors GET /api/stations (static data).

GET /api/v1/cities
  The cities that have a page, with the figure each page headlines:
  { data: [{ slug, name, country, pm25, band }], complete } (CityIndex), from data/cities.ts (a pilot
  of 5; Mae Hong Son, Nan and Tak had no reporting stations on 2026-11-04, so they are not in it).
  pm25/band = the page's `now` (mean of the last 24 h of hourly blends, band after the safety rule)
  when it has one, otherwise the day figure (as `nearby` gives it) and its PCD band; null when
  neither. lib/buildCityIndex.ts. complete is false when a city's hourly value or blend day fails to
  read (it then falls back as its page does, or gets null) or when there is no complete day; that
  list is cached 60 s and sent with no-store, a complete one is cached for the hour
  (key cities:v1:<date>:<UTC hour>:b<newest blend hour>) with Cache-Control max-age=300. The /city
  page renders from this one request. ?figures=false answers { data: [{ slug, name, country }] }
  from data/cities.ts with no database read: search on the city pages and the sitemap use it, so
  a cold list build (the key changes every UTC hour) never holds them up.

GET /api/v1/cities/:slug
  A city's air quality now, with the drivers of the newest complete Bangkok day (lib/latestDate.ts,
  the same as /latest-date, which is `date`): CityPage in packages/types/src/city.ts. A city's
  stations are those within 20 km of its centre (lib/cityStations.ts). now = the headline: the mean
  of the city's hourly blends (city_pm25_hourly, lib/fetchCityNow.ts) over the last 24 h, its PCD
  band (never better than the band of the stations' median over the same hours), and the latest
  hour's blend with its inputs (station count and share, CAMS value, the stations left out as
  faulty); null with fewer than 18 hours in the window or when the latest hour is more than 2 h old,
  and the page then shows the day figure, named as that day. pm25 = the day figure for `date`: the
  mean of its hourly blends, never the stations' median; null when the blends do not cover the day
  (pm25Source is always 'blend'). trend = the 7 calendar days before today (Bangkok), then today
  so far (kind 'today', from at least 6 hours: TODAY_MIN_HOURS), from the blends only: per day the mean of its hourly blends (cityDaysFromHours in lib/cityBlend.ts), with
  its band (the safety rule can raise it, as on now; the number stays the blend), the hours, the
  stations' mean share and the end of its latest hour (until: the tooltip's time for today); null when fewer than 18 hours are stored. pm25 and the day figures of
  nearby cities carry the same band. nearby = cities within 250 km, nearest
  first, with the figure and band their own page headlines (cityHeadlineFigures, shared with
  /cities); whoMultiple = pm25 / 15 (WHO 24 h guideline). drivers comes from the context of the
  reporting station closest to the stations' median on `date` (computeScientificContext,
  in-process): wind (the 14:00 ICT value), fires along the path (null when the path left the data
  area, see transport.trajectory.leftDataArea, or when the fire data could not be read,
  transport.fire.dataAvailable false), plus the CAMS value for the current hour over the city
  footprint (city_cams_hourly, lib/fetchCityCams.ts); it is null when the context cannot be had,
  and the page does not depend on it. The drivers stay on `date` because weather_readings has no
  row for today. measured = each footprint station's latest hourly value from the last 2 h
  (station_readings_hourly), without the sporadic stations and the newest blend's
  excluded_station_ids. forecast = the newest anchored forecast issued in the last 2 h
  (city_forecast_daily): per Bangkok day from today on (today: the hours left), the mean, its PCD
  band and the hours in it; null when there is none. summary = neutral sentences as i18n keys with numbers
  (lib/citySummary.ts): the level now (levelNow, with the hero's band), or the day figure dated
  (levelBlend) without it; then, dated with `date`, the fire count along the path (only when the
  path stayed inside the data area, else a note that it began outside) and the wind. Params are
  numbers, the city, the date and a compass point; never a place. 404 not_found for an unknown
  slug, 404 no_data when no day is complete.
  Redis key city:v7:{slug}:{date}:{UTC hour}:b{newest blend hour}, TTL 1 h (a station that reports late shows up within the hour), or
  60 s when part of the page could not be read (the context failed or took over 6 s, the CAMS value
  failed, the fire data was not read, the hourly value could not be read, or a nearby city's figure
  could not be read), so one blip does not stay for the hour. Requests for the
  same page that arrive together share one build (per process). Cache-Control: public, max-age=300. Aggregation is in lib/cityAggregate.ts, I/O in
  lib/buildCityPage.ts.

GET /api/v1/weather?date=YYYY-MM-DD&bbox=...
  Returns weather grid for the given date. date param is required (400 if absent/invalid).
  Redis cache key: weather:{date}, TTL 7d. On miss, reads from Supabase weather_readings.
  Does not fetch from Open-Meteo on demand — data must have been ingested by weather-ingest.
  Returns 404 if no rows exist for the requested date.
  Response includes all weather_readings fields; wind, precipitation, and humidity are
  consumed by the station InfoPanel's 5-day weather table.

GET /api/v1/weather/wind?date=YYYY-MM-DD&bbox=...
  Returns just the wind vectors (lat, lng, wind_speed_kmh, wind_direction_deg) for the wind
  particle layer. date param required (400 if absent/invalid). Redis first
  (key: weather:wind:{date}, TTL 7d, HISTORICAL_TTL_SECONDS); on miss reads from Supabase
  weather_readings. 404 if no wind data for the date.

GET /api/v1/cams?date=YYYY-MM-DD&bbox=...
  Returns CAMS gridded PM2.5 for a specific date (up to 4,599 points).
  Redis first (key: cams:pm25:{date}, TTL 7d); on miss reads from Supabase cams_grid.

GET /api/v1/cams/nearest?date=YYYY-MM-DD&lat=&lng=
  Returns the single nearest CAMS grid point to (lat, lng) for the given date — used by
  InfoPanel so it doesn't need to fetch the full grid to look up one point. 400 if date/lat/lng
  missing or invalid; 404 if no CAMS grid data for the date.

GET /api/v1/cams/summary?start=YYYY-MM-DD&end=YYYY-MM-DD
  Returns the daily p95 PM2.5 time series ({ date, pm25 }[]) for the scrubber gradient chart.
  Redis first (key: cams:summary:{start}:{end}, TTL 1h — newest day mutates each ingest);
  on miss reads from Supabase cams_daily_summary. Range capped at `RETENTION_DAYS` (140; a range of 140+ days returns 400).

GET /api/v1/power-plants
  Returns WRI power plants (Coal/Gas/Oil/Diesel, filtered at ingest time) for the target
  countries as GeoJSON FeatureCollection; 503 if the table is empty or unreachable.
  Redis cache key: power_plants:geojson, TTL 24h.
  Populate via: pnpm --filter backend run ingest:power-plants

GET /api/v1/latest-date
  Returns the most recent date with complete data across all three gating sources (cams_grid,
  station_readings, weather_readings; fires are not gated).
  Redis key: latest-complete-date, TTL 30 min. Looks back up to 7 days; 404 if none is complete.

POST /api/v1/explain
  Streams a Gemini-generated explanation for a station's current AQI (Cache-Control: no-cache
  on the raw streamed response, set via reply.hijack() -- not cacheable by design). Redis-caches
  the completed response text (key: explain:v{EXPLAIN_CACHE_VERSION}:{stationId}:{date}:{lang},
  TTL HISTORICAL_TTL_SECONDS/7d) after streaming finishes, but only when the requested date is
  not today (today's reading changes intraday) AND NODE_ENV=production (EXPLAIN_CACHE_ENABLED).
  Per-IP rate limited (5 req/hour, see docs/claude/explain.md).
  See docs/claude/explain.md for the back-trajectory ensemble details.

GET /api/v1/explain/context?stationId=...&lat=&lng=&date=YYYY-MM-DD
  Returns the scientific context object (station, trajectory, nearby sources, baseline
  comparison) that /api/explain would otherwise compute inline -- consumed by an external
  MCP server package rather than this repo's own frontend. computeScientificContext()'s own
  Redis cache (key: explain:context:v{CONTEXT_CACHE_VERSION}:{stationId}:{date}, TTL 7d) is
  gated only by date !== today, not by NODE_ENV -- it caches identically in dev and prod, unlike
  POST /api/v1/explain's response-text cache above. Sets Cache-Control: CACHE_CONTROL_IMMUTABLE
  when the date isn't today; no header for today (never cached). Per-IP rate limited separately
  from POST /api/explain (20 req/min, see docs/claude/explain.md).

POST /api/rollbar
  Relays client-side Rollbar error reports to Rollbar's ingest API, forwarding the
  X-Rollbar-Access-Token header. Always returns 200 (even on relay failure) so a Rollbar
  outage never surfaces as an app error.

GET /health
  Returns { status: 'ok', cache: 'connected', db: 'connected' }. Status 'degraded' with 'error'
  for whichever of cache/db failed: HTTP 503 when the db is down, 200 when only the cache is
  (routes then serve from the db).
```

---

## Caching reference

`CACHE_CONTROL_IMMUTABLE = public, max-age=604800` (7 days).
`HISTORICAL_TTL_SECONDS = 604800` — standard Redis TTL for all immutable historical data.

| Route                               | Redis key                                      | Redis TTL | On miss                                                                         | HTTP Cache-Control                                              |
| ----------------------------------- | ---------------------------------------------- | --------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `GET /api/fires?date=`              | `fires:date:{date}`                            | 7 days    | Supabase `fire_points`                                                          | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/fires/range`              | —                                              | —         | Supabase `fire_points`                                                          | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/station-readings/latest`  | `station-readings:latest:pm25:{date\|current}` | 7 days    | Supabase `station_readings` (paginated)                                         | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/station-readings/history` | —                                              | —         | Supabase `station_readings`                                                     | none set                                                        |
| `GET /api/stations/:id/history`     | --                                             | --        | Supabase `station_readings` + `station_weather` + `station_baseline` (parallel) | `CACHE_CONTROL_IMMUTABLE` (historical) / `max-age=3600` (today) |
| `GET /api/stations/:id/baseline`    | --                                             | --        | Supabase `station_baseline`                                                     | `public, max-age=21600`                                         |
| `GET /api/stations/:id`             | —                                              | —         | Supabase `stations`                                                             | none set                                                        |
| `GET /api/weather/wind?date=`       | `weather:wind:{date}`                          | 7 days    | Supabase `weather_readings`                                                     | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/weather?date=`            | `weather:{date}`                               | 7 days    | Supabase `weather_readings`                                                     | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/cams?date=`               | `cams:pm25:{date}`                             | 7 days    | Supabase `cams_grid`                                                            | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/cams/nearest`             | —                                              | —         | Supabase `cams_grid` (via `/api/cams` grid fetch)                               | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/cams/summary`             | `cams:summary:{start}:{end}`                   | 1 hour    | Supabase `cams_daily_summary`                                                   | `public, max-age=3600`                                          |
| `GET /api/power-plants`             | `power_plants:geojson`                         | 7 days    | Supabase `power_plants`                                                         | `CACHE_CONTROL_IMMUTABLE`                                       |
| `GET /api/latest-date`              | `latest-complete-date`                         | 30 min    | Supabase row counts                                                             | `public, max-age=300, stale-while-revalidate=60`                |
| `POST /api/explain`                 | `explain:v{N}:{stationId}:{date}:{lang}`       | 7 days    | Streams from Gemini API (cache write after stream; prod only, non-today only)   | `no-cache` (raw hijacked response, always)                      |
| `GET /api/explain/context`          | `explain:context:v{N}:{stationId}:{date}`      | 7 days    | Computes scientific context inline (all envs; non-today only)                   | `CACHE_CONTROL_IMMUTABLE` (non-today) / none (today)            |
| `POST /api/rollbar`                 | —                                              | —         | Relays to Rollbar ingest API                                                    | none set                                                        |

**Rules:**

- Routes with a Redis key check Redis first; on miss query Supabase, then write back to Redis
  (fire-and-forget for non-blocking routes).
- `GET /api/stations/:id/history` and `GET /api/stations/:id/baseline` have **no Redis layer** --
  1 parallel DB RTT is fast enough and hit rate is too low to justify the round-trip cost.
  TanStack Query + Cache-Control handle client-side caching.
- Only default-bbox requests are Redis-cached for `station-readings/latest`; custom bbox always
  hits Supabase.
