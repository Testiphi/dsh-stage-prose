import { randomUUID } from 'node:crypto'

import { DSH_DEFAULT_STEPS, PROGRESS_DEFAULTS } from './progress.js'

export const DEFAULTS = {
  enabled: true,
  retainProse: false,
  coordinateTimeline: true,
  ...PROGRESS_DEFAULTS,
  everySteps: DSH_DEFAULT_STEPS,
  debugLog: false,
  tailReminder: '汇报提醒：历史提醒已经失效。没有新提醒就直接调用工具。任务完成时按原要求完整答复。',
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

// billion-context can emit a successful fold receipt as ordinary assistant
// text. Limit this exception to the full 0.1.216 and 0.1.219 line formats.
const foldReceipt = /^📦 \[ACP\] Compressed m\d{5,}–m\d{5,}(?:, m\d{5,}–m\d{5,})* → \d+ block\(s\), ~\d+ tokens saved\.(?:\] folded at \d{4}-\d\d-\d\d \d\d:\d\d:\d\d)?$/u

// A receipt can span text deltas. Remember the first delta of a possible
// receipt until the line ends. Ordinary prose needs no lookahead.
function firstProse(parts) {
  let start
  let line = ''
  for (const part of parts) {
    if (typeof part.text !== 'string') continue
    if (!start) {
      const head = part.text.trimStart()
      if (!head) continue
      // A delta may end between the two UTF-16 code units of the icon.
      if (!head.startsWith('📦') && head !== '📦'[0]) return part
    }
    for (const [i, fragment] of part.text.split('\n').entries()) {
      if (i) {
        if (start && !foldReceipt.test(line.trim())) return start
        start = undefined
        line = ''
      }
      if (!start && !fragment.trim()) continue
      start ??= part
      line += fragment
    }
  }
  if (start && !foldReceipt.test(line.trim())) return start
}

/** Only assistant prose can reset the silent interval or arm the quiet hint. */
export function hasReportedText(message) {
  const blocks = message?.content
  return Array.isArray(blocks) && blocks.some(block => block?.type === 'text' && firstProse([block]))
}

function* timedText(stream) {
  for (const record of stream) {
    if (record?.type === 'chunk' && record.chunk?.type === 'text-delta') {
      yield { text: record.chunk.text, time: record.time }
    }
    if (record?.type !== 'text-chunks' || !Array.isArray(record.texts)) continue
    let time = record.time0
    for (let i = 0; i < record.texts.length; i++) {
      if (i) {
        const delta = record.dt?.[i - 1]
        if (!Number.isSafeInteger(delta) || delta < 0 || !Number.isSafeInteger(time)) return
        time += delta
      }
      yield { text: record.texts[i], time }
    }
  }
}

/** Time of the first prose delta, even if a compression receipt preceded it. */
export function firstVisibleAt(stream) {
  if (Array.isArray(stream)) return firstProse(timedText(stream))?.time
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

// Only direct requests at a clause boundary count. Keep quoted examples and
// file/code snippets from changing the rest of the turn.
export function requestsSilence(text) {
  if (typeof text !== 'string' || !text) return false
  const plain = text.replace(/\x60{3}[\s\S]*?\x60{3}|“[^”]*”|「[^」]*」|‘[^’]*’|"[^"]*"|\x60[^\x60]*\x60/g, ' ')
  for (const part of plain.split(/[，。！；、,\n;.!?？]/u)) {
    const clause = part.trim()
    if (!clause) continue
    const zh = clause.replace(/^(?:(?:本[次轮]|这次|请|执行时|全程|中途|途中|过程[中里])\s*){1,4}/u, '')
    if (/^(?:不要|无需|不用|禁止|不必|不需要|不)(?:提供|输出|发送|进行)?(?:任何|中间|中途|过程性?|阶段性?|进度|的)*(?:汇报|播报|报告|更新进度|进度更新|输出文字)/u.test(zh)) return true
    if (/^(?:(?:保持)?静默|(?:不要|无需|禁止)输出(?:任何)?(?:进度|过程信息))$/u.test(zh)) return true
    if (/^(?:保持)?静默(?:执行|操作|处理|完成)(?!模式|选项|开关)/u.test(zh)) return true
    if (/^(?:只|仅)(?:需|要)(?:最终|最后)?(?:答案|结果|结论)$/u.test(zh)) return true
    if (/^(?:只|仅)(?:用|以)\s*(?:json|xml|csv|yaml)\s*(?:格式)?(?:回复|回答|输出|返回)$/iu.test(zh)) return true
    if (/^(?:只|仅)(?:需|要)?在?(?:最后|最终)(?:答复|回复|回答|输出|给出|给)/u.test(zh)) return true
    if (/^(?:最终|最后)?(?:只|仅)(?:需|要)?(?:给[出我]?|输出|返回|回复|回答)\s*(?:一个|一份|一段)?\s*(?:合法的?|有效的?|纯)?\s*(?:(?:最终|最后)?(?:结果|答案|结论|答复|回复|回答)|json(?:\s*(?:对象|数组))?|csv|xml|yaml|代码|数字)$/iu.test(zh)) return true
    const en = clause.replace(/^please\s+/iu, '')
    if (/^(?:no (?:intermediate |progress |status )+(?:updates?|reports?|messages?)|work silently|(?:do not|don't) (?:report progress|(?:send|give|provide) (?:progress|status|intermediate) updates?))\b/iu.test(en)) return true
    const output = en.replace(/^((?:only |just )?)(?:give|send|output|return|respond with|reply with) /iu, '$1')
    if (/^(?:(?:only|just) (?:the )?final (?:answer|response|result)|(?:the )?final (?:answer|response|result) only)\b/iu.test(output)) return true
    if (/^(?:only|just) | only$/iu.test(output)) {
      const format = output.replace(/^(?:only|just) | only$/iu, '')
      if (/^(?:an? )?(?:valid )?(?:json(?: object| array)?|xml|csv|yaml|code)$/iu.test(format)) return true
    }
  }
  return false
}

export function messageRequestsSilence(message) {
  return Array.isArray(message?.content) &&
    message.content.some(block => block?.type === 'text' && requestsSilence(block.text))
}
