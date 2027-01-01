// node test/replay-report-limits.mjs [candidate] [unpacked-dev.1]
// Keep the public task clocks, calls, folds and human inputs. Extra
// instructions and deliberate stretches without prose are counterfactual.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { actual, loadRun, replayHooks, trace } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'

const [candidate = '.', previous] = process.argv.slice(2)
const legacy = '1.0.6'
const progress = row => !row.pause && !row.group
const steps = rows => rows.filter(progress).map(row => row.n)

function recorded(name) {
  if (!['live', 'live4'].includes(name)) return stageRun(name, legacy)
  const run = loadRun(name, name === 'live' ? 108 : 107)
  const byStep = key => new Set(run.timing.filter(s => +s[key]).map(s => +s.step))
  return {
    ...run, legacy, snapshots: byStep('snapshot'), handoffs: byStep('handoffs'),
    boundaries: new Map(run.timing.filter(s => s.foldEndMs).map(s => [+s.step, +s.replacedThrough])),
    failedCalls: new Map(run.timing.filter(s => s.failedIndex !== '').map(s => [+s.step, +s.failedIndex])),
  }
}

const incoming = new Map()
for (const row of trace('live', 'steering', 108)) {
  const n = +row.acceptedStep
  incoming.set(n, [...(incoming.get(n) ?? []), row.input])
}
assert.equal(incoming.size, 7)

const group = ['不用汇报每一批，发现问题及时说。', '补充一下，不用汇报每一步。', '不要汇报每次工具调用。']
const neutral = group.map(() => '收到。')
const trials = []
for (const name of ['official', 'confirm', 'live2', 'live3', 'live4', 'live']) {
  const run = recorded(name)
  const current = run.timing.at(-1).turn
  const lastTurn = run.timing.find(s => s.turn === current)
  // For the latest run, stop after the first read burst. Vary the
  // instruction before the next cue or after cue 8 on the 3-step route.
  const anchors = name === 'live' ? [37, 62] : [Math.floor((+lastTurn.step + run.timing.length) / 2)]
  const silent = s => actual(s) && +s.step < (name === 'live' ? 37 : anchors[0])
  for (const at of anchors) for (const every of [3, 6]) for (const refund of ['surface', 'none']) {
    const label = [name, at, every, refund].join('/')
    async function play(inputs, speak = silent, dir = candidate) {
      const added = name === 'live' ? new Map(incoming) : new Map()
      for (const [offset, value] of inputs.entries()) if (value) {
        const n = at + offset
        assert(!added.has(n) && run.timing[n - 1].turn === current, label)
        added.set(n, value)
      }
      const { rows, statics } = await replayHooks(run, dir, every, speak, { added, refund })
      checkSections(dir, statics)
      assert(!rows.some(row => added.has(row.n)), label)
      return rows
    }
    const grouped = await play(group)
    assert.deepEqual(grouped, await play(neutral), label)
    assert.deepEqual(await play(group, actual), await play(neutral, actual), label)
    const after = rows => steps(rows).filter(n => n > at)
    assert(after(grouped).length, label)
    if (previous) {
      const before = await play(group, silent, previous)
      assert.deepEqual(grouped, await play(neutral, silent, previous), label)
      assert.deepEqual(after(before), [], label)
    }
    const stop = ['先不要汇报进度。', '继续。', group[0]]
    assert(!(await play(stop)).some(row => row.n >= at), label)
    const restart = [...stop, null, null, null, null, '恢复阶段汇报，不用汇报每一步。']
    const resumed = await play(restart)
    assert(!resumed.some(row => row.n >= at && row.n <= at + 7), label)
    assert(after(resumed).length, label)
    restart[7] += '仍然只输出 JSON。'
    assert(!(await play(restart)).some(row => row.n >= at), label)
    const requests = steps(grouped).filter(n => run.timing[n - 1].turn === current)
    trials.push({ name, at, every, refund, after: after(grouped), afterEight: requests.slice(8),
      afterResume: after(resumed)[0], peakBytes: Math.max(0, ...grouped.map(r => r.active)) })
  }
}
assert.equal(trials.length, 28)
const latest = trials.find(t => t.name === 'live' && t.at === 62 && t.every === 3 && t.refund === 'surface')
assert.deepEqual(latest.after, [65, 68, 71, 74, 77, 80, 83, 86])
assert.equal(latest.afterResume, 72)
assert.deepEqual(latest.after, latest.afterEight)
console.log(JSON.stringify({ compared: !!previous, trials }, null, 2))
