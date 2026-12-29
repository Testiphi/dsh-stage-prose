// From the repo root: node test/replay-live2.mjs [DEV1_DIR [DEV2_DIR]]
// No API calls. The recorded tool sequence and checkpoint boundaries stay fixed.
import assert from 'node:assert/strict'
import { actual, replayHooks } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const fixture = stageRun('live2', '1.0.6')
const { timing, recorded } = fixture
const [baseline, candidate = '.'] = process.argv.slice(2)
const play = (dir, speak = actual, refund = 'surface') => replayHooks(fixture, dir, 3, speak, { refund })
const requests = list => list.filter(r => !r.group && !r.pause)
const positions = list => list.map(r => r.n)
const summarize = ({ rows, statics }) => ({
  requests: positions(requests(rows)), groups: positions(rows.filter(r => r.group)),
  early: rows.filter(r => r.trigger === 'recovery').map(r => [r.n, r.bytes, r.focus || 'retry']),
  statics, bytes: rows.reduce((a, r) => a + r.bytes, 0), peak: Math.max(...rows.map(r => r.active)),
})
const candidateRun = await play(candidate)
const real = candidateRun.rows
assert.deepEqual(real.map(r => [r.n, r.trigger, r.level, r.mode, r.bytes, r.active, r.live]),
  recorded.map(s => [+s.step, s.trigger, +s.level, s.modeAfter, +s.bytes, +s.liveBytes, +s.liveCount]))
for (const s of timing.filter(s => s.foldEndMs)) {
  const removed = real.filter(r => r.retiredAt === +s.step)
  assert.equal(removed.map(r => timing[r.n - 1].ordinal).join('|'), s.removedOrdinals)
}
const uncredited = await play(candidate, actual, 'none')
const output = { steps: timing.length, dev2: summarize(candidateRun), noRefund: summarize(uncredited) }
if (baseline) output.dev1 = summarize(await play(baseline))

// Hold tool completion times and checkpoint boundaries fixed. At each actual
// evidence-backed reading update, remove later prose until the next handoff.
// The measured quantity is time to another cue, never a simulated model reply.
const t = n => +timing[n - 1].startMs
const anchors = timing.filter(s => s.grade === 'E' && +s.checkedBefore % 40 !== 0 && s.readBatches)
async function silence(dir) {
  return replayHooks(fixture, dir, 3, actual, {
    refund: 'surface',
    async sweep(drive) {
      const cases = new Map()
      for (const anchor of anchors) {
        const left = +anchor.step, right = +anchor.checkedBefore < 40 ? 40 : 80
        const inWindow = s => +s.step > left && +s.checkedBefore < right
        const rows = await drive(s => actual(s) && !inWindow(s))
        const attempts = requests(rows).filter(r => inWindow(timing[r.n - 1]))
        cases.set(left, attempts.slice(0, 3).map(r => r.n))
      }
      return cases
    },
  })
}
if (baseline) {
  const a = await silence(baseline), b = await silence(candidate)
  output.muted = [...a].map(([anchor, before]) => {
    const after = b.get(anchor)
    const sameStart = before.length > 0 && after[0] === before[0]
    const saved = i => sameStart && before[i] && after[i] ? t(before[i]) - t(after[i]) : null
    return { anchor, done: +timing[anchor - 1].checkedBefore, before, after, secondMs: saved(1), thirdMs: saved(2) }
  })
}
console.log(JSON.stringify(output, null, 2))
