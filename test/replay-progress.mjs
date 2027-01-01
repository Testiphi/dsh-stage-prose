// Offline only. Run from the repository root with a sanitized observation
// directory and an extracted v1.0.6 tree. A third path can be a staged package.
// No transcript, tool output, user data or credentials are needed.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { anchor, exclusion, truncated } from './fixtures/fold-receipts.mjs'

const [trace, reference, candidate = '.'] = process.argv.slice(2)
assert(trace && reference, 'Use node test/replay-progress.mjs TRACE_DIR V106_DIR [CANDIDATE_DIR]')
const read = (dir, name) => JSON.parse(readFileSync(join(dir, name), 'utf8'))
const { turns } = read(trace, 'observed.json')
const steps = read(trace, 'timeline.json')
const evidence = read(trace, 'receipt-evidence.json')
const committed = steps.filter(s => s.commit != null)
const recorded = committed.filter(s => s.nudge)
const at = seconds => 1_800_000_000_000 + Math.round(seconds * 1000)
const text = text => ({ type: 'text', text })
const key = s => s.turn + '/' + s.n
const positive = s => s.level > 0
const handoff = { dispatch: 'dispatched', review: 'completed', blocker: 'error' }

// This export records one root per tool step, with successful PTC operations,
// tool error flags and input totals. Refuse to guess other missing information.
assert.equal(read(reference, 'package.json').version, '1.0.6')
assert.equal(evidence.length, committed.flatMap(s => s.folds ?? []).length)
for (const [i, s] of committed.entries()) {
  assert(!s.novelNotices?.length)
  assert(s.tools.length === 0 || (s.tools.length === 1 && s.tools[0] === 'run_code' && s.result != null))
  if (!s.folds?.length) continue
  const next = committed[i + 1]
  const item = evidence.find(v => v.turn === s.turn && v.step === s.n)
  assert(item?.paired && item.unique && s.folds.length === 1)
  assert.equal(item.protected, !!s.protectedNotices?.includes(0))
  assert.equal(item.saved, s.folds[0][1])
  assert.equal(next.turn, s.turn)
  assert.equal(next.n, s.n + 1)
  assert.equal(item.drop, s.inputTotal - next.inputTotal)
}

function receipt(s, control) {
  const [blocks, saved] = s.folds[0]
  const id = 10000 + s.turn * 1000 + 2 * s.n
  const suffix = !s.protectedNotices?.length ? '' :
    control ? ' Unclassified warning.' : exclusion + anchor + truncated
  return '[Compressed m' + id + '–m' + (id + 1) + ' → ' + blocks + ' block(s), ~' +
    saved + ' tokens saved.' + suffix + '] folded at 2026-01-01 00:00:00'
}

// Drive the actual plugin hooks. Recorded prose, tool content, identities,
// IDs and ranges are represented by placeholders. The clock and response
// classes stay frozen, including after the candidate changes its behavior.
async function replay(dir, everySteps, { control = false, empty = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'stage-prose-replay-'))
  const old = { now: Date.now, home: process.env.DSH_HOME }
  const dataDir = join(home, 'plugin-data', 'dsh-stage-prose')
  let time = at(0), seq = 0
  const rows = [], accepted = []
  try {
    process.env.DSH_HOME = home
    Date.now = () => time
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({
      schemaVersion: 2, everySteps, coordinateTimeline: false, debugLog: true,
    }))
    const guidancePath = join(dataDir, 'guidance.md')
    const guidance = dir => readFileSync(join(dir, 'defaults', 'guidance.md'), 'utf8').replaceAll('\r\n', '\n').trim()
    const oldFile = guidance(reference).replaceAll('\n', '\r\n') + '\r\n'
    writeFileSync(guidancePath, oldFile)
    const { apply } = await import(pathToFileURL(resolve(dir, 'index.js')).href)
    const { ReminderBudget } = await import(pathToFileURL(resolve(dir, 'core/budget.js')).href)
    const handlers = new Map()
    const sections = []
    apply({
      effect: fn => fn(),
      on: (name, fn) => handlers.set(name, fn),
      systemPrompt: { section: section => sections.push(section) },
    })
    const session = { id: 'session-replay' }
    // The final fold can be followed by no more nudges. A second, passive
    // budget observes the same events to check acknowledgement independently.
    let observer, count, current
    const send = (type, data, surfaceOp) => {
      const event = { type, data, surfaceOp, seq: ++seq }
      handlers.get('session/event')(session, event)
      observer.observe(event, session)
      if (type !== 'assistant/message' && type !== 'tool/ptc-dispatch') return
      const acp = Number(/ acp=(\d+)/.exec(observer.diagnostics())[1])
      if (acp > count) accepted.push(key(current))
      count = acp
    }
    assert.equal(sections[0].text().replaceAll('\r\n', '\n').trim(), guidance(dir))
    assert.equal(readFileSync(guidancePath, 'utf8'), oldFile)
    writeFileSync(guidancePath, oldFile + 'CUSTOM')
    assert(sections[0].text().endsWith('CUSTOM'))
    writeFileSync(guidancePath, oldFile)
    const statics = sections.map(section => Buffer.byteLength(section.text().replaceAll('\r\n', '\n').trim()))
    for (const { turn, ts, end } of turns) {
      observer = new ReminderBudget(turn)
      count = 0
      time = at(ts)
      send('turn/start', { turn })
      for (const s of steps.filter(s => s.turn === turn)) {
        current = s
        time = at(s.start)
        const step = s.n
        const messages = []
        const add = source => messages.push({ id: 'admit-' + messages.length + '-' + seq,
          role: 'user', source, content: [text('分阶段处理')] })
        if (s.steer) add({ kind: 'user' })
        for (const kind of s.extra ?? []) if (kind !== 'subagent-settled') add({ kind })
        for (const stopReason of s.settled ?? []) add({ kind: 'subagent-settled', form: 'notice', stopReason })
        const decision = await handlers.get('agent/pre-step')({ agent: { session }, turn, step },
          async () => ({ kind: 'enter', messages }))
        send('step/start', { turn, step })
        for (const item of decision.messages) {
          send('user/message', item, 'append')
          if (item.source.kind !== 'stage-prose-nudge') continue
          const instruction = item.content[0].text
          assert(!s.steer && s.commit != null)
          rows.push({ turn, n: step, units: Buffer.byteLength(instruction),
            bare: instruction === '（过程提醒）', at: s.start, count })
        }
        if (s.commit == null) continue
        time = at(s.commit)
        const id = 'root-' + seq
        const content = s.kind === 'none' ? [] : [text('已核实。')]
        if (s.tools.length) content.push({ type: 'tool-call', name: 'run_code', id })
        send('assistant/message', { turn, step, usage: { inputTokens: s.inputTotal },
          message: { source: { kind: 'model', provider: 'offline', model: 'fixture' }, content },
          stream: s.at == null ? [] : [{ type: 'chunk', chunk: { type: 'text-delta', text: '已' }, time: at(s.at) }],
        }, 'append')
        if (s.tools.length) {
          send('tool/call', { turn, step, callId: id, name: 'run_code' })
          time = at(s.result)
          for (let i = 0; i < (s.announced ?? 0); i++) send('subagent/catalog', { childId: 'child-' + seq })
          for (const [name, discovery] of s.okOps ?? []) {
            send('tool/ptc-dispatch', { rootCallId: id, name, isError: false,
              arguments: discovery ? { file_path: 'example.md' } : {},
              content: [text(name === 'compress' ? receipt(s, control) : 'sample')],
            })
          }
          send('tool/result', { turn, step, message: { toolCallId: id,
            content: [text(empty ? '(run_code completed with no output)' : 'sample')], isError: s.toolError } }, 'append')
        }
        send('step/end', { turn, step })
      }
      time = at(end)
      send('turn/end', { turn })
    }
    handlers.get('session/disposed')(session)
    const log = readFileSync(join(dataDir, 'diagnostics.log'), 'utf8')
      .split('\n').filter(line => line.includes(' nudge '))
    assert.equal(log.length, rows.length, 'Incomplete diagnostic data')
    const sizes = new Map()
    for (const [i, row] of rows.entries()) {
      const d = Object.fromEntries([...log[i].matchAll(/(\w+)=([-\w]+)/g)].map(([, k, v]) => [k, v]))
      assert.equal(d.turn + '/' + d.step, key(row))
      assert.equal(+d.acp, row.count)
      delete row.count
      const size = (sizes.get(row.turn) ?? 0) + row.units
      sizes.set(row.turn, size)
      assert(+d.live <= 64 && size <= 2048 && +d.retired === 0 && +d.bytes === size)
      Object.assign(row, { trigger: d.trigger, level: +d.level, silent: +d.silent,
        focus: d.focus, wording: d.wording, live: +d.live, bytes: size, acp: +d.acp })
    }
    return { statics, rows, accepted }
  } finally {
    Date.now = old.now
    if (old.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old.home
    rmSync(home, { recursive: true, force: true })
  }
}

const schedule = row => [row.turn, row.n, row.trigger, row.level, row.silent]
const shape = row => [...schedule(row), row.units, row.live, row.bytes, row.acp]
const countBy = (rows, select) => {
  const counts = {}
  for (const row of rows) {
    const k = select(row)
    counts[k] = (counts[k] ?? 0) + 1
  }
  return counts
}
const longest = rows => {
  let run = 0, peak = 0, turn
  for (const r of rows) {
    if (r.turn !== turn) run = 0
    turn = r.turn
    run = r.bare ? run + 1 : 0
    peak = Math.max(peak, run)
  }
  return peak
}

function stats(rows) {
  const focus = rows.filter(r => r.focus)
  return {
    total: rows.length, prompts: rows.filter(positive).length, bytes: rows.reduce((n, r) => n + r.units, 0),
    bare: rows.filter(r => r.bare).length, longestBare: longest(rows),
    retries: rows.filter(r => r.wording === 'retry').length, context: rows.filter(r => r.wording === 'context').length,
    focused: focus.length, kinds: countBy(focus, r => r.focus),
    team: focus.filter(r => handoff[r.focus]).length,
  }
}

const scenarios = []
for (const everySteps of [3, 6]) {
  const before = await replay(reference, everySteps)
  if (everySteps === 3) {
    const actual = recorded.map(s => shape({ ...s, ...s.nudge }))
    assert.deepEqual(before.rows.map(shape), actual, 'Reference diverged from the observation')
  }
  const unchanged = await replay(candidate, everySteps, { control: true })
  const keys = new Set(unchanged.rows.map(key))
  const surviving = before.rows.filter(r => keys.has(key(r)))
  for (const prior of before.rows.filter(r => !keys.has(key(r)))) assert.equal(prior.trigger, 'pause')
  assert.deepEqual(unchanged.rows.map(schedule), surviving.map(schedule))
  for (const [i, row] of unchanged.rows.entries()) {
    // A longer reminder is allowed only if earlier savings already cover
    // it at this exact point, not merely by the end of the turn.
    assert(row.bytes <= surviving[i].bytes)
    if (row.wording === 'context') {
      assert(row.live > 4 && row.units <= 63 && !handoff[row.focus])
    } else {
      // Omitting a pause can move a periodic stock refresh. The longer
      // 33-byte cue can only replace an 18-byte signal after that omission.
      if (row.units > surviving[i].units) {
        assert.equal(row.live + 1, surviving[i].live)
        assert.deepEqual([row.units, surviving[i].units], [33, 18])
      }
      if (row.focus) assert(row.live > 4 && row.units <= 18)
    }
  }
  const after = await replay(candidate, everySteps)
  const normal = evidence.filter(e => !e.protected).map(e => e.turn + '/' + e.step)
  const confirmed = evidence.map(e => e.turn + '/' + (e.step + Number(e.protected)))
  assert.deepEqual(before.accepted, normal)
  assert.deepEqual(unchanged.accepted, normal)
  assert.deepEqual(after.accepted, confirmed)
  assert(after.statics.every((n, i) => n <= before.statics[i]))
  const empty = await replay(candidate, everySteps, { empty: true })
  assert.deepEqual(empty.rows.map(schedule), after.rows.map(schedule))
  assert(empty.rows.every(row => !row.focus || ['review', 'blocker'].includes(row.focus)))
  let matchedHandoffs
  // Independent shortlist made from event metadata before development. It
  // has no role in choosing messages, and only concerns the recorded cadence.
  if (everySteps === 3 && existsSync(join(trace, 'possible-targets.json'))) {
    const expected = read(trace, 'possible-targets.json').flatMap(({ turn, eligible }) =>
      eligible.map(e => [turn, e.step, e.type]))
    const selected = after.rows.filter(r => handoff[r.focus]).map(r => [r.turn, r.n, handoff[r.focus]])
    assert.deepEqual(selected, expected)
    matchedHandoffs = selected.length
  }
  const compare = (a, b) => a.filter(s => !b.some(t => key(t) === key(s))).map(key)
  const byTurn = turns.map(({ turn }) => {
    const select = rows => rows.filter(r => r.turn === turn)
    return { turn, before: stats(select(before.rows)), after: stats(select(after.rows)) }
  })
  scenarios.push({
    everySteps, statics: [before.statics, after.statics], byTurn,
    accepted: [before.accepted, after.accepted], matchedHandoffs,
    afterEight: [before, after].map(run => stats(run.rows.filter(r => r.live > 8))),
    before: stats(before.rows), after: stats(after.rows), noProtected: stats(unchanged.rows), empty: stats(empty.rows),
    added: compare(after.rows, before.rows), removed: compare(before.rows, after.rows),
    rows: after.rows,
  })
}
// Count a historical miss only in the original data. Never treat a
// counterfactual reminder as a model response or score a changed prompt.
const reports = committed.filter(s => s.kind === 'report')
let misses = 0, longestMisses = 0
for (const [i, s] of committed.entries()) {
  if (s.steer || s.turn !== committed[i - 1]?.turn || s.kind === 'report') misses = 0
  if (s.nudge?.level > 0 && s.kind === 'none') longestMisses = Math.max(longestMisses, ++misses)
}
const nextStep = committed.filter((s, i) => !s.steer && !s.nudge && s.kind === 'report' &&
  committed[i - 1]?.turn === s.turn && committed[i - 1].nudge?.level > 0)
console.log(JSON.stringify({
  recorded: {
    steps: committed.length, turns: turns.length, reports: reports.length,
    onCue: reports.filter(s => s.nudge?.level > 0).length, nextStep: nextStep.length, longestMisses,
    messages: recorded.length, receipts: evidence.length, protected: evidence.filter(e => e.protected).length,
    launches: committed.reduce((n, s) => n + (s.announced ?? 0), 0),
    settlements: committed.flatMap(s => s.settled ?? []).length,
  },
  scenarios,
}, null, 2))
