import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyCostEvent,
  createCostState,
} from '../lib/cost-fold.js'

const bj = (value) => Date.parse(`${value}+08:00`)

let nextSeq = 1

/**
 * Build one synthetic Session event.
 * @param {string} type - Event type.
 * @param {number} time - Event time.
 * @param {object} data - Event payload.
 * @returns {object} Event object.
 */
function evt(type, time, data) {
  return { type, seq: nextSeq++, time, data }
}

/**
 * Reset the synthetic sequence before one scenario.
 */
function resetSeq() {
  nextSeq = 1
}

/**
 * Fold a sequence of events from an empty state.
 * @param {object[]} events - Events.
 * @param {number} inherited - Inherited prefix length.
 * @returns {object} Final state.
 */
function fold(events, inherited = 0) {
  return events.reduce(applyCostEvent, createCostState(inherited))
}

/**
 * Append one normal assistant step.
 * @param {object[]} events - Destination.
 * @param {object} call - Step facts.
 */
function addChatCall(events, call) {
  events.push(evt('step/start', call.start, { turn: call.turn, step: 1 }))
  if (call.requestAt !== undefined) {
    events.push(evt('request/header', call.requestAt, { header: { config: { provider: call.provider, model: call.model } }, reason: 'change' }))
  }
  events.push(evt('assistant/message', call.end, {
    turn: call.turn,
    step: 1,
    message: { source: { provider: call.provider, model: call.model } },
    usage: call.usage,
  }))
  events.push(evt('step/end', call.end + 10, { turn: call.turn, step: 1 }))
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

const UNPRICED_USAGE = Object.freeze({
  inputTokens: 20_000,
  outputTokens: 8_000,
  cacheReadTokens: 4_000,
})

test('folds the A/B/C/D sample into the same totals as the preview', () => {
  resetSeq()
  const events = []
  // B: V4 Pro, Saturday night.
  events.push(evt('step/start', bj('2026-12-26T23:00:00'), { turn: 1, step: 1 }))
  events.push(evt('assistant/message', bj('2026-12-26T23:01:00'), {
    turn: 1,
    step: 1,
    message: { source: { provider: 'deepseek-account', model: 'deepseek-v4-pro' } },
    usage: PRO_USAGE,
  }))
  events.push(evt('step/end', bj('2026-12-26T23:01:10'), { turn: 1, step: 1 }))
  // C: a compaction before the next turn.
  events.push(evt('compaction/start', bj('2026-12-26T23:05:00'), { compactionId: 'cmp-c', turn: 2 }))
  events.push(evt('compaction/summary', bj('2026-12-26T23:06:00'), {
    compactionId: 'cmp-c',
    turn: 2,
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: COMPACTION_USAGE,
  }))
  events.push(evt('compaction/end', bj('2026-12-26T23:06:10'), { compactionId: 'cmp-c', turn: 2 }))
  // D: unknown model, must stay unpriced.
  events.push(evt('step/start', bj('2026-12-28T10:00:00'), { turn: 3, step: 1 }))
  events.push(evt('assistant/message', bj('2026-12-28T10:01:00'), {
    turn: 3,
    step: 1,
    message: { source: { provider: 'deepseek-official', model: 'deepseek-unknown-demo' } },
    usage: UNPRICED_USAGE,
  }))
  events.push(evt('step/end', bj('2026-12-28T10:01:10'), { turn: 3, step: 1 }))
  // A: Flash, weekday peak.
  events.push(evt('step/start', bj('2026-12-29T10:00:00'), { turn: 4, step: 1 }))
  events.push(evt('assistant/message', bj('2026-12-29T10:01:00'), {
    turn: 4,
    step: 1,
    message: { source: { provider: 'deepseek-official', model: 'deepseek-flash' } },
    usage: FLASH_USAGE,
  }))
  events.push(evt('step/end', bj('2026-12-29T10:01:10'), { turn: 4, step: 1 }))

  const state = fold(events)
  const summary = state.summary

  assert.equal(summary.totalMicros, 3_241_600)
  assert.equal(summary.peakMicros, 481_600)
  assert.equal(summary.offPeakMicros, 2_760_000)
  assert.equal(summary.savingsMicros, 2_760_000)
  assert.equal(summary.pricedCalls, 3)
  assert.equal(summary.unpricedCalls, 1)
  assert.deepEqual(summary.unpricedByReason, { 'unknown-model': 1 })
  assert.deepEqual(summary.buckets, {
    cacheHit: { tokens: 240_000, costMicros: 31_600 },
    cacheMiss: { tokens: 430_000, costMicros: 1_600_000 },
    output: { tokens: 135_000, costMicros: 1_610_000 },
  })
  assert.deepEqual(summary.uses, [
    { key: 'chat', calls: 2, costMicros: 3_211_600 },
    { key: 'compaction', calls: 1, costMicros: 30_000 },
  ])
  assert.deepEqual(summary.models.map(row => ({
    provider: row.provider,
    model: row.model,
    pricedCalls: row.pricedCalls,
    unpricedCalls: row.unpricedCalls,
    costMicros: row.costMicros,
  })), [
    {
      provider: 'deepseek-account',
      model: 'deepseek-v4-pro',
      pricedCalls: 1,
      unpricedCalls: 0,
      costMicros: 2_730_000,
    },
    {
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      pricedCalls: 2,
      unpricedCalls: 0,
      costMicros: 511_600,
    },
    {
      provider: 'deepseek-official',
      model: 'deepseek-unknown-demo',
      pricedCalls: 0,
      unpricedCalls: 1,
      costMicros: 0,
    },
  ])
  assert.deepEqual(
    summary.recent.map(row => [row.model, row.priced, row.period, row.costMicros]),
    [
      ['deepseek-flash', true, 'peak', 481_600],
      ['deepseek-unknown-demo', false, 'peak', 0],
      ['deepseek-flash', true, 'offPeak', 30_000],
      ['deepseek-v4-pro', true, 'offPeak', 2_730_000],
    ],
  )
  assert.equal(state.step, null)
  assert.deepEqual(state.compactions, {})
  assert.equal(summary.calendarUncoveredCalls, 0)
})

test('request/header is the request-time proxy when it crosses a period', () => {
  resetSeq()
  const events = [
    evt('step/start', bj('2026-12-29T11:59:59'), { turn: 1, step: 1 }),
    evt('request/header', bj('2026-12-29T12:00:01'), {
      header: { config: { provider: 'deepseek-official', model: 'deepseek-flash' } },
      reason: 'change',
    }),
    evt('assistant/message', bj('2026-12-29T12:00:10'), {
      turn: 1,
      step: 1,
      message: { source: { provider: 'deepseek-official', model: 'deepseek-flash' } },
      usage: { inputTokens: 1_000_000, outputTokens: 0 },
    }),
    evt('step/end', bj('2026-12-29T12:00:20'), { turn: 1, step: 1 }),
  ]
  const state = fold(events)
  assert.equal(state.summary.pricedCalls, 1)
  assert.equal(state.summary.offPeakMicros, 1_000_000)
  assert.equal(state.summary.peakMicros, 0)
})

test('a retry start can move the price period across a boundary', () => {
  resetSeq()
  const events = [
    evt('step/start', bj('2026-12-29T11:59:30'), { turn: 1, step: 1 }),
    evt('assistant/attempt', bj('2026-12-29T11:59:59'), { turn: 1, step: 1, stream: [] }),
    evt('llm/retry-started', bj('2026-12-29T12:00:01'), { retryId: 'r1', turn: 1, step: 1, retry: 1 }),
    evt('assistant/message', bj('2026-12-29T12:00:10'), {
      turn: 1,
      step: 1,
      message: { source: { provider: 'deepseek-official', model: 'deepseek-flash' } },
      usage: { inputTokens: 1_000_000, outputTokens: 0 },
    }),
    evt('step/end', bj('2026-12-29T12:00:20'), { turn: 1, step: 1 }),
  ]
  const state = fold(events)
  assert.equal(state.summary.offPeakMicros, 1_000_000)
  assert.equal(state.summary.peakMicros, 0)
})

test('compaction uses its own start time for the period', () => {
  resetSeq()
  const events = [
    evt('compaction/start', bj('2026-12-29T08:59:59'), { compactionId: 'cmp-1', turn: 1 }),
    evt('compaction/summary', bj('2026-12-29T09:00:10'), {
      compactionId: 'cmp-1',
      turn: 1,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      usage: { inputTokens: 1_000_000, outputTokens: 0 },
    }),
    evt('compaction/end', bj('2026-12-29T09:00:20'), { compactionId: 'cmp-1', turn: 1 }),
  ]
  const state = fold(events)
  assert.equal(state.summary.offPeakMicros, 1_000_000)
  assert.equal(state.summary.peakMicros, 0)
  assert.equal(state.summary.uses[0].key, 'compaction')
  assert.deepEqual(state.compactions, {})
})

test('fork-inherited events are ignored, then new calls are counted', () => {
  // Session seq is zero-based; an inherited prefix of 2 covers seq 0 and 1.
  const inherited = [
    { type: 'step/start', seq: 0, time: bj('2026-12-29T10:00:00'), data: { turn: 1, step: 1 } },
    {
      type: 'assistant/message',
      seq: 1,
      time: bj('2026-12-29T10:01:00'),
      data: {
      turn: 1,
      step: 1,
      message: { source: { provider: 'deepseek-official', model: 'deepseek-flash' } },
      usage: { inputTokens: 1_000_000, outputTokens: 0 },
      },
    },
  ]
  const stateAfterInherited = fold(inherited, 2)
  assert.equal(stateAfterInherited.summary.pricedCalls, 0)
  assert.equal(stateAfterInherited.summary.totalMicros, 0)

  const own = [
    { type: 'step/start', seq: 2, time: bj('2026-12-29T10:10:00'), data: { turn: 2, step: 1 } },
    {
      type: 'assistant/message',
      seq: 3,
      time: bj('2026-12-29T10:11:00'),
      data: {
        turn: 2,
        step: 1,
        message: { source: { provider: 'deepseek-official', model: 'deepseek-flash' } },
        usage: { inputTokens: 1_000_000, outputTokens: 0 },
      },
    },
  ]
  const stateAfterOwn = own.reduce(applyCostEvent, stateAfterInherited)
  assert.equal(stateAfterOwn.inheritedUntil, 2)
  assert.equal(stateAfterOwn.summary.pricedCalls, 1)
  assert.equal(stateAfterOwn.summary.totalMicros, 2_000_000)
})

test('messages without usage are not counted as unpriced calls', () => {
  resetSeq()
  const events = [
    evt('step/start', bj('2026-12-29T10:00:00'), { turn: 1, step: 1 }),
    evt('assistant/message', bj('2026-12-29T10:01:00'), {
      turn: 1,
      step: 1,
      message: { source: { provider: 'deepseek-official', model: 'deepseek-flash' } },
    }),
    evt('step/end', bj('2026-12-29T10:01:10'), { turn: 1, step: 1 }),
  ]
  const state = fold(events)
  assert.equal(state.summary.pricedCalls, 0)
  assert.equal(state.summary.unpricedCalls, 0)
  assert.equal(state.summary.recent.length, 0)
})

test('unrelated events preserve the state object and slow-path calls return a new summary', () => {
  resetSeq()
  const initial = createCostState()
  assert.equal(applyCostEvent(initial, evt('tool/result', 1, {})), initial)
  const events = []
  addChatCall(events, {
    turn: 1,
    start: bj('2026-12-29T10:00:00'),
    end: bj('2026-12-29T10:01:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    usage: FLASH_USAGE,
  })
  const state = fold(events)
  assert.notEqual(state.summary, initial.summary)
  assert.equal(state.summary.pricedCalls, 1)
})

test('recent calls stay bounded and newest first', () => {
  resetSeq()
  const events = []
  for (let index = 0; index < 10; index += 1) {
    addChatCall(events, {
      turn: index + 1,
      start: bj(`2026-12-29T10:${String(index).padStart(2, '0')}:00`),
      end: bj(`2026-12-29T10:${String(index).padStart(2, '0')}:30`),
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      usage: { inputTokens: 1_000, outputTokens: 100 },
    })
  }
  const state = fold(events)
  assert.equal(state.summary.recent.length, 8)
  assert.equal(state.summary.recent[0].at, bj('2026-12-29T10:09:00'))
  assert.equal(state.summary.recent[7].at, bj('2026-12-29T10:02:00'))
})
