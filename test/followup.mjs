import assert from 'node:assert/strict'
import test from 'node:test'
import { recordings, replay } from './fixtures/followup-hooks.mjs'
import { progressIntent } from '../core/narration.js'
import { createProgressMiddleware } from '../core/progress.js'

const calls = rows => rows.filter(r => r[1]).map(r => r[0])

test('1.0.7 Web traces keep ordinary follow-ups, queues, bursts and stops intact', async () => {
  let checked = 0
  for (const run of recordings) {
    const { turns, statics } = await replay(run)
    assert.deepEqual(statics, [821, 293])
    for (const [i, row] of turns.entries()) {
      const t = run.turns[i]
      const label = run.name + ' turn ' + (i + 1)
      if (t.inputs[6]?.includes('恢复阶段汇报') && run.name !== 'ordinary107') {
        assert.deepEqual(calls(row), [6 + run.n], label)
        assert(row[0][3] <= 33)
      } else if (i === 3 && ['base107', 'ordinary107'].includes(run.name)) {
        assert.deepEqual(calls(row), [9], label)
        assert(row[0][3] <= 33)
      } else if (Object.keys(t.inputs).some(step => +step > 1 && +step < t.cues[0]?.[0])) {
        // A follow-up preceded the first cue. Keep any pauses sent before
        // a later steer in every other trace, even if they are still live.
        assert.deepEqual(row, t.cues.filter(r => r[2] !== 'pause'), label)
      } else {
        assert.deepEqual(row, t.cues, label)
      }
      checked++
    }
  }
  assert.equal(checked, 65)
})

function scenario(n, inputs, times, { reports = [], answers = [], ...settings } = {}) {
  const timing = times.map(at => [at, at + 20])
  const turn = { at: 0, inputs: { 1: '核对样本。', ...inputs }, reports, answers, timing }
  return replay({ n, cooldown: 60, turns: [turn], settings }).then(r => r.turns[0])
}
const work = '另外检查第二份文件。'
const hold = '只给最终结果。'
const resume = '更正刚才的要求，恢复阶段汇报，有新发现就告诉我。'

test('only an explicit human reversal lifts silence, after new work', async () => {
  const times = Array.from({ length: 12 }, (_, i) => i * 10_000)
  for (const input of [resume, '请恢复进度汇报。', '现在可以正常汇报进度了。',
    '取消静默。', 'Please resume progress updates.', 'Report progress again.']) {
    const rows = await scenario(3, { 1: hold, 6: input }, times)
    assert.equal(calls(rows)[0], 9, input)
    assert(rows[0][3] <= 34, input)
  }
  for (const input of ['继续', '好的，知道了。', work, '不要恢复阶段汇报。', '例子是“恢复阶段汇报”。',
    '请检查“模板，恢复阶段汇报。”这行字。', '恢复阶段汇报按钮放在哪里？', '恢复阶段汇报，仍然只输出 JSON。',
    '请把这段写入文档。\n> 恢复阶段汇报。', '请检查 \x60恢复阶段汇报\x60 这个字段。',
    'Please do not resume progress updates.', 'If needed, discuss how to resume progress reports.',
    'Resume progress updates, but return only JSON.', ['只输出 JSON。', resume], [resume, hold]]) {
    const rows = await scenario(3, { 1: '只输出 JSON。', 4: input, 8: '继续' }, times)
    assert.deepEqual(rows, [], JSON.stringify(input))
  }
})

test('new tool work can advance one stock cue, with a floor after prose or an unfinished answer', async () => {
  const times = [0, 1000, 2000, 3000, 9900, 10020, 29000, 30000, 31000, 32000, 60020]
  for (const n of [3, 6]) {
    const rows = await scenario(n, { 2: work }, times, { reports: [1] })
    assert.deepEqual(rows[0], [8, Math.min(3, Math.floor(6 / n)), 'steer', 33])
    assert.deepEqual(calls(rows).filter(k => k < 11), [8])
  }
  const answer = await scenario(3, { 2: work }, times, { answers: [1] })
  assert.deepEqual(answer[0], [6, 1, 'steer', 33])
  for (const ack of ['继续', '好的', '收到', '接着干', '现在到哪了？', 'OK', 'Go ahead', 'Continue.']) {
    const rows = await scenario(3, { 2: ack }, times, { answers: [1] })
    assert.deepEqual(calls(rows), [11], ack)
  }
  const during = await scenario(3, { 2: work }, times, { reports: [1, 4] })
  assert.deepEqual(calls(during), [])
})

test('a burst cannot postpone ordinary reminders or accelerate twice without fresh prose', async () => {
  const times = Array.from({ length: 95 }, (_, i) => i * 3_000)
  const repeated = Object.fromEntries(times.map((_, i) => [i + 1, work]).filter(([k]) => k % 2 === 0))
  const rows = await scenario(3, repeated, times, { reports: [1] })
  assert.deepEqual(rows.filter(r => r[2] === 'steer').map(r => r[0]), [11])
  assert(rows.every(r => !repeated[r[0]]))
  assert(calls(rows).length > 3)
  const speech = await scenario(3, repeated, times, { reports: [1, 11, 31, 41, 61] })
  const advances = speech.filter(r => r[2] === 'steer').map(r => times[r[0] - 1])
  assert(advances.length >= 2)
  assert(advances.slice(1).every((t, i) => t - advances[i] >= 90_000))
  assert.equal(calls(await scenario(3, { 10: work }, times, { reports: [1] }))[0], 13)
  assert.equal(calls(await scenario(3, { 20: work }, times, { reports: [1] }))[0], 21)
})

test('after eight slots a supplement can move one time-only cue, without minting slots', async () => {
  const times = Array.from({ length: 138 }, (_, i) => i * 5000)
  const regular = await scenario(3, {}, times)
  assert.deepEqual(calls(regular).slice(0, 10), [4, 7, 10, 13, 25, 37, 49, 61, 79, 97])
  const rows = await scenario(3, { 62: work, 63: work, 64: work, 74: work, 75: work, 116: work }, times)
  assert.deepEqual(calls(rows).slice(0, 8), calls(regular).slice(0, 8))
  assert.deepEqual(rows[8], [73, 3, 'steer', 33])
  assert.deepEqual(calls(rows).slice(9), [91, 109, 127])
  assert.equal(rows.filter(r => r[2] === 'steer').length, 1)
  const atDue = await scenario(3, { 62: work, 73: work }, times)
  assert.equal(calls(atDue)[8], 74)
  const lateInput = await scenario(3, { 78: work }, times)
  assert.equal(calls(lateInput)[8], 79)
})

test('repeated explicit stop and resume cannot mint a new turn budget', async () => {
  const times = Array.from({ length: 600 }, (_, i) => i * 15_000)
  const inputs = {}
  for (let i = 1; i <= times.length; i += 8) {
    inputs[i] = hold
    inputs[i + 1] = resume
  }
  const rows = await scenario(6, inputs, times)
  assert.deepEqual(calls(rows), Array.from({ length: 64 }, (_, i) => (i + 1) * 8))
  assert(rows.every(r => r[2] === 'resume' && r[3] <= 33))
  assert(rows.reduce((sum, r) => sum + r[3], 0) <= 2048)
})

test('deliberate custom reminders, longer waits and disabled settings still win', async () => {
  const times = Array.from({ length: 30 }, (_, i) => i * 5_000)
  for (const [options, first] of [
    [{ reminderZh: '按自定义规则汇报。' }, 13],
    [{ cooldownSeconds: 120 }, 25],
    [{ cooldownSeconds: 0 }, 5],
    [{ enabled: false }, undefined],
  ]) {
    const rows = await scenario(3, { 2: work }, times, { reports: [1], ...options })
    assert.equal(calls(rows)[0], first)
    assert(!rows.some(r => r[2] === 'steer'))
  }
  const longer = await scenario(3, { 62: work }, Array.from({ length: 110 }, (_, i) => i * 5000), { fallbackSeconds: 180 })
  assert(!longer.some(r => r[2] === 'steer'))
})

test('only direct instructions control the turn, with output restrictions taking precedence', () => {
  const intent = (...values) => progressIntent({ content: values.map(text => ({ type: 'text', text })) })
  for (const line of [
    '取消静默，恢复正常汇报。', '请恢复正常的阶段汇报。', '不要再静默了。', '可以继续正常汇报进度了。',
    '恢复阶段输出。', '正常汇报进度。', 'Please resume reporting progress.', 'You can give progress updates again.',
  ]) assert.equal(intent(line), 'resume', line)
  for (const line of [
    '只给最终结果。', '依然只输出 JSON 格式。', '仍然只输出代码。', '不要汇报进度。',
    '请只用 JSON 回答。', 'But still return only valid JSON.', 'Please provide JSON only.',
  ]) assert.equal(intent(resume, line), 'silence', line)
  for (const line of [
    '这个页面上有“恢复阶段汇报”的选项。', '输入以下示例。\n~~~text\n恢复阶段汇报。\n~~~',
    '复制示例。\n\x60\x60\x60text\n恢复阶段汇报。', '以下是一段引用。\n> 恢复阶段汇报。',
    '“正常汇报进度。”', '修复恢复汇报的命令。', '不要恢复汇报。', '继续。', '恢复刚才的任务。',
    '例子是 \'检查，恢复阶段汇报。\'', 'Never resume progress updates.', 'Only resume if I ask.',
  ]) assert.notEqual(intent(line), 'resume', line)
  for (const line of [work, '也要检查日期。', '补充一下，再看看锁文件。', '顺便帮我检查这个包。', 'Also verify the archive.']) {
    assert.equal(intent(line), 'work', line)
  }
})

test('only matching committed tool results advance steering, at most once per step', () => {
  const id = 'parent'
  for (const mode of ['good', 'empty', 'failed', 'wrong id', 'wrong step', 'old turn', 'non-append',
    'interrupted', 'checklist', 'compress', 'dispatch', 'child', 'partial', 'batch', 'stale']) {
    let ms = 0, seq = 0
    const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
    p.startTurn(id, 1)
    p.endStep(id, { hasVisibleText: true, tools: ['read'] })
    p.userMessage(id, work, 'work')
    function emit(type, data, append = true) {
      p.observeBudget(id, { type, seq: ++seq, data, surfaceOp: append ? 'append' : undefined })
    }
    for (let k = 1; k <= 3; k++) {
      ms = 10_000 * k
      const name = ({ checklist: 'todo_write', compress: 'compress', dispatch: 'run_code', child: 'subagent' })[mode] || 'read'
      const content = [1, 2, 3].map(i => ({ type: 'tool-call', id: k + '-' + i, name }))
      const msg = { source: { kind: 'model' }, content }
      emit('assistant/message', { message: msg, turn: 1, step: k, interrupted: mode === 'interrupted' })
      p.endStep(id, { hasVisibleText: false, tools: [name], interrupted: mode === 'interrupted' })
      if (mode === 'stale') emit('user/message', { source: { kind: 'user' } })
      if (mode === 'dispatch') {
        emit('tool/ptc-dispatch', { rootCallId: k + '-1', name: 'read', isError: false })
        continue
      }
      if ((mode === 'batch' && k > 1) || (mode === 'partial' && k === 1)) continue
      for (const c of content) {
        emit('tool/result', {
          turn: mode === 'old turn' ? 0 : 1, step: mode === 'wrong step' ? 0 : k,
          message: { toolCallId: mode === 'wrong id' ? 'else' : c.id, isError: mode === 'failed',
            content: [{ type: 'text', text: mode === 'empty' ? '(run_code completed with no output)' : 'output' }] },
        }, mode !== 'non-append')
      }
    }
    // Timeline and incoming handoffs keep priority without consuming the cue.
    assert.equal(p.beforeStep(id, {}, () => false), null)
    assert.equal(p.beforeStep(id, {}, undefined, [
      { source: { kind: 'subagent-settled', form: 'notice', stopReason: 'completed' } },
    ]), null)
    const cue = p.beforeStep(id)
    if (mode === 'good') assert.equal(cue?.trigger, 'steer')
    else {
      assert.equal(cue, null, mode)
      ms = 60_000
      assert.equal(p.beforeStep(id)?.trigger, 'steps', mode)
    }
  }
})
