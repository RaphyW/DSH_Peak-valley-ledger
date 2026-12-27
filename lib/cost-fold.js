/**
 * Pure fold from durable Session events to the billable-call summary consumed
 * by the client view. No clock, service, or I/O is consulted here.
 *
 * Timing is intentionally approximate for the public peak/off-peak split:
 * - chat: step start, then the latest request/header, request/context,
 *   failed attempt, or retry start before the final assistant message;
 * - compaction: compaction start, else the summary event time.
 *
 * @module peak-valley-ledger/cost-fold
 */

import { priceCall } from './price-schedule.js'

/** Bound on the recent-call rows kept in state. */
export const RECENT_LIMIT = 8

/** Display order of billing purposes. */
export const USE_ORDER = Object.freeze({ chat: 0, compaction: 1 })

const USE_KEYS = Object.freeze(['chat', 'compaction'])

/**
 * A fresh, empty view summary. Every state has its own summary object so a
 * changed billable call replaces the reference and a tracking-only event can
 * keep the view object stable.
 * @returns {object} Empty summary.
 */
export function emptySummary() {
  return {
    totalMicros: 0,
    peakMicros: 0,
    offPeakMicros: 0,
    savingsMicros: 0,
    pricedCalls: 0,
    unpricedCalls: 0,
    calendarUncoveredCalls: 0,
    buckets: {
      cacheHit: { tokens: 0, costMicros: 0 },
      cacheMiss: { tokens: 0, costMicros: 0 },
      output: { tokens: 0, costMicros: 0 },
    },
    uses: [],
    models: [],
    unpricedByReason: {},
    recent: [],
  }
}

/**
 * Initial projection state.
 * @param {number} inheritedEventCount - Prefix length inherited from a fork.
 * @returns {object} Initial state.
 */
export function createCostState(inheritedEventCount = 0) {
  const inheritedUntil = Number.isFinite(inheritedEventCount)
    ? Math.max(0, Math.trunc(inheritedEventCount))
    : 0
  return {
    inheritedUntil,
    step: null,
    compactions: {},
    summary: emptySummary(),
  }
}

/**
 * Earliest defensible start time for one request: the tracked start, with
 * the message/event time as fallback and an upper bound. It also protects
 * callers from a malformed event time.
 * @param {number | null | undefined} start - Tracked request start.
 * @param {number | null | undefined} end - Event time of the settled call.
 * @returns {number | null | undefined} Billing-time proxy.
 */
function startTime(start, end) {
  if (Number.isFinite(start) && Number.isFinite(end)) return Math.min(start, end)
  if (Number.isFinite(start)) return start
  return end
}

/**
 * Whether the tracked step is the one an event belongs to.
 * @param {object | null} step - Current tracked step.
 * @param {unknown} turn - Event turn.
 * @param {unknown} stepNumber - Event step.
 * @returns {boolean} True when they match.
 */
function matchesStep(step, turn, stepNumber) {
  return step !== null && step.turn === turn && step.step === stepNumber
}

/**
 * Update the per-use totals with one priced call.
 * @param {readonly object[]} uses - Previous rows.
 * @param {'chat' | 'compaction'} key - Purpose.
 * @param {number} costMicros - Priced cost.
 * @returns {object[]} New rows sorted by purpose.
 */
function updateUses(uses, key, costMicros) {
  let found = false
  const next = uses.map((row) => {
    if (row.key !== key) return row
    found = true
    return { ...row, calls: row.calls + 1, costMicros: row.costMicros + costMicros }
  })
  if (!found) next.push({ key, calls: 1, costMicros })
  next.sort((left, right) => (
    (USE_ORDER[left.key] ?? 99) - (USE_ORDER[right.key] ?? 99)
  ))
  return next
}

/**
 * Update the provider/model row for one call, priced or unpriced.
 * @param {readonly object[]} models - Previous rows.
 * @param {string} provider - Provider route.
 * @param {string} model - Canonical model id.
 * @param {boolean} priced - Whether the call had a price.
 * @param {number} costMicros - Priced cost.
 * @returns {object[]} New rows in display order.
 */
function updateModels(models, provider, model, priced, costMicros) {
  let found = false
  const next = models.map((row) => {
    if (row.provider !== provider || row.model !== model) return row
    found = true
    return {
      ...row,
      pricedCalls: row.pricedCalls + (priced ? 1 : 0),
      unpricedCalls: row.unpricedCalls + (priced ? 0 : 1),
      costMicros: row.costMicros + (priced ? costMicros : 0),
    }
  })
  if (!found) {
    next.push({
      provider,
      model,
      pricedCalls: priced ? 1 : 0,
      unpricedCalls: priced ? 0 : 1,
      costMicros: priced ? costMicros : 0,
    })
  }
  next.sort((left, right) => (
    right.costMicros - left.costMicros
    || right.pricedCalls - left.pricedCalls
    || right.unpricedCalls - left.unpricedCalls
    || left.model.localeCompare(right.model)
    || left.provider.localeCompare(right.provider)
  ))
  return next
}

/**
 * Sort recent calls newest-first, with an unknown time last.
 * @param {readonly object[]} recent - Rows.
 * @returns {object[]} Sorted copy.
 */
function sortRecent(recent) {
  return [...recent].sort((left, right) => (
    (right.at === null ? -Infinity : right.at) - (left.at === null ? -Infinity : left.at)
  ))
}

/**
 * Account one billable model call.
 * @param {object} state - Previous state.
 * @param {{
 *   at: number | null | undefined,
 *   provider: unknown,
 *   model: unknown,
 *   use: unknown,
 *   usage: unknown
 * }} facts - Call facts.
 * @returns {object} Next state.
 */
function addCall(state, facts) {
  const use = facts.use === 'compaction' ? 'compaction' : 'chat'
  const price = priceCall({
    at: facts.at,
    provider: facts.provider,
    model: facts.model,
    usage: facts.usage,
  })
  const previous = state.summary
  /** @type {any} */
  const summary = { ...previous }

  if (price.priced) {
    summary.pricedCalls = previous.pricedCalls + 1
    summary.totalMicros = previous.totalMicros + price.costMicros
    summary.savingsMicros = previous.savingsMicros + price.savingsMicros
    if (price.period === 'peak') summary.peakMicros = previous.peakMicros + price.costMicros
    else if (price.period === 'offPeak') summary.offPeakMicros = previous.offPeakMicros + price.costMicros
    summary.buckets = {
      cacheHit: {
        tokens: previous.buckets.cacheHit.tokens + price.tokens.cacheHit,
        costMicros: previous.buckets.cacheHit.costMicros + price.bucketCostMicros.cacheHit,
      },
      cacheMiss: {
        tokens: previous.buckets.cacheMiss.tokens + price.tokens.cacheMiss,
        costMicros: previous.buckets.cacheMiss.costMicros + price.bucketCostMicros.cacheMiss,
      },
      output: {
        tokens: previous.buckets.output.tokens + price.tokens.output,
        costMicros: previous.buckets.output.costMicros + price.bucketCostMicros.output,
      },
    }
    summary.uses = updateUses(previous.uses, use, price.costMicros)
  } else {
    summary.unpricedCalls = previous.unpricedCalls + 1
    const reason = price.reason ?? 'unknown'
    summary.unpricedByReason = {
      ...previous.unpricedByReason,
      [reason]: (previous.unpricedByReason[reason] ?? 0) + 1,
    }
  }

  if (price.period !== null && price.calendarCovered === false) {
    summary.calendarUncoveredCalls = previous.calendarUncoveredCalls + 1
  }

  summary.models = updateModels(
    previous.models,
    price.provider,
    price.model,
    price.priced,
    price.costMicros,
  )

  const validTime = Number.isFinite(price.at) && !Number.isNaN(new Date(price.at).getTime())
  const recentEntry = {
    at: validTime ? price.at : null,
    provider: price.provider,
    model: price.model,
    use,
    period: price.period,
    costMicros: price.priced ? price.costMicros : 0,
    priced: price.priced,
  }
  summary.recent = sortRecent([...previous.recent, recentEntry]).slice(0, RECENT_LIMIT)

  return { ...state, summary }
}

/**
 * Fold one committed Session event into the cost state.
 *
 * Inherited fork prefixes are ignored: a fork starts with zero own cost and
 * prices only calls it makes after the inherited prefix. Every event without
 * a priceable call returns the same state reference.
 * @param {object} state - Previous state.
 * @param {object} event - Session event.
 * @returns {object} Next state, or the same reference when nothing changed.
 */
export function applyCostEvent(state, event) {
  // A fork's inherited prefix must not repeat its parent's cost.
  if (state.inheritedUntil > 0 && event.seq < state.inheritedUntil) return state

  const data = event.data
  switch (event.type) {
    case 'step/start': {
      if (!data || typeof data.turn !== 'number' || typeof data.step !== 'number') return state
      if (matchesStep(state.step, data.turn, data.step)) return state
      return {
        ...state,
        step: { turn: data.turn, step: data.step, requestAt: event.time },
      }
    }

    // The resolved request envelope is written just before dispatch. It is
    // absent when the previous envelope is unchanged, so the step start is
    // the fallback.
    case 'request/header':
    case 'request/context':
      return state.step === null
        ? state
        : { ...state, step: { ...state.step, requestAt: event.time } }

    // A failed attempt and a retry start are later markers for the next
    // request. retry-started is the more exact of the two when the retry
    // plugin is composed; both are safe fallbacks.
    case 'assistant/attempt':
    case 'llm/retry-started': {
      if (!data || !matchesStep(state.step, data.turn, data.step)) return state
      return { ...state, step: { ...state.step, requestAt: event.time } }
    }

    case 'step/end':
      if (!data || !matchesStep(state.step, data.turn, data.step)) return state
      return { ...state, step: null }

    case 'turn/end':
      if (state.step === null && Object.keys(state.compactions).length === 0) return state
      // A turn cannot leave an open step or compaction behind usefully.
      return { ...state, step: null, compactions: {} }

    case 'compaction/start': {
      const id = data?.compactionId
      if (typeof id !== 'string' || id.length === 0) return state
      if (Object.hasOwn(state.compactions, id) && state.compactions[id] === event.time) return state
      return { ...state, compactions: { ...state.compactions, [id]: event.time } }
    }

    case 'compaction/summary': {
      const usage = data?.usage
      if (usage === undefined || usage === null) return state
      const id = data?.compactionId
      const startedAt = typeof id === 'string' && Object.hasOwn(state.compactions, id)
        ? state.compactions[id]
        : null
      return addCall(state, {
        at: startTime(startedAt, event.time),
        provider: data.provider,
        model: data.model,
        use: 'compaction',
        usage,
      })
    }

    case 'compaction/end': {
      const id = data?.compactionId
      if (typeof id !== 'string' || !Object.hasOwn(state.compactions, id)) return state
      const { [id]: _removed, ...rest } = state.compactions
      return { ...state, compactions: rest }
    }

    case 'assistant/message': {
      const usage = data?.usage
      // DSH's optional usage means no provider token accounting for this
      // message; it is not an unpriced call from the billing point of view.
      if (usage === undefined || usage === null) return state
      const tracked = matchesStep(state.step, data?.turn, data?.step)
        ? state.step.requestAt
        : null
      const source = data?.message?.source
      return addCall(state, {
        at: startTime(tracked, event.time),
        provider: source?.provider,
        model: source?.model,
        use: 'chat',
        usage,
      })
    }

    default:
      return state
  }
}

/**
 * The known purpose keys, useful to consumers that want to validate input.
 */
export const BILLING_USE_KEYS = USE_KEYS
