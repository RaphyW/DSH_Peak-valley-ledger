/**
 * `peakValleyCost` Session projection registration.
 *
 * The state is an aggregate plus a small tracking tail (the open step and
 * active compactions). The wire view is flat so the Client renders directly
 * from it; the client also receives the published time-period rules so its
 * clock-only "current period" display uses the same holiday calendar.
 *
 * Any change to the prices, effective dates, holiday calendar, usage mapping,
 * or fold semantics must bump `stateVersion`; otherwise a cached projection
 * checkpoint can keep old amounts. The current version is checked against the
 * official CNY table effective 2026-08-17.
 *
 * @module peak-valley-ledger/projection
 */

import { z } from 'zod'

import {
  BEIJING_OFFSET_MINUTES,
  CALENDAR_COVERAGE_YEARS,
  HOLIDAYS_BY_YEAR,
  PEAK_WINDOWS,
} from './period-rules.js'
import {
  CURRENCY,
  PRICE_EFFECTIVE_FROM,
  PRICING_REVISION,
} from './price-schedule.js'
import {
  applyCostEvent,
  createCostState,
} from './cost-fold.js'

/** Public projection key read by the Client. */
export const PEAK_VALLEY_COST_KEY = 'peakValleyCost'

/** The schema version persisted with each checkpoint. */
export const PEAK_VALLEY_COST_STATE_VERSION = 1

const count = z.number().int().nonnegative()
const tokenCount = z.number().nonnegative().finite()
const micros = z.number().int().nonnegative()
const timestamp = z.number().nonnegative().finite()

const bucketSchema = z.object({
  tokens: tokenCount,
  costMicros: micros,
}).strict()

const useSchema = z.object({
  key: z.string(),
  calls: count,
  costMicros: micros,
}).strict()

const modelSchema = z.object({
  provider: z.string(),
  model: z.string(),
  pricedCalls: count,
  unpricedCalls: count,
  costMicros: micros,
}).strict()

const recentSchema = z.object({
  at: timestamp.nullable(),
  provider: z.string(),
  model: z.string(),
  use: z.string(),
  period: z.enum(['peak', 'offPeak']).nullable(),
  costMicros: micros,
  priced: z.boolean(),
}).strict()

const summaryShape = {
  totalMicros: micros,
  peakMicros: micros,
  offPeakMicros: micros,
  savingsMicros: micros,
  pricedCalls: count,
  unpricedCalls: count,
  calendarUncoveredCalls: count,
  buckets: z.object({
    cacheHit: bucketSchema,
    cacheMiss: bucketSchema,
    output: bucketSchema,
  }).strict(),
  uses: z.array(useSchema),
  models: z.array(modelSchema),
  unpricedByReason: z.record(z.string(), count),
  recent: z.array(recentSchema),
}

const summarySchema = z.object(summaryShape).strict()

const stepSchema = z.object({
  turn: count,
  step: count,
  requestAt: timestamp,
}).strict()

const stateSchema = z.object({
  inheritedUntil: count,
  step: stepSchema.nullable(),
  compactions: z.record(z.string(), timestamp),
  summary: summarySchema,
}).strict()

const rulesSchema = z.object({
  offsetMinutes: z.number().int(),
  peakWindows: z.array(z.tuple([z.number().int(), z.number().int()])),
  holidays: z.array(z.string()),
  coveredYears: z.array(z.number().int()),
}).strict()

const pricingSchema = z.object({
  currency: z.string(),
  revision: z.string(),
  effectiveFrom: timestamp,
}).strict()

const viewSchema = z.object({
  ...summaryShape,
  rules: rulesSchema,
  pricing: pricingSchema,
}).strict()

/** Time rules published to the Client for its clock-based period display. */
const RULES = Object.freeze({
  offsetMinutes: BEIJING_OFFSET_MINUTES,
  peakWindows: Object.freeze(
    PEAK_WINDOWS.map(window => Object.freeze([window.start, window.end])),
  ),
  holidays: Object.freeze(Object.values(HOLIDAYS_BY_YEAR).flat()),
  coveredYears: Object.freeze([...CALENDAR_COVERAGE_YEARS]),
})

/** Price provenance displayed in the expanded panel. */
const PRICING = Object.freeze({
  currency: CURRENCY,
  revision: PRICING_REVISION,
  effectiveFrom: PRICE_EFFECTIVE_FROM,
})

/**
 * Raw view results keyed by the summary object. A tracking-only event keeps
 * the same summary reference and therefore the same published view; the
 * engine's Object.is gate then suppresses a redundant client update.
 */
const viewCache = new WeakMap()

/**
 * Build or reuse the client view for a state.
 * @param {object} state - Projection state.
 * @returns {object} Flat wire view.
 */
function viewOf(state) {
  const summary = state.summary
  const cached = viewCache.get(summary)
  if (cached !== undefined) return cached
  const view = { ...summary, rules: RULES, pricing: PRICING }
  viewCache.set(summary, view)
  return view
}

/** The registered `peakValleyCost` unit. */
export const peakValleyCostProjection = {
  key: PEAK_VALLEY_COST_KEY,
  stateVersion: PEAK_VALLEY_COST_STATE_VERSION,
  stateSchema,
  init: (_header, inheritedEventCount) => createCostState(inheritedEventCount),
  apply: applyCostEvent,
  wire: {
    viewSchema,
    view: viewOf,
    // No list row renders this; only the open conversation's dock reads it.
    summary: false,
  },
}
