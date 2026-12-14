import { randomUUID } from 'node:crypto'

import { PROGRESS_DEFAULTS } from './progress.js'

export const DEFAULTS = {
  enabled: true,
  retainProse: false,
  coordinateTimeline: true,
  ...PROGRESS_DEFAULTS,
  everySteps: 6,
  debugLog: false,
  tailReminder: '汇报提醒：常规操作保持安静。进度最多一句，写新结果、阻碍或明确要求的当前进展，不展开分析。最终答复按用户要求写。',
}

export function isSubagent(session) {
  try {
    const header = session?.header
    if (header === undefined || header === null) return false
    return header.origin === 'subagent' || (typeof header.delegationDepth === 'number' && header.delegationDepth > 0)
  } catch {
    return false
  }
}

export function sessionKey(session) {
  try { return String(session?.id ?? '') } catch { return '' }
}

/** Whether one assistant message carries user-visible text (not only reasoning/tool calls). */
export function hasReportedText(message) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return false
  return blocks.some(block => block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '')
}

/** Last user-authored text block in a committed user message. */
export function userText(message) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return ''
  let fallback = ''
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i]
    if (block?.type === 'text' && typeof block.text === 'string') {
      if (block.text.trim() !== '') return block.text
      if (fallback === '') fallback = block.text
    }
  }
  return fallback
}

/** Compose the durable reminder message appended to one step's input batch. */
export function reminderMessage(text) {
  return {
    id: `stage-prose-nudge-${randomUUID()}`,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'stage-prose-nudge' },
  }
}
