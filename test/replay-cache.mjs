// Offline sensitivity study. Uses only the numeric timing and usage fixtures.
// Deliberately holds recorded decisions, outputs, child calls and folds fixed.
// No assumption below is an observed provider cache boundary or a tariff quote.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stageRun } from './fixtures/stage-runs.mjs'
import { loadRun } from './fixtures/stage-hooks.mjs'

const names = ['official', 'confirm', 'live2', 'live3', 'live4']
const strategies = ['keep', 'quiet', 'all', 'hybrid', 'bounded', 'prefix']
const sum = (rows, value) => rows.reduce((s, row) => s + value(row), 0)
const input = r => +r.inputTokens + +r.cacheReadTokens
const runs = names.map(name => {
  const { timing, usage, recorded, boundaries } = name === 'live4' ? loadRun(name) : stageRun(name, '1.0.6')
  const cuts = boundaries ?? new Map(timing.filter(r => r.foldEndMs).map(r => [+r.step, +r.replacedThrough]))
  const csv = readFileSync(new URL('../compat/dsh-107-' + name + '-usage.csv', import.meta.url), 'utf8').trim()
  const [header, ...rows] = csv.split(/\r?\n/).map(line => line.split(','))
  const bills = rows.map(values => {
    assert.equal(values.length, header.length)
    return Object.fromEntries(header.map((k, i) => [k, values[i]]))
  })
  assert.deepEqual(bills.filter(r => r.role === 'lead'), usage)
  const rate = name === 'confirm' ? 2 : 1
  const price = sum(bills, r => {
    assert.equal(+r.cacheWriteTokens, 0)
    const cost = rate * (+r.inputTokens + 0.02 * r.cacheReadTokens + 4 * r.outputTokens) / 1e6
    assert(Math.abs(+r.estCny - cost) < 1e-8)
    return cost
  })
  return { name, timing, usage, recorded, cuts, bills, rate, price }
})

// An empty slot still occupies a position until a later native prefix
// replacement actually covers it. Never count a failed fold as a cut.
function simulate(run, strategy, boundary, bytesPerToken) {
  const { timing, usage, cuts, rate } = run
  let history = [], removed = 0, peak = 0, empty = 0, series = 0
  let protectedCues = 0, carried = 0, saved = 0, loss = 0, firstLoss = 0
  let priorHits, previous, priorInput, counted = 0
  for (const [i, step] of timing.entries()) {
    const bill = usage[i]
    assert.equal(+bill.mainStep, +step.step)
    const fold = i > 0 && cuts.has(i)
    if (fold) history = history.filter(q => q.step > cuts.get(i))
    const first = fold && !!step.cue
    if (first) protectedCues++
    const gone = () => history.filter(q => q.empty).length
    const withdraw = q => {
      assert.ok(!q.empty)
      q.empty = true
      removed++
      empty = Math.max(empty, gone())
    }
    if (fold && strategy === 'prefix') {
      // Only after an actual prefix cut. Simulate the best two remaining
      // slots. A closed step does NOT permit the plugin to write a node.
      const older = history.filter(q => !q.empty).sort((a, b) => b.bytes - a.bytes)
      for (const q of older.slice(0, Math.max(0, 2 - gone()))) withdraw(q)
    }
    const all = sum(history, q => q.bytes)
    const prior = sum(history, q => q.empty ? 0 : q.bytes)
    const sameTurn = sum(history, q => q.turn === step.turn ? q.bytes : 0)
    assert.equal(sameTurn + +step.bytes, +step.liveBytes)
    if (step.surfaceBytes !== undefined) assert.equal(all + +step.bytes, +step.surfaceBytes)
    counted += +(step.surfaceBytes ?? step.liveBytes) - +step.bytes
    carried += prior
    peak = Math.max(peak, prior + +step.bytes)

    // Model a shorter history as fewer cached input tokens first. Earlier
    // removals change subsequent lengths, but do not repeatedly break a
    // shared prefix. The immediately preceding tail can break it once.
    const shrink = Math.round((all - prior) / bytesPerToken)
    saved += shrink
    let hits = Math.max(0, +bill.cacheReadTokens - shrink)
    if (previous?.empty && !fold) {
      const stable = Math.max(0, priorInput - Math.ceil(previous.bytes / bytesPerToken))
      const boundaryHits = boundary ? Math.floor(stable / boundary) * boundary : 0
      const reusable = Math.min(stable, Math.max(priorHits, boundaryHits))
      const diff = Math.max(0, hits - reusable)
      loss += diff
      if (previous.first) firstLoss += diff
      hits -= diff
    }
    priorHits = hits
    priorInput = input(bill) - shrink
    assert(priorInput >= hits)
    previous = undefined
    if (!step.cue) continue
    const q = { step: +step.step, bytes: +step.bytes, first, turn: step.turn, empty: false }
    history.push(q)
    previous = q
    if (strategy === 'quiet' && +step.level === 0 ||
        strategy === 'all' || strategy === 'hybrid' && !first ||
        strategy === 'bounded' && !first && q.bytes >= 40 && gone() < 4 && removed < 8) {
      withdraw(q)
      if (i + 1 < timing.length && !cuts.has(i + 1)) series++
    }
  }
  const delta = rate * (loss * 0.98 - saved * 0.02) / 1e6
  return { removed, empty, series, protectedCues, peak, counted, carried, saved, loss, firstLoss, delta }
}
const total = sum(runs, r => sum(r.bills, input))
const hits = sum(runs, r => sum(r.bills, b => +b.cacheReadTokens))
const cost = sum(runs, r => r.price)
const totals = {
  receipts: sum(runs, r => r.bills.length), calls: sum(runs, r => r.timing.length),
  cues: sum(runs, r => r.recorded.length), total, hits, cost: +cost.toFixed(8),
}
assert.deepEqual(totals, { receipts: 663, calls: 496, cues: 89, total: 8221575, hits: 6992384, cost: 3.43634764 })
const results = []
for (const bytes of [2, 3, 4]) {
  for (const boundary of [512, 1024, 4096, 0]) {
    for (const strategy of strategies) {
      const samples = runs.map(r => simulate(r, strategy, boundary, bytes))
      const n = key => sum(samples, row => row[key])
      assert.equal(n('protectedCues'), 18)
      assert.equal(n('counted'), 73227)
      if (strategy === 'keep') {
        // The oldest CSV omits a 33-byte cue from the previous turn for
        // six requests. Its recorded prefix ends reconstruct those positions.
        assert.equal(n('carried'), 73425)
        assert.equal(n('saved') + n('loss'), 0)
      }
      if (strategy === 'hybrid') {
        assert.equal(n('removed'), totals.cues - n('protectedCues'))
        assert.equal(n('firstLoss'), 0)
      }
      if (strategy === 'prefix') {
        assert.equal(n('series'), 0)
        assert(samples.every(r => r.empty <= 2))
      }
      if (strategy === 'bounded') assert(samples.every(r => r.empty <= 4 && r.removed <= 8))
      const ratio = (hits - n('saved') - n('loss')) / (total - n('saved'))
      const row = {
        bytes, boundary: boundary || 'previous', strategy, removed: n('removed'),
        series: n('series'), maxEmpty: Math.max(...samples.map(s => s.empty)),
        peak: Math.max(...samples.map(s => s.peak)), carried: n('carried'),
        savedTokens: n('saved'), lostHits: n('loss'), firstLoss: n('firstLoss'),
        hitPct: +(100 * ratio).toFixed(3), deltaCny: +n('delta').toFixed(6),
      }
      results.push(row)
    }
  }
}
if (process.argv.includes('--csv')) {
  console.log(Object.keys(results[0]).join(','))
  for (const result of results) console.log(Object.values(result).join(','))
} else {
  console.log(JSON.stringify({ totals, results }, null, 2))
}
