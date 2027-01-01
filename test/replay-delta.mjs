// Offline only: node test/replay-delta.mjs [BASELINE_DIR [CANDIDATE_DIR]]
// Use 1.0.8-dev.2 for the contextual comparison, 1.0.7-dev.3 for the old experiment.
// compare-delta.py supplies the optional, CSV-checked public text via stdin.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { actual, replayHooks } from './fixtures/stage-hooks.mjs'
import { checkSections, contextualBuild, sameProgress } from './fixtures/replay-policy.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const [baseline, candidate = '.'] = process.argv.slice(2).filter(arg => arg !== '--prose')
const contextual = contextualBuild(candidate)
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
        if (contextual) {
          if (main.includes('长任务动手前')) {
            assert.match(main, /先说目标和第一步.*简单问题直答/)
            assert.match(main, /边做边说，不必等提醒.*每做完一小段.*一两句话说清具体做了什么、结果怎样.*遇阻或改方向.*同类发现一起讲，不重复计划和名单/)
            assert.match(main, /还需工具时，同条汇报并调用/)
            assert.match(main, /每项后if\(Date\.now\(\)-t>=45000\)break.*交回结果和首个未做项.*先报发现再续查/)
            assert.match(main, /收尾查漏.*总数用工具汇总.*子任务自测注明来源/)
            assert.match(tail, /目标和第一步.*新发现主动报.*同条用所需工具.*旧提醒失效.*完成就答复/)
            return
          }
          if (main.includes('长任务首次用工具前')) {
            assert.match(main, /第一批结果.*不必等提醒.*(?:点名具体对象.*(?:为何排除|发现如何影响下一步|说清发现和下一步)|说清对象、发现和下一步)/)
            if (/同一条回复|同条汇报并调用/.test(main)) assert.match(tail, /目标和第一步.*新发现主动报.*同条用所需工具.*旧提醒失效.*完成就答复/)
            else assert.match(tail, /目标和第一步.*点名对象.*说清新发现.*旧提醒失效.*完成时答复/)
          } else {
            assert.match(main, /第一批结果.*不必等提醒.*解决什么.*已查到哪一步/)
            assert.match(tail, /在做什么、进展如何.*旧提醒失效.*完成时正常答复/)
          }
          if (main.includes('点名具体对象，说清发现如何影响下一步。')) {
            assert.match(main, /每项后if\(Date\.now\(\)-t>=45000\)break.*交回结果和首个未做项.*先报发现再续查/)
          } else assert.match(main, /(?:合并同类进展|说清发现和下一步).*不逐批报小计|说清对象、发现和下一步.*(?:省去标签和小计|不报时限和小计)/)
          assert.match(main, /没给总数就报单项，不累加|总数、余量只报工具原值，否则报单项|总数、余量只报工具汇总(?:，别累加小计|。子任务自测)/)
          return
        }
        assert.match(main, /本次总数就报单项.*不累加、不套旧数.*省去已报数字、实例和计划/)
        assert.match(main, /阶段未完也报已核实的发现或阻碍/)
        assert.match(tail, /旧提醒失效。(?:平时用工具，|同类合并，重点及时报。)新提醒先报新发现，不推算总数.*完成正常答复/)
      },
    })
    assert(result.attribution)
    checkSections(dir, result.statics)
    return { result, cues }
  }
  const { result, cues } = await play(candidate, true)
  if (baseline) {
    const old = await play(baseline, false)
    if (contextual && refund === 'none' && every === 3 && run.name === 'official') {
      // With all refunds withheld, local cooldown leaves the eighth
      // slot available for the next due read instead of a pause.
      const closed = old.result.rows.find(r => r.n === 11)
      const added = result.rows.find(r => r.n === 31)
      assert(closed.pause && closed.bytes === 60)
      assert.equal(result.rows.length, old.result.rows.length)
      assert.deepEqual([added.trigger, added.live, added.bytes], ['steps', 8, 33])
      assert.equal(cues.get(31), '先报一项新发现，不累加')
      sameProgress(result.rows.filter(r => r.n !== 31), old.result.rows)
      assert(total(result.rows) < total(old.result.rows))
    } else if (contextual) sameProgress(result.rows, old.result.rows)
    else assert.deepEqual(result, old.result)
    if (!contextual) for (const [step, before] of old.cues) {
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
  if (baseline) {
    const previous = await play(baseline)
    if (contextual) {
      assert.equal(current.length, previous.length)
      for (const [i, { rows, ...metrics }] of current.entries()) {
        const { rows: before, ...prior } = previous[i]
        assert.deepEqual(metrics, prior)
        sameProgress(rows, before, 'muted ' + metrics.anchor)
      }
    } else assert.deepEqual(current, previous)
  }
  const third = current.filter(x => x.waitMs != null)
  return { anchors: current.length, waits: third.map(x => x.waitMs),
    laterWaits: third.filter(x => x.late).map(x => x.waitMs) }
}

const output = []
for (const [name, scoped] of Object.entries(expected)) {
  const run = { ...stageRun(name, '1.0.7-dev.3'), name }
  const { timing } = run
  const { original, ...variants } = supplied?.[name] ?? {}
  if (supplied) {
    for (const s of timing) assert.equal([...(original[s.step] ?? '')].length, +s.textChars)
  }
  for (const every of [3, 6]) {
    const fixed = await compare(run, every, actual, original)
    const { rows, local, bare } = fixed
    const asks = requests(rows)
    if (contextual) assert.deepEqual(bare, [])
    if (every === 3) {
      // Local cooldown omits the old pause, so the first reading cue
      // after 27 still has space for the 33-byte single-item wording.
      const expectedLocal = contextual && name === 'official' ? [[27, 31], [35, 39]] : scoped
      assert.deepEqual(local, expectedLocal)
    }
    if (name === 'live3' && every === 3) {
      assert.deepEqual(steps(asks.slice(8)), [47, 59, 63, 71, 75, 79, 87, 91, 95])
      if (!contextual) assert.deepEqual(bare, [43, 59, 75, 91])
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
