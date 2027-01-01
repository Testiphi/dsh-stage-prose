// From the repository root run node test/replay-recording.mjs live4 [OLD_DIR [NEW_DIR]]
// A sanitized timing table carries its own replacement endpoints, tool
// failures and handoff positions. No actual tool output or API is needed.
import assert from 'node:assert/strict'
import { checkSections, contextualBuild, sameProgress } from './fixtures/replay-policy.mjs'
import { actual, loadRun, replayHooks, tools } from './fixtures/stage-hooks.mjs'

const [name = 'live4', old, current = '.'] = process.argv.slice(2)
assert(/^[a-z0-9-]+$/.test(name))
const recording = loadRun(name)
const { timing, recorded } = recording
const at = n => timing[n - 1]
const boundaries = new Map(), failedCalls = new Map(), handoffs = new Set(), snapshots = new Set()
const turns = []
for (const s of timing) {
  const n = +s.step
  assert.equal(Boolean(s.foldEndMs), Boolean(s.replacedThrough))
  if (s.foldEndMs) {
    assert(+s.replacedThrough <= n && !+s.failedFold)
    boundaries.set(n, +s.replacedThrough)
  }
  if (s.failedIndex !== '') {
    assert(tools(s)[+s.failedIndex])
    failedCalls.set(n, +s.failedIndex)
  }
  if (+s.handoffs) handoffs.add(n)
  if (+s.snapshot) snapshots.add(n)
  if (+s.localStep === 1) {
    assert(s.turnStartMs !== '' && +s.turn === turns.length + 1)
    turns.push(+s.turnStartMs)
  }
}
assert(turns[0] === 0 && turns.length <= 2)
const run = { ...recording, boundaries, failedCalls, handoffs, snapshots,
  legacy: '1.0.6', secondTurnMs: turns[1] }
const requests = list => list.filter(r => !r.pause && !r.group)
const steps = list => list.map(r => r.n)

async function evaluate(dir) {
  const play = (every, refund, speak = actual) => replayHooks(run, dir, every, speak, { refund })
  const fixed = await play(3, 'surface')
  const fallback = await play(3, 'none')
  const fresh = await play(6, 'surface')
  const muted = []
  for (const s of timing.filter(r => r.grade === 'E' && r.readBatches && +r.checkedBefore % 40)) {
    const stop = +s.checkedBefore < 40 ? 40 : 80
    const inside = r => r.turn === s.turn && +r.step > +s.step && +r.checkedBefore < stop
    const rows = (await play(3, 'surface', r => actual(r) && !inside(r))).rows
    const asks = requests(rows).filter(r => inside(at(r.n)))
    const [, second, third] = asks
    const wait = third ? +at(third.n).startMs - +at(second.n).commitMs : null
    assert(wait === null || wait >= 0)
    muted.push({ anchor: +s.step, late: stop === 80, wait, advanced: third?.trigger === 'recovery', rows })
  }
  // The reviewed run has eight old-batch reports after the first
  // reconciliation result. Only vary presence of public text in this replay.
  const condensed = []
  if (name === 'live4') {
    const repeats = timing.slice(94, 102)
    assert.equal(repeats.length, 8)
    assert(repeats.every(r => r.checkedBefore === '80' && r.tools === 'read' && actual(r) && !r.ask))
    for (const every of [3, 6]) {
      const base = every === 3 ? fixed : fresh
      const alt = await play(every, 'surface', r => actual(r) && !repeats.includes(r))
      assert.deepEqual(alt.rows.filter(r => r.n <= 95), base.rows.filter(r => r.n <= 95))
      condensed.push({ every, rows: alt.rows })
    }
  }
  return { fixed, fallback, fresh, muted, condensed }
}

function waits(cases) {
  const ordered = cases.filter(w => w.wait != null).map(w => w.wait).sort((a, b) => a - b)
  const n = ordered.length
  return { anchors: cases.length, third: n, advanced: cases.filter(c => c.advanced).length,
    medianWaitMs: n ? (ordered[(n - 1) >> 1] + ordered[n >> 1]) / 2 : null }
}

const result = await evaluate(current)
const { fixed, fallback, fresh, muted } = result
assert.deepEqual(fixed.rows.map(r => [r.n, r.trigger, r.level, r.mode, r.bytes, r.active, r.live]),
  recorded.map(s => [+s.step, s.trigger, +s.level, s.modeAfter, +s.bytes, +s.liveBytes, +s.liveCount]))
for (const r of fixed.rows) assert.equal(r.scoped, at(r.n).cue === 'stage')
for (const n of boundaries.keys()) {
  const removed = fixed.rows.filter(r => r.retiredAt === n)
  assert.equal(removed.map(r => at(r.n).ordinal).join('|'), at(n).removedOrdinals)
  assert.equal(removed.reduce((a, r) => a + r.bytes, 0), +at(n).returnedBytes)
}
if (old) {
  const prior = await evaluate(old)
  if (!contextualBuild(current)) assert.deepEqual(prior, result)
  else {
    checkSections(old, prior.fixed.statics)
    checkSections(current, fixed.statics)
    assert.deepEqual({ ...fixed, statics: prior.fixed.statics }, prior.fixed)
    for (const key of ['fallback', 'fresh']) sameProgress(result[key].rows, prior[key].rows, key)
    for (const key of ['muted', 'condensed']) {
      assert.equal(prior[key].length, result[key].length)
      for (const [i, { rows, ...metrics }] of result[key].entries()) {
        const { rows: before, ...previous } = prior[key][i]
        assert.deepEqual(metrics, previous)
        sameProgress(rows, before, key + ' ' + i)
      }
    }
  }
}
console.log(JSON.stringify({
  name, compared: !!old, steps: timing.length, folds: boundaries.size,
  condensed: result.condensed.map(({ every, rows }) => ({
    every, requests: steps(requests(rows).filter(r => r.n > 95)),
    bytes: rows.reduce((a, r) => a + r.bytes, 0), peak: Math.max(0, ...rows.map(r => r.active)),
  })),
  requests: steps(requests(fixed.rows)), defaultSixSteps: steps(requests(fresh.rows)),
  withoutRefunds: steps(requests(fallback.rows)),
  muted: waits(muted), late: waits(muted.filter(w => w.late)),
}, null, 2))
