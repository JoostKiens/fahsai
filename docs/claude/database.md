# Database schema (Supabase / Postgres)

All schema changes use new Supabase migration files. Never modify existing migrations.

## Migration workflow

- Migrations live in `supabase/migrations/` as `<YYYYMMDDHHMMSS>_<name>.sql`. The first,
  `20261018000000_baseline.sql`, is a dump of the live `public` schema (grants, owners and
  session settings stripped); it supersedes the legacy migrations 001-034, which are archived
  in `supabase/migrations-legacy/` and are history only. Every "migration NNN" mentioned below
  refers to a legacy file.
- To change the schema: add a new timestamped file, apply it to the live database, then run
  `scripts/check-schema-drift.sh --update` and commit the regenerated
  `supabase/schema-snapshot.sql` with the migration. The script needs `psql`/`pg_dump` 17 and a
  reachable Postgres (`PG*` env vars); it builds a throwaway database from the migrations.
- CI's `schema-drift` job runs the same script and fails when the migrations no longer
  reproduce the snapshot. It compares migrations to the committed snapshot only, not to the
  live database, so a manual change on live (e.g. in the SQL editor) is not detected. CI pins
  the exact `postgres:17.x` image; bump it together with the snapshot.
- The backend integration tests build their database from `supabase/migrations/` (applied by
  `supabase start`), so a migration is exercised there too. `supabase/config.toml` sets
  `max_rows = 1000` to match production; keep them in sync.
- The baseline is registered on live with
  `supabase migration repair --status applied 20261018000000` (never apply it there). Do the
  same (`--status applied <timestamp>`) for each later migration applied by hand, or live's
  migration history drifts from `supabase/migrations/` and the next `supabase db push` fails.

PostGIS was used early on (`stations`/`power_plants`/`fire_points` each had a `location
geography(Point, 4326)` column). All three now use plain `lat float8`/`lng float8` range
filters for bbox queries instead -- confirmed directly against the live schema (no
geometry/geography columns on any table, `postgis` extension not installed). The migration
trail only explicitly drops `fire_points.location` (migration 020) and the extension itself
(migration 021, `DROP EXTENSION ... CASCADE`); `stations.location`/`power_plants.location`
have no matching `DROP COLUMN` in any migration file, so they were most likely removed
manually (early migrations in this file are explicitly "run manually in the Supabase SQL
editor" per their own headers) rather than by the CASCADE. The legacy files are not a
complete record of when/how those two columns disappeared; the baseline is the source of truth.

```sql
-- Fire detections from VIIRS NOAA-21 NRT
-- Columns dropped in migrations 016, 019, 020: fire_type, location, brightness,
-- bright_ti4, bright_ti5, country_id, satellite, source, created_at.
create table fire_points (
  id           bigserial primary key,
  detected_at  timestamptz not null,
  lat          float8 not null,
  lng          float8 not null,
  frp          float8,           -- fire radiative power (MW)
  confidence   text,             -- 'low', 'nominal', 'high'
  daynight     text              -- always 'D' (ingest filters out night detections)
);
-- Dedup key: fires-ingest upserts with onConflict 'detected_at,lat,lng' (ignoreDuplicates)
create unique index on fire_points (detected_at, lat, lng);

-- Monitoring station metadata (upserted on ingestion, rarely changes)
-- Columns dropped in migration 025 (never read by any query/frontend): provider (later
-- re-added in 034), is_mobile, is_monitor, parameters, created_at, updated_at, datetime_last.
-- lat/lng added in migration 003; location column no longer exists (see PostGIS note above).
create table stations (
  id               text primary key,   -- OpenAQ locations_id as text
  name             text not null,
  lat              float8,
  lng              float8,
  country          text,               -- ISO 3166-1 alpha-2, e.g. 'TH', 'LA', 'KH', 'MM'; the bbox
                                       -- also pulls in 'CN', 'VN', 'SG', 'IN', 'BD', 'MY', etc.
  provider         text,               -- OpenAQ provider name for this location, e.g. 'PCD Thailand'
  pm25_sensor_ids  int4[]      default '{}'  -- OpenAQ sensor IDs for pm25; array because a
                                              -- location may have multiple pm25 sensors
);
create index on stations (lat);
create index on stations (lng);
create index on stations (country);

-- Time-series measurements (appended on every ingestion run)
-- Renamed from `measurements` to `station_readings` in migration 014.
-- Columns dropped in migration 024 (parameter/unit hardcoded to pm25/µg/m³ at ingest,
-- sensor_id replaced by (station_id, measured_at) as the dedup key, created_at unused):
-- sensor_id, parameter, unit, created_at.
create table station_readings (
  id           bigserial primary key,
  station_id   text not null references stations(id),
  value        float8 not null,
  measured_at  timestamptz not null
);
create unique index on station_readings (station_id, measured_at);
create index on station_readings (measured_at);

-- Power plants (WRI Global Power Plant Database, CC BY 4.0)
-- Populated via: pnpm --filter backend run ingest:power-plants
-- location (geography(Point, 4326)) no longer exists (see PostGIS note above) -- lat/lng
-- columns are stored but, unlike every other table, have no supporting index: bbox-filtered
-- reads of this table do a sequential scan. Table is small (~hundreds of rows) so this hasn't
-- mattered in practice; add lat/lng indexes if that changes.
create table if not exists power_plants (
  id                serial primary key,
  name              text not null,
  country           char(3) not null,
  fuel_type         text not null check (fuel_type in ('Coal', 'Gas', 'Oil', 'Diesel')),
  capacity_mw       numeric(8, 2),
  owner             text,
  commissioned_year integer,
  lat               float8 not null,
  lng               float8 not null
);
-- Unique on (name, country) -- this is the onConflict key ingest-power-plants.ts upserts on.
create unique index if not exists power_plants_name_country_idx on power_plants (name, country);
create index if not exists power_plants_fuel_type_idx on power_plants (fuel_type);

-- CAMS PM2.5 gridded model (005_aq_grid.sql, renamed to cams_grid in 013_rename_aq_grid.sql)
-- `date` is a Bangkok calendar day (Asia/Bangkok): the 24 hours cover 00:00-24:00 BKK, not UTC
-- (Open-Meteo is queried with timezone=Asia/Bangkok; the ADS path picks the same 24 instants).
-- Source: the Copernicus ADS since the switch date in ADR 0008, Open-Meteo before it and as the
-- fallback. The ADS path stores lat/lng as clean 0.1 values (29.8), Open-Meteo stored 29.800003, so
-- ingest deletes the date's rows before inserting a complete grid; there is no source column.
-- Pruned after 140 days. Redis (cams:pm25:{date}, TTL 7d) is the hot cache.
create table if not exists cams_grid (
  date  date    not null,
  lat   float8  not null,
  lng   float8  not null,
  pm25  float8  not null,
  primary key (date, lat, lng)
);

-- Weather grid (Open-Meteo, snapshot at 14:00 BKK / Asia/Bangkok)
-- `date` is a Bangkok calendar day for the same reason as cams_grid above.
-- Pruned after 140 days. Redis (weather:{date}, TTL 7d) is the hot cache.
create table if not exists weather_readings (
  date                      date   not null,
  lat                       float8 not null,
  lng                       float8 not null,
  wind_speed_kmh            float8,           -- snapshot at 14:00 BKK (nullable in the live schema)
  wind_direction_deg        float8 not null,  -- meteorological FROM-direction, snapshot at 14:00 BKK
  precipitation_sum         float8,           -- daily total mm (Bangkok calendar day, 00:00–24:00 BKK)
  relative_humidity_2m      float8,           -- % at 14:00 BKK snapshot
  primary key (date, lat, lng)
);

-- Pre-computed weather per station per day (migration 018_station_weather.sql)
-- Populated by weather-ingest after the grid is stored. `date` is a Bangkok
-- calendar day, matching weather_readings (the /history route joins pm2.5,
-- itself binned by BKK day, against this table by the same date key).
-- The history endpoint queries this directly (no weather_readings lookup at request time).
-- Station source: distinct station_ids from station_readings for that date.
-- Pruned after 140 days by the prune job.
create table if not exists station_weather (
  date                  date NOT NULL,
  station_id            text NOT NULL REFERENCES stations(id),
  wind_speed_kmh        float8,
  wind_direction_deg    float8,
  precipitation_sum     float8,
  relative_humidity_2m  float8,
  PRIMARY KEY (station_id, date)   -- leading station_id optimises the history query
);

-- Fire pressure scores (75 km radius, 14-day rolling window, anchored at Bangkok
-- midnight; `date` is a Bangkok calendar day, matching weather_readings/cams_grid
-- since fetchExplainContext.ts joins all three by the same date key)
-- Computed by its own cron, ingest-station-fire-pressure (not station-readings-ingest), for
-- all active stations.
-- Pruned after 140 days by the prune job.
create table station_fire_pressure (
  station_id   text          not null references stations(id),
  date         date          not null,
  score        numeric(6,2)  not null default 0,
  fire_count   integer       not null default 0,
  total_frp_mw numeric(10,2) not null default 0,
  primary key  (station_id, date)
);
create index on station_fire_pressure (date);

-- Seasonal PM2.5 baseline per station per calendar day (030-032).
-- Precomputed from multi-year OpenAQ S3 archive (windowed median, p25, p75).
-- Near-static, not pruned. Backfill: pnpm --filter backend run backfill:station-baseline
create table station_baseline (
  station_id   text     not null references stations(id),
  month        smallint not null check (month between 1 and 12),
  day          smallint not null check (day between 1 and 31),
  median_pm25  real     not null,
  p25_pm25     real     not null,
  p75_pm25     real     not null,
  n            integer  not null,
  min_year     smallint,
  max_year     smallint,
  primary key (station_id, month, day)
);

-- Daily nationwide CAMS PM2.5 summary, one row per date (028_cams_daily_summary.sql).
-- Stores the 95th-percentile PM2.5 across that day's cams_grid; powers the time
-- scrubber's gradient line chart. Computed during cams-ingest (gated on a complete grid)
-- and backfilled from cams_grid. Pruned after 140 days by the prune job.
create table cams_daily_summary (
  date         date              primary key,
  pm25_p95     double precision  not null,
  point_count  integer           not null,  -- grid completeness at compute time
  created_at   timestamptz       not null default now()
);

-- CAMS PM2.5 per city and hour from the newest run (20261124150000_city_cams_hourly.sql):
-- the mean of the cells the city footprint overlaps, weighted by area. Each run replaces the
-- previous one (ingest:city-cams upserts, then deletes older runs), so it holds one run:
-- about 121 rows per city. Not pruned; nothing older than the current run is kept.
create table city_cams_hourly (
  city_slug  text         not null,  -- data/cities.ts
  valid_at   timestamptz  not null,  -- the hour the value is for
  pm25       real         not null,  -- µg/m³, one decimal
  run_at     timestamptz  not null,  -- the CAMS run (00 or 12 UTC)
  lead_hour  smallint     not null check (lead_hour >= 0),
  primary key (city_slug, valid_at)
);

-- Hourly city PM2.5 (20261124180000_hourly_city_value.sql, JOO-140). Both append (upsert on the
-- key), written hourly at :45 by ingest:station-readings-hourly, pruned after 30 days.
create table station_readings_hourly (
  station_id   text         not null references stations(id),
  measured_at  timestamptz  not null,  -- OpenAQ's stamp: end of the hour (12:00 covers 11–12)
  pm25         real         not null,
  sensor_id    integer      not null,  -- the location's freshest PM2.5 sensor
  primary key (station_id, measured_at)
);  -- + index on measured_at (prune)

create table city_pm25_hourly (
  city_slug       text         not null,
  valid_at        timestamptz  not null,  -- end of the hour, as above
  pm25            real         not null,  -- the blend (lib/cityBlend.ts)
  station_pm25    real,                   -- distance-weighted station mean; null without stations
  station_median  real,                   -- for the safety rule
  station_count   smallint     not null,
  station_weight  real         not null,  -- 0 to 1, n / (n + 2)
  cams_pm25       real,
  cams_run_at     timestamptz,
  excluded_station_ids text[],            -- left out as the faulty one of a pair; null on old rows
  primary key (city_slug, valid_at)
);
```

---

## OpenAQ v3 data model

OpenAQ v3 hierarchy: **Location → Sensors → Measurements**. Each location (station) contains
multiple sensors; each sensor tracks exactly one parameter. Station metadata and measurement
ingestion are split across two separate jobs:

- `stations-ingest` (monthly): upserts location metadata into `stations`, including
  `pm25_sensor_ids` (the `datetime_last` column no longer exists; the API's `datetimeLast`
  is only used to skip locations whose last reading is more than 30 days old).
- `ingest:station-readings` (two-pass daily): reads `pm25_sensor_ids` directly from
  `SELECT id, pm25_sensor_ids FROM stations WHERE pm25_sensor_ids != '{}'`. No API call
  to `/locations` during daily ingest. Only `pm25_sensor_ids[0]` is fetched per station —
  collocated sensors measure the same air; the map shows one value per location. All IDs
  are retained in the array for future use. On fresh deployment, run `ingest:stations`
  before the first `ingest:station-readings`.

Parameter ingested: `pm25` only. The `station_readings` schema supports additional parameters
for future use.

**Do not recreate the `aqi_readings` table** — it was replaced by the `stations` +
`station_readings` two-table design.

---

## 140-day retention

The prune job deletes rows older than **140 days** from `fire_points`, `station_readings`,
`cams_grid`, `weather_readings`, `station_weather`, `station_fire_pressure`, and
`cams_daily_summary`, and older than **30 days** from the hourly tables (`station_readings_hourly`,
`city_pm25_hourly`).

Basis: the 120-day max scrubber window (`MAX_DAYS` in `uiStore.ts`) + a 7-day buffer for the Explain
feature's measurement history + a timezone/prune-timing buffer is roughly 130 days. Retention is
set to 140 for history margin.

Measured on 2026-10-30, after dropping 64 MB of redundant indexes (95% → ~83% of Supabase's
0.5 GB free-tier limit; `pg_database_size` reads 376 MB, the dashboard ~37 MB more): the grids
(`weather_readings` 103 MB, `cams_grid` 80 MB) are at steady state (4,599 points × 140 days ≈
644K rows each), so they no longer grow. `fire_points` is the only strongly seasonal table:
89 MB for 33K off-season rows, because Postgres keeps the
pages from the last burning-season peak for reuse instead of returning them. A burning season
bigger than that peak is the main growth risk; above 500 MB the database goes read-only (see
`docs/claude/costs.md`).
