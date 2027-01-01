// Offline DSH hook replay. From the repository root:
// node test/replay-stages.mjs [BASELINE_DIR [CANDIDATE_DIR]] [--sweep]
// Use 1.0.8-dev.2 for the contextual comparison, 1.0.7-dev.0 for the old sweep.
// Inputs contain timing and event categories, not model text or tool payloads.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { actual, replayHooks, settings, tools } from './fixtures/stage-hooks.mjs'
import { checkSections, contextualBuild, sameProgress } from './fixtures/replay-policy.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const exhaustive = process.argv.includes('--sweep')
const [baseline, candidate = '.'] = process.argv.slice(2).filter(arg => arg !== '--sweep')
const legacy = JSON.parse(readFileSync(resolve(candidate, 'package.json'), 'utf8')).version === '1.0.7-dev.1'
const contextual = contextualBuild(candidate)
const run = stageRun('official', '1.0.7-dev.0')
const { timing, recorded } = run
assert.equal(timing.length, 74)
assert.equal(timing.flatMap(tools).length, 85)
assert.equal(timing.filter(s => s.foldEndMs).length, 17)
assert.equal(timing.filter(s => +s.failedFold).length, 3)
assert.equal(+recorded[7].step, 27)
assert.equal(+timing[49].localStep, 1)
const lateReports = timing.slice(27, 48).filter(s => +s.textChars > 0).map(s => +s.step)
assert.deepEqual(lateReports, [31, 35, 39, 41, 43, 48])
assert(timing.slice(63).every(s => +s.publicMs > 0 && +s.textChars > 0))
assert(timing.slice(64).every(s => !s.cue))

async function replay(dir, everySteps, speak, mode) {
  if (!mode) return replayHooks(run, dir, everySteps, speak)
  const sweep = async drive => {
    if (mode === 'first') {
      // Keep the eighth dynamic message and its reply. Vary all six
      // later reports in this turn, excluding the text-only turn end.
      const variants = []
      for (let mask = 0; mask < 2 ** lateReports.length; mask++) {
        const rows = await drive(s => {
          const bit = lateReports.indexOf(+s.step)
          return bit < 0 ? actual(s) : !!(mask & (1 << bit))
        })
        variants.push(rows.filter(r => r.n > 27 && r.n < 49))
      }
      return variants
    }
    if (mode === 'tail') {
      // Turn 2 is a fresh budget. Keep its first 15 steps fixed, then
      // enumerate every subset of the ten unsolicited reports (65–74).
      const tails = []
      for (let mask = 0; mask < 1024; mask++) {
        const rows = await drive(s => +s.step < 65 ? actual(s) : !!(mask & (1 << (+s.step - 65))), 49)
        tails.push(rows.filter(r => r.n >= 65))
      }
      return tails
    }
  }
  const first = mode === 'first' && contextualBuild(dir)
  const onCue = (n, text) => {
    if (first && n === 31) assert.equal(text, '先报一项新发现，不累加')
  }
  return replayHooks(run, dir, everySteps, speak, { sweep, onCue })
}

const progress = cue => !!cue && !cue.pause && !cue.group
const cases = {
  recorded: actual,
  // Replay the same time and work even if the final burst stops.
  quietTail: s => +s.step <= 64 && actual(s),
  promptedTail: (s, cue) => +s.step <= 64 ? actual(s) : progress(cue),
  missedAfterEight: s => (+s.step <= 27 || +s.turn === 2) && actual(s),
  allQuiet: () => false,
}
const schedule = r => [r.n, r.trigger, r.level, r.mode, r.live]
const stats = ({ rows, statics }) => ({
  statics, bytes: rows.reduce((sum, r) => sum + r.bytes, 0), peak: Math.max(...rows.map(r => r.active)),
  progress: rows.filter(progress).map(r => r.n), pause: rows.filter(r => r.pause).map(r => r.n),
  scoped: rows.filter(r => r.scoped).map(r => r.n), focus: rows.filter(r => r.focus).map(r => [r.n, r.focus]),
})
const results = []
for (const everySteps of [3, 6]) for (const [label, speak] of Object.entries(cases)) {
  const before = baseline ? await replay(baseline, everySteps, speak) : null
  const after = await replay(candidate, everySteps, speak)
  if (label === 'recorded' && everySteps === 3) {
    const expected = recorded.map(s => [+s.step, s.trigger, +s.level, s.modeAfter, +s.liveCount])
    // This reply follows two confirmed misses. The old pause at 11
    // survives through request 15, then the same checkpoint removes it.
    const expectedNow = contextual ? expected.filter(([n]) => n !== 11)
      .map(([n, trigger, level, mode, live]) => [n, trigger, level, mode, n === 15 ? live - 1 : live]) : expected
    assert.deepEqual(after.rows.map(schedule), expectedNow)
    const observed = stats(after)
    assert.deepEqual(observed.scoped, contextual ? [35, 39] : [31, 35, 39])
    if (contextual) assert.equal(after.rows.find(r => r.n === 31).bytes, 33)
    assert(observed.bytes <= 1854 && observed.peak <= 804)
    assert(after.statics[0] <= 921 && after.statics[1] <= 299)
    if (before && !contextual) assert.deepEqual(before.rows.map(r => [...schedule(r), r.bytes, r.active]),
      recorded.map((s, i) => [...expected[i], +s.bytes, +s.liveBytes]))
  }
  const accelerated = !legacy && label === 'missedAfterEight' && everySteps === 3
  if (before && contextual) {
    // Compare dev.3 to dev.2. Older experiments compare dev.1 to dev.0.
    sameProgress(after.rows, before.rows, label)
    checkSections(baseline, before.statics)
    checkSections(candidate, after.statics)
  } else if (before) {
    const unchanged = rows => rows.filter(r => !accelerated || r.n < 38 || r.n >= 50)
    assert.deepEqual(unchanged(after.rows).map(schedule), unchanged(before.rows).map(schedule), label)
    assert.deepEqual(unchanged(after.rows).map(r => [r.silent, r.focus]), unchanged(before.rows).map(r => [r.silent, r.focus]))
    assert(after.statics.every((v, i) => v <= before.statics[i]))
    assert(stats(after).peak <= stats(before).peak)
    assert(stats(after).bytes <= stats(before).bytes)
    for (const [i, r] of unchanged(after.rows).entries()) {
      const previous = unchanged(before.rows)[i]
      assert(r.bytes <= previous.bytes && r.active <= previous.active, label + ' step ' + r.n)
    }
  }
  const summary = stats(after)
  if (label === 'quietTail' || label === 'promptedTail') {
    const expected = everySteps === 6 ? [68, 73] : label === 'quietTail' ? [68, 71, 74] : [68, 72]
    assert.deepEqual(summary.progress.filter(n => n > 64), expected)
  }
  if (label === 'missedAfterEight' && everySteps === 3) {
    if (accelerated) {
      // Advance the first recovery only. The old last reminder fell on
      // step 49, which was a text-only end. Keep every later opportunity.
      const window = after.rows.filter(r => r.n >= 38 && r.n < 50)
      assert.deepEqual(window.map(r => [r.n, r.trigger, r.bytes]), [
        [38, 'recovery', 18], [41, 'steps', 18], [44, 'steps', 18], [47, 'steps', 18],
      ])
      assert.deepEqual(summary.focus, [[38, 'finding']])
      if (before && !contextual) assert.deepEqual(stats(before).focus, [[39, 'finding'], [45, 'finding'], [49, 'dispatch']])
    } else assert.deepEqual(summary.focus, [[39, 'finding'], [45, 'finding'], [49, 'dispatch']])
  }
  results.push({ everySteps, label, before: before && stats(before), after: summary })
}
function compareWindow(rows, before, name) {
  if (!before) return
  if (contextual) {
    assert.deepEqual(rows.filter(progress).map(r => r.n), before.filter(progress).map(r => r.n), name)
    assert(rows.every(r => r.active <= 2048 && r.live <= 64))
    return
  }
  if (!legacy) {
    // A recovery can move the following wait. Match every old opportunity
    // in order, never later, with at most one extra compact intervention.
    assert(rows.length >= before.length && rows.length <= before.length + 1, name)
    for (const [i, old] of before.entries()) assert(rows[i].n <= old.n, name)
    const bytes = list => list.reduce((sum, r) => sum + r.bytes, 0)
    assert(bytes(rows) <= bytes(before) + 42, name)
    return
  }
  const schedule = list => list.map(r => [r.n, r.pause, r.live])
  assert.deepEqual(schedule(rows), schedule(before), name)
  for (const [i, r] of rows.entries()) {
    assert(r.bytes <= before[i].bytes && r.active <= before[i].active, name + ' step ' + r.n)
  }
}

if (exhaustive) {
  // Only the actual three-step setting reached eight messages by step 27.
  const first = dir => replay(dir, 3, actual, 'first')
  const reference = baseline ? await first(baseline) : null
  const variants = await first(candidate)
  const counts = {}, scopedCounts = {}
  for (const [i, rows] of variants.entries()) {
    compareWindow(rows, reference?.[i], 'first turn mask ' + i)
    const requests = rows.filter(progress)
    assert.equal(requests[0].n, 31)
    // The 33-byte refresh at 31 is still a single-item cue; onCue
    // validates the actual wording in all 64 public-reply variants.
    assert.equal(requests[0].bytes, contextual ? 33 : 18)
    assert.equal(requests[0].scoped, !contextual)
    const scoped = requests.filter(r => r.scoped).length + Number(contextual)
    counts[requests.length] = (counts[requests.length] ?? 0) + 1
    scopedCounts[scoped] = (scopedCounts[scoped] ?? 0) + 1
  }
  assert.deepEqual(counts, legacy ? { 4: 32, 5: 32 } : { 4: 28, 5: 34, 6: 2 })
  assert.deepEqual(scopedCounts, { 1: 8, 2: 24, 3: 24, 4: 8 })
  results.push({ everySteps: 3, label: 'firstTurnAfterEight', combinations: variants.length,
    opportunities: counts, scopedCounts })
  for (const everySteps of [3, 6]) {
    const sweep = dir => replay(dir, everySteps, actual, 'tail')
    const before = baseline ? await sweep(baseline) : null
    const after = await sweep(candidate)
    const opportunities = {}
    let deadlines = 0, maxUnpromptedMs = 0
    for (const [i, rows] of after.entries()) {
      compareWindow(rows, before?.[i], 'tail mask ' + i)
      const requests = rows.filter(progress).map(r => r.n)
      const count = requests.length
      opportunities[count] = (opportunities[count] ?? 0) + 1
      // Check available pre-steps, including those where the model is
      // about to speak. No timer can interrupt an in-flight tool call.
      let anchor = +timing[63].publicMs
      for (let n = 65; n <= 74; n++) {
        const s = timing[n - 1]
        const gap = +s.startMs - anchor
        if (gap >= settings.fallbackSeconds * 1000) {
          deadlines++
          assert(requests.includes(n), 'missed time fallback at step ' + n + ', mask ' + i)
        }
        if (!count) maxUnpromptedMs = Math.max(maxUnpromptedMs, gap)
        if (requests.includes(n)) anchor = +s.startMs
        if (i & (1 << (n - 65))) anchor = +s.publicMs
      }
    }
    assert.equal(after.length, 1024)
    const three = legacy ? { 0: 548, 1: 400, 2: 74, 3: 2 } : { 0: 548, 1: 392, 2: 82, 3: 2 }
    assert.deepEqual(opportunities, everySteps === 3 ? three : { 0: 690, 1: 310, 2: 24 })
    assert(deadlines > 0 && maxUnpromptedMs < settings.fallbackSeconds * 1000)
    results.push({ everySteps, label: 'sweep', combinations: after.length, opportunities, deadlines, maxUnpromptedMs })
  }
}
console.log(JSON.stringify(results, null, 2))
