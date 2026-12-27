/**
 * DeepSeek API list prices in CNY, effective-dated and kept in integer
 * micro-yuan (1 CNY = 1,000,000 micro-yuan) to avoid floating sums.
 *
 * Current table: official Chinese pricing page checked 2026-12-26.
 * The table became effective at 2026-08-16 16:00 UTC (2026-08-17 00:00
 * Beijing). Calls before that instant have no known price in this version and
 * are reported as unpriced rather than repriced with today's rates.
 *
 * @module peak-valley-ledger/price-schedule
 */

import { classifyPeriod } from './period-rules.js'

/** Published currency for this schedule. */
export const CURRENCY = 'CNY'

/** Human-readable revision date of the checked official price page. */
export const PRICING_REVISION = '2026-12-26'

/** Instant at which this price table became effective. */
export const PRICE_EFFECTIVE_FROM = Date.UTC(2026, 7, 16, 16, 0, 0)

/** Routes treated as official DeepSeek API routes. */
export const OFFICIAL_PROVIDERS = Object.freeze(['deepseek-official', 'deepseek-account'])

/**
 * Model ids billed at the same published rate.
 * The official footnote also accepts the two legacy Flash names.
 */
export const MODEL_ALIASES = Object.freeze({
  'deepseek-flash': 'deepseek-flash',
  'deepseek-v4-flash': 'deepseek-flash',
  'deepseek-v4-flash-vision-exp': 'deepseek-flash',
  'deepseek-v4-pro': 'deepseek-v4-pro',
})

/**
 * Per-million-token prices in micro-yuan. These are exactly the official
 * CNY/M numbers expressed in integer micro-yuan per million tokens, e.g.
 * flash cache-hit peak = 0.04 CNY/M = 40,000 micro-yuan/M.
 */
const MODEL_PRICES = Object.freeze({
  'deepseek-flash': Object.freeze({
    peak: Object.freeze({
      cacheHit: 40_000,
      cacheMiss: 2_000_000,
      output: 8_000_000,
    }),
    offPeak: Object.freeze({
      cacheHit: 20_000,
      cacheMiss: 1_000_000,
      output: 4_000_000,
    }),
  }),
  'deepseek-v4-pro': Object.freeze({
    peak: Object.freeze({
      cacheHit: 300_000,
      cacheMiss: 9_000_000,
      output: 27_000_000,
    }),
    offPeak: Object.freeze({
      cacheHit: 150_000,
      cacheMiss: 4_500_000,
      output: 13_500_000,
    }),
  }),
})

/**
 * Effective-dated model price tables, oldest first.
 * Add a new entry instead of editing old rates if a later price change is
 * published; calls are priced with the last entry at or before their time.
 */
export const PRICE_SCHEDULES = Object.freeze([
  Object.freeze({
    id: 'deepseek-cny-2026-08-17',
    effectiveFrom: PRICE_EFFECTIVE_FROM,
    currency: CURRENCY,
    models: MODEL_PRICES,
  }),
])

const PROVIDER_SET = new Set(OFFICIAL_PROVIDERS)

/**
 * Resolve the effective price table for one instant.
 * @param {number} at - Unix epoch milliseconds.
 * @returns {typeof PRICE_SCHEDULES[number] | null} The active table or null.
 */
export function priceScheduleAt(at) {
  if (!Number.isFinite(at)) return null
  let selected = null
  for (const schedule of PRICE_SCHEDULES) {
    if (schedule.effectiveFrom <= at) selected = schedule
  }
  return selected
}

/**
 * Read a finite, non-negative token count.
 * @param {unknown} value - Candidate field.
 * @returns {number | null} The count, or null when invalid/absent.
 */
function readCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * Normalize DSH TokenUsage into the three billable buckets.
 * `inputTokens` is the uncached input in DSH, while `cacheReadTokens` is the
 * cached part; DeepSeek has no separately-priced cache-write bucket, so any
 * cache-write tokens are folded into cache-miss input. Reasoning tokens are
 * already part of output and are not added again.
 * @param {unknown} usage - DSH usage record.
 * @returns {{
 *   valid: true, cacheHit: number, cacheMiss: number, output: number
 * } | { valid: false }} Normalized buckets, or invalid usage.
 */
export function normalizeTokenUsage(usage) {
  if (typeof usage !== 'object' || usage === null) return { valid: false }
  const input = readCount(usage.inputTokens)
  const output = readCount(usage.outputTokens)
  // DSH's TokenUsage always has these two. Without both there is no sound
  // billable basis, so do not silently invent one.
  if (input === null || output === null) return { valid: false }
  const cacheRead = readCount(usage.cacheReadTokens) ?? 0
  const cacheWrite = readCount(usage.cacheWriteTokens) ?? 0
  return {
    valid: true,
    cacheHit: cacheRead,
    cacheMiss: input + cacheWrite,
    output,
  }
}

/**
 * Convert one token bucket to micro-yuan.
 * @param {number} tokens - Token count.
 * @param {number} microPerMillion - Price in micro-yuan per million tokens.
 * @returns {number} Rounded cost in micro-yuan.
 */
function costMicros(tokens, microPerMillion) {
  // Multiply by the per-token price first so very large counts keep their
  // precision without an intermediate token*price-per-million overflow.
  return Math.round(tokens * (microPerMillion / 1_000_000))
}

/**
 * Cost each token bucket under one period's rates.
 * @param {{ cacheHit: number, cacheMiss: number, output: number }} tokens - Normalized tokens.
 * @param {{ cacheHit: number, cacheMiss: number, output: number }} prices - Rate table.
 * @returns {{ cacheHit: number, cacheMiss: number, output: number }} Micro-yuan by bucket.
 */
function bucketCostMicros(tokens, prices) {
  return {
    cacheHit: costMicros(tokens.cacheHit, prices.cacheHit),
    cacheMiss: costMicros(tokens.cacheMiss, prices.cacheMiss),
    output: costMicros(tokens.output, prices.output),
  }
}

/**
 * Price one model call at its approximate start time.
 * @param {{
 *   at: number,
 *   provider: string,
 *   model: string,
 *   usage: unknown
 * }} call - Call facts. `at` is the approximate request start.
 * @returns {{
 *   priced: boolean,
 *   reason: string | null,
 *   provider: string,
 *   model: string,
 *   at: number,
 *   period: 'peak' | 'offPeak' | null,
 *   calendarCovered: boolean,
 *   tokens: { cacheHit: number, cacheMiss: number, output: number } | null,
 *   bucketCostMicros: { cacheHit: number, cacheMiss: number, output: number },
 *   peakBucketCostMicros: { cacheHit: number, cacheMiss: number, output: number },
 *   costMicros: number,
 *   peakEquivalentMicros: number,
 *   savingsMicros: number,
 *   priceScheduleId: string | null
 * }} The priced or unpriced result. Unpriced calls never contribute a silent
 * zero; the reason and tokens travel with the result.
 */
export function priceCall(call) {
  const at = call.at
  const provider = typeof call.provider === 'string' ? call.provider : String(call.provider)
  const modelInput = typeof call.model === 'string' ? call.model : String(call.model)
  const canonicalModel = Object.hasOwn(MODEL_ALIASES, modelInput)
    ? MODEL_ALIASES[modelInput]
    : modelInput

  /** @type {ReturnType<typeof priceCall>} */
  const base = {
    priced: false,
    reason: null,
    provider,
    model: canonicalModel,
    at,
    period: null,
    calendarCovered: false,
    tokens: null,
    bucketCostMicros: { cacheHit: 0, cacheMiss: 0, output: 0 },
    peakBucketCostMicros: { cacheHit: 0, cacheMiss: 0, output: 0 },
    costMicros: 0,
    peakEquivalentMicros: 0,
    savingsMicros: 0,
    priceScheduleId: null,
  }

  if (!Number.isFinite(at) || Number.isNaN(new Date(at).getTime())) {
    return { ...base, reason: 'invalid-time' }
  }

  const period = classifyPeriod(at)
  base.period = period.period
  base.calendarCovered = period.covered

  const tokens = normalizeTokenUsage(call.usage)
  if (!tokens.valid) return { ...base, reason: 'invalid-usage' }
  base.tokens = {
    cacheHit: tokens.cacheHit,
    cacheMiss: tokens.cacheMiss,
    output: tokens.output,
  }

  const schedule = priceScheduleAt(at)
  if (schedule === null) return { ...base, reason: 'before-price-schedule' }
  base.priceScheduleId = schedule.id

  if (!PROVIDER_SET.has(provider)) return { ...base, reason: 'unknown-provider' }
  if (!Object.hasOwn(schedule.models, canonicalModel)) {
    return { ...base, reason: 'unknown-model' }
  }

  const rates = schedule.models[canonicalModel]
  const actualRates = period.period === 'peak' ? rates.peak : rates.offPeak
  const peakRates = rates.peak
  const actualBuckets = bucketCostMicros(tokens, actualRates)
  const peakBuckets = bucketCostMicros(tokens, peakRates)
  const actual = actualBuckets.cacheHit + actualBuckets.cacheMiss + actualBuckets.output
  const peakEquivalent = peakBuckets.cacheHit + peakBuckets.cacheMiss + peakBuckets.output
  return {
    ...base,
    priced: true,
    reason: null,
    bucketCostMicros: actualBuckets,
    peakBucketCostMicros: peakBuckets,
    costMicros: actual,
    peakEquivalentMicros: peakEquivalent,
    savingsMicros: Math.max(0, peakEquivalent - actual),
  }
}
