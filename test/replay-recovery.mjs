// From the repository root: node test/replay-recovery.mjs [DEV1_DIR [CANDIDATE_DIR]] [--sweep]
// Freeze the lead session. A newly scheduled cue is NOT a predicted response.
import assert from 'node:assert/strict'
import { actual, replayHooks, tools } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const [baseline, candidate = '.'] = process.argv.slice(2).filter(arg => arg !== '--sweep')
const run = stageRun('confirm', '1.0.7-dev.1')
const { timing, recorded, boundaries } = run
assert.equal(timing.length, 103)
assert.equal(timing.flatMap(tools).length, 110)
assert.deepEqual(timing.filter(s => s.foldEndMs).map(s => +s.step), [...boundaries.keys()])
assert.deepEqual(timing.filter(s => +s.failedFold).map(s => +s.step), [35, 36, 37])
assert.equal(recorded.length, 19)
assert.equal(+recorded[7].step, 34)
const positions = rows => rows.map(r => r.n)
const progress = rows => rows.filter(r => !r.group && !r.pause)
const total = rows => rows.reduce((sum, r) => sum + r.bytes, 0)
const stage = (rows, n) => rows.find(r => r.n === n)
const later = rows => positions(progress(rows)).filter(n => n >= 48)
const summary = ({ rows, statics }) => ({
  statics, bytes: total(rows), peak: Math.max(...rows.map(r => r.active)), live: Math.max(...rows.map(r => r.live)),
  progress: positions(progress(rows)), pause: positions(rows.filter(r => r.pause)), groups: positions(rows.filter(r => r.group)),
  early: rows.filter(r => r.trigger === 'recovery').map(r => [r.n, r.bytes, r.focus || 'retry']),
  retained: positions(rows.filter(r => !r.retiredAt)),
})

// Reproduce all 19 dev.1 cues, including which exact replacements removed them.
function verifyReference(rows) {
  assert.deepEqual(rows.map(r => [r.n, r.trigger, r.level, r.mode, r.bytes, r.active, r.live]),
    recorded.map(s => [+s.step, s.trigger, +s.level, s.modeAfter, +s.bytes, +s.liveBytes, +s.liveCount]))
  for (const s of timing.filter(s => s.foldEndMs)) {
    const removed = rows.filter(r => r.retiredAt === +s.step)
    assert.equal(removed.map(r => timing[r.n - 1].ordinal).join('|'), s.removedOrdinals)
    assert.equal(total(removed), +s.returnedBytes)
  }
}

const normal = [67, 71, 75, 79, 83, 87, 91, 95]
const cases = {
  recorded: actual,
  onlyOriginalRefunds: actual,
  noRefunds: actual,
  silentAfterEight: s => +s.step <= 34 && actual(s),
  quietHandoff: s => (+s.step < 50 || +s.step > 64) && actual(s),
  quietTail: s => +s.step <= 64 && actual(s),
  respondToCues: (s, cue) => +s.step <= 64 ? actual(s) : !!cue && !cue.pause && !cue.group,
  // Leave the first 40-batch tool total at 55 and preserve the text-only final answer.
  merged: s => (+s.step < 50 || (+s.step >= 55 && +s.step < 98)) && actual(s),
  allQuiet: () => false,
}
const result = []
for (const everySteps of [3, 6]) for (const [label, visible] of Object.entries(cases)) {
  const refund = label === 'onlyOriginalRefunds' ? 'recorded' : label === 'noRefunds' ? 'none' : 'surface'
  const play = dir => replayHooks(run, dir, everySteps, visible, { refund })
  const before = baseline && await play(baseline)
  const next = await play(candidate)
  const data = summary(next)
  if (before) {
    if (label === 'recorded' && everySteps === 3) verifyReference(before.rows)
    assert.deepEqual(later(next.rows), later(before.rows), label)
    assert(data.bytes <= total(before.rows) && data.peak <= summary(before).peak)
    assert(next.statics.every((n, i) => n <= before.statics[i]))
  }
  if (label === 'recorded' || label === 'onlyOriginalRefunds') {
    assert.deepEqual(later(next.rows), everySteps === 3 ? normal : [79, 83, 91])
    if (everySteps === 3) {
      assert.deepEqual(data.progress, [4, 13, 18, 22, 24, 27, 34, 37, 41, 45, ...normal])
      assert.deepEqual(data.early, [[24, 42, 'retry'], [27, 18, 'finding']])
      assert.deepEqual(data.groups, [50, 98])
      assert.deepEqual(data.pause, [5])
      assert.equal(stage(next.rows, 37).bytes, 153)
      assert(data.bytes <= 1368 && data.peak <= 783)
      if (refund === 'surface') {
        assert.deepEqual(data.retained, [])
        assert.deepEqual([5, 24, 27, 50, 98].map(n => stage(next.rows, n).retiredAt), [18, 38, 38, 64, 101])
        for (const n of normal) assert.equal(stage(next.rows, n).bytes, +timing[n - 1].bytes)
      } else assert.deepEqual(data.retained, [24, 27, 50, 98])
    } else if (refund === 'surface') assert.deepEqual(data.groups, [50, 97])
  }
  if (label === 'noRefunds' || label === 'allQuiet') {
    assert.deepEqual(data.groups, [])
    assert.deepEqual(data.early, [])
  }
  if (label === 'quietHandoff') assert.equal(later(next.rows)[0], 58)
  if (label === 'quietTail') assert.deepEqual(later(next.rows), everySteps === 3
    ? [67, 71, 74, 77, 80, 83, 86, 89, 92, 95] : [68, 73, 78, 83, 88, 93, 99])
  if (label === 'merged' && everySteps === 3) assert.deepEqual(later(next.rows), normal)
  result.push({ everySteps, label, before: before && summary(before), after: data })
}

const start = n => +timing[n - 1].startMs
assert.equal(start(26) - start(24), 27419)
assert.equal(start(30) - start(27), 47455)
assert.equal(+timing[29].publicMs - +timing[17].publicMs, 198263)
const windows = {
  handoff: [48, 49, 50, 51, 52, 53, 55],
  late: normal,
  ending: [96, 97, 98, 99, 100, 101, 102],
}

async function variants(dir, everySteps, bits, refund) {
  const sweep = async drive => {
    const rows = []
    for (let mask = 0; mask < 2 ** bits.length; mask++) {
      const trace = await drive(s => {
        const i = bits.indexOf(+s.step)
        return i < 0 ? actual(s) : !!(mask & (1 << i))
      })
      const groups = trace.filter(r => r.group)
      assert(groups.length <= 2 && total(groups) <= 42)
      assert(groups.every(r => r.n < 103))
      assert(!groups.some(r => r.n >= 65 && r.n <= 95))
      rows.push({ late: later(trace), groups: positions(groups), bytes: total(trace) })
    }
    return rows
  }
  return replayHooks(run, dir, everySteps, actual, { sweep, refund })
}

if (process.argv.includes('--sweep')) {
  for (const refund of ['surface', 'recorded']) for (const everySteps of [3, 6]) {
    for (const [label, bits] of Object.entries(windows)) {
      const reference = baseline && await variants(baseline, everySteps, bits, refund)
      const rows = await variants(candidate, everySteps, bits, refund)
      let shifted = 0, added = 0, maxDelta = -Infinity
      for (const [i, r] of rows.entries()) {
        if (!reference) continue
        const old = reference[i]
        const id = [refund, everySteps, label, i].join('/')
        assert(r.late.length >= old.late.length, id)
        assert(old.late.every((n, j) => r.late[j] <= n), id)
        if (old.late.some((n, j) => r.late[j] !== n)) shifted++
        if (r.late.length > old.late.length) added++
        maxDelta = Math.max(maxDelta, r.bytes - old.bytes)
        assert(r.bytes <= old.bytes, id)
        if (label !== 'late' || everySteps === 6 || refund === 'recorded') assert.deepEqual(r.late, old.late, id)
      }
      result.push({ everySteps, label, refund, combinations: rows.length,
        maxBytes: Math.max(...rows.map(r => r.bytes)),
        ...(reference && { shifted, added, maxDelta }) })
    }
  }
}
console.log(JSON.stringify(result, null, 2))
