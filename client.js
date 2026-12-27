/**
 * Browser half of 峰谷账本.
 *
 * The Host projection owns all billable aggregates. This artifact only renders
 * them, computes the clock-only "current period / next switch" from the rules
 * carried by the view, and contributes its reading to the composer dock.
 */
window.__ModuleLoader__.load({
  id: '@local/peak-valley-ledger',
  factory(require) {
    const React = require('react')
    const {
      Fragment,
      createElement: h,
      useCallback,
      useEffect,
      useId,
      useMemo,
      useRef,
      useState,
    } = React

    const NS = 'peak-valley-ledger'
    const PROJECTION_KEY = 'peakValleyCost'
    const GOLDEN_RATIO = (1 + Math.sqrt(5)) / 2
    const PANEL_GUTTER = 24
    const PANEL_TOP_GAP = 20

    // Russian, Japanese, etc. fall back to English through the host locale chain.
    const zh = {
      'entry.label': '峰谷账本',
      'period.short.peak': '峰',
      'period.short.offPeak': '谷',
      'period.peak': '峰时',
      'period.offPeak': '谷时',
      'period.unknown': '未定时段',
      'unpriced': '未定价',
      'use.chat': '对话生成',
      'use.compaction': '上下文压缩',
      'panel.title': '会话费用',
      'panel.saved': '谷时已省',
      'panel.next.in': '{duration}后转{period}',
      'panel.next.none': '未来 370 天内没有已知的时段切换',
      'panel.when': '北京时间 · {weekday} {time}',
      'panel.next.noneWhen': '时段按当前规则估算',
      'panel.empty': '本会话还没有计费调用',
      'weekday.0': '周日',
      'weekday.1': '周一',
      'weekday.2': '周二',
      'weekday.3': '周三',
      'weekday.4': '周四',
      'weekday.5': '周五',
      'weekday.6': '周六',
      'duration.days': '{n} 天',
      'duration.hours': '{n} 小时',
      'duration.minutes': '{n} 分钟',
      'count.priced': '{count} 次已计价',
      'count.unpriced': '{count} 次未定价',
      'count.times': '{count} 次',
      'model.sub': '{provider} · {counts}',
      'model.counts.priced': '{count} 次',
      'model.counts.unpricedOnly': '{count} 次未定价',
      'model.counts.mixed': '{priced} 次已计价 · {unpriced} 次未定价',
      'section.breakdown': '按用量构成',
      'section.byUse': '按用途',
      'section.byModel': '按模型',
      'section.recent': '最近调用',
      'bucket.cacheHit': '缓存命中输入',
      'bucket.cacheMiss': '缓存未命中输入',
      'bucket.output': '输出',
      'tokens.count': '{count} tokens',
      'warning.unpriced': '有 {count} 次调用未定价（{reasons}），未计入合计和费用构成。',
      'warning.calendar.calls': '有 {count} 次调用的年份不在内置节假日表中，峰谷判断按周一至周五估算。',
      'warning.calendar.now': '当前年份不在内置节假日表中，峰谷判断按周一至周五估算。',
      'warning.dot': '有未定价调用或节假日数据未覆盖',
      'reason.before-price-schedule': '早于价目生效日',
      'reason.unknown-provider': '路由不在官方范围',
      'reason.unknown-model': '模型不在价目表',
      'reason.invalid-usage': '用量字段不完整',
      'reason.invalid-time': '时间无效',
      'footnote.estimate': '预估计费：只包含本会话日志内已计价模型调用；未记录用量的调用与子会话不计。实际扣款、充值余额与赠送余额以 DeepSeek 平台账单为准。',
      'footnote.meta': '价目核对 {revision} · 当前价目自 {effective}（北京时间）起生效',
      'pill.aria.fee': '本会话预估费用约 {amount}',
      'pill.aria.zero': '本会话暂无计费调用',
      'pill.aria.unpricedOnly': '本会话有未定价调用，暂无已计价金额',
      'pill.aria.unpricedExtra': '另有 {count} 次调用未定价',
      'pill.aria.coverage': '节假日数据未覆盖',
      'pill.aria.open': '可展开查看明细',
      'aria.join': '，',
      'aria.end': '。',
      'time.unknown': '时间未知',
      'list.separator': '、',
    }

    const en = {
      'entry.label': 'Peak-valley ledger',
      'period.short.peak': 'Peak',
      'period.short.offPeak': 'Off',
      'period.peak': 'Peak time',
      'period.offPeak': 'Off-peak',
      'period.unknown': 'Unknown period',
      'unpriced': 'Unpriced',
      'use.chat': 'Chat generation',
      'use.compaction': 'Context compaction',
      'panel.title': 'Conversation cost',
      'panel.saved': 'Saved off-peak',
      'panel.next.in': 'To {period} in {duration}',
      'panel.next.none': 'No known period change in the next 370 days',
      'panel.when': 'Beijing time · {weekday} {time}',
      'panel.next.noneWhen': 'Periods are estimated by the current rules',
      'panel.empty': 'No billed calls in this conversation yet',
      'weekday.0': 'Sun',
      'weekday.1': 'Mon',
      'weekday.2': 'Tue',
      'weekday.3': 'Wed',
      'weekday.4': 'Thu',
      'weekday.5': 'Fri',
      'weekday.6': 'Sat',
      'duration.days': '{n}d',
      'duration.hours': '{n}h',
      'duration.minutes': '{n}m',
      'count.priced': '{count} priced',
      'count.unpriced': '{count} unpriced',
      'count.times': '× {count}',
      'model.sub': '{provider} · {counts}',
      'model.counts.priced': '× {count}',
      'model.counts.unpricedOnly': '× {count} unpriced',
      'model.counts.mixed': '{priced} priced · {unpriced} unpriced',
      'section.breakdown': 'By usage',
      'section.byUse': 'By purpose',
      'section.byModel': 'By model',
      'section.recent': 'Recent calls',
      'bucket.cacheHit': 'Cache-hit input',
      'bucket.cacheMiss': 'Cache-miss input',
      'bucket.output': 'Output',
      'tokens.count': '{count} tokens',
      'warning.unpriced': '{count} unpriced call(s) ({reasons}) are excluded from the total and usage breakdown.',
      'warning.calendar.calls': '{count} call(s) fall outside the built-in holiday calendar; periods use the weekday rule.',
      'warning.calendar.now': 'The current year is not in the built-in holiday calendar; periods use the weekday rule.',
      'warning.dot': 'Contains unpriced calls or incomplete holiday coverage',
      'reason.before-price-schedule': 'before the price schedule',
      'reason.unknown-provider': 'route not in the official set',
      'reason.unknown-model': 'model not in the price table',
      'reason.invalid-usage': 'incomplete usage fields',
      'reason.invalid-time': 'invalid time',
      'footnote.estimate': 'Estimated billing: only priced model calls recorded in this conversation log are included; calls without recorded usage and subagent sessions are excluded. Actual charges and deductions from topped-up or granted balances are determined by DeepSeek platform billing.',
      'footnote.meta': 'Prices checked {revision} · current table effective {effective} (Beijing time)',
      'pill.aria.fee': 'estimated cost about {amount}',
      'pill.aria.zero': 'no billed calls in this conversation',
      'pill.aria.unpricedOnly': 'unpriced calls only; no priced amount',
      'pill.aria.unpricedExtra': 'unpriced calls: {count}',
      'pill.aria.coverage': 'holiday coverage is incomplete',
      'pill.aria.open': 'open for details',
      'aria.join': ', ',
      'aria.end': '.',
      'time.unknown': 'unknown time',
      'list.separator': ', ',
    }

    const CSS = `
      /*
       * Visual order requested for the DSH 0.3.x composer dock:
       * Token usage -> this plugin -> context occupancy -> native session stats.
       * Slot rows are display:contents wrappers, so the real flex items are the
       * native stats anchors, our root, and the directly rendered context ring.
       * This changes only flex order; it does not replace or alter the native
       * readings, and it is removed when this component unmounts.
       */
      [data-composer-dock]:has([data-pvl-root]) [data-composer-stat="usage"] { order: 1; }
      [data-composer-dock]:has([data-pvl-root]) [data-pvl-root] { order: 2; flex: 0 0 auto; }
      [data-composer-dock]:has([data-pvl-root]) > :not([data-slot-item]) { order: 3; }
      [data-composer-dock]:has([data-pvl-root]) [data-composer-stat="activity"] { order: 4; }

      .pvl-root {
        display: inline-flex;
        align-items: center;
        min-width: 0;
        font-size: calc(var(--dsh-content-font-size-secondary, 13px) - 1px);
        line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px));
      }

      .pvl-root,
      .pvl-panel {
        --pvl-peak-color: #BF360C; /* Material Deep Orange 900 */
        --pvl-valley-color: #2E7D32; /* Material Green 800 */
      }

      body[data-ds-dark-theme] .pvl-root,
      body[data-ds-dark-theme] .pvl-panel {
        --pvl-peak-color: #FF8A65; /* Material Deep Orange 300 */
        --pvl-valley-color: #81C784; /* Material Green 300 */
      }

      .pvl-pill {
        display: inline-flex;
        align-items: center;
        box-sizing: border-box;
        gap: 6px;
        max-width: 100%;
        padding: 1px 8px;
        border: 0;
        border-radius: var(--dsw-radius-sm, 6px);
        background: transparent;
        color: var(--dsw-alias-label-tertiary);
        cursor: pointer;
        font: inherit;
        font-variant-numeric: tabular-nums;
        line-height: inherit;
        white-space: nowrap;
      }

      .pvl-pill:hover,
      .pvl-pill[aria-expanded="true"] {
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-secondary);
      }

      .pvl-pill:focus-visible {
        outline: 2px solid var(--dsw-alias-brand-primary);
        outline-offset: 2px;
      }

      .pvl-icon {
        display: block;
        flex: none;
        width: 14px;
        height: 14px;
      }

      .pvl-icon.pvl-period-peak { color: var(--pvl-peak-color); }
      .pvl-icon.pvl-period-offPeak { color: var(--pvl-valley-color); }

      .pvl-period {
        color: inherit;
        line-height: inherit;
      }

      .pvl-period-text.pvl-period-peak { color: var(--pvl-peak-color); }
      .pvl-period-text.pvl-period-offPeak { color: var(--pvl-valley-color); }

      .pvl-sep {
        width: 2px;
        height: 2px;
        margin: 0 1px;
        border-radius: 50%;
        background: currentColor;
        opacity: 0.55;
      }

      .pvl-amount {
        color: inherit;
        font-variant-numeric: tabular-nums;
      }

      .pvl-warn-dot {
        flex: none;
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--dsw-alias-state-warn-primary);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent);
      }

      .pvl-panel,
      .pvl-panel * {
        box-sizing: border-box;
      }

      .pvl-panel {
        padding: 12px;
        border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 12px;
        background: var(--dsw-specific-menu);
        box-shadow: var(--dsw-elevation-prominent);
        color: var(--dsw-alias-label-secondary);
        font-family: inherit;
        font-size: 12px;
        line-height: 17px;
        text-align: left;
        cursor: default;
        outline: none;
        backdrop-filter: blur(20px) saturate(1.15);
        -webkit-backdrop-filter: blur(20px) saturate(1.15);
      }

      .pvl-period-line {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 7px 9px;
      }

      .pvl-period-badge {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 5px;
        padding: 2px 6px;
        border-radius: 999px;
        background: var(--dsw-specific-selector);
        color: var(--dsw-alias-label-primary);
        font-size: 11px;
        font-weight: 550;
        line-height: 17px;
        white-space: nowrap;
      }

      .pvl-next {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-width: 0;
        gap: 1px;
      }

      .pvl-next strong {
        color: var(--dsw-alias-label-primary);
        font-size: 11px;
        font-weight: 550;
        line-height: 1.4;
        overflow-wrap: anywhere;
      }

      .pvl-next span {
        color: var(--dsw-alias-label-tertiary);
        font-size: 10px;
        line-height: 1.4;
      }

      .pvl-divider {
        margin: 10px 0;
        border-top: 0.5px solid var(--dsw-alias-border-l2);
      }

      .pvl-total {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
      }

      .pvl-total-label {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--dsw-alias-label-secondary);
        font-size: 12px;
        font-weight: 500;
      }

      .pvl-total-label .pvl-icon {
        color: var(--dsw-alias-label-tertiary);
      }

      .pvl-total-value {
        color: var(--dsw-alias-label-primary);
        font-size: 22px;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
        letter-spacing: -0.02em;
        line-height: 1.15;
        white-space: nowrap;
      }

      .pvl-total-meta {
        margin-top: 4px;
        color: var(--dsw-alias-label-tertiary);
        font-size: 10.5px;
        line-height: 1.5;
      }

      .pvl-splits {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
        margin-top: 9px;
      }

      .pvl-split {
        display: inline-flex;
        align-items: baseline;
        gap: 5px;
        padding: 2.5px 6px;
        border-radius: 7px;
        background: var(--dsw-alias-interactive-bg-hover);
        color: var(--dsw-alias-label-tertiary);
        font-size: 10px;
        line-height: 1.5;
        white-space: nowrap;
      }

      .pvl-split strong {
        color: var(--dsw-alias-label-secondary);
        font-weight: 550;
        font-variant-numeric: tabular-nums;
      }

      .pvl-split-saved strong {
        color: var(--dsw-alias-label-primary);
      }

      .pvl-section {
        margin-top: 11px;
      }

      .pvl-section-title {
        margin: 0 0 5px;
        color: var(--dsw-alias-label-tertiary);
        font-size: 10px;
        font-weight: 550;
        letter-spacing: 0.02em;
        line-height: 1.5;
      }

      .pvl-rows {
        display: flex;
        flex-direction: column;
        gap: 4px;
        margin: 0;
      }

      .pvl-row {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 12px;
        min-width: 0;
      }

      .pvl-row dt,
      .pvl-row dd {
        min-width: 0;
        margin: 0;
      }

      .pvl-row dt {
        color: var(--dsw-alias-label-secondary);
      }

      .pvl-row dd {
        flex: none;
        color: var(--dsw-alias-label-secondary);
        font-variant-numeric: tabular-nums;
        text-align: right;
      }

      .pvl-row-sub {
        margin-left: 5px;
        color: var(--dsw-alias-label-tertiary);
        font-size: 10px;
        overflow-wrap: anywhere;
        white-space: normal;
      }

      .pvl-row code {
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
        font-size: 10.5px;
      }

      .pvl-unpriced {
        color: var(--dsw-alias-state-warn-label);
      }

      .pvl-calls {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }

      .pvl-call {
        display: flex;
        flex-direction: column;
        gap: 1px;
        min-width: 0;
      }

      .pvl-call-top {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 10px;
      }

      .pvl-call-model {
        min-width: 0;
        overflow: hidden;
        color: var(--dsw-alias-label-secondary);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
        font-size: 10px;
        line-height: 1.45;
        text-overflow: ellipsis;
        white-space: nowrap;
      }

      .pvl-call-price {
        flex: none;
        color: var(--dsw-alias-label-secondary);
        font-size: 10px;
        font-variant-numeric: tabular-nums;
        line-height: 1.45;
        white-space: nowrap;
      }

      .pvl-call-meta {
        color: var(--dsw-alias-label-tertiary);
        font-size: 9.5px;
        line-height: 1.45;
      }

      .pvl-warning {
        display: flex;
        gap: 7px;
        margin-top: 10px;
        padding: 7px 8px;
        border-radius: 8px;
        background: var(--dsw-alias-state-warn-tertiary);
        color: var(--dsw-alias-label-secondary);
        font-size: 10px;
        line-height: 1.5;
      }

      .pvl-warning-icon {
        flex: none;
        width: 14px;
        height: 14px;
        margin-top: 1px;
        color: var(--dsw-alias-state-warn-primary);
      }

      .pvl-warning p {
        margin: 0;
      }

      .pvl-empty {
        margin: 10px 0 0;
        color: var(--dsw-alias-label-tertiary);
        font-size: 10.5px;
        line-height: 1.5;
      }

      .pvl-footnote {
        margin: 10px 0 0;
        padding-top: 8px;
        border-top: 0.5px solid var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-tertiary);
        font-size: 10px;
        line-height: 1.45;
      }

      .pvl-footnote span {
        display: block;
        margin-top: 3px;
        opacity: 0.86;
      }

      @media (max-width: 480px) {
        .pvl-root .pvl-pill .pvl-icon { display: none; }
        .pvl-pill { padding-right: 5px; padding-left: 5px; }
      }
    `

    // ---------------------------------------------------------------------
    // Small formatting helpers
    // ---------------------------------------------------------------------

    const pad2 = (value) => String(value).padStart(2, '0')

    /**
     * Group an integer or decimal string with commas.
     * @param {string} value - Digits, optionally with a fraction.
     * @returns {string} Grouped string.
     */
    function group(value) {
      const [integer, fraction] = String(value).split('.')
      const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
      return fraction === undefined ? grouped : `${grouped}.${fraction}`
    }

    /**
     * @param {number} value - Number.
     * @param {number} digits - Fraction digits.
     * @returns {string} Fixed decimal with grouping.
     */
    function fixed(value, digits) {
      return group(value.toFixed(digits))
    }

    /**
     * A cost for the expanded panel and non-minimized rows.
     * @param {number} micros - Cost in micro-yuan.
     * @returns {string} Currency string.
     */
    function money(micros) {
      if (micros === 0) return '¥0.00'
      if (micros < 100) return '<¥0.0001'
      if (micros >= 10_000) return `¥${fixed(micros / 1_000_000, 2)}`
      return `¥${fixed(micros / 1_000_000, 4)}`
    }

    /**
     * An explicitly estimated amount for the expanded panel and recent calls.
     * The minimized pill deliberately omits the sign.
     * @param {number} micros - Cost in micro-yuan.
     * @returns {string} Currency string.
     */
    function approxMoney(micros) {
      if (micros === 0 || micros < 100) return money(micros)
      return `≈${money(micros)}`
    }

    /**
     * @param {number} tokens - Token count.
     * @returns {string} Grouped count.
     */
    function tokenCount(tokens) {
      return group(Number.isInteger(tokens) ? String(tokens) : tokens.toFixed(1))
    }

    /**
     * Localized duration, e.g. `1 小时 30 分钟` or `1h 30m`.
     * @param {number} ms - Duration.
     * @param {(key: string, params?: object) => string} t - Translate function.
     * @returns {string} Duration text.
     */
    function formatDuration(ms, t) {
      const minutes = Math.max(0, Math.round(ms / 60_000))
      const days = Math.floor(minutes / 1_440)
      const hours = Math.floor((minutes % 1_440) / 60)
      const mins = minutes % 60
      const parts = []
      if (days > 0) parts.push(t('duration.days', { n: days }))
      if (hours > 0) parts.push(t('duration.hours', { n: hours }))
      if (mins > 0 || parts.length === 0) parts.push(t('duration.minutes', { n: mins }))
      return parts.join(' ')
    }

    /**
     * @param {number} ms - Unix epoch milliseconds.
     * @param {number} offsetMinutes - UTC offset of the pricing time zone.
     * @returns {{year: number, month: number, day: number, weekday: number, minute: number, minuteOfDay: number}} Calendar parts.
     */
    function offsetParts(ms, offsetMinutes) {
      const d = new Date(ms + offsetMinutes * 60_000)
      return {
        year: d.getUTCFullYear(),
        month: d.getUTCMonth() + 1,
        day: d.getUTCDate(),
        weekday: d.getUTCDay(),
        minute: d.getUTCMinutes(),
        minuteOfDay: d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60 + d.getUTCMilliseconds() / 60_000,
      }
    }

    /**
     * @param {{month: number, day: number}} parts - Calendar parts.
     * @returns {string} YYYY-MM-DD date key.
     */
    function dateKey(parts) {
      return `${String(parts.year).padStart(4, '0')}-${pad2(parts.month)}-${pad2(parts.day)}`
    }

    /**
     * Classify an instant with the view's published rules. This mirrors the
     * Host's bounded-period rule and holiday set so the label does not need a
     * Host round-trip just to tick.
     * @param {number} ms - Unix epoch milliseconds.
     * @param {object} rules - Published rules.
     * @param {Set<string>} holidays - Holiday date keys.
     * @returns {{period: 'peak' | 'offPeak', covered: boolean}} Classification.
     */
    function classifyAt(ms, rules, holidays) {
      const parts = offsetParts(ms, rules.offsetMinutes)
      const covered = rules.coveredYears.includes(parts.year)
      const holiday = covered && holidays.has(dateKey(parts))
      const weekday = parts.weekday >= 1 && parts.weekday <= 5
      const inWindow = rules.peakWindows.some(
        ([start, end]) => parts.minuteOfDay >= start && parts.minuteOfDay < end,
      )
      return { period: weekday && !holiday && inWindow ? 'peak' : 'offPeak', covered }
    }

    /**
     * Next period change using the same scan as the Host, but only for display.
     * @param {number} ms - Unix epoch milliseconds.
     * @param {object} rules - Published rules.
     * @param {Set<string>} holidays - Holiday date keys.
     * @returns {{at: number, period: 'peak' | 'offPeak'} | null} Next change.
     */
    function nextTransitionAt(ms, rules, holidays) {
      const current = classifyAt(ms, rules, holidays)
      const parts = offsetParts(ms, rules.offsetMinutes)
      const dayStart = Date.UTC(parts.year, parts.month - 1, parts.day) - rules.offsetMinutes * 60_000
      const candidates = [...new Set([0, ...rules.peakWindows.flat()])].sort((a, b) => a - b)
      for (let day = 0; day < 370; day += 1) {
        const base = dayStart + day * 86_400_000
        for (const minute of candidates) {
          const at = base + minute * 60_000
          if (at <= ms) continue
          const next = classifyAt(at, rules, holidays)
          if (next.period !== current.period) return { at, period: next.period }
        }
      }
      return null
    }

    /**
     * @param {number} ms - Unix epoch milliseconds.
     * @param {number} offsetMinutes - UTC offset.
     * @returns {string} HH:mm.
     */
    function clock(ms, offsetMinutes) {
      const d = new Date(ms + offsetMinutes * 60_000)
      return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
    }

    /**
     * @param {number} ms - Unix epoch milliseconds.
     * @param {number} offsetMinutes - UTC offset.
     * @returns {string} MM-DD HH:mm.
     */
    function dateMinute(ms, offsetMinutes) {
      const d = new Date(ms + offsetMinutes * 60_000)
      return `${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
    }

    /**
     * @param {number} ms - Unix epoch milliseconds.
     * @param {number} offsetMinutes - UTC offset.
     * @returns {string} YYYY-MM-DD HH:mm.
     */
    function effectiveDate(ms, offsetMinutes) {
      const d = new Date(ms + offsetMinutes * 60_000)
      return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}`
    }

    /**
     * Translate a stable semantic identifier, tolerating an unexpected key.
     * @param {string} key - Dictionary key.
     * @param {string} fallback - Used when the key is not registered.
     * @param {(key: string) => string} t - Translate function.
     * @returns {string} Label.
     */
    function labelOr(key, fallback, t) {
      const label = t(key)
      return label === key ? fallback : label
    }

    /**
     * @param {string} use - `chat` or `compaction`.
     * @param {(key: string) => string} t - Translate function.
     * @returns {string} Label.
     */
    function useLabel(use, t) {
      return labelOr(`use.${use}`, use, t)
    }

    /**
     * @param {string} reason - Price-call reason.
     * @param {(key: string) => string} t - Translate function.
     * @returns {string} Label.
     */
    function reasonLabel(reason, t) {
      return labelOr(`reason.${reason}`, reason, t)
    }

    /**
     * Color the first occurrence of a period word inside a localized sentence
     * without changing the sentence's translation key.
     * @param {string} text - Full localized sentence.
     * @param {string} label - The localized period word inside it.
     * @param {string} className - Semantic color class.
     * @returns {string | object} Plain text, or a fragment with one colored span.
     */
    function highlightPeriod(text, label, className) {
      if (label === '') return text
      const index = text.indexOf(label)
      if (index === -1) return text
      return h(Fragment, null,
        text.slice(0, index),
        h('span', { className, key: 'period' }, label),
        text.slice(index + label.length),
      )
    }

    /**
     * Build the trigger's full accessible sentence.
     * @param {string} periodLabel - Full period label.
     * @param {object} data - View.
     * @param {{covered: boolean}} periodInfo - Current classification.
     * @param {(key: string, params?: object) => string} t - Translate function.
     * @returns {string} Sentence.
     */
    function pillAria(periodLabel, data, periodInfo, t) {
      const parts = [periodLabel]
      if (data.pricedCalls > 0) {
        parts.push(t('pill.aria.fee', { amount: money(data.totalMicros) }))
      } else if (data.unpricedCalls > 0) {
        parts.push(t('pill.aria.unpricedOnly'))
      } else {
        parts.push(t('pill.aria.zero'))
      }
      if (data.pricedCalls > 0 && data.unpricedCalls > 0) {
        parts.push(t('pill.aria.unpricedExtra', { count: data.unpricedCalls }))
      }
      if (data.calendarUncoveredCalls > 0 || periodInfo.covered === false) {
        parts.push(t('pill.aria.coverage'))
      }
      parts.push(t('pill.aria.open'))
      return parts.join(t('aria.join')) + t('aria.end')
    }

    // ---------------------------------------------------------------------
    // Icons
    // ---------------------------------------------------------------------

    /**
     * Small self-contained glyphs. They inherit the host's currentColor.
     * @param {{name: 'sun' | 'moon' | 'ledger' | 'warning', className?: string}} props - Icon props.
     * @returns {object} React element.
     */
    function Icon({ name, className }) {
      const common = {
        className: `pvl-icon${className === undefined ? '' : ` ${className}`}`,
        viewBox: '0 0 24 24',
        'aria-hidden': true,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.7,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      }
      if (name === 'sun') {
        return h('svg', common,
          h('circle', { cx: 12, cy: 12, r: 3.6 }),
          h('path', { d: 'M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.5 1.5M17.2 17.2l1.5 1.5M18.7 5.3l-1.5 1.5M6.8 17.2l-1.5 1.5' }),
        )
      }
      if (name === 'moon') {
        return h('svg', common, h('path', { d: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z' }))
      }
      if (name === 'ledger') {
        return h('svg', common,
          h('rect', { x: 5, y: 3.5, width: 14, height: 17, rx: 2.5 }),
          h('path', { d: 'M8.5 8.5h7M8.5 12h7M8.5 15.5h4.5' }),
        )
      }
      return h('svg', common,
        h('path', { d: 'M12 3.8 21 19.2H3L12 3.8Z' }),
        h('path', { d: 'M12 9v4.2' }),
        h('circle', { cx: 12, cy: 16.2, r: 0.8, fill: 'currentColor', stroke: 'none' }),
      )
    }

    // ---------------------------------------------------------------------
    // Rows and panel content
    // ---------------------------------------------------------------------

    /**
     * A generic two-column row.
     * @param {string} key - React key.
     * @param {React.ReactNode} label - Left content.
     * @param {React.ReactNode} value - Right content.
     * @returns {object} React element.
     */
    function row(key, label, value) {
      return h('div', { className: 'pvl-row', key },
        h('dt', null, label),
        h('dd', null, value),
      )
    }

    /**
     * A titled section.
     * @param {string} key - React key.
     * @param {string} title - Section heading.
     * @param {React.ReactNode} body - Body.
     * @returns {object} React element.
     */
    function section(key, title, body) {
      return h('section', { className: 'pvl-section', key },
        h('h3', { className: 'pvl-section-title' }, title),
        body,
      )
    }

    /**
     * A warning strip.
     * @param {string} key - React key.
     * @param {string} text - Warning copy.
     * @returns {object} React element.
     */
    function warning(key, text) {
      return h('div', { className: 'pvl-warning', key },
        h(Icon, { name: 'warning', className: 'pvl-warning-icon' }),
        h('p', null, text),
      )
    }

    /**
     * Build the panel body. It is intentionally a plain function, not a
     * component: the panel wrapper owns positioning, focus and outside-click.
     * @param {object} data - Projection view.
     * @param {object} periodInfo - Current classification.
     * @param {{at: number, period: 'peak' | 'offPeak'} | null} next - Next change.
     * @param {number} now - Current instant used for the countdown.
     * @param {(key: string, params?: object) => string} t - Translate function.
     * @returns {React.ReactNode[]} Panel children.
     */
    function panelContent(data, periodInfo, next, now, t) {
      const content = []
      const offset = data.rules.offsetMinutes
      const currentLabel = t(`period.${periodInfo.period}`)
      const hasPriced = data.pricedCalls > 0
      const countParts = []
      if (hasPriced) countParts.push(t('count.priced', { count: data.pricedCalls }))
      if (data.unpricedCalls > 0) countParts.push(t('count.unpriced', { count: data.unpricedCalls }))

      let nextTitle = t('panel.next.none')
      let nextWhen = t('panel.next.noneWhen')
      if (next !== null) {
        const nextPeriodLabel = t(`period.${next.period}`)
        nextTitle = highlightPeriod(
          t('panel.next.in', {
            duration: formatDuration(next.at - now, t),
            period: nextPeriodLabel,
          }),
          nextPeriodLabel,
          `pvl-period-text pvl-period-${next.period}`,
        )
        const parts = offsetParts(next.at, offset)
        nextWhen = t('panel.when', {
          weekday: t(`weekday.${parts.weekday}`),
          time: clock(next.at, offset),
        })
      }

      content.push(h('div', { className: 'pvl-period-line', key: 'period-line' },
        h('span', { className: 'pvl-period-badge' },
          h(Icon, { name: periodInfo.period === 'peak' ? 'sun' : 'moon', className: `pvl-period-${periodInfo.period}` }),
          h('span', { className: `pvl-period-text pvl-period-${periodInfo.period}` }, currentLabel),
        ),
        h('div', { className: 'pvl-next' },
          h('strong', null, nextTitle),
          h('span', null, nextWhen),
        ),
      ))
      content.push(h('div', { className: 'pvl-divider', key: 'divider' }))

      const totalText = hasPriced
        ? approxMoney(data.totalMicros)
        : data.unpricedCalls > 0 ? t('unpriced') : money(0)
      content.push(h('div', { className: 'pvl-total', key: 'total' },
        h('span', { className: 'pvl-total-label' },
          h(Icon, { name: 'ledger' }),
          h('span', null, t('panel.title')),
        ),
        h('span', { className: 'pvl-total-value' }, totalText),
      ))
      if (countParts.length > 0) {
        content.push(h('div', { className: 'pvl-total-meta', key: 'counts' }, countParts.join(' · ')))
      }

      if (hasPriced) {
        const splits = [
          h('div', { className: 'pvl-split', key: 'peak' },
            h('span', { className: 'pvl-period-text pvl-period-peak' }, t('period.peak')),
            h('strong', null, money(data.peakMicros)),
          ),
          h('div', { className: 'pvl-split', key: 'off-peak' },
            h('span', { className: 'pvl-period-text pvl-period-offPeak' }, t('period.offPeak')),
            h('strong', null, money(data.offPeakMicros)),
          ),
        ]
        if (data.savingsMicros > 0) {
          splits.push(h('div', { className: 'pvl-split pvl-split-saved', key: 'saved' },
            h('span', { className: 'pvl-period-text pvl-period-offPeak' }, t('panel.saved')),
            h('strong', null, money(data.savingsMicros)),
          ))
        }
        content.push(h('div', { className: 'pvl-splits', key: 'splits' }, splits))
      }

      if (hasPriced) {
        content.push(section('breakdown', t('section.breakdown'),
          h('dl', { className: 'pvl-rows' },
            row('b-hit', [
              t('bucket.cacheHit'),
              h('span', { className: 'pvl-row-sub', key: 'tokens' }, t('tokens.count', { count: tokenCount(data.buckets.cacheHit.tokens) })),
            ], money(data.buckets.cacheHit.costMicros)),
            row('b-miss', [
              t('bucket.cacheMiss'),
              h('span', { className: 'pvl-row-sub', key: 'tokens' }, t('tokens.count', { count: tokenCount(data.buckets.cacheMiss.tokens) })),
            ], money(data.buckets.cacheMiss.costMicros)),
            row('b-out', [
              t('bucket.output'),
              h('span', { className: 'pvl-row-sub', key: 'tokens' }, t('tokens.count', { count: tokenCount(data.buckets.output.tokens) })),
            ], money(data.buckets.output.costMicros)),
          ),
        ))
      }

      if (data.uses.length > 0) {
        content.push(section('uses', t('section.byUse'),
          h('dl', { className: 'pvl-rows' },
            data.uses.map(use => row(`use-${use.key}`, [
              useLabel(use.key, t),
              h('span', { className: 'pvl-row-sub', key: 'count' }, t('count.times', { count: use.calls })),
            ], money(use.costMicros))),
          ),
        ))
      }

      if (data.models.length > 0) {
        content.push(section('models', t('section.byModel'),
          h('dl', { className: 'pvl-rows' },
            data.models.map((model) => {
              let counts
              if (model.pricedCalls > 0 && model.unpricedCalls > 0) {
                counts = t('model.counts.mixed', { priced: model.pricedCalls, unpriced: model.unpricedCalls })
              } else if (model.unpricedCalls > 0) {
                counts = t('model.counts.unpricedOnly', { count: model.unpricedCalls })
              } else {
                counts = t('model.counts.priced', { count: model.pricedCalls })
              }
              const value = model.pricedCalls > 0
                ? money(model.costMicros)
                : h('span', { className: 'pvl-unpriced' }, t('unpriced'))
              return row(`model-${model.provider}-${model.model}`, [
                h('code', { key: 'model' }, model.model),
                h('span', { className: 'pvl-row-sub', key: 'sub' }, t('model.sub', { provider: model.provider, counts })),
              ], value)
            }),
          ),
        ))
      }

      if (data.recent.length > 0) {
        content.push(section('recent', t('section.recent'),
          h('div', { className: 'pvl-calls' },
            data.recent.map((call, index) => h('div', {
              className: 'pvl-call',
              key: `recent-${index}-${call.at === null ? 'unknown' : call.at}`,
            },
            h('div', { className: 'pvl-call-top' },
              h('span', { className: 'pvl-call-model', title: call.model }, call.model),
              h('span', { className: `pvl-call-price${call.priced ? '' : ' pvl-unpriced'}` },
                call.priced ? approxMoney(call.costMicros) : t('unpriced'),
              ),
            ),
            h('div', { className: 'pvl-call-meta' },
              call.at === null ? t('time.unknown') : dateMinute(call.at, offset),
              ' · ',
              useLabel(call.use, t),
              ' · ',
              call.period === null
                ? t('period.unknown')
                : h('span', {
                  className: `pvl-period-text pvl-period-${call.period}`,
                  key: 'period',
                }, t(`period.${call.period}`)),
            ))),
          ),
        ))
      }

      if (!hasPriced && data.uses.length === 0 && data.models.length === 0 && data.recent.length === 0) {
        content.push(h('p', { className: 'pvl-empty', key: 'empty' }, t('panel.empty')))
      }

      if (data.unpricedCalls > 0) {
        const reasons = Object.entries(data.unpricedByReason)
          .filter(([, count]) => count > 0)
          .map(([reason]) => reasonLabel(reason, t))
        content.push(warning(
          'warning-unpriced',
          t('warning.unpriced', {
            count: data.unpricedCalls,
            reasons: reasons.join(t('list.separator')),
          }),
        ))
      }
      if (data.calendarUncoveredCalls > 0) {
        content.push(warning('warning-calendar-calls', t('warning.calendar.calls', { count: data.calendarUncoveredCalls })))
      }
      if (periodInfo.covered === false) {
        content.push(warning('warning-calendar-now', t('warning.calendar.now')))
      }

      content.push(h('p', { className: 'pvl-footnote', key: 'footnote' },
        t('footnote.estimate'),
        h('span', null, t('footnote.meta', {
          revision: data.pricing.revision,
          effective: effectiveDate(data.pricing.effectiveFrom, offset),
        })),
      ))

      return content
    }

    // ---------------------------------------------------------------------
    // Component
    // ---------------------------------------------------------------------

    /**
     * The reading in the composer dock and its expanded panel.
     * @param {object} props - Standard slot props.
     * @returns {object | null} React element.
     */
    function PeakValleyPill({ useProjection, useDocumentPortal, t }) {
      const data = useProjection(PROJECTION_KEY)
      const Portal = useDocumentPortal()
      const rootRef = useRef(null)
      const triggerRef = useRef(null)
      const panelRef = useRef(null)
      const panelId = useId()
      const [open, setOpen] = useState(false)
      const [position, setPosition] = useState(null)
      const [now, setNow] = useState(() => Date.now())

      const rules = data && data.rules ? data.rules : null

      const holidays = useMemo(() => {
        if (rules === null) return null
        return new Set(rules.holidays)
      }, [rules])

      const periodInfo = useMemo(() => {
        if (rules === null || holidays === null) return null
        return classifyAt(now, rules, holidays)
      }, [now, rules, holidays])

      const next = useMemo(() => {
        if (rules === null || holidays === null) return null
        return nextTransitionAt(now, rules, holidays)
      }, [now, rules, holidays])

      /**
       * Put the fixed panel above the reading, clamped to the viewport.
       * @returns {object | null} Inline style or null when not measurable.
       */
      const placePanel = useCallback(() => {
        const root = rootRef.current
        if (root === null) return null
        const rect = root.getBoundingClientRect()
        if (rect.width === 0 && rect.height === 0) return null
        const viewportWidth = window.innerWidth
        const viewportHeight = window.innerHeight
        const availableWidth = Math.max(0, viewportWidth - PANEL_GUTTER * 2)
        const availableHeight = Math.max(0, rect.top - PANEL_TOP_GAP)
        let maxHeight = Math.min(
          availableHeight,
          Math.round(viewportHeight / GOLDEN_RATIO),
        )
        let width = Math.round(maxHeight / GOLDEN_RATIO)
        if (width > availableWidth) {
          width = availableWidth
          maxHeight = Math.min(maxHeight, Math.round(width * GOLDEN_RATIO))
        }
        const left = Math.min(
          Math.max(PANEL_GUTTER, rect.left + rect.width / 2 - width / 2),
          Math.max(PANEL_GUTTER, viewportWidth - width - PANEL_GUTTER),
        )
        const bottom = Math.max(8, viewportHeight - rect.top + 8)
        return {
          position: 'fixed',
          left: `${Math.round(left)}px`,
          bottom: `${Math.round(bottom)}px`,
          width: `${Math.round(width)}px`,
          maxHeight: `${Math.floor(maxHeight)}px`,
          overflowY: 'auto',
          zIndex: 1100,
        }
      }, [])

      const toggle = useCallback(() => {
        if (open) {
          setOpen(false)
          return
        }
        setNow(Date.now())
        const nextPosition = placePanel()
        if (nextPosition !== null) setPosition(nextPosition)
        setOpen(true)
      }, [open, placePanel])

      // Refresh the label at the exact next boundary. A year boundary is also
      // scheduled, when within setTimeout's range, so the coverage warning
      // updates even while the period itself stays off-peak.
      useEffect(() => {
        if (rules === null || holidays === null) return undefined
        const timers = []
        const nextAt = nextTransitionAt(now, rules, holidays)
        if (nextAt !== null) {
          const delay = Math.max(500, nextAt.at - Date.now() + 300)
          if (delay < 2_147_483_647) timers.push(setTimeout(() => setNow(Date.now()), delay))
        }
        const parts = offsetParts(now, rules.offsetMinutes)
        const yearStart = Date.UTC(parts.year + 1, 0, 1) - rules.offsetMinutes * 60_000
        const yearDelay = yearStart - Date.now()
        if (yearDelay > 0 && yearDelay < 2_147_483_647) {
          timers.push(setTimeout(() => setNow(Date.now()), yearDelay + 300))
        }
        return () => {
          for (const timer of timers) clearTimeout(timer)
        }
      }, [rules, holidays, now])

      // Returning from a backgrounded tab must refresh immediately.
      useEffect(() => {
        const onVisibility = () => {
          if (document.visibilityState === 'visible') setNow(Date.now())
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => document.removeEventListener('visibilitychange', onVisibility)
      }, [])

      // While the panel is open, let its minute-resolution countdown advance.
      useEffect(() => {
        if (!open) return undefined
        const timer = setInterval(() => setNow(Date.now()), 60_000)
        return () => clearInterval(timer)
      }, [open])

      // Keep the fixed panel above the reading across viewport changes.
      useEffect(() => {
        if (!open) return undefined
        const update = () => {
          const nextPosition = placePanel()
          if (nextPosition !== null) setPosition(nextPosition)
        }
        update()
        window.addEventListener('resize', update)
        window.visualViewport?.addEventListener('resize', update)
        window.visualViewport?.addEventListener('scroll', update)
        return () => {
          window.removeEventListener('resize', update)
          window.visualViewport?.removeEventListener('resize', update)
          window.visualViewport?.removeEventListener('scroll', update)
        }
      }, [open, placePanel])

      // Dismiss through the same gestures as the native statistics panel.
      useEffect(() => {
        if (!open) return undefined
        const isInside = (target) => (
          target instanceof Node
          && (rootRef.current?.contains(target) === true || panelRef.current?.contains(target) === true)
        )
        const outside = (event) => {
          if (!isInside(event.target)) setOpen(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          setOpen(false)
          const active = document.activeElement
          if (panelRef.current?.contains(active) === true || triggerRef.current === active) {
            triggerRef.current?.focus()
          }
        }
        document.addEventListener('pointerdown', outside, true)
        document.addEventListener('click', outside, true)
        document.addEventListener('keydown', onKeyDown)
        return () => {
          document.removeEventListener('pointerdown', outside, true)
          document.removeEventListener('click', outside, true)
          document.removeEventListener('keydown', onKeyDown)
        }
      }, [open])

      if (data === undefined || data === null || rules === null || periodInfo === null) return null

      const hasPriced = data.pricedCalls > 0
      const amount = hasPriced ? money(data.totalMicros) : data.unpricedCalls > 0 ? t('unpriced') : money(0)
      const periodLabel = t(`period.${periodInfo.period}`)
      const periodShort = t(periodInfo.period === 'peak' ? 'period.short.peak' : 'period.short.offPeak')
      const aria = pillAria(periodLabel, data, periodInfo, t)
      const warning = (hasPriced && data.unpricedCalls > 0)
        || data.calendarUncoveredCalls > 0
        || periodInfo.covered === false

      const trigger = h('button', {
        type: 'button',
        ref: triggerRef,
        className: 'pvl-pill',
        'aria-haspopup': 'dialog',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': open ? panelId : undefined,
        'aria-label': aria,
        title: aria,
        onClick: toggle,
      },
      h(Icon, {
        name: periodInfo.period === 'peak' ? 'sun' : 'moon',
        className: `pvl-period-${periodInfo.period}`,
      }),
      h('span', { className: `pvl-period pvl-period-text pvl-period-${periodInfo.period}` }, periodShort),
      h('span', { className: 'pvl-sep', 'aria-hidden': true }),
      h('span', { className: 'pvl-amount' }, amount),
      warning
        ? h('span', { className: 'pvl-warn-dot', title: t('warning.dot'), 'aria-hidden': true })
        : null)

      const panel = open && position !== null
        ? h(Portal, null,
          h('div', {
            ref: panelRef,
            id: panelId,
            role: 'dialog',
            'aria-label': t('panel.title'),
            className: 'pvl-panel',
            style: position,
            tabIndex: -1,
          }, panelContent(data, periodInfo, next, now, t)),
        )
        : null

      return h(Fragment, null,
        h('style', { key: 'style' }, CSS),
        h('span', { ref: rootRef, className: 'pvl-root', 'data-pvl-root': '' }, trigger),
        panel,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'peak-valley-ledger: locale dictionaries')
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'peak-valley-ledger',
          order: 2,
          locale: NS,
        }, PeakValleyPill))
      },
    }
  },
})
