import { randomUUID } from 'node:crypto'

import { foldReceipt, protectedReceipt } from './receipts.js'
import { DSH_DEFAULT_STEPS, PROGRESS_DEFAULTS } from './progress.js'

export const DEFAULTS = {
  enabled: true,
  retainProse: false,
  compactAcp: true,
  coordinateTimeline: true,
  ...PROGRESS_DEFAULTS,
  everySteps: DSH_DEFAULT_STEPS,
  debugLog: false,
  tailReminder: '长任务先讲目标和第一步。新发现主动报，同条用所需工具。旧提醒失效。完成就答复。',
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
        if (start && !foldReceipt(line.trim()) && !protectedReceipt(line.trim())) return start
        start = undefined
        line = ''
      }
      if (!start && !fragment.trim()) continue
      start ??= part
      line += fragment
    }
  }
  if (start && !foldReceipt(line.trim()) && !protectedReceipt(line.trim())) return start
}

/** Only assistant prose can reset the silent interval or arm the quiet hint. */
export function hasReportedText(message) {
  const blocks = message?.content
  return Array.isArray(blocks) && blocks.some(block => block?.type === 'text' && firstProse([block]))
}

// Recognize forward-looking prose, including a first-step plan. Inspect a short,
// public single sentence. Never store it or read reasoning/tool blocks.
export function isPlanOnly(message, first = false) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return false
  let value = ''
  for (const block of blocks) {
    if (block?.type !== 'text' || typeof block.text !== 'string') continue
    if (value.length + block.text.length > 256) return false
    value += block.text
  }
  const line = value.trim().replace(/[。.!！]$/u, '')
  if (!line || /[\r\n。！？!?；;]|\.\s|已(?:经|完成|通过|发现|修复)|发现了|结果是|\b(?:found|verified|passed|failed)\b/iu.test(line)) return false
  if (first && /^(?:我先|let me )/iu.test(line) &&
      !/了|查到|找到|看到|确认过|显示|通过|失败|报错|已|结果|发现|排除掉|\b(?:already|saw|checked)\b/iu.test(line)) return true
  return /^(?:接下来|下一步|我(?:将|会|准备|打算|接下来|下一步)|现在(?:要|准备)|next[ ,]|i(?:'ll|’ll| will| plan to) )/iu.test(line)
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
function* directives(text) {
  if (typeof text !== 'string' || !text) return
  const plain = text
    .replace(/(\x60{3}|~~~)[\s\S]*?(?:\1|$)/g, ' ')
    .replace(/“[^”]*”|「[^」]*」|‘[^’]*’|"[^"]*"|(?:^|[\s，,:：])'[^'\r\n]*'|\x60[^\x60]*\x60|^[ \t]*>.*$/gm, ' ')
  for (const part of plain.split(/[，。！；、,\n;.!?？]/u)) {
    const clause = part.trim().replace(/^(?:再)?补充(?:一下|一点|一个要求)?\s*[:：]\s*/u, '')
    if (clause) yield clause
  }
}

// Only an immediate per-item qualifier narrows a reporting ban. A later
// reference to a batch (e.g. "until every batch is done") does not.
const stopZh = /^(?:不要|别|无需|不用|禁止|不必|不需要|不)(?:再)?(?:提供|输出|发送|进行)?(?:任何|中间|中途|过程性?|阶段性?|进度|的)*(?:汇报|播报|报告|更新进度|进度更新|输出文字)/u
const scopedZh = /^(?:每一?个?(?:批|步|轮|次|项|条|份|行|文件|记录|操作|阶段|工具调用)|(?:重复|相同)的?(?:内容|数字|结果|进度|信息)|(?:进度|进展)?得?(?:太|过于|这么|那么)(?:频繁|细(?:致)?|详细|多的?细节))/u
const stopEn = /^(?:no (?:intermediate |progress |status )+(?:updates?|reports?|messages?)|(?:do not|don't) (?:report progress|(?:send|give|provide) (?:progress|status|intermediate) updates?))\b/iu
const scopedEn = /^(?:(?:after|on|for|at|with) )?(?:each|every) (?:single )?(?:batch|step|file|item|record|operation|tool call)\b/iu

function reportLimit(clause) {
  const zh = clause.replace(/^(?:(?:[本这][次轮]|请|执行时|全程|中途|途中|过程[中里]|但(?:是)?|仍然?|依旧|依然|还是|先|暂时|现在)\s*){1,4}/u, '')
  const stop = stopZh.exec(zh)
  if (stop) return scopedZh.test(zh.slice(stop[0].length).trimStart()) ? 'group' : 'silence'
  if (/^(?:把)?(?:同类|相同的?)?(?:进度|进展|汇报)合并(?:起来)?(?:说|报|汇报)/u.test(zh) ||
      /^(?:别|不要|不用|无需|不必|不需要)再?(?:逐[批项个步条]|频繁)(?:汇报|报告|播报)/u.test(zh)) return 'group'
  if (/^(?:(?:暂停|停止)(?:阶段性?|进度|中途)(?:汇报|播报|报告|输出)|(?:不要|别|不用|无需|不必|不需要)再?阶段输出)(?:一下|了|吧)?$/u.test(zh)) return 'silence'
  if (/^(?:(?:保持)?静默|(?:不要|无需|禁止)输出(?:任何)?(?:进度|过程信息))$/u.test(zh)) return 'silence'
  if (/^(?:保持)?静默(?:执行|操作|处理|完成)(?!模式|选项|开关)/u.test(zh)) return 'silence'
  if (/^(?:只|仅)(?:需|要)(?:最终|最后)?(?:答案|结果|结论)$/u.test(zh)) return 'silence'
  if (/^(?:只|仅)(?:用|以)\s*(?:json|xml|csv|yaml)\s*(?:格式)?(?:回复|回答|输出|返回)$/iu.test(zh)) return 'silence'
  if (/^(?:只|仅)(?:需|要)?在?(?:最后|最终)(?:答复|回复|回答|输出|给出|给)/u.test(zh)) return 'silence'
  if (/^(?:最终|最后)?(?:只|仅)(?:需|要)?(?:给[出我]?|输出|返回|回复|回答)\s*(?:一个|一份|一段)?\s*(?:合法的?|有效的?|纯)?\s*(?:(?:最终|最后)?(?:结果|答案|结论|答复|回复|回答)|(?:json(?:\s*(?:对象|数组))?|csv|xml|yaml)(?:\s*格式)?|代码|数字)$/iu.test(zh)) return 'silence'
  const en = clause.replace(/^(?:(?:but|still|please)\s+){1,3}/iu, '')
  if (/^work silently\b/iu.test(en) || /^(?:stop|pause) (?:progress|status) (?:updates|reports)(?: for now)?$/iu.test(en)) return 'silence'
  const ban = stopEn.exec(en)
  if (ban) return scopedEn.test(en.slice(ban[0].length).trimStart()) ? 'group' : 'silence'
  const output = en.replace(/^((?:only |just )?)(?:give|send|provide|output|return|respond with|reply with) /iu, '$1')
  if (/^(?:(?:only|just) (?:the )?final (?:answer|response|result)|(?:the )?final (?:answer|response|result) only)\b/iu.test(output)) return 'silence'
  if (/^(?:only|just) | only$/iu.test(output)) {
    const format = output.replace(/^(?:only|just) | only$/iu, '')
    if (/^(?:an? )?(?:valid )?(?:json(?: object| array)?|xml|csv|yaml|code)$/iu.test(format)) return 'silence'
  }
}

export function requestsSilence(text) {
  for (const clause of directives(text)) if (reportLimit(clause) === 'silence') return true
  return false
}

export function messageRequestsSilence(message) {
  return Array.isArray(message?.content) &&
    message.content.some(block => block?.type === 'text' && requestsSilence(block.text))
}

// Scan every text block before accepting a reversal or extra work.
// A request to group reports alone never lifts silence or advances a cue.
export function progressIntent(message) {
  if (!Array.isArray(message?.content)) return
  let work = false, resume = false, preface = false, grouped = false
  for (const block of message.content) {
    if (block?.type !== 'text') continue
    for (const clause of directives(block.text)) {
      const limit = reportLimit(clause)
      if (limit === 'silence') return 'silence'
      if (limit === 'group') {
        grouped = true
        continue
      }
      const zh = clause.replace(/^(?:(?:请|现在|从现在起|接下来|你可以|可以|允许|麻烦你?)\s*){1,4}/u, '')
      const en = clause.replace(/^(?:(?:please|now|you can)\s+){1,3}/iu, '')
      if (/^(?:取消|解除|停止|结束|不再|不用再?|不要再?)(?:保持)?静默(?:了|吧)?$/u.test(zh) ||
          /^(?:(?:恢复|重新开始|继续)(?:正常的?)?|正常)(?:(?:阶段性?|中途|进度)(?:汇报|播报|报告|输出)|汇报(?:进度|进展)?)(?:了|吧)?$/u.test(zh) ||
          /^(?:(?:resume|give|send|provide) (?:progress|status) (?:updates|reports)|(?:resume reporting|report) progress)(?: again| now)?$/iu.test(en)) resume = true
      // A bare preface can introduce extra work, but not when it merely
      // introduces a preference about the frequency of reports.
      if (/^(?:再)?补充(?:一下|一点|一个要求)?$/u.test(zh)) {
        preface = true
        continue
      }
      if (/^(?:(?:另外|同时|顺便|再|也要?|还要|继续|接着|帮我)\s*){0,3}(?:补充|增加|新增|加上|核对|核实|检查|排查|验证|测试|复查|查看|看看|修复|修改|调整|实现|处理|支持|把.+)/u.test(zh) ||
          /^(?:(?:also|then|additionally|continue to) )?(?:add|include|check|inspect|review|verify|test|fix|implement|update|compare|investigate)\s+\S/iu.test(en)) work = true
    }
  }
  if (resume) return 'resume'
  if (work || (preface && !grouped)) return 'work'
}
