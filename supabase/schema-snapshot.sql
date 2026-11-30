--
-- PostgreSQL database dump
--

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA "public";

--
-- Name: SCHEMA "public"; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA "public" IS 'standard public schema';

--
-- Name: rls_auto_enable(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION "public"."rls_auto_enable"() RETURNS "event_trigger"
    LANGUAGE "plpgsql" SECURITY DEFINER
    SET "search_path" TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;

SET default_tablespace = '';

SET default_table_access_method = "heap";

--
-- Name: cams_daily_summary; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."cams_daily_summary" (
    "date" "date" NOT NULL,
    "pm25_p95" double precision NOT NULL,
    "point_count" integer NOT NULL,
    "created_at" timestamp with time zone DEFAULT "now"() NOT NULL
);

--
-- Name: cams_grid; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."cams_grid" (
    "date" "date" NOT NULL,
    "lat" double precision NOT NULL,
    "lng" double precision NOT NULL,
    "pm25" double precision NOT NULL
);

--
-- Name: city_cams_hourly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."city_cams_hourly" (
    "city_slug" "text" NOT NULL,
    "valid_at" timestamp with time zone NOT NULL,
    "pm25" real NOT NULL,
    "run_at" timestamp with time zone NOT NULL,
    "lead_hour" smallint NOT NULL,
    CONSTRAINT "city_cams_hourly_lead_hour_check" CHECK (("lead_hour" >= 0))
);

--
-- Name: city_forecast_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."city_forecast_daily" (
    "city_slug" "text" NOT NULL,
    "issued_at" timestamp with time zone NOT NULL,
    "day" "date" NOT NULL,
    "pm25" real NOT NULL,
    "hours" smallint NOT NULL,
    "factor" real NOT NULL,
    "cams_run_at" timestamp with time zone NOT NULL,
    CONSTRAINT "city_forecast_daily_factor_check" CHECK (("factor" > (0)::double precision)),
    CONSTRAINT "city_forecast_daily_hours_check" CHECK (("hours" > 0))
);

--
-- Name: city_pm25_hourly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."city_pm25_hourly" (
    "city_slug" "text" NOT NULL,
    "valid_at" timestamp with time zone NOT NULL,
    "pm25" real NOT NULL,
    "station_pm25" real,
    "station_median" real,
    "station_count" smallint NOT NULL,
    "station_weight" real NOT NULL,
    "cams_pm25" real,
    "cams_run_at" timestamp with time zone,
    "excluded_station_ids" "text"[],
    CONSTRAINT "city_pm25_hourly_station_count_check" CHECK (("station_count" >= 0)),
    CONSTRAINT "city_pm25_hourly_station_weight_check" CHECK ((("station_weight" >= (0)::double precision) AND ("station_weight" <= (1)::double precision)))
);

--
-- Name: fire_points; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."fire_points" (
    "id" bigint NOT NULL,
    "detected_at" timestamp with time zone NOT NULL,
    "lat" double precision NOT NULL,
    "lng" double precision NOT NULL,
    "frp" double precision,
    "confidence" "text",
    "daynight" "text"
);

--
-- Name: station_readings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."station_readings" (
    "id" bigint NOT NULL,
    "station_id" "text" NOT NULL,
    "value" double precision NOT NULL,
    "measured_at" timestamp with time zone NOT NULL
);

--
-- Name: measurements_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE "public"."measurements_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: measurements_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE "public"."measurements_id_seq" OWNED BY "public"."station_readings"."id";

--
-- Name: power_plants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."power_plants" (
    "id" integer NOT NULL,
    "name" "text" NOT NULL,
    "country" character(3) NOT NULL,
    "fuel_type" "text" NOT NULL,
    "capacity_mw" numeric(8,2),
    "owner" "text",
    "commissioned_year" integer,
    "lat" double precision NOT NULL,
    "lng" double precision NOT NULL,
    CONSTRAINT "power_plants_fuel_type_check" CHECK (("fuel_type" = ANY (ARRAY['Coal'::"text", 'Gas'::"text", 'Oil'::"text", 'Diesel'::"text"])))
);

--
-- Name: power_plants_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE "public"."power_plants_id_seq"
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

--
-- Name: power_plants_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE "public"."power_plants_id_seq" OWNED BY "public"."power_plants"."id";

--
-- Name: public.fire_points_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE "public"."fire_points" ALTER COLUMN "id" ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME "public"."public.fire_points_id_seq"
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

--
-- Name: station_baseline; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."station_baseline" (
    "station_id" "text" NOT NULL,
    "month" smallint NOT NULL,
    "day" smallint NOT NULL,
    "median_pm25" real NOT NULL,
    "p25_pm25" real NOT NULL,
    "p75_pm25" real NOT NULL,
    "n" integer NOT NULL,
    "min_year" smallint,
    "max_year" smallint,
    CONSTRAINT "station_baseline_day_check" CHECK ((("day" >= 1) AND ("day" <= 31))),
    CONSTRAINT "station_baseline_month_check" CHECK ((("month" >= 1) AND ("month" <= 12)))
);

--
-- Name: station_fire_pressure; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."station_fire_pressure" (
    "station_id" "text" NOT NULL,
    "date" "date" NOT NULL,
    "score" numeric(6,2) DEFAULT 0 NOT NULL,
    "fire_count" integer DEFAULT 0 NOT NULL,
    "total_frp_mw" numeric(10,2) DEFAULT 0 NOT NULL
);

--
-- Name: station_readings_hourly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."station_readings_hourly" (
    "station_id" "text" NOT NULL,
    "measured_at" timestamp with time zone NOT NULL,
    "pm25" real NOT NULL,
    "sensor_id" integer NOT NULL
);

--
-- Name: station_weather; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."station_weather" (
    "date" "date" NOT NULL,
    "station_id" "text" NOT NULL,
    "wind_speed_kmh" double precision,
    "wind_direction_deg" double precision,
    "precipitation_sum" double precision,
    "relative_humidity_2m" double precision
);

--
-- Name: stations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."stations" (
    "id" "text" NOT NULL,
    "name" "text" NOT NULL,
    "country" "text",
    "lat" double precision,
    "lng" double precision,
    "pm25_sensor_ids" integer[] DEFAULT '{}'::integer[],
    "provider" "text"
);

--
-- Name: weather_readings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE "public"."weather_readings" (
    "date" "date" NOT NULL,
    "lat" double precision NOT NULL,
    "lng" double precision NOT NULL,
    "wind_direction_deg" double precision NOT NULL,
    "precipitation_sum" double precision,
    "wind_speed_kmh" double precision,
    "relative_humidity_2m" double precision
);

--
-- Name: power_plants id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."power_plants" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."power_plants_id_seq"'::"regclass");

--
-- Name: station_readings id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_readings" ALTER COLUMN "id" SET DEFAULT "nextval"('"public"."measurements_id_seq"'::"regclass");

--
-- Name: cams_grid aq_grid_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."cams_grid"
    ADD CONSTRAINT "aq_grid_pkey" PRIMARY KEY ("date", "lat", "lng");

--
-- Name: cams_daily_summary cams_daily_summary_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."cams_daily_summary"
    ADD CONSTRAINT "cams_daily_summary_pkey" PRIMARY KEY ("date");

--
-- Name: city_cams_hourly city_cams_hourly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."city_cams_hourly"
    ADD CONSTRAINT "city_cams_hourly_pkey" PRIMARY KEY ("city_slug", "valid_at");

--
-- Name: city_forecast_daily city_forecast_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."city_forecast_daily"
    ADD CONSTRAINT "city_forecast_daily_pkey" PRIMARY KEY ("city_slug", "issued_at", "day");

--
-- Name: city_pm25_hourly city_pm25_hourly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."city_pm25_hourly"
    ADD CONSTRAINT "city_pm25_hourly_pkey" PRIMARY KEY ("city_slug", "valid_at");

--
-- Name: power_plants power_plants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."power_plants"
    ADD CONSTRAINT "power_plants_pkey" PRIMARY KEY ("id");

--
-- Name: fire_points public.fire_points_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."fire_points"
    ADD CONSTRAINT "public.fire_points_pkey" PRIMARY KEY ("id");

--
-- Name: station_baseline station_baseline_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_baseline"
    ADD CONSTRAINT "station_baseline_pkey" PRIMARY KEY ("station_id", "month", "day");

--
-- Name: station_fire_pressure station_fire_pressure_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_fire_pressure"
    ADD CONSTRAINT "station_fire_pressure_pkey" PRIMARY KEY ("station_id", "date");

--
-- Name: station_readings_hourly station_readings_hourly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_readings_hourly"
    ADD CONSTRAINT "station_readings_hourly_pkey" PRIMARY KEY ("station_id", "measured_at");

--
-- Name: station_readings station_readings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_readings"
    ADD CONSTRAINT "station_readings_pkey" PRIMARY KEY ("id");

--
-- Name: station_weather station_weather_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_weather"
    ADD CONSTRAINT "station_weather_pkey" PRIMARY KEY ("station_id", "date");

--
-- Name: stations stations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."stations"
    ADD CONSTRAINT "stations_pkey" PRIMARY KEY ("id");

--
-- Name: weather_readings weather_readings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."weather_readings"
    ADD CONSTRAINT "weather_readings_pkey" PRIMARY KEY ("date", "lat", "lng");

--
-- Name: city_forecast_daily_issued_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "city_forecast_daily_issued_at_idx" ON "public"."city_forecast_daily" USING "btree" ("issued_at");

--
-- Name: fire_points_detected_at_lat_lng_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "fire_points_detected_at_lat_lng_idx" ON "public"."fire_points" USING "btree" ("detected_at", "lat", "lng");

--
-- Name: power_plants_fuel_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "power_plants_fuel_type_idx" ON "public"."power_plants" USING "btree" ("fuel_type");

--
-- Name: power_plants_name_country_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "power_plants_name_country_idx" ON "public"."power_plants" USING "btree" ("name", "country");

--
-- Name: station_fire_pressure_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "station_fire_pressure_date_idx" ON "public"."station_fire_pressure" USING "btree" ("date");

--
-- Name: station_readings_hourly_measured_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "station_readings_hourly_measured_at_idx" ON "public"."station_readings_hourly" USING "btree" ("measured_at");

--
-- Name: station_readings_measured_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "station_readings_measured_at_idx" ON "public"."station_readings" USING "btree" ("measured_at");

--
-- Name: station_readings_station_id_measured_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX "station_readings_station_id_measured_at_idx" ON "public"."station_readings" USING "btree" ("station_id", "measured_at");

--
-- Name: stations_country_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "stations_country_idx" ON "public"."stations" USING "btree" ("country");

--
-- Name: stations_lat_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "stations_lat_idx" ON "public"."stations" USING "btree" ("lat");

--
-- Name: stations_lng_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "stations_lng_idx" ON "public"."stations" USING "btree" ("lng");

--
-- Name: station_baseline station_baseline_station_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_baseline"
    ADD CONSTRAINT "station_baseline_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "public"."stations"("id");

--
-- Name: station_fire_pressure station_fire_pressure_station_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_fire_pressure"
    ADD CONSTRAINT "station_fire_pressure_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "public"."stations"("id");

--
-- Name: station_readings_hourly station_readings_hourly_station_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_readings_hourly"
    ADD CONSTRAINT "station_readings_hourly_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "public"."stations"("id");

--
-- Name: station_readings station_readings_station_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_readings"
    ADD CONSTRAINT "station_readings_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "public"."stations"("id");

--
-- Name: station_weather station_weather_station_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY "public"."station_weather"
    ADD CONSTRAINT "station_weather_station_id_fkey" FOREIGN KEY ("station_id") REFERENCES "public"."stations"("id");

--
-- Name: cams_daily_summary; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."cams_daily_summary" ENABLE ROW LEVEL SECURITY;

--
-- Name: cams_grid; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."cams_grid" ENABLE ROW LEVEL SECURITY;

--
-- Name: city_cams_hourly; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."city_cams_hourly" ENABLE ROW LEVEL SECURITY;

--
-- Name: city_forecast_daily; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."city_forecast_daily" ENABLE ROW LEVEL SECURITY;

--
-- Name: city_pm25_hourly; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."city_pm25_hourly" ENABLE ROW LEVEL SECURITY;

--
-- Name: fire_points; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."fire_points" ENABLE ROW LEVEL SECURITY;

--
-- Name: power_plants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."power_plants" ENABLE ROW LEVEL SECURITY;

--
-- Name: station_baseline; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."station_baseline" ENABLE ROW LEVEL SECURITY;

--
-- Name: station_fire_pressure; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."station_fire_pressure" ENABLE ROW LEVEL SECURITY;

--
-- Name: station_readings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."station_readings" ENABLE ROW LEVEL SECURITY;

--
-- Name: station_readings_hourly; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."station_readings_hourly" ENABLE ROW LEVEL SECURITY;

--
-- Name: station_weather; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."station_weather" ENABLE ROW LEVEL SECURITY;

--
-- Name: stations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."stations" ENABLE ROW LEVEL SECURITY;

--
-- Name: weather_readings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE "public"."weather_readings" ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--
