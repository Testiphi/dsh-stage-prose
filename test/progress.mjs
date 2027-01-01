import { overlap } from './fixtures/fold-receipts.mjs'
import { replay } from './fixtures/followup-hooks.mjs'
import { foldReceipt } from '../core/receipts.js'
import { firstVisibleAt, hasReportedText, progressIntent, requestsSilence } from '../core/narration.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createProgressMiddleware, PROGRESS_BOUNDARIES } from 'dsh-stage-prose/progress'

const silent = { hasVisibleText: false }

test('a simulated agent injects once on request four without scheduling extra requests', () => {
  const progress = createProgressMiddleware()
  const responses = [
    { calls: ['read', 'read', 'list'] },
    { calls: ['search'], text: '  ' },
    { calls: ['read'] },
    { calls: ['write'], text: 'Found the issue.' },
    { text: 'Done.' },
  ]
  const requests = []
  progress.startTurn('task')
  progress.userMessage('task', 'Find and fix the issue')
  for (const response of responses) {
    const reminder = progress.beforeStep('task')
    requests.push(reminder?.instruction ?? null)
    progress.endStep('task', { hasVisibleText: Boolean(response.text?.trim()) })
    if (!response.calls?.length) break
  }
  assert.deepEqual(requests.map(Boolean), [false, false, false, true, false])
  assert.ok(requests[3].endsWith(PROGRESS_BOUNDARIES.en))
})

test('interleaved sessions keep independent counters and languages until disposal', () => {
  const p = createProgressMiddleware({ everySteps: 2 })
  p.userMessage('a', 'Continue')
  p.userMessage('b', '继续')
  p.endStep('a', silent)
  p.endStep('b', silent)
  p.startTurn('a')
  p.userMessage('a', ' ')
  p.endStep('a', silent)
  p.endStep('b', silent)
  assert.equal(p.beforeStep('a'), null)
  assert.equal(p.beforeStep('b').language, 'zh')
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a').language, 'en')
  p.endStep('a', silent)
  p.dispose('a')
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a').language, 'zh')
})

test('visible updates reset silence and suppressed requests preserve pending reminders', () => {
  const p = createProgressMiddleware({ everySteps: 2 })
  p.endStep('a', silent)
  p.endStep('a', { hasVisibleText: true })
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
  assert.equal(p.beforeStep('a', { everySteps: 1, enabled: false }), null)
  const result = p.beforeStep('a', { everySteps: 1, reminderZh: '进度' })
  assert.equal(result.instruction, '进度\n\n' + PROGRESS_BOUNDARIES.zh)
  assert.equal(p.beforeStep('a', { everySteps: 1 }), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
})

test('missing identity, unknown visibility and invalid thresholds cannot trigger a nudge', () => {
  const p = createProgressMiddleware({ everySteps: 1 })
  for (const id of ['', ' ', undefined]) {
    p.endStep(id, silent)
    assert.equal(p.beforeStep(id), null)
  }
  p.endStep('a', {})
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  for (const everySteps of [0, -1, 0.5, NaN]) assert.equal(p.beforeStep('a', { everySteps }), null)
  assert.ok(p.beforeStep('a'))
})

test('DSH escalates across ignored reminders and caps at level three', () => {
  for (const everySteps of [3, 6]) {
    const p = createProgressMiddleware({ everySteps }, { tiered: true, now: () => 0 })
    p.startTurn('a')
    for (let i = 1; i <= 4 * everySteps; i++) {
      p.endStep('a', silent)
      const result = p.beforeStep('a')
      if (i % everySteps) assert.equal(result, null)
      else {
        assert.equal(result.level, Math.min(3, i / everySteps))
        assert.equal(result.silent, i)
        assert.equal(result.trigger, 'steps')
        if (result.level === 3) assert.match(result.instruction, /若还需工具.*阻碍/)
        assert.equal(p.beforeStep('a'), null)
      }
    }
  }
})

test('time fallback requires a new response and respects suppression and cooldown', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.userMessage('a', 'Continue')
  ms = 90_000
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a', { enabled: false }), null)
  const first = p.beforeStep('a')
  assert.equal(first.trigger, 'time')
  assert.equal(first.level, 2)
  assert.match(first.instruction, /if continuing.*one confirmed result/i)
  ms += 90_000
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a').level, 3)
  p.endStep('a', { hasVisibleText: true })
  for (let i = 0; i < 6; i++) p.endStep('a', silent)
  ms += 59_999
  assert.equal(p.beforeStep('a'), null)
  ms++
  assert.equal(p.beforeStep('a').level, 1)
  p.startTurn('a')
  p.endStep('a', silent)
  ms += 89_999
  assert.equal(p.beforeStep('a'), null)
  ms++
  const custom = p.beforeStep('a', { reminderEn: 'Custom' })
  assert.equal(custom.instruction, 'Custom\n\n' + PROGRESS_BOUNDARIES.en)
})

test('fast DSH chain keeps accumulated silence through cooldown without a burst', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('chain')
  const nudges = []
  for (let step = 1; step <= 106; step++) {
    ms = step <= 7 ? (step - 1) * 1000 : 6000 + Math.floor((step - 7) * 60000 / 89)
    const decision = p.beforeStep('chain')
    if (decision) nudges.push([step, decision.level, decision.silent])
    assert.equal(p.beforeStep('chain'), null)
    p.endStep('chain', { hasVisibleText: [7, 96, 106].includes(step) })
  }
  assert.deepEqual(nudges, [[4, 1, 3], [7, 2, 6], [96, 3, 88]])
})

test('a simultaneous time and step trigger consumes one reminder in its own session', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('slow')
  for (let i = 0; i < 3; i++) p.endStep('slow', silent)
  ms = 89_999
  p.startTurn('other')
  p.endStep('other', silent)
  ms++
  const r = p.beforeStep('slow')
  assert.equal(r.trigger, 'time')
  assert.equal(r.level, 2)
  assert.equal(p.beforeStep('slow'), null)
  assert.equal(p.beforeStep('other'), null)
  p.dispose('slow')
  p.startTurn('slow')
  p.endStep('slow', silent)
  assert.equal(p.beforeStep('slow'), null)
  ms += 89_999
  assert.equal(p.beforeStep('other').level, 2)
  assert.equal(p.beforeStep('slow'), null)
})

test('a soft nudge cannot postpone the explicit deadline, but a firm one renews it', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('task')
  for (const [at, level] of [[25000], [55000], [89000, 1], [91000, 2], [92000], [181000, 3]]) {
    ms = at
    p.endStep('task', silent)
    assert.equal(p.beforeStep('task')?.level, level)
    assert.equal(p.beforeStep('task'), null)
  }
  p.startTurn('task')
  p.endStep('task', silent)
  assert.equal(p.beforeStep('task'), null)
})

test('configured fallbackSeconds and cooldownSeconds use the simulated clock', () => {
  let ms = 1_000
  const timed = createProgressMiddleware({ everySteps: 10, fallbackSeconds: 15, cooldownSeconds: 45 }, { tiered: true, now: () => ms })
  timed.startTurn('a')
  timed.endStep('a', silent)
  ms = 1_000 + 14_999
  assert.equal(timed.beforeStep('a'), null)
  ms = 1_000 + 15_000
  const fallback = timed.beforeStep('a')
  assert.equal(fallback.trigger, 'time')
  assert.equal(fallback.level, 2)
  assert.equal(fallback.silent, 1)

  let clock = 0
  const cooled = createProgressMiddleware({ everySteps: 6, cooldownSeconds: 45, fallbackSeconds: 900 }, { tiered: true, now: () => clock })
  cooled.startTurn('b')
  cooled.endStep('b', { hasVisibleText: true })
  for (let i = 0; i < 9; i++) cooled.endStep('b', silent)
  clock = 44_999
  assert.equal(cooled.beforeStep('b'), null)
  clock = 45_000
  const bySteps = cooled.beforeStep('b')
  assert.equal(bySteps.trigger, 'steps')
  assert.equal(bySteps.level, 1)

  let zeroClock = 0
  const zero = createProgressMiddleware({ everySteps: 1, cooldownSeconds: 0, fallbackSeconds: 900 }, { tiered: true, now: () => zeroClock })
  zero.startTurn('c')
  zero.endStep('c', { hasVisibleText: true })
  zero.endStep('c', silent)
  const immediate = zero.beforeStep('c')
  assert.equal(immediate.trigger, 'steps')
  assert.equal(immediate.level, 1)
})

test('hot-updated cooldown and fallback thresholds apply to the current silent cycle', () => {
  let ms = 100_000
  const timed = createProgressMiddleware({ everySteps: 6, cooldownSeconds: 60, fallbackSeconds: 90 }, { tiered: true, now: () => ms })
  timed.startTurn('a')
  timed.endStep('a', silent)
  ms = 150_000
  assert.equal(timed.beforeStep('a'), null)
  const lowered = timed.beforeStep('a', { fallbackSeconds: 40 })
  assert.equal(lowered.trigger, 'time')
  assert.equal(lowered.level, 2)

  timed.startTurn('b')
  timed.endStep('b', silent)
  ms = 250_000
  assert.equal(timed.beforeStep('b', { fallbackSeconds: 120 }), null)
  assert.equal(timed.beforeStep('b', { fallbackSeconds: 40 }).trigger, 'time')

  let clock = 0
  const cooled = createProgressMiddleware({ everySteps: 6, cooldownSeconds: 60, fallbackSeconds: 900 }, { tiered: true, now: () => clock })
  cooled.startTurn('c')
  cooled.endStep('c', { hasVisibleText: true })
  for (let i = 0; i < 6; i++) cooled.endStep('c', silent)
  clock = 30_000
  assert.equal(cooled.beforeStep('c'), null)
  assert.equal(cooled.beforeStep('c', { cooldownSeconds: 30 }).trigger, 'steps')

  cooled.startTurn('d')
  cooled.endStep('d', { hasVisibleText: true })
  for (let i = 0; i < 6; i++) cooled.endStep('d', silent)
  clock = 30_000 + 119_999
  assert.equal(cooled.beforeStep('d', { cooldownSeconds: 120 }), null)
  clock = 30_000 + 120_000
  assert.equal(cooled.beforeStep('d', { cooldownSeconds: 120 }).trigger, 'steps')
})

test('concurrent sessions keep independent time-policy state', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 4, cooldownSeconds: 30, fallbackSeconds: 60 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.startTurn('b')
  p.userMessage('a', 'Continue')
  p.userMessage('b', '继续')
  p.endStep('a', { hasVisibleText: true })
  p.endStep('a', silent)
  for (let i = 0; i < 4; i++) p.endStep('b', silent)
  ms = 30_000
  assert.equal(p.beforeStep('a'), null)
  const bFirst = p.beforeStep('b')
  assert.equal(bFirst.language, 'zh')
  assert.equal(bFirst.trigger, 'steps')
  assert.equal(bFirst.level, 1)
  p.endStep('b', silent)
  ms = 60_000
  const aFirst = p.beforeStep('a')
  assert.equal(aFirst.language, 'en')
  assert.equal(aFirst.trigger, 'time')
  assert.equal(aFirst.level, 2)
  const bSecond = p.beforeStep('b')
  assert.equal(bSecond.trigger, 'time')
  assert.equal(bSecond.level, 2)
  p.dispose('a')
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
  assert.equal(p.beforeStep('b'), null)
})

test('time fallback takes precedence when time and steps trigger together', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 2, cooldownSeconds: 0, fallbackSeconds: 10 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.endStep('a', silent)
  p.endStep('a', silent)
  ms = 10_000
  const both = p.beforeStep('a')
  assert.equal(both.trigger, 'time')
  assert.equal(both.level, 2)
  assert.equal(both.silent, 2)

  p.startTurn('b')
  for (let i = 0; i < 6; i++) p.endStep('b', silent)
  ms = 20_000
  const high = p.beforeStep('b')
  assert.equal(high.trigger, 'time')
  assert.equal(high.level, 3)
  assert.equal(high.silent, 6)

  p.startTurn('c')
  p.endStep('c', silent)
  p.endStep('c', silent)
  ms = 29_999
  const stepsOnly = p.beforeStep('c')
  assert.equal(stepsOnly.trigger, 'steps')
  assert.equal(stepsOnly.level, 1)
})

test('non-tiered reminders ignore time thresholds and keep custom wording', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 2, cooldownSeconds: 0, fallbackSeconds: 10 }, { now: () => ms })
  p.startTurn('a')
  p.endStep('a', { hasVisibleText: true })
  p.endStep('a', silent)
  ms = 10_000
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  ms = 20_000
  const result = p.beforeStep('a', { reminderZh: '自定义进度' })
  assert.deepEqual(Object.keys(result).sort(), ['instruction', 'language'])
  assert.equal(result.instruction, '自定义进度\n\n' + PROGRESS_BOUNDARIES.zh)
  assert.equal(p.beforeStep('a'), null)
})

test('invalid time overrides fall back to built-in defaults per field', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6, fallbackSeconds: 30, cooldownSeconds: 30 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.endStep('a', silent)
  ms = 59_999
  assert.equal(p.beforeStep('a', { fallbackSeconds: -1, cooldownSeconds: 'bad' }), null)
  ms = 90_000
  const fallback = p.beforeStep('a', { fallbackSeconds: NaN, cooldownSeconds: undefined })
  assert.equal(fallback.trigger, 'time')
  assert.equal(fallback.level, 2)
})

test('two unanswered strong reminders switch to timed reminders until visible prose', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 1 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  for (const level of [1, 2, 3, 3]) {
    p.endStep('a', silent)
    assert.equal(p.beforeStep('a').level, level)
  }
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
  ms = 90000
  assert.equal(p.beforeStep('a').trigger, 'time')
  p.endStep('a', { hasVisibleText: true })
  ms += 60000
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a').level, 1)
})

test('narrow silence requests exclude quotes and ordinary restrictions', () => {
  for (const text of ['本轮仅在最终答复中提供文字，途中只调用工具，不需要中间汇报。', '不要中途汇报', '请只给最终结果', 'No progress updates.', 'Final answer only.']) {
    assert.equal(requestsSilence(text), true, text)
  }
  for (const text of ['修复“只给最终结果”的配置项', '最后列出结果', '不要改文件，正常汇报', '不要逐步汇报', 'Please report progress.']) {
    assert.equal(requestsSilence(text), false, text)
  }
})

test('limits on per-item reporting neither mute the turn nor request an earlier cue', () => {
  const intent = text => progressIntent({ content: [{ type: 'text', text }] })
  for (const line of [
    '不用汇报每一批，发现问题及时说。', '不要汇报每一步，只说关键进展。',
    '不用汇报每次工具调用。', '请不要播报每一个文件的处理结果。',
    '不必汇报重复的数字。', '不要汇报得这么频繁。', '别再汇报每一项了。',
    '补充一下，不用汇报每一批。', '补充一点：不用汇报每一步。',
    '把同类进展合并起来说，不用汇报每一步。', '不用汇报每个阶段的小计。',
    'Do not report progress after every batch.', "Please don't send status updates on each step.",
    'No progress updates for every single file.', 'Do not give progress updates after each tool call.',
    '请看“暂停阶段输出”的说明。', '示例为 `停止阶段汇报` 这个字段。', '请先不要阶段输出插件自动折叠。',
    "Don't report progress every step.", 'Stop progress updates from being logged.',
  ]) {
    assert.equal(requestsSilence(line), false, line)
    assert.equal(intent(line), undefined, line)
  }
  assert.equal(intent('不用汇报每一批，另外检查异常订单。'), 'work')
  assert.equal(intent('恢复阶段汇报，不用汇报每一步。'), 'resume')
})

test('an explicit stop or strict output still overrides a request to group updates', () => {
  for (const line of [
    '先不要汇报进度。', '暂时不用再汇报了。', '别汇报进度了。', '暂停阶段输出。',
    '停止阶段汇报。', '不要汇报进度，直到每一批都核对完。', '不要报告任何中间结果。',
    '不用汇报每一步，只给最终结果。', '不要汇报每一批，仍然只输出 JSON。',
    'Stop progress updates.', 'No progress updates for now.', 'Work silently on each batch.',
    'Do not report progress until every file is checked.', 'No progress updates after each step. JSON only.',
  ]) {
    assert(requestsSilence(line), line)
    const content = ['恢复阶段汇报。', line].map(text => ({ type: 'text', text }))
    assert.equal(progressIntent({ content }), 'silence', line)
  }
})

test('a cadence-only steer leaves cooldown and the time-only schedule intact', async () => {
  for (const n of [3, 6]) {
    const run = async (inputs, length, duration) => {
      const timing = Array.from({ length }, (_, i) => [i * duration, i * duration + 100])
      const turn = { at: 0, timing, reports: [5], answers: [], inputs: { 1: '核对样本。', ...inputs } }
      return (await replay({ n, cooldown: 60, turns: [turn] })).turns[0]
    }
    const first = rows => rows.find(([step, level]) => step > 6 && level)
    const limit = '补充一下，不用汇报每一批，发现问题及时说。'
    const ordinary = await run({ 6: '收到。' }, 20, 5000)
    assert.equal(first(ordinary)[0], 17)
    assert.deepEqual(await run({ 6: limit }, 20, 5000), ordinary)
    const extra = first(await run({ 6: limit + '另外检查异常订单。' }, 20, 5000))
    assert.equal(extra[2], 'steer')
    assert.equal(extra[0], n === 3 ? 11 : 12)

    for (const [scoped, plain] of [[limit, '收到。'], ['Do not report progress after every batch.', 'OK.']]) {
      const burst = text => run({ 70: text, 71: text, 72: text }, 150, 15000)
      const rows = await burst(scoped)
      assert.deepEqual(rows, await burst(plain))
      assert(rows.filter(([step, level]) => step < 70 && level).length >= 8)
      assert(rows.some(([step, level]) => step > 72 && level))
      assert(!rows.some(([step]) => step >= 70 && step <= 72))
    }
    const held = { 6: '先不要汇报进度。', 8: limit, 10: '继续。' }
    assert(!first(await run(held, 24, 15000)))
    const resumed = first(await run({ ...held, 12: '恢复阶段汇报，不用汇报每一步。' }, 24, 15000))
    assert.equal(resumed[0], 12 + n)
  }
})

test('explicit silence and output-only constraints take priority over progress', () => {
  for (const text of [
    '全部模块通过后给出总数。仅输出合法 JSON，键为 total，不要解释。',
    '请只返回一个 JSON 对象。', '只给结果', '请保持静默。', '不要输出进度。',
    '最终只输出 CSV', '只回复一个数字。', '请只输出代码，不附加解释。',
    '请静默执行这次检查。', '只要最终结果', '请仅给出最终结论。', '只用 JSON 回复。',
    'Please return JSON only.', 'Respond with a JSON object only.', 'Only send the final result.',
    'Return only valid JSON.', 'Only output a JSON object.', 'JSON only.',
    'Do not send progress updates.', 'Please give only the final result.',
  ]) assert.equal(requestsSilence(text), true, text)
  for (const text of [
    '修复只返回 JSON 的接口', '测试“只输出代码”的选项', '只给结果页加个标题',
    '只返回一个文件里的数据', '请保持静默模式的配置不变', '最终输出 JSON，先说明检查进展',
    '请保持静默执行模式不变。', '请保留这个样例，‘只要结果’。',
    'Return a JSON object.', 'Please output code.', 'Give the final response after a status update.',
    'Support JSON only when requested.', 'Return only valid JSON files from the filter.',
    'Update the `JSON only` test.', 'No changes to the progress reports.',
  ]) assert.equal(requestsSilence(text), false, text)
})

test('DSH limits cumulative reminder text without resetting the budget after prose', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 1, cooldownSeconds: 0 }, { tiered: true, now: () => ms })
  p.startTurn('long')
  const sent = []
  for (let i = 0; i < 500; i++) {
    ms += 100000
    p.endStep('long', { hasVisibleText: i % 5 === 4 })
    const r = p.beforeStep('long')
    if (r) sent.push(r.instruction)
  }
  assert.equal(sent.length, 64)
  assert(sent.slice(4).every(text => /^(先说在做什么、做到哪了|先报当前进展)$/.test(text) && Buffer.byteLength(text) <= 34))
  assert(Buffer.byteLength(sent.join('')) <= 2048)
  assert.equal(sent.filter(x => x.includes(PROGRESS_BOUNDARIES.zh)).length, 0)
  p.startTurn('long')
  p.endStep('long', silent)
  assert.equal(p.beforeStep('long', { reminderZh: '长'.repeat(800) }), null)
  assert.equal(p.beforeStep('long').level, 1)
  p.endStep('long', silent)
  const custom = '测'.repeat(400)
  assert.equal(p.beforeStep('long', { reminderZh: custom }).instruction, custom + '\n\n' + PROGRESS_BOUNDARIES.zh)
  p.endStep('long', silent)
  assert.equal(p.beforeStep('long', { reminderZh: custom }), null)
})

test('a full byte budget closes the fast path and resets for the next user task', () => {
  const p = createProgressMiddleware({ everySteps: 1 }, { tiered: true, now: () => 0 })
  p.startTurn('cap')
  p.endStep('cap', silent)
  const fits = 'x'.repeat(2048 - Buffer.byteLength('\n\n' + PROGRESS_BOUNDARIES.zh))
  assert.equal(p.beforeStep('cap', { reminderZh: fits + 'z' }), null)
  assert.equal(p.budgetExhausted('cap'), false)
  assert.equal(Buffer.byteLength(p.beforeStep('cap', { reminderZh: fits }).instruction), 2048)
  assert.equal(p.budgetExhausted('cap'), true)
  p.endStep('cap', { hasVisibleText: true })
  p.endStep('cap', silent)
  assert.equal(p.beforeStep('cap', { cooldownSeconds: 0 }), null)
  assert.equal(p.budgetExhausted('cap'), true)
  assert.equal(p.budgetExhausted('other'), false)
  p.startTurn('cap')
  assert.equal(p.budgetExhausted('cap'), false)
  p.endStep('cap', silent)
  assert.equal(p.beforeStep('cap').level, 1)
  p.dispose('cap')
  assert.equal(p.budgetExhausted('cap'), false)
})

test('all stock tiers connect the task to a finding, lead or obstacle before continuing', () => {
  const byLevel = {
    1: /一两句正文.*解决什么问题.*已查到哪一步.*排除.*用工具/,
    2: /先发正文.*在查什么.*验证.*有依据的进展/,
    3: /当前任务目标.*线索、进展或阻碍.*别只预告下一步/,
  }
  for (const task of ['审查配置', 'Review settings']) {
    const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => 0 })
    p.startTurn('review')
    p.userMessage('review', task)
    for (let step = 1; step <= 15; step++) {
      p.endStep('review', silent)
      const reminder = p.beforeStep('review')
      if (step % 3 || step > 12) assert.equal(reminder, null)
      else {
        const cue = reminder.language === 'zh' ? byLevel[reminder.level] : /English.*(?:found, ruled out|confirmed result|what you checked)/i
        assert.match(reminder.instruction, cue)
      }
    }
  }
})

test('a silent reply to a stock cue preserves the next chance to report for both tool modes', () => {
  for (const ptc of [false, true]) {
    const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => 0 })
    p.startTurn('archive')
    const sent = []
    for (let step = 1; step <= 8; step++) {
      const cue = p.beforeStep('archive')
      if (cue) sent.push([step, cue.level, cue.trigger])
      const name = step < 4 ? 'read' : 'check'
      p.endStep('archive', { hasVisibleText: step === 7, tools: ptc ? ['run_code'] : [name] })
      if (ptc) p.ptcResult('archive', { name })
    }
    assert.deepEqual(sent, [[4, 1, 'steps'], [7, 2, 'steps'], [8, 0, 'pause']])
  }
})

test('a second stock cue leaves the final answer intact when no update was warranted', () => {
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => 0 })
  p.startTurn('archive')
  for (let i = 0; i < 6; i++) {
    if (i === 3) assert.equal(p.beforeStep('archive').level, 1)
    p.endStep('archive', { ...silent, tools: ['read'] })
  }
  const second = p.beforeStep('archive')
  assert.equal(second.level, 2)
  assert.match(second.instruction, /有依据的进展.*完成则正常答复/)
  p.endStep('archive', { hasVisibleText: true, tools: [] })
  assert.equal(p.beforeStep('archive'), null)
  p.startTurn('archive')
  assert.equal(p.beforeStep('archive'), null)
})

test('a saved Chinese length preference stays literal across read-only, mixed and escalated steps', () => {
  const custom = '只汇报核实过的结果，限 15 字。'
  const p = createProgressMiddleware({ everySteps: 1 }, { tiered: true, now: () => 0 })
  p.startTurn('custom')
  for (const tool of ['read', 'edit', 'run_code']) {
    p.endStep('custom', { ...silent, tools: [tool] })
    if (tool === 'run_code') p.ptcResult('custom', { name: 'read' })
    const reminder = p.beforeStep('custom', { reminderZh: custom })
    assert.equal(reminder.instruction, custom + '\n\n' + PROGRESS_BOUNDARIES.zh)
  }
  p.startTurn('custom')
  p.endStep('custom', { ...silent, tools: ['read'] })
  assert.match(p.beforeStep('custom').instruction, /先说在查什么.*条件或现象.*不推断测试结果/)
})

test('500 silent responses keep the same tier and time schedule in both languages', () => {
  for (const task of ['检查配置', 'Review settings']) {
    let ms = 0
    const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
    p.startTurn('long')
    p.userMessage('long', task)
    const steps = []
    let bytes = 0
    for (let step = 1; step <= 500; step++) {
      const reminder = p.beforeStep('long')
      if (reminder) {
        steps.push(step)
        bytes += Buffer.byteLength(reminder.instruction)
      }
      ms += 5000
      p.endStep('long', silent)
    }
    // Four full hints, four one-minute opportunities, then 90 s between hints.
    assert.deepEqual(steps, [4, 7, 10, 13, 25, 37, 49, 61, ...Array.from({ length: 24 }, (_, i) => 79 + 18 * i)])
    assert(bytes <= 2048)
  }
})

test('a successful PTC batch can advance the first DSH nudge but fast batches cannot immediately advance another', () => {
  const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => 0 })
  p.startTurn('ptc')
  p.endStep('ptc', silent)
  for (let i = 0; i < 20; i++) p.ptcResult('ptc')
  assert.equal(p.beforeStep('ptc'), null)
  p.endStep('ptc', silent)
  assert.equal(p.beforeStep('ptc', { enabled: false }), null)
  assert.equal(p.beforeStep('ptc', { everySteps: 7 }), null)
  assert.equal(p.beforeStep('ptc', { reminderZh: '我的提醒' }), null)
  const first = p.beforeStep('ptc')
  assert.equal(first.trigger, 'ptc')
  assert.equal(first.level, 1)
  assert.equal(first.silent, 2)
  assert.equal(p.beforeStep('ptc'), null)
  for (let i = 1; i <= 6; i++) {
    p.endStep('ptc', silent)
    for (let k = 0; k < 6; k++) p.ptcResult('ptc')
    const r = p.beforeStep('ptc')
    if (i < 6) assert.equal(r, null)
    else assert.deepEqual([r.trigger, r.level, r.silent], ['steps', 2, 8])
  }
  p.startTurn('ptc')
  p.endStep('ptc', silent)
  p.endStep('ptc', silent)
  for (let i = 0; i < 5; i++) p.ptcResult('ptc')
  assert.equal(p.beforeStep('ptc'), null)
  p.ptcResult('ptc')
  assert.equal(p.beforeStep('ptc', { everySteps: 3 }).trigger, 'ptc')
})

test('PTC never counts as a model response or overrides timing, prose or another session', () => {
  let now = 0
  const p = createProgressMiddleware({ cooldownSeconds: 0 }, { tiered: true, now: () => now })
  for (const id of ['deadline', 'reported', 'steps', 'other']) {
    p.startTurn(id)
    if (id === 'reported') p.endStep(id, { hasVisibleText: true })
    p.endStep(id, silent)
    p.endStep(id, silent)
    if (id !== 'other') for (let i = 0; i < 6; i++) p.ptcResult(id)
  }
  assert.equal(p.beforeStep('other'), null)
  assert.equal(p.beforeStep('reported'), null)
  assert.equal(p.beforeStep('steps', { everySteps: 2 }).trigger, 'steps')
  now = 90000
  assert.equal(p.beforeStep('deadline').trigger, 'time')
  const plain = createProgressMiddleware({ everySteps: 3 })
  plain.endStep('other', silent)
  plain.endStep('other', silent)
  for (let i = 0; i < 20; i++) plain.ptcResult('other')
  assert.equal(plain.beforeStep('other'), null)
})

test('one quiet continuation follows the first stock report with tools, even after a silent gap', () => {
  for (const task of ['检查配置', 'Review settings']) {
    for (const delay of [false, true]) {
      let ms = 0
      const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
      const report = { hasVisibleText: true, tools: ['run_code'] }
      p.startTurn('review')
      p.userMessage('review', task)
      for (let i = 0; i < 3; i++) p.endStep('review', silent)
      assert.equal(p.beforeStep('review').level, 1)
      if (delay) {
        p.endStep('review', silent)
        assert.equal(p.beforeStep('review'), null)
      }
      ms += 30_000
      p.endStep('review', report)
      const hint = p.beforeStep('review')
      assert.deepEqual([hint.trigger, hint.level, hint.silent], ['pause', 0, 0])
      assert.match(hint.instruction, hint.language === 'en' ? /Group similar work.*Share new findings/ : /本次提醒已结束.*同类合并.*新发现主动报/)
      assert.equal(p.beforeStep('review'), null)
      p.endStep('review', report)
      assert.equal(p.beforeStep('review'), null)
      for (let i = 0; i < 3; i++) p.endStep('review', silent)
      ms += 59_999
      assert.equal(p.beforeStep('review'), null)
      ms++
      assert.equal(p.beforeStep('review').level, 1)
      p.endStep('review', report)
      assert.equal(p.beforeStep('review'), null)
    }
  }
})

test('a pause needs a stock request, continuing tools and active cooldown', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 1 }, { tiered: true, now: () => ms })
  for (const id of ['none', 'custom', 'done', 'late', 'no cooldown', 'disabled', 'custom now', 'skipped']) {
    p.startTurn(id)
    if (id !== 'none') {
      p.endStep(id, silent)
      assert(p.beforeStep(id, id === 'custom' ? { reminderZh: '轻声提醒' } : {}))
    }
    p.endStep(id, { hasVisibleText: true, tools: id === 'done' ? [] : ['edit'] })
    if (id === 'late') ms += 60_000
    if (id === 'skipped') p.endStep(id, silent)
    const settings = { 'no cooldown': { cooldownSeconds: 0 }, disabled: { enabled: false }, 'custom now': { reminderZh: '定制' } }
    assert.equal(p.beforeStep(id, settings[id]), null, id)
  }
})

test('the quiet continuation shares both turn caps with progress reminders', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 1 }, { tiered: true, now: () => ms })
  const visible = { hasVisibleText: true, tools: ['edit'] }
  for (const id of ['count', 'bytes']) {
    p.startTurn(id)
    const sent = []
    if (id === 'bytes') {
      // Fill the entire text budget with a custom message and the next stock tier.
      p.startTurn('measure')
      p.endStep('measure', silent)
      p.beforeStep('measure')
      p.endStep('measure', silent)
      const tierTwo = p.beforeStep('measure').instruction
      const remaining = 2048 - Buffer.byteLength('\n\n' + PROGRESS_BOUNDARIES.zh + tierTwo)
      p.endStep(id, silent)
      sent.push(p.beforeStep(id, { reminderZh: 'x'.repeat(remaining) }))
    }
    p.endStep(id, silent)
    sent.push(p.beforeStep(id))
    p.endStep(id, visible)
    const hint = p.beforeStep(id)
    if (id === 'bytes') {
      const bytes = Buffer.byteLength(sent.map(r => r.instruction).join(''))
      assert.equal(bytes, 2048)
      assert.equal(hint, null)
    } else {
      assert.equal(hint.trigger, 'pause')
      sent.push(hint)
      for (let i = 0; i < 100; i++) {
        ms += 100000
        p.endStep(id, silent)
        const nudge = p.beforeStep(id)
        if (nudge) sent.push(nudge)
      }
      assert.equal(sent.length, 64)
      assert.equal(sent.filter(cue => cue.trigger === 'pause').length, 1)
      assert(Buffer.byteLength(sent.map(r => r.instruction).join('')) <= 2048)
    }
  }
})

test('read-only text follows the observed tools without changing a user override', () => {
  for (const [task, field, cue] of [['检查合并', 'reminderZh', /先说在查什么.*条件或现象.*影响.*不推断测试结果.*工具继续/], ['Review merges', 'reminderEn', /checking.*Name one item.*why it matters.*Continue with tools/i]]) {
    for (const [mode, latest, inspection] of [
      ['native', ['glob', 'read', 'grep'], true], ['native', ['write', 'read'], false],
      ['ptc', ['read', 'glob'], true], ['ptc', ['read', 'edit', 'read'], false],
      ['ptc', [], false], ['native', ['unknown'], false],
    ]) {
      const p = createProgressMiddleware({ everySteps: 2 }, { tiered: true, now: () => 0 })
      for (const id of ['built-in', 'custom']) {
        p.startTurn(id)
        p.userMessage(id, task)
        p.endStep(id, silent)
        p.endStep(id, { ...silent, tools: mode === 'ptc' ? ['run_code'] : latest })
        if (mode === 'ptc') for (const name of latest) p.ptcResult(id, { name })
        const r = p.beforeStep(id, id === 'custom' ? { [field]: 'MY TEXT' } : {})
        assert.equal(r.level, 1)
        if (id === 'custom') assert.equal(r.instruction, 'MY TEXT\n\n' + PROGRESS_BOUNDARIES[r.language])
        else assert.equal(cue.test(r.instruction), inspection)
      }
    }
  }
})

test('later reads never erase earlier work when selecting the first reporting cue', () => {
  for (const mode of ['native', 'ptc']) {
    for (const visible of [false, true]) {
      const p = createProgressMiddleware({ everySteps: 2, cooldownSeconds: 0 }, { tiered: true, now: () => 0 })
      const id = mode
      p.startTurn(id)
      p.endStep(id, { hasVisibleText: visible, tools: [mode === 'native' ? 'check' : 'run_code'] })
      if (mode === 'ptc') p.ptcResult(id, { name: 'check' })
      for (let i = 0; i < (visible ? 2 : 1); i++) p.endStep(id, { ...silent, tools: ['read'] })
      const n = p.beforeStep(id)
      assert.match(n.instruction, /解决什么问题.*已查到哪一步.*排除/)
      assert.doesNotMatch(n.instruction, /读到了什么条件|已通过/)
      p.endStep(id, { hasVisibleText: true, tools: ['read'] })
      p.endStep(id, { ...silent, tools: ['read'] })
      p.endStep(id, { ...silent, tools: ['glob'] })
      assert.match(p.beforeStep(id).instruction, /在查什么.*条件或现象/)
    }
  }
})

const receipt = '📦 [ACP] Compressed m00001–m00139 → 1 block(s), ~51324 tokens saved.] folded at 2026-12-17 09:16:54'

test('only complete standalone fold receipts are excluded from assistant prose', () => {
  const text = text => ({ type: 'text', text })
  const old = receipt.split('] folded at')[0]
  const multiple = receipt.replace('m00139', 'm00139, m00140–m00207').replace('1 block', '2 block')
  const hidden = [null, { type: 'text', text: 3 }, { type: 'reasoning', text: 'internal' }, { type: 'tool-call', name: 'read' }]
  assert.equal(hasReportedText({ content: [...hidden, text(' '), text(receipt), text(old), text(multiple)] }), false)
  assert.equal(hasReportedText({ content: [text('  ' + old + '\r\n\n' + multiple + '\n')] }), false)
  for (const report of [
    '[ACP] 已核实配置冲突。', '📦 已核对 5 个包。', '> ' + receipt, receipt.slice(0, -1),
    old + ']', old + ' 附件已保存。', '❌ [ACP] 压缩失败。', '📦 [ACP] Compressed m00001–m00002',
    receipt + '（示例）', receipt.replace('tokens saved.', 'tokens saved. Unexpected warning'),
    '检查通过。\n' + receipt, receipt + '\n还有 2 处待验证。',
  ]) assert.equal(hasReportedText({ content: [text(report)] }), true, report)
  const message = Object.freeze({ content: Object.freeze([text(receipt), text('已定位空值。'), ...hidden]) })
  assert.equal(hasReportedText(message), true)
  assert.equal(message.content[0].text, receipt)
})

test('known overlap warnings do not reset progress, even when streamed one character at a time', () => {
  const text = text => ({ type: 'text', text })
  const old = overlap.split('] folded at')[0]
  const repeated = old + '; ' + old.slice(old.indexOf('Skipped range')).replace('m00038', 'm00039')
  assert.deepEqual(foldReceipt(repeated), { skipped: 2 })
  for (const marker of [overlap, old, repeated, receipt + '\r\n' + overlap]) {
    const body = Object.freeze({ content: [text('\n' + marker + '\n')] })
    assert.equal(hasReportedText(body), false)
    assert.equal(hasReportedText({ content: [...body.content, text('已查到冲突。')] }), true)
    const chunks = marker.split('').map((text, time) => ({ type: 'text-chunks', time0: time, texts: [text] }))
    assert.equal(firstVisibleAt(chunks), undefined)
    assert.equal(firstVisibleAt([...chunks, { type: 'text-chunks', time0: 900, texts: ['\n实际进展。'] }]), 900)
  }
  for (const report of [
    '> ' + overlap, '示例：' + overlap, overlap + '。', overlap + '\n有一项失败。',
    overlap.replace('disjoint.', 'disjoint. Apply failed.'), old + '; unknown',
    overlap.replace('..', '-'), overlap.replace('disjoint.', 'disjoint'),
    overlap.replace('2 block', '0 block'), old + '] folded at 09:17:00',
  ]) {
    assert.equal(hasReportedText({ content: [text(report)] }), true, report)
    assert.equal(firstVisibleAt([{ type: 'text-chunks', time0: 12, texts: [report] }]), 12)
  }
})

test('a split fold receipt never supplies the start time of real progress', () => {
  const delta = (text, time) => ({ type: 'chunk', chunk: { type: 'text-delta', text }, time })
  for (let split = 0; split <= receipt.length; split++) {
    const chunks = [delta('  \n' + receipt.slice(0, split), 2), {
      type: 'text-chunks', time0: 5, texts: [receipt.slice(split), '\n', receipt + '\r\n'], dt: [10, 80],
    }]
    assert.equal(firstVisibleAt(chunks), undefined)
    assert.equal(firstVisibleAt([...chunks, delta('已核实。', 123)]), 123)
    assert.equal(firstVisibleAt([...chunks, delta('📦 剩两个包。', 125)]), 125)
    assert.equal(firstVisibleAt([delta('完成导入。\n', 1), ...chunks]), 1)
  }
  assert.equal(firstVisibleAt([delta(receipt + '\n有一项冲突。', 26)]), 26)
  const old = receipt.split('] folded at')[0]
  assert.equal(firstVisibleAt([delta(old, 1), delta(' 附件已保存。', 2)]), 1)
  assert.equal(firstVisibleAt([delta(old + '\n', 1), delta('状态已更新。', 25)]), 25)
  assert.equal(firstVisibleAt([delta(receipt + '\n', 2), {
    type: 'text-chunks', time0: 10, texts: [' ', '已验证。'], dt: [-1],
  }]), undefined)
  assert.equal(firstVisibleAt([delta('📦 [ACP] Compressed ', 1), delta('example', 9)]), 1)
})

test('only visible text chunks can supply a start time, including after leading whitespace', () => {
  const hidden = [
    { type: 'reasoning-chunks', time0: 1, texts: ['x'] },
    { type: 'tool-call-chunks', time0: 2, texts: ['x'] },
    { type: 'chunk', time: 3, chunk: { type: 'reasoning-delta', text: 'x' } },
    { type: 'chunk', time: 4, chunk: { type: 'text-delta', text: '  ' } },
  ]
  const blocks = { type: 'text-chunks', time0: 5, texts: [' ', '\n', '说明', '。'], dt: [5, 7, 11] }
  const single = { type: 'chunk', time: 50, chunk: { type: 'text-delta', text: '结果' } }
  assert.equal(firstVisibleAt([...hidden, blocks, single]), 17)
  assert.equal(firstVisibleAt([...hidden, single]), 50)
  assert.equal(firstVisibleAt([...hidden, { ...blocks, dt: [1, -1] }]), undefined)
  assert.equal(firstVisibleAt([...hidden, { ...blocks, dt: [] }]), undefined)
  assert.equal(firstVisibleAt([null, {}, ...hidden]), undefined)
  assert.equal(firstVisibleAt(undefined), undefined)
})

test('cooldown and fallback use the first visible time only within the current reporting interval', () => {
  for (const visibleAt of [1001, 999, 20_001, 1.5, NaN, '1001', undefined]) {
    let ms = 1000
    const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => ms })
    p.startTurn('t')
    ms = 20_000
    p.endStep('t', { hasVisibleText: true, tools: ['edit'], visibleAt })
    const since = visibleAt === 1001 ? 1001 : ms
    p.endStep('t', silent)
    ms = since + 59_999
    assert.equal(p.beforeStep('t', { everySteps: 1 }), null)
    ms++
    assert.equal(p.beforeStep('t'), null)
    ms = since + 89_999
    assert.equal(p.beforeStep('t'), null)
    ms++
    assert.equal(p.beforeStep('t').trigger, 'time')
  }
})

test('after a report a fresh PTC batch may advance one request when the cooldown has elapsed', () => {
  for (const n of [3, 6]) {
    let ms = 0
    const p = createProgressMiddleware({ everySteps: n }, { tiered: true, now: () => ms })
    const batch = count => { for (let i = 0; i < count; i++) p.ptcResult('fix', { name: 'edit' }) }
    p.startTurn('fix')
    batch(6)
    ms = 14_000
    p.endStep('fix', { hasVisibleText: true, tools: ['run_code'], visibleAt: 4000 })
    ms = 64_000
    assert.equal(p.beforeStep('fix'), null)
    p.endStep('fix', { ...silent, tools: ['run_code'] })
    batch(5)
    assert.equal(p.beforeStep('fix'), null)
    batch(1)
    ms--
    assert.equal(p.beforeStep('fix'), null)
    ms++
    for (const opt of [{ enabled: false }, { cooldownSeconds: 0 }, { cooldownSeconds: 61 }, { everySteps: 7 },
      { everySteps: 2 }, { reminderZh: '自定' }]) assert.equal(p.beforeStep('fix', opt), null)
    const first = p.beforeStep('fix')
    assert.deepEqual([first.trigger, first.level, first.silent], ['follow', 1, 1])
    assert.equal(p.beforeStep('fix'), null)
    p.endStep('fix', silent)
    batch(10)
    ms = 93_999
    assert.equal(p.beforeStep('fix'), null)
    ms++
    assert.equal(p.beforeStep('fix').trigger, 'time')
  }
})

test('a follow-up respects the one-minute floor, quiet hint, short deadlines and step priority', () => {
  for (const [cooldown, fallback, steps, delay, expected] of [
    [20, 90, 1, 59_999, null], [20, 90, 1, 60_000, 'follow'], [80, 90, 1, 79_999, null],
    [80, 90, 1, 80_000, 'follow'], [60, 45, 1, 60_000, 'time'], [60, 90, 3, 60_000, 'steps'],
    [60, 90, 0, 80_000, null],
  ]) {
    let ms = 0
    const p = createProgressMiddleware({ everySteps: 3, cooldownSeconds: cooldown, fallbackSeconds: fallback }, { tiered: true, now: () => ms })
    p.startTurn('fix')
    for (let i = 0; i < 3; i++) p.endStep('fix', silent)
    assert.equal(p.beforeStep('fix').trigger, 'steps')
    p.endStep('fix', { hasVisibleText: true, tools: ['run_code'] })
    assert.equal(p.beforeStep('fix').trigger, 'pause')
    for (let i = 0; i < 6; i++) p.ptcResult('fix', { name: 'edit' })
    for (let i = 0; i < steps; i++) p.endStep('fix', silent)
    ms += delay
    assert.equal(p.beforeStep('fix')?.trigger ?? null, expected)
  }
})

test('steady work follows elapsed time across fast calls, slow calls and batches', () => {
  for (const n of [3, 6]) {
    for (const [stepMs, width, ptc, calls, at] of [
      [1000, 1, false, 60, 60_000],
      [5000, 1, false, 12, 60_000],
      [8000, 1, false, 8, 64_000],
      [21_000, 4, false, 12, 63_000],
      [21_000, 4, true, 12, 63_000],
      [21_000, 1, false, n === 3 ? 4 : 5, n === 3 ? 84_000 : 105_000],
    ]) {
      let ms = 0
      const p = createProgressMiddleware({ everySteps: n }, { tiered: true, now: () => ms })
      p.startTurn('work')
      for (let i = 0; i < calls; i += width) {
        const tools = ptc ? ['run_code'] : Array(width).fill('read')
        p.endStep('work', { hasVisibleText: i === 0, tools })
        for (const tool of tools) p.toolCall('work', tool)
        if (ptc) for (let j = 0; j < width; j++) p.ptcResult('work', { name: 'read' })
        ms += stepMs
        const r = p.beforeStep('work')
        if (ms < at) assert.equal(r, null)
        else {
          assert.equal(ms, at)
          assert.equal(r.silent, i / width)
          if (width > 1) assert.equal(r.trigger, 'follow')
          assert.equal(p.beforeStep('work'), null)
        }
      }
    }
  }
})

test('native activity never counts PTC wrappers or crosses reporting intervals and sessions', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => ms })
  const calls = (id, name, count) => { for (let i = 0; i < count; i++) p.toolCall(id, name) }
  p.startTurn('next')
  p.startTurn('other')
  calls('next', 'read', 8)
  p.endStep('next', { hasVisibleText: true, tools: ['read'] })
  p.endStep('other', { hasVisibleText: true, tools: ['read'] })
  calls('other', 'read', 8)
  calls('next', 'read', 7)
  for (const name of ['run_code', ' ', null, undefined]) calls('next', name, 10)
  for (let i = 0; i < 5; i++) p.ptcResult('next', { name: 'read' })
  ms = 60_000
  assert.equal(p.beforeStep('other'), null)
  p.endStep('next', silent)
  assert.equal(p.beforeStep('next'), null)
  p.toolCall('next', 'edit')
  for (const opt of [{ enabled: false }, { everySteps: 7 }, { everySteps: 2 }, { cooldownSeconds: 0 },
    { cooldownSeconds: 61 }, { reminderZh: '自定文案' }]) assert.equal(p.beforeStep('next', opt), null)
  const follow = p.beforeStep('next')
  assert.deepEqual([follow.trigger, follow.silent, follow.level], ['follow', 1, 1])
  p.endStep('next', silent)
  calls('next', 'edit', 8)
  assert.equal(p.beforeStep('next'), null)
  p.endStep('next', { hasVisibleText: true, tools: ['read'] })
  p.endStep('next', silent)
  ms += 60_000
  assert.equal(p.beforeStep('next'), null)
  p.startTurn('other')
  p.endStep('other', silent)
  assert.equal(p.beforeStep('other'), null)
  p.dispose('next')
  calls('next', 'read', 8)
  assert.equal(p.beforeStep('next'), null)
})

test('native batches preserve initial silence and normal deadline priority', () => {
  for (const [n, duration, steps, expected] of [[6, 60, 2, null], [3, 60, 3, 'steps'], [6, 90, 2, 'time']]) {
    let ms = 0
    const p = createProgressMiddleware({ everySteps: n }, { tiered: true, now: () => ms })
    p.startTurn('batch')
    if (expected) p.endStep('batch', { hasVisibleText: true, tools: ['read'] })
    for (let i = 0; i < steps; i++) {
      p.endStep('batch', { hasVisibleText: false, tools: Array(8).fill('read') })
      for (let j = 0; j < 8; j++) p.toolCall('batch', 'read')
    }
    ms = duration * 1000
    assert.equal(p.beforeStep('batch')?.trigger ?? null, expected)
  }
})

test('a slow unanswered first nudge needs a new successful PTC dispatch and gets one retry', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => ms })
  p.startTurn('slow')
  p.endStep('slow', silent)
  p.endStep('slow', silent)
  for (let i = 0; i < 8; i++) p.ptcResult('slow', { name: 'read' })
  ms = 5000
  assert.equal(p.beforeStep('slow').trigger, 'ptc')
  p.endStep('slow', silent)
  ms = 50_000
  assert.equal(p.beforeStep('slow'), null)
  p.ptcResult('slow', { name: 'edit' })
  ms--
  assert.equal(p.beforeStep('slow'), null)
  ms++
  for (const opt of [{ enabled: false }, { everySteps: 7 }, { reminderZh: '自定' }]) assert.equal(p.beforeStep('slow', opt), null)
  const retry = p.beforeStep('slow')
  assert.deepEqual([retry.trigger, retry.level, retry.silent], ['slow', 2, 3])
  p.endStep('slow', silent)
  for (let i = 0; i < 10; i++) p.ptcResult('slow', { name: 'edit' })
  ms += 45_000
  assert.equal(p.beforeStep('slow'), null)
  ms += 45_000
  assert.equal(p.beforeStep('slow').trigger, 'time')
})

test('preliminary PTC reads can wait one extra response without postponing a step or time deadline', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => ms })
  for (const id of ['docs', 'mixed', 'steps', 'time']) {
    p.startTurn(id)
    p.endStep(id, silent)
    p.endStep(id, silent)
    for (let i = 0; i < 6; i++) p.ptcResult(id, { name: 'read', discovery: id !== 'mixed' || i !== 2 })
  }
  assert.equal(p.beforeStep('docs'), null)
  p.endStep('docs', silent)
  p.ptcResult('docs', { name: 'read', discovery: true })
  assert.equal(p.beforeStep('docs').trigger, 'ptc')
  assert.equal(p.beforeStep('mixed').trigger, 'ptc')
  assert.equal(p.beforeStep('steps', { everySteps: 2 }).trigger, 'steps')
  ms = 90_000
  assert.equal(p.beforeStep('time').trigger, 'time')
})

test('a second PTC batch after an ignored nudge has a separate counter and a 15s floor', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => ms })
  const batch = n => { for (let i = 0; i < n; i++) p.ptcResult('long', { name: 'edit' }) }
  p.startTurn('long')
  p.endStep('long', silent)
  p.endStep('long', silent)
  batch(12)
  ms = 32_000
  assert.equal(p.beforeStep('long').trigger, 'ptc')
  p.endStep('long', silent)
  batch(5)
  ms += 15_000
  assert.equal(p.beforeStep('long'), null)
  batch(1)
  ms--
  assert.equal(p.beforeStep('long'), null)
  ms++
  assert.equal(p.beforeStep('long', { enabled: false }), null)
  assert.equal(p.beforeStep('long', { everySteps: 7 }), null)
  assert.equal(p.beforeStep('long', { reminderZh: '我的提醒' }), null)
  const second = p.beforeStep('long')
  assert.deepEqual([second.trigger, second.level, second.silent], ['batch', 2, 3])
  assert.equal(p.beforeStep('long'), null)
  p.endStep('long', silent)
  batch(12)
  ms += 89_999
  assert.equal(p.beforeStep('long'), null)
  ms++
  assert.equal(p.beforeStep('long').trigger, 'time')
})

test('time and step deadlines take precedence and a custom first nudge cannot prime an early second', () => {
  for (const id of ['steps', 'time', 'custom', 'visible', 'new turn', 'disposed', 'slow interval', 'short interval']) {
    let ms = 0
    const n = id === 'slow interval' ? 7 : id === 'short interval' ? 2 : 3
    const p = createProgressMiddleware({ everySteps: n, cooldownSeconds: 0 }, { tiered: true, now: () => ms })
    p.startTurn(id)
    for (let i = 0; i < n; i++) p.endStep(id, silent)
    assert.equal(p.beforeStep(id, id === 'custom' ? { reminderZh: '原样保留' } : {}).trigger, 'steps')
    if (id === 'visible') p.endStep(id, { hasVisibleText: true })
    if (id === 'new turn') p.startTurn(id)
    if (id === 'disposed') p.dispose(id)
    for (let i = 0; i < (id === 'steps' ? 3 : 1); i++) p.endStep(id, silent)
    for (let k = 0; k < 6; k++) p.ptcResult(id, { name: 'edit' })
    ms = id === 'time' ? 90_000 : 30_000
    assert.equal(p.beforeStep(id)?.trigger, ['steps', 'time'].includes(id) ? id : undefined, id)
  }
})

test('replaying three slow repairs moves the reminder to a request that still used tools', () => {
  // Recorded times in ms from turn start. Each row contains request time,
  // commit time, first visible text, successful PTC operations and discovery.
  // Stop at the first changed request. Later model behavior is unknown.
  for (const { trace, rows, expected } of [
    {
      trace: 'coverage/h04',
      rows: [[9, 1478, null, 1], [1957, 2819, null, 14], [2915, 54732, null, 2], [54850]],
      expected: [[3, 'ptc', 1], [4, 'slow', 2]],
    },
    {
      trace: 'coverage/v21',
      rows: [[8, 3100, null, 2], [3688, 5498, null, 7, true], [5545, 6458, null, 8],
        [6507, 8129, 7717, 2], [8183, 50185, null, 8], [50447, 86754, null, 2], [86936]],
      expected: [[4, 'steps', 1], [5, 'pause', 0], [7, 'follow', 1]],
    },
    {
      trace: 'cadence/a17',
      rows: [[11, 1727, null, 1], [2456, 3337, null, 13], [3515, 4228, 3993, 1],
        [4372, 12864, null, 6], [74407]],
      expected: [[3, 'ptc', 1], [4, 'pause', 0], [5, 'follow', 1]],
    },
  ]) {
    let ms = 0
    const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
    const events = []
    p.startTurn(trace)
    for (const [idx, [start, commit, visibleAt, count, discovery]] of rows.entries()) {
      ms = start
      const r = p.beforeStep(trace)
      if (r) events.push([idx + 1, r.trigger, r.level])
      if (commit === undefined) break
      ms = commit
      p.endStep(trace, { hasVisibleText: visibleAt !== null, visibleAt, tools: ['run_code'] })
      for (let j = 0; j < count; j++) p.ptcResult(trace, { name: 'read', discovery })
    }
    assert.deepEqual(events, expected, trace)
  }
})

test('a long model call and stability check cannot be nudged mid-step or extend a quiet hint', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('soak')
  for (let i = 0; i < 3; i++) p.endStep('soak', silent)
  ms = 4721
  assert.equal(p.beforeStep('soak').level, 1)
  ms = 5900
  p.endStep('soak', { hasVisibleText: true, visibleAt: 5450, tools: ['run_code'] })
  assert.equal(p.beforeStep('soak').trigger, 'pause')
  for (const t of [27_200, 33_900]) {
    ms = t
    p.endStep('soak', silent)
    for (let j = 0; j < 6; j++) p.ptcResult('soak', { name: 'edit' })
    assert.equal(p.beforeStep('soak'), null)
  }
  // A single request followed by a long tool leaves no intervening pre-step.
  ms = 51_000
  p.endStep('soak', silent)
  ms = 112_207
  p.ptcResult('soak', { name: 'check' })
  const due = p.beforeStep('soak')
  assert.deepEqual([due.trigger, due.level, due.silent], ['time', 2, 3])
  assert.equal(p.beforeStep('soak'), null)
})

test('the observed long silent repair gets another chance before the final request', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('repair')
  const sent = []
  for (const [index, [t, count]] of [[10, 2], [3262, 17], [4132, 8], [36444, 2], [71064, 3], [78666, 0]].entries()) {
    ms = t
    const r = p.beforeStep('repair')
    if (r) sent.push([index + 1, r.level, r.trigger])
    p.endStep('repair', { hasVisibleText: count === 0, tools: count ? ['run_code'] : [] })
    for (let i = 0; i < count; i++) p.ptcResult('repair', { name: 'read' })
  }
  assert.deepEqual(sent, [[3, 1, 'ptc'], [4, 2, 'batch']])
})

test('DSH includes an English boundary once and preserves the cue across tiers', () => {
  const p = createProgressMiddleware({ everySteps: 1 }, { tiered: true, now: () => 0 })
  for (const task of ['Check the merge', '检查合并', 'Review the checks']) {
    p.startTurn('language')
    p.userMessage('language', task)
    for (let step = 1; step <= 3; step++) {
      p.endStep('language', { ...silent, tools: ['read'] })
      const r = p.beforeStep('language')
      assert.equal(r.level, step)
      assert.equal(r.instruction.includes(PROGRESS_BOUNDARIES.en), r.language === 'en' && step === 1)
      assert.equal(r.instruction.includes(PROGRESS_BOUNDARIES.zh), false)
      assert.equal(r.instruction.includes('English'), r.language === 'en')
    }
  }
})

test('one spaced post-report retry changes the built-in Chinese wording without spending an extra byte', () => {
  for (const [request, custom] of [['检查归档', ''], ['Review the archive', ''], ['检查归档', '自定义进展']]) {
    let ms = 0
    const p = createProgressMiddleware({ everySteps: 3, ...(custom ? { reminderZh: custom } : {}) },
      { tiered: true, now: () => ms })
    const id = 'archive'
    p.startTurn(id)
    p.userMessage(id, request)
    const sent = []
    for (let step = 1; step <= 57; step++) {
      ms = step < 5 ? step * 1000 : step < 44 ? 5000 + (step - 5) * 1400 : 65000 + (step - 44) * 1300
      const cue = p.beforeStep(id)
      if (cue) sent.push([step, cue])
      assert.equal(p.beforeStep(id), null)
      p.endStep(id, { hasVisibleText: step === 4, tools: ['run_code'] })
      p.ptcResult(id, { name: step === 34 ? 'compress' : 'read' })
    }
    assert.deepEqual(sent.filter(([, r]) => r.level).map(([n, r]) => [n, r.level, r.silent]),
      [[4, 1, 3], [44, 3, 39], custom ? [47, 3, 42] : [56, 3, 51]])
    const first = sent.at(-2)[1].instruction
    const retry = sent.at(-1)[1].instruction
    if (!custom && request.startsWith('检查')) {
      assert.match(first, /当前任务目标.*进展或阻碍/)
      assert.match(retry, /一句正文.*任务.*发现.*查到什么.*正常答复/)
      assert.equal(Buffer.byteLength(retry), Buffer.byteLength(first))
    } else assert.equal(retry, first)
    ms = custom ? 158899 : 170599
    assert.equal(p.beforeStep(id), null)
    ms++
    const later = p.beforeStep(id)
    assert.equal(later.trigger, 'time')
    if (custom) assert.equal(later.instruction, first)
    else assert.ok(Buffer.byteLength(later.instruction) <= 34)
    p.endStep(id, { hasVisibleText: true, tools: ['read'] })
    for (let step = 1; step <= 10; step++) p.endStep(id, silent)
    ms += 60000
    assert.equal(p.beforeStep(id).instruction, later.instruction)
  }
})

test('a multi-range compression receipt cannot suppress the next useful update', () => {
  const fold = '📦 [ACP] Compressed m00001–m00013, m00015–m00066 → 2 block(s), ~50601 tokens saved.] folded at 2026-12-20 02:03:58'
  const text = value => ({ type: 'text', text: value })
  assert.equal(hasReportedText({ content: [text(fold)] }), false)
  assert.equal(hasReportedText({ content: [text(fold + '\n已确认整箱数算多一箱。')] }), true)
  assert.equal(firstVisibleAt([{ type: 'text-chunks', time0: 12,
    texts: [fold.slice(0, 28), fold.slice(28), '\n', '已确认整箱数算多一箱。'], dt: [2, 2, 5] }]), 21)
})

// Desktop request starts rounded to 100 ms. The last request is the final
// answer. Fix public prose at the midpoint of its request to replay timing,
// without depending on a network call, host profile or recorded content.
test('Desktop schedules survive both tool-only compression and visible receipt lines', async () => {
  const { readFile } = await import('node:fs/promises')
  const fixtures = JSON.parse(await readFile(new URL('./fixtures/workbuddy-fold-timing.json', import.meta.url), 'utf8'))
  for (const run of fixtures) {
    const { task, requestMs, compressionRequests, progressRequests, searchesAtEnd } = run
    const firstSearch = requestMs.length - searchesAtEnd.length
    for (const visibleReceipt of [false, true]) {
      let ms = 0
      const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
      p.startTurn(task)
      p.userMessage(task, '审查这批归档。')
      const sent = []
      let bytes = 0
      for (let i = 0; i < requestMs.length; i++) {
        ms = requestMs[i]
        const step = i + 1
        const cue = p.beforeStep(task)
        if (cue) {
          sent.push([step, cue.level, cue.trigger, cue.silent])
          bytes += Buffer.byteLength(cue.instruction)
        }
        if (step === requestMs.length) break
        const compressed = compressionRequests.includes(step)
        const prose = progressRequests.includes(step)
        const content = [{ type: 'tool-call', name: 'run_code' }]
        if (compressed && visibleReceipt) content.unshift({ type: 'text', text: receipt })
        if (prose) content.unshift({ type: 'text', text: '该配置的实际值与预期不符。' })
        const visibleAt = prose ? (ms + requestMs[step]) / 2 : undefined
        ms = requestMs[step]
        p.endStep(task, { hasVisibleText: hasReportedText({ content }), tools: ['run_code'], visibleAt })
        const searches = searchesAtEnd[step - firstSearch] ?? 0
        const name = compressed ? 'compress' : searches ? 'search_context' : 'read'
        for (let n = 0; n < (searches || 1); n++) p.ptcResult(task, { name, discovery: name === 'read' })
      }
      // The warehouse retry moves, then the short reminder becomes due
      // a minute later. These are scheduling opportunities, not new prose.
      const expected = run.expectedReminders.map(cue =>
        task === 'stock' && cue[0] === 38 ? [43, 3, 'steps', 38] : cue)
      if (task === 'stock') expected.push([73, 3, 'steps', 68])
      assert.deepEqual(sent, expected, task)
      // No native replacement in this fixture. Only the first part of
      // the quiet continuation is used, saving 42 bytes over dev.1.
      assert.equal(bytes, 621)
      assert.ok(sent.length <= 8 && bytes <= 2048)
    }
  }
})

test('spacing after a report defers a fast strong retry but never delays a time deadline', () => {
  for (const n of [3, 4, 5, 6]) {
    let ms = 0
    const p = createProgressMiddleware({ everySteps: n }, { tiered: true, now: () => ms })
    for (const id of ['stock', 'short', 'off', 'changed', 'prose']) {
      p.startTurn(id)
      p.endStep(id, { hasVisibleText: true, tools: ['read'] })
      for (let i = 0; i < n * 3; i++) p.endStep(id, silent)
    }
    ms = 60_000
    for (const id of ['stock', 'short', 'off', 'changed', 'prose']) {
      assert.equal(p.beforeStep(id).level, 3)
      for (let i = 0; i < n; i++) p.endStep(id, silent)
    }
    ms += 10_000
    assert.equal(p.beforeStep('short', { fallbackSeconds: 10 }).trigger, 'time')
    assert.equal(p.beforeStep('off', { cooldownSeconds: 0 }).trigger, 'steps')
    assert.match(p.beforeStep('changed', { reminderZh: '自定义' }).instruction, /^自定义/)
    assert.equal(p.beforeStep('prose'), null)
    p.endStep('prose', { hasVisibleText: true, tools: ['read'] })
    assert.equal(p.beforeStep('prose').trigger, 'pause')
    ms = 74_999
    assert.equal(p.beforeStep('stock'), null)
    ms++
    assert.equal(p.beforeStep('stock').level, 3)
    assert.equal(p.beforeStep('stock'), null)
    assert.equal(p.beforeStep('prose'), null)
    for (let i = 0; i < n; i++) p.endStep('stock', silent)
    ms += 89_999
    assert.equal(p.beforeStep('stock'), null)
    ms++
    assert.equal(p.beforeStep('stock').trigger, 'time')
  }
})
