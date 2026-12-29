import { ReminderBudget } from './budget.js'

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
  reminderZh: '（过程提醒）若还要用工具且有新发现，必须先发一句正文。优先报实际检查结果。只有摘要就说一个具体例子，不推算总数或原因。紧接着用工具继续原任务。完成则正常答复。',
  reminderEn: '(process reminder) Use English for English requests. If continuing, give one verified detail in at most 18 words. Without one, use tools silently. Answer fully if done.',
})

// Keep the initial escalation explicit. The standing guidance already
// contains the evidence, continuation and final-answer rules.
const FULL_HINTS = 4
const CONTINUE_MS = 60_000
const RECOVERY_MS = 30_000
const BURST_MS = 15_000
const PTC_BATCH_OPS = 6
const BATCH_RETRY_MS = 15_000
const PTC_SLOW_RETRY_MS = 45_000
const NATIVE_BATCH_CALLS = 8
const BATCH_FOLLOW_MS = 60_000
const resumeQuietly = {
  zh: '本次提醒已结束。同类合并，新提醒照常报。',
  en: 'Group updates. Report new facts on cue.',
}
// These replace existing stock cues byte for byte. A worker returning is
// evidence of a handoff, never of the parent running the same checks.
const handoffUpdate = {
  zh: '（过程提醒）若还需工具，有新发现就先说一句正文。交接时说清谁做了什么。子任务自测注明来源。自己复验先用工具，等结果返回再报。没有新事实就继续。完成则正常答复。',
  en: "(process reminder) Give one new fact in English, up to 18 words. Credit other agents. Report your own checks only after results. No news? Use tools. Done? Answer fully.",
}
const resumeHandoff = {
  zh: '本次提醒已结束。自测注明来源。',
  en: 'Group updates. Name who ran the test.',
}
const groupWork = {
  zh: '不必逐项报进展',
  en: 'No play-by-play.',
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

function quietInstruction(first, language, messages) {
  const handoff = handoffContext(messages)
  if (handoff === undefined) return
  if (first) return (handoff ? resumeHandoff : resumeQuietly)[language]
  return (handoff ? groupHandoff : groupWork)[language]
}

const reading = {
  zh: '（过程提醒）有新发现先写一句正文。合并同类进展，只说刚读到的具体条件和现象。不推算总数，不推断测试结果。只有规则或计划就直接用工具。完成则正常答复。',
  en: '(process reminder) Use English for English requests. Give one specific behavior just observed in at most 18 words. No new fact? Use tools silently. Done? Answer fully.',
}

const READ_TOOLS = new Set(['read', 'grep', 'glob', 'ls', 'list', 'search'])

// After a report the cooldown can span several step thresholds. If the
// first strong request goes unanswered, ask once for an explicit public
// sentence instead of repeating that same request. Keep its byte cost.
const followUpRetryZh = '（过程提醒）本次用工具前，有新证据就先写一句正文，只说刚核实的一个新细节。没有就继续。完成则正常答复。'

const escalated = {
  zh: {
    2: '（过程提醒）若继续操作且有新事实，必须先发一句正文再调用工具。只报已查实的一处改动、结果或阻碍，保留关键条件。没依据就继续操作。完成则正常答复。',
    3: '（过程提醒）若还需工具，先报一项能核实的新结果或阻碍，没有就直接继续。不推测、不重复。完成则正常答复。',
  },
  en: {
    2: '(process reminder) Use English for English requests. If continuing, give one confirmed result in at most 18 words or use tools silently. If done, answer fully.',
    3: '(process reminder) Use English for English requests. Give one new verified outcome or blocker in at most 18 words before tools. None? Continue silently. If done, answer fully.',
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
  function reset(state, reported = false, visibleAt, turn) {
    if (!reported) {
      state.pauseHint = 'idle'
      state.budget = new ReminderBudget(turn)
      state.nudged = state.unsolicited = false
      state.pairAt = null
    } else state.budget.reported()
    state.silent = 0
    state.nativeCalls = 0
    state.ptc = 0
    state.firstNudgeAt = null
    state.readOnly = null
    state.discovery = null
    state.lastAtStep = 0
    state.level = 0
    state.strong = 0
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

  /**
   * @type {Map<string, {
   *   silent: number, ptc: number, nativeCalls: number, lastAtStep: number, level: number, strong: number,
   *   language: 'zh' | 'en', firstNudgeAt: number | null,
   *   readOnly: boolean | null, discovery: boolean | null,
   *   budget: ReminderBudget, since: number, cooldownAt: number | null,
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

    /** Skip disk and registry work during the time-only waiting period. */
    skipStep(id) {
      const state = sessions.get(id)
      return tiered && !!state && resting(state.budget, now())
    },

    bindReminder(id, messageId) {
      sessions.get(id)?.budget.bind(messageId)
    },

    budgetDiagnostics(id) {
      return sessions.get(id)?.budget.diagnostics()
    },

    observeBudget(id, event, session) {
      sessions.get(id)?.budget.observe(event, session, now())
    },

    /** Start a user task, keeping the language across turns. */
    startTurn(id, turn) {
      const state = stateOf(id)
      if (state) reset(state, false, undefined, turn)
    },

    /**
     * @param {string} id
     * @param {string} text Human-authored text only.
     */
    userMessage(id, text) {
      const state = stateOf(id)
      if (!state) return
      state.unsolicited = false
      state.pairAt = null
      if (typeof text === 'string' && text.trim()) state.language = detectLanguage(text)
    },

    /**
     * Call exactly once per committed model response, regardless of tool count.
     * @param {string} id
     * @param {{ hasVisibleText: boolean, tools?: string[], visibleAt?: number, interrupted?: boolean }} step
     */
    endStep(id, { hasVisibleText, tools = [], visibleAt, interrupted }) {
      if (typeof hasVisibleText !== 'boolean') return
      if (!Array.isArray(tools)) tools = []
      const state = stateOf(id)
      if (!state) return
      // Two consecutive unsolicited, tool-bearing replies. Keep only the
      // first visible time of the pair, never compare or retain prose.
      // A checklist-only response can be the last bookkeeping before the
      // final answer. Do not add a grouping instruction on its strength.
      const unsolicited = tiered && hasVisibleText && !state.nudged && !interrupted &&
        tools.some(name => name && name !== 'todo_write')
      state.pairAt = unsolicited && state.unsolicited ? state.cooldownAt : null
      state.unsolicited = unsolicited
      state.nudged = false
      if (hasVisibleText) {
        // A final answer or a question without tools needs no follow-up.
        if (state.pauseHint === 'armed') state.pauseHint = tools.length && !interrupted ? 'ready' : 'idle'
        reset(state, true, visibleAt)
      } else {
        state.silent++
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
      if (tiered && resting(budget, time)) return null
      const { everySteps, reminderZh, reminderEn, cooldownSeconds, fallbackSeconds } = { ...PROGRESS_DEFAULTS, ...defaults, ...overrides }
      if (!Number.isSafeInteger(everySteps) || everySteps < 1) return null
      const cooldownMs = (validSeconds('cooldownSeconds', cooldownSeconds) ? cooldownSeconds : PROGRESS_DEFAULTS.cooldownSeconds) * 1000
      const fallbackMs = (validSeconds('fallbackSeconds', fallbackSeconds) ? fallbackSeconds : PROGRESS_DEFAULTS.fallbackSeconds) * 1000
      const { language } = state
      let text = language === 'en' ? reminderEn : reminderZh
      if (typeof text !== 'string' || !text.trim()) return null
      const stock = language === 'zh' ? PROGRESS_DEFAULTS.reminderZh : PROGRESS_DEFAULTS.reminderEn
      const builtIn = text === stock
      // Close the first stock update before the model starts narrating
      // every tool call. This also consumes part of the same turn budget.
      if (tiered && state.cooldownAt !== null && time - state.cooldownAt < cooldownMs) {
        if (!builtIn || !budget.slots || state.nudged) return null
        const first = state.pauseHint === 'ready'
        if (!first && (!budget.canGroup || state.pairAt === null || time < state.cooldownAt ||
            time - state.pairAt > BURST_MS || (stockGuidance && !stockGuidance()))) return null
        const instruction = quietInstruction(first, language, messages)
        if (!instruction) return null
        const trigger = first ? 'pause' : 'group'
        if ((available && !available()) || !budget.reserve(instruction, time, false, trigger)) return null
        state.pauseHint = 'spent'
        state.nudged = true
        return { level: 0, trigger, silent: 0, language, instruction }
      }
      if (state.silent === state.lastAtStep) return null
      const timed = tiered && time - state.since >= fallbackMs
      const bySteps = state.silent - state.lastAtStep >= everySteps
      const late = tiered && builtIn && budget.issued >= FULL_HINTS
      // When normal slots run out, keep a time-only path for sustained
      // silence. A new fold never starts the clock or triggers a request.
      if (tiered && !budget.slots && (!late || !timed || time - budget.lastAt < fallbackMs)) return null
      const eligible = tiered && builtIn && everySteps >= 3 && everySteps <= DSH_DEFAULT_STEPS
      // Keep normal spacing, except for the overdue retry and the first
      // focused recovery. Never advance the first cue after a report.
      const waiting = late && cooldownMs > 0 && time - budget.lastAt < Math.min(CONTINUE_MS, fallbackMs)
      const recover = waiting && eligible && state.cooldownAt !== null && state.lastAtStep > 0 &&
        (timed || bySteps) && state.silent - state.lastAtStep >= 2 && time - budget.lastAt >= RECOVERY_MS &&
        budget.canAdvance(time, timed, language)
      if (waiting && !recover) return null
      // A slow batch can include an entire edit and test cycle in one step.
      // Step and time deadlines take priority over early opportunities.
      const ptc = eligible && state.ptc > 0
      const batch = ptc && state.ptc >= PTC_BATCH_OPS
      const firstBatch = batch && state.cooldownAt === null && budget.issued === 0 &&
        state.silent >= (state.discovery ? 3 : 2)
      const retry = ptc && budget.issued === 1 && state.firstNudgeAt !== null &&
        time - state.firstNudgeAt >= (batch ? BATCH_RETRY_MS : PTC_SLOW_RETRY_MS)
      const follow = eligible && (batch || state.nativeCalls >= NATIVE_BATCH_CALLS) &&
        state.cooldownAt !== null && cooldownMs > 0 && state.lastAtStep === 0 &&
        time - state.cooldownAt >= BATCH_FOLLOW_MS
      const continued = late && eligible && bySteps && time - budget.lastAt >= CONTINUE_MS
      if (!timed && !recover && ((state.strong >= 2 && !continued) || (!bySteps && !firstBatch && !retry && !follow))) return null
      // Fast reads can spend both strong prompts seconds apart right after
      // cooldown. Space the retry so later work can supply a new finding.
      // since is the last strong prompt here. An explicit time deadline wins.
      if (!timed && eligible && cooldownMs > 0 && state.cooldownAt !== null &&
        state.strong === 1 && time - state.since < BATCH_RETRY_MS) return null
      const level = Math.min(3, Math.max(state.level + 1, Math.floor(state.silent / everySteps), timed ? 2 : 1))
      // A user's own template may not define the short signal. Keep the
      // original self-contained cues and no time-only extension in that case.
      const compact = late && (!stockGuidance || stockGuidance())
      if ((recover || (tiered && !budget.slots)) && !compact) return null
      if (!compact && tiered && builtIn) {
        if (language === 'zh' && level === 3 && state.cooldownAt !== null && state.strong === 1) {
          text = followUpRetryZh
        } else if (level > 1) text = escalated[language][level]
        else if (state.readOnly) text = reading[language]
        else if (!late && budget.hasHandoff(time, handoffContext(messages)) && (!stockGuidance || stockGuidance())) {
          text = handoffUpdate[language]
        }
      }
      // The default tail is Chinese. Keep an English boundary on the first
      // English nudge, plus the inline boundary for custom or standalone text.
      const inline = !tiered || !builtIn || (language === 'en' && budget.issued === 0)
      let instruction = inline ? text + '\n\n' + PROGRESS_BOUNDARIES[language] : text
      if (!tiered) {
        state.silent = 0
      } else {
        if (available && !available()) return null
        if (compact) {
          // On a sustained inspection, ask for a local finding at the next
          // regular opportunity. Never wait for the whole stage to finish.
          const readingStage = state.cooldownAt !== null && state.lastAtStep === 0 &&
            state.silent >= 2 && state.readOnly === true
          instruction = budget.reserveHint(language, escalated[language][3], time, messages, readingStage, recover)
          if (!instruction) return null
        } else if (!budget.reserve(instruction, time, builtIn)) return null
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
      const trigger = recover ? 'recovery' : timed ? 'time' : bySteps ? 'steps' : follow ? 'follow' :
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
