// node test/replay-contextual.mjs path/to/dev.2/package [candidate] [--stress]
// Add --same-schedule for adjacent builds with identical reminder budgets.
// Compare opportunities independently of text length. The six lead turns'
// public prose is frozen; the PTC case contains only structural metadata.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { actual, loadRun, replayHooks, trace } from './fixtures/stage-hooks.mjs'
import { stageRun } from './fixtures/stage-runs.mjs'
import { quietTask, replayQuietTask } from './fixtures/quiet-task.mjs'
import { recordings, replay } from './fixtures/followup-hooks.mjs'
import { checkSections, sameProgress } from './fixtures/replay-policy.mjs'

const stress = process.argv.includes('--stress')
const strict = process.argv.includes('--same-schedule')
const [reference, candidate = '.'] = process.argv.slice(2).filter(s => s !== '--stress' && s !== '--same-schedule')
assert(reference, 'Supply an extracted baseline')
const shape = rows => rows.map(({ value, ...stats }) => stats)
function checkSchedule(now, old, label) {
  sameProgress(now, old, label)
  if (strict) assert.deepEqual(now, old, label)
}
const names = ['official', 'confirm', 'live2', 'live3', 'live4', 'live']
const prose = JSON.parse(execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  ['-B', '-c', [
    'import sys,csv,json', 'data={}',
    'for k in sys.argv[1:]:',
    "  prefix='dsh-108-live' if k=='live' else 'dsh-107-'+k",
    "  with open(prefix+'-updates.csv',encoding='utf-8-sig',newline='') as f:",
    "    data[k]={r['step']:r['publicText'] for r in csv.DictReader(f) if r['publicText']}",
    'print(json.dumps(data))',
  ].join('\n'), ...names], { windowsHide: true, cwd: fileURLToPath(new URL('../compat/', import.meta.url)) }))

const instructions = trace('live', 'steering', 108)
const added = new Map()
for (const m of instructions) {
  const n = +m.acceptedStep
  added.set(n, [...(added.get(n) ?? []), m.input])
}
assert.equal(added.size, 7)
const resume = +instructions.find(r => r.id === 'resume').acceptedStep
const fixed = name => {
  const legacy = '1.0.6'
  if (!['live4', 'live'].includes(name)) return stageRun(name, legacy)
  const run = loadRun(name, name === 'live' ? 108 : 107)
  const select = field => new Set(run.timing.filter(s => +s[field]).map(s => +s.step))
  return { ...run, legacy, snapshots: select('snapshot'), handoffs: select('handoffs'),
    boundaries: new Map(run.timing.filter(s => s.foldEndMs).map(s => [+s.step, +s.replacedThrough])),
    failedCalls: new Map(run.timing.filter(s => s.failedIndex !== '').map(s => [+s.step, +s.failedIndex])) }
}
const asks = rows => rows.filter(r => !r.group && !r.pause)
const where = rows => asks(rows).map(r => r.n)
const total = rows => rows.reduce((sum, r) => sum + r.bytes, 0)
// Conservative input exposure. Count a reminder on every remaining lead
// request, without claiming that ACP exposes or removes an exact sequence.
async function exposure(dir, rows) {
  const { reminderMessage } = await import(pathToFileURL(resolve(dir, 'core/narration.js')).href)
  const tokens = process.env.DSH_TEST_CLI &&
    createRequire(resolve(process.env.DSH_TEST_CLI))('@deepseek-ai/dsh-token-meter').TokenMeter
  let bytes = 0, estimate = 0, repeated = 0
  for (const r of rows) {
    const requests = quietTask.steps.length - r.step + 1
    bytes += r.size * requests
    if (tokens) {
      const cost = tokens.prototype.estimateMessage(reminderMessage(r.value))
      estimate += cost
      repeated += cost * requests
    }
  }
  return { bytes, ...(tokens ? { estimate, repeated } : {}) }
}

const summary = { ptc: [], long: [], late: [] }
for (const everySteps of [3, 6]) {
  const a = await replayQuietTask(reference, { everySteps })
  const b = await replayQuietTask(candidate, { everySteps })
  if (!strict && everySteps === 3) assert.deepEqual(a.rows.map(r => [r.step, r.size, r.trigger, r.level, r.acp]), quietTask.recorded)
  const cadence = r => r.rows.filter(x => x.level).map(x => [x.step, x.trigger, x.acp])
  assert.deepEqual(cadence(a), cadence(b))
  checkSections(reference, a.statics)
  checkSections(candidate, b.statics)
  for (const row of b.rows) assert(row.bytes <= a.rows.find(x => x.step === row.step).bytes)
  const carry = [await exposure(reference, a.rows), await exposure(candidate, b.rows)]
  if (strict) {
    assert.deepEqual(shape(b.rows), shape(a.rows))
    assert.equal(b.bytes, a.bytes)
    assert.equal(carry[1].bytes, carry[0].bytes)
  } else {
    assert(b.bytes < a.bytes && b.rows.every(r => r.level))
    assert(carry[1].bytes < carry[0].bytes)
    if (process.env.DSH_TEST_CLI) assert(carry[1].repeated < carry[0].repeated)
  }
  summary.ptc.push({ everySteps, carry, steps: cadence(b).map(r => r[0]), context: b.rows.filter(r => r.wording === 'context').map(r => r.step),
    bytes: [a.bytes, b.bytes], pause: [a.rows.length - cadence(a).length, b.rows.length - cadence(b).length] })

  for (const name of names) {
    const run = fixed(name)
    for (const s of run.timing) assert.equal([...(prose[name][s.step] ?? '')].length, +s.textChars)
    const play = async (dir, speak = actual) => {
      const lengths = new Map()
      const { rows, statics } = await replayHooks(run, dir, everySteps, speak, {
        onCue: (n, value) => lengths.set(n, Buffer.byteLength(value)),
        added: name === 'live' ? added : undefined, refund: 'surface', prose: prose[name],
      })
      checkSections(dir, statics)
      assert(rows.every(r => lengths.get(r.n) === r.bytes))
      return rows
    }
    const old = await play(reference), now = await play(candidate)
    checkSchedule(now, old, name)
    const afterEight = rows => {
      const turns = new Map()
      return asks(rows).filter(r => {
        const turn = run.timing[r.n - 1].turn
        turns.set(turn, 1 + (turns.get(turn) ?? 0))
        return turns.get(turn) > 8
      }).map(r => r.n)
    }
    assert.deepEqual(afterEight(now), afterEight(old))
    assert(total(now) <= total(old))
    summary.long.push({ name, everySteps, steps: run.timing.length, folds: run.boundaries.size,
      second: where(now).filter(n => n > run.timing.length / 2).length,
      asks: where(now).length, afterEight: afterEight(now).length, bytes: [total(old), total(now)],
      peak: Math.max(0, ...now.map(r => r.active)) })
    if (name === 'live') {
      const stop = s => +s.step < 37 && actual(s)
      const later = await play(candidate, stop)
      const earlier = await play(reference, stop)
      assert.deepEqual(where(later), where(earlier))
      if (strict) checkSchedule(later, earlier, name + ' after silence')
      const positions = where(later).filter(n => n >= 37)
      assert(positions.length && !positions.some(n => added.has(n)))
      summary.late.push({ everySteps, positions })
    }
  }
}
if (stress) {
  summary.moved = await moveReport()
  summary.steering = await steering()
  summary.pressure = await pressure()
}
console.log(JSON.stringify(summary, null, 2))

// Move the only public sentence within the captured PTC timing. The
// first and final requests stay fixed. A plan, a verified result and
// the previous build must preserve every ordinary opportunity here.
async function moveReport() {
  const summary = []
  for (const everySteps of [3, 6]) {
    const stats = { everySteps, positions: 0, following: 0, pause: [0, 0, 0], shortestMs: Infinity }
    const schedule = r => r.rows.filter(c => c.level).map(c => c.step)
    for (let responseAt = 2; responseAt < quietTask.steps.length; responseAt++) {
      const play = (dir, reply) => replayQuietTask(dir, { everySteps, responseAt, reply })
      const before = await play(reference), next = await play(candidate)
      const fact = await play(candidate, '已发现配置冲突，正在检查下一项。')
      assert.deepEqual(schedule(next), schedule(before))
      assert.deepEqual(schedule(fact), schedule(before))
      if (strict) {
        assert.deepEqual(shape(next.rows), shape(before.rows))
        const previousFact = await play(reference, '已发现配置冲突，正在检查下一项。')
        assert.deepEqual(shape(fact.rows), shape(previousFact.rows))
      }
      assert(next.bytes <= before.bytes)
      assert(!next.rows.some(r => !r.level))
      for (const [i, r] of [before, next, fact].entries()) stats.pause[i] += r.rows.length - schedule(r).length
      const following = next.rows.find(c => c.step > responseAt)
      if (following) {
        const start = responseAt === quietTask.plan[0] ? quietTask.plan[1] : quietTask.steps[responseAt - 1][1]
        const wait = following.at - start
        assert(wait >= 60_000)
        stats.shortestMs = Math.min(stats.shortestMs, wait)
        stats.following++
      }
      stats.positions++
    }
    assert.equal(stats.following, 74)
    if (!strict) assert(stats.pause[0] > 0 && stats.pause[2] > 0)
    summary.push(stats)
  }
  return summary
}

// Reuse the five multi-agent histories with extra human messages. Match
// the original positions, aggregate text, and the first eligible request
// after a steer. These outcomes say nothing about real model compliance.
async function steering() {
  const totals = { ordinary: 0, augmented: 0, progress: 0, afterEight: 0, bytes: [0, 0], peak: 0, web: 0 }
  for (const run of recordings) {
    const a = await replay(run, reference)
    const b = await replay(run, candidate)
    checkSections(reference, a.statics)
    checkSections(candidate, b.statics)
    assert.deepEqual({ ...b, statics: a.statics }, a, run.name)
    totals.web += a.turns.length
  }
  for (const name of names.slice(0, 5)) {
    const run = fixed(name)
    const middle = Math.max(+run.recorded.filter(s => +s.ask)[7].step, [...run.boundaries.keys()][1])
    const work = '补充检查第三个文件。'
    const edits = [
      [[+run.recorded[0].step + 1, work]],
      [[2, '只要最终结果。'], [5, '恢复阶段汇报。']],
      [[middle + 1, work], [middle + 2, '再核对运单。'], [middle + 3, work]],
      Array.from({ length: Math.floor((run.timing.length - 1) / 8) }, (_, i) => [8 * i + 2, work]),
    ]
    for (const every of [3, 6]) {
      async function compare(speak, inputs) {
        const play = async dir => (await replayHooks(run, dir, every, speak, {
          refund: 'surface', added: inputs, prose: speak === actual ? prose[name] : undefined,
        })).rows
        const a = await play(reference), b = await play(candidate)
        checkSchedule(b, a, name + '/' + every + '/' + (inputs?.size ?? 0))
        if (!inputs) { totals.ordinary++; return }
        assert(!b.some(r => inputs.has(r.n)))
        totals.augmented++
        totals.progress += asks(b).length
        totals.bytes[0] += total(a)
        totals.bytes[1] += total(b)
        totals.peak = Math.max(totals.peak, ...b.map(r => r.active))
        const turnCounts = new Map()
        for (const r of asks(b)) {
          const turn = run.timing[r.n - 1].turn
          const count = (turnCounts.get(turn) ?? 0) + 1
          turnCounts.set(turn, count)
          if (count > 8) totals.afterEight++
        }
      }
      await compare(actual)
      await compare(s => +s.step <= +run.recorded[7].step && actual(s))
      await compare(() => false)
      for (const input of edits) {
        const schedule = new Map(input)
        await compare(actual, schedule)
        await compare((s, cue) => cue && !cue.pause && !cue.group, schedule)
        await compare(s => +s.step <= input[0][0] && actual(s), schedule)
      }
    }
  }
  assert.deepEqual([totals.web, totals.ordinary, totals.augmented], [65, 30, 120])
  return totals
}

// Extend one fixed trace with synthetic single-result reads. The supplied
// period is a controlled native replacement schedule, not an auto-fold claim.
function extended(base, length, duration, period, failed = false) {
  const keep = base ? 36 : 0
  const timing = base?.timing.slice(0, keep) ?? []
  const usage = base?.usage.slice(0, keep) ?? []
  const boundaries = new Map([...(base?.boundaries ?? [])].filter(([n]) => n <= keep))
  const from = +(base?.timing[keep].startMs ?? duration)
  let phase = +(base?.timing[keep].phase ?? 0)
  for (let n = keep + 1; n <= length; n++) {
    const startMs = from + (n - keep - 1) * duration
    const fold = !!period && n % period === 0
    timing.push({ turn: '1', step: n, localStep: String(n), phase, startMs,
      textChars: 0, tools: 'read', commitMs: startMs + 1000, endMs: startMs + duration - 300,
      failedFold: Number(failed && fold), foldEndMs: fold && !failed ? startMs + duration - 1 : '' })
    usage.push({ mainStep: n, inputTokens: 8000, cacheReadTokens: 0, cacheWriteTokens: 0 })
    if (fold && !failed) { phase++; boundaries.set(n, n - 3) }
  }
  return { legacy: '1.0.7', recorded: base?.recorded ?? [], timing, usage, boundaries,
    handoffs: new Set([...(base?.handoffs ?? [])].filter(n => n <= keep)),
    snapshots: new Set([...(base?.snapshots ?? [])].filter(n => n <= keep)),
    failedCalls: new Map([...(base?.failedCalls ?? [])].filter(([n]) => n <= keep)) }
}

async function pressure() {
  const fixture = fixed('live')
  const result = { stops: 0, long: [], cap: [], multi: 0 }
  for (const every of [3, 6]) {
    for (const refund of ['surface', 'none']) {
      const run = dir => replayHooks(fixture, dir, every, actual, {
        added, refund, prose: prose.live, sweep: async drive => {
          const positions = []
          for (let cut = resume; cut <= fixture.timing.length; cut++) {
            const rows = await drive(s => +s.step < cut && actual(s))
            positions.push(where(rows))
          }
          return positions
        },
      })
      const current = await run(candidate)
      assert.deepEqual(current, await run(reference))
      result.stops += current.length
    }
    for (const duration of [5000, 20000, 30000]) for (const period of [0, 100, 200, 300]) {
      const data = extended(fixture, 1200, duration, period)
      for (const extra of [false, true]) {
        const inputs = new Map(added)
        if (extra) for (let i = 125; i < 1200; i += 150) inputs.set(i, ['继续核对差异。', '检查收尾细节。'])
        const run = dir => replayHooks(data, dir, every, actual, {
          refund: 'surface', added: inputs, prose: prose.live, sweep: drive => drive(actual),
        })
        const rows = await run(candidate)
        const previous = await run(reference)
        assert.deepEqual(where(rows), where(previous), [every, duration, period, extra].join('/'))
        assert(!rows.some(r => inputs.has(r.n)))
        const peak = Math.max(...rows.map(r => r.active)), count = Math.max(...rows.map(r => r.live))
        assert(peak <= 2048 && count <= 64)
        result.long.push({ every, duration, period, extra, last: where(rows).at(-1),
          asks: where(rows).length, secondHalf: where(rows).filter(n => n > 600).length, peak, count })
      }
    }
  }
  for (const [fold, failed] of [[0, false], [194, true], [194, false], [195, false], [196, false]]) {
    const data = extended(null, 215, 30000, fold, failed)
    const run = async dir => (await replayHooks(data, dir, 3, () => false, {
      added: new Map([[193, '补充核对另一项内容。']]), refund: 'surface',
    })).rows
    const rows = await run(candidate)
    assert.deepEqual(where(rows), where(await run(reference)))
    assert.equal(rows[63].n, 192)
    assert.equal(rows[63].live, 64)
    assert.equal(rows[64]?.n, fold && !failed ? fold + 1 : undefined)
    result.cap.push({ fold, failed, bytes: rows[63].active, next: rows[64]?.n ?? null })
  }
  for (const prior of [0, 3, 16]) for (const steer of [false, true]) {
    let at = 0
    const turn = (n, ms, inputs = {}) => {
      const timing = Array.from({ length: n }, (_, i) => [(i + 1) * ms, (i + 1) * ms + 100])
      const t = { at, timing, inputs: { 1: '核验数据。', ...inputs }, reports: [], answers: [n] }
      at += n * ms + 1000
      return t
    }
    const changes = { 193: '补充核对另一项内容。', 198: '暂停阶段输出。', 199: '恢复阶段汇报。', 213: '继续核对。' }
    const turns = Array.from({ length: prior }, () => turn(5, 1000))
    turns.push(turn(240, 30000, steer ? changes : {}), turn(5, 1000))
    const positions = async dir => (await replay({ n: 3, cooldown: 60, turns }, dir)).turns.map(t => t.map(r => r[0]))
    const current = await positions(candidate)
    assert.deepEqual(current, await positions(reference))
    assert.equal(current[prior].length, 64)
    assert.deepEqual(current.at(-1), [4])
    result.multi++
  }
  assert.deepEqual([result.stops, result.long.length, result.cap.length, result.multi], [220, 48, 5, 6])
  return result
}
