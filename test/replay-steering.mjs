// node test/replay-steering.mjs [candidate-dir] [extracted-1.0.7-or-1.0.8-dev.0-dir]
// No runtime, model or API. Use fixed sanitized histories first, then add
// artificial human instructions at matching positions without moving tools.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { actual, loadRun, replayHooks } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const [candidate = '.', reference] = process.argv.slice(2)
const version = dir => JSON.parse(readFileSync(resolve(dir, 'package.json'))).version
const compareSteering = reference && version(reference) === '1.0.8-dev.0'
const legacy = '1.0.6'
const source = loadRun('live4')
const ticks = source.timing
const runs = new Map(['official', 'confirm', 'live2', 'live3'].map(name => [name, stageRun(name, legacy)]))
runs.set('live4', {
  ...source, legacy,
  boundaries: new Map(ticks.filter(s => s.foldEndMs).map(s => [+s.step, +s.replacedThrough])),
  handoffs: new Set(ticks.filter(s => +s.handoffs).map(s => +s.step)),
  snapshots: new Set(ticks.filter(s => +s.snapshot).map(s => +s.step)),
  failedCalls: new Map(ticks.filter(s => s.failedIndex !== '').map(s => [+s.step, +s.failedIndex])),
})

const progress = r => !r.pause && !r.group
const positions = rows => rows.map(r => r.n)
const total = rows => rows.reduce((sum, r) => sum + r.bytes, 0)
const cut = rows => ({ count: rows.length, bytes: total(rows) })
const summarize = all => {
  const flat = all.flat()
  return {
    cases: all.length, progress: cut(flat.filter(progress)), pause: cut(flat.filter(r => r.pause)),
    group: cut(flat.filter(r => r.group)), peak: Math.max(...flat.map(r => r.active)), total: total(flat),
  }
}
// Gaps between adjacent cues only. They can contain spontaneous speech.
// Do not cross a turn boundary or treat the final answer as a missed cue.
function gap(run, cues) {
  let max = 0
  const t = run.timing
  for (let i = 1; i < cues.length; i++) {
    const prev = t[cues[i - 1].n - 1], next = t[cues[i].n - 1]
    if (prev.turn === next.turn) max = Math.max(max, +next.startMs - +prev.startMs)
  }
  return max
}

const ordinary = [], augmented = [], metrics = []
for (const [name, run] of runs) {
  const eighth = +run.recorded.filter(s => +s.ask)[7].step
  const middle = Math.max(eighth, [...run.boundaries.keys()][1])
  const work = '补充检查第三个文件。'
  const interventions = {
    first: [[+run.recorded[0].step + 1, work]],
    recovery: [[2, '只要最终结果。'], [5, '恢复阶段汇报。']],
    burst: [[middle + 1, work], [middle + 2, '再核对运单。'], [middle + 3, work]],
    repeated: Array.from({ length: Math.floor((run.timing.length - 1) / 8) }, (_, i) => [8 * i + 2, work]),
  }
  for (const n of [3, 6]) {
    const play = async (dir, speak, added) => {
      const { rows } = await replayHooks(run, dir, n, speak, { refund: 'surface', added })
      assert(!rows.some(r => added?.has(r.n)))
      return rows
    }
    for (const [mode, speak] of Object.entries({
      recorded: actual, quiet: s => +s.step <= +run.recorded[7].step && actual(s), none: () => false,
    })) {
      const rows = await play(candidate, speak)
      if (reference) {
        const previous = await play(reference, speak)
        assert.deepEqual(rows, previous, [name, n, mode].join('/'))
      }
      ordinary.push(rows)
      const cues = rows.filter(progress)
      metrics.push({
        name, n, mode, final: cues.at(-1)?.n, afterEight: Math.max(0, cues.length - 8),
        gapFromEighthMs: gap(run, cues.slice(7)),
        gapAfterTwoFoldsMs: gap(run, cues.filter(r => r.n > [...run.boundaries.keys()][1])),
        recovery: positions(cues.filter(r => r.trigger === 'recovery')),
        handoff: positions(cues.filter(r => run.handoffs.has(r.n))),
      })
    }
    for (const instructions of Object.values(interventions)) {
      const added = new Map(instructions)
      for (const speak of [actual, (_, cue) => cue && progress(cue),
        s => +s.step <= instructions[0][0] && actual(s)]) {
        const rows = await play(candidate, speak, added)
        if (compareSteering) assert.deepEqual(rows, await play(reference, speak, added), [name, n].join('/'))
        augmented.push(rows)
      }
    }
  }
}
assert.equal(ordinary.length, 30)
assert.equal(augmented.length, 120)
console.log(JSON.stringify({
  compared: !!reference, ordinary: summarize(ordinary), augmented: summarize(augmented), metrics,
}, null, 2))
