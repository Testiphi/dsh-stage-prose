// Feed fixed public steps to the actual plugin hooks. The optional extension
// after step 36 is synthetic. It tests scheduling, never model compliance.
import assert from 'node:assert/strict'
import { replay } from './followup-hooks.mjs'
import { actual, replayHooks } from './stage-hooks.mjs'

const progress = r => !r.pause && !r.group
const total = 1200
const prefix = 36

function extend(run, duration, period) {
  const timing = run.timing.slice(0, prefix)
  const usage = run.usage.slice(0, prefix)
  const boundaries = new Map([...run.boundaries].filter(([n]) => n <= prefix))
  const origin = +run.timing[prefix].startMs
  let phase = +run.timing[prefix].phase
  for (let n = prefix + 1; n <= total; n++) {
    const startMs = origin + (n - prefix - 1) * duration
    const fold = period && n % period === 0
    timing.push({ turn: '1', step: n, localStep: n, phase, startMs, textChars: 0, tools: 'read',
      commitMs: startMs + 1000, endMs: startMs + duration - 300, foldEndMs: fold ? startMs + duration - 1 : '' })
    usage.push({ mainStep: n, inputTokens: 8000, cacheReadTokens: 0, cacheWriteTokens: 0 })
    if (fold) {
      boundaries.set(n, n - 3)
      phase++
    }
  }
  return { ...run, timing, usage, boundaries,
    handoffs: new Set([...run.handoffs].filter(n => n <= prefix)),
    snapshots: new Set([...run.snapshots].filter(n => n <= prefix)),
    failedCalls: new Map([...run.failedCalls].filter(([n]) => n <= prefix)) }
}

export async function comparePressure({ candidate, baseline, fixture, incoming, resume, prose }) {
  const long = []
  let stops = 0
  for (const every of [3, 6]) {
    // Remove the remainder of the prose at every possible step, once
    // with recorded refunds and once without. No changes to tool success.
    for (const refund of ['surface', 'none']) {
      const sweep = async drive => {
        const trials = []
        for (let n = resume; n <= fixture.timing.length; n++) {
          trials.push(await drive(s => +s.step < n && actual(s)))
        }
        return trials
      }
      const run = dir => replayHooks(fixture, dir, every, actual, { refund, sweep, added: incoming, prose })
      const current = await run(candidate)
      assert.deepEqual(current, await run(baseline))
      stops += current.length
    }
    // Zero means no *further* replacements. Reproduce a very long
    // silence with and without pairs of mid-turn follow-ups.
    for (const duration of [5000, 20000, 30000]) for (const period of [0, 100, 200, 300]) {
      const data = extend(fixture, duration, period)
      for (const more of [false, true]) {
        const added = new Map(incoming)
        if (more) for (let n = 125; n < total; n += 150) added.set(n, ['继续核对差异。', '检查收尾细节。'])
        const run = dir => replayHooks(data, dir, every, actual, {
          refund: 'surface', added, prose, sweep: drive => drive(actual),
        })
        const rows = await run(candidate)
        assert.deepEqual(rows, await run(baseline), [every, duration, period, more].join('/'))
        assert(!rows.some(r => added.has(r.n)))
        const cues = rows.filter(progress)
        const peak = Math.max(...rows.map(r => r.active))
        const count = Math.max(...rows.map(r => r.live))
        assert(count <= 64 && peak <= 2048)
        long.push({ every, duration, period, more, progress: cues.length,
          last: cues.at(-1).n, afterHalf: cues.filter(r => r.n > total / 2).length, count, peak })
      }
    }
  }
  assert.equal(long.length, 48)
  assert.equal(stops, 220)
  return { stops, long, turnCap: await turnCap(candidate, baseline),
    capRecovery: await capRecovery(candidate, baseline) }
}

// Earlier short turns neither donate nor consume slots in a later turn.
// A new work instruction or a mute/resume pair cannot create a 65th slot.
async function turnCap(candidate, baseline) {
  const before = [0, 3, 16]
  const follow = { 193: '补充核对另一项内容。', 198: '不要汇报进度。', 199: '恢复阶段汇报。', 213: '继续核对。' }
  const short = [[4, 1, 'steps', 237]]
  const trials = []
  for (const count of before) for (const added of [{}, follow]) {
    let at = 0
    function turn(steps, ms, inputs = {}) {
      const timing = Array.from({ length: steps }, (_, i) => [(i + 1) * ms, (i + 1) * ms + 100])
      const next = { at, timing, inputs: { 1: '核验数据。', ...inputs }, reports: [], answers: [steps] }
      at += steps * ms + 1000
      return next
    }
    const turns = Array.from({ length: count }, () => turn(5, 1000))
    turns.push(turn(240, 30000, added), turn(5, 1000))
    const run = dir => replay({ n: 3, cooldown: 60, turns }, dir)
    const current = await run(candidate)
    assert.deepEqual(current, await run(baseline))
    const rows = current.turns[count]
    assert.deepEqual(rows.map(r => r[0]), Array.from({ length: 64 }, (_, i) => 3 * (i + 1)))
    assert.equal(rows.reduce((sum, r) => sum + r[3], 0), 1920)
    for (const [i, part] of current.turns.entries()) if (i !== count) assert.deepEqual(part, short)
    trials.push({ count, steered: added === follow, last: rows.at(-1)[0], next: current.turns.at(-1)[0][0] })
  }
  return trials
}

// Vary only the end of the prefix replacement. These are simulated
// checkpoint events, not a prediction of the host's automatic selection.
async function capRecovery(candidate, baseline) {
  const trials = []
  for (const [fold, failed] of [[0, false], [194, true], [194, false], [195, false], [196, false]]) {
    const timing = Array.from({ length: 215 }, (_, i) => {
      const n = i + 1, startMs = n * 30000
      return { turn: '1', step: String(n), localStep: String(n), startMs,
        phase: Number(fold > 0 && !failed && n > fold), commitMs: startMs + 100,
        endMs: startMs + 1000, textChars: 0, tools: 'read', failedFold: Number(n === fold && failed),
        foldEndMs: n === fold && !failed ? startMs + 3000 : '' }
    })
    const data = { timing, legacy: '1.0.7', recorded: [], handoffs: new Set(),
      usage: timing.map(s => ({ mainStep: +s.step, inputTokens: 8000, cacheReadTokens: 0, cacheWriteTokens: 0 })),
      boundaries: new Map(fold && !failed ? [[fold, fold - 3]] : []) }
    const added = new Map([[193, '补充核对另一项内容。']])
    const run = async dir => (await replayHooks(data, dir, 3, () => false, { refund: 'surface', added })).rows
    const rows = await run(candidate)
    assert.deepEqual(rows, await run(baseline))
    const recovered = fold > 0 && !failed
    assert.deepEqual([rows[63].n, rows[63].live, rows[63].active], [192, 64, 1785])
    assert.equal(rows.length, recovered ? 71 : 64)
    assert.equal(rows[64]?.n, recovered ? fold + 1 : undefined)
    if (recovered) assert(rows[64].live <= 2)
    trials.push({ fold, failed, next: rows[64]?.n ?? null, count: rows.length })
  }
  return trials
}
