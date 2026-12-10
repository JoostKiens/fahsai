/**
 * How long after a cold build of a city page starts the backend stops waiting for its drivers (the
 * scientific context, the heaviest part) and builds the page without them. Counted from the start
 * of the build, so the reads before the drivers spend the same budget.
 */
export const CITY_DRIVERS_DEADLINE_MS = 6000;

/**
 * How long the city page waits for the API while it renders. Above the drivers deadline, so a cold
 * build shows the data instead of "not available right now". The second between them is for the
 * round trip, the cache write and any read that outlasts the drivers. A frontend test holds it.
 */
export const CITY_PAGE_FETCH_TIMEOUT_MS = 7000;
