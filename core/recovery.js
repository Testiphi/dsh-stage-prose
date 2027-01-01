// Only stock, committed cues can create a miss. Keep at most one batch of
// tool IDs plus timestamps for a fixed set of categories, never the payload.
const FRESH_MS = 90_000
const focus = {
  blocker:  { zh: '先报实际阻碍', en: 'Report a blocker.' },
  review:   { zh: '先报交付情况', en: 'Report handoffs.' },
  dispatch: { zh: '先报分工变化', en: 'Report new roles.' },
  change:   { zh: '先报具体改动', en: 'Report a change.' },
  finding:  { zh: '先报具体发现', en: 'Report a finding.' },
  result:   { zh: '先报新结果',   en: 'Report new facts.' },
}
const priority = Object.keys(focus)
const writes = new Set(['write', 'edit', 'apply_patch'])
const reads = new Set(['read', 'read_image', 'glob', 'grep', 'ls', 'list', 'search'])

function category(name) {
  if (name === 'subagent') return 'dispatch'
  if (writes.has(name)) return 'change'
  if (reads.has(name)) return 'finding'
  if (name === 'pwsh' || name === 'bash') return 'result'
}

function settlement(source) {
  if (source?.kind !== 'subagent-settled' || source.form !== 'notice') return
  if (source.stopReason === 'error') return 'blocker'
  if (source.stopReason === 'completed') return 'review'
}

export function hasOutput(block) {
  if (block?.type === 'image') return true
  if (block?.type !== 'text' || typeof block.text !== 'string') return false
  const text = block.text.trim()
  // Both DSH 0.3 release candidates use this fallback for an empty PTC root.
  return text.length > 0 && text !== '(run_code completed with no output)'
}

export class ReportRecovery {
  #misses = 0
  #confirmed = false
  #armed
  #previous
  #pending = new Map()
  #batch = new Map()
  #catalog = false
  #step

  get misses() {
    return this.#confirmed ? this.#misses : 0
  }

  clear() {
    this.#armed = undefined
    this.#misses = 0
    this.#confirmed = false
    this.#previous = undefined
    this.#pending.clear()
    this.#batch.clear()
    this.#catalog = false
  }

  forgetResults() {
    // Tool details can vanish in a fold. Keep only the short-lived team
    // status, which can still direct a check without carrying any content.
    for (const kind of ['change', 'finding', 'result']) this.#pending.delete(kind)
  }

  committed(hint, seq) {
    if (!hint.progress) return this.clear()
    this.#armed = seq
    this.#confirmed = false
    this.#previous = hint.focus
    // The early full hints already ask for results. Carry only fresh team
    // changes over to the first compact slot. A focused cue covers its batch.
    if (hint.focus) this.#pending.clear()
    else this.forgetResults()
  }

  // DSH may compact a newly admitted request before its model response.
  retired(seq) {
    if (this.#armed !== seq) return false
    this.#armed = undefined
    this.#previous = undefined
    return true
  }

  // Called on an appended model message. A visible reply immediately clears
  // this state in reported(), even if it also contains a tool call.
  assistant(data) {
    this.#batch.clear()
    this.#catalog = false
    this.#step = data.step
    const armed = this.#armed !== undefined
    this.#armed = undefined
    const { message } = data
    if (data.interrupted || message?.source?.kind !== 'model' || !Array.isArray(message.content)) return
    let continued = false
    for (const block of message.content) {
      if (block?.type !== 'tool-call' || typeof block.id !== 'string' || !block.id) continue
      continued = true
      const ptc = block.name === 'run_code'
      const kind = category(block.name)
      if (kind || ptc) this.#batch.set(block.id, { ptc, kind })
      if (this.#batch.size >= 32) break
    }
    if (armed && continued) {
      this.#misses = Math.min(3, this.#misses + 1)
      this.#confirmed = true
    }
  }

  catalog() {
    this.#catalog = true
  }

  dispatch(data) {
    const call = this.#batch.get(data.rootCallId)
    if (!call?.ptc || data.isError !== false || data.error) return
    const kind = category(data.name)
    if (kind && (!call.kind || priority.indexOf(kind) < priority.indexOf(call.kind))) call.kind = kind
  }

  // PTC sub-dispatches are log-only. Wait for the enclosing tool result to
  // enter the model's context. A recorded launch alone cannot prove delivery.
  result({ message, step, error }, time) {
    if (step !== undefined && step !== this.#step) return
    const call = this.#batch.get(message.toolCallId)
    this.#batch.delete(message.toolCallId)
    if (error || message.isError !== false || !call?.kind || !Array.isArray(message.content) ||
        !message.content.some(hasOutput)) return
    if (call.kind === 'dispatch' && !this.#catalog) return
    this.#pending.set(call.kind, time)
  }

  notice(source, time) {
    const kind = settlement(source)
    if (kind) this.#pending.set(kind, time)
  }

  #recent(kind, time) {
    const at = this.#pending.get(kind)
    return at !== undefined && time >= at && time - at <= FRESH_MS
  }

  // A matched launch can precede the first settlement by several steps.
  // Reuse its timestamp for wording only, without retaining worker data.
  hasHandoff(time, incoming) {
    return incoming !== undefined && !this.#recent('blocker', time) &&
      (incoming || this.#recent('review', time) || this.#recent('dispatch', time))
  }

  // Each committed cue clears ordinary results. Only work returned since
  // that cue can justify moving a retry forward. A notice alone cannot.
  canAdvance(time, upgrade) {
    if (!this.#confirmed || !(this.#misses === 2 || (upgrade && this.#misses === 1))) return false
    return this.#recent('finding', time) || this.#recent('change', time) || this.#recent('result', time)
  }

  // The ordinary read cue must not preempt a handoff or a missed request.
  // A matched, non-empty result can suggest a topic, never a conclusion.
  hasFinding(time, messages = []) {
    return !this.#misses && this.#recent('finding', time) &&
      !messages.some(m => settlement(m?.source)) &&
      !this.#recent('blocker', time) && !this.#recent('review', time) && !this.#recent('dispatch', time)
  }

  choose(language, time, messages = []) {
    if (this.#misses < 2) return
    // Incoming notices are committed after pre-step. Use them here without
    // carrying an uncommitted or blocked decision over to another step.
    const incoming = messages.map(m => settlement(m?.source))
    for (const kind of priority) {
      if (!incoming.includes(kind) && !this.#recent(kind, time)) continue
      // Alternate repeated work with the normal hint. Never suppress a new
      // settlement or launch merely because the previous one had the same type.
      if (kind === this.#previous && kind !== 'blocker' && kind !== 'review' && kind !== 'dispatch') continue
      return { kind, text: focus[kind][language] }
    }
  }
}
