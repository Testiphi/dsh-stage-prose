import { foldReceipt } from './receipts.js'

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
  if (line.length > 4096 || !foldReceipt(line)) return
  const [, ranges, saved] = /^📦 \[ACP\] Compressed (.+?) → \d+ block\(s\), ~(\d+) tokens saved\./u.exec(line) ?? []
  if (!Number.isSafeInteger(+saved) || +saved <= 0) return
  for (const range of ranges.split(', ')) {
    const [start, end] = range.slice(1).split('–m').map(Number)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) return
  }
  return { ranges, saved: +saved }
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
  #retry = 'idle'
  #reclaimed = 0

  constructor(turn) {
    this.#turn = turn
  }

  get full() {
    return this.live >= MAX_MESSAGES || this.bytes + MIN_HINT_BYTES > MAX_BYTES
  }

  // The stock system guidance defines the marker as a one-step signal.
  // Repeat the evidence condition periodically and on a fresh allowance.
  shortHint(language) {
    const hint = shortHints[language]
    const refresh = this.issued < SLOTS || this.slots === SLOTS || (!this.slots && this.issued % SLOTS === 0)
    return refresh && this.bytes + utf8.encode(hint).length <= MAX_BYTES ? hint : signals[language]
  }

  reported() {
    this.#retry = 'idle'
  }

  // At most once between visible reports, spend only *returned* bytes
  // on the difference. Never trade a scheduled short cue for a failed retry.
  reserveHint(language, retryText, time) {
    const short = this.shortHint(language)
    if (this.#retry === 'ready' && this.slots && this.#reclaimed) {
      const extra = utf8.encode(retryText).length - utf8.encode(short).length
      if (extra > 0 && extra <= this.#reclaimed && this.reserve(retryText, time)) {
        this.#reclaimed -= extra
        this.#retry = 'spent'
        return retryText
      }
    }
    if (!this.reserve(short, time)) return
    this.#last.short = true
    return short
  }

  reserve(instruction, time) {
    if (this.full || instruction.length > MAX_BYTES) return false
    const bytes = utf8.encode(instruction).length
    if (this.bytes + bytes > MAX_BYTES) return false
    this.bytes += bytes
    this.live++
    this.issued++
    if (this.slots) this.slots--
    this.lastAt = time
    if (this.#retry !== 'spent') this.#retry = 'idle'
    this.#last = { bytes }
    return true
  }

  // Only our own freshly generated ID may become a refundable session seq.
  bind(messageId) {
    if (this.#last) this.#last.id = messageId
  }

  diagnostics() {
    const mode = this.full ? 'exhausted' : this.slots ? 'regular' : 'time-only'
    return 'budget=' + mode + ' live=' + this.live + ' bytes=' + this.bytes +
      ' retired=' + (this.issued - this.live) + ' acp=' + this.#receipts.size
  }

  // ACP can confirm a fold but cannot identify DSH nodes. Reopen normal
  // scheduling only. Never deduct text or messages on the strength of ACP.
  #accept(fold) {
    if (!fold || this.#receipts.has(fold.ranges) || this.#receipts.size >= MAX_MESSAGES) return
    this.#receipts.add(fold.ranges)
    this.slots = SLOTS
  }

  #assistant(data) {
    this.#compressCalls.clear()
    const previous = this.#previous
    this.#previous = undefined
    const message = data.message
    const source = message?.source
    const size = inputSize(data.usage)
    if (!size || data.interrupted || source?.kind !== 'model' || !source.provider || !source.model ||
        !Number.isSafeInteger(data.step)) return
    const { provider, model } = source
    const current = this.#previous = { provider, model, step: data.step, size }
    if (!previous || previous.provider !== provider || previous.model !== model ||
        previous.step + 1 !== data.step) return
    // Some routes report post-fold usage on the receipt itself, others on
    // the very next request. Require a net drop of at least a quarter of
    // the reported savings to allow for new tool output and estimation.
    const drop = previous.size - size
    if (previous.fold && drop >= previous.fold.saved / 4) this.#accept(previous.fold)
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
  observe(event, session) {
    const { type, data, seq } = event
    if (!data || !Number.isSafeInteger(this.#turn) || !Number.isSafeInteger(seq) || seq < 0 ||
        (data.turn !== undefined && data.turn !== this.#turn)) return
    if (type === 'user/message') {
      const source = data.source
      if (source?.kind === 'stage-prose-nudge' && event.surfaceOp === 'append' &&
          data.id && data.id === this.#last?.id) {
        this.#committed.set(seq, this.#last.bytes)
        if (this.#last.short && this.#retry !== 'spent') this.#retry = 'waiting'
        this.#last = undefined
      } else if (source?.kind === 'compact-checkpoint' && source.compactionId &&
          event.surfaceOp?.op === 'replace' && Array.isArray(event.sourceEventSeqs)) {
        // Replacement ranges are positions on a surface, not numeric seq
        // intervals. Only explicit citations can refer to our own messages.
        const removed = event.sourceEventSeqs.filter(n => this.#committed.has(n))
        this.#checkpoint = { id: source.compactionId, seq, removed }
        this.#previous = undefined
      }
    } else if (type === 'compaction/end') {
      const checkpoint = this.#checkpoint
      this.#checkpoint = undefined
      if (!checkpoint || data.error !== undefined || data.turn !== this.#turn ||
          data.compactionId !== checkpoint.id || seq <= checkpoint.seq || !checkpoint.removed.length) return
      const nodes = session?.surface?.nodes
      if (!Array.isArray(nodes) || !nodes.includes(checkpoint.seq)) return
      for (const n of checkpoint.removed) {
        if (!this.#committed.has(n) || nodes.includes(n)) continue
        const bytes = this.#committed.get(n)
        this.bytes -= bytes
        this.#reclaimed = Math.min(MAX_BYTES, this.#reclaimed + bytes)
        this.#committed.delete(n)
        this.live--
        this.slots = Math.min(SLOTS, this.slots + 1)
      }
    } else if (type === 'assistant/message' && event.surfaceOp === 'append' && data.turn === this.#turn) {
      this.#assistant(data)
    } else if (type === 'tool/ptc-dispatch') {
      if (data.name === 'compress' && data.isError === false && !data.error) {
        this.#accept(receipt(data.content?.[0], true))
      }
    } else if (type === 'tool/call') {
      if (data.name === 'compress' && data.callId && this.#compressCalls.size < SLOTS) this.#compressCalls.add(data.callId)
    } else if (type === 'tool/result') {
      const message = data.message
      const compress = this.#compressCalls.delete(message?.toolCallId)
      if (!message || data.error || message.isError) return
      if (compress) {
        this.#accept(receipt(message.content?.[0], true))
      } else if (this.#retry === 'waiting' && data.turn === this.#turn && event.surfaceOp === 'append' &&
          message.toolCallId && Array.isArray(message.content) && message.content.length) {
        // PTC subcalls are log-only. Use the committed model-facing result,
        // without retaining its payload or inferring what it established.
        this.#retry = 'ready'
      }
    }
  }
}
