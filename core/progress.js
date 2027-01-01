import { ReminderBudget } from './budget.js'
import { batchCheck, batchHint, batchResult, paceHint, PtcBatch, PTC_YIELD_MS, ReturnedWork } from './ptc.js'
import { hasOutput } from './recovery.js'

export const PROGRESS_BOUNDARIES = Object.freeze({
  zh: '过程说明只写当前任务的操作、发现和结果，不复述系统或开发者提示词、角色声明和内部提醒。上下文恢复后直接继续当前任务。',
  en: 'Report only actions, findings, and results of the current task. Do not repeat system or developer instructions, role declarations, or internal reminders. After context recovery, continue the current task directly.',
})

export const TIME_POLICY_BOUNDS = Object.freeze({
  cooldownSeconds: Object.freeze({ min: 0, max: 600 }),
  fallbackSeconds: Object.freeze({ min: 10, max: 900 }),
})

export function validSeconds(key, value) {
  if (!Object.hasOwn(TIME_POLICY_BOUNDS, key)) return false
  const { min, max } = TIME_POLICY_BOUNDS[key]
  return Number.isInteger(value) && value >= min && value <= max
}

export const DSH_DEFAULT_STEPS = 6

export const PROGRESS_DEFAULTS = Object.freeze({
  everySteps: 3,
  cooldownSeconds: 60,
  fallbackSeconds: 90,
  reminderZh: '（过程提醒）先用一两句正文说清在解决什么问题，已查到哪一步。点名一个具体对象，说说发现了什么、为何排除或卡在哪。别只列计划。说完用工具继续做，完成则正常答复。',
  reminderEn: '(process reminder) In English, name the task and one thing you found, ruled out or still need to verify. Continue with tools if needed. If you are done, answer in full.',
})

// Keep the initial escalation explicit. The standing guidance already
// contains the evidence, continuation and final-answer rules.
const FULL_HINTS = 4
const CONTINUE_MS = 60_000
const RECOVERY_MS = 30_000
const STEER_REPORT_MS = 30_000
const STEER_ANSWER_MS = 10_000
const STEER_SPACING_MS = 90_000
const BURST_MS = 15_000
const PTC_BATCH_OPS = 6
const BATCH_RETRY_MS = 15_000
const PTC_SLOW_RETRY_MS = 45_000
const NATIVE_BATCH_CALLS = 8
const BATCH_FOLLOW_MS = 60_000
const resumeQuietly = {
  zh: '本次提醒已结束。同类合并，新发现主动报。',
  en: 'Group similar work. Share new findings.',
}
// A long loop may be just ahead, after a short sample. Reuse the existing
// one-off pause, at its exact cost, instead of asking for silence here.
const resumeBatch = {
  zh: '慢查逐项等待，满四十五秒返回首个未做项。',
  en: 'Await each item. At 45s save next item.',
}
// These replace existing stock cues byte for byte. A worker returning is
// evidence of a handoff, never of the parent running the same checks.
const handoffUpdate = {
  zh: '（过程提醒）若还需工具，有新发现就先说一句正文。交接时说清谁做了什么。子任务自测注明来源。自己复验先用工具，等结果返回再报。没有新事实就继续。完成则正常答复。',
  en: "(process reminder) In English, explain what changed in the task. Credit other agents. Report your own checks only after results. No news? Use tools. Done? Answer fully.",
}
const resumeHandoff = {
  zh: '本次提醒已结束。自测注明来源。',
  en: 'Group updates. Name who ran the test.',
}
const groupWork = {
  zh: '不必逐项报进展',
  en: 'No play-by-play.',
}
const groupReads = {
  zh: '同类批次合并报',
  en: 'Combine updates.',
}
const groupHandoff = {
  zh: '合并注明来源',
  en: 'Group. Cite source.',
}

// DSH may refresh context or flag a repeated tool on the same step.
// Those notices are not handoffs. Always yield to human instructions,
// failures, cancellations and unrecognized messages.
function handoffContext(messages) {
  let handoff = false
  for (const message of messages ?? []) {
    const source = message?.source
    if (!source) return
    if (source.kind === 'repeat-tool-reminder' && source.form === 'notice') continue
    if (source.form === 'snapshot' && (source.kind === 'runtime-context' || source.kind === 'time-context')) continue
    if (source.kind === 'skill-catalog' && source.form === 'catalog') continue
    if (source.kind !== 'subagent-settled' || source.form !== 'notice' || source.stopReason !== 'completed') return
    handoff = true
  }
  return handoff
}

function quietInstruction(first, language, messages, repeatedReads) {
  const handoff = handoffContext(messages)
  if (handoff === undefined) return
  if (first) return (handoff ? resumeHandoff : resumeQuietly)[language]
  if (handoff) return groupHandoff[language]
  return (repeatedReads ? groupReads : groupWork)[language]
}

// Only the wording changes. Both variants have the same UTF-8 length.
function readingInstruction(language, repeatedReads) {
  if (language === 'zh') {
    const detail = repeatedReads ? '同类批次合并报，说清对当前任务有何影响。' : '点名具体对象，说明这条线索对任务的影响。'
    return '（过程提醒）先说在查什么，读到了什么条件或现象。' + detail + '不推算总数，不推断测试结果。说完用工具继续，完成则正常答复。'
  }
  const detail = repeatedReads ? 'Group updates. Explain the useful change here.' :
    'Name one item and explain why it matters here.'
  return '(process reminder) In English, say what you are checking. ' + detail + ' Avoid invented totals. Continue with tools or finish normally.'
}

const READ_TOOLS = new Set(['read', 'grep', 'glob', 'ls', 'list', 'search'])

// Classify a pair of completed, consecutive single reads. This changes
// wording only, never scheduling. Retain no paths, prose or tool results.
class ReadStreak {
  #step
  #call
  #count = 0
  #skip = false

  interrupt() {
    this.#count = 0
    this.#call = undefined
    this.#skip = true // leave the direct response to a new instruction alone
  }

  observe({ type, data, surfaceOp }, state) {
    if (type === 'user/message') {
      if (data?.source?.kind === 'compact-checkpoint' && surfaceOp?.op === 'replace') return
      if (handoffContext([data]) !== false) this.interrupt()
    } else if (type === 'assistant/message') {
      if (this.#call || data?.step !== this.#step + 1) this.#count = 0
      this.#call = undefined
      const message = data?.message
      if (!this.#skip && !state.quiet && !state.nudged && Number.isSafeInteger(state.turn) && data?.turn === state.turn &&
          surfaceOp === 'append' && Number.isSafeInteger(data?.step) && !data.interrupted &&
          message?.source?.kind === 'model' && Array.isArray(message.content)) {
        const calls = message.content.filter(b => b?.type === 'tool-call')
        if (calls.length === 1 && calls[0].name === 'read' && typeof calls[0].id === 'string') {
          this.#step = data.step
          this.#call = calls[0].id
        }
      }
      this.#skip = false
      if (!this.#call) this.#count = 0
    } else if (type === 'tool/result' && this.#call) {
      const message = data?.message
      const success = surfaceOp === 'append' && data?.turn === state.turn && data?.step === this.#step &&
        message?.toolCallId === this.#call && !data.error && message.isError === false &&
        Array.isArray(message.content) && message.content.some(hasOutput)
      this.#call = undefined
      this.#count = success ? Math.min(2, this.#count + 1) : 0
    }
  }

  get repeated() {
    return !this.#call && this.#count === 2
  }
}

// Count each main-agent step at most once, only after a matching result
// is committed. Keep no user wording, tool arguments or result content.
class SteeringWork {
  steps = 0
  #calls = new Set()
  #turn
  #step

  constructor(turn, resumed, afterReturn = false) {
    this.#turn = turn
    this.resumed = resumed
    this.afterReturn = afterReturn
  }

  observe({ type, data, surfaceOp }) {
    if (type === 'assistant/message' || type === 'user/message') this.#calls.clear()
    if (surfaceOp !== 'append' || !data?.message || data.turn !== this.#turn || !Number.isSafeInteger(data.step)) return
    const { message } = data
    if (type === 'assistant/message') {
      if (data.interrupted || message.source?.kind !== 'model' || !Array.isArray(message.content)) return
      this.#step = data.step
      for (const block of message.content) {
        if (block?.type !== 'tool-call' || !block.id || !block.name ||
            ['todo_write', 'compress', 'subagent'].includes(block.name)) continue
        this.#calls.add(block.id)
        if (this.#calls.size >= 32) break
      }
    } else if (type === 'tool/result' && data.step === this.#step && this.#calls.delete(message.toolCallId) &&
        !data.error && message.isError === false && Array.isArray(message.content) && message.content.some(hasOutput)) {
      this.steps++
      this.#calls.clear()
    }
  }
}

// After a report the cooldown can span several step thresholds. If the
// first strong request goes unanswered, ask once for an explicit public
// sentence instead of repeating that same request. Keep its byte cost.
const followUpRetryZh = '（过程提醒）先用一句正文把任务和这次发现连起来。说清查到什么或卡在哪里，接着再用工具。完成则正常答复。'

const escalated = {
  zh: {
    2: '（过程提醒）下一次调用工具前先发正文。点名在查什么对象，讲清一项具体发现、排除理由或还缺的验证。只说有依据的进展，再继续原任务。完成则正常答复。',
    3: '（过程提醒）若还需工具，先说清楚当前任务目标和已有的线索、进展或阻碍。别只预告下一步。完成则正常答复。',
  },
  en: {
    2: '(process reminder) If continuing, tell the user in English about the task and one confirmed result, lead or obstacle. Then continue with tools. Finish normally.',
    3: '(process reminder) If continuing, give an English update on the problem, what you checked and what changed. Avoid plans alone. Finish normally if done.',
  },
}

/** Interface language for the nudge: Chinese when the latest user text is Chinese. */
export function detectLanguage(text) {
  if (typeof text !== 'string' || text.trim() === '') return 'zh'
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  return cjk > 0 ? 'zh' : 'en'
}

/**
 * @typedef {object} ProgressOptions
 * @property {boolean} [enabled]
 * @property {number} [everySteps]
 * @property {number} [cooldownSeconds]
 * @property {number} [fallbackSeconds]
 * @property {string} [reminderZh]
 * @property {string} [reminderEn]
 */

/**
 * One instance per host. Use distinct IDs for concurrent execution streams.
 * @param {ProgressOptions} [defaults]
 * @param {{tiered?: boolean, now?: () => number, stockGuidance?: () => boolean}} [policy]
 */
export function createProgressMiddleware(defaults = {}, { tiered = false, now = Date.now, stockGuidance } = {}) {
  // A request to resume starts a fresh evidence interval. It must not
  // recreate the turn budget or turn pre-resume work into a new finding.
  function clearActivity(state) {
    state.returned = undefined
    state.steering = null
    state.silent = 0
    state.nativeCalls = 0
    state.ptc = 0
    state.firstNudgeAt = null
    state.readOnly = null
    state.discovery = null
    state.lastAtStep = 0
    state.level = 0
    state.strong = 0
  }
  function reset(state, reported = false, visibleAt, turn) {
    if (!reported) {
      state.turn = turn
      state.quiet = false
      state.lastAdvance = null
      state.localPause = false
      state.planOnly = false
      state.localPauseAt = null
      state.pauseHint = 'idle'
      state.budget = new ReminderBudget(turn)
      state.readStreak = new ReadStreak()
      state.batch = tiered ? new PtcBatch(turn) : undefined
      state.nudged = state.unsolicited = false
      state.pairAt = null
    } else state.budget.reported()
    clearActivity(state)
    state.answer = state.advanced = false
    // Tool arguments may stream for a while after the user sees the text.
    // Missing or inconsistent timestamps fall back to the commit time.
    const committed = now()
    state.since = reported && Number.isSafeInteger(visibleAt) && visibleAt >= state.since && visibleAt <= committed
      ? visibleAt : committed
    state.cooldownAt = reported ? state.since : null
  }
  function resting(budget, time) {
    return budget.full || (!budget.slots && time - budget.lastAt < CONTINUE_MS)
  }

  // Only bring a pending request forward. A recently completed answer
  // without tools is a weaker reason to wait than a live stage update.
  function canAdvanceSteering(state, time, everySteps) {
    if (!state.steering || state.steering.steps < everySteps || state.advanced) return false
    if (state.lastAdvance !== null && time - state.lastAdvance < STEER_SPACING_MS) return false
    if (state.cooldownAt !== null &&
        time - state.cooldownAt < (state.answer ? STEER_ANSWER_MS : STEER_REPORT_MS)) return false
    // When all ordinary slots are gone, keep a full minute since the last
    // cue. In particular, a new user message never creates a new slot.
    const floor = state.budget.slots ? STEER_REPORT_MS : CONTINUE_MS
    return state.budget.lastAt === null || time - state.budget.lastAt >= floor
  }

  /**
   * @type {Map<string, {
   *   silent: number, ptc: number, nativeCalls: number, lastAtStep: number, level: number, strong: number,
   *   language: 'zh' | 'en', firstNudgeAt: number | null,
   *   readOnly: boolean | null, discovery: boolean | null,
   *   turn?: number, budget: ReminderBudget, since: number, cooldownAt: number | null,
   *   quiet: boolean, answer: boolean, advanced: boolean, lastAdvance: number | null,
   *   planOnly: boolean, localPause: boolean, localPauseAt: number | null,
   *   steering: SteeringWork | null, readStreak: ReadStreak, batch?: PtcBatch, returned?: ReturnedWork,
   *   nudged: boolean, unsolicited: boolean, pairAt: number | null,
   *   pauseHint: 'idle' | 'armed' | 'ready' | 'spent'
   * }>}
   */
  const sessions = new Map()

  /** @param {string} id */
  function stateOf(id) {
    if (typeof id !== 'string' || !id.trim()) return
    if (!sessions.has(id)) {
      const state = { language: 'zh' }
      reset(state)
      sessions.set(id, state)
    }
    return sessions.get(id)
  }

  return {
    /** Whether another reminder would require retiring older messages. */
    budgetExhausted(id) {
      return tiered && !!sessions.get(id)?.budget.full
    },

    /** Skip disk and registry work while muted or waiting for a time-only cue. */
    skipStep(id) {
      const state = sessions.get(id)
      return tiered && !!state && (state.quiet || resting(state.budget, now()))
    },

    bindReminder(id, messageId) {
      sessions.get(id)?.budget.bind(messageId)
    },

    budgetDiagnostics(id) {
      return sessions.get(id)?.budget.diagnostics()
    },

    observeBudget(id, event, session) {
      const state = sessions.get(id)
      const committed = state?.budget.observe(event, session, now())
      state?.steering?.observe(event)
      state?.returned?.observe(event)
      if (state?.batch) {
        if (state.budget.issued >= FULL_HINTS && !state.budget.trackPace) state.batch = undefined
        else state.batch.observe(event, committed)
      }
      if (tiered && state) state.readStreak.observe(event, state)
    },

    /** Start a user task, keeping the language across turns. */
    startTurn(id, turn) {
      const state = stateOf(id)
      if (state) reset(state, false, undefined, turn)
    },

    /**
     * @param {string} id
     * @param {string} text Human-authored text only.
     * @param {'silence' | 'resume' | 'work'} [intent] Classified by the host adapter.
     */
    userMessage(id, text, intent) {
      const state = stateOf(id)
      if (!state) return
      state.unsolicited = false
      state.pairAt = null
      if (typeof text === 'string' && text.trim()) state.language = detectLanguage(text)
      if (!tiered) return
      state.readStreak.interrupt()
      state.returned = undefined
      state.planOnly = false
      // A new instruction supersedes an unsent pause from the preceding task.
      if (state.pauseHint === 'armed' || state.pauseHint === 'ready') state.localPause = true
      if (intent === 'silence') {
        state.quiet = true
        state.steering = null
        return
      }
      if (state.quiet) {
        if (intent !== 'resume') return
        state.quiet = false
        clearActivity(state)
        state.since = now()
        state.nudged = false
        if (state.pauseHint !== 'spent') state.pauseHint = 'idle'
        state.steering = new SteeringWork(state.turn, true)
      } else if ((intent === 'work' || intent === 'resume') && !state.advanced &&
          (state.silent > 0 || state.cooldownAt !== null || !state.budget.slots)) {
        // A burst shares a single opportunity. Later messages neither add
        // another one nor move the first qualifying step into the future.
        const afterReturn = state.level > 0 && state.lastAtStep === 0 && state.silent === 1
        state.steering ??= new SteeringWork(state.turn, false, afterReturn)
      }
    },

    /**
     * Call exactly once per committed model response, regardless of tool count.
     * @param {string} id
     * @param {{ hasVisibleText: boolean, tools?: string[], visibleAt?: number, interrupted?: boolean, planOnly?: boolean }} step
     * @param {object} [event] Committed assistant event from DSH, used only for same-step tools.
     */
    endStep(id, { hasVisibleText, tools = [], visibleAt, interrupted, planOnly = false }, event) {
      if (typeof hasVisibleText !== 'boolean') return
      if (!Array.isArray(tools)) tools = []
      const state = stateOf(id)
      if (!state) return
      // Two consecutive unsolicited, tool-bearing replies. Keep only the
      // first visible time of the pair, never compare or retain prose.
      // A checklist-only response can be the last bookkeeping before the
      // final answer. Do not add a grouping instruction on its strength.
      // One plan followed by a finding is still only one substantive report.
      const unsolicited = tiered && hasVisibleText && !planOnly && !state.nudged && !interrupted &&
        tools.some(name => name && name !== 'todo_write')
      state.pairAt = unsolicited && state.unsolicited ? state.cooldownAt : null
      state.unsolicited = unsolicited
      state.nudged = false
      if (hasVisibleText) {
        // A final answer or a question without tools needs no follow-up.
        if (state.pauseHint === 'armed') state.pauseHint = tools.length && !interrupted ? 'ready' : 'idle'
        reset(state, true, visibleAt)
        if (tiered && !state.quiet && tools.length && !interrupted) state.returned = ReturnedWork.from(state.turn, event)
        // A plan starts the usual clock. Avoid hushing its first finding.
        state.planOnly = planOnly && !interrupted && tools.length > 0
        if (state.planOnly) state.localPause = true
        state.answer = !interrupted && !tools.length
      } else {
        state.returned = undefined
        state.silent++
        // The first useful reply may arrive between two scheduled cues.
        if (state.pauseHint === 'armed' && state.budget.missedRepeatedly) state.localPause = true
        if (state.pauseHint === 'ready') state.pauseHint = 'idle'
      }
      if (!tiered) return
      // Discovery describes the latest batch. Read-only describes the whole
      // interval since the last update, even if a check was followed by reads.
      state.discovery = null
      // PTC declares run_code first. Its actual operations settle below.
      for (const name of tools) {
        if (name !== 'run_code') state.readOnly = state.readOnly !== false && READ_TOOLS.has(name)
      }
    },

    // Count activity only for a possible post-cooldown update. A call says
    // nothing about its outcome. PTC dispatches are accounted for separately.
    toolCall(id, name) {
      const state = sessions.get(id)
      if (!tiered || !state || state.cooldownAt === null || state.lastAtStep) return
      if (typeof name !== 'string' || !name.trim() || name === 'run_code') return
      if (state.nativeCalls < NATIVE_BATCH_CALLS) state.nativeCalls++
    },

    // Use tool categories only. A successful dispatch does not imply a
    // passing test. Never retain paths, arguments or tool output.
    ptcResult(id, { name, discovery = false } = {}) {
      const state = sessions.get(id)
      if (!tiered || !state) return
      state.readOnly = state.readOnly !== false && READ_TOOLS.has(name)
      state.discovery = state.discovery !== false && discovery
      if (state.ptc < PTC_BATCH_OPS) state.ptc++
    },

    /**
     * Consume a reminder only when the host is ready to inject it.
     * @param {string} id
     * @param {ProgressOptions} [overrides] Settings for this request only.
     * @param {() => boolean} [available] Check host coordination only when a reminder is due.
     * @param {object[]} [messages] Incoming host notices for this step only.
     */
    beforeStep(id, overrides = {}, available, messages) {
      const state = sessions.get(id)
      if (!state || !(overrides.enabled ?? defaults.enabled ?? true)) return null
      const time = now()
      const { budget } = state
      if (tiered && (state.quiet || resting(budget, time))) return null
      const { everySteps, reminderZh, reminderEn, cooldownSeconds, fallbackSeconds } = { ...PROGRESS_DEFAULTS, ...defaults, ...overrides }
      if (!Number.isSafeInteger(everySteps) || everySteps < 1) return null
      const cooldownMs = (validSeconds('cooldownSeconds', cooldownSeconds) ? cooldownSeconds : PROGRESS_DEFAULTS.cooldownSeconds) * 1000
      const fallbackMs = (validSeconds('fallbackSeconds', fallbackSeconds) ? fallbackSeconds : PROGRESS_DEFAULTS.fallbackSeconds) * 1000
      const { language } = state
      let text = language === 'en' ? reminderEn : reminderZh
      if (typeof text !== 'string' || !text.trim()) return null
      const stock = language === 'zh' ? PROGRESS_DEFAULTS.reminderZh : PROGRESS_DEFAULTS.reminderEn
      const builtIn = text === stock
      const eligible = tiered && builtIn && everySteps >= 3 && everySteps <= DSH_DEFAULT_STEPS
      const timed = tiered && time - state.since >= fallbackMs
      // Keep the transition to short cues and its spacing independent of
      // whether the one-off pause needed an actual model-facing message.
      const late = tiered && builtIn && budget.issued + Number(state.localPauseAt !== null) >= FULL_HINTS
      const cooling = tiered && state.cooldownAt !== null && time - state.cooldownAt < cooldownMs
      const limited = tiered && !budget.slots && (!late || !timed || time - budget.lastAt < fallbackMs)
      // A same-step deadline left the silent-step cursor at zero. If a new
      // instruction occupied the first request after a miss, the last real
      // report is still overdue. Require new work after the instruction
      // and keep both steering clocks. A burst never grants another slot.
      const afterReturn = state.steering?.afterReturn &&
        !cooling && !timed && budget.slots > 0 && fallbackMs <= PROGRESS_DEFAULTS.fallbackSeconds * 1000
      const advance = eligible && (cooling || limited || afterReturn) &&
        canAdvanceSteering(state, time, afterReturn ? 1 : everySteps) &&
        (!cooling || cooldownMs <= PROGRESS_DEFAULTS.cooldownSeconds * 1000) &&
        (!limited || fallbackMs <= PROGRESS_DEFAULTS.fallbackSeconds * 1000) &&
        handoffContext(messages) === false
      const follow = eligible && (state.ptc >= PTC_BATCH_OPS || state.nativeCalls >= NATIVE_BATCH_CALLS) &&
        state.cooldownAt !== null && cooldownMs > 0 && state.lastAtStep === 0 &&
        time - (state.level ? state.since : state.cooldownAt) >= BATCH_FOLLOW_MS
      // A first-step plan isn't a finding. At the first substantial return
      // (possibly after one quick setup step), let the user hear the result.
      // Use an optional message. Don't advance the ordinary retry clock.
      const afterPlan = state.planOnly && !budget.issued && !state.steering &&
        state.batch?.openingStep === state.silent + 1
      if (eligible && afterPlan && !timed && (!follow || !state.silent) &&
        cooldownSeconds === PROGRESS_DEFAULTS.cooldownSeconds && fallbackSeconds === PROGRESS_DEFAULTS.fallbackSeconds &&
        time - state.since >= PTC_YIELD_MS && handoffContext(messages) === false &&
        !budget.hasHandoff(time, false) && (!stockGuidance || stockGuidance())) {
        if (available && !available()) return null
        const instruction = language === 'en'
          ? 'In English, say what you checked and what you found.\n\n' + PROGRESS_BOUNDARIES.en
          : budget.shortHint(language, 'plan')
        if (!budget.reserve(instruction, time, false, 'opening')) return null
        state.nudged = true
        state.returned = undefined
        return { level: 1, trigger: 'opening', silent: state.silent, language, instruction }
      }
      // A genuine burst can need grouping. A first reply after repeated
      // misses need only start the local cooldown, just like a new steer.
      if (cooling && !advance) {
        if (!builtIn || !budget.slots || state.nudged) return null
        const first = state.pauseHint === 'ready'
        // A repeated slow sample can precede a much longer run, even when
        // the assistant is already narrating. Do not ask it to speak again,
        // arm a pause, or change the timing of its next progress cue.
        if (!first && state.batch?.pace && eligible && !timed && !budget.pacing &&
            (!late || budget.trackPace) && !state.steering && !state.level &&
            (state.silent === 1 || (!state.silent && state.batch.pace === 'sample')) &&
            cooldownSeconds === PROGRESS_DEFAULTS.cooldownSeconds &&
            fallbackSeconds === PROGRESS_DEFAULTS.fallbackSeconds &&
            handoffContext(messages) === false && !budget.hasHandoff(time, false) &&
            (!stockGuidance || stockGuidance())) {
          const instruction = paceHint[language]
          if (available && !available()) return null
          if (budget.reserve(instruction, time, false, 'pace')) {
            return { level: 0, trigger: 'pace', silent: state.silent, language, instruction }
          }
        }
        if (!first && (!budget.canGroup || state.pairAt === null || time < state.cooldownAt ||
            time - state.pairAt > BURST_MS || (stockGuidance && !stockGuidance()))) return null
        const pace = first && eligible && state.batch?.sample && !state.localPause && state.returned?.ready &&
          handoffContext(messages) === false && !budget.hasHandoff(time, false) && (!stockGuidance || stockGuidance())
        const instruction = pace ? resumeBatch[language] :
          quietInstruction(first, language, messages, eligible && state.readStreak.repeated)
        if (!instruction || (available && !available())) return null
        if (first && state.localPause && handoffContext(messages) === false &&
            !budget.hasHandoff(time, false) && (!stockGuidance || stockGuidance())) {
          state.localPauseAt = time
          state.pauseHint = 'spent'
          budget.closeLocally()
          return null
        }
        const trigger = first ? 'pause' : 'group'
        if (!budget.reserve(instruction, time, false, trigger)) return null
        state.pauseHint = 'spent'
        state.nudged = true
        return { level: 0, trigger, silent: 0, language, instruction }
      }
      // A report can precede a long tool call in the same step. Use the
      // ordinary deadline only on its first verified return. Never count
      // that step as silent or turn dispatches into extra model steps.
      const returned = timed && state.silent === 0 && state.returned?.ready &&
        handoffContext(messages) === false && !budget.hasHandoff(time, false)
      if (state.silent === state.lastAtStep && !returned) return null
      const bySteps = state.silent - state.lastAtStep >= everySteps
      // When normal slots run out, keep a time-only path for sustained
      // silence. A new fold never starts the clock or triggers a request.
      if (limited && !advance) return null
      if (state.advanced && time - state.lastAdvance < Math.min(BATCH_RETRY_MS, fallbackMs)) return null
      // Keep normal spacing, except for the overdue retry and the first
      // focused recovery. Never advance the first cue after a report.
      const lastHint = Math.max(budget.lastAt, state.localPauseAt ?? -Infinity)
      const waiting = late && cooldownMs > 0 && time - lastHint < Math.min(CONTINUE_MS, fallbackMs)
      const recover = waiting && eligible && state.cooldownAt !== null && state.lastAtStep > 0 &&
        (timed || bySteps) && state.silent - state.lastAtStep >= 2 && time - budget.lastAt >= RECOVERY_MS &&
        budget.canAdvance(time, timed, language)
      if (waiting && !recover && !advance) return null
      // A slow batch can include an entire edit and test cycle in one step.
      // Step and time deadlines take priority over early opportunities.
      const ptc = eligible && state.ptc > 0
      const batch = ptc && state.ptc >= PTC_BATCH_OPS
      const firstBatch = batch && state.cooldownAt === null && budget.issued === 0 &&
        state.silent >= (state.discovery ? 3 : 2)
      const retry = ptc && budget.issued === 1 && state.firstNudgeAt !== null &&
        time - state.firstNudgeAt >= (batch ? BATCH_RETRY_MS : PTC_SLOW_RETRY_MS)
      const continued = late && eligible && bySteps && time - budget.lastAt >= CONTINUE_MS
      if (!timed && !recover && !advance && ((state.strong >= 2 && !continued) || (!bySteps && !firstBatch && !retry && !follow))) return null
      // Fast reads can spend both strong prompts seconds apart right after
      // cooldown. Space the retry so later work can supply a new finding.
      // since is the last strong prompt here. An explicit time deadline wins.
      if (!timed && eligible && cooldownMs > 0 && state.cooldownAt !== null &&
        state.strong === 1 && time - state.since < BATCH_RETRY_MS) return null
      const level = Math.min(3, Math.max(state.level + 1, Math.floor(state.silent / everySteps), timed ? 2 : 1))
      // A user's own template may not define the short signal. Keep the
      // original self-contained cues and no time-only extension in that case.
      const resumed = eligible && state.steering?.resumed
      // One guidance snapshot per due request, including repeated reads.
      const factory = tiered && builtIn && (!stockGuidance || stockGuidance())
      // Use the short stock signal for a same-step return. The first
      // English reminder still carries its explicit language boundary.
      const firstEnglish = language === 'en' && budget.issued === 0
      const compact = (late || advance || resumed || (returned && !firstEnglish)) && factory
      if ((advance || recover || (tiered && !budget.slots)) && !compact) return null
      if (!compact && tiered && builtIn) {
        if (language === 'zh' && level === 3 && state.cooldownAt !== null && state.strong === 1) {
          text = followUpRetryZh
        } else if (level > 1) text = escalated[language][level]
        else if (state.readOnly) {
          const batches = factory && eligible && state.readStreak.repeated && handoffContext(messages) === false &&
            !budget.hasHandoff(time, false)
          text = readingInstruction(language, batches)
        } else if (!late && factory && budget.hasHandoff(time, handoffContext(messages))) {
          text = handoffUpdate[language]
        }
      }
      // The default tail is Chinese. Keep an English boundary on the first
      // English nudge, plus the inline boundary for custom or standalone text.
      const inline = !tiered || !builtIn || firstEnglish
      const suffix = inline ? '\n\n' + PROGRESS_BOUNDARIES[language] : ''
      let instruction = text + suffix
      if (!tiered) {
        state.silent = 0
      } else {
        if (available && !available()) return null
        // Reword only ordinary factory reminders. Never overwrite a
        // handoff, user template, resumed task, or accelerated retry.
        const ordinary = factory && !advance && !resumed && !recover &&
          handoffContext(messages) === false && !budget.hasHandoff(time, false)
        const missed = budget.missedRepeatedly
        if (compact && returned && eligible && late &&
            time - budget.lastAt >= Math.max(CONTINUE_MS, fallbackMs)) {
          instruction = budget.reserveDeadline(language, time, state.planOnly)
          if (!instruction) return null
        } else if (compact) {
          // On a sustained inspection, ask for a local finding at the next
          // regular opportunity. Never wait for the whole stage to finish.
          const readingStage = state.cooldownAt !== null && state.lastAtStep === 0 &&
            state.silent >= 2 && state.readOnly === true
          // After an update and a slow tool in the same step, attach
          // the cue to further tool use. A status question can itself
          // become the user's apparent task and end the turn.
          const item = returned && eligible && !late && !state.steering && state.batch?.grouped
          const result = item && (budget.pacing
            ? (state.batch.overrun ? 'overrun' : 'item')
            : state.batch.longSeries && 'series')
          const context = ordinary && (state.planOnly ? 'plan' : result || (returned ? 'return' : 'regular'))
          instruction = budget.reserveHint(language, escalated[language][3], time, messages, readingStage, recover, context)
          if (!instruction) return null
        } else {
          const followUp = ordinary && budget.reserveFollowUp(instruction, language, time)
          if (followUp) instruction = followUp
          else {
            // Only a generic full cue can suggest smaller batches. Leave
            // specialized, late, steering and retry instructions untouched.
            const adapt = ordinary && eligible && !state.steering && (!state.planOnly || afterPlan)
            const generic = adapt && (text === stock || text === escalated[language][2])
            const split = generic && state.batch?.slow && !budget.pacing
            if (split) instruction = batchHint(language, level) + suffix
            else if (generic && batch && budget.pacing) instruction = batchCheck(language, level) + suffix
            else if (adapt && follow && batch && level === 1 && text === stock && state.batch?.grouped) {
              instruction = batchResult[language] + suffix
            }
            if (!budget.reserve(instruction, time, builtIn)) return null
            if (split) state.batch.suggested()
          }
        }
        if (advance || (compact && resumed)) {
          state.advanced = true
          state.lastAdvance = time
        }
        // A prior handoff can change this cue's wording, not the decision
        // to hush its reply. Recheck active handoffs when cooldown starts.
        if (returned) {
          state.returned = undefined
          state.ptc = state.nativeCalls = 0
        }
        state.localPause = state.steering !== null || (builtIn && (missed || !!returned))
        state.planOnly = false
        state.steering = null
        // Only operations after an unanswered first request can qualify.
        if (builtIn && budget.issued === 1 && level === 1 && state.cooldownAt === null) {
          state.firstNudgeAt = time
          state.ptc = 0
        }
        if (state.pauseHint !== 'spent') state.pauseHint = builtIn ? 'armed' : 'idle'
        state.nudged = true
        state.level = level
        if (state.level === 3) state.strong++
        state.lastAtStep = state.silent
        // A level-1 reminder must not postpone the first time-based
        // deadline; level 2+ reminders open a new time window.
        if (state.level >= 2) state.since = time
      }
      const trigger = advance ? 'steer' : compact && resumed ? 'resume' :
        recover ? 'recovery' : timed ? 'time' : bySteps ? 'steps' : follow ? 'follow' :
        retry ? (batch ? 'batch' : 'slow') : 'ptc'
      const details = tiered ? { level: state.level, trigger, silent: state.silent } : {}
      return { ...details, language, instruction }
    },

    /** @param {string} id */
    dispose(id) {
      sessions.delete(id)
    },
  }
}
