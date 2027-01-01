// Run from the repository root: node test/replay-live3.mjs [DEV2_DIR [CANDIDATE_DIR]]
// Only the sanitized event tables and package hooks are used. Grading is
// manual. Replacing a cue in this replay cannot change a recorded grade.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { actual, replayHooks } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const [previous, current = '.'] = process.argv.slice(2)
const requests = rows => rows.filter(r => !r.pause && !r.group)
const positions = rows => rows.map(r => r.n)
const schedule = rows => rows.map(({ attributed, ...r }) => r)
const total = rows => rows.reduce((n, r) => n + r.bytes, 0)
const median = list => {
  const v = [...list].sort((a, b) => a - b)
  return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null
}

async function fixed(run, pkg, refund = 'surface') {
  return replayHooks(run, pkg, 3, actual, { refund })
}

function verifyRecorded(run, rows) {
  const { timing, recorded } = run
  assert.deepEqual(rows.map(r => [r.n, r.trigger, r.level, r.mode, r.bytes, r.active, r.live]),
    recorded.map(s => [+s.step, s.trigger, +s.level, s.modeAfter, +s.bytes, +s.liveBytes, +s.liveCount]))
  for (const s of timing.filter(s => s.foldEndMs)) {
    const removed = rows.filter(r => r.retiredAt === +s.step)
    assert.equal(removed.map(r => timing[r.n - 1].ordinal).join('|'), s.removedOrdinals)
    assert.equal(total(removed), +s.returnedBytes)
  }
}

// Starting from each evidence-backed reading update, withhold subsequent
// output until the next handoff or closing segment. Never predict a reply.
async function missed(run, pkg) {
  const anchors = run.timing.filter(s => s.grade === 'E' && +s.checkedBefore % 40 && s.readBatches)
  const result = []
  for (const anchor of anchors) {
    const end = +anchor.checkedBefore < 40 ? 40 : 80
    const inside = s => +s.step > +anchor.step && +s.checkedBefore < end && s.turn === anchor.turn
    const trace = await replayHooks(run, pkg, 3, s => actual(s) && !inside(s), { refund: 'surface' })
    const cues = requests(trace.rows).filter(r => inside(run.timing[r.n - 1]))
    const [, second, third] = cues.map(r => run.timing[r.n - 1])
    const waitMs = third ? +third.startMs - +second.commitMs : null
    assert(waitMs === null || waitMs >= 0)
    result.push({ anchor: +anchor.step, done: +anchor.checkedBefore,
      retries: cues.slice(1, 3).map(r => r.trigger), waitMs, schedule: schedule(trace.rows) })
  }
  return result
}

function summary(run, result, noRefund, cases) {
  const { timing } = run
  const mask = x => x.filter(r => r.waitMs !== null).map(r => r.waitMs)
  const waiting = mask(cases), later = mask(cases.filter(r => r.done > 40))
  const asks = requests(result.rows)
  const early = n => cases.filter(r => r.retries[n] === 'recovery').length
  return {
    recorded: { steps: timing.length, folds: run.boundaries.size, requests: positions(asks),
      afterEight: positions(asks.slice(8)), handoffs: [...run.handoffs],
      attribution: positions(result.rows.filter(r => r.attributed)),
      recovery: positions(asks.filter(r => r.trigger === 'recovery')),
      staticBytes: result.statics, dynamicBytes: total(result.rows),
      peakPerTurn: Math.max(...result.rows.map(r => r.active)) },
    noRefundRequests: positions(requests(noRefund.rows)),
    muted: { anchors: cases.length, thirdObserved: waiting.length, medianWaitMs: median(waiting),
      laterThirdObserved: later.length, laterMedianWaitMs: median(later),
      advancedSecond: early(0), advancedThird: early(1) },
  }
}

async function check(run) {
  const result = await fixed(run, current)
  const noRefund = await fixed(run, current, 'none')
  assert(result.attribution)
  checkSections(current, result.statics)
  verifyRecorded(run, result.rows)
  assert(!result.rows.some(r => r.attributed))
  const cases = await missed(run, current)
  if (previous) {
    const old = await fixed(run, previous)
    assert(!old.attribution)
    checkSections(previous, old.statics)
    assert.deepEqual(schedule(old.rows), schedule(result.rows))
    assert.deepEqual(schedule((await fixed(run, previous, 'none')).rows), schedule(noRefund.rows))
    assert.deepEqual(await missed(run, previous), cases)
  }
  return summary(run, result, noRefund, cases)
}

// Successful native replacements are projected to the final covered step.
// The last model message contains a tool call. The tester blocked the next
// step, so there is no fabricated final answer in the recorded schedule.
const run = stageRun('live3', '1.0.6')
assert.equal(run.timing.length, 104)
assert.equal(run.timing.at(-1).tools, 'read')
assert(!run.timing.some(r => r.grade === 'turnEnd'))
const result = await check(run)
assert.deepEqual(result.recorded.requests, [12, 17, 21, 25, 29, 35, 39, 43, 47, 59, 63, 71, 75, 79, 87, 91, 95])
assert.deepEqual(result.recorded.recovery, [])
assert.equal(result.muted.anchors, 20)
assert.equal(result.muted.thirdObserved, 16)
assert.equal(result.muted.medianWaitMs, 61763)
assert.equal(result.muted.advancedThird, 7)
assert.equal(result.muted.laterThirdObserved, 9)
console.log(JSON.stringify(result, null, 2))
