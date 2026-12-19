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

// Bound only additional DSH reminder text, independently of prose resets.
// This is a byte budget, not an estimate of the provider's context window.
const TURN_BYTES = 2048
const TURN_REMINDERS = 8
const utf8 = new TextEncoder()
const PTC_BATCH_OPS = 6
const PTC_RETRY_MS = 15_000
const PTC_SLOW_RETRY_MS = 45_000
const NATIVE_BATCH_CALLS = 8
const BATCH_FOLLOW_MS = 60_000
const resumeQuietly = {
  zh: '本次提醒已结束。下次提醒前只调用工具，不再写过程正文。完成时正常答复。',
  en: 'Until the next reminder, continue silently with tools. Give the full answer when done.',
}

const reading = {
  zh: '（过程提醒）本次工具调用前，有新发现就先写一句正文。只说刚读到的一个具体条件和现象，不猜原因，不推断测试结果。只有规则或计划就直接用工具。完成则正常答复。',
  en: '(process reminder) Use English for English requests. If continuing, give one specific behavior just observed in at most 18 words. No new fact? Use tools silently. If done, answer fully.',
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
 * @param {{tiered?: boolean, now?: () => number}} [policy]
 */
export function createProgressMiddleware(defaults = {}, { tiered = false, now = Date.now } = {}) {
  function reset(state, reported = false, visibleAt) {
    if (!reported) {
      state.pauseHint = 'idle'
      state.reminders = 0
      state.bytes = 0
    }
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
  function reserve(state, instruction) {
    if (state.reminders >= TURN_REMINDERS || instruction.length > TURN_BYTES) return false
    const bytes = utf8.encode(instruction).length
    if (state.bytes + bytes > TURN_BYTES) return false
    state.bytes += bytes
    state.reminders++
    return true
  }

  /**
   * @type {Map<string, {
   *   silent: number, ptc: number, nativeCalls: number, lastAtStep: number, level: number, strong: number,
   *   language: 'zh' | 'en', firstNudgeAt: number | null,
   *   readOnly: boolean | null, discovery: boolean | null,
   *   reminders: number, bytes: number, since: number, cooldownAt: number | null,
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
    /** Start a user task, keeping the language across turns. @param {string} id */
    startTurn(id) {
      const state = stateOf(id)
      if (state) reset(state)
    },

    /**
     * @param {string} id
     * @param {string} text Human-authored text only.
     */
    userMessage(id, text) {
      const state = stateOf(id)
      if (state && typeof text === 'string' && text.trim()) state.language = detectLanguage(text)
    },

    /**
     * Call exactly once per committed model response, regardless of tool count.
     * @param {string} id
     * @param {{ hasVisibleText: boolean, tools?: string[], visibleAt?: number }} step
     */
    endStep(id, { hasVisibleText, tools = [], visibleAt }) {
      if (typeof hasVisibleText !== 'boolean') return
      if (!Array.isArray(tools)) tools = []
      const state = stateOf(id)
      if (!state) return
      if (hasVisibleText) {
        // A final answer or a question without tools needs no follow-up.
        if (state.pauseHint === 'armed') state.pauseHint = tools.length ? 'ready' : 'idle'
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
     */
    beforeStep(id, overrides = {}) {
      const state = sessions.get(id)
      if (!state || !(overrides.enabled ?? defaults.enabled ?? true)) return null
      const { everySteps, reminderZh, reminderEn, cooldownSeconds, fallbackSeconds } = { ...PROGRESS_DEFAULTS, ...defaults, ...overrides }
      if (!Number.isSafeInteger(everySteps) || everySteps < 1) return null
      const cooldownMs = (validSeconds('cooldownSeconds', cooldownSeconds) ? cooldownSeconds : PROGRESS_DEFAULTS.cooldownSeconds) * 1000
      const fallbackMs = (validSeconds('fallbackSeconds', fallbackSeconds) ? fallbackSeconds : PROGRESS_DEFAULTS.fallbackSeconds) * 1000
      const time = now()
      const { language } = state
      let text = language === 'en' ? reminderEn : reminderZh
      if (typeof text !== 'string' || !text.trim()) return null
      const stock = language === 'zh' ? PROGRESS_DEFAULTS.reminderZh : PROGRESS_DEFAULTS.reminderEn
      const builtIn = text === stock
      // Close the first stock update before the model starts narrating
      // every tool call. This also consumes part of the same turn budget.
      if (tiered && state.cooldownAt !== null && time - state.cooldownAt < cooldownMs) {
        if (!builtIn || state.pauseHint !== 'ready') return null
        const instruction = resumeQuietly[language]
        if (!reserve(state, instruction)) return null
        state.pauseHint = 'spent'
        return { level: 0, trigger: 'pause', silent: 0, language, instruction }
      }
      if (state.silent === state.lastAtStep) return null
      const timed = tiered && time - state.since >= fallbackMs
      const bySteps = state.silent - state.lastAtStep >= everySteps
      // A slow batch can include an entire edit and test cycle in one step.
      // Step and time deadlines take priority over early opportunities.
      const eligible = tiered && builtIn && everySteps >= 3 && everySteps <= DSH_DEFAULT_STEPS
      const ptc = eligible && state.ptc > 0
      const batch = ptc && state.ptc >= PTC_BATCH_OPS
      const firstBatch = batch && state.cooldownAt === null && state.reminders === 0 &&
        state.silent >= (state.discovery ? 3 : 2)
      const retry = ptc && state.reminders === 1 && state.firstNudgeAt !== null &&
        time - state.firstNudgeAt >= (batch ? PTC_RETRY_MS : PTC_SLOW_RETRY_MS)
      const follow = eligible && (batch || state.nativeCalls >= NATIVE_BATCH_CALLS) &&
        state.cooldownAt !== null && cooldownMs > 0 && state.lastAtStep === 0 &&
        time - state.cooldownAt >= BATCH_FOLLOW_MS
      if (!timed && (state.strong >= 2 || (!bySteps && !firstBatch && !retry && !follow))) return null
      const level = Math.min(3, Math.max(state.level + 1, Math.floor(state.silent / everySteps), timed ? 2 : 1))
      if (tiered && builtIn) {
        if (language === 'zh' && level === 3 && state.cooldownAt !== null && state.strong === 1) {
          text = followUpRetryZh
        } else if (level > 1) text = escalated[language][level]
        else if (state.readOnly) text = reading[language]
      }
      // The default tail is Chinese. Keep an English boundary on the first
      // English nudge, plus the inline boundary for custom or standalone text.
      const inline = !tiered || !builtIn || (language === 'en' && state.reminders === 0)
      const instruction = inline ? text + '\n\n' + PROGRESS_BOUNDARIES[language] : text
      if (!tiered) {
        state.silent = 0
      } else {
        if (!reserve(state, instruction)) return null
        // Only operations after an unanswered first request can qualify.
        if (builtIn && state.reminders === 1 && level === 1 && state.cooldownAt === null) {
          state.firstNudgeAt = time
          state.ptc = 0
        }
        if (state.pauseHint !== 'spent') state.pauseHint = builtIn ? 'armed' : 'idle'
        state.level = level
        if (state.level === 3) state.strong++
        state.lastAtStep = state.silent
        // A level-1 reminder must not postpone the first time-based
        // deadline; level 2+ reminders open a new time window.
        if (state.level >= 2) state.since = time
      }
      const trigger = timed ? 'time' : bySteps ? 'steps' : follow ? 'follow' :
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
