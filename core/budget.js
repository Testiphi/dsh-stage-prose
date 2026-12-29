import { foldReceipt, protectedReceipt, receiptStats } from './receipts.js'
import { ReportRecovery } from './recovery.js'

// Count only this turn's dynamic text. Message envelopes, summaries, static
// prompts and other contributors are outside this bound.
const MAX_BYTES = 2048
const MAX_MESSAGES = 64
const SLOTS = 8
const utf8 = new TextEncoder()
const shortHints = {
  zh: '（过程提醒）只报新证据',
  en: '(process reminder) New facts only.',
}
const signals = { zh: '（过程提醒）', en: '(process reminder)' }
// Match both existing widths. Ask for the local observation even when the
// model is still partway through a larger review.
const readingHints = { zh: '先报一项新发现，不累加', en: 'Report one new, local observation.' }
const readingSignals = { zh: '先报单项发现', en: 'Report a new fact.' }
// An earlier retry can fall on a step that would otherwise have no cue.
// Keep even that case within the 42 bytes saved on the first stock pause.
const earlyRetries = { zh: '先报一句新发现，没有就继续。', en: 'Report one new fact, if any. Continue.' }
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
  #committed = new Map()
  #checkpoint
  #compressCalls = new Set()
  #receipts = new Set()
  #previous
  #recovery = new ReportRecovery()
  #retry = 'idle'
  #earlySeq
  #reclaimed = 0
  #returned = 0
  #groups = 0
  #groupAfter = Infinity

  constructor(turn) {
    this.#turn = turn
  }

  get full() {
    return this.live >= MAX_MESSAGES || this.bytes + MIN_HINT_BYTES > MAX_BYTES
  }

  // The stock system guidance defines the marker as a one-step signal.
  // Repeat the evidence condition periodically and on a fresh allowance.
  shortHint(language, reading = false) {
    const hint = (reading ? readingHints : shortHints)[language]
    const refresh = this.issued < SLOTS || this.slots === SLOTS || (!this.slots && this.issued % SLOTS === 0)
    if (refresh && this.bytes + utf8.encode(hint).length <= MAX_BYTES) return hint
    return (reading ? readingSignals : signals)[language]
  }

  reported() {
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

  // Split the original one-off pause. Only a verified removal of its first
  // part unlocks the other two. Require a new regular cue between bursts.
  get canGroup() {
    return this.#groups < 2 && this.issued >= this.#groupAfter
  }

  // At most once between visible reports, spend only *returned* bytes
  // on the difference. Never trade a scheduled short cue for a failed retry.
  reserveHint(language, retryText, time, messages, readingStage = false, advance = false) {
    const focus = this.#recovery.choose(language, time, messages)
    // Wording only, with the same refresh cadence and cost. A checkpoint
    // clears findings. A handoff or miss keeps its own request and priority.
    const reading = readingStage && !focus && this.#recovery.hasFinding(time, messages)
    const short = focus?.text ?? this.shortHint(language, reading)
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
    // The accelerated retry and its immediate focused follow-up split one
    // regular slot. Both messages count against the live limits. Only pair
    // with our still-present committed retry, and pay from returned bytes.
    const paired = advance && focus && this.#committed.has(this.#earlySeq) &&
      utf8.encode(short).length <= this.#reclaimed
    if (!this.reserve(short, time, true, paired ? 'paired' : undefined)) return
    if (paired) this.#reclaimed -= this.#last.bytes
    this.#last.short = true
    this.#last.focus = focus?.kind
    this.#last.scoped = short === readingSignals[language]
    return short
  }

  reserve(instruction, time, progress = false, kind) {
    if (this.full || instruction.length > MAX_BYTES) return false
    const bytes = utf8.encode(instruction).length
    if (this.bytes + bytes > MAX_BYTES) return false
    // Optional grouping must leave at least half of each live budget free
    // for regular requests, even if no further checkpoint is delivered.
    if (kind === 'group' && (!this.canGroup || this.live >= MAX_MESSAGES / 2 ||
        this.bytes + bytes > MAX_BYTES / 2)) return false
    this.bytes += bytes
    this.live++
    this.#last = { bytes, progress, kind }
    if (kind === 'group') {
      // Count live text and envelopes without moving any progress clock,
      // refresh boundary or ordinary slot.
      this.#groups++
      this.#groupAfter = this.issued + 1
      return true
    }
    this.issued++
    if (this.slots && kind !== 'paired') this.slots--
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
      ' retired=' + (this.issued + this.#groups - this.live) + ' acp=' + this.#receipts.size +
      (this.#last?.focus ? ' focus=' + this.#last.focus : '') +
      (this.#last?.scoped ? ' scope=reading' : '')
  }

  // ACP can confirm a fold but cannot identify DSH nodes. Reopen normal
  // scheduling only. Never deduct text or messages on the strength of ACP.
  #accept(fold) {
    if (!fold || this.#receipts.has(fold.ranges) || this.#receipts.size >= MAX_MESSAGES) return
    this.#receipts.add(fold.ranges)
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
        this.#committed.set(seq, { bytes: this.#last.bytes, kind: this.#last.kind })
        this.#earlySeq = this.#last.early ? seq : undefined
        this.#recovery.committed(this.#last, seq)
        if (this.#last.short && this.#retry !== 'spent') this.#retry = 'waiting'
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
      for (const n of checkpoint.removed) {
        if (!this.#committed.has(n) || nodes.includes(n)) continue
        const { bytes, kind } = this.#committed.get(n)
        if (this.#recovery.retired(n) && this.#retry === 'waiting') this.#retry = 'idle'
        this.bytes -= bytes
        this.#committed.delete(n)
        this.live--
        if (kind === 'group') continue
        if (kind === 'pause') this.#groupAfter = this.issued
        this.#returned += bytes
        this.#reclaimed = Math.min(MAX_BYTES, this.#reclaimed + bytes)
        if (kind !== 'paired') this.slots = Math.min(SLOTS, this.slots + 1)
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
