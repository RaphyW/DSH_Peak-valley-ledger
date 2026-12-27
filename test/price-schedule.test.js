import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CURRENCY,
  PRICE_EFFECTIVE_FROM,
  PRICE_SCHEDULES,
  priceCall,
  priceScheduleAt,
} from '../lib/price-schedule.js'

/**
 * Parse a Beijing-wall-clock ISO string into epoch milliseconds.
 * @param {string} value - ISO local time without an offset.
 * @returns {number} Unix epoch milliseconds.
 */
function bj(value) {
  return Date.parse(`${value}+08:00`)
}

const FLASH_USAGE = Object.freeze({
  inputTokens: 120_000,
  outputTokens: 30_000,
  cacheReadTokens: 40_000,
})

const PRO_USAGE = Object.freeze({
  inputTokens: 300_000,
  outputTokens: 100_000,
  cacheReadTokens: 200_000,
})

const COMPACTION_USAGE = Object.freeze({
  inputTokens: 10_000,
  outputTokens: 5_000,
})

test('the checked price table and currency are present', () => {
  assert.equal(CURRENCY, 'CNY')
  assert.equal(PRICE_SCHEDULES.length, 1)
  assert.equal(PRICE_SCHEDULES[0].currency, 'CNY')
  assert.equal(priceScheduleAt(PRICE_EFFECTIVE_FROM - 1), null)
  assert.equal(priceScheduleAt(PRICE_EFFECTIVE_FROM), PRICE_SCHEDULES[0])
})

test('sample A: Flash at a weekday peak is 0.4816 CNY', () => {
  const result = priceCall({
    at: bj('2026-12-29T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: FLASH_USAGE,
  })
  assert.equal(result.priced, true)
  assert.equal(result.period, 'peak')
  assert.deepEqual(result.tokens, {
    cacheHit: 40_000,
    cacheMiss: 120_000,
    output: 30_000,
  })
  assert.equal(result.costMicros, 481_600)
  assert.equal(result.peakEquivalentMicros, 481_600)
  assert.equal(result.savingsMicros, 0)
  assert.deepEqual(result.bucketCostMicros, {
    cacheHit: 1_600,
    cacheMiss: 240_000,
    output: 240_000,
  })
})

test('sample A-prime: the same usage on a holiday is 0.2408 CNY', () => {
  const result = priceCall({
    at: bj('2026-10-01T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: FLASH_USAGE,
  })
  assert.equal(result.priced, true)
  assert.equal(result.period, 'offPeak')
  assert.equal(result.costMicros, 240_800)
  assert.equal(result.peakEquivalentMicros, 481_600)
  assert.equal(result.savingsMicros, 240_800)
  assert.deepEqual(result.bucketCostMicros, {
    cacheHit: 800,
    cacheMiss: 120_000,
    output: 120_000,
  })
})

test('sample B: V4 Pro at a Saturday night is 2.73 CNY', () => {
  const result = priceCall({
    at: bj('2026-12-26T23:00:00'),
    provider: 'deepseek-account',
    model: 'deepseek-v4-pro',
    usage: PRO_USAGE,
  })
  assert.equal(result.priced, true)
  assert.equal(result.period, 'offPeak')
  assert.equal(result.costMicros, 2_730_000)
  assert.equal(result.peakEquivalentMicros, 5_460_000)
  assert.equal(result.savingsMicros, 2_730_000)
})

test('sample C: a Flash compaction at a Saturday night is 0.03 CNY', () => {
  const result = priceCall({
    at: bj('2026-12-26T23:05:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: COMPACTION_USAGE,
  })
  assert.equal(result.priced, true)
  assert.equal(result.period, 'offPeak')
  assert.equal(result.costMicros, 30_000)
})

test('the mixed sample totals 3.2416 CNY', () => {
  const calls = [
    { at: bj('2026-12-29T10:00:00'), provider: 'deepseek-official', model: 'deepseek-flash', usage: FLASH_USAGE },
    { at: bj('2026-12-26T23:00:00'), provider: 'deepseek-account', model: 'deepseek-v4-pro', usage: PRO_USAGE },
    { at: bj('2026-12-26T23:05:00'), provider: 'deepseek-official', model: 'deepseek-flash', usage: COMPACTION_USAGE },
  ].map(priceCall)
  assert.equal(calls.reduce((sum, call) => sum + call.costMicros, 0), 3_241_600)
})

test('legacy Flash names bill as Flash', () => {
  const canonical = priceCall({
    at: bj('2026-12-29T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: FLASH_USAGE,
  })
  for (const alias of ['deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
    const result = priceCall({
      at: bj('2026-12-29T10:00:00'),
      provider: 'deepseek-official',
      model: alias,
      usage: FLASH_USAGE,
    })
    assert.equal(result.priced, true, alias)
    assert.equal(result.model, 'deepseek-flash', alias)
    assert.equal(result.costMicros, canonical.costMicros, alias)
  }
})

test('cache-write tokens count as cache-miss input and reasoning is not added twice', () => {
  const result = priceCall({
    at: bj('2026-12-29T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: {
      inputTokens: 1_000,
      outputTokens: 100,
      cacheReadTokens: 200,
      cacheWriteTokens: 300,
      reasoningTokens: 50,
    },
  })
  assert.deepEqual(result.tokens, {
    cacheHit: 200,
    cacheMiss: 1_300,
    output: 100,
  })
  assert.equal(result.costMicros, 3_408)
})

test('unpriced calls carry their reason and never disappear into zero', () => {
  const sample = {
    at: bj('2026-12-29T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: FLASH_USAGE,
  }
  const unknownProvider = priceCall({ ...sample, provider: 'some-other-provider' })
  assert.equal(unknownProvider.priced, false)
  assert.equal(unknownProvider.reason, 'unknown-provider')
  assert.deepEqual(unknownProvider.tokens, { cacheHit: 40_000, cacheMiss: 120_000, output: 30_000 })

  const unknownModel = priceCall({ ...sample, model: 'deepseek-unknown-demo' })
  assert.equal(unknownModel.priced, false)
  assert.equal(unknownModel.reason, 'unknown-model')

  const beforeSchedule = priceCall({
    ...sample,
    at: Date.parse('2026-08-16T15:59:59Z'),
  })
  assert.equal(beforeSchedule.priced, false)
  assert.equal(beforeSchedule.reason, 'before-price-schedule')
  assert.equal(beforeSchedule.period, 'offPeak')

  const validFrom = priceCall({
    ...sample,
    at: PRICE_EFFECTIVE_FROM,
  })
  assert.equal(validFrom.priced, true)
})

test('missing or invalid usage and invalid time are explicit failures', () => {
  const base = {
    at: bj('2026-12-29T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
  }
  for (const usage of [null, {}, { inputTokens: 100 }, { inputTokens: -1, outputTokens: 1 }]) {
    const result = priceCall({ ...base, usage })
    assert.equal(result.priced, false)
    assert.equal(result.reason, 'invalid-usage')
  }
  const invalidTime = priceCall({ ...base, at: Number.NaN, usage: FLASH_USAGE })
  assert.equal(invalidTime.priced, false)
  assert.equal(invalidTime.reason, 'invalid-time')
})

test('the effective-date price works at the exact published instant', () => {
  const result = priceCall({
    at: PRICE_EFFECTIVE_FROM,
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: FLASH_USAGE,
  })
  assert.equal(result.priced, true)
  assert.equal(result.period, 'offPeak')
  assert.equal(result.costMicros, 240_800)
})

test('calls after the holiday table is covered still price but flag coverage', () => {
  const result = priceCall({
    at: bj('2028-01-03T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: FLASH_USAGE,
  })
  assert.equal(result.priced, true)
  assert.equal(result.period, 'peak')
  assert.equal(result.calendarCovered, false)
})
