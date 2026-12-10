/**
 * How long the backend lets a city page wait for its drivers (the scientific context, the heaviest
 * part of a cold build) before it goes without them.
 */
export const CITY_DRIVERS_DEADLINE_MS = 6000;

/**
 * How long the city page waits for the API while it renders. Above the drivers deadline, so a cold
 * build shows the data instead of "not available right now" (a test in the frontend holds it there).
 */
export const CITY_PAGE_FETCH_TIMEOUT_MS = 7000;
