/**
 * DeepSeek API peak/off-peak rules in Beijing time.
 *
 * The published rule is half-open by our definition: a weekday that is not a
 * Chinese public holiday is in peak from 09:00 to 12:00 and from 14:00 to
 * 18:00; every other instant is off-peak. The official page does not define
 * what happens at an exact boundary, so [start, end) keeps each instant in
 * exactly one period.
 *
 * Holiday dates are the 放假 dates in the State Council notices for 2026 and
 * 2027. Make-up working weekends remain off-peak because the published rule
 * says weekends are off-peak in full.
 *
 * @module peak-valley-ledger/period-rules
 */

/** Beijing has no daylight-saving time, so a fixed offset is sufficient. */
export const BEIJING_OFFSET_MINUTES = 480

/** Peak windows as minute-of-day ranges in Beijing time. */
export const PEAK_WINDOWS = Object.freeze([
  Object.freeze({ start: 9 * 60, end: 12 * 60 }),
  Object.freeze({ start: 14 * 60, end: 18 * 60 }),
])

/** Years whose public-holiday dates are known to this version. */
export const CALENDAR_COVERAGE_YEARS = Object.freeze([2026, 2027])

/**
 * Expand inclusive ISO date ranges into individual Beijing calendar dates.
 * @param {readonly (readonly [string, string])[]} ranges - Inclusive ranges.
 * @returns {string[]} Every date key in the ranges.
 */
function expandDateRanges(ranges) {
  const dates = []
  for (const [start, end] of ranges) {
    const cursor = new Date(`${start}T00:00:00Z`)
    const last = new Date(`${end}T00:00:00Z`)
    while (cursor <= last) {
      dates.push(cursor.toISOString().slice(0, 10))
      cursor.setUTCDate(cursor.getUTCDate() + 1)
    }
  }
  return dates
}

/**
 * Official 放假 dates from:
 * - 2026: 国办发明电〔2025〕7号
 * - 2027: 国办发明电〔2026〕10号
 */
export const HOLIDAYS_BY_YEAR = Object.freeze({
  2026: Object.freeze(expandDateRanges([
    ['2026-01-01', '2026-01-03'], // New Year
    ['2026-02-15', '2026-02-23'], // Spring Festival
    ['2026-04-04', '2026-04-06'], // Qingming
    ['2026-05-01', '2026-05-05'], // Labour Day
    ['2026-06-19', '2026-06-21'], // Dragon Boat
    ['2026-09-25', '2026-09-27'], // Mid-Autumn
    ['2026-10-01', '2026-10-07'], // National Day
  ])),
  2027: Object.freeze(expandDateRanges([
    ['2027-01-01', '2027-01-03'], // New Year
    ['2027-02-05', '2027-02-13'], // Spring Festival
    ['2027-04-03', '2027-04-05'], // Qingming
    ['2027-05-01', '2027-05-05'], // Labour Day
    ['2027-06-09', '2027-06-09'], // Dragon Boat
    ['2027-09-15', '2027-09-15'], // Mid-Autumn
    ['2027-10-01', '2027-10-07'], // National Day
  ])),
})

/** All known holiday dates, independent of year. */
const HOLIDAY_SET = new Set(Object.values(HOLIDAYS_BY_YEAR).flat())

/** Offsets and milliseconds, kept named for readability. */
const MINUTE_MS = 60_000
const BEIJING_OFFSET_MS = BEIJING_OFFSET_MINUTES * MINUTE_MS
const DAY_MS = 86_400_000

/**
 * Every minute-of-day at which the period can change. 00:00 is included so
 * future rules with a window touching midnight keep the same scanner.
 */
const TRANSITION_MINUTES = Object.freeze(
  [...new Set([0, ...PEAK_WINDOWS.flatMap(window => [window.start, window.end])])]
    .sort((left, right) => left - right),
)

/**
 * Throw for a timestamp that cannot identify an instant.
 * @param {number} ms - Unix epoch milliseconds.
 */
function assertTimestamp(ms) {
  if (!Number.isFinite(ms) || Number.isNaN(new Date(ms).getTime())) {
    throw new RangeError(`invalid timestamp: ${String(ms)}`)
  }
}

/**
 * Calendar parts of one instant in Beijing time.
 * @param {number} ms - Unix epoch milliseconds.
 * @returns {{
 *   year: number, month: number, day: number, weekday: number, isWeekday: boolean,
 *   hour: number, minute: number, minuteOfDay: number, dateKey: string
 * }} The Beijing calendar reading. Weekday is 0 = Sunday through 6 = Saturday.
 */
export function beijingParts(ms) {
  assertTimestamp(ms)
  const d = new Date(ms + BEIJING_OFFSET_MS)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth() + 1
  const day = d.getUTCDate()
  const hour = d.getUTCHours()
  const minute = d.getUTCMinutes()
  const second = d.getUTCSeconds()
  const millisecond = d.getUTCMilliseconds()
  const weekday = d.getUTCDay()
  const dateKey = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return {
    year,
    month,
    day,
    weekday,
    isWeekday: weekday >= 1 && weekday <= 5,
    hour,
    minute,
    minuteOfDay: hour * 60 + minute + second / 60 + millisecond / 60_000,
    dateKey,
  }
}

/**
 * Whether a timestamp falls inside one of the published peak windows.
 * Holidays and weekends are checked separately.
 * @param {number} ms - Unix epoch milliseconds.
 * @returns {boolean} True inside [09:00, 12:00) or [14:00, 18:00) Beijing time.
 */
export function isInsidePeakWindow(ms) {
  const parts = beijingParts(ms)
  return PEAK_WINDOWS.some(window => parts.minuteOfDay >= window.start && parts.minuteOfDay < window.end)
}

/**
 * Classify one instant as peak or off-peak.
 * For a year without a holiday table, weekdays are treated as workdays and
 * the result is marked uncovered so callers can warn about the estimate.
 * @param {number} ms - Unix epoch milliseconds.
 * @returns {{
 *   period: 'peak' | 'offPeak', covered: boolean, holiday: boolean,
 *   year: number, month: number, day: number, weekday: number, isWeekday: boolean,
 *   hour: number, minute: number, minuteOfDay: number, dateKey: string
 * }} The classification plus the Beijing calendar reading behind it.
 */
export function classifyPeriod(ms) {
  const parts = beijingParts(ms)
  const covered = Object.hasOwn(HOLIDAYS_BY_YEAR, parts.year)
  const holiday = covered && HOLIDAY_SET.has(parts.dateKey)
  const peak = parts.isWeekday && !holiday && isInsidePeakWindow(ms)
  return {
    ...parts,
    period: peak ? 'peak' : 'offPeak',
    covered,
    holiday,
  }
}

/**
 * Find the first future period change.
 * The scanner walks future Beijing calendar days and checks each window
 * boundary (plus local midnight, for future rule shapes). The first boundary
 * whose classification differs from the current period is the answer.
 * @param {number} ms - Unix epoch milliseconds.
 * @returns {{
 *   at: number, period: 'peak' | 'offPeak', covered: boolean, dateKey: string
 * } | null} The next change, or null if no change occurs within 370 days.
 */
export function nextTransition(ms) {
  assertTimestamp(ms)
  const current = classifyPeriod(ms)
  const shifted = new Date(ms + BEIJING_OFFSET_MS)
  const firstBeijingDayStart = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate(),
  ) - BEIJING_OFFSET_MS

  // 370 days covers a complete year plus the largest holiday break.
  for (let day = 0; day < 370; day += 1) {
    const dayStart = firstBeijingDayStart + day * DAY_MS
    for (const minute of TRANSITION_MINUTES) {
      const at = dayStart + minute * MINUTE_MS
      if (at <= ms) continue
      const next = classifyPeriod(at)
      if (next.period !== current.period) {
        return {
          at,
          period: next.period,
          covered: next.covered,
          dateKey: next.dateKey,
        }
      }
    }
  }
  return null
}
