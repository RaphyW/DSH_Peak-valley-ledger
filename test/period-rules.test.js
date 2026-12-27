import assert from 'node:assert/strict'
import test from 'node:test'

import {
  beijingParts,
  classifyPeriod,
  nextTransition,
} from '../lib/period-rules.js'

/**
 * Parse a Beijing-wall-clock ISO string into epoch milliseconds.
 * @param {string} value - ISO local time without an offset.
 * @returns {number} Unix epoch milliseconds.
 */
function bj(value) {
  return Date.parse(`${value}+08:00`)
}

test('classifies a plain weekday inside and outside both peak windows', () => {
  assert.equal(classifyPeriod(bj('2026-12-29T10:00:00')).period, 'peak')
  assert.equal(classifyPeriod(bj('2026-12-29T15:00:00')).period, 'peak')
  assert.equal(classifyPeriod(bj('2026-12-29T12:30:00')).period, 'offPeak')
  assert.equal(classifyPeriod(bj('2026-12-29T23:00:00')).period, 'offPeak')
})

test('uses half-open windows at every boundary', () => {
  const cases = [
    ['2026-12-29T08:59:59', 'offPeak'],
    ['2026-12-29T09:00:00', 'peak'],
    ['2026-12-29T11:59:59', 'peak'],
    ['2026-12-29T12:00:00', 'offPeak'],
    ['2026-12-29T13:59:59', 'offPeak'],
    ['2026-12-29T14:00:00', 'peak'],
    ['2026-12-29T17:59:59', 'peak'],
    ['2026-12-29T18:00:00', 'offPeak'],
  ]
  for (const [time, expected] of cases) {
    assert.equal(classifyPeriod(bj(time)).period, expected, time)
  }
})

test('converts an instant to Beijing time before classifying', () => {
  // 01:00 UTC is 09:00 in Beijing, so this must be peak rather than off-peak.
  assert.equal(classifyPeriod(Date.parse('2026-12-29T01:00:00Z')).period, 'peak')
  assert.deepEqual(
    {
      dateKey: beijingParts(Date.parse('2026-12-28T16:30:00Z')).dateKey,
      hour: beijingParts(Date.parse('2026-12-28T16:30:00Z')).hour,
      minute: beijingParts(Date.parse('2026-12-28T16:30:00Z')).minute,
    },
    { dateKey: '2026-12-29', hour: 0, minute: 30 },
  )
})

test('weekends are off-peak all day, including make-up work weekends', () => {
  assert.equal(classifyPeriod(bj('2026-12-26T10:00:00')).period, 'offPeak')
  assert.equal(classifyPeriod(bj('2026-02-14T10:00:00')).period, 'offPeak') // make-up work Saturday
  assert.equal(classifyPeriod(bj('2026-09-20T10:00:00')).period, 'offPeak') // make-up work Sunday
  assert.equal(classifyPeriod(bj('2026-10-10T10:00:00')).period, 'offPeak') // make-up work Saturday
})

test('known public holidays are off-peak on weekdays', () => {
  const springFestival = classifyPeriod(bj('2026-02-16T10:00:00'))
  assert.equal(springFestival.period, 'offPeak')
  assert.equal(springFestival.holiday, true)
  assert.equal(springFestival.covered, true)

  assert.equal(classifyPeriod(bj('2026-10-01T10:00:00')).period, 'offPeak')
  assert.equal(classifyPeriod(bj('2027-02-08T10:00:00')).period, 'offPeak')
  assert.equal(classifyPeriod(bj('2027-06-09T10:00:00')).period, 'offPeak')
  assert.equal(classifyPeriod(bj('2027-09-15T10:00:00')).period, 'offPeak')
})

test('a year without a holiday table is estimated and marked uncovered', () => {
  const result = classifyPeriod(bj('2028-01-03T10:00:00'))
  assert.equal(result.period, 'peak')
  assert.equal(result.covered, false)
  assert.equal(result.holiday, false)
})

test('the next transition follows lunch, evening, weekend, and holiday rules', () => {
  assert.equal(nextTransition(bj('2026-12-29T08:59:59')).at, bj('2026-12-29T09:00:00'))
  assert.equal(nextTransition(bj('2026-12-29T10:30:00')).at, bj('2026-12-29T12:00:00'))
  assert.equal(nextTransition(bj('2026-12-29T12:00:00')).at, bj('2026-12-29T14:00:00'))
  assert.equal(nextTransition(bj('2026-12-29T18:00:00')).at, bj('2026-12-30T09:00:00'))

  // Friday evening runs through the weekend to Monday's opening window.
  assert.equal(nextTransition(bj('2026-12-25T18:00:00')).at, bj('2026-12-28T09:00:00'))

  // National Day week: the next peak is the first ordinary weekday after it.
  assert.equal(nextTransition(bj('2026-10-01T10:00:00')).at, bj('2026-10-08T09:00:00'))

  // Spring Festival 2027 includes a make-up weekend; Monday after is still next.
  assert.equal(nextTransition(bj('2027-02-08T10:00:00')).at, bj('2027-02-15T09:00:00'))
})

test('next transitions carry the period and coverage of the change', () => {
  assert.deepEqual(nextTransition(bj('2026-12-29T10:30:00')), {
    at: bj('2026-12-29T12:00:00'),
    period: 'offPeak',
    covered: true,
    dateKey: '2026-12-29',
  })
  const unknownYear = nextTransition(bj('2028-01-03T10:30:00'))
  assert.equal(unknownYear.period, 'offPeak')
  assert.equal(unknownYear.covered, false)
})
