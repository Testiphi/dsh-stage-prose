import { foldReceipt, protectedReceipt, receiptStats } from './receipts.js'
import { ReportRecovery } from './recovery.js'

// Count only this turn's dynamic text. Message envelopes, summaries, static
// prompts and other contributors are outside this bound.
const MAX_BYTES = 2048
const MAX_MESSAGES = 64
const SLOTS = 8
const utf8 = new TextEncoder()
const shortHints = {
  zh: '先说在做什么、做到哪了',
  en: 'Sum up the task and progress made.',
}
const signals = { zh: '先报当前进展', en: 'Give an update now' }
// When slow tools return, keep any further tool call in the update.
// The two widths match those of the regular reminders.
const returnHints = { zh: '若需工具，同条先报进展', en: 'Pair your update with a tool call.' }
const returnSignals = { zh: '调工具前先报', en: 'Report, use tools.' }
// After an ignored opener, keep the next early requests direct. Their
// unspent text can pay for a later explanation, never another message.
const followUps = {
  zh: [
    '先说你正查什么，查到了哪一步，没定论也能报线索。',
    '先交代现在查到哪一步、还差什么。别只列下一步。',
    '先说清正在解决的问题和新进展，再用工具继续。',
  ],
  en: [
    'Briefly explain the task and what you found or ruled out so far. Then continue.',
    'Say what you have checked and what is still uncertain. Then continue.',
    'Report the problem and progress so far before using tools again.',
  ],
}
const contextHints = {
  zh: {
    plan: '先说在解决什么、刚才查出了什么，别只报计划。',
    progress: '先告诉用户在做什么、进展到哪了，再继续。',
    finding: '先说在查什么、读到的线索有什么用，再继续。',
    change: '先说要解决什么、改了哪里，验证另说。',
    result: '先说核对了什么、得到什么结果，再继续。',
  },
  en: {
    plan: 'Explain the problem and the latest check, not just plans.',
    progress: 'Explain what you are working on and how far you got.',
    finding: 'Say what you checked and why the finding matters.',
    change: 'Explain the problem and the change. Verify separately.',
    result: 'Report what you checked and what the result means.',
  },
}
// Without saved bytes, a forward-only reply can still get task context
// in place of the next generic or reading cue at its existing width.
const planHints = { zh: '先说对象和发现，再继续', en: 'State the item and what you found.' }
const planSignals = { zh: '说问题和进展', en: 'Report work so far' }
const CONTEXT_GAP_MS = 90_000
// Match both existing widths. Ask for the local observation even when the
// model is still partway through a larger review.
const readingHints = { zh: '先报一项新发现，不累加', en: 'Report one new, local observation.' }
const readingSignals = { zh: '先报单项发现', en: 'Report a new fact.' }
const shortForms = {
  regular: { hints: shortHints, signals },
  reading: { hints: readingHints, signals: readingSignals },
  plan: { hints: planHints, signals: planSignals },
  return: { hints: returnHints, signals: returnSignals },
  // Same widths as returnHints (33 zh, 34 en), including the narrow fallback.
  series: { hints: { zh: '同条报发现，满45s就交回', en: 'Report and yield at 45s per batch.' }, signals: returnSignals },
  observation: { hints: { zh: '同条报具体对象和新发现', en: 'Name the item and report the fact.' }, signals: returnSignals },
  item: { hints: { zh: '续查同条说进展，别累加', en: 'Use tools? Give facts, skip sums.' }, signals: returnSignals },
  overrun: { hints: { zh: '同条报发现，逐项等结果', en: 'More work? Report and await each.' }, signals: returnSignals },
}
// An earlier retry can fall on a step that would otherwise have no cue.
// Keep even that case within the 42 bytes saved on the first stock pause.
const earlyRetries = { zh: '先说任务进展和线索，再继续。', en: 'Report one new fact, if any. Continue.' }
// Custom reminders also carry the longer inline boundary.
const MIN_HINT_BYTES = Math.min(...Object.values(signals).map(text => utf8.encode(text).length))

// A tool receipt is the first line of [Compressed ...] followed by optional
// block fingerprints. The visible ACP marker uses the same line, minus '['.
function receipt(block, tool) {
  if (block?.type !== 'text' || typeof block.text !== 'string') return
  let line = block.text.trimStart()
  if (tool) {
    if (!line.startsWith('[Compressed ')) return
    const end = line.indexOf('\n')
    if (end >= 0) line = line.slice(0, end)
    line = line.trimEnd()
    if (!line.endsWith(']') && !line.includes('] folded at ')) return
    line = '📦 [ACP] ' + line.slice(1).replace(/\]$/u, '')
  } else line = line.trimEnd()
  if (line.length > 4096) return
  if (foldReceipt(line)) return receiptStats(line)
  if (tool) return protectedReceipt(line)
}

// DSH reports uncached reads, cache hits and cache writes separately. A
// cache hit alone is not a reduction in the model's input.
function inputSize(usage) {
  if (!usage) return
  const parts = [usage.inputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0]
  if (parts.some(n => !Number.isSafeInteger(n) || n < 0)) return
  const size = parts[0] + parts[1] + parts[2]
  if (Number.isSafeInteger(size) && size > 0) return size
}

/** One turn, one session. No stored prompts, results or conversation history. */
export class ReminderBudget {
  slots = SLOTS
  bytes = 0
  live = 0
  issued = 0
  lastAt = null
  #turn
  #last
  #correctedSeries = false
  #committed = new Map()
  #latestProgress
  #checkpoint
  #compressCalls = new Set()
  #receipts = new Set()
  #previous
  #recovery = new ReportRecovery()
  #retry = 'idle'
  #earlySeq
  #reclaimed = 0
  #returned = 0
  #optional = 0
  #pace = 'unused'
  #refreshBase = 0
  #groupAfter = Infinity
  #saved = 0
  #spent = 0
  #explainedAt = null
  #folded = false

  constructor(turn) {
    this.#turn = turn
  }

  get full() {
    return this.live >= MAX_MESSAGES || this.bytes + MIN_HINT_BYTES > MAX_BYTES
  }

  get pacing() {
    return this.#pace === 'active'
  }

  // Splitting a batch can bring the short-cue transition forward. If a
  // note was sent early, keep watching for one new sample after its
  // removal, never past the original eight regular opportunities.
  get trackPace() {
    return this.#pace !== 'unused' && this.#optional < 2 && this.issued < SLOTS
  }

  get missedRepeatedly() {
    return this.#recovery.misses >= 2
  }

  // A retry is shorter only after a committed, unanswered progress cue.
  // The original instruction is the ceiling, not a virtual byte charge.
  reserveFollowUp(instruction, language, time) {
    const misses = this.#recovery.misses
    if (!misses) return
    const text = followUps[language][misses - 1]
    const saved = utf8.encode(instruction).length - utf8.encode(text).length
    if (saved <= 0 || !this.reserve(text, time, true)) return
    this.#last.saved = saved
    return text
  }

  // Keep half of the savings for later in a long turn. Release that half
  // linearly with the occupied message slots. No ACP credit or new calls.
  #explain(language, focus, time, short, planOnly) {
    if (!planOnly && (!this.missedRepeatedly || (!this.#folded && this.#explainedAt !== null &&
        time - this.#explainedAt < CONTEXT_GAP_MS))) return
    const text = contextHints[language][focus?.kind ?? (planOnly ? 'plan' : 'progress')]
    if (!text) return
    const extra = utf8.encode(text).length - utf8.encode(short).length
    // A plan-only reply is a chance to restore context at the next due
    // reminder. It can use the retained savings, but never exceed them.
    // A scheduling note occupies real space, but it is not an elapsed
    // progress opportunity. Do not unlock longer recovery wording early.
    const used = this.live - Number(this.pacing)
    const held = planOnly ? 0 : Math.ceil(this.#saved * (MAX_MESSAGES - used - 1) / (2 * MAX_MESSAGES))
    if (extra <= 0 || extra > this.#saved - this.#spent - held || !this.reserve(text, time, true)) return
    this.#spent += extra
    this.#last.focus = focus?.kind
    this.#last.context = true
    return text
  }

  // Use an explicit instruction even when only the narrowest cue fits.
  shortHint(language, kind = 'regular', timeOnly = false) {
    const form = shortForms[kind]
    const hint = form.hints[language]
    const slots = timeOnly ? 0 : this.slots
    const refresh = this.issued < SLOTS || slots === SLOTS ||
      (!slots && (this.issued - this.#refreshBase) % SLOTS === 0)
    if (refresh && this.bytes + utf8.encode(hint).length <= MAX_BYTES) return hint
    return form.signals[language]
  }

  reported() {
    this.#folded = false
    this.#retry = 'idle'
    this.#earlySeq = undefined
    this.#recovery.clear()
  }

  hasHandoff(time, incoming) {
    return this.#recovery.hasHandoff(time, incoming)
  }

  canAdvance(time, timed, language) {
    // Leave a regular slot for subsequent work. On the first miss, only
    // bring forward an upgrade paid for by a replacement since the cue.
    if (this.#last || this.slots < 2 || this.#reclaimed < MIN_HINT_BYTES) return false
    const cost = utf8.encode(earlyRetries[language]).length
    const upgrade = timed && this.#retry === 'ready' && this.bytes + cost <= MAX_BYTES && this.#returned >= cost
    return this.#recovery.canAdvance(time, upgrade)
  }

  // A locally handled pause has no message or refundable bytes. Instead,
  // a later grouping cue must wait for the preceding paid cue to leave
  // the actual surface. Never issue credit for an unsent instruction.
  closeLocally() {
    if (this.#latestProgress) this.#latestProgress.closed = true
  }

  // Require a verified removal and a new regular cue between bursts.
  get canGroup() {
    return this.#optional < 2 && this.issued >= this.#groupAfter
  }

  // At most once between visible reports, spend only *returned* bytes
  // on the difference. Never trade a scheduled short cue for a failed retry.
  reserveHint(language, retryText, time, messages, readingStage = false, advance = false, context = false) {
    const focus = this.#recovery.choose(language, time, messages)
    // Wording only, with the same refresh cadence and cost. A checkpoint
    // clears findings. A handoff or miss keeps its own request and priority.
    const reading = readingStage && !focus && this.#recovery.hasFinding(time, messages)
    // A previous ordinary cue says nothing about batch pacing. Only a
    // committed correction counts, even if its node later leaves the surface.
    if (context === 'series' && this.#correctedSeries) context = 'observation'
    const kind = reading && context !== 'plan' ? 'reading' : context || 'regular'
    const short = focus?.text ?? this.shortHint(language, kind)
    if (advance) retryText = focus?.text ?? earlyRetries[language]
    if (this.#retry === 'ready' && this.slots && this.#reclaimed) {
      const extra = utf8.encode(retryText).length - utf8.encode(short).length
      if (extra > 0 && extra <= this.#reclaimed && this.reserve(retryText, time, true)) {
        this.#last.early = advance
        this.#reclaimed -= extra
        this.#retry = 'spent'
        return retryText
      }
    }
    if (context && !advance) {
      const longer = this.#explain(language, focus, time, short, context === 'plan')
      if (longer) return longer
    }
    // The accelerated retry and its immediate focused follow-up split one
    // regular slot. Both messages count against the live limits. Only pair
    // with our still-present committed retry, and pay from returned bytes.
    const paired = advance && focus && this.#committed.has(this.#earlySeq) &&
      utf8.encode(short).length <= this.#reclaimed
    if (!this.reserve(short, time, true, paired ? 'paired' : undefined)) return
    if (paired) this.#reclaimed -= this.#last.bytes
    this.#last.short = true
    this.#last.focus = focus?.kind
    if (kind === 'series' && !focus && short === shortForms.series.hints[language]) this.#last.series = true
    this.#last.scoped = short === readingSignals[language]
    return short
  }

  // The extra opportunity follows the time-only clock, even when there
  // are regular slots left. Charge the message and its actual bytes, but
  // neither take nor later refund a slot for a silent step that never ran.
  reserveDeadline(language, time, plan) {
    const hint = this.shortHint(language, plan ? 'plan' : 'return', true)
    if (!this.reserve(hint, time, true, 'deadline')) return
    this.#last.short = true
    return hint
  }

  reserve(instruction, time, progress = false, kind) {
    if (this.full || instruction.length > MAX_BYTES) return false
    const bytes = utf8.encode(instruction).length
    if (this.bytes + bytes > MAX_BYTES) return false
    // A single cue after an opening plan uses one of the two optional
    // messages. Never spend a regular slot or move the recovery clock.
    if (kind === 'opening' && (this.issued || this.#optional)) return false
    // Pacing borrows from the same two optional messages as grouping.
    // At most one may be live. Only a confirmed native removal frees it.
    if (kind === 'group' && !this.canGroup) return false
    if (kind === 'pace' && (progress || this.pacing || this.#optional >= 2 || !this.slots || this.issued >= SLOTS)) return false
    if ((kind === 'pace' || kind === 'group') && (this.live >= MAX_MESSAGES / 2 ||
        this.bytes + bytes > MAX_BYTES / 2)) return false
    this.bytes += bytes
    this.live++
    this.#last = { bytes, progress, kind }
    if (progress) this.#latestProgress = undefined
    if (kind === 'group' || kind === 'opening' || kind === 'pace') {
      // Count live text and envelopes without moving any progress clock,
      // refresh boundary or ordinary slot.
      this.#optional++
      if (kind === 'pace') this.#pace = 'active'
      if (kind === 'group') this.#groupAfter = this.issued + 1
      return true
    }
    this.issued++
    if (this.slots && kind !== 'paired' && kind !== 'deadline') this.slots--
    this.lastAt = time
    this.#returned = 0
    if (this.#retry !== 'spent') this.#retry = 'idle'
    return true
  }

  // Only our own freshly generated ID may become a refundable session seq.
  bind(messageId) {
    if (this.#last) this.#last.id = messageId
  }

  diagnostics() {
    const mode = this.full ? 'exhausted' : this.slots ? 'regular' : 'time-only'
    return 'budget=' + mode + ' live=' + this.live + ' bytes=' + this.bytes +
      ' retired=' + (this.issued + this.#optional - this.live) + ' acp=' + this.#receipts.size +
      (this.#last?.focus ? ' focus=' + this.#last.focus : '') +
      (this.#last?.scoped ? ' scope=reading' : '') +
      (this.#last?.saved ? ' wording=retry' : this.#last?.context ? ' wording=context' : '')
  }

  // ACP can confirm a fold but cannot identify DSH nodes. Reopen normal
  // scheduling only. Never deduct text or messages on the strength of ACP.
  #accept(fold) {
    if (!fold || this.#receipts.has(fold.ranges) || this.#receipts.size >= MAX_MESSAGES) return
    this.#receipts.add(fold.ranges)
    this.#folded = true
    this.#recovery.forgetResults()
    this.slots = SLOTS
  }

  #toolReceipt(block, event) {
    const fold = receipt(block, true)
    if (!fold?.protectedRange) return this.#accept(fold)
    // Partial exclusions can report savings without a usable reduction.
    // Only the immediately following, comparable model input can confirm it.
    const { data, seq, type, surfaceOp } = event
    const previous = this.#previous
    if (!previous || seq <= previous.seq || (data.step !== undefined && data.step !== previous.step) ||
        this.#receipts.has(fold.ranges)) return
    const ptc = type === 'tool/ptc-dispatch'
    if (!ptc && (data.turn !== this.#turn || surfaceOp !== 'append' || data.message.isError !== false)) return
    const id = ptc ? data.rootCallId : data.message.toolCallId
    if (previous.roots?.get(id) !== (ptc ? 'run_code' : 'compress')) return
    // Do not attribute one usage delta to multiple ambiguous exclusions.
    previous.protectedFold = previous.protectedFold === undefined ? { ...fold, seq } : null
  }

  #assistant(data, seq) {
    this.#compressCalls.clear()
    const previous = this.#previous
    this.#previous = undefined
    const message = data.message
    const source = message?.source
    const size = inputSize(data.usage)
    if (!size || data.interrupted || source?.kind !== 'model' || !source.provider || !source.model ||
        !Number.isSafeInteger(data.step)) return
    const { provider, model } = source
    const current = this.#previous = { provider, model, step: data.step, size, seq }
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type !== 'tool-call' || typeof block.id !== 'string' || !block.id ||
            (block.name !== 'run_code' && block.name !== 'compress')) continue
        current.roots ??= new Map()
        current.roots.set(block.id, block.name)
        if (current.roots.size >= 32) break
      }
    }
    if (!previous || previous.provider !== provider || previous.model !== model ||
        previous.step + 1 !== data.step) return
    // Some routes report post-fold usage on the receipt itself, others on
    // the very next request. Require a net drop of at least a quarter of
    // the reported savings to allow for new tool output and estimation.
    const drop = previous.size - size
    if (previous.fold && drop >= previous.fold.saved / 4) this.#accept(previous.fold)
    const pending = previous.protectedFold
    if (pending && seq > pending.seq && drop >= pending.saved / 4) this.#accept(pending)
    if (!Array.isArray(message.content)) return
    let fold, tool = false
    for (const block of message.content) {
      if (block?.type === 'tool-call') tool = true
      if (block?.type !== 'text' || typeof block.text !== 'string' || !block.text.trim()) continue
      fold = receipt(block, false)
      if (!fold) return
    }
    if (!tool || !fold) return
    if (drop >= fold.saved / 4) this.#accept(fold)
    else current.fold = fold
  }

  /** Observe only committed DSH events, including when the last slot is spent. */
  observe(event, session, time = Date.now()) {
    const { type, data, seq } = event
    if (!data || !Number.isSafeInteger(this.#turn) || !Number.isSafeInteger(seq) || seq < 0 ||
        (data.turn !== undefined && data.turn !== this.#turn)) return
    if (type === 'user/message') {
      const source = data.source
      if (source?.kind === 'stage-prose-nudge' && event.surfaceOp === 'append' &&
          data.id && data.id === this.#last?.id) {
        const entry = { bytes: this.#last.bytes, kind: this.#last.kind, closed: false }
        this.#committed.set(seq, entry)
        if (entry.kind === 'pace') {
          // No progress request: keep pending misses and paired retries intact.
          this.#last = undefined
          return entry.kind
        }
        if (this.#last.progress) {
          this.#latestProgress = entry
          if (this.#last.series) this.#correctedSeries = true
          this.#saved += this.#last.saved ?? 0
          if (!this.#last.short) this.#explainedAt = time
          this.#folded = false
        }
        this.#earlySeq = this.#last.early ? seq : undefined
        this.#recovery.committed(this.#last, seq)
        // A contextual rewrite still occupies a compact opportunity.
        // Keep the same retry eligibility if a later checkpoint pays for it.
        // Do not expand the next regular cue just because an additional
        // same-step deadline went unanswered.
        if (entry.kind !== 'deadline' && (this.#last.short || this.#last.context) &&
            this.#retry !== 'spent') this.#retry = 'waiting'
        this.#last = undefined
      } else if (source?.kind === 'subagent-settled' && event.surfaceOp === 'append') {
        this.#recovery.notice(source, time)
      } else if (source?.kind === 'user') {
        this.#previous = undefined
        this.reported()
      } else if (source?.kind === 'compact-checkpoint' && source.compactionId &&
          event.surfaceOp?.op === 'replace' && Array.isArray(event.sourceEventSeqs)) {
        // Replacement ranges are positions on a surface, not numeric seq
        // intervals. Only explicit citations can refer to our own messages.
        const removed = event.sourceEventSeqs.filter(n => this.#committed.has(n))
        this.#checkpoint = { id: source.compactionId, seq, removed }
        this.#previous = undefined
        this.#recovery.forgetResults()
      }
    } else if (type === 'compaction/start' || type === 'turn/end') {
      this.#previous = undefined
    } else if (type === 'compaction/end') {
      const checkpoint = this.#checkpoint
      this.#checkpoint = undefined
      if (!checkpoint || data.error !== undefined || data.turn !== this.#turn ||
          data.compactionId !== checkpoint.id || seq <= checkpoint.seq || !checkpoint.removed.length) return
      const nodes = session?.surface?.nodes
      if (!Array.isArray(nodes) || !nodes.includes(checkpoint.seq)) return
      const capped = this.live === MAX_MESSAGES
      for (const n of checkpoint.removed) {
        if (!this.#committed.has(n) || nodes.includes(n)) continue
        const { bytes, kind, closed } = this.#committed.get(n)
        this.bytes -= bytes
        this.#committed.delete(n)
        this.live--
        if (kind === 'pace') {
          this.#pace = 'retired'
          // After exhausting the surface, measure refresh spacing from
          // this checkpoint. An odd count can otherwise align every long
          // refresh with a focused miss. Never change issued or slots.
          if (capped) this.#refreshBase = this.issued
          continue
        }
        if (this.#recovery.retired(n) && this.#retry === 'waiting') this.#retry = 'idle'
        // A prefix replacement can remove a funding cue while retaining
        // the longer reminder. Discard all unused room conservatively.
        this.#saved = this.#spent = 0
        if (kind === 'group' || kind === 'opening') continue
        if (kind === 'pause' || closed) this.#groupAfter = this.issued
        this.#returned += bytes
        this.#reclaimed = Math.min(MAX_BYTES, this.#reclaimed + bytes)
        if (kind !== 'paired' && kind !== 'deadline') this.slots = Math.min(SLOTS, this.slots + 1)
      }
    } else if (type === 'assistant/message' && event.surfaceOp === 'append' && data.turn === this.#turn) {
      this.#recovery.assistant(data)
      this.#assistant(data, seq)
    } else if (type === 'subagent/catalog' && typeof data.childId === 'string' && data.childId) {
      this.#recovery.catalog()
    } else if (type === 'tool/ptc-dispatch') {
      this.#recovery.dispatch(data)
      if (data.name === 'compress' && data.isError === false && !data.error) {
        this.#toolReceipt(data.content?.[0], event)
      }
    } else if (type === 'tool/call') {
      if (data.name === 'compress' && data.callId && this.#compressCalls.size < SLOTS) this.#compressCalls.add(data.callId)
    } else if (type === 'tool/result') {
      const message = data.message
      const compress = this.#compressCalls.delete(message?.toolCallId)
      if (message && data.turn === this.#turn && event.surfaceOp === 'append') {
        this.#recovery.result(data, time)
      }
      if (!message || data.error || message.isError) return
      if (compress) {
        this.#toolReceipt(message.content?.[0], event)
      } else if (this.#retry === 'waiting' && data.turn === this.#turn && event.surfaceOp === 'append' &&
          message.toolCallId && Array.isArray(message.content) && message.content.length) {
        // PTC subcalls are log-only. Use the committed model-facing result,
        // without retaining its payload or inferring what it established.
        this.#retry = 'ready'
      }
    }
  }
}
