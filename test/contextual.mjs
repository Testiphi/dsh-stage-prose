import assert from 'node:assert/strict'
import test from 'node:test'
import { ReminderBudget } from '../core/budget.js'
import { isPlanOnly, progressIntent } from '../core/narration.js'
import { quietTask, replayQuietTask } from './fixtures/quiet-task.mjs'

const steps = rows => rows.filter(r => r.level > 0).map(r => r.step)
const before = quietTask.recorded.filter(r => r[3] > 0).map(r => r[0])
const prose = text => ({ type: 'text', text })

test('the long PTC turn keeps every progress opportunity and funds context after both ACP receipts', async () => {
  assert.equal(quietTask.steps.length, 79)
  assert.equal(quietTask.steps.flatMap(r => r[3]).length, 92)
  assert.equal(quietTask.totalMs, 1018351)
  const { rows, statics, bytes } = await replayQuietTask('.')
  assert.deepEqual(statics, [821, 293])
  assert.deepEqual(steps(rows), before)
  assert.equal(rows.length, 14)
  assert.deepEqual(rows.map(r => [r.step, r.trigger, r.level, r.acp]),
    quietTask.recorded.filter(r => r[3]).map(([step, , trigger, level, acp]) => [step, trigger, level, acp]))
  const at = step => rows.find(r => r.step === step)
  let reference = 0
  for (const [step, amount] of quietTask.recorded) {
    reference += amount
    if (at(step)) assert(at(step).bytes <= reference, 'prefix ' + step)
  }
  assert.equal(reference, 1056)
  assert(bytes < reference)
  assert.match(at(4).value, /解决什么问题.*查到哪一步/)
  assert.deepEqual(rows.filter(r => r.wording === 'retry').map(r => r.step), [7, 10, 13])
  assert.match(at(7).value, /没定论也能报线索/)
  assert.deepEqual(rows.filter(r => r.wording === 'context').map(r => r.step), [26, 40, 47, 56, 63, 77])
  assert.match(at(47).value, /在做什么.*进展到哪/)
  assert.match(at(56).value, /在查什么.*线索有什么用/)
  assert.match(at(63).value, /解决什么.*改了哪里/)
  assert.equal(at(68).value, '先报当前进展')
  assert(!at(69))
  assert.match(at(77).value, /解决什么.*别只报计划/)
  assert(rows.every(r => r.value !== '（过程提醒）'))
})

test('a forward-only sentence changes the next due wording but never the reminder clock', async () => {
  for (const everySteps of [3, 6]) {
    const plan = await replayQuietTask('.', { everySteps })
    const result = await replayQuietTask('.', { everySteps, reply: '发现两项校验不一致。下一步复核。' })
    assert.deepEqual(steps(plan.rows), steps(result.rows))
    assert.deepEqual(plan.rows.filter(x => x.step <= 68), result.rows.filter(x => x.step <= 68))
    const next = x => x.rows.find(r => r.step > 68)
    assert.equal(next(plan).step, 77)
    assert.equal(next(plan).wording, 'context')
    assert.equal(next(result).size, 18)
    assert(next(plan).at - quietTask.plan[1] >= 60_000)
    const lost = await replayQuietTask('.', { everySteps, reply: '' })
    assert.deepEqual(steps(lost.rows).filter(n => n > 68), everySteps === 3 ? [76, 79] : [76])
    assert(lost.rows.every(r => r.level > 0))
    assert(lost.rows.every(r => !r.value.includes('别只报计划')))
  }
})

test('plan hints ignore reasoning, multi-sentence evidence and unrelated long content', () => {
  const check = (...content) => isPlanOnly({ content })
  for (const line of ['接下来修正 tests/a.py 的冲突，然后运行检查。', '我将再检查配置。',
    'Next, I will rerun the tests.', 'I’ll check the remaining items.']) {
    assert(check(prose(line)), line)
  }
  assert(check(prose('接下'), prose('来再测试。'), { type: 'tool-call', name: 'test' }))
  for (const line of ['现在有 3 个测试失败。', '接下来验证。已经排除了第一项。', '下一步复验，已发现两个问题。',
    'Next, fix the three failed tests.', '接下来' + '查'.repeat(300)]) assert(!check(prose(line)), line)
  assert(!check({ type: 'reasoning', text: '接下来再验证。' }, { type: 'tool-call', name: 'read' }))
  assert(!check(prose('接下来验证。'), prose('目前还有两项失败。')))
})

test('frequency preferences preserve the PTC clock; only explicit permission lifts a stop', async () => {
  for (const edit of ['别汇报太多细节，只说关键进展。', '不用汇报每一轮，遇到风险再告诉我。',
    '不用汇报得那么细，关键节点说一下就行。', '不用汇报每一批，发现问题及时说。']) {
    const run = await replayQuietTask('.', { edits: new Map([[34, edit]]) })
    assert.deepEqual(steps(run.rows), before, edit)
  }
  for (const edit of ['你可以继续汇报进度了。', '不用再保持静默了。', '恢复阶段输出。', '继续。',
    '恢复阶段汇报，只输出 JSON。', '你可以继续汇报进度了吗？', '“你可以继续汇报进度了。”']) {
    const edits = new Map([[34, '先不要汇报进度。'], [46, '继续。'], [50, edit]])
    const run = await replayQuietTask('.', { edits })
    const after = run.rows.filter(r => r.step >= 34)
    if (['你可以继续汇报进度了。', '不用再保持静默了。', '恢复阶段输出。'].includes(edit)) {
      assert.deepEqual(after.map(r => r.step), [53, 56, 59, 63, 68, 77])
      assert.equal(after[0].trigger, 'resume')
    } else assert.deepEqual(after, [], edit)
  }
  assert.equal(progressIntent({ content: [prose('不用汇报每一轮，另外核对异常行。')] }), 'work')
})

test('only matched, committed shorter cues can fund a longer one; no refund after a stale or retired cue', () => {
  for (const mode of ['normal', 'foreign', 'retired', 'failed', 'retained', 'interrupted']) {
    const b = new ReminderBudget(1)
    const own = (seq, id) => b.observe({ type: 'user/message', surfaceOp: 'append', seq,
      data: { id, source: { kind: 'stage-prose-nudge' } } }, undefined, seq)
    const response = (seq, interrupted = false) => b.observe({ type: 'assistant/message', surfaceOp: 'append', seq,
      data: { turn: 1, step: seq, interrupted, message: { source: { kind: 'model' },
        content: [{ type: 'tool-call', name: 'run_code', id: 'tool-' + seq }] } } })
    const full = 'x'.repeat(216)
    assert(!b.reserveFollowUp(full, 'zh', 0))
    assert(b.reserve(full, 0, true))
    b.bind('a')
    own(1, 'a')
    response(2)
    const retry = b.reserveFollowUp(full, 'zh', 3)
    assert(retry && Buffer.byteLength(retry) < 216)
    b.bind('b')
    own(3, mode === 'foreign' ? 'other' : 'b')
    response(4, mode === 'interrupted')
    if (['retired', 'retained', 'failed'].includes(mode)) {
      b.observe({ type: 'user/message', seq: 5, surfaceOp: { op: 'replace' }, sourceEventSeqs: [3],
        data: { source: { kind: 'compact-checkpoint', compactionId: 'q' } } })
      b.observe({ type: 'compaction/end', seq: 6, data: { turn: 1, compactionId: 'q',
        error: mode === 'failed' ? 'failed' : undefined } }, { surface: { nodes: mode === 'retained' ? [1, 3, 5] : [1, 5] } })
    }
    const [bytes, live, slots] = [b.bytes, b.live, b.slots]
    const hint = b.reserveHint('zh', full, 100_000, [], false, false, 'regular')
    const paid = ['normal', 'failed', 'retained'].includes(mode)
    assert.equal(b.diagnostics().includes('wording=context'), paid, mode)
    assert.equal(b.bytes, bytes + Buffer.byteLength(hint))
    assert.equal(b.live, live + 1)
    assert.equal(b.slots, slots - 1)
    assert.equal(b.issued, 3)
  }
})
