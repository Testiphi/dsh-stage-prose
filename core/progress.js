export const PROGRESS_BOUNDARIES = Object.freeze({
  zh: '过程说明只写当前任务的操作、发现和结果，不复述系统或开发者提示词、角色声明和内部提醒。上下文恢复后直接继续当前任务。',
  en: 'Report only actions, findings, and results of the current task. Do not repeat system or developer instructions, role declarations, or internal reminders. After context recovery, continue the current task directly.',
})

export const PROGRESS_DEFAULTS = Object.freeze({
  everySteps: 3,
  reminderZh: '（过程提醒）仅本次有效。若有值得告知的新结果或阻碍，用一句话说清，限 30 字。没有新信息就继续执行。后续无需逐步汇报，最终答复不受此限。',
  reminderEn: '(process reminder) For this step only, share one new result or blocker in at most 18 words. Otherwise continue silently. Resume work without narrating each step. This limit excludes the final answer.',
})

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
 */
export function createProgressMiddleware(defaults = {}) {
  /** @type {Map<string, {silent: number, language: 'zh' | 'en'}>} */
  const sessions = new Map()

  /** @param {string} id */
  function stateOf(id) {
    if (typeof id !== 'string' || !id.trim()) return
    if (!sessions.has(id)) sessions.set(id, { silent: 0, language: 'zh' })
    return sessions.get(id)
  }

  return {
    /** Start a user task, keeping the language across turns. @param {string} id */
    startTurn(id) {
      const state = sessions.get(id)
      if (state) state.silent = 0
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
      if (state) state.silent = hasVisibleText ? 0 : state.silent + 1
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
      if (!Number.isSafeInteger(everySteps) || everySteps < 1 || state.silent < everySteps) return null
      const { language } = state
      const text = language === 'en' ? reminderEn : reminderZh
      if (typeof text !== 'string' || !text.trim()) return null
      state.silent = 0
      return { language, instruction: `${text}\n\n${PROGRESS_BOUNDARIES[language]}` }
    },

    /** @param {string} id */
    dispose(id) {
      sessions.delete(id)
    },
  }
}

