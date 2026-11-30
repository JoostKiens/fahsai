-- JOO-140: the stations each hourly blend left out as the faulty one of a disagreeing pair
-- (lib/cityBlend.ts, withoutFaultyOfPair), so the city page's measured list hides the same ones
-- instead of repeating the rule. Null on rows written before this column.
ALTER TABLE "public"."city_pm25_hourly" ADD COLUMN "excluded_station_ids" "text"[];

-- Rollback:
--   ALTER TABLE "public"."city_pm25_hourly" DROP COLUMN "excluded_station_ids";
