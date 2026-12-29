// Offline only: node test/replay-delta.mjs [DEV3_DIR [CANDIDATE_DIR]]
// compare-delta.py supplies the optional, CSV-checked public text via stdin.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { actual, replayHooks } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const [baseline, candidate = '.'] = process.argv.slice(2).filter(arg => arg !== '--prose')
const supplied = process.argv.includes('--prose') ? JSON.parse(readFileSync(0, 'utf8')) : null
const requests = rows => rows.filter(r => !r.pause && !r.group)
const steps = rows => rows.map(r => r.n)
const total = rows => rows.reduce((sum, r) => sum + r.bytes, 0)
const late = s => +s.checkedBefore > 40 && +s.checkedBefore < 80
const expected = {
  official: [[27], [31, 35, 39]],
  confirm: [[22, 34, 67], [41, 71, 75, 79, 87, 91, 95]],
  live2: [[30, 34, 42, 73, 81, 85], [46, 50]],
  live3: [[25, 35, 39], [47, 63, 71, 79, 87, 95]],
}

// Compare the actual text at each opportunity, without exporting prompts.
// All other cues, including quiet continuations and recovery, must be identical.
const replacements = new Map([
  ['（过程提醒）只报新证据', '先报一项新发现，不累加'],
  ['先报本段发现', '先报单项发现'],
])
async function compare(run, every, speak, prose, refund = 'surface') {
  async function play(dir, current) {
    const cues = new Map()
    const result = await replayHooks(run, dir, every, speak, {
      refund, prose, onCue: (n, value) => cues.set(n, value),
      onSections(main, tail) {
        if (!current) return
        assert.match(main, /本次总数就报单项.*不累加、不套旧数.*省去已报数字、实例和计划/)
        assert.match(main, /阶段未完也报已核实的发现或阻碍/)
        assert.match(tail, /旧提醒失效。平时用工具，新提醒先报新发现，不推算总数.*完成正常答复/)
      },
    })
    assert(result.attribution)
    assert.deepEqual(result.statics, [887, 293])
    return { result, cues }
  }
  const { result, cues } = await play(candidate, true)
  if (baseline) {
    const old = await play(baseline, false)
    assert.deepEqual(result, old.result)
    for (const [step, before] of old.cues) {
      const after = cues.get(step)
      if (after !== before) assert.equal(after, replacements.get(before))
      if (before === '先报本段发现') assert.equal(after, replacements.get(before))
    }
  }
  const matching = text => steps(result.rows.filter(r => cues.get(r.n) === text))
  return { rows: result.rows, local: [...replacements.values()].map(matching), bare: matching('（过程提醒）') }
}

// Hold tool calls, timing, turn boundaries and folds fixed. Suppress every
// subsequent reading report until the handoff or close, one anchor at a time.
async function mute(run, every, prose) {
  const anchors = run.timing.filter(s => s.grade === 'E' && +s.checkedBefore % 40 && s.readBatches)
  const sweep = async drive => {
    const results = []
    for (const a of anchors) {
      const stop = +a.checkedBefore < 40 ? 40 : 80
      const inside = s => s.turn === a.turn && +s.step > +a.step && +s.checkedBefore < stop
      const rows = await drive(s => actual(s) && !inside(s))
      const attempts = requests(rows).filter(r => inside(run.timing[r.n - 1]))
      const [, second, third] = attempts
      const waitMs = third ? +run.timing[third.n - 1].startMs - +run.timing[second.n - 1].commitMs : null
      assert(waitMs === null || waitMs >= 0)
      results.push({ anchor: +a.step, late: late(a), waitMs, rows })
    }
    return results
  }
  const play = dir => replayHooks(run, dir, every, actual, { refund: 'surface', sweep, prose })
  const current = await play(candidate)
  if (baseline) assert.deepEqual(current, await play(baseline))
  const third = current.filter(x => x.waitMs != null)
  return { anchors: current.length, waits: third.map(x => x.waitMs),
    laterWaits: third.filter(x => x.late).map(x => x.waitMs) }
}

const output = []
for (const [name, scoped] of Object.entries(expected)) {
  const run = stageRun(name, '1.0.7-dev.3')
  const { timing } = run
  const { original, ...variants } = supplied?.[name] ?? {}
  if (supplied) {
    for (const s of timing) assert.equal([...(original[s.step] ?? '')].length, +s.textChars)
  }
  for (const every of [3, 6]) {
    const fixed = await compare(run, every, actual, original)
    const { rows, local, bare } = fixed
    const asks = requests(rows)
    if (every === 3) assert.deepEqual(local, scoped)
    if (name === 'live3' && every === 3) {
      assert.deepEqual(steps(asks.slice(8)), [47, 59, 63, 71, 75, 79, 87, 91, 95])
      assert.deepEqual(bare, [43, 59, 75, 91])
      assert.deepEqual([total(rows), Math.max(...rows.map(r => r.active))], [1038, 726])
      assert(!timing.some(s => s.grade === 'turnEnd'))
    }
    for (const edits of Object.values(variants)) {
      for (const [n, text] of Object.entries(edits)) {
        assert(text && text.length < original[n].length)
        assert.equal(timing[n - 1].grade, name === 'official' ? 'X' : 'E')
      }
      const shortened = await compare(run, every, actual, { ...original, ...edits })
      assert.deepEqual(shortened, fixed)
    }
    // A plan-only step can disappear entirely. This may move a quiet
    // grouping message. No progress deadline should change on these traces.
    const omitPlans = await compare(run, every, s => actual(s) && s.grade !== 'P', original)
    assert.deepEqual(steps(requests(omitPlans.rows)), steps(asks))
    const groups = list => steps(list.filter(r => r.group))
    const facts = await compare(run, every, s => s.grade === 'E', original)
    const none = await compare(run, every, actual, original, 'none')
    await compare(run, every, actual, original, 'recorded')
    const muted = await mute(run, every, original)
    const hits = asks.filter(r => late(timing[r.n - 1]))
    output.push({
      name, every, requests: asks.length, messages: rows.length, bytes: total(rows),
      peak: Math.max(...rows.map(r => r.active)), afterEight: steps(asks.slice(8)),
      late: steps(hits), lateE: steps(hits.filter(r => timing[r.n - 1].grade === 'E')),
      refresh: local[0], single: local[1], bare, recovery: steps(asks.filter(r => r.trigger === 'recovery')),
      groups: groups(rows), groupsWithoutPlans: groups(omitPlans.rows),
      factsOnly: steps(requests(facts.rows)), noRefund: steps(requests(none.rows)), muted,
      edits: Object.fromEntries(Object.entries(variants).map(([k, v]) => [k, Object.keys(v).map(Number)])),
    })
  }
}

function waits(list) {
  list.sort((a, b) => a - b)
  const mid = Math.floor(list.length / 2)
  return { samples: list.length, medianMs: list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2,
    maxMs: list.at(-1) }
}
const recovery = [3, 6].map(every => {
  const cases = output.filter(r => r.every === every)
  return { every, anchors: cases.reduce((a, r) => a + r.muted.anchors, 0),
    all: waits(cases.flatMap(r => r.muted.waits)), late: waits(cases.flatMap(r => r.muted.laterWaits)) }
})
console.log(JSON.stringify({ compared: !!baseline, publicText: !!supplied, recovery, output }, null, 2))
