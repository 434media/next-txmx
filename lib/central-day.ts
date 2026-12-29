const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The day it is in San Antonio, as YYYY-MM-DD, `daysAhead` days from today. Event dates are San Antonio days; in UTC
 * tomorrow starts at 6 or 7 PM here, while tonight's card is still on.
 */
export function centralDay(daysAhead = 0, now: Date = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now)
  // Counted on the calendar, so the clock change never skips or repeats a day.
  return new Date(Date.parse(today) + daysAhead * DAY_MS).toISOString().slice(0, 10)
}
