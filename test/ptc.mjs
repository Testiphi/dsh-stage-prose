import assert from 'node:assert/strict'
import test from 'node:test'
import { isPlanOnly } from '../core/narration.js'
import { PtcBatch } from '../core/ptc.js'
import { createProgressMiddleware } from '../core/progress.js'
import { issue, pairedIssue, replayIssue } from './fixtures/issue-ptc.mjs'

const split = text => /慢查逐项等结果|Await items one by one/.test(text)
const signal = rows => rows.filter(r => split(r.value)).map(r => r.step)
const shape = rows => rows.map(({ value, ...stats }) => stats)
const text = text => ({ type: 'text', text })
const append = 'append'
const origin = 1_800_000_000_000
const serial = (...seconds) => {
  let at = 0
  return seconds.map(s => { const start = at; at += s * 1000; return [start, at] })
}
const slow = serial(20, 20, 20, 20, 20)

test('the two reference runs keep their cue positions and checkpoint refunds with the new stock guidance', async () => {
  for (const [version, steps, operations, expected, carried] of [
    ['1.0.0', 16, 120, [[7, 33], [13, 33]], 429],
    ['1.0.8-dev.12', 22, 116, [[7, 216], [8, 60], [22, 21]], 2445],
  ]) {
    const frames = pairedIssue(version)
    assert.equal(frames.length, steps)
    assert.equal(frames.flatMap(f => f.ops).length, operations)
    for (const everySteps of [3, 6]) {
      const actual = await replayIssue('.', { everySteps, frames })
      assert.deepEqual(actual.rows.map(r => [r.step, r.bytes]), expected)
      assert.equal(actual.carried, carried)
      assert.equal(actual.remaining, 1)
    }
  }
})

test('concise findings can share an update, while silence still allows a follow-up', async () => {
  // Editorial examples, not model outputs. Preserve all dispatch times.
  const frames = pairedIssue('1.0.8-dev.12')
  const update = (step, text) => { frames[step - 1].reply = text }
  update(7, 'streamstamp 的修复已经合并，我继续找还没人接手的问题。')
  update(8, '')
  update(9, '另外几个项目要么已有人接手，要么原作者没有持续维护。clipdates 值得继续核对。')
  assert(!isPlanOnly(frames[6].reply) && !isPlanOnly(frames[8].reply))
  const play = everySteps => replayIssue('.', { everySteps, frames })
  const asks = result => result.rows.filter(r => r.level > 0).map(r => [r.step, r.trigger])
  for (const every of [3, 6]) {
    assert.deepEqual(asks(await play(every)), [[7, 'time']])
  }
  update(9, '')
  for (const every of [3, 6]) {
    assert.deepEqual(asks(await play(every)), [[7, 'time'], [10, 'follow']])
  }
})

// Synthetic log-only subcalls. Overlap, host pauses and time after the
// last subcall must not be summed as sequential work.
function events(windows = slow, { turn = 1, step = 1, at = origin, name = 'search', visible = false } = {}) {
  const rootCallId = 'root-' + step
  const call = { type: 'tool-call', id: rootCallId, name: 'run_code' }
  const message = { source: { kind: 'model' }, content: visible ? [text(typeof visible === 'string' ? visible : '已核对。'), call] : [call] }
  const sub = windows.flatMap(([start, end], i) => {
    const keys = { rootCallId, subCallId: 'child-' + i, name: Array.isArray(name) ? name[i] : name }
    return [
      { type: 'tool/ptc-dispatch-start', data: keys, time: at + start },
      { type: 'tool/ptc-dispatch', data: { ...keys, isError: false }, time: at + end },
    ]
  }).sort((a, b) => a.time - b.time)
  return [
    { type: 'assistant/message', data: { step, turn, message }, time: at, surfaceOp: append },
    { type: 'tool/call', data: { step, turn, name: call.name, callId: rootCallId }, time: at },
    ...sub,
    { type: 'tool/result', data: { step, turn, message: { role: 'tool', toolCallId: rootCallId,
      content: [text('sample')], isError: false } }, time: sub.at(-1)?.time ?? at, surfaceOp: append },
  ]
}
const eligible = log => {
  const meter = new PtcBatch(1)
  for (const event of log) meter.observe(event)
  return meter.slow
}

test('only a completed batch with distributed serial work qualifies', () => {
  const cases = [
    [serial(20, 20, 20), true], [serial(40, 10, 10), true],
    [serial(15, 15, 14.999), false], [serial(15, 15, 15), true],
    [serial(20, 20, 19.999), true], [serial(41, 10, 10), false],
    [serial(1, 180, 1, 1, 1), false], [serial(50, 50), false], [serial(100), false],
    [serial(...Array(120).fill(.25)), false],
    [[[0, 60_000], [0, 69_000], [0, 82_000], [0, 119_000]], false],
    [[[0, 1000], [60_000, 61_000], [125_000, 126_000]], false],
    [[[0, 20_005], [20_004, 40_009], [40_008, 60_013]], true],
    // Only the 10 + 10 + 30 seconds of exclusive work count here.
    [[[0, 40_000], [10_000, 50_000], [50_000, 80_000]], true],
    [[[0, 40_000], [10_000, 50_000], [50_000, 74_999]], false],
    [[...Array.from({ length: 17 }, () => [0, 1200]), [2000, 22_000], [22_000, 42_000], [42_000, 62_000]], false],
  ]
  for (const [windows, ok] of cases) assert.equal(eligible(events(windows)), ok, JSON.stringify(windows))
  for (const name of ['write', 'edit', 'apply_patch', 'compress', 'todo_write', 'subagent',
    'wait_agent', 'list_agents', 'interrupt_agent', 'send_message', 'team_task_create', 'team_task_update',
    'team_task_list', 'team_task_get']) {
    assert(!eligible(events(slow, { name })))
  }
  const empty = events([])
  empty.at(-1).time += 300_000
  assert(!eligible(empty))
})

test('unknown, incomplete, failed, reordered and superseded evidence fails closed', () => {
  for (const change of [
    r => { r[0].data.interrupted = true }, r => { r[0].surfaceOp = undefined },
    r => { r[0].data.message.source.kind = 'unknown' }, r => { r[0].data.turn++ },
    r => { r[0].data.message.content.push({ type: 'tool-call', name: 'read', id: 'other' }) },
    r => { r[1].data.callId = 'other' }, r => { r[1].data.step++ }, r => r.splice(1, 1),
    r => { r[3].data.isError = true }, r => { delete r[3].data.isError },
    r => { r[3].data.rootCallId = 'other' }, r => { r[3].data.name = 'lookup' },
    r => { r[3].data.subCallId = '' }, r => { r[4].time-- }, r => { r[4].time = NaN },
    r => r.splice(5, 1), r => r.splice(2, 1), r => r.splice(3, 0, r[2]),
    r => { r.at(-1).data.message.toolCallId = 'other' }, r => { r.at(-1).data.step++ },
    r => { r.at(-1).data.message.isError = true }, r => { r.at(-1).data.turn++ },
    r => { r.at(-1).surfaceOp = undefined }, r => r.pop(),
    r => { r.at(-1).data.message.content = [] }, r => { r.at(-1).data.message.content = [text(' ')] },
  ]) {
    const log = events()
    change(log)
    assert(!eligible(log), String(change))
  }
  for (const type of ['user/message', 'assistant/attempt', 'turn/end', 'step/start', 'compaction/start', 'subagent/catalog']) {
    assert(!eligible([...events(), { type }]))
    const log = events()
    log.splice(5, 0, { type })
    assert(!eligible(log))
  }
})

test('the recorded 109 dispatches distinguish fast runs, a timeout and six distributed batches at 45 s', () => {
  const long = []
  for (const { row, step, call, ops } of issue) {
    if (!call) continue
    const log = events(ops.map(s => [s.start, s.end]), { step, name: ops.map(s => s.name) })
    for (const event of log.filter(e => e.type === 'tool/ptc-dispatch')) {
      event.data.isError = !ops[+event.data.subCallId.slice('child-'.length)].ok
    }
    log.at(-1).data.message.isError = !!+row.rootError
    if (eligible(log)) long.push(step)
  }
  assert.equal(issue.flatMap(r => r.ops).length, 109)
  assert.deepEqual(long, [2, 8, 9, 10, 16, 17])
})

test('dev.3 retains its recorded cues and gains one timed opportunity after a long reported batch', async () => {
  for (const everySteps of [3, 6]) {
    for (const silent of [false, true]) {
      const actual = await replayIssue('.', { everySteps, silent })
      const control = await replayIssue('.', { everySteps, silent, startsKnown: false })
      assert.deepEqual(actual.statics, [821, 293])
      assert.deepEqual(signal(actual.rows), [3])
      assert.deepEqual(signal(control.rows), [])
      assert.deepEqual(shape(actual.rows), shape(control.rows))
      if (!silent) {
        assert.match(actual.rows[1].value, /慢查逐项等待.*四十五秒.*首个未做项/)
        assert.match(control.rows[1].value, /本次提醒已结束/)
      }
      const sameFrom = silent ? 1 : 2
      assert.deepEqual(actual.rows.slice(sameFrom), control.rows.slice(sameFrom))
      assert.equal(actual.carried, control.carried)
      if (silent) continue
      assert.deepEqual(shape(actual.rows.slice(0, -1)), issue.filter(f => f.row.form).map(({ step, row }) => ({
        step, bytes: +row.bytes, level: +row.level, trigger: row.trigger, live: +row.liveCount, active: +row.liveBytes,
      })))
      assert.deepEqual(shape(actual.rows.slice(-1)), [
        { step: 18, bytes: 33, level: 2, trigger: 'time', live: 6, active: 774 },
      ])
      assert.equal(actual.carried, 10578 + 3 * 33)
      assert.equal(actual.remaining, 1)
    }
  }
})

// Exercise the middleware with a clock independent of all wall time.
// No provider and no host-side tool control.
function driver({ language = 'zh', stock = true, settings = {} } = {}) {
  let now = origin, seq = 0, turn = 0, step = 0
  const session = { surface: { nodes: [] } }, id = 'ptc-test'
  const m = createProgressMiddleware({ everySteps: 3, ...settings },
    { tiered: true, now: () => now, stockGuidance: () => stock })
  function observe(event) {
    const e = { ...event, time: event.time ?? now, seq: ++seq }
    if (e.surfaceOp === 'append') session.surface.nodes.push(seq)
    m.observeBudget(id, e, session)
    const { type, data } = e
    if (type === 'assistant/message') {
      m.endStep(id, { hasVisibleText: data.message.content.some(c => c.type === 'text'), tools: ['run_code'],
        interrupted: data.interrupted, planOnly: isPlanOnly(data.message, data.step === 1) }, e)
    }
    if (type === 'tool/ptc-dispatch' && !data.isError) m.ptcResult(id, { name: data.name })
  }
  function user(intent = 'work') {
    m.userMessage(id, language === 'zh' ? '继续检查' : 'Keep checking', intent)
    observe({ type: 'user/message', data: { source: { kind: 'user' } }, surfaceOp: append })
  }
  function nextTurn() {
    step = 0
    m.startTurn(id, ++turn)
    user()
  }
  nextTurn()
  function run(ops = slow, opts = {}) {
    observe({ type: 'step/start', data: { step: ++step, turn } })
    const log = events(ops, { step, turn, at: now, name: 'lookup', ...opts })
    opts.edit?.(log)
    for (const e of log) {
      now = e.time
      observe(e)
    }
    observe({ type: 'step/end', data: { turn, step } })
  }
  function cue(pending = [], available = true) {
    return m.beforeStep(id, {}, () => available, pending)
  }
  function submit() {
    const mid = 'hint-' + seq
    m.bindReminder(id, mid)
    observe({ type: 'user/message', data: { id: mid, source: { kind: 'stage-prose-nudge' } }, surfaceOp: append })
  }
  return { run, cue, submit, user, nextTurn, observe, wait: ms => { now += ms } }
}

const probe = serial(7), series = serial(12, 8, 8)
function preview(first, second) {
  const batch = new PtcBatch(1)
  for (const [i, opts] of [first, second].entries()) {
    const { windows, edit, ...args } = opts
    const log = events(windows, { step: i + 1, at: origin + i * 120_000, ...args })
    edit?.(log)
    batch.observe({ type: 'step/start', data: { turn: 1, step: i + 1 } })
    for (const e of log) batch.observe(e)
  }
  return Boolean(batch.pace)
}

test('the pacing sample needs two adjacent successful, slow runs of the same operation', () => {
  const one = { windows: probe }, many = { windows: series }
  for (const [windows, ok] of [
    [serial(12, 6, 5), true], [serial(11.999, 6, 5), false], [serial(13, 7, 4.999), false],
    [serial(12, 12), false], [serial(15, 15, 15), false], [serial(21, 5, 5), false],
    [serial(20, 5, 5), true], [serial(...Array(8).fill(5)), true],
    [[[0, 12_000], [11_999, 19_999], [19_999, 27_999]], true],
    [[[0, 12_000], [11_998, 19_998], [19_998, 27_998]], false],
    [[[0, 10_000], [0, 15_000], [0, 20_000]], false],
  ]) {
    assert.equal(preview(one, { windows }), ok, JSON.stringify(windows))
    assert.equal(preview({ windows }, one), ok, JSON.stringify(windows))
  }
  assert(!preview(many, many))
  assert(!preview(one, one))
  assert(!preview({ windows: serial(4.999) }, many))
  assert(!preview({ windows: serial(45) }, many))
  assert(!preview({ ...one, step: 0 }, many))
  assert(!preview(one, { ...many, step: 3 }))
  assert(!preview(one, { ...many, turn: 2 }))
  for (const name of ['verify', 'write', 'edit', 'subagent', 'todo_write', 'a'.repeat(129)]) {
    assert(!preview(one, { ...many, name }))
    if (name !== 'verify') assert(!preview({ ...one, name }, { ...many, name }))
  }
  for (const edit of [
    r => { r[0].data.interrupted = true }, r => { r[0].data.message.source.kind = 'other' },
    r => { r[3].data.isError = true }, r => { r[3].data.rootCallId = 'wrong' },
    r => { r[2].data.subCallId = r[3].data.subCallId = 'x'.repeat(257) },
    r => { r.at(-1).data.message.content = [] }, r => { r.at(-1).data.message.isError = true },
    r => { r.at(-1).data.message.toolCallId = 'different' },
    r => { r.at(-1).data.error = 'timeout' }, r => { r.pop() },
  ]) {
    assert(!preview({ ...one, edit }, many))
    assert(!preview(one, { ...many, edit }))
  }
  assert(!preview(one, { ...many, edit: r => { r[4].data.subCallId = r[5].data.subCallId = 'child-0' } }))
  for (const type of ['compaction/start', 'user/message', 'assistant/attempt', 'subagent/catalog', 'turn/end']) {
    assert(!preview({ ...one, edit: r => r.push({ type, data: {} }) }, many))
  }
})

test('only a slower second group without another report can raise a timing concern', () => {
  const run = (a, b, visible = false, wait = 0) => {
    const d = driver()
    d.run(a, { visible: true })
    d.run(b, { visible })
    d.wait(wait)
    return d.cue()?.trigger
  }
  const first = serial(7, 8, 7)
  assert.equal(run(first, series), 'pace')
  assert.equal(run(first, serial(9, 9, 9)), 'pace')
  assert.equal(run(serial(7, 7, 6), serial(8, 9, 8)), 'pace')
  for (const [a, b, visible, wait] of [
    [series, series], [series, first], [first, serial(8, 9, 9.999)],
    [serial(7, 7, 5.999), serial(8, 9, 8)], [first, series, true], [first, series, false, 10_000],
  ]) assert.notEqual(run(a, b, visible, wait), 'pace')
  for (let a = 16; a <= 34; a += 2) {
    const group = seconds => {
      const third = Math.floor(seconds * 1000 / 3)
      return [[0, third], [third, 2 * third], [2 * third, seconds * 1000]]
    }
    assert.equal(run(group(a), group(a + 7)) === 'pace', a >= 20 && a <= 26)
    assert.notEqual(run(group(a), group(a)), 'pace')
    assert.notEqual(run(group(a), group(a + 2)), 'pace')
    assert.notEqual(run(group(a), group(a + 7), true), 'pace')
    assert.notEqual(run(group(a), group(a + 7), false, 30_000), 'pace')
  }
})

test('only a completed leading checklist can be excluded from timing a homogeneous sample', () => {
  const first = { windows: serial(1, 11, 10, 18), name: ['todo_write', 'verify', 'verify', 'verify'] }
  const last = { windows: serial(10), name: 'verify' }
  assert(preview(first, last))
  assert(!preview({ ...first, name: ['todo_write', 'verify', 'read', 'verify'] }, last))
  assert(!preview({ ...first, name: ['todo_write', 'todo_write', 'verify', 'verify'] }, last))
  assert(!preview({ ...first, name: ['verify', 'todo_write', 'verify', 'verify'] }, last))
  assert(!preview({ ...first, edit: r => { r[3].data.isError = true } }, last))
  assert(!preview({ ...first, windows: [[0, 2], [1, 11_001], [11_001, 21_001], [21_001, 39_001]] }, last))
  assert(!eligible(events(serial(1, 20, 20, 20), first)))
})

test('pacing is optional, stays out of the report clock and leaves the first language boundary intact', () => {
  for (const language of ['zh', 'en']) for (const everySteps of [3, 6]) {
    const d = driver({ language, settings: { everySteps } })
    d.run(probe, { visible: true })
    assert.equal(d.cue(), null)
    d.run(series)
    assert.equal(d.cue([], false), null)
    const cue = d.cue()
    assert.deepEqual([cue.trigger, cue.level, cue.silent], ['pace', 0, 1])
    assert.match(cue.instruction, language === 'zh' ? /逐项查.*勿预排.*同项可并行.*满45秒.*断点/ : /Await each item.*45s.*first open item/)
    assert.equal(Buffer.byteLength(cue.instruction), language === 'zh' ? 62 : 64)
    d.submit()
    assert.equal(d.cue(), null)
    d.wait(55_000 - 1)
    assert.equal(d.cue(), null)
    d.wait(1)
    const due = d.cue()
    assert.equal(due.trigger, 'time')
    assert.equal(due.level, 2)
    // No additional operations: the ordinary time reminder is unchanged.
    const control = driver({ language, settings: { everySteps } })
    control.run(probe, { visible: true })
    control.run(series)
    control.wait(55_000)
    assert.deepEqual(due, control.cue())

    // With actual further batch work, reuse that same full cue for evidence.
    const active = driver({ language, settings: { everySteps } })
    active.run(probe, { visible: true })
    active.run(series)
    assert.equal(active.cue().trigger, 'pace')
    active.submit()
    active.run(serial(18, 18, 19))
    const result = active.cue()
    assert.equal(result.trigger, 'time')
    assert.equal(Buffer.byteLength(result.instruction), Buffer.byteLength(due.instruction))
    assert.match(result.instruction, language === 'zh' ? /核对原条件.*待核.*工具汇总/ : /In English.*pending.*tool totals/)
  }
})

test('an unpaced long series needs two late starts and exclusive work, even with publication jitter', () => {
  function seriesAt(windows, opts = {}, edit = () => {}) {
    const meter = new PtcBatch(1)
    const log = events(windows, { visible: true, ...opts })
    edit(log)
    for (const event of log) meter.observe(event)
    assert.equal(meter.overrun, false)
    assert.equal(meter.pace, null)
    return meter.longSeries
  }
  const edge = serial(15, 15, 15, 25, 20)
  assert(seriesAt(edge))
  for (const windows of [
    serial(15, 15, 15, 25, 19.999), serial(20, 20, 40, 20), serial(5, 5, 80, 5, 5),
    serial(20, 20, 20, 4, 20, 20), serial(...Array(33).fill(7)),
    [[0, 30_000], [0, 31_000], [31_000, 76_000], [76_000, 101_000], [101_000, 126_000]],
  ]) assert(!seriesAt(windows))
  assert(!seriesAt(edge, { name: ['lookup', 'lookup', 'other', 'lookup', 'lookup'] }))
  for (const edit of [
    r => { r[4].data.subCallId = r[5].data.subCallId = r[2].data.subCallId },
    r => { r.at(-2).data.isError = true }, r => { r.at(-1).data.message.isError = true },
    r => { r.at(-1).data.message.content = [] }, r => r.pop(),
    ...['compaction/start', 'assistant/attempt', 'user/message', 'turn/end'].map(type => r => r.push({ type })),
  ]) assert(!seriesAt(edge, {}, edit), String(edit))
  const skewed = serial(...Array(15).fill(7))
  for (let i = 1; i <= 10; ++i) skewed[i][0] -= 9
  assert(seriesAt(skewed))
  skewed[11][0]--
  assert(!seriesAt(skewed))
  const insufficient = serial(15, 15, 15, 15, 15, 15)
  insufficient[1][0]--
  assert(!seriesAt(insufficient), 'overlap is not exclusive time')
})

test('an unpaced long series only refines the first ordinary due return, without charging another cue', () => {
  for (const everySteps of [3, 6]) {
    const run = (opts = {}, windows = serial(...Array(15).fill(7))) => {
      const d = driver({ settings: { everySteps }, ...opts })
      d.run(windows, { visible: true })
      return d
    }
    const d = run()
    const control = run({}, serial(105))
    const revised = '同条报发现，满45s就交回'
    assert.equal(d.cue([], false), null)
    const cue = d.cue(), original = control.cue()
    assert.equal(cue.trigger, 'time')
    assert.equal(cue.instruction, revised)
    assert.equal(Buffer.byteLength(cue.instruction), Buffer.byteLength(original.instruction))
    assert.deepEqual({ ...cue, instruction: original.instruction }, original)
    for (const s of [d, control]) {
      s.submit()
      s.run(serial(...Array(15).fill(7)), { visible: true })
    }
    const next = d.cue()
    assert.equal(next.trigger, 'time')
    assert.equal(next.instruction, '同条报具体对象和新发现')
    assert.deepEqual({ ...next, instruction: revised }, control.cue())
    assert.notEqual(run({ stock: false }).cue()?.instruction, revised)
    assert.notEqual(run().cue([{ source: { kind: 'subagent-settled', form: 'notice', stopReason: 'completed' } }])?.instruction, revised)
    const quiet = run()
    quiet.user('silence')
    assert.equal(quiet.cue(), null)
    const steer = run()
    steer.user()
    assert.notEqual(steer.cue()?.instruction, revised)
  }
})

test('an earlier ordinary cue leaves one correction per turn, with no change after the early window', () => {
  const long = serial(...Array(12).fill(9))
  for (const language of ['zh', 'en']) for (const before of [1, 2, 3, 4]) {
    const trial = driver({ language }), single = driver({ language })
    for (let turn = 0; turn < 2; turn++) {
      if (turn) for (const d of [trial, single]) d.nextTurn()
      for (let n = 0; n < 10; n++) {
        trial.run(n < before ? serial(108) : long, { visible: true })
        single.run(serial(108), { visible: true })
        const a = trial.cue(), b = single.cue()
        assert(a && b)
        if (n < before || n >= 4) assert.deepEqual(a, b)
        else {
          const expected = n === before
            ? (language === 'zh' ? /45s.*交回/ : /yield at 45s/)
            : (language === 'zh' ? /具体对象和新发现/ : /item.*fact/)
          assert.match(a.instruction, expected)
          assert.equal(Buffer.byteLength(a.instruction), Buffer.byteLength(b.instruction))
          assert.deepEqual({ ...a, instruction: b.instruction }, b)
        }
        for (const d of [trial, single]) d.submit()
      }
    }
  }
})

test('one overrun requires a new slow dispatch after 45 s of completed work, not a late final return', () => {
  const run = (windows, opts = {}) => {
    const batch = new PtcBatch(1)
    for (const [i, sample] of [probe, series].entries()) {
      for (const e of events(sample, { step: i + 1 })) batch.observe(e)
    }
    assert.equal(batch.pace, 'sample')
    const step = opts.step ?? 3
    batch.observe({ type: 'step/start', data: { turn: 1, step } })
    batch.observe({ type: 'user/message', data: { source: { kind: 'stage-prose-nudge' } }, surfaceOp: append }, opts.kind ?? 'pace')
    if (opts.cancel) batch.observe({ type: opts.cancel, data: {} })
    const log = events(windows, { step, name: opts.name })
    opts.edit?.(log)
    for (const e of log) batch.observe(e)
    const observed = batch.overrun
    for (const e of events(slow, { step: step + 1 })) batch.observe(e)
    assert.equal(batch.overrun, false)
    return observed
  }
  assert(run(serial(15, 15, 15, 5)))
  assert(!run(serial(15, 15, 14.999, 10)))
  assert(!run(serial(15, 15, 15, 4.999)))
  assert(!run(serial(15, 15, 16)))
  assert(!run(serial(45, 10, 120)))
  assert(!run([[0, 1000], [65_000, 85_000], [90_000, 110_000]]))
  assert(!run([[0, 30_000], [10_000, 60_000], [60_000, 90_000], [90_000, 120_000]]))
  assert(run([[0, 20_000], [19_998, 40_000], [40_000, 59_000], [59_000, 84_000]]))
  for (const opts of [
    { step: 4 }, { kind: 'pause' }, { name: 'other' }, { name: ['search', 'search', 'other', 'search', 'search'] },
    { edit: log => { log.at(-2).data.isError = true } }, { edit: log => { log.at(-1).data.message.isError = true } },
    { edit: log => { log.at(-1).data.message.content = [] } }, { edit: log => log.pop() },
    ...['assistant/attempt', 'user/message', 'compaction/start', 'turn/end', 'subagent/catalog'].map(cancel => ({ cancel })),
  ]) assert(!run(slow, opts))
})

test('only a bound pace note refines the next due cue, then the evidence wording resumes', () => {
  for (const everySteps of [3, 6]) {
    const setup = () => {
      const d = driver({ settings: { everySteps } })
      d.run(probe, { visible: true })
      d.run(series)
      assert.equal(d.cue()?.trigger, 'pace')
      return d
    }
    const d = setup()
    d.submit()
    for (const expected of ['同条报发现，逐项等结果', '续查同条说进展，别累加']) {
      d.run(slow, { visible: true })
      const cue = d.cue()
      assert.equal(cue.trigger, 'time')
      assert.equal(cue.instruction, expected)
      assert.equal(Buffer.byteLength(cue.instruction), 33)
      d.submit()
    }
    for (const interrupt of [
      s => s.observe({ type: 'user/message', data: { id: 'unknown', source: { kind: 'stage-prose-nudge' } }, surfaceOp: append }),
      s => { s.submit(); s.user() },
      s => { s.submit(); s.observe({ type: 'compaction/start', data: { turn: 1 } }) },
      s => { s.submit(); s.observe({ type: 'assistant/attempt', data: { turn: 1 } }) },
    ]) {
      const s = setup()
      interrupt(s)
      s.run(slow, { visible: true })
      assert.notEqual(s.cue()?.instruction, '同条报发现，逐项等结果')
    }
    const quiet = setup()
    quiet.submit()
    quiet.user('silence')
    quiet.run(slow, { visible: true })
    assert.equal(quiet.cue(), null)
  }
})

test('steering, handoffs, custom settings and muted work take priority over a preview', () => {
  const run = (opts, action) => {
    const d = driver(opts)
    action?.(d)
    d.run(probe, { visible: true })
    d.run(series)
    return d
  }
  for (const settings of [{ everySteps: 2 }, { everySteps: 7 }, { enabled: false },
    { cooldownSeconds: 80 }, { fallbackSeconds: 120 }, { reminderZh: '个人提醒' }]) {
    assert.notEqual(run({ settings }).cue()?.trigger, 'pace')
  }
  assert.notEqual(run({ stock: false }).cue()?.trigger, 'pace')
  assert.equal(run({}, d => d.user('silence')).cue(), null)
  for (const reason of ['completed', 'error', 'cancelled']) {
    const cue = run({}).cue([{ source: { kind: 'subagent-settled', form: 'notice', stopReason: reason } }])
    assert.notEqual(cue?.trigger, 'pace')
  }
  const d = run({})
  d.user()
  assert.equal(d.cue(), null)
  d.run(series)
  assert.notEqual(d.cue()?.trigger, 'pace')
  d.nextTurn()
  d.run(probe, { visible: true })
  assert.notEqual(d.cue()?.trigger, 'pace')
})

const plan = '我先核对归档记录，再检查每个版本。'
const first = serial(15, 15, 15)

test('a first-step plan can get one finding cue at a verified 45 s return, never on the user message', () => {
  for (const everySteps of [3, 6]) {
    for (const seconds of [44.999, 45, 59.999, 60, 89.999, 90]) {
      const d = driver({ settings: { everySteps } })
      assert.equal(d.cue(), null)
      d.run(serial(15, 15, seconds - 30), { visible: plan })
      assert.equal(d.cue([], false), null)
      const cue = d.cue()
      if (seconds < 45) { assert.equal(cue, null); continue }
      assert.deepEqual([cue.trigger, cue.level, cue.silent], seconds < 90 ? ['opening', 1, 0] : ['time', 2, 0])
      assert.equal(cue.instruction, '先说对象和发现，再继续')
      assert.equal(Buffer.byteLength(cue.instruction), 33)
      d.submit()
      assert.equal(d.cue(), null)
      d.run(serial(.5), { visible: true })
      assert.equal(d.cue(), null)
    }
  }
  const en = driver({ language: 'en' })
  en.run(first, { visible: 'Let me check the remaining versions.' })
  assert.match(en.cue().instruction, /In English, say what you checked and what you found.*\n\nReport only/)
})

test('the opener accepts one setup step, preserves due work and does not delay a missed deadline', () => {
  const d = driver()
  d.run(serial(3), { visible: plan })
  assert.equal(d.cue(), null)
  d.run(first)
  const cue = d.cue()
  assert.deepEqual([cue.trigger, cue.silent], ['opening', 1])
  d.submit()
  d.run(serial(41.999))
  assert.equal(d.cue(), null)
  d.wait(1)
  assert.equal(d.cue().trigger, 'time')
  const normal = driver()
  normal.run(serial(10), { visible: plan })
  normal.run(serial(...Array(6).fill(9)))
  assert.equal(normal.cue().trigger, 'follow')
  const late = driver()
  late.run(serial(.2), { visible: plan })
  late.run(serial(.2))
  late.run(first)
  assert.equal(late.cue(), null)
  const replan = driver()
  replan.run(serial(.2))
  replan.run(first, { visible: '我将继续检查。' })
  assert.equal(replan.cue(), null)
})

test('a first cue cannot override a result, a custom clock, a steer, or uncertain evidence', () => {
  for (const visible of ['我先查到了一个问题。', '我先查了版本号。', '我先看完记录，发现存在冲突。',
    '我先检查。第一份通过了。', '接下来核对。已经确认选项。', '发现归档缺页。']) {
    const d = driver()
    d.run(first, { visible })
    assert.equal(d.cue(), null, visible)
  }
  for (const settings of [{ everySteps: 2 }, { everySteps: 7 }, { cooldownSeconds: 120 },
    { fallbackSeconds: 120 }, { reminderZh: '自定义' }, { enabled: false }]) {
    const d = driver({ settings })
    d.run(first, { visible: plan })
    assert.equal(d.cue(), null)
  }
  for (const options of [{ stock: false }, {}]) {
    const d = driver(options)
    if (options.stock !== false) d.user('silence')
    d.run(first, { visible: plan })
    assert.equal(d.cue(), null)
  }
  for (const windows of [serial(49), serial(45, 1, 1), [[0, 45_000], [0, 45_000], [0, 45_000]]]) {
    const d = driver()
    d.run(windows, { visible: plan })
    assert.equal(d.cue(), null)
  }
  for (const edit of [
    r => { r[0].data.interrupted = true }, r => { r.at(-1).data.message.content = [] },
    r => { r[3].data.isError = true }, r => { r.at(-1).data.message.isError = true },
    r => { r[3].data.turn = 2 }, r => { r[2].data.step = 2 }, r => r.splice(2, 1),
    r => { r[4].data.name = r[5].data.name = 'wait_agent' },
  ]) {
    const d = driver()
    d.run(first, { visible: plan, edit })
    assert.equal(d.cue(), null, String(edit))
  }
  for (const type of ['compaction/start', 'assistant/attempt', 'step/start', 'subagent/catalog']) {
    const d = driver()
    d.run(first, { visible: plan })
    d.observe({ type, data: {} })
    assert.equal(d.cue(), null)
  }
  for (const kind of ['user', 'unknown', 'subagent-settled']) {
    const d = driver()
    d.run(first, { visible: plan })
    assert.equal(d.cue([{ source: { kind, form: 'notice', stopReason: 'completed' } }]), null)
    d.user()
    assert.equal(d.cue(), null)
  }
})

test('English and Chinese ordinary reminders keep the existing schedule, levels and exact byte costs', () => {
  for (const language of ['zh', 'en']) {
    for (const level of [1, 2]) {
      const result = []
      for (const slowWork of [false, true]) {
        const d = driver({ language })
        if (level === 1) { d.run(serial(.1)); d.run(serial(.1)) }
        if (slowWork) d.run(level === 1 ? serial(21, 21, 21) : slow)
        else d.run(level === 1 ? serial(63) : serial(100))
        const cue = d.cue()
        assert.equal(split(cue.instruction), slowWork)
        assert.equal(cue.level, level)
        assert.equal(cue.language, language)
        if (language === 'en') assert.match(cue.instruction, /English.*\n\nReport only/)
        if (slowWork) {
          assert.match(cue.instruction, language === 'en'
            ? /If needed, use tools here.*Await items one by one.*45s.*results and the first open item/
            : /同条用工具继续.*每项查本批耗时.*结果和首个未做项.*快操作合批.*完成则答复/)
        }
        result.push([cue.trigger, cue.silent, Buffer.byteLength(cue.instruction)])
      }
      assert.deepEqual(result[0], result[1])
    }
  }
})

test('45 seconds changes the advice on a due cue without creating an extra request', () => {
  for (const language of ['zh', 'en']) {
    const results = []
    for (const seconds of [44.999, 45, 59.999]) {
      const d = driver({ language })
      d.run(serial(.2))
      d.run(serial(.2))
      d.run(serial(15, 15, seconds - 30))
      const cue = d.cue()
      assert.equal(split(cue.instruction), seconds >= 45)
      assert.equal(cue.trigger, 'steps')
      results.push([cue.silent, cue.level, Buffer.byteLength(cue.instruction)])
      d.submit()
      assert.equal(d.cue(), null)
    }
    assert.deepEqual(results, [results[0], results[0], results[0]])
    const early = driver({ language })
    early.run(serial(15, 15, 15))
    assert.equal(early.cue(), null)
  }
})

test('a due batch follow-up asks for the verified item, not a subtotal of dispatches', () => {
  const scoped = cue => /刚核实的对象|last item checked/.test(cue?.instruction)
  const grouped = serial(6, 6, 6)
  function sample(options = {}, windows = grouped, edit) {
    const d = driver(options)
    d.run(serial(12, 12, 12, 12), { visible: true })
    assert.equal(d.cue(), null)
    d.run(windows, { edit })
    return d
  }
  for (const language of ['zh', 'en']) {
    const regular = sample({ language }, serial(9, 9)).cue()
    const d = sample({ language })
    assert.equal(d.cue([], false), null)
    const follow = d.cue()
    assert.equal(follow.trigger, 'follow')
    assert.equal(follow.level, 1)
    assert(!scoped(regular))
    assert(scoped(follow))
    assert.match(follow.instruction, language === 'zh'
      ? /新发现.*实际影响.*总数和余量.*只报工具汇总.*讲查到哪.*同条调用.*首个未做项逐项续查.*别从头重跑/
      : /what you found.*tool-reported totals.*first pending item.*\n\nReport only/)
    assert.equal(Buffer.byteLength(follow.instruction), Buffer.byteLength(regular.instruction))
    d.submit()
    assert.equal(d.cue(), null)
    d.run(serial(.5), { visible: true })
    assert.equal(d.cue().trigger, 'pause')
  }
  for (const edit of [
    r => { r.at(-1).data.message.content = [text('(run_code completed with no output)')] },
    r => { r.at(-1).data.message.isError = true },
    r => { r[3].data.name = 'other' },
    r => { r[3].data.isError = true },
    r => { r[0].data.interrupted = true },
  ]) assert(!scoped(sample({}, grouped, edit).cue()))
  assert(!scoped(sample({}, [[0, 18_000], [0, 18_000], [0, 18_000]]).cue()))
  assert(!scoped(sample({}, serial(16, 1, 1)).cue()))
  assert(!scoped(sample({ stock: false }).cue()))
  const custom = sample({ settings: { reminderZh: '以我的提示为准' } })
  assert.equal(custom.cue(), null)
  custom.wait(24_000)
  assert.match(custom.cue().instruction, /^以我的提示为准/)
  const steer = sample()
  steer.user()
  assert(!scoped(steer.cue()))
  for (const kind of ['subagent-settled', 'timeline']) {
    assert(!scoped(sample().cue([{ source: { kind, form: 'notice', stopReason: 'completed' } }])))
  }
  const muted = sample()
  muted.user('silence')
  assert.equal(muted.cue(), null)
})

test('resuming a split loop keeps the evidence check but never suggests splitting twice', () => {
  for (const everySteps of [3, 6]) {
    const d = driver({ settings: { everySteps } })
    d.run()
    assert(split(d.cue().instruction))
    d.submit()
    d.run(serial(1), { visible: true })
    assert.equal(d.cue().trigger, 'pause')
    d.submit()
    d.run(serial(10, 10, 10, 10), { visible: true })
    assert.equal(d.cue(), null)
    d.run(serial(9, 9, 9))
    const next = d.cue()
    assert.equal(next.trigger, 'follow')
    assert(!split(next.instruction))
    assert.match(next.instruction, /刚核实的对象.*总数和余量.*首个未做项/)
    d.submit()
    d.run()
    assert(!split(d.cue()?.instruction))
  }
})

test('a slow batch cannot open a slot, override preferences or displace specialized cues', () => {
  const early = driver()
  early.run(serial(25, 25, 25))
  assert.equal(early.cue(), null)
  early.wait(15_000)
  assert.equal(early.cue([], false), null)
  assert(split(early.cue().instruction))
  for (const options of [{ stock: false }, { settings: { everySteps: 10 } },
    { settings: { reminderZh: '自定提醒' } }, { language: 'en', settings: { reminderEn: 'Custom text' } }]) {
    const d = driver(options)
    d.run()
    const cue = d.cue()
    assert(!split(cue.instruction))
    const custom = options.settings?.reminderZh ?? options.settings?.reminderEn
    if (custom) assert(cue.instruction.startsWith(custom))
  }
  const muted = driver()
  muted.user('silence')
  muted.run()
  assert.equal(muted.cue(), null)
  muted.user('resume')
  muted.run()
  assert(!split(muted.cue()?.instruction))
  const disabled = driver({ settings: { enabled: false } })
  disabled.run()
  assert.equal(disabled.cue(), null)
  const steer = driver()
  steer.run()
  steer.user()
  assert(!split(steer.cue()?.instruction))
  steer.run()
  assert(!split(steer.cue()?.instruction))
  for (const stopReason of ['completed', 'error', 'cancelled']) {
    const d = driver()
    d.run()
    const cue = d.cue([{ source: { kind: 'subagent-settled', form: 'notice', stopReason } }])
    assert(!split(cue?.instruction))
  }
  const read = driver()
  read.run(serial(.1), { name: 'read' })
  read.run(serial(.1), { name: 'read' })
  read.run(serial(21, 21, 21), { name: 'read' })
  assert.match(read.cue().instruction, /先说在查什么/)
})

test('only the immediate successful sample before a slow loop may reuse the ordinary pause', () => {
  const setup = (language = 'zh') => {
    const d = driver({ language })
    d.run()
    assert(split(d.cue().instruction))
    d.submit()
    return d
  }
  const pace = cue => /慢查逐项等待|Await each item/.test(cue?.instruction)
  for (const language of ['zh', 'en']) {
    const d = setup(language)
    d.run(serial(7), { visible: true })
    const cue = d.cue()
    assert(pace(cue))
    assert.equal(cue.trigger, 'pause')
    assert.equal(Buffer.byteLength(cue.instruction), language === 'zh' ? 60 : 39)
    d.submit()
    assert.equal(d.cue(), null)
    d.run(serial(1), { visible: true })
    assert(!pace(d.cue()))
  }
  for (const edit of [
    r => { r[3].data.isError = true }, r => { r.at(-1).data.message.isError = true },
    r => { r.at(-1).data.message.content = [] }, r => { r[0].data.interrupted = true },
    r => { r[4].data.name = r[5].data.name = 'subagent' },
    r => { r[2].data.name = r[3].data.name = 'write' },
  ]) {
    const d = setup()
    d.run(serial(5, 1), { visible: true, edit })
    assert(!pace(d.cue()))
  }
  const steer = setup()
  steer.run(serial(7), { visible: true })
  steer.user()
  assert.equal(steer.cue(), null)
  const handoff = setup()
  handoff.run(serial(7), { visible: true })
  const next = handoff.cue([{ source: { kind: 'subagent-settled', form: 'notice', stopReason: 'completed' } }])
  assert.match(next.instruction, /自测注明来源/)
  const expired = setup()
  expired.run(serial(7))
  expired.run(serial(7), { visible: true })
  assert(!pace(expired.cue()))
  const long = setup()
  long.run(first, { visible: true })
  assert(!pace(long.cue()))
  const late = setup()
  late.run(slow, { visible: true })
  assert.equal(late.cue().trigger, 'time')
})

test('the suggestion expires on the next step, is single use and cannot displace a late recovery', () => {
  const d = driver()
  d.run()
  assert(split(d.cue().instruction))
  d.submit()
  d.run(serial(1), { visible: true })
  const pause = d.cue()
  assert.equal(pause.trigger, 'pause')
  d.submit()
  d.run()
  assert(!split(d.cue().instruction))
  d.submit()
  for (let i = 0; i < 10; i++) {
    d.run()
    const next = d.cue()
    assert(next && !split(next.instruction))
    d.submit()
  }
  d.nextTurn()
  d.run()
  assert(split(d.cue().instruction))
  const elapsed = driver()
  elapsed.run(serial(23, 23, 23))
  assert.equal(elapsed.cue(), null)
  elapsed.run(serial(32))
  assert(!split(elapsed.cue().instruction))
  const compact = driver()
  for (let i = 0; i < 10; i++) {
    compact.run(i < 4 ? serial(100) : slow)
    const next = compact.cue()
    assert(next && !split(next.instruction))
    compact.submit()
  }
})
