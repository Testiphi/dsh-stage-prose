import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createProgressMiddleware } from '../core/progress.js'
import { divideIssue, issue4, issue6, issue7, issue8, issue9, issue10, issue11, replayIssue } from './fixtures/issue-ptc.mjs'

const progress = rows => rows.filter(r => r.level).map(r => r.step)
const text = text => ({ type: 'text', text })
const start = 1_800_000_000_000

test('dev.11 long batches after a generic request get one correction and a concrete follow-up', async () => {
  assert.deepEqual([issue11.length, issue11.flatMap(f => f.ops).length,
    issue11.filter(f => f.reply && f.call).length], [17, 105, 12])
  assert.deepEqual(issue11.filter(f => +f.row.rootError).map(f => f.step), [13])
  for (const everySteps of [3, 6]) for (const startsKnown of [true, false]) {
    const { statics, rows, carried, remaining } = await replayIssue('.', { frames: issue11, everySteps, startsKnown })
    assert.deepEqual(statics, [821, 293])
    assert.deepEqual(rows.map(r => [r.step, r.trigger, r.level, r.bytes, r.active]), [
      [4, 'time', 2, 216, 216], [5, 'time', 2, 33, 249], [7, 'time', 2, 33, 282],
    ])
    assert.deepEqual(rows.slice(1).map(r => r.value), startsKnown
      ? ['同条报发现，满45s就交回', '同条报具体对象和新发现']
      : Array(2).fill('若需工具，同条先报进展'))
    assert.deepEqual([carried, remaining], [3534, 0])
  }
})

test('dev.11 possible early exits keep Issue and PR together and preserve the failed item and retry', () => {
  for (const delay of [1930, 3868]) for (const mode of ['clock', 'bounded']) {
    const { frames, split, shift } = divideIssue(issue11, delay, mode)
    const cuts = [[2, 6], [4, 4], [4, 8], [4, 12], [6, 3], [6, 6], [6, 9]]
    if (mode === 'bounded') cuts.push([13, 4], [13, 8], [13, 12])
    assert.deepEqual(split, cuts)
    assert.equal(shift, delay * cuts.length)
    for (const n of [2, 4, 6, 13]) {
      const parts = frames.filter(f => f.original === n)
      assert.deepEqual(parts.flatMap(f => f.ops.map((_, i) => f.offset + i)), issue11[n - 1].ops.map((_, i) => i))
      if (n === 6) assert(parts.every(f => f.ops.length % 2 === 0))
    }
    assert(!frames.some(f => f.offset && f.reply))
    const failed = frames.findIndex(f => +f.row.rootError)
    assert.equal(frames[failed].original, 13)
    assert(!frames[failed].ops.at(-1).ok)
    assert.equal(frames[failed + 1].original, 14)
    assert(frames[failed + 1].ops[0].ok)
    const longest = Math.max(...frames.filter(f => f.call).map(f => f.row.toolEndMs - f.call))
    assert.equal(longest, mode === 'bounded' ? 72_036 : 178_573)
  }
})

test('a cue after step four cannot split it retroactively, and yielding alone need not shorten silence', () => {
  const gap = frames => {
    const at = frames.filter(f => f.reply && f.call).map(f => +f.row.publicMs)
    return Math.max(...at.slice(1).map((t, i) => t - at[i]))
  }
  assert.equal(gap(issue11), 180_699)
  for (const delay of [1930, 3868]) {
    const later = divideIssue(issue11, delay, 'bounded', new Set([6, 13]))
    assert.deepEqual(later.split, [[6, 3], [6, 6], [6, 9], [13, 4], [13, 8], [13, 12]])
    const prior = later.frames[3]
    assert.equal(prior.row.toolEndMs - prior.call, 162_053)
    for (const { frames } of [later, divideIssue(issue11, delay, 'bounded')]) {
      // With no additional public text, three intervening model calls
      // only lengthen the time between the original updates 13 and 14.
      assert.equal(gap(frames), 180_699 + 3 * delay)
    }
  }
})

test('dev.10 keeps both due requests and refines the first return even without a prior pacing note', async () => {
  assert.deepEqual([issue10.length, issue10.flatMap(f => f.ops).length,
    issue10.filter(f => f.reply && f.call).length], [26, 99, 22])
  const detail = issue10[4]
  assert.equal(detail.ops.length, 15)
  assert.equal(detail.ops.filter(s => s.start - detail.call >= 45_000).length, 8)
  assert.deepEqual(issue10.filter(f => +f.row.rootError).map(f => f.step), [2])
  assert.deepEqual(issue10.filter(f => f.row.foldEndMs).map(f => [f.step, +f.row.replacedThrough]), [[18, 13]])
  for (const everySteps of [3, 6]) {
    for (const startsKnown of [true, false]) {
      const { statics, rows, carried, remaining } = await replayIssue('.', { frames: issue10, everySteps, startsKnown })
      assert.deepEqual(statics, [821, 293])
      assert.deepEqual(rows.map(r => [r.step, r.trigger, r.level, r.bytes, r.active]), [
        [6, 'time', 2, 33, 33], [8, 'follow', 1, 237, 270],
      ])
      assert.equal(rows[0].value, startsKnown ? '同条报发现，满45s就交回' : '若需工具，同条先报进展')
      if (startsKnown) assert.match(rows[1].value, /刚查到什么.*同条用工具继续.*逐项等结果.*别预排.*首个未做项/)
      assert.deepEqual([carried, remaining], [3036, 0])
    }
  }
})

test('dev.10 yields at whole detail boundaries only when work has not been queued; no new prose is assumed', async () => {
  const durations = issue10.filter(f => f.call).map(f => f.row.commitMs - f.row.startMs).sort((a, b) => a - b)
  const gap = trace => {
    const at = trace.filter(f => f.reply && f.call).map(f => +f.row.publicMs)
    return Math.max(...at.slice(1).map((t, i) => t - at[i]))
  }
  const longest = frames => Math.max(...frames.filter(f => f.call).map(f => f.row.toolEndMs - f.call))
  for (const delay of [durations[12], durations[22]]) {
    const clock = divideIssue(issue10, delay, 'clock')
    assert.deepEqual(clock.split, [])
    assert.equal(longest(clock.frames), 102_055)
    const { frames, split, shift } = divideIssue(issue10, delay, 'bounded')
    assert.deepEqual(split, [[5, 7], [5, 14]])
    const detail = frames.filter(f => f.original === 5)
    assert.deepEqual(detail.map(f => [f.offset, f.ops.length, f.row.toolEndMs - f.call]), [
      [0, 7, 48_025], [7, 7, 47_023], [14, 1, 7_008],
    ])
    assert.deepEqual(detail.flatMap(f => f.ops.map((_, i) => f.offset + i)), issue10[4].ops.map((_, i) => i))
    assert.equal(longest(frames), 62_024)
    assert.equal(shift, 2 * delay + 1)
    assert.equal(gap(frames), 104_486 + shift)
    assert.deepEqual(frames.filter(f => f.row.foldEndMs).map(f => [f.step, f.row.replacedThrough]), [[20, 15]])
    assert.deepEqual(frames.filter(f => +f.row.rootError).map(f => f.step), [2])
    for (const everySteps of [3, 6]) {
      const { rows, carried } = await replayIssue('.', { frames, everySteps })
      assert.deepEqual(rows.map(r => [r.step, r.bytes]), [[7, 216], [9, 60], [10, 237]])
      assert.equal(carried, 6351)
    }
  }
})

test('dev.9 repository queries keep the original clock while the short cue loses the status label', async () => {
  assert.equal(issue9.length, 22)
  assert.equal(issue9.flatMap(f => f.ops).length, 98)
  assert.equal(issue9.filter(f => f.call && f.reply).length, 20)
  assert.deepEqual(issue9.filter(f => f.row.failedFoldEndMs).map(f => f.step), [20])
  assert.deepEqual(issue9.filter(f => f.row.foldEndMs).map(f => [f.step, +f.row.replacedThrough]), [[21, 15]])
  // Frozen public replies are evidence of the original failure, not of
  // how a new model would respond. Never edit these with the scheduler.
  assert.deepEqual(issue9.filter(f => /^单项结果/.test(f.reply)).map(f => f.step), [6, 7])
  assert.match(issue9[7].reply, /已缩至 8 个候选/)
  assert.match(issue9[16].reply, /前四版.*0\.4\.0.*0\.4\.2.*0\.5\.0.*0\.6\.0.*0\.7\.3/)
  const late = f => f.ops.filter(op => op.start - f.call >= 45_000).length
  assert.deepEqual([2, 5, 6, 7, 16, 17].map(n => late(issue9[n - 1])), [3, 7, 7, 8, 0, 0])
  for (const everySteps of [3, 6]) {
    const { rows, carried, remaining, statics } = await replayIssue('.', { frames: issue9, everySteps })
    assert.deepEqual(statics, [821, 293])
    assert.deepEqual(rows.map(r => [r.step, r.trigger, r.level, r.bytes, r.active]), [
      [5, 'pace', 0, 62, 62], [6, 'time', 2, 33, 95], [7, 'time', 2, 33, 128], [8, 'time', 2, 33, 161],
    ])
    assert.match(rows[0].value, /逐项查.*勿预排.*同项可并行.*45秒.*断点/)
    assert.equal(rows[1].value, '同条报发现，逐项等结果')
    assert(rows.slice(2).every(r => r.value === '续查同条说进展，别累加'))
    assert(!rows.some(r => /单项结果|仓库|候选|前四版/.test(r.value)))
    assert.deepEqual([carried, remaining], [2539, 0])
    const missing = await replayIssue('.', { frames: issue9, everySteps, startsKnown: false })
    assert.deepEqual(progress(missing.rows), [6, 7, 8])
    assert(!missing.rows.some(r => /逐项等结果|逐项查/.test(r.value)))
  }
})

test('checking the clock cannot undo a fan-out; waiting for whole objects preserves work and checkpoint positions', () => {
  const durations = issue9.filter(f => f.call).map(f => f.row.commitMs - f.row.startMs).sort((a, b) => a - b)
  for (const delay of [durations[10], durations[18]]) {
    const baseline = divideIssue(issue9, delay, 'clock')
    assert.deepEqual(baseline.split, [[2, 6]])
    const longest = frames => Math.max(...frames.filter(f => f.call).map(f => f.row.toolEndMs - f.call))
    assert.equal(longest(baseline.frames), 120_043)
    const { frames, split, shift } = divideIssue(issue9, delay, 'bounded')
    assert.deepEqual(split, [[2, 6], [5, 2], [6, 2], [7, 2]])
    assert.equal(longest(frames), 62_020)
    // No invented update at the extra opportunities. With fixed prose
    // the longest interval between public messages actually grows.
    const gap = trace => {
      const at = trace.filter(f => f.reply && f.call).map(f => +f.row.publicMs)
      return Math.max(...at.slice(1).map((t, i) => t - at[i]))
    }
    assert.equal(gap(issue9), 122_479)
    assert.equal(gap(frames), 122_479 + delay + 1)
    assert.equal(shift, 4 * delay + 1)
    assert.equal(frames.length, 26)
    assert.deepEqual(frames.filter(f => f.offset).map(f => [f.original, f.offset, f.ops.length, f.reply]), [
      [2, 6, 3, ''], [5, 6, 6, ''], [6, 6, 6, ''], [7, 6, 6, ''],
    ])
    assert.deepEqual(frames.filter(f => f.original >= 16 && f.original <= 18).map(f => f.ops.length), [4, 4, 3])
    assert.deepEqual(frames.filter(f => f.row.failedFoldEndMs).map(f => f.step), [24])
    assert.deepEqual(frames.filter(f => f.row.foldEndMs).map(f => [f.step, f.row.replacedThrough]), [[25, 19]])
  }
})

test('dev.8 previews the two slow loops, preserves failed results and never rewrites earlier claims', async () => {
  assert.equal(issue8.length, 30)
  assert.equal(issue8.flatMap(f => f.ops).length, 117)
  assert.equal(issue8.filter(f => f.reply && f.call).length, 19)
  assert.deepEqual(issue8.filter(f => +f.row.rootError).map(f =>
    [f.step, f.ops.length, f.ops.at(-1).ok]), [[5, 21, false], [8, 7, false]])
  assert.deepEqual(issue8.filter(f => f.row.foldEndMs).map(f => [f.step, +f.row.replacedThrough]), [[22, 15]])
  // These are the model's original assertions. They are not validated by a
  // successful subcall or by counting batches in the scheduler.
  assert.match(issue8[14].reply, /tinyfeed.*符合条件.*接下来读/)
  assert.match(issue8[26].reply, /全部 12 个归档版本/)
  for (const everySteps of [3, 6]) {
    const { rows, carried } = await replayIssue('.', { frames: issue8, everySteps })
    assert.deepEqual(rows.map(r => [r.step, r.trigger, r.bytes]), [
      [5, 'pace', 62], [9, 'time', 216], [10, 'pause', 60],
      [20, everySteps === 3 ? 'steps' : 'follow', 237], [26, 'pace', 62], [27, 'time', 33],
    ])
    assert.equal(Math.max(...rows.map(r => r.active)), 575)
    assert.equal(carried, 7969)
    for (const i of [1, 3]) assert.match(rows[i].value, /具体发现.*核对原条件.*待核.*工具汇总.*不心算.*同条调用/)
    assert.equal(rows[5].value, '同条报发现，逐项等结果')
    const missing = await replayIssue('.', { frames: issue8, everySteps, startsKnown: false })
    assert(!missing.rows.some(r => r.trigger === 'pace'))
    assert.deepEqual(missing.rows.filter(r => r.level).map(r => r.step), [9, 20, 27])
  }
})

test('returning earlier can consume a normal cue but the later archive still gets its own preview', async () => {
  for (const everySteps of [3, 6]) for (const delay of [1659, 3808]) for (const retry of [false, true]) {
    const selected = new Set(retry ? [5, 8, 26] : [5, 26])
    const { frames, split, shift } = divideIssue(issue8, delay, 'bounded', selected)
    assert.deepEqual(split, [[5, 3], [5, 5], ...(retry ? [[8, 2]] : []), [26, 4], [26, 8]])
    assert.equal(shift, delay * split.length)
    assert.deepEqual(frames.filter(f => f.original === 26).map(f => [f.offset, f.ops.length]), [[0, 4], [4, 4], [8, 3]])
    assert.equal(Math.max(...frames.filter(f => selected.has(f.original)).map(f => f.row.toolEndMs - f.call)), 62_026)
    assert.deepEqual(frames.filter(f => +f.row.rootError).map(f => [f.original, f.offset]), [[5, 15], [8, retry ? 6 : 0]])
    const { rows } = await replayIssue('.', { frames, everySteps })
    assert.deepEqual(rows.filter(r => r.trigger === 'pace').map(r => {
      const f = frames[r.step - 1]
      return [f.original, f.offset]
    }), [[5, 0], [26, 0]])
  }
})

test('dev.7 keeps the two failed roots, the real checkpoint and the mistaken archive update', async () => {
  assert.equal(issue7.length, 27)
  assert.equal(issue7.flatMap(f => f.ops).length, 136)
  assert.equal(issue7.filter(f => f.reply && f.call).length, 23)
  assert.deepEqual(issue7.filter(f => +f.row.rootError).map(f => f.step), [5, 6])
  assert.deepEqual(issue7.filter(f => f.row.failedFoldEndMs).map(f => f.step), [17, 18])
  assert.deepEqual(issue7.filter(f => f.row.foldEndMs).map(f => [f.step, +f.row.replacedThrough]), [[19, 14]])
  assert.match(issue7[23].reply, /共 13 副牌组/)
  for (const everySteps of [3, 6]) {
    const { rows, statics, carried } = await replayIssue('.', { frames: issue7, everySteps })
    assert.deepEqual(statics, [821, 293])
    assert.equal(carried, 1128 + 15 * 62)
    assert.deepEqual(rows.map(r => [r.step, r.trigger, r.level, r.bytes, r.active]),
      [[5, 'pace', 0, 62, 62], [24, 'follow', 1, 237, 237], [25, 'pause', 0, 60, 297]])
    assert.match(rows[0].value, /逐项查.*勿预排.*同项可并行.*45秒.*断点/)
    assert.match(rows[1].value, /刚核实的对象.*新发现.*实际影响.*总数和余量.*工具汇总.*没给就讲查到哪.*首个未做项逐项续查.*别从头重跑/)
    assert.doesNotMatch(rows[1].value, /[0-9]|牌组|候选|export/)
  }
})

// A test oracle from the offline mirror, never read by the plugin. Index
// candidates in search order. Each entry lists the actual dispatch order
// (activity, issues, pulls), including repeated or interrupted lookups.
const receipts = JSON.parse(readFileSync(new URL('./fixtures/issue7-checkpoints.json', import.meta.url), 'utf8'))
test('the first unfinished candidate survives partial runs, duplicate reads and a skipped item', () => {
  const order = Array.from({ length: receipts.candidateCount }, (_, i) => i + 1)
  const attempted = new Set()
  const pending = () => order.filter(id => !attempted.has(id))
  for (const [n, lookups] of Object.entries(receipts.lookups)) {
    const f = issue7[n - 1]
    assert.equal(lookups.reduce((s, [, kinds]) => s + kinds.length, 0), f.ops.length)
    assert(f.ops.every(op => op.name === 'forge'))
    // Forensic coverage only. A dispatched query in a failed root does
    // not prove that its answer ever reached the model.
    for (const [id, kinds] of lookups) {
      assert(order.includes(id))
      if ([...'aip'].every(k => kinds.includes(k))) attempted.add(id)
    }
    if (f.step === 5 || f.step === 6) assert.equal(pending()[0], lookups.at(-1)[0])
    if (f.step === 9) assert.deepEqual(pending(), [15, 16, 17, 18, 19, 20, 21])
    if (f.step === 10) {
      assert.deepEqual(pending(), [17, 18, 19, 20, 21])
      assert.equal(receipts.lookups[11][0][0], 18)
      assert.match(issue7[10].reply, /最后 4 个候选/)
    }
  }
  assert.deepEqual(pending(), [17])
})

test('a terminal cursor proves the end of the export chain but supplies no count', () => {
  let next = '0.4.0'
  const checked = new Map()
  for (const [n, results] of Object.entries(receipts.exports)) {
    const f = issue7[n - 1]
    assert.equal(results.length, f.ops.length)
    assert(f.ops.every(op => op.name === 'verify' && op.ok))
    for (const [id, cards, cursor] of results) {
      assert.equal(id, next)
      assert(!checked.has(id))
      checked.set(id, cards)
      next = cursor
    }
  }
  assert.equal(next, null)
  assert.equal(checked.size, 12)
  assert.equal([...checked.values()].reduce((a, b) => a + b), 1338)
  assert.notEqual(+issue7[23].reply.match(/共 (\d+) 副牌组/)[1], checked.size)
})

test('an early handback preserves group boundaries and cannot turn either dev.7 timeout into success', () => {
  const clock = divideIssue(issue7, 2_002, 'clock')
  assert.deepEqual(clock.split, [[2, 6]])
  assert.deepEqual(clock.frames.filter(f => +f.row.rootError).map(f => f.row.toolEndMs - f.call), [171630, 170079])
  const { frames, split, shift } = divideIssue(issue7, 2_002, 'bounded')
  assert.deepEqual(split, [[2, 6], [5, 3], [5, 5], [6, 3], [6, 5]])
  assert.equal(shift, 10_012) // five extra requests + two 1 ms overlaps
  assert.deepEqual(frames.filter(f => [5, 6].includes(f.original)).map(f =>
    [f.offset, f.ops.length, +f.row.rootError, f.row.toolEndMs - f.call]), [
    [0, 9, 0, 63574], [9, 6, 0, 58035], [15, 5, 1, 50021],
    [0, 9, 0, 65049], [9, 6, 0, 59019], [15, 5, 1, 46013],
  ])
  for (const step of [5, 6]) {
    const track = frames.filter(f => f.original === step)
    const items = receipts.lookups[step]
    const starts = track.map(f => items[f.offset / 3][0])
    assert.deepEqual(starts, step === 5 ? [1, 4, 6] : [7, 10, 12])
    assert(track.slice(1).every(f => !f.reply))
    assert.equal(items.at(-1)[1], 'ai')
  }
})

test('the dev.6 text-only stop is not a sixth progress update or the eighth reminder', async () => {
  const end = issue6.at(-1)
  assert.deepEqual(issue6.filter(f => f.reply && f.call).map(f => f.step), [1, 3, 4, 6, 7])
  assert.equal(issue6.flatMap(f => f.ops).length, 57)
  assert.deepEqual([end.step, end.stop.firstTextMs, end.stop.finishReason, !!end.call], [8, 476_140, 'stop', false])
  assert.match(end.stop.publicText, /接下来还有 3 个候选.*未核对/)
  for (const everySteps of [3, 6]) {
    const { rows, statics, carried } = await replayIssue('.', { frames: issue6, everySteps })
    assert.deepEqual(statics, [821, 293])
    assert.equal(carried, 219)
    assert.deepEqual(rows.map(r => [r.step, r.trigger, r.level, r.bytes, r.live, r.active]),
      [[6, 'pace', 0, 62, 1, 62], [8, 'time', 2, 33, 2, 95]])
    assert.equal(rows[1].value, '续查同条说进展，别累加')
  }
})

test('only limiting work before submission can split the failed dev.6 PTC batch', () => {
  const current = divideIssue(issue6, 2_499, 'clock')
  assert.deepEqual(current.split, [[7, 2]])
  assert.equal(current.frames.find(f => f.original === 6).ops.length, 25)
  const { frames, split, shift } = divideIssue(issue6, 2_499, 'bounded')
  assert.deepEqual(split, [[6, 3], [6, 5], [7, 2]])
  const parts = frames.filter(f => f.original === 6 || f.original === 7)
  assert.deepEqual(parts.map(f => [f.ops.length, f.row.toolEndMs - f.call, +f.row.rootError]), [
    [12, 66_538, 0], [8, 69_524, 0], [5, 38_028, 1], [8, 65_528, 0], [8, 74_027, 0],
  ])
  assert.deepEqual(parts.filter(f => f.reply).map(f => f.offset), [0, 0])
  assert.equal(shift, 3 * 2_499)
  assert.equal(frames.at(-1).stop, issue6.at(-1).stop)
})

test('dev.4 gets its missing deadline without losing the next real batch, checkpoint or late cue', async () => {
  assert.equal(issue4.length, 25)
  assert.equal(issue4.flatMap(f => f.ops).length, 128)
  assert.equal(+issue4[11].row.startMs - issue4[10].row.publicMs, 90_676)
  assert.equal(issue4[11].reply, '')
  for (const everySteps of [3, 6]) {
    const { rows, statics, carried, remaining } = await replayIssue('.', { everySteps, frames: issue4 })
    assert.deepEqual(statics, [821, 293])
    assert.deepEqual(progress(rows), [3, 5, 11, 12, 13, 15, 22])
    assert.deepEqual(rows.map(r => [r.step, r.active]), [
      [3, 216], [4, 276], [5, 492], [11, 729], [12, 762], [13, 795],
      [15, 828], [20, 120], [22, 153],
    ])
    assert.match(rows[0].value, /同条用工具继续.*慢查逐项等结果.*别预排.*每项查本批耗时.*满四十五秒.*结果和首个未做项.*快操作合批.*完成则答复/)
    assert.equal(rows.filter(r => r.value.includes('慢查逐项等结果')).length, 1)
    assert.deepEqual(rows.filter(r => r.value.includes('慢查逐项等待')).map(r => r.step), [4])
    assert.deepEqual(rows.slice(4, 6).map(r => [r.trigger, r.level, r.bytes]), [['time', 2, 33], ['follow', 3, 33]])
    assert.equal(carried, 8139 + 14 * 33)
    assert.equal(remaining, 5)
    // Counterfactual only: a public reply on the newly covered request.
    const frames = structuredClone(issue4)
    frames[11].reply = '这一批已核对，正在查下一批的维护记录。'
    frames[11].row.publicMs = +frames[11].row.commitMs - 10
    const answered = await replayIssue('.', { everySteps, frames })
    assert.deepEqual(progress(answered.rows), [3, 5, 11, 12, 15, 22])
    assert(!answered.rows.some(r => r.step === 13))
  }
})

test('the first request after reported PTC work obeys the original clock to the millisecond', async () => {
  for (const duration of [89_999, 90_000, 90_676, 180_000, 600_000]) {
    const frames = structuredClone(issue4.slice(0, 11))
    const previous = frames.at(-1)
    const deadline = +previous.row.publicMs + duration
    const shift = duration - 90_676
    previous.ops.at(-1).end += shift
    for (const k of ['toolEndMs', 'endMs']) previous.row[k] = +previous.row[k] + shift
    frames.push({ step: 12, ops: [], usage: {}, reply: '', row: { startMs: deadline,
      commitMs: deadline + 1, endMs: deadline + 1 } })
    const { rows } = await replayIssue('.', { frames })
    assert.deepEqual(progress(rows), duration < 90_000 ? [3, 5, 11] : [3, 5, 11, 12])
  }
})

// Route the same committed events as index.js, without a provider or a timer.
function rig({ settings = {}, stock = true, language = 'zh' } = {}) {
  let clock = start, seq = 0
  const session = { surface: { nodes: [] } }
  const p = createProgressMiddleware({ everySteps: 3, ...settings },
    { tiered: true, now: () => clock, stockGuidance: () => stock })
  const id = 'return'
  p.startTurn(id, 1)
  p.userMessage(id, language === 'zh' ? '核查两个目录。' : 'Check these directories.', 'work')
  function send(e) {
    const event = { ...e, seq: ++seq, time: clock }
    if (e.surfaceOp === 'append') session.surface.nodes.push(seq)
    p.observeBudget(id, event, session)
    const { type, data } = e
    if (type === 'assistant/message') {
      const tools = data.message.content.filter(b => b.type === 'tool-call').map(b => b.name)
      p.endStep(id, { tools, hasVisibleText: data.message.content.some(b => b.type === 'text'),
        interrupted: data.interrupted, visibleAt: data.visibleAt }, event)
    }
    if (type === 'tool/call') p.toolCall(id, data.name)
    if (type === 'tool/ptc-dispatch' && data.isError === false) p.ptcResult(id, { name: data.name })
  }
  function cue(messages, available) {
    return p.beforeStep(id, {}, available, messages)
  }
  function commit() {
    const messageId = 'hint-' + seq
    p.bindReminder(id, messageId)
    send({ type: 'user/message', surfaceOp: 'append', data: { id: messageId, source: { kind: 'stage-prose-nudge' } } })
  }
  return { cue, commit, send, user: intent => p.userMessage(id, '补充要求', intent),
    time: n => { clock = start + n }, diagnostics: () => p.budgetDiagnostics(id) }
}

function batch({ step = 1, name = 'run_code', sub = 'read', visible = true } = {}) {
  const where = { step, turn: 1 }, id = 'call-' + step
  const content = [{ type: 'tool-call', id, name }]
  if (visible) content.unshift(text('在核对目录，已查到第一组文件。'))
  return [
    { type: 'assistant/message', surfaceOp: 'append', data: { ...where, message: { source: { kind: 'model' }, content } } },
    { type: 'tool/call', data: { ...where, name, callId: id } },
    ...(name !== 'run_code' ? [] : [{ type: 'tool/ptc-dispatch', data: { rootCallId: id,
      subCallId: 'sub-' + step, name: sub, isError: false } }]),
    { type: 'tool/result', surfaceOp: 'append', data: { ...where, message: { role: 'tool', toolCallId: id,
      content: [text('ok')], isError: false } } },
  ]
}

function finish(events = batch(), options) {
  const t = rig(options)
  for (const e of events) t.send(e)
  t.time(90_000)
  return t
}

test('the same dev.6 summary needs a matching tool result to create another return opportunity', () => {
  for (const mode of ['text', 'question', 'finished', 'paired', 'failed', 'interrupted']) {
    const t = finish()
    assert.equal(t.cue().instruction, '若需工具，同条先报进展')
    t.commit()
    t.time(91_000)
    const [answer, ...events] = batch({ step: 2 })
    const summary = issue6.at(-1).stop.publicText
    answer.data.message.content[0] = text(mode === 'question' ? '是否继续核对？' :
      mode === 'finished' ? '已交付补丁。' : summary)
    if (['text', 'question', 'finished'].includes(mode)) {
      answer.data.message.content.pop()
      events.length = 0
    }
    if (mode === 'failed') events.at(-1).data.message.isError = true
    if (mode === 'interrupted') answer.data.interrupted = true
    t.send(answer)
    t.time(181_000)
    assert.equal(t.cue(), null, mode)
    events.forEach(t.send)
    const next = t.cue()
    if (mode === 'paired') {
      assert.equal(next?.instruction, '若需工具，同条先报进展')
      assert.equal(next.trigger, 'time')
      assert.equal(next.silent, 0)
      t.commit()
      assert.equal(t.cue(), null)
    } else {
      assert.equal(next, null, mode)
      assert.match(t.diagnostics(), /live=1 bytes=33/)
    }
  }
})

test('a successful native or PTC return earns one short cue, never a silent step or a reused follow-up', () => {
  for (const name of ['run_code', 'read', 'write', 'edit', 'apply_patch', 'pwsh', 'bash', 'lookup']) {
    const t = finish(batch({ name }))
    assert.equal(t.cue([], () => false), null)
    const cue = t.cue()
    assert.equal(cue.instruction, '若需工具，同条先报进展')
    assert.deepEqual([cue.trigger, cue.silent, cue.level, Buffer.byteLength(cue.instruction)], ['time', 0, 2, 33])
    assert.equal(t.cue(), null)
    t.commit()
    t.time(181_000)
    assert.equal(t.cue(), null)
    assert.match(t.diagnostics(), /live=1 bytes=33/)
  }
  const t = rig()
  const [a, b, c, d] = batch()
  for (const e of [a, b, ...Array(9).fill(c), d]) t.send(e)
  t.time(90_000)
  assert(t.cue())
  t.commit()
  for (const e of batch({ step: 2, visible: false })) t.send(e)
  for (const n of [90_001, 105_000, 150_000, 179_999]) {
    t.time(n)
    assert.equal(t.cue(), null)
  }
  t.time(180_000)
  assert.equal(t.cue().trigger, 'time')
})

test('a declaration, log-only success, empty root, mismatched result or administrative action cannot reopen the gate', () => {
  for (const edit of [
    r => { r[0].data.interrupted = true }, r => { r[0].surfaceOp = undefined },
    r => { r[0].data.message.source.kind = 'unknown' }, r => { r[0].data.turn++ },
    r => { r[0].data.message.content.pop() }, r => { r[0].data.message.content.at(-1).id = '' },
    r => r.splice(1, 1), r => r.splice(2, 1), r => r.pop(), r => { r[1].data.step++ },
    r => { r[1].data.name = 'read' }, r => { r[1].data.callId = 'unrelated' },
    r => { r[2].data.rootCallId = 'unrelated' }, r => { r[2].data.isError = true },
    r => { delete r[2].data.subCallId }, r => { r[2].data.turn = 2 }, r => { r[2].data.step = 99 },
    r => { delete r[2].data.isError }, r => { r[2].data.error = 'failed' },
    r => { r[3].surfaceOp = { op: 'replace' } }, r => { r[3].data.step++ }, r => { r[3].data.turn++ },
    r => { r[3].data.message.toolCallId = 'unrelated' }, r => { r[3].data.error = 'timeout' },
    r => { r[3].data.message.isError = true }, r => { delete r[3].data.message.isError },
    r => { r[3].data.message.content = [] }, r => { r[3].data.message.content = [text('   ')] },
    r => { r[3].data.message.content = [text('(run_code completed with no output)')] },
    r => { r.push({ type: 'compaction/start' }) }, r => { r.push({ type: 'user/message' }) },
    r => { r.push({ type: 'subagent/catalog' }) }, r => { r.push({ type: 'assistant/attempt' }) },
    r => { r.push({ type: 'turn/end' }) }, r => { r.push({ type: 'step/start' }) },
  ]) {
    const log = batch()
    edit(log)
    const t = finish(log)
    assert.equal(t.cue([], () => assert.fail('unexpected registry lookup')), null, String(edit))
  }
  for (const name of ['todo_write', 'compress', 'subagent', 'wait_agent', 'list_agents', 'send_message',
    'interrupt_agent', 'team_task_get', 'team_task_update', 'team_task_create', 'team_task_list']) {
    for (const options of [{ name }, { sub: name }]) assert.equal(finish(batch(options)).cue(), null)
  }
})

test('reports respect cooldown, steering, handoffs, timeline, language, silence and custom settings', () => {
  for (const intent of ['work', 'silence', 'resume', undefined]) {
    const t = finish()
    t.user(intent)
    assert.equal(t.cue(), null)
  }
  for (const source of [{ kind: 'unknown' }, { kind: 'user' }, ...['completed', 'error', 'cancelled'].map(
    stopReason => ({ kind: 'subagent-settled', form: 'notice', stopReason }))]) {
    assert.equal(finish().cue([{ source }]), null)
  }
  for (const settings of [{ enabled: false }, { cooldownSeconds: 100 }, { fallbackSeconds: 100 }]) {
    const t = finish(batch(), { settings })
    assert.equal(t.cue(), null)
    t.time(100_000)
    assert.equal(!!t.cue(), settings.enabled !== false)
  }
  const muted = rig()
  muted.user('silence')
  batch().forEach(muted.send)
  muted.time(96_000)
  assert.equal(muted.cue(), null)
  assert.match(finish(batch(), { language: 'en' }).cue().instruction, /in English.*\n\nReport only/)
  assert.match(finish(batch(), { settings: { reminderZh: '我的自定提醒' } }).cue().instruction, /^我的自定提醒\n\n/)
  assert.match(finish(batch(), { stock: false }).cue().instruction, /下一次调用工具前/)
  const t = rig()
  t.time(5_000)
  const log = batch()
  log[0].data.visibleAt = start
  log.forEach(t.send)
  t.time(90_000)
  assert.equal(t.cue([{ source: { kind: 'time-context', form: 'snapshot' } }]).trigger, 'time')
})

test('only a steer on the first request after an unanswered return can reuse the overdue interval', () => {
  function afterMiss({ later = false, failed = false, repeated = false } = {}) {
    const t = finish()
    assert.equal(t.cue().trigger, 'time')
    t.commit()
    t.time(95_000)
    batch({ step: 2, visible: false }).forEach(t.send)
    if (later) batch({ step: 3, visible: false }).forEach(t.send)
    for (let n = 0; n < (repeated ? 12 : 1); n++) {
      t.user('work')
      t.send({ type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' } } })
    }
    t.time(119_998)
    assert.equal(t.cue(), null)
    const events = batch({ step: later ? 4 : 3, visible: false })
    if (failed) events.at(-1).data.message.isError = true
    events.forEach(t.send)
    return t
  }
  for (const repeated of [true, false]) {
    const t = afterMiss({ repeated })
    t.time(119_999)
    assert.equal(t.cue(), null)
    t.time(120_000)
    assert.equal(t.cue([{ source: { kind: 'subagent-settled', form: 'notice', stopReason: 'completed' } }]), null)
    assert.equal(t.cue().trigger, 'steer')
    t.commit()
    t.user('work')
    assert.equal(t.cue(), null)
  }
  const later = afterMiss({ later: true })
  later.time(120_000)
  assert.equal(later.cue().trigger, 'steps')
  const failed = afterMiss({ failed: true })
  failed.time(120_000)
  assert.equal(failed.cue(), null)
})

test('the same live limits and late clock apply even for a long stream of reported results', () => {
  const t = rig()
  let last = 0
  for (let step = 1; step <= 1200; step++) {
    t.send({ type: 'step/start', data: { step, turn: 1 } })
    const events = batch({ step, name: step % 2 ? 'run_code' : 'read' })
    events.slice(0, -1).forEach(t.send)
    t.time(step * 90_000)
    assert.equal(t.cue(), null)
    t.send(events.at(-1))
    const cue = t.cue()
    if (step > 64) {
      assert.equal(cue, null)
      continue
    }
    assert.deepEqual([cue.trigger, cue.silent], ['time', 0])
    assert(Buffer.byteLength(cue.instruction) <= 33)
    t.commit()
    last = step
  }
  assert.equal(last, 64)
  assert.match(t.diagnostics(), /budget=exhausted live=64 bytes=1\d{3}/)
})
