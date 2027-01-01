// Offline: node test/replay-handoff.mjs [DEV2_DIR [CANDIDATE_DIR [DEV1_DIR]]] [--csv]
// All directories are extracted packages. No private log or provider is needed.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { actual, replayHooks, tools } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const csv = process.argv.includes('--csv')
const [baseline, candidate = '.', original] = process.argv.slice(2).filter(arg => arg !== '--csv')
if (csv) assert(original, 'Export needs both comparison packages and the candidate')
const requests = rows => rows.filter(r => !r.group && !r.pause)
const positions = rows => rows.map(r => r.n)
const schedule = rows => rows.map(({ attributed, ...cue }) => cue)
const total = rows => rows.reduce((sum, r) => sum + r.bytes, 0)
const anchors = run => run.timing.filter(s => s.grade === 'E' && +s.checkedBefore % 40 && s.readBatches)
const fixed = {
  official: {
    3: [[4, 7, 10, 15, 19, 23, 27, 31, 35, 39, 47, 56, 60, 64], [4]],
    6: [[7, 16, 47], [7]],
  },
  confirm: {
    3: [[4, 13, 18, 22, 24, 27, 34, 37, 41, 45, 67, 71, 75, 79, 83, 87, 91, 95], [4, 5, 50]],
    6: [[23, 29, 36, 79, 83, 91], [50]],
  },
  live2: {
    3: [[4, 15, 20, 30, 34, 38, 42, 46, 50, 61, 65, 69, 73, 81, 85, 89, 93, 97], [4, 5]],
    6: [[37, 81, 85, 89, 93], []],
  },
}

// The per-turn counter resets on automatic continuation. Count the bytes
// still resident from earlier turns until the replacement actually covers them.
function surface(run, rows, recorded) {
  let live = [], peak = 0
  const carry = []
  for (const s of run.timing) {
    const n = +s.step, row = rows.find(r => r.n === n)
    if (row) live.push(row)
    const bytes = total(live)
    if (recorded) assert.deepEqual([live.length, bytes], [+s.surfaceCount, +s.surfaceBytes])
    const current = live.filter(r => run.timing[r.n - 1].turn === s.turn)
    if (row) assert.deepEqual([current.length, total(current)], [row.live, row.active])
    if (bytes > total(current)) carry.push([n, bytes - total(current)])
    peak = Math.max(peak, bytes)
    const end = run.boundaries.get(n)
    if (end) live = live.filter(r => r.n > end)
  }
  return { peak, carry }
}

async function check(run, every, speak, refund = 'surface') {
  const play = dir => replayHooks(run, dir, every, speak, { refund })
  const result = await play(candidate)
  assert(result.attribution)
  checkSections(candidate, result.statics)
  if (baseline) {
    const prior = await play(baseline)
    assert(!prior.attribution)
    checkSections(baseline, prior.statics)
    assert.deepEqual(schedule(result.rows), schedule(prior.rows))
  }
  return result.rows
}

// Mute subsequent visible updates in one batch-reading segment. Stop at
// handoff, completion or the end of a truncated recording. Keep every real
// tool, clock, turn and fold. No future reply is inferred from a new cue.
async function muted(run, dir, every) {
  return replayHooks(run, dir, every, actual, {
    refund: 'surface',
    async sweep(drive) {
      const cases = []
      for (const anchor of anchors(run)) {
        const end = +anchor.checkedBefore < 40 ? 40 : 80
        const inside = s => +s.step > +anchor.step && +s.checkedBefore < end && s.turn === anchor.turn
        const rows = await drive(s => actual(s) && !inside(s))
        const cues = positions(requests(rows).filter(r => inside(run.timing[r.n - 1])))
        cases.push({ anchor: +anchor.step, cues, rows: schedule(rows) })
      }
      return cases
    },
  })
}

function compare(run, before, prior, after) {
  const start = n => +run.timing[n - 1].startMs
  const delta = (a, b, i) => a[i] && b[i] ? start(a[i]) - start(b[i]) : null
  // The second request may itself have moved. Time from its model commit
  // (when the miss is known) differs from the absolute advance of cue three.
  const wait = ns => ns[2] ? start(ns[2]) - +run.timing[ns[1] - 1].commitMs : null
  return after.map(({ anchor, cues }, i) => {
    assert.equal(anchor, before[i].anchor)
    const old = before[i].cues, dev2 = prior[i].cues
    // All three traces have the same first deadline, and the same number of
    // observable requests through the third. Do not silently discard a loss.
    assert.equal(cues[0], old[0])
    assert.equal(Math.min(3, cues.length), Math.min(3, old.length))
    for (const k of [1, 2]) if (old[k]) assert(delta(old, cues, k) >= 0)
    if (old[2]) assert(wait(cues) >= 0 && wait(cues) <= wait(old))
    return { anchor, checkedBefore: +run.timing[anchor - 1].checkedBefore,
      before: old.slice(0, 3), dev2: dev2.slice(0, 3), after: cues.slice(0, 3),
      secondMs: delta(old, cues, 1), thirdMs: delta(old, cues, 2),
      waitBeforeMs: wait(old), waitDev2Ms: wait(dev2), waitAfterMs: wait(cues) }
  })
}

const output = []
for (const name of Object.keys(fixed)) {
  const run = stageRun(name, '1.0.7-dev.2')
  const { timing } = run
  for (const every of [3, 6]) {
    const rows = await check(run, every, actual)
    const asks = requests(rows)
    const attributed = positions(rows.filter(r => r.attributed))
    assert.deepEqual([positions(asks), attributed], fixed[name][every])
    const live2 = name === 'live2' && every === 3
    const { peak, carry } = surface(run, rows, live2)
    if (live2) {
      assert.equal(timing[7].grade, 'X')
      assert.deepEqual(tools(timing[7]), ['read', 'verify_module', 'todo_write'])
      assert(+timing[7].publicMs < +timing[7].commitMs && +timing[7].commitMs < +timing[7].endMs)
      assert(!rows.some(r => r.n === 8 || r.n === 52))
      assert.deepEqual(carry[0], [52, 69])
      assert.deepEqual(carry.at(-1), [61, 36])
      assert.deepEqual(rows.map(r => [r.n, r.bytes, r.trigger, r.live, r.active]),
        run.recorded.map(s => [+s.step, +s.bytes, s.trigger, +s.liveCount, +s.liveBytes]))
    }
    if (name === 'confirm' && every === 3) {
      assert.deepEqual(asks.filter(r => r.trigger === 'recovery').map(r => [r.n, r.bytes]), [[24, 42], [27, 18]])
    }
    // Try every subset of actually visible handoff replies. Leave other
    // replies and the clocks intact, including the next real verification.
    const visible = [...run.handoffs].filter(n => actual(timing[n - 1]))
    const variants = 2 ** visible.length
    for (let mask = 1; mask < variants; mask++) {
      const omit = visible.filter((_, i) => (mask >> i) & 1)
      const reduced = await check(run, every, s => actual(s) && !omit.includes(+s.step))
      if (live2 && !omit.includes(5)) assert.deepEqual(schedule(reduced), schedule(rows))
    }
    // Late opportunities must also survive when receipts do not restore any
    // budget, or when only the positions in the original trace can be credited.
    const noRefund = await check(run, every, actual, 'none')
    await check(run, every, actual, 'recorded')
    await check(run, every, s => actual(s) && +s.step <= +run.recorded[7].step)
    await check(run, every, s => s.grade === 'E')

    const after = await muted(run, candidate, every)
    const prior = baseline && await muted(run, baseline, every)
    if (baseline) assert.deepEqual(after, prior)
    const older = { ...run, legacy: '1.0.6' }
    const vsDev1 = original && compare(run, await muted(older, original, every), prior, after)
    if (original && name === 'confirm' && every === 3) {
      assert.deepEqual(vsDev1.find(r => r.anchor === 18), {
        anchor: 18, checkedBefore: 10, before: [22, 26, 30], dev2: [22, 24, 27], after: [22, 24, 27],
        secondMs: 27419, thirdMs: 47455, waitBeforeMs: 60466, waitDev2Ms: 40417, waitAfterMs: 40417,
      })
    }
    const late = positions(asks.filter(r => +timing[r.n - 1].checkedBefore >= 40))
    output.push({ name, every, steps: timing.length, folds: run.boundaries.size, failed: timing.filter(s => +s.failedFold).length,
      handoffs: [...run.handoffs], variants, attributed, requests: positions(asks), afterEight: positions(asks.slice(8)), late,
      pauses: positions(rows.filter(r => r.pause)), groups: positions(rows.filter(r => r.group)),
      peak, bytes: total(rows), noRefund: positions(requests(noRefund)),
      anchors: after.length, vsDev1 })
  }
}
if (csv) {
  console.log('run,everySteps,anchor,checkedBefore,dev1Steps,dev2Steps,dev3Steps,secondEarlierMs,thirdEarlierMs,dev1WaitMs,dev2WaitMs,dev3WaitMs')
  for (const { name, every, vsDev1 } of output) for (const r of vsDev1) {
    console.log([name, every, r.anchor, r.checkedBefore, r.before.join('|'), r.dev2.join('|'), r.after.join('|'),
      r.secondMs, r.thirdMs, r.waitBeforeMs, r.waitDev2Ms, r.waitAfterMs].join(','))
  }
} else console.log(JSON.stringify(output, null, 2))
