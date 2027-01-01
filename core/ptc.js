import { hasOutput } from './recovery.js'

// A pre-step hook cannot interrupt run_code. Use only committed results
// and suggest how to schedule the next batch, never run it here.
// Preserve each factory cue's UTF-8 width, including the English first cue.
export function batchHint(language, level) {
  if (language === 'zh') {
    const finding = level === 1 ? '说说刚查到什么，对下一步有何影响' : '说说查到什么新线索'
    return '（过程提醒）' + finding + '。同条用工具继续。慢查逐项等结果，别预排。' +
      '每项查本批耗时，满四十五秒返回结果和首个未做项。快操作合批，完成则答复。'
  }
  const task = level === 1 ? 'your current task' : 'your task'
  return '(process reminder) In English, name ' + task + ' and one finding. ' +
    'If needed, use tools here. Await items one by one. At 45s return results and the first open item.'
}

// A sequence of dispatches is not an item count. In particular the host
// may report success for several queries on one item or for a retry.
// These replace only a due, full-width, level-one follow-up.
export const batchResult = Object.freeze({
  zh: '（过程提醒）说说刚核实的对象和新发现，讲清实际影响。总数和余量只报工具汇总，没给就讲查到哪。还需工具就同条调用，从首个未做项逐项续查，别从头重跑。完成则答复。',
  en: '(process reminder) In English, name the last item checked and what you found. Cite only tool-reported totals. Resume with tools at the first pending item. Done? Answer.',
})

// Use the same widths as the default first/second cues. A series of
// operations may include retries and incomplete checks, even on success.
export function batchCheck(language, level) {
  if (language === 'zh') {
    const impact = level === 1 ? '交代实际影响。' : ''
    return '（过程提醒）点名正查的对象，报一项具体发现或阻碍。' + impact +
      '逐条核对原条件，缺证据就待核。总数、余量只报工具汇总，不心算。还需工具就同条调用，完成则答复。'
  }
  const item = level === 1 ? 'checked item' : 'item'
  return '(process reminder) In English, name the ' + item + ' and one fact. Keep open checks pending. ' +
    'Use only tool totals. Call tools in this reply if needed. Otherwise finish.'
}

// Keep the pacing note independent of requests for progress. The unit
// is a whole item, which can itself require several concurrent calls.
export const paceHint = Object.freeze({
  zh: '逐项查，勿预排，同项可并行。满45秒返回断点',
  en: 'Await each item. At 45s, return results and the first open item.',
})

export const PTC_YIELD_MS = 45_000
const SAMPLE_MIN_MS = 5_000
const SERIES_MIN_MS = 30_000
const MIN_GROUP = 3
const MAX_PENDING = 16
// Bound any serial sample even when the model keeps submitting work.
const MAX_SAMPLE_IDS = 32
const administrative = new Set([
  'todo_write', 'compress', 'subagent',
  'wait_agent', 'list_agents', 'interrupt_agent', 'send_message',
  'team_task_create', 'team_task_update', 'team_task_list', 'team_task_get',
])
const excluded = new Set([...administrative, 'write', 'edit', 'apply_patch'])

// A visible update and its tools share a single assistant message. A
// successful return after that update is work even with zero silent steps.
// Keep only this step's call identities. No arguments, outputs or timers.
export class ReturnedWork {
  #turn
  #step
  #calls = new Map()
  ready = false

  constructor(turn, event) {
    const data = event.data
    this.#turn = turn
    this.#step = data.step
    for (const block of data.message.content) {
      if (block?.type !== 'tool-call' || typeof block.id !== 'string' || !block.id ||
          typeof block.name !== 'string' || !block.name || administrative.has(block.name)) continue
      this.#calls.set(block.id, { name: block.name, started: false, useful: block.name !== 'run_code' })
      if (this.#calls.size === 32) break
    }
  }

  static from(turn, event) {
    const data = event?.data
    if (event?.type !== 'assistant/message' || event.surfaceOp !== 'append' ||
        !Number.isSafeInteger(turn) || data?.turn !== turn || !Number.isSafeInteger(data.step) ||
        data.interrupted || data.message?.source?.kind !== 'model' || !Array.isArray(data.message.content)) return
    const work = new ReturnedWork(turn, event)
    if (work.#calls.size) return work
  }

  observe({ type, data, surfaceOp }) {
    if (type === 'step/start' || type === 'assistant/message' || type === 'assistant/attempt' ||
        type === 'user/message' || type === 'turn/end' || type === 'compaction/start' || type === 'subagent/catalog') {
      this.ready = false
      this.#calls.clear()
      return
    }
    if (!this.#calls.size || !data) return
    if (type === 'tool/ptc-dispatch') {
      const call = this.#calls.get(data.rootCallId)
      if (call?.started && call.name === 'run_code' && typeof data.subCallId === 'string' && data.subCallId &&
          (data.turn === undefined || data.turn === this.#turn) && (data.step === undefined || data.step === this.#step) &&
          typeof data.name === 'string' && data.name &&
          !administrative.has(data.name) && !data.error && data.isError === false) call.useful = true
      return
    }
    if (data.turn !== this.#turn || data.step !== this.#step) return
    if (type === 'tool/call') {
      const call = this.#calls.get(data.callId)
      if (call && call.name === data.name) call.started = true
    } else if (type === 'tool/result' && surfaceOp === 'append') {
      const m = data.message
      const call = this.#calls.get(m?.toolCallId)
      if (!call) return
      this.#calls.delete(m.toolCallId)
      if (call.started && call.useful && !data.error && m.isError === false &&
          Array.isArray(m.content) && m.content.some(hasOutput)) {
        this.ready = true
        this.#calls.clear()
      }
    }
  }
}

// Track only IDs and durations in one run. Count time with exactly one
// pending operation, so a parallel fan-out or one slow build among quick
// reads does not become a suggestion to serialize the next batch.
export class PtcBatch {
  #turn
  #run
  #step
  #hintAfter
  #previous
  pace = null
  slow = false
  grouped = false
  overrun = false
  longSeries = false
  sample = false
  openingStep = 0

  constructor(turn) {
    this.#turn = turn
  }

  // One split suggestion per turn. Only the very next verified sample
  // can adapt the existing pause. Never carry it across later requests.
  suggested() {
    this.#hintAfter = this.#step
    this.#clear()
  }

  #clear() {
    this.#run = this.#previous = undefined
    this.pace = null
    this.slow = this.grouped = this.overrun = this.longSeries = this.sample = false
    this.openingStep = 0
  }

  // One small test and a group of the same slow operations, or two
  // increasingly slow groups. Keep only one adjacent sample.
  // Never sum parallel wall times or infer that a particular item passed.
  #preview(r) {
    const prev = r.previous
    const single = r.count === 1
    this.#previous = { step: r.step, name: r.name, single, work: r.work }
    if (prev?.name !== r.name) return
    const combined = prev.work + r.work
    if (prev.single !== single && combined >= SERIES_MIN_MS) this.pace = 'sample'
    // Two groups may already be well paced. Only flag a growing batch
    // when the increase is at least one slow operation and the pair
    // has already consumed a full interval without a further report.
    else if (!prev.single && !single && combined >= PTC_YIELD_MS &&
        r.work - prev.work >= SAMPLE_MIN_MS) this.pace = 'growing'
  }

  observe({ type, data, time, surfaceOp }, committed) {
    // Only a matched, committed pacing note can arm the adjacent run.
    // Do not reuse that pair to infer another preview.
    if (committed === 'pace' && this.#previous) {
      const { step, name } = this.#previous
      this.#clear()
      this.#previous = { step, name, paced: true }
      return
    }
    if (type === 'step/start' || type === 'assistant/message') {
      const previous = this.#previous
      this.#clear()
      const adjacent = previous && data?.turn === this.#turn && data.step === previous.step + 1
      if (type === 'step/start') {
        if (adjacent) this.#previous = previous
        return
      }
      const m = data?.message
      if (surfaceOp !== 'append' || data?.interrupted || !Number.isSafeInteger(this.#turn) ||
          data?.turn !== this.#turn || !Number.isSafeInteger(data.step) ||
          m?.source?.kind !== 'model' || !Array.isArray(m.content)) return
      const calls = m.content.filter(b => b?.type === 'tool-call')
      const root = calls[0]
      if (calls.length !== 1 || root.name !== 'run_code' || typeof root.id !== 'string' || !root.id) return
      this.#run = { id: root.id, step: data.step, work: 0, longest: 0, count: 0, late: 0, overlap: 0,
        previous: adjacent && !previous.paced ? previous : undefined,
        watched: adjacent && previous.paced ? previous.name : undefined }
      return
    }
    if (type === 'user/message' || type === 'assistant/attempt' ||
        type === 'compaction/start' || type === 'subagent/catalog' || type === 'turn/end') return this.#clear()
    const r = this.#run
    if (!r) return
    if (type === 'tool/call') {
      if (r.pending || data?.name !== 'run_code' || data.callId !== r.id ||
          data.turn !== this.#turn || data.step !== r.step || !Number.isSafeInteger(time)) return this.#clear()
      r.pending = new Map()
      r.at = time
      return
    }
    if (type !== 'tool/ptc-dispatch-start' && type !== 'tool/ptc-dispatch' && type !== 'tool/result') return
    if (!r.pending || !Number.isSafeInteger(time) || time < r.at || !data) return this.#clear()
    if (type === 'tool/result') {
      this.#run = undefined
      // At least a third of this time must be outside the longest
      // item. Splitting the surrounding quick reads cannot shorten it.
      if (surfaceOp !== 'append' || data.turn !== this.#turn || data.step !== r.step ||
          data.message?.toolCallId !== r.id || data.error || data.message.isError !== false || r.pending.size) return
      if (!r.checklist && this.#hintAfter !== undefined && r.step === this.#hintAfter + 1) {
        this.sample = r.count > 0 && r.work < PTC_YIELD_MS
      }
      const group = r.count >= MIN_GROUP && r.work > 0 && 3 * r.longest <= 2 * r.work
      const uniform = this.#hintAfter === undefined && !r.ineligible
      const sample = uniform && !r.skewed && r.work < PTC_YIELD_MS && (r.count === 1 || group)
      // A leading checklist is ignored only for the timing sample above.
      // Leave the established progress and grouping rules untouched.
      if (!sample && (!group || r.checklist)) return
      if (!Array.isArray(data.message.content) || !data.message.content.some(hasOutput)) return
      if (sample) this.#preview(r)
      if (!group || r.checklist) return
      // A later follow-up may still need an evidence check after the one
      // split suggestion has been spent. Never suggest a second split.
      this.grouped = true
      this.overrun = !!r.watched && r.late > 0
      // No earlier pacing note is needed to observe a long series. Two
      // later slow starts and two full intervals exclude a single straggler.
      // This only refines a due cue. It cannot identify a model's queue.
      this.longSeries = uniform && r.late >= 2 && r.work >= 2 * PTC_YIELD_MS
      if (this.#hintAfter !== undefined) return
      this.#step = r.step
      // Keep the existing opening threshold. Use it for wording too.
      this.slow = r.work >= PTC_YIELD_MS
      if ((r.step === 1 || r.step === 2) && this.slow) this.openingStep = r.step
      return
    }
    const { name, subCallId: id } = data
    if ((data.turn !== undefined && data.turn !== this.#turn) || (data.step !== undefined && data.step !== r.step) ||
        data.rootCallId !== r.id || typeof id !== 'string' || !id ||
        typeof name !== 'string' || !name || (excluded.has(name) && name !== 'todo_write')) return this.#clear()
    if (r.pending.size === 1) r.pending.values().next().value.ms += time - r.at
    // Keep the 1 ms preview tolerance. The separate long-series test can
    // tolerate small publication jitter, capped across the whole run at
    // 0.1% of its minimum duration. Overlap never counts as exclusive work.
    if (r.pending.size > 1) {
      r.overlap += time - r.at
      if (time - r.at > 1) r.skewed = true
      if (r.overlap > 2 * PTC_YIELD_MS / 1000) r.ineligible = true
    }
    // Unlike the short preview, the follow-up can span the full batch.
    // Ignore at most 2 ms of host event skew. Never sum parallel calls.
    if (r.watched && (r.watched !== name || (r.pending.size > 1 && time - r.at > 2))) r.watched = undefined
    r.at = time
    if (type === 'tool/ptc-dispatch-start') {
      if (r.pending.has(id) || r.pending.size >= MAX_PENDING) return this.#clear()
      if (name === 'todo_write') {
        if (r.checklist || r.count || r.pending.size) return this.#clear()
        r.checklist = true
        r.inChecklist = true
      } else if (r.inChecklist) return this.#clear()
      // Only a fresh dispatch after enough *completed* work counts.
      // A final slow operation simply returning past 45s does not.
      r.pending.set(id, { name, ms: 0, late: r.work >= PTC_YIELD_MS })
    } else {
      const op = r.pending.get(id)
      if (!op || op.name !== name || data.error || data.isError !== false) return this.#clear()
      r.pending.delete(id)
      // Keep checking the same homogeneous sample past the preview
      // threshold. Never use that extension to offer another pace note.
      const checklist = name === 'todo_write'
      if (!r.ineligible && this.#hintAfter === undefined) {
        if (name.length > 128 || id.length > 256 || r.seen?.size >= MAX_SAMPLE_IDS || r.seen?.has(id) ||
            (!checklist && (op.ms < SAMPLE_MIN_MS || (r.count && name !== r.name)))) r.ineligible = true
        else {
          r.seen ??= new Set()
          r.seen.add(id)
          if (!checklist) r.name = name
        }
      }
      if (checklist) {
        r.inChecklist = false
        return
      }
      if (op.late && op.ms >= SAMPLE_MIN_MS) r.late++
      r.count++
      r.work += op.ms
      r.longest = Math.max(r.longest, op.ms)
    }
  }
}
