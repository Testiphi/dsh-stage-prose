// node test/replay-ptc.mjs <unpacked dev.3> [candidate]
// A time-based sensitivity check, not an automatic batch splitter or a
// prediction of model behaviour. Keep all the real replies and tool work.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { issue, replayIssue, repeatIssue } from './fixtures/issue-ptc.mjs'
import { quietTask, replayQuietTask } from './fixtures/quiet-task.mjs'

const [base, candidate = '.'] = process.argv.slice(2)
assert(base, 'Supply an extracted 1.0.8-dev.3 package')
// Keep the historical dev.3 -> dev.4 comparison runnable as well.
const { version } = JSON.parse(readFileSync(resolve(candidate, 'package.json'), 'utf8'))
const returns = version !== '1.0.8-dev.4'
const opening = version === '1.0.8' || /^1\.0\.8-dev\.(?:[6-9]|1[0-3])$/.test(version)

// Keep exact historical comparisons, allowing only the known factory
// rewrites at the same width in the new build.
function checkText(row, previous) {
  if (row.value === previous.value) return
  assert(opening)
  assert.equal(row.level, previous.level)
  assert.equal(row.bytes ?? row.size, previous.bytes ?? previous.size)
  if (row.trigger === 'pause') {
    assert.match(previous.value, /^本次提醒已结束。同类合并/)
    assert.match(row.value, /^(?:(?:慢请求(?:分批发出，|逐组发，满)|慢查逐项等待，满)四十五秒.*(?:结果和断点|首个未做项)|本次提醒已结束。同类合并，新发现主动报)/)
    return
  }
  assert([1, 2].includes(row.level))
  assert.match(previous.value, row.level === 1 ? /先用一两句正文让用户跟上/ : /让没看到工具的人知道/)
  if (/慢操作分批发出|慢查逐项等结果/.test(row.value)) assert.match(row.value, /(?:点名对象和新发现|说说刚查到什么|说说查到什么新线索).*(?:慢操作分批发出|慢查逐项等结果).*满四十五秒.*结果和(?:断点|首个未做项)/)
  else assert.match(row.value, row.level === 1 ? /点名一个具体对象.*为何排除/ : /点名在查什么对象.*排除理由/)
}
const samples = issue.filter(s => s.call).map(s => s.row.commitMs - s.row.startMs).sort((a, b) => a - b)
const median = samples[Math.floor(samples.length / 2)]
const p90 = samples[Math.ceil(samples.length * .9) - 1]
const shape = rows => rows.map(({ value, ...row }) => row)
const sum = (items, fn) => items.reduce((n, v) => n + fn(v), 0)

// One extra return at a complete search page, repository (3 operations)
// or archived deck. Only successful, checkpointable batches are varied.
// Keep the real timeout, delays and final checkpoint; don't price a retry
// as saved. An extra request has no text and its own measured delay proxy.
function divide(threshold, delay, after) {
  const groups = new Map([[2, 1], [7, 3], [8, 3], [9, 3], [10, 1], [17, 1]])
  const frames = [], split = [], last = new Map()
  let shift = 0, longest = 0
  for (const f of issue) {
    const { row, call, step, ops } = f
    const unit = groups.get(step)
    const size = call && +row.toolEndMs - call
    const cut = unit && step > after && size > threshold ? Math.ceil(ops.length / unit / 2) * unit : 0
    const moved = t => t === '' ? '' : +t + shift
    const subcalls = list => list.map(s => ({ ...s, start: moved(s.start), end: moved(s.end) }))
    const open = { startMs: moved(row.startMs), commitMs: moved(row.commitMs),
      publicMs: moved(row.publicMs), notices: row.notices }
    if (cut) {
      assert(!+row.rootError && ops.every(s => s.ok) && cut < ops.length)
      const stop = moved(ops[cut - 1].end)
      longest = Math.max(longest, stop - moved(call))
      frames.push({ ...f, step: frames.length + 1, call: moved(call), ops: subcalls(ops.slice(0, cut)),
        row: { ...open, toolEndMs: stop, endMs: stop } })
      // Neighbouring dispatch logs sometimes overlap by one millisecond.
      shift += delay + Math.max(0, ops[cut - 1].end - ops[cut].start)
      Object.assign(open, { startMs: stop, commitMs: stop + delay, publicMs: '', notices: '' })
      split.push(step)
    }
    const root = cut ? open.commitMs : call && moved(call)
    if (unit) longest = Math.max(longest, moved(row.toolEndMs) - root)
    frames.push({ step: frames.length + 1, call: root, ops: subcalls(ops.slice(cut || 0)),
      reply: cut ? '' : f.reply, usage: cut ? {} : f.usage, row: {
        ...open, toolEndMs: moved(row.toolEndMs), endMs: moved(row.endMs), rootError: row.rootError,
        foldStartMs: moved(row.foldStartMs), failedFoldEndMs: moved(row.failedFoldEndMs),
        foldEndMs: moved(row.foldEndMs), replacedThrough: last.get(+row.replacedThrough),
      } })
    last.set(step, frames.length)
  }
  const work = f => f.ops.map(s => [s.name, s.end - s.start, s.ok])
  assert.deepEqual(frames.flatMap(work), issue.flatMap(work))
  assert.deepEqual(frames.map(r => r.reply).filter(Boolean), issue.map(r => r.reply).filter(Boolean))
  return { frames, split, shift, longest }
}

for (const everySteps of [3, 6]) {
  const quiet = await replayQuietTask(base, { everySteps })
  const current = await replayQuietTask(candidate, { everySteps })
  checkSections(base, quiet.statics)
  checkSections(candidate, current.statics)
  assert.deepEqual({ ...current, statics: quiet.statics, rows: shape(current.rows) }, { ...quiet, rows: shape(quiet.rows) })
  current.rows.forEach((r, i) => checkText(r, quiet.rows[i]))
  assert.equal(quietTask.steps.length, 79)
  // The first actual chance for adaptive advice comes on step 3. Compare
  // acting only from then on with anticipating the first slow batch.
  for (const [threshold, delay, after = 0] of [
    [Infinity, 0], [60_000, median], [60_000, p90], [60_000, median, 3], [90_000, median],
  ]) {
    const { frames, split, shift, longest } = divide(threshold, delay, after)
    for (const silent of [false, true]) {
      const play = dir => replayIssue(dir, { everySteps, silent, frames })
      const a = await play(base), b = await play(candidate)
      checkSections(base, a.statics)
      checkSections(candidate, b.statics)
      // Only the unsplit, reported 130 s batch can add a request-side cue.
      const extra = returns && !silent && !split.length ? 1 : 0
      const old = b.rows.slice(0, a.rows.length)
      assert.deepEqual(shape(a.rows), shape(old))
      assert.deepEqual(shape(b.rows.slice(a.rows.length)), extra ? [
        { step: 18, bytes: 33, level: 2, trigger: 'time', live: 6, active: 774 },
      ] : [])
      assert.equal(b.carried, a.carried + extra * 3 * 33)
      assert.equal(b.remaining, a.remaining + extra)
      const changed = old.filter((r, i) => r.value !== a.rows[i].value)
      if (opening) {
        assert(changed.filter(r => /慢操作分批发出|慢查逐项等结果/.test(r.value)).length <= 1)
        old.forEach((r, i) => checkText(r, a.rows[i]))
      } else assert(changed.length <= 1 && changed.every(r => r.value.includes('按上批耗时估算')))
      console.log(JSON.stringify({ everySteps, silent, split, delay, shift, longest, requests: frames.length,
        cues: b.rows.filter(r => r.level > 0).map(r => r.step), changed: changed.map(r => r.step),
        bytes: sum(b.rows, r => r.bytes), carried: b.carried }))
    }
  }
}

// Synthetic stress only. Replay the recorded 19 tool steps in a single
// turn, with the original failed + successful folds. Keep the last answer
// only once. After the first cycle, add a fresh instruction before a slow
// batch in each block instead of turning it into a new turn.
for (const everySteps of [3, 6]) {
  const frames = repeatIssue(issue, 5, 8)
  const steers = frames.filter(f => f.row.notices === 'user').map(f => f.step)
  for (const silent of [false, true]) {
    const play = dir => replayIssue(dir, { everySteps, silent, frames })
    const a = await play(base), b = await play(candidate)
    if (returns && !silent) {
      const extra = b.rows.filter(r => !a.rows.some(prev => prev.step === r.step))
      assert.deepEqual(extra.map(r => [r.step, r.trigger, r.bytes]), [18, 37, 56, 75, 94].map(
        n => [n, 'time', n === 18 ? 33 : 18]))
      // A new cue can move the 33/18-byte refresh boundary. No original
      // deadline, trigger, escalation or handoff is allowed to disappear.
      for (const r of a.rows) {
        const current = b.rows.find(item => item.step === r.step)
        assert.deepEqual([current.trigger, current.level], [r.trigger, r.level])
        if (current.bytes !== r.bytes) assert.deepEqual([r.bytes, current.bytes], [33, 18])
        else if (r.step !== 3 || opening) checkText(current, r)
      }
      assert.equal(b.carried, 22920)
      assert.equal(b.remaining, 1)
    } else {
      assert.deepEqual(shape(a.rows), shape(b.rows))
      if (opening) b.rows.forEach((r, i) => checkText(r, a.rows[i]))
      else assert.deepEqual(a.rows.slice(1), b.rows.slice(1))
      assert.equal(a.carried, b.carried)
      assert.equal(a.remaining, b.remaining)
    }
    const cues = b.rows.filter(r => r.level).map(r => r.step)
    const following = steers.map(x => cues.find(n => n > x))
    assert(steers.every(n => !cues.includes(n)))
    assert.deepEqual(following, steers.map(n => n + 1))
    assert(cues.slice(8).some(n => n > frames.length / 2))
    // The confirmed return now covers the last long batch in either variant.
    assert.equal(cues.at(-1), frames.length - (silent || returns ? 2 : 10))
    console.log(JSON.stringify({ stress: true, everySteps, silent, requests: frames.length, steers, following,
      cues: cues.length, afterEight: cues.length - 8, secondHalf: cues.filter(n => n > frames.length / 2).length,
      last: cues.at(-1), peak: Math.max(...b.rows.map(r => r.active)) }))
  }
}
