import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  beijingParts,
  classifyPeriod,
  nextTransition,
} from '../lib/period-rules.js'
import {
  PRICING_REVISION,
  priceCall,
} from '../lib/price-schedule.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, '..')

/** Frozen sample clock: Tuesday 2026-12-29, 10:30 Beijing time. */
const NOW = Date.parse('2026-12-29T10:30:00+08:00')

const bj = (value) => Date.parse(`${value}+08:00`)

const SAMPLE_CALLS = [
  {
    key: 'A',
    at: bj('2026-12-29T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    use: 'chat',
    usage: { inputTokens: 120_000, outputTokens: 30_000, cacheReadTokens: 40_000 },
  },
  {
    key: 'B',
    at: bj('2026-12-26T23:00:00'),
    provider: 'deepseek-account',
    model: 'deepseek-v4-pro',
    use: 'chat',
    usage: { inputTokens: 300_000, outputTokens: 100_000, cacheReadTokens: 200_000 },
  },
  {
    key: 'C',
    at: bj('2026-12-26T23:05:00'),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    use: 'compaction',
    usage: { inputTokens: 10_000, outputTokens: 5_000 },
  },
  {
    key: 'D',
    at: bj('2026-12-28T10:00:00'),
    provider: 'deepseek-official',
    model: 'deepseek-unknown-demo',
    use: 'chat',
    usage: { inputTokens: 20_000, outputTokens: 8_000, cacheReadTokens: 4_000 },
  },
]

const HOLIDAY_FLASH_CALL = {
  ...SAMPLE_CALLS[0],
  key: 'A′',
  at: bj('2026-10-01T10:00:00'),
}

const PERIOD_LABELS = Object.freeze({ peak: '峰时', offPeak: '谷时' })
const USE_LABELS = Object.freeze({ chat: '对话生成', compaction: '上下文压缩' })
const USE_ORDER = Object.freeze({ chat: 0, compaction: 1 })
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const REASON_LABELS = Object.freeze({
  'before-price-schedule': '早于价目生效日',
  'unknown-provider': '路由不在官方范围',
  'unknown-model': '模型不在价目表',
  'invalid-usage': '用量字段不完整',
  'invalid-time': '时间无效',
})

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

/**
 * Escape text for an HTML text or attribute position.
 * @param {unknown} value - Value to escape.
 * @returns {string} Escaped text.
 */
function esc(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[character]))
}

/**
 * Wrap the first occurrence of a period word in a semantic-color span.
 * @param {string} text - Full localized sentence.
 * @param {string} label - Localized period word inside the sentence.
 * @param {string} className - Semantic class names.
 * @returns {string} Escaped HTML string.
 */
function highlightPeriodHtml(text, label, className) {
  if (label === '') return esc(text)
  const index = text.indexOf(label)
  if (index === -1) return esc(text)
  return `${esc(text.slice(0, index))}<span class="${className}">${esc(label)}</span>${esc(text.slice(index + label.length))}`
}

/**
 * Group an integer string with commas.
 * @param {string} value - Digits, possibly with a decimal part.
 * @returns {string} Grouped string.
 */
function group(value) {
  const [integer, fraction] = String(value).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fraction === undefined ? grouped : `${grouped}.${fraction}`
}

/**
 * Format a number with fixed fraction digits and grouping.
 * @param {number} value - Number to format.
 * @param {number} digits - Fraction digits.
 * @returns {string} Formatted decimal.
 */
function fixed(value, digits) {
  return group(value.toFixed(digits))
}

/**
 * Display a cost in yuan. Small positive amounts keep four decimals instead of
 * silently rounding to zero; below one ten-thousandth of a yuan, show a floor.
 * @param {number} micros - Cost in micro-yuan.
 * @returns {string} Display string including the currency sign.
 */
function money(micros) {
  if (micros === 0) return '¥0.00'
  if (micros < 100) return '<¥0.0001'
  if (micros >= 10_000) return `¥${fixed(micros / 1_000_000, 2)}`
  return `¥${fixed(micros / 1_000_000, 4)}`
}

/**
 * Add the estimate marker to a positive display amount.
 * @param {number} micros - Cost in micro-yuan.
 * @returns {string} Display string.
 */
function approxMoney(micros) {
  if (micros === 0 || micros < 100) return money(micros)
  return `≈${money(micros)}`
}

/**
 * Show yuan with a fixed four-decimal precision for the sample arithmetic.
 * @param {number} micros - Cost in micro-yuan.
 * @returns {string} Decimal text without the currency sign.
 */
function exactYuan(micros) {
  return (micros / 1_000_000).toFixed(4)
}

/**
 * Format a token count.
 * @param {number} tokens - Token count.
 * @returns {string} Grouped count.
 */
function tokenCount(tokens) {
  return group(Number.isInteger(tokens) ? String(tokens) : tokens.toFixed(1))
}

/**
 * Format a duration as a Chinese countdown.
 * @param {number} ms - Duration in milliseconds.
 * @returns {string} Human duration.
 */
function duration(ms) {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  const days = Math.floor(minutes / 1_440)
  const hours = Math.floor((minutes % 1_440) / 60)
  const mins = minutes % 60
  const parts = []
  if (days > 0) parts.push(`${days} 天`)
  if (hours > 0) parts.push(`${hours} 小时`)
  if (mins > 0 || parts.length === 0) parts.push(`${mins} 分钟`)
  return parts.join(' ')
}

/**
 * Format an instant as a Beijing date and clock.
 * @param {number} ms - Unix epoch milliseconds.
 * @returns {string} `MM-DD HH:mm` in Beijing time.
 */
function beijingDateTime(ms) {
  const p = beijingParts(ms)
  return `${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

/**
 * Format an instant as a Beijing weekday and clock.
 * @param {number} ms - Unix epoch milliseconds.
 * @returns {string} `周二 12:00` in Beijing time.
 */
function beijingWeekdayTime(ms) {
  const p = beijingParts(ms)
  return `${WEEKDAYS[p.weekday]} ${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// Sample computation
// ---------------------------------------------------------------------------

/**
 * Add the price facts and aggregate one synthetic session.
 * @param {ReadonlyArray<object>} calls - Call definitions.
 * @param {number} now - Session "now".
 * @returns {object} Aggregated sample.
 */
function buildSession(calls, now) {
  const pricedCalls = calls.filter(call => call.price.priced)
  const unpricedCalls = calls.filter(call => !call.price.priced)

  let totalMicros = 0
  let peakMicros = 0
  let offPeakMicros = 0
  let savingsMicros = 0
  const buckets = {
    cacheHit: { tokens: 0, costMicros: 0 },
    cacheMiss: { tokens: 0, costMicros: 0 },
    output: { tokens: 0, costMicros: 0 },
  }
  const uses = new Map()
  const models = new Map()

  for (const call of pricedCalls) {
    const price = call.price
    totalMicros += price.costMicros
    savingsMicros += price.savingsMicros
    if (price.period === 'peak') peakMicros += price.costMicros
    else offPeakMicros += price.costMicros

    for (const bucket of ['cacheHit', 'cacheMiss', 'output']) {
      buckets[bucket].tokens += price.tokens[bucket]
      buckets[bucket].costMicros += price.bucketCostMicros[bucket]
    }

    const use = uses.get(call.use) ?? {
      key: call.use,
      label: USE_LABELS[call.use] ?? call.use,
      calls: 0,
      costMicros: 0,
    }
    use.calls += 1
    use.costMicros += price.costMicros
    uses.set(call.use, use)
  }

  for (const call of calls) {
    const price = call.price
    const key = `${call.provider}\u0000${price.model}`
    const entry = models.get(key) ?? {
      provider: call.provider,
      model: price.model,
      calls: 0,
      pricedCalls: 0,
      unpricedCalls: 0,
      costMicros: 0,
      reasons: new Set(),
    }
    entry.calls += 1
    if (price.priced) {
      entry.pricedCalls += 1
      entry.costMicros += price.costMicros
    } else {
      entry.unpricedCalls += 1
      entry.reasons.add(price.reason)
    }
    models.set(key, entry)
  }

  const modelRows = [...models.values()]
    .map(entry => ({ ...entry, reasons: [...entry.reasons] }))
    .sort((left, right) => (
      right.costMicros - left.costMicros
      || right.calls - left.calls
      || left.model.localeCompare(right.model)
    ))

  const useRows = [...uses.values()].sort((left, right) => (
    (USE_ORDER[left.key] ?? 99) - (USE_ORDER[right.key] ?? 99)
  ))

  const recent = [...calls]
    .sort((left, right) => right.at - left.at)
    .slice(0, 8)
    .map(call => ({
      at: call.at,
      provider: call.provider,
      model: call.price.model,
      modelInput: call.model,
      use: call.use,
      useLabel: USE_LABELS[call.use] ?? call.use,
      period: call.price.period,
      calendarCovered: call.price.calendarCovered,
      costMicros: call.price.costMicros,
      priced: call.price.priced,
      tokens: call.price.tokens,
    }))

  const unpricedReasons = [...new Set(unpricedCalls.map(call => call.price.reason))]
  const calendarUncoveredCalls = pricedCalls.filter(call => call.price.calendarCovered === false).length

  return {
    now,
    calls,
    pricedCalls,
    unpricedCalls,
    totalMicros,
    peakMicros,
    offPeakMicros,
    savingsMicros,
    buckets,
    uses: useRows,
    models: modelRows,
    recent,
    unpricedReasons,
    calendarUncoveredCalls,
    current: classifyPeriod(now),
    next: nextTransition(now),
  }
}

const mainCalls = SAMPLE_CALLS.map(call => ({ ...call, price: priceCall(call) }))
const holidayCall = { ...HOLIDAY_FLASH_CALL, price: priceCall(HOLIDAY_FLASH_CALL) }
const sample = buildSession(mainCalls, NOW)

const sampleCallA = mainCalls.find(call => call.key === 'A')
const sampleCallB = mainCalls.find(call => call.key === 'B')
const sampleCallC = mainCalls.find(call => call.key === 'C')
const sampleCallD = mainCalls.find(call => call.key === 'D')

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

const ICON = {
  sun: `<svg class="pv-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="3.6"/><path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.5 1.5M17.2 17.2l1.5 1.5M18.7 5.3l-1.5 1.5M6.8 17.2l-1.5 1.5"/></svg>`,
  moon: `<svg class="pv-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>`,
  ledger: `<svg class="pv-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3.5" width="14" height="17" rx="2.5"/><path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4.5"/></svg>`,
  gauge: `<svg class="pv-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5.2 17.5a8 8 0 1 1 13.6 0"/><path d="M12 13.2l3.8-3.1"/><circle cx="12" cy="13.2" r="1.1" fill="currentColor" stroke="none"/></svg>`,
  database: `<svg class="pv-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="6" rx="6.5" ry="2.8"/><path d="M5.5 6v6c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8V6"/><path d="M5.5 12v6c0 1.5 2.9 2.8 6.5 2.8s6.5-1.3 6.5-2.8v-6"/></svg>`,
  warning: `<svg class="pv-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.8 21 19.2H3L12 3.8Z"/><path d="M12 9v4.2"/><circle cx="12" cy="16.2" r=".8" fill="currentColor" stroke="none"/></svg>`,
}

/**
 * The period glyph.
 * @param {'peak' | 'offPeak'} period - Period.
 * @returns {string} Inline icon.
 */
function periodIcon(period) {
  return period === 'peak' ? ICON.sun : ICON.moon
}

// ---------------------------------------------------------------------------
// Widget pieces
// ---------------------------------------------------------------------------

/**
 * Text announced for one pill.
 * @param {'peak' | 'offPeak'} period - Period.
 * @param {number} costMicros - Priced cost.
 * @param {number} pricedCalls - Number of priced calls.
 * @param {number} unpricedCalls - Number of unpriced calls.
 * @returns {string} Complete sentence.
 */
function pillAria(period, costMicros, pricedCalls, unpricedCalls) {
  let text = `${PERIOD_LABELS[period]}，`
  if (pricedCalls > 0) text += `本会话预估费用约${money(costMicros)}`
  else if (unpricedCalls > 0) text += '本会话有未定价调用，暂无已计价金额'
  else text += '本会话暂无计费调用'
  if (pricedCalls > 0 && unpricedCalls > 0) text += `，另有 ${unpricedCalls} 次调用未定价`
  return `${text}。可展开查看明细。`
}

/**
 * One readout pill. It is a span in this static page; the installed plugin will
 * use a real button with the same visual grammar.
 * @param {{
 *   period: 'peak' | 'offPeak', costMicros: number, pricedCalls: number,
 *   unpricedCalls: number, compact?: boolean, extraClass?: string
 * }} state - Pill facts.
 * @returns {string} HTML string.
 */
function renderPill(state) {
  const { period, costMicros, pricedCalls, unpricedCalls, compact = false, extraClass = '' } = state
  // No approximation sign in the minimized reading; the expanded panel owns
  // the estimate explanation, and the accessible name still says "预估".
  const amount = unpricedCalls > 0 && pricedCalls === 0 ? '未定价' : money(costMicros)
  const warning = pricedCalls > 0 && unpricedCalls > 0
  const aria = pillAria(period, costMicros, pricedCalls, unpricedCalls)
  const iconMarkup = compact
    ? ''
    : `<span class="pv-pill-icon pv-period-${period}" aria-hidden="true">${periodIcon(period)}</span>`
  // The minimized reading always uses the one-character period label.
  const label = period === 'peak' ? '峰' : '谷'
  return [
    `<span class="pv-pill${compact ? ' pv-pill-compact' : ''}${extraClass === '' ? '' : ` ${extraClass}`}"`,
    ` role="img" aria-label="${esc(aria)}" title="${esc(aria)}">`,
    iconMarkup,
    `<span class="pv-pill-period pv-period-text pv-period-${period}">${label}</span>`,
    '<span class="pv-pill-sep" aria-hidden="true"></span>',
    `<span class="pv-pill-amount">${esc(amount)}</span>`,
    warning ? '<span class="pv-warn-dot" aria-hidden="true"></span>' : '',
    '</span>',
  ].join('')
}

/**
 * A native-looking statistics reading, used only to show placement.
 * @param {'activity' | 'usage'} kind - Native reading.
 * @param {string} text - Display text.
 * @returns {string} HTML string.
 */
function renderNativePill(kind, text) {
  return `<span class="pv-pill pv-native" title="原生读数（示意）"><span class="pv-pill-icon" aria-hidden="true">${kind === 'activity' ? ICON.gauge : ICON.database}</span><span>${esc(text)}</span></span>`
}

/**
 * The native context-occupancy ring that follows the dock entries.
 * @param {number} percent - Occupancy for the sample.
 * @returns {string} HTML string.
 */
function renderContextRing(percent) {
  const radius = 5.5
  const circumference = 2 * Math.PI * radius
  const filled = circumference * percent / 100
  return [
    `<span class="pv-context" role="img" aria-label="上下文占用 ${percent}%，原生读数示意"`,
    ` title="上下文已用 ${percent}%（原生读数示意）">`,
    '<svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">',
    '<circle class="pv-ring-track" cx="7" cy="7" r="5.5"/>',
    `<circle class="pv-ring-fill" cx="7" cy="7" r="5.5" stroke-dasharray="${filled.toFixed(2)} ${circumference.toFixed(2)}" transform="rotate(-90 7 7)"/>`,
    '</svg>',
    `<span>${percent}%</span>`,
    '</span>',
  ].join('')
}

const PEAK_PILL = {
  period: sampleCallA.price.period,
  costMicros: sampleCallA.price.costMicros,
  pricedCalls: 1,
  unpricedCalls: 0,
}
const VALLEY_PILL = {
  period: holidayCall.price.period,
  costMicros: holidayCall.price.costMicros,
  pricedCalls: 1,
  unpricedCalls: 0,
}
const MIXED_PILL = {
  period: sample.current.period,
  costMicros: sample.totalMicros,
  pricedCalls: sample.pricedCalls.length,
  unpricedCalls: sample.unpricedCalls.length,
}
const UNPRICED_PILL = {
  period: sample.current.period,
  costMicros: 0,
  pricedCalls: 0,
  unpricedCalls: sample.unpricedCalls.length,
}
const ZERO_PILL = {
  period: sample.current.period,
  costMicros: 0,
  pricedCalls: 0,
  unpricedCalls: 0,
}

const STATE_ROWS = [
  {
    title: '峰 · 一次已计价调用',
    desc: '样例 A：工作日 10:00 的 Flash 调用。',
    state: PEAK_PILL,
  },
  {
    title: '谷 · 同一用量的对照',
    desc: '样例 A′：同一用量在国庆 10:00，按谷时价。',
    state: VALLEY_PILL,
  },
  {
    title: '部分未定价 · 混合样例',
    desc: 'A + B + C 已计价，D 未定价；金额旁有警示点。',
    state: MIXED_PILL,
  },
  {
    title: '全部未定价',
    desc: '没有已计价金额时显示“未定价”，不显示 ¥0.00。',
    state: UNPRICED_PILL,
  },
  {
    title: '尚无计费调用',
    desc: '显示当前时段和 ¥0.00。',
    state: ZERO_PILL,
  },
]

// ---------------------------------------------------------------------------
// Expanded panel
// ---------------------------------------------------------------------------

/**
 * Message explaining why the sample has unpriced calls.
 * @param {readonly string[]} reasons - Price-call reasons.
 * @returns {string} Chinese list.
 */
function reasonText(reasons) {
  return reasons.map(reason => REASON_LABELS[reason] ?? reason).join('、')
}

/**
 * Render one bucket row.
 * @param {string} label - Bucket label.
 * @param {{ tokens: number, costMicros: number }} value - Bucket aggregate.
 * @returns {string} HTML string.
 */
function renderBucketRow(label, value) {
  return `<div class="pv-row"><dt>${label}<span class="pv-row-sub">${tokenCount(value.tokens)} tokens</span></dt><dd>${money(value.costMicros)}</dd></div>`
}

/**
 * Render a use row.
 * @param {{ label: string, calls: number, costMicros: number }} use - Use aggregate.
 * @returns {string} HTML string.
 */
function renderUseRow(use) {
  return `<div class="pv-row"><dt>${esc(use.label)}<span class="pv-row-sub">${use.calls} 次</span></dt><dd>${money(use.costMicros)}</dd></div>`
}

/**
 * Render a model row, including unpriced rows.
 * @param {object} model - Model aggregate.
 * @returns {string} HTML string.
 */
function renderModelRow(model) {
  const countText = model.unpricedCalls > 0 && model.pricedCalls === 0
    ? `${model.unpricedCalls} 次未定价`
    : model.unpricedCalls > 0
      ? `${model.pricedCalls} 次已计价 · ${model.unpricedCalls} 次未定价`
      : `${model.pricedCalls} 次`
  const value = model.pricedCalls > 0 ? money(model.costMicros) : '<span class="pv-unpriced">未定价</span>'
  return `<div class="pv-row"><dt><code>${esc(model.model)}</code><span class="pv-row-sub">${esc(model.provider)} · ${countText}</span></dt><dd>${value}</dd></div>`
}

/**
 * Render one recent-call two-line item.
 * @param {object} call - Recent call.
 * @returns {string} HTML string.
 */
function renderRecentCall(call) {
  const period = call.period === 'peak' ? '峰时' : call.period === 'offPeak' ? '谷时' : '未定时段'
  const periodClass = call.period === null ? '' : ` pv-period-text pv-period-${call.period}`
  const cost = call.priced ? approxMoney(call.costMicros) : '未定价'
  return [
    '<div class="pv-call">',
    '<div class="pv-call-top">',
    `<span class="pv-call-model" title="${esc(call.modelInput)}">${esc(call.model)}</span>`,
    `<span class="pv-call-price${call.priced ? '' : ' pv-unpriced'}">${esc(cost)}</span>`,
    '</div>',
    '<div class="pv-call-meta">',
    `<span>${beijingDateTime(call.at)}</span>`,
    '<span class="pv-meta-dot" aria-hidden="true">·</span>',
    `<span>${esc(call.useLabel)}</span>`,
    '<span class="pv-meta-dot" aria-hidden="true">·</span>',
    `<span class="pv-period-tag${periodClass}">${period}</span>`,
    '</div>',
    '</div>',
  ].join('')
}

/**
 * Render the expanded panel.
 * @param {object} session - Aggregated session.
 * @returns {string} HTML string.
 */
function renderPanel(session) {
  const currentLabel = PERIOD_LABELS[session.current.period]
  const currentIcon = periodIcon(session.current.period)
  const nextTitle = session.next === null
    ? '未来 370 天内没有已知的时段切换'
    : `${duration(session.next.at - session.now)}后转${PERIOD_LABELS[session.next.period]}`
  const nextTitleHTML = session.next === null
    ? esc(nextTitle)
    : highlightPeriodHtml(
      nextTitle,
      PERIOD_LABELS[session.next.period],
      `pv-period-text pv-period-${session.next.period}`,
    )
  const nextWhen = session.next === null
    ? '时段由当前价目规则决定'
    : `北京时间 · ${beijingWeekdayTime(session.next.at)}`

  const total = session.pricedCalls.length > 0
    ? approxMoney(session.totalMicros)
    : session.unpricedCalls.length > 0 ? '未定价' : money(0)

  const countBits = [
    session.pricedCalls.length > 0 ? `${session.pricedCalls.length} 次已计价` : '',
    session.unpricedCalls.length > 0 ? `<span class="pv-meta-warn">${session.unpricedCalls.length} 次未定价</span>` : '',
  ].filter(Boolean)

  const splitBits = []
  if (session.pricedCalls.length > 0) {
    splitBits.push(`<div class="pv-split"><span class="pv-period-text pv-period-peak">峰时</span><strong>${money(session.peakMicros)}</strong></div>`)
    splitBits.push(`<div class="pv-split"><span class="pv-period-text pv-period-offPeak">谷时</span><strong>${money(session.offPeakMicros)}</strong></div>`)
    if (session.savingsMicros > 0) {
      splitBits.push(`<div class="pv-split pv-split-saved"><span class="pv-period-text pv-period-offPeak">谷时已省</span><strong>${money(session.savingsMicros)}</strong></div>`)
    }
  }

  const usesHTML = session.uses.length === 0
    ? '<div class="pv-row"><dt>暂无已计价调用</dt><dd></dd></div>'
    : session.uses.map(renderUseRow).join('')

  const modelsHTML = session.models.length === 0
    ? '<div class="pv-row"><dt>暂无调用</dt><dd></dd></div>'
    : session.models.map(renderModelRow).join('')

  const recentHTML = session.recent.length === 0
    ? '<div class="pv-row"><dt>暂无调用</dt><dd></dd></div>'
    : session.recent.map(renderRecentCall).join('')

  const warnings = []
  if (session.unpricedCalls.length > 0) {
    warnings.push(
      `<div class="pv-warning">${ICON.warning}<p>有 ${session.unpricedCalls.length} 次调用未定价（${esc(reasonText(session.unpricedReasons))}），未计入合计和费用构成。</p></div>`,
    )
  }
  if (session.calendarUncoveredCalls > 0) {
    warnings.push(
      `<div class="pv-warning">${ICON.warning}<p>有 ${session.calendarUncoveredCalls} 次调用的年份不在内置节假日表中，峰谷判断按周一至周五估算。</p></div>`,
    )
  }

  return [
    '<section class="pv-panel" aria-label="会话费用（静态样例）">',
    '<div class="pv-period-line">',
    `<span class="pv-period-badge pv-period-${session.current.period}">${currentIcon}<span class="pv-period-text pv-period-${session.current.period}">${currentLabel}</span></span>`,
    `<div class="pv-next"><strong>${nextTitleHTML}</strong><span>${esc(nextWhen)}</span></div>`,
    '</div>',
    '<div class="pv-rule"></div>',
    '<div class="pv-total">',
    `<span class="pv-total-label">${ICON.ledger}<span>会话费用</span></span>`,
    `<span class="pv-total-value">${total}</span>`,
    '</div>',
    countBits.length === 0 ? '' : `<div class="pv-total-meta">${countBits.join('<span aria-hidden="true">·</span>')}</div>`,
    splitBits.length === 0 ? '' : `<div class="pv-splits">${splitBits.join('')}</div>`,
    '<section class="pv-panel-section">',
    '<h3 class="pv-panel-h">按用量构成</h3>',
    '<dl class="pv-rows">',
    renderBucketRow('缓存命中输入', session.buckets.cacheHit),
    renderBucketRow('缓存未命中输入', session.buckets.cacheMiss),
    renderBucketRow('输出', session.buckets.output),
    '</dl>',
    '</section>',
    '<section class="pv-panel-section">',
    '<h3 class="pv-panel-h">按用途</h3>',
    `<dl class="pv-rows">${usesHTML}</dl>`,
    '</section>',
    '<section class="pv-panel-section">',
    '<h3 class="pv-panel-h">按模型</h3>',
    `<dl class="pv-rows">${modelsHTML}</dl>`,
    '</section>',
    '<section class="pv-panel-section">',
    '<h3 class="pv-panel-h">最近调用</h3>',
    `<div class="pv-calls">${recentHTML}</div>`,
    '</section>',
    warnings.join(''),
    '<p class="pv-footnote">预估计费：只包含本会话日志内已计价模型调用；未记录用量的调用与子会话不计。实际扣款、充值余额与赠送余额以 DeepSeek 平台账单为准。',
    `<span>价目核对 ${PRICING_REVISION} · 当前价目自 2026-08-17 00:00（北京时间）起生效</span></p>`,
    '</section>',
  ].join('')
}

// ---------------------------------------------------------------------------
// Sample arithmetic notes
// ---------------------------------------------------------------------------

/**
 * Build the arithmetic line for one sample call.
 * @param {string} key - Sample key.
 * @param {object} call - Priced call.
 * @param {string} note - Short context suffix.
 * @returns {string} HTML list item.
 */
function formulaLine(key, call, note) {
  const p = call.price
  const values = [
    exactYuan(p.bucketCostMicros.cacheHit),
    exactYuan(p.bucketCostMicros.cacheMiss),
    exactYuan(p.bucketCostMicros.output),
  ]
  return `<li class="pv-formula"><span class="pv-formula-key">${esc(key)} · ${PERIOD_LABELS[p.period]}</span><span class="pv-formula-value">${values[0]} + ${values[1]} + ${values[2]} = <strong>${exactYuan(p.costMicros)}</strong>${note === '' ? '' : ` <span>(${esc(note)})</span>`}</span></li>`
}

const PRICE_ROWS = [
  ['deepseek-flash', '0.04 / 0.02', '2 / 1', '8 / 4'],
  ['deepseek-v4-pro', '0.30 / 0.15', '9 / 4.5', '27 / 13.5'],
]

/**
 * Render the price table body rows.
 * @returns {string} HTML string.
 */
function priceRowsHTML() {
  return PRICE_ROWS.map(([model, hit, miss, output]) => (
    `<tr><td><code>${esc(model)}</code></td><td>${hit}</td><td>${miss}</td><td>${output}</td></tr>`
  )).join('')
}

/**
 * Render the sample-arithmetic notes column.
 * @returns {string} HTML string.
 */
function renderNotes() {
  const mixed = sample
  return [
    '<aside class="pv-card pv-notes">',
    '<h3 class="pv-notes-title">样例怎么算的</h3>',
    '<p class="pv-note">这些数字全部是合成数据，用 <b>token 数 × 对应时段单价</b> 算出；不是本机会话，也没有调用模型。A′ 只作为「同一用量在谷时」的对照，不计入面板合计。</p>',
    '<p class="pv-note">按「缓存命中 + 缓存未命中 + 输出」三段的元金额：</p>',
    '<ul class="pv-formula-list">',
    formulaLine('A', sampleCallA, ''),
    formulaLine('A′', holidayCall, '国庆 10:00'),
    formulaLine('B', sampleCallB, ''),
    formulaLine('C', sampleCallC, ''),
    '</ul>',
    `<p class="pv-note">面板会话合计：A + B + C = <b>${exactYuan(mixed.totalMicros)}</b>，显示为 ${approxMoney(mixed.totalMicros)}。D 使用未知模型，未定价，未计入合计。</p>`,
    `<p class="pv-note">样例时间固定为 <b>2026-12-29 10:30（周二，北京时间）</b>：当前为峰时，下一次切换是 12:00 转谷时。</p>`,
    '<details class="pv-details">',
    '<summary>查看样例单价（元／百万 tokens，峰／谷）</summary>',
    '<div class="pv-table-scroll">',
    '<table class="pv-price-table">',
    '<thead><tr><th>模型</th><th>缓存命中</th><th>缓存未命中</th><th>输出</th></tr></thead>',
    `<tbody>${priceRowsHTML()}</tbody>`,
    '</table>',
    '</div>',
    `<p class="pv-note" style="margin:10px 0 0">价目核对 ${PRICING_REVISION}，当前价目自 2026-08-17 00:00 北京时间起生效。完整样例、日期和逐步计算见 <a href="../docs/FEE-SAMPLES.md">docs/FEE-SAMPLES.md</a>。</p>`,
    '</details>',
    '</aside>',
  ].join('')
}

// ---------------------------------------------------------------------------
// Page shell
// ---------------------------------------------------------------------------

/**
 * Render the static position mock: native readings, the new pill, and the
 * context ring that follows the dock on the shipped composer.
 * @returns {string} HTML string.
 */
function renderPositionMock() {
  return [
    '<div class="pv-theme pv-light">',
    '<div class="pv-window">',
    '<div class="pv-thread" aria-label="对话背景示意">',
    '<div class="pv-bubble pv-bubble-user">这个对话大概花了多少？</div>',
    '<div class="pv-bubble pv-bubble-assistant">看底部：峰谷时段和预估费用，点开是明细。</div>',
    '</div>',
    '<div class="pv-composer">',
    '<div class="pv-inputline">',
    '<span class="pv-placeholder">给峰谷账本发消息…</span>',
    '<span class="pv-send" aria-hidden="true">↑</span>',
    '</div>',
    '</div>',
    '<div class="pv-dock" aria-label="输入框下方读数，原生读数为位置示意">',
    renderNativePill('usage', '58.3K · 38%'),
    `<span class="pv-new-wrap"><span class="pv-new-tag" aria-hidden="true">新增</span>${renderPill({ ...MIXED_PILL, extraClass: 'pv-new-pill' })}</span>`,
    renderContextRing(44),
    renderNativePill('activity', '3 轮 · 6 步 · 42.1 tok/s'),
    '</div>',
    '</div>',
    '</div>',
  ].join('')
}

/**
 * Render the sample states list.
 * @returns {string} HTML string.
 */
function renderStateRows() {
  return STATE_ROWS.map(row => [
    '<div class="pv-state-row">',
    '<div class="pv-state-copy">',
    `<div class="pv-state-title">${esc(row.title)}</div>`,
    `<div class="pv-state-desc">${esc(row.desc)}</div>`,
    '</div>',
    `<span class="pv-state-pill">${renderPill(row.state)}</span>`,
    '</div>',
  ].join('')).join('')
}

/**
 * Render the dark and narrow variants.
 * @returns {string} HTML string.
 */
function renderVariants() {
  const darkPills = [
    renderPill(PEAK_PILL),
    renderPill(VALLEY_PILL),
    renderPill(MIXED_PILL),
  ].join('')
  const compactPill = renderPill({ ...MIXED_PILL, compact: true })
  const phoneUsage = renderNativePill('usage', '58.3K')
  const phoneActivity = renderNativePill('activity', '3 轮')
  return [
    '<div class="pv-variants">',
    '<article class="pv-card pv-variant">',
    '<h3>深色主题</h3>',
    '<p>读数、时段徽章、警示和浮层都跟随 DSH 的主题 token。</p>',
    '<div class="pv-dark-demo">',
    '<div class="pv-theme pv-dark">',
    `<div class="pv-variant-pills" aria-label="深色读数样例">${darkPills}</div>`,
    '</div>',
    `<div class="pv-stage pv-theme pv-dark">${renderPanel(sample)}</div>`,
    '</div>',
    '</article>',
    '<article class="pv-card pv-variant">',
    '<h3>窄屏（约 375px）</h3>',
    '<p>时段仍只显示一个字（“峰”或“谷”），原生读数让出文字空间。顺序仍是 Token 用量 → 峰谷账本 → 上下文 → 会话统计。</p>',
    '<div class="pv-phone">',
    '<div class="pv-phone-screen pv-theme pv-light">',
    '<div class="pv-phone-dock" aria-label="窄屏读数样例">',
    phoneUsage,
    `<span class="pv-state-pill">${compactPill}</span>`,
    renderContextRing(44),
    phoneActivity,
    '</div>',
    renderPanel(sample),
    '</div>',
    '</div>',
    '</article>',
    '</div>',
  ].join('')
}

/**
 * Render the static preview page.
 * @param {string} css - Stylesheet text.
 * @returns {string} Complete HTML document.
 */
function renderPage(css) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>峰谷账本 · 静态预览</title>
<style>
${css}
</style>
</head>
<body>
<main class="pv-page">
  <header class="pv-hero">
    <p class="pv-kicker">DSH PLUGIN · STATIC PREVIEW</p>
    <div class="pv-hero-row">
      <div>
        <h1 class="pv-title">峰谷账本</h1>
        <p class="pv-subtitle">在对话底部看见 API 峰谷时段，以及本会话的预估计费。</p>
      </div>
      <div class="pv-stamp" aria-label="尚未安装，样例数据">尚未安装<span>样例数据</span></div>
    </div>
    <p class="pv-disclaimer">这是信息结构与文案的静态预览：不接入 DSH、不读取本机会话，打开这个页面本身也不会调用模型。所有金额都是合成数据；最终的字体、间距和颜色以安装后的 DSH 主题为准。</p>
    <p class="pv-meta-line"><span>样例时间 <b>2026-12-29 10:30（周二 · 北京时间）</b></span><span>价目核对 ${PRICING_REVISION}</span><span>尚未安装任何插件</span></p>
  </header>

  <div class="pv-grid-two">
    <section class="pv-card" aria-labelledby="pv-position-title">
      <header class="pv-block-head"><span class="pv-num">01</span><h2 id="pv-position-title">放在哪里</h2></header>
      <p class="pv-caption">底栏从左到右：Token 用量 → 峰谷账本 → 上下文占用 → 会话统计。本插件固定在第二项，会话统计移到最右侧。</p>
      ${renderPositionMock()}
      <p class="pv-caption pv-caption-small">Token 用量、上下文占用与会话统计是原生读数的位置示意，数值只用于展示；费用读数为新增项。</p>
      <div class="pv-annotation"><span class="pv-tag">新增</span><span>本插件位于第二位：Token 用量之后、上下文占用之前；会话统计在视觉顺序上移到最右侧。实际安装后它会是一个可点击按钮，点击展开明细。</span></div>
    </section>

    <section class="pv-card" aria-labelledby="pv-states-title">
      <header class="pv-block-head"><span class="pv-num">02</span><h2 id="pv-states-title">最小化时的状态</h2></header>
      <p class="pv-caption">默认只显示当前时段的一个字（“峰”或“谷”）和本会话总额，金额不带“≈”；下面是不同会话的五种情况。</p>
      <div class="pv-theme pv-light">
        <div class="pv-states">${renderStateRows()}</div>
      </div>
      <p class="pv-fine">屏幕阅读器会读出完整句子。点击读数展开；存在未定价调用时金额旁出现警示点，全部未定价时直接显示“未定价”。</p>
    </section>
  </div>

  <section class="pv-block" aria-labelledby="pv-expanded-title">
    <header class="pv-block-head"><span class="pv-num">03</span><h2 id="pv-expanded-title">展开后</h2></header>
    <p class="pv-caption">面板从读数上方浮出，不占用消息区。样例会话包含三次已计价调用和一次未定价调用。</p>
    <div class="pv-expanded-grid">
      <div class="pv-panel-wrap">
        <div class="pv-stage pv-theme pv-light">${renderPanel(sample)}</div>
        <p class="pv-demo-label">静态示意 · 浅色 · 实际安装后会锚定在读数上方并可滚动。</p>
      </div>
      ${renderNotes()}
    </div>
  </section>

  <section class="pv-block" aria-labelledby="pv-variants-title">
    <header class="pv-block-head"><span class="pv-num">04</span><h2 id="pv-variants-title">深色与窄屏</h2></header>
    <p class="pv-caption">这不是新状态，只是同一套读数与面板在两种阅读条件下的样子。</p>
    ${renderVariants()}
  </section>

  <section class="pv-block" aria-labelledby="pv-confirm-title">
    <header class="pv-block-head"><span class="pv-num">05</span><h2 id="pv-confirm-title">想请你确认</h2></header>
    <div class="pv-card">
      <ul class="pv-step-list">
        <li class="pv-step"><span><b>位置：</b>底栏第二项，顺序为 Token 用量 → 峰谷账本 → 上下文占用 → 会话统计；不替换任何原生读数，会话统计只移动视觉位置。</span></li>
        <li class="pv-step"><span><b>最小显示：</b>时段一个字（“峰”或“谷”）+ 金额，不带“≈”；估算说明保留在展开面板和读屏文本里；部分未定价有警示点，全部未定价显示“未定价”。</span></li>
        <li class="pv-step"><span><b>展开信息：</b>当前时段与下次切换 → 合计 → 用量构成 / 用途 / 模型 → 最近调用 → 口径说明。</span></li>
        <li class="pv-step"><span><b>样例口径：</b>峰谷按北京时间；样例 A/B/C/D 与 A′ 的计算见左侧；A′ 不计入面板合计。</span></li>
      </ul>
      <p class="pv-caption pv-caption-small" style="margin-top:14px">这轮只有静态预览，尚未写 Host 投影和 Client 组件，也没有修改你的 DSH profile。你确认版式和口径后，我再继续实现和安装。</p>
    </div>
  </section>

  <footer class="pv-footer">
    <p>费用样例由 <code>lib/price-schedule.js</code> 与 <code>lib/period-rules.js</code> 计算；与后续插件的真实计算共用同一套纯逻辑。</p>
    <p>价目参考 <a href="https://api-docs.deepseek.com/zh-cn/quick_start/pricing/">DeepSeek 模型 &amp; 价格</a>，核对 ${PRICING_REVISION}；峰谷时段以页面所写为准。完整样例与逐步计算见 <a href="../docs/FEE-SAMPLES.md">docs/FEE-SAMPLES.md</a>。</p>
    <p>静态预览 · 尚未安装 · 非真实会话费用</p>
  </footer>
</main>
</body>
</html>
`
}

// ---------------------------------------------------------------------------
// Markdown sample document
// ---------------------------------------------------------------------------

/**
 * Render the fee-sample markdown.
 * @returns {string} Markdown document.
 */
function renderSamplesDoc() {
  const row = (key, call, time, period, note) => {
    const tokens = call.price.tokens
    return `| ${key} | ${time} | ${call.model} | ${tokenCount(tokens.cacheHit)} / ${tokenCount(tokens.cacheMiss)} / ${tokenCount(tokens.output)} | ${period} | ${note} |`
  }
  return `# 峰谷账本 · 费用样例

> 静态样例，尚未安装插件。本文的数字全部由 \`lib/price-schedule.js\` 和 \`lib/period-rules.js\` 计算，输入是本页列出的合成调用，不是本机会话。

## 官方口径

- 高峰时段：北京时间周一至周五（不含中国法定节假日）09:00–12:00、14:00–18:00。
- 其余时段为谷时，包括周末和法定节假日全天；谷价为峰价的一半。
- 当前价目自 2026-08-17 00:00 北京时间起生效；价目核对日期 ${PRICING_REVISION}。
- 官方定价页：<https://api-docs.deepseek.com/zh-cn/quick_start/pricing/>

### 人民币／百万 tokens

| 模型 | 缓存命中输入（峰／谷） | 缓存未命中输入（峰／谷） | 输出（峰／谷） |
|---|---:|---:|---:|
| \`deepseek-flash\` | 0.04 / 0.02 | 2 / 1 | 8 / 4 |
| \`deepseek-v4-pro\` | 0.30 / 0.15 | 9 / 4.5 | 27 / 13.5 |

## 合成样例

| 样例 | 北京时间 | 模型 | 用量：命中 / 未命中 / 输出 | 时段 | 费用 |
|---|---|---|---|---:|---:|
${row('A', sampleCallA, '2026-12-29 10:00（周二）', '峰时', approxMoney(sampleCallA.price.costMicros))}
${row('A′', holidayCall, '2026-10-01 10:00（国庆）', '谷时', approxMoney(holidayCall.price.costMicros))}
${row('B', sampleCallB, '2026-12-26 23:00（周六）', '谷时', approxMoney(sampleCallB.price.costMicros))}
${row('C', sampleCallC, '2026-12-26 23:05（周六）', '谷时', approxMoney(sampleCallC.price.costMicros))}
| D | 2026-12-28 10:00（周一） | \`deepseek-unknown-demo\` | ${tokenCount(sampleCallD.price.tokens.cacheHit)} / ${tokenCount(sampleCallD.price.tokens.cacheMiss)} / ${tokenCount(sampleCallD.price.tokens.output)} | 峰时 | 未定价，不计入 |

面板中的样例会话是 **A + B + C + D**。A′ 只用于展示同一用量在谷时的对照，不属于该会话。

## 逐步计算

每行的三段依次是「缓存命中输入 + 缓存未命中输入 + 输出」，单位为元：

- A（峰时）：${exactYuan(sampleCallA.price.bucketCostMicros.cacheHit)} + ${exactYuan(sampleCallA.price.bucketCostMicros.cacheMiss)} + ${exactYuan(sampleCallA.price.bucketCostMicros.output)} = **${exactYuan(sampleCallA.price.costMicros)}**
- A′（谷时）：${exactYuan(holidayCall.price.bucketCostMicros.cacheHit)} + ${exactYuan(holidayCall.price.bucketCostMicros.cacheMiss)} + ${exactYuan(holidayCall.price.bucketCostMicros.output)} = **${exactYuan(holidayCall.price.costMicros)}**
- B（谷时）：${exactYuan(sampleCallB.price.bucketCostMicros.cacheHit)} + ${exactYuan(sampleCallB.price.bucketCostMicros.cacheMiss)} + ${exactYuan(sampleCallB.price.bucketCostMicros.output)} = **${exactYuan(sampleCallB.price.costMicros)}**
- C（谷时）：${exactYuan(sampleCallC.price.bucketCostMicros.cacheHit)} + ${exactYuan(sampleCallC.price.bucketCostMicros.cacheMiss)} + ${exactYuan(sampleCallC.price.bucketCostMicros.output)} = **${exactYuan(sampleCallC.price.costMicros)}**

面板会话合计：A + B + C = **${exactYuan(sample.totalMicros)}**，界面显示为 ${approxMoney(sample.totalMicros)}。

- 峰时小计：${money(sample.peakMicros)}
- 谷时小计：${money(sample.offPeakMicros)}
- 谷时已省：${money(sample.savingsMicros)}
- D：未知模型 **未定价**，未计入合计和费用构成。

## 时段边界

- 边界采用左闭右开：工作日 09:00–12:00、14:00–18:00；12:00–14:00 与 18:00 之后为谷时，次日是否在 09:00 转峰取决于工作日和节假日规则。
- 周末即使被调休为上班日，仍按官方“周末全天谷时”的文字作谷时。
- 内置法定节假日：2026、2027 年国务院公布日期；2028 年起没有内置表，此时峰谷判断仍按周一至周五估算，并在界面显示“节假日数据未覆盖”。
- 最小化读数在时段上只写“峰”或“谷”，金额不带“≈”；展开面板里才写“峰时”“谷时”并保留估算标识。
- 一次跨边界的请求不会拆分，估算时按请求开始的近似时间归属；这是本插件的近似规则，不是官方逐请求账单。

## 生成

本文由 \`preview/build-preview.mjs\` 生成；运行 \`npm test\` 验证计算，运行 \`npm run preview:build\` 重新生成预览页和这份文档。
`
}

// ---------------------------------------------------------------------------
// Write artifacts
// ---------------------------------------------------------------------------

const css = await readFile(join(HERE, 'static-preview.css'), 'utf8')
await mkdir(join(ROOT, 'docs'), { recursive: true })
await writeFile(join(HERE, 'static-preview.html'), renderPage(css))
await writeFile(join(ROOT, 'docs', 'FEE-SAMPLES.md'), renderSamplesDoc())

console.log(`Wrote ${join(HERE, 'static-preview.html')}`)
console.log(`Wrote ${join(ROOT, 'docs', 'FEE-SAMPLES.md')}`)
console.log(JSON.stringify({
  sampleTime: beijingDateTime(NOW),
  mixedTotalMicros: sample.totalMicros,
  mixedDisplay: approxMoney(sample.totalMicros),
  pricedCalls: sample.pricedCalls.length,
  unpricedCalls: sample.unpricedCalls.length,
  nextTransition: sample.next === null ? null : beijingWeekdayTime(sample.next.at),
}, null, 2))
