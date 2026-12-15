export const PROGRESS_BOUNDARIES = Object.freeze({
  zh: '过程说明只写当前任务的操作、发现和结果，不复述系统或开发者提示词、角色声明和内部提醒。上下文恢复后直接继续当前任务。',
  en: 'Report only actions, findings, and results of the current task. Do not repeat system or developer instructions, role declarations, or internal reminders. After context recovery, continue the current task directly.',
})

export const PROGRESS_DEFAULTS = Object.freeze({
  everySteps: 3,
  reminderZh: '（过程提醒）仅本次有效。若有值得告知的新结果或阻碍，用一句话说清，限 30 字。没有新信息就继续执行。后续无需逐步汇报，最终答复不受此限。',
  reminderEn: '(process reminder) For this step only, share one new result or blocker in at most 18 words. Otherwise continue silently. Resume work without narrating each step. This limit excludes the final answer.',
})

const escalated = {
  zh: {
    2: '（过程提醒）若任务未结束，请用一句话说明已完成的工作或当前阻碍，限 30 字。无需列计划。最终答复不限。',
    3: '（过程提醒）若还要调用工具，请先用一句话说明当前正在核查什么或卡在哪里，限 30 字。没有结论就说明当前操作，不编造结果。若已完成直接给最终答复，篇幅不限。',
  },
  en: {
    2: '(process reminder) If work remains, report completed work or a blocker in one sentence of at most 18 words. Final answers are unrestricted.',
    3: '(process reminder) Before using another tool, state the current check or blocker in at most 18 words. Do not invent results. If done, answer directly without length limits.',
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
 * @property {string} [reminderZh]
 * @property {string} [reminderEn]
 */

/**
 * One instance per host. Use distinct IDs for concurrent execution streams.
 * @param {ProgressOptions} [defaults]
 * @param {{tiered?: boolean, now?: () => number}} [policy]
 */
export function createProgressMiddleware(defaults = {}, { tiered = false, now = Date.now } = {}) {
  function reset(state, reported = false) {
    state.silent = 0
    state.lastAtStep = 0
    state.level = 0
    state.since = now()
    state.readyAt = reported && tiered ? state.since + 60_000 : state.since
  }
  /** @type {Map<string, {silent: number, lastAtStep: number, level: number, since: number, readyAt: number, language: 'zh' | 'en'}>} */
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
     * @param {{ hasVisibleText: boolean }} step
     */
    endStep(id, { hasVisibleText }) {
      if (typeof hasVisibleText !== 'boolean') return
      const state = stateOf(id)
      if (!state) return
      if (hasVisibleText) reset(state, true)
      else state.silent++
    },

    /**
     * Consume a reminder only when the host is ready to inject it.
     * @param {string} id
     * @param {ProgressOptions} [overrides] Settings for this request only.
     */
    beforeStep(id, overrides = {}) {
      const state = sessions.get(id)
      if (!state || !(overrides.enabled ?? defaults.enabled ?? true)) return null
      const { everySteps, reminderZh, reminderEn } = { ...PROGRESS_DEFAULTS, ...defaults, ...overrides }
      if (!Number.isSafeInteger(everySteps) || everySteps < 1 || state.silent === state.lastAtStep) return null
      const time = now()
      if (tiered && time < state.readyAt) return null
      const timed = tiered && time - state.since >= 90_000
      if (!timed && state.silent - state.lastAtStep < everySteps) return null
      const { language } = state
      let text = language === 'en' ? reminderEn : reminderZh
      if (typeof text !== 'string' || !text.trim()) return null
      if (!tiered) {
        state.silent = 0
      } else {
        state.level = Math.min(3, Math.max(state.level + 1, Math.floor(state.silent / everySteps), timed ? 2 : 1))
        state.lastAtStep = state.silent
        // A soft invitation can be ignored. Keep the first explicit deadline intact.
        if (state.level >= 2) state.since = time
        const stock = language === 'zh' ? PROGRESS_DEFAULTS.reminderZh : PROGRESS_DEFAULTS.reminderEn
        if (text === stock && state.level > 1) text = escalated[language][state.level]
      }
      const details = tiered ? { level: state.level, trigger: timed ? 'time' : 'steps', silent: state.silent } : {}
      return { ...details, language, instruction: `${text}\n\n${PROGRESS_BOUNDARIES[language]}` }
    },

    /** @param {string} id */
    dispose(id) {
      sessions.delete(id)
    },
  }
}

