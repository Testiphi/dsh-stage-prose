// node test/replay-108-live.mjs [candidate-directory] [unpacked-1.0.7-or-1.0.8-dev.0-directory]
// Reproduce the reminder schedule. No model, real tools or private logs.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { actual, loadRun, replayHooks, tools } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const [candidate = '.', baseline] = process.argv.slice(2).filter(arg => arg !== '--prose' && arg !== '--stress')
const publicText = process.argv.includes('--prose') ? JSON.parse(readFileSync(0, 'utf8')) : undefined
const version = dir => JSON.parse(readFileSync(resolve(dir, 'package.json'))).version
const readGrouping = version(candidate) !== '1.0.8-dev.0'
const compareSteering = baseline && version(baseline) === '1.0.8-dev.0'
function table(name) {
  const file = new URL('../compat/dsh-108-live-' + name + '.csv', import.meta.url)
  const input = readFileSync(file, 'utf8').trimEnd()
  assert(!input.includes('"'), 'Only the unquoted fixture tables are supported')
  const [columns, ...data] = input.split(/\r?\n/).map(line => line.split(','))
  return data.map(values => {
    assert.equal(columns.length, values.length)
    return Object.fromEntries(columns.map((k, i) => [k, values[i]]))
  })
}

const timing = table('timing')
const steering = table('steering')
const usage = table('usage').filter(r => r.role === 'lead')
const recorded = timing.filter(s => s.cue)
const at = n => timing[n - 1]
const asSteps = items => new Set(items.map(s => +s.step))
const legacy = '1.0.6'
function recording(data) {
  const t = data.timing
  return {
    ...data, legacy,
    boundaries: new Map(t.filter(s => s.foldEndMs).map(s => [+s.step, +s.replacedThrough])),
    snapshots: asSteps(t.filter(s => +s.snapshot)),
    handoffs: asSteps(t.filter(s => +s.handoffs)),
    failedCalls: new Map(t.filter(s => s.failedIndex !== '').map(s => [+s.step, +s.failedIndex])),
  }
}
const fixture = recording({ timing, usage, recorded })
assert.equal(usage.length, timing.length)
for (const [step, pos] of fixture.failedCalls) assert(tools(at(step))[pos])
const queued = records => {
  const messages = new Map()
  for (const r of records) {
    const n = +r.acceptedStep
    assert.equal(at(n).turn, r.turn)
    assert.equal(at(n).checkedBefore, r.duringBatch)
    assert.equal(at(n).phase, r.acceptedAfterFolds)
    assert(+r.sentMs <= +r.acceptedMs)
    assert(+at(n).startMs <= +r.acceptedMs && +r.acceptedMs <= +at(n).commitMs)
    if (!messages.has(n)) messages.set(n, [])
    messages.get(n).push(r.input)
  }
  return messages
}
const incoming = queued(steering)
const pos = name => +steering.find(r => r.id === name).acceptedStep
assert.equal(incoming.get(pos('pair1')).length, 2)
assert.equal(pos('pair1'), pos('pair2'))
assert.equal(pos('burst'), pos('pair1') + 1)
assert.equal(incoming.size, 7)
assert.equal(steering.length, 8)
const muted = r => r.n >= pos('mute') && r.n < pos('resume')
const progress = r => !r.pause && !r.group
const steps = rows => rows.map(r => r.n)
const size = rows => rows.reduce((a, r) => a + r.bytes, 0)
function view(rows) {
  const cues = rows.filter(progress)
  return {
    requests: steps(cues), afterResume: steps(cues.filter(r => r.n >= pos('resume'))),
    pause: steps(rows.filter(r => r.pause)), group: steps(rows.filter(r => r.group)),
    bytes: size(rows), peak: Math.max(0, ...rows.map(r => r.active)),
  }
}

async function play(dir, { every = 3, added = incoming, speak = actual, refund = 'surface' } = {}) {
  return (await replayHooks(fixture, dir, every, speak, { added, refund, prose: publicText?.live })).rows
}
const current = await play(candidate)
assert.deepEqual(current.map(r => [r.n, r.trigger, r.level, r.mode, r.bytes, r.active, r.live]),
  recorded.map(s => [+s.step, s.trigger, +s.level, s.modeAfter, +s.bytes, +s.liveBytes, +s.liveCount]))
assert(!current.some(muted))
assert(!current.some(r => incoming.has(r.n)))
for (const [n, through] of fixture.boundaries) {
  assert(through > 0 && through <= n)
  const removed = current.filter(r => r.retiredAt === n)
  assert.equal(removed.map(r => at(r.n).ordinal).join('|'), at(n).removedOrdinals)
  assert.equal(size(removed), +at(n).returnedBytes)
}
const withoutResume = queued(steering.filter(r => r.id !== 'resume'))
const noResume = await play(candidate, { added: withoutResume })
assert(!noResume.some(r => r.n >= pos('mute') && at(r.n).turn === at(pos('mute')).turn))
const noExtra = await play(candidate, { added: new Map() })
const summary = {
  lead: timing.length, successfulFolds: fixture.boundaries.size, originalProse: !!publicText,
  recorded: view(current), defaultSix: view(await play(candidate, { every: 6 })),
  withoutRefunds: view(await play(candidate, { refund: 'none' })),
  withoutSteering: view(noExtra), withoutResume: view(noResume),
}
// Replace only the presence of lead prose in each window. Keep real tool
// results, timestamps and compactions fixed. This tests the fallback when
// no spontaneous report arrives, not what a different model would say.
const silent = {}
for (const [name, next] of [['extra', 'mute'], ['resume', 'pair1'], ['pair1', 'late'], ['late', null]]) {
  const from = pos(name)
  const end = next ? pos(next) : timing.length + 1
  const inWindow = n => n >= from && n < end && at(n).turn === at(from).turn
  const rows = await play(candidate, { speak: s => actual(s) && !inWindow(+s.step) })
  const asks = rows.filter(r => progress(r) && inWindow(r.n))
  assert(!asks.some(r => incoming.has(r.n)))
  silent[name] = asks.slice(0, 2).map(r => ({
    step: r.n, trigger: r.trigger, bytes: r.bytes,
    afterMs: +at(r.n).startMs - +at(from).startMs,
  }))
}
summary.silent = silent
assert.deepEqual([silent.extra[0].trigger, silent.resume[0].trigger], ['steer', 'resume'])
// Sensitivity checks start at the explicit resume. Hold delivery times,
// compaction boundaries and tool results fixed. Show only scheduling.
const afterResume = s => +s.step > pos('resume') && s.turn === at(pos('resume')).turn
const byLane = s => actual(s) && !(afterResume(s) &&
  +s.checkedBefore < 80 && +s.checkedBefore % 4 && s.tools === 'read')
const silence = s => actual(s) && !afterResume(s)
const summarize = rows => {
  const cues = rows.filter(progress)
  const eighth = cues[7]?.n
  return {
    ...view(rows), eighth, afterEighth: eighth ? cues.length - 8 : null,
    afterLate: steps(cues.filter(r => r.n > pos('late'))),
    after40: steps(cues.filter(r => +at(r.n).checkedBefore > 40 && +at(r.n).checkedBefore < 80)),
    shortAfterEight: eighth ? cues.slice(8).filter(r => r.bytes === 18).length : null,
    recovery: steps(cues.filter(r => r.trigger === 'recovery')),
  }
}
const lane = await play(candidate, { speak: byLane })
const quiet = await play(candidate, { speak: silence })
for (const rows of [lane, quiet]) {
  assert(!rows.some(r => muted(r) || incoming.has(r.n)))
  assert(rows.filter(progress).slice(8).some(r => r.n > pos('late')))
}
const stayQuiet = await play(candidate, { speak: silence, added: withoutResume })
assert(!stayQuiet.some(r => r.n >= pos('mute')))
// Repeating the same work instructions in a single delivery must not buy
// extra opportunities. Preserve the ordinary cadence after the burst.
const repeated = new Map(incoming)
for (const n of [pos('pair1'), pos('burst')]) {
  repeated.set(n, Array.from({ length: 10 }, () => incoming.get(n)).flat())
}
assert.deepEqual(await play(candidate, { speak: silence, added: repeated }), quiet)
summary.lane = summarize(lane)
summary.silence = summarize(quiet)
summary.silenceSix = summarize(await play(candidate, { speak: silence, every: 6 }))
summary.silenceWithoutRefunds = summarize(await play(candidate, { speak: silence, refund: 'none' }))
const pauseAt = 37
// After the answer to 'resume' and four more reads, suppress the rest
// of the recorded prose. Even a complete stop must leave later cues due.
const stopAfterReads = s => +s.step < pauseAt && actual(s)
const stopped = await play(candidate, { speak: stopAfterReads })
assert.deepEqual(steps(stopped.filter(progress)), [4, 23, 40, 44, 47, 50, 58, 61, 64, 67, 70, 74, 77, 80, 83, 86])
assert(!stopped.some(r => incoming.has(r.n)))
summary.stopAfterReads = summarize(stopped)
summary.stopAfterReads.waitMs = +at(40).startMs - +at(pauseAt).startMs
if (compareSteering) {
  for (const [rows, options] of [
    [current, {}], [stopped, { speak: stopAfterReads }], [lane, { speak: byLane }],
    [quiet, { speak: silence }], [noResume, { added: withoutResume }],
    [await play(candidate, { every: 6 }), { every: 6 }],
    [await play(candidate, { refund: 'none' }), { refund: 'none' }],
  ]) assert.deepEqual(rows, await play(baseline, options))
}
if (baseline) {
  summary.baseline = view(await play(baseline))
  summary.baselineLane = summarize(await play(baseline, { speak: byLane }))
  summary.baselineSilence = summarize(await play(baseline, { speak: silence }))
  // Compare wording internally. The sole two permitted replacements
  // preserve UTF-8 size. Never print prompts, not even during a failure.
  const changed = { official: [60, 64], confirm: [13, 18], live2: [15, 20, 65, 69],
    live3: [12, 17, 21], live4: [19, 23, 95], live: [23] }
  summary.control = []
  for (const name of Object.keys(changed)) {
    const run = name === 'live' ? fixture : name === 'live4' ? recording(loadRun(name)) : stageRun(name, legacy)
    async function control(dir, every) {
      const texts = []
      const { rows, statics } = await replayHooks(run, dir, every, actual, {
        refund: 'surface', added: name === 'live' ? incoming : undefined,
        prose: publicText?.[name], onCue: (_, text) => texts.push(text),
      })
      checkSections(dir, statics)
      return { rows, texts }
    }
    for (const every of [3, 6]) {
      const a = await control(candidate, every), b = await control(baseline, every)
      assert.deepEqual(a.rows, b.rows, name)
      const substitutions = []
      for (const [i, before] of b.texts.entries()) {
        const after = a.texts[i]
        if (after === before) continue
        const expected = before === '不必逐项报进展' ? '同类批次合并报' :
          before.replace('合并同类进展，只说刚读到的具体条件和现象。', '同类批次合并报，只说刚读到的新条件或变化。')
        assert(after === expected, name + ' step ' + a.rows[i].n)
        substitutions.push(a.rows[i].n)
      }
      const expected = every === 3 ? changed[name] : name === 'live4' ? [95] : []
      assert.deepEqual(substitutions, readGrouping ? expected : [])
      const requests = a.rows.filter(progress)
      const after = requests.slice(8)
      assert(after.every(r => +run.timing[r.n - 1].phase >= 2))
      // Two recordings contain a second user turn. Keep the historical
      // per-recording measure separate from the plugin's per-turn budget.
      const turns = new Map()
      for (const r of requests) {
        const turn = run.timing[r.n - 1].turn
        if (!turns.has(turn)) turns.set(turn, [])
        turns.get(turn).push(r)
      }
      const late = [...turns.values()].flatMap(list => list.slice(8))
      assert(!late.some(r => substitutions.includes(r.n)))
      summary.control.push({ name, every, steps: run.timing.length, folds: run.boundaries.size,
        ...view(a.rows), substitutions, afterEight: after.length,
        short18: after.filter(r => r.bytes === 18).length,
        turnAfterEight: late.length, turnShort18: late.filter(r => r.bytes === 18).length })
    }
  }
}
if (process.argv.includes('--stress')) {
  assert(compareSteering, 'Supply an unpacked dev.0 baseline to compare long silences')
  const { comparePressure } = await import('./fixtures/read-pressure.mjs')
  summary.pressure = await comparePressure({
    candidate, baseline, fixture, incoming, resume: pos('resume'), prose: publicText?.live,
  })
}
console.log(JSON.stringify(summary, null, 2))
