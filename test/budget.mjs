import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ReminderBudget } from '../core/budget.js'
import { createProgressMiddleware } from '../core/progress.js'
import { success, overlap } from './fixtures/fold-receipts.mjs'

const text = text => ({ type: 'text', text })
const SHORT_HINTS = { zh: '（过程提醒）只报新证据', en: '(process reminder) New facts only.' }
const toolLine = line => line.replace('📦 [ACP] ', '[')
const ptc = (line = success, extra = {}) => ({
  type: 'tool/ptc-dispatch', seq: 22,
  data: { name: 'compress', isError: false, content: [text(toolLine(line))], ...extra },
})
const assistant = (step, marker, inputTokens, extra = {}) => ({
  type: 'assistant/message', seq: 10 * step, surfaceOp: 'append',
  data: { turn: 1, step, usage: { inputTokens },
    message: { source: { kind: 'model', provider: 'local', model: 'demo' },
      content: [...(marker ? [text(marker)] : []), { type: 'tool-call', name: 'read' }] },
    ...extra },
})

function used() {
  const b = new ReminderBudget(1)
  for (let i = 0; i < 8; i++) {
    assert(b.reserve(SHORT_HINTS.zh, i))
    b.bind('fixture-' + i)
    b.observe({ type: 'user/message', seq: i + 1, surfaceOp: 'append',
      data: { id: 'fixture-' + i, source: { kind: 'stage-prose-nudge' } } })
  }
  assert.equal(b.slots, 0)
  return b
}

const checkpoint = (seqs, extra = {}) => ({
  type: 'user/message', seq: 13,
  data: { source: { kind: 'compact-checkpoint', compactionId: 'fold' } },
  surfaceOp: { op: 'replace', startSeq: 1, endSeq: 6 }, sourceEventSeqs: [11, 12, ...seqs], ...extra,
})
const end = (extra = {}) => ({
  type: 'compaction/end', seq: 14, data: { turn: 1, compactionId: 'fold', ...extra },
})
const surface = (...nodes) => ({ surface: { nodes } })

function commit(budget, seq) {
  const id = 'cue-' + seq
  budget.bind(id)
  budget.observe({ type: 'user/message', seq, surfaceOp: 'append',
    data: { id, source: { kind: 'stage-prose-nudge' } } })
}

const result = (seq, extra = {}) => ({
  type: 'tool/result', seq, surfaceOp: 'append',
  data: { turn: 1, message: { toolCallId: 'a', content: [text('new result')] } }, ...extra,
})

function recovered(bytes = 480) {
  const b = new ReminderBudget(1)
  assert(b.reserve('x'.repeat(bytes), 0))
  commit(b, 1)
  b.observe(checkpoint([1]))
  b.observe(end(), surface(13))
  assert.equal(b.bytes, 0)
  return b
}

test('upgrade a committed short cue only after a new result and actual space recovery', () => {
  const long = 'x'.repeat(153)
  for (const language of ['zh', 'en']) {
    const b = recovered()
    const issue = n => {
      const instruction = b.reserveHint(language, long, n)
      commit(b, n)
      b.observe(result(n + 1))
      return instruction
    }
    assert.equal(issue(15), SHORT_HINTS[language])
    assert.equal(issue(17), long)
    assert.equal(issue(19), SHORT_HINTS[language])
    assert.equal(issue(21), SHORT_HINTS[language])
    b.reported()
    assert.equal(issue(23), SHORT_HINTS[language])
    assert.equal(issue(25), long)
    assert.equal(b.live, 6)
    assert.equal(b.bytes, 2 * 153 + 4 * Buffer.byteLength(SHORT_HINTS[language]))
  }
  for (const reason of ['no-return', 'ACP', 'short-credit', 'uncommitted', 'report', 'no-result',
    'error', 'foreign', 'empty', 'invisible', 'compress', 'ptc-log']) {
    const b = ['no-return', 'ACP'].includes(reason) ? new ReminderBudget(1) : recovered(reason === 'short-credit' ? 119 : 480)
    b.observe(result(15))
    assert.equal(b.reserveHint('zh', long, 16), SHORT_HINTS.zh)
    if (reason !== 'uncommitted') commit(b, 16)
    if (reason === 'ACP') b.observe(ptc())
    if (reason === 'compress') b.observe({ type: 'tool/call', seq: 17, data: { name: 'compress', callId: 'a' } })
    const r = result(18)
    if (reason === 'error') r.data.message.isError = true
    if (reason === 'foreign') r.data.turn++
    if (reason === 'empty') r.data.message.content = []
    if (reason === 'invisible') delete r.surfaceOp
    if (reason === 'ptc-log') b.observe(ptc(success, { name: 'read' }))
    else if (reason !== 'no-result') b.observe(r)
    if (reason === 'report') b.reported()
    assert.equal(b.reserveHint('zh', long, 20), SHORT_HINTS.zh, reason)
  }
})

test('a retry cannot spend the same refund twice, bypass limits or displace a short cue', () => {
  const long = 'x'.repeat(153)
  const b = recovered(120)
  const issue = seq => {
    const value = b.reserveHint('zh', long, seq)
    commit(b, seq)
    b.observe(result(seq + 1))
    return value
  }
  assert.equal(issue(15), SHORT_HINTS.zh)
  assert.equal(issue(17), long)
  b.reported()
  assert.equal(issue(19), SHORT_HINTS.zh)
  assert.equal(issue(21), SHORT_HINTS.zh)

  const tight = recovered()
  assert(tight.reserve('x'.repeat(2048 - 66), 15))
  assert.equal(tight.reserveHint('zh', long, 16), SHORT_HINTS.zh)
  commit(tight, 16)
  tight.observe(result(17))
  assert.equal(tight.reserveHint('zh', long, 18), SHORT_HINTS.zh)
  assert.equal(tight.bytes, 2048)
  assert.equal(tight.reserveHint('zh', long, 19), undefined)

  const timed = recovered()
  for (let i = 0; i < 8; i++) timed.reserveHint('zh', long, i)
  commit(timed, 16)
  timed.observe(result(17))
  assert.equal(timed.slots, 0)
  // One retired + eight retained. The tenth and eleventh cues are bare.
  assert.equal(timed.issued, 9)
  assert.equal(Buffer.byteLength(timed.reserveHint('zh', long, 18)), 18)
  assert.equal(Buffer.byteLength(timed.reserveHint('zh', long, 19)), 18)
})

test('the next scheduled cue alone can expand after an unanswered 18-byte signal', () => {
  let now = 0
  const id = 'marker'
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => now })
  p.startTurn(id, 1)
  // Keep reporting after every cue, so the budget ages without a missed
  // cue. One early pause counts against the same eight regular slots.
  let seq = 0
  const nudges = []
  const record = cue => {
    const msg = 'cue-' + ++seq
    nudges.push(seq)
    p.bindReminder(id, msg)
    p.observeBudget(id, { type: 'user/message', seq, surfaceOp: 'append',
      data: { id: msg, source: { kind: 'stage-prose-nudge' } } })
    return Buffer.byteLength(cue.instruction)
  }
  const step = visible => {
    p.endStep(id, { hasVisibleText: visible, tools: ['read'] })
    p.observeBudget(id, result(++seq))
    now += 20_000
  }
  while (nudges.length < 8 && now < 900_000) {
    const cue = p.beforeStep(id)
    if (cue) record(cue)
    step(!!cue && cue.trigger !== 'pause')
  }
  assert.equal(nudges.length, 8)
  // Refunding the four early messages leaves four short ones in context.
  const fold = checkpoint([], { seq: ++seq, sourceEventSeqs: nudges.slice(0, 4) })
  p.observeBudget(id, fold)
  p.observeBudget(id, { ...end(), seq: ++seq }, surface(fold.seq, ...nudges.slice(4)))
  const next = () => {
    for (let i = 0; i < 2; i++) {
      assert.equal(p.beforeStep(id), null)
      step(false)
    }
    assert.equal(p.beforeStep(id, {}, () => false), null)
    return record(p.beforeStep(id))
  }
  step(false)
  assert.equal(next(), 18)
  step(false)
  assert.equal(next(), 153)
  step(false)
  assert.equal(next(), 18)
  step(true)
  step(false)
  assert.equal(next(), 18)
})

test('a successful checkpoint refunds only owned, cited messages no longer on the surface', () => {
  const b = used()
  const bytes = b.bytes
  b.observe({ type: 'compaction/summary', seq: 12, data: { compactionId: 'fold', shadowedSeqs: [1, 2, 3, 4, 5] } })
  const commit = checkpoint([1, 2, 4, 4, 5, 6])
  b.observe(commit)
  assert.equal(b.bytes, bytes)
  b.observe(end(), surface(13, 4, 6, 7, 8))
  assert.deepEqual([b.slots, b.live, b.issued, b.bytes], [3, 5, 8, bytes - 3 * Buffer.byteLength(SHORT_HINTS.zh)])
  b.observe(commit)
  b.observe(end(), surface(13, 4, 6, 7, 8))
  assert.equal(b.slots, 3)
  assert.equal(b.live, 5)
  assert.equal(b.issued, 8)
})

test('failed, incomplete, uncommitted and foreign folds grant nothing', () => {
  for (const [start, finish, session] of [
    [checkpoint([1]), end({ error: 'failed' }), surface(13)],
    [checkpoint([1]), end({ turn: 2 }), surface(13)],
    [checkpoint([1]), end({ turn: null }), surface(13)],
    [checkpoint([1]), end({ compactionId: 'another' }), surface(13)],
    [checkpoint([1]), end(), surface(9, 11)],
    [checkpoint([1]), end(), surface(13, 1)],
    [checkpoint([1]), end(), {}],
    [checkpoint([1], { surfaceOp: 'append' }), end(), surface(13)],
    [checkpoint([1], { sourceEventSeqs: undefined }), end(), surface(13)],
    [checkpoint([1], { data: { source: { kind: 'user' } } }), end(), surface(13)],
    [checkpoint([10]), end(), surface(13)],
  ]) {
    const b = used()
    b.observe({ type: 'user/message', seq: 10, surfaceOp: 'append',
      data: { id: 'foreign', source: { kind: 'stage-prose-nudge' } } })
    b.observe(start)
    b.observe(finish, session)
    assert.equal(b.slots, 0)
    assert.equal(b.live, 8)
  }
})

test('ACP tool success reopens normal scheduling once, never refunds bytes', () => {
  const b = used()
  const bytes = b.bytes
  b.observe(ptc(overlap))
  assert.deepEqual([b.slots, b.bytes, b.live], [8, bytes, 8])
  assert(b.reserve(SHORT_HINTS.zh, 10))
  b.observe(ptc(overlap.replace('09:17:00', '09:17:12')))
  assert.equal(b.slots, 7)
  const result = id => ({ type: 'tool/result', seq: 24,
    data: { message: { toolCallId: id, isError: false, content: [text(toolLine(success) + '\nprivate detail')] } } })
  b.observe({ type: 'tool/call', seq: 23, data: { name: 'compress', callId: 'a' } })
  b.observe(result('b'))
  assert.equal(b.slots, 7)
  b.observe(result('a'))
  assert.equal(b.slots, 8)
  assert.equal(b.live, 9)
  assert.equal(b.bytes, bytes + Buffer.byteLength(SHORT_HINTS.zh))
})

test('pressure, failed tools and instructions quoting receipts cannot rearm the budget', () => {
  const b = used()
  for (const event of [
    { type: 'compaction/start', seq: 10, data: { turn: 1, compactionId: 'pending' } },
    { type: 'user/message', seq: 11, data: { source: { kind: 'plugin:acp-nudge' }, content: [text(success)] } },
    { type: 'user/message', seq: 12, data: { source: { kind: 'user' }, content: [text(success)] } },
    ptc(success, { name: 'search_context' }), ptc(success, { isError: true }),
    ptc(success, { error: { reason: 'failed' } }), ptc(success, { isError: undefined }),
    ptc(success.replace('~870', '~0')), ptc(success.replace('1 block', '0 block')),
    ptc(success.replace('m00001', 'm00098')), ptc(success.split('] folded')[0]),
    ptc(success.replace('saved.', 'saved. Unknown warning.')), ptc(overlap + ' invalid'),
    ptc(success, { content: [text('example\n' + toolLine(success))] }),
    ptc(success, { content: [text('x'.repeat(5000))] }),
    { type: 'tool/call', seq: 23, data: { callId: 'b', name: 'compress' } },
    { type: 'tool/result', seq: 24,
      data: { message: { toolCallId: 'b', isError: true, content: [text(toolLine(success))] } } },
  ]) {
    b.observe(event)
    assert.equal(b.slots, 0)
  }
})

test('visible ACP receipts need matching input shrink, with cache reads and writes included', () => {
  for (const delay of [0, 1]) {
    const b = used()
    const bytes = b.bytes
    b.observe(assistant(1, '', 8_000))
    b.observe(assistant(2, '\n' + overlap + '\n', delay ? 8_100 : 7_000))
    assert.equal(b.slots, delay ? 0 : 8)
    b.observe(assistant(3, '', 7_000))
    assert.equal(b.slots, 8)
    assert.equal(b.bytes, bytes)
    b.reserve(SHORT_HINTS.zh, 20)
    b.observe(assistant(4, overlap, 5_000))
    assert.equal(b.slots, 7)
  }
  const marker = assistant(2, success, 5_000)
  for (const mid of [
    assistant(2, '', 5_000), assistant(2, success, 7_990), assistant(2, success, 0),
    assistant(2, success, 8_000, { usage: { inputTokens: 100, cacheReadTokens: 5000, cacheWriteTokens: 3000 } }),
    assistant(2, success, 5_000, { interrupted: true }), assistant(2, success, 5_000, { usage: undefined }),
    assistant(2, success, 5_000, { turn: 2 }), assistant(3, success, 5_000),
    assistant(2, '> ' + success, 5_000), assistant(2, success + '\nexample', 5_000),
    assistant(2, success, 5_000, { message: { ...marker.data.message, content: [text(success)] } }),
    assistant(2, success, 5_000, { message: { ...marker.data.message,
      source: { ...marker.data.message.source, model: 'switched' } } }),
  ]) {
    const b = used()
    b.observe(assistant(1, '', 8_000))
    b.observe(mid)
    assert.equal(b.slots, 0)
  }
})

test('an ACP receipt cannot open a hard byte or message limit, even under a flood', () => {
  for (const instruction of ['x'.repeat(2048), '（过程提醒）']) {
    const b = new ReminderBudget(1)
    for (let i = 1; i <= 500; i++) {
      b.reserve(instruction, i)
      b.observe(ptc(success.replace('m00026', 'm' + (10_000 + i))))
      assert(b.live <= 64 && b.bytes <= 2048)
    }
    assert.equal(b.live, instruction.length === 2048 ? 1 : 64)
    assert(b.full)
  }
})

test('reopened slots preserve cooldown, new-work checks, language, and independent sessions', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  for (const id of ['a', 'b', 'c']) {
    ms = 0
    p.startTurn(id, 1)
    p.userMessage(id, 'Check the files.')
    for (let i = 1; i <= 60; i++) {
      p.endStep(id, { hasVisibleText: false, tools: ['read'] })
      ms += 5000
      p.beforeStep(id)
    }
    assert(p.skipStep(id))
    assert(!p.budgetExhausted(id))
  }
  p.observeBudget('a', ptc())
  p.observeBudget('c', ptc())
  assert.equal(p.beforeStep('a'), null)
  assert.equal(p.beforeStep('c'), null)
  for (const id of ['a', 'b', 'c']) for (let i = 0; i < 3; i++) p.endStep(id, { hasVisibleText: false })
  ms += 45_000
  p.endStep('c', { hasVisibleText: true, tools: ['read'] })
  assert.equal(p.beforeStep('a'), null)
  ms += 15_000
  assert.equal(p.beforeStep('a', { enabled: false }), null)
  assert.equal(p.beforeStep('a').instruction, SHORT_HINTS.en)
  assert.equal(p.beforeStep('b'), null)
  // The first visible update gets its one quiet continuation, never a
  // fresh progress request during cooldown.
  assert.equal(p.beforeStep('c').trigger, 'pause')
  for (let i = 0; i < 3; i++) p.endStep('c', { hasVisibleText: false })
  ms += 30_000
  assert.equal(p.beforeStep('b').trigger, 'time')
  assert.equal(p.beforeStep('c'), null)
  p.dispose('a')
  p.observeBudget('a', ptc())
  assert.equal(p.beforeStep('a'), null)
})

test('factory guidance is required for a bare one-step signal, and changes take effect immediately', () => {
  let ms = 0, stock = false
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms, stockGuidance: () => stock })
  p.startTurn('template', 1)
  const advance = () => {
    ms += 90_000
    p.endStep('template', { hasVisibleText: false, tools: ['edit'] })
    return p.beforeStep('template')
  }
  for (let i = 0; i < 8; i++) assert(Buffer.byteLength(advance().instruction) > 100)
  assert.equal(advance(), null)
  stock = true
  assert.equal(p.beforeStep('template').instruction, SHORT_HINTS.zh)
  assert.equal(advance().instruction, '（过程提醒）')
  stock = false
  assert.equal(advance(), null)
  p.observeBudget('template', ptc())
  assert(Buffer.byteLength(p.beforeStep('template').instruction) > 100)
})

test('user overrides are never shortened or repeated on the extension path', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3, reminderZh: '自定义文案' }, { tiered: true, now: () => ms })
  p.startTurn('custom', 1)
  let count = 0
  for (let i = 1; i <= 200; i++) {
    p.endStep('custom', { hasVisibleText: false })
    ms += 90_000
    const cue = p.beforeStep('custom')
    if (cue) {
      assert.match(cue.instruction, /^自定义文案\n\n/)
      count++
    }
  }
  assert.equal(count, 8)
})

test('a long run keeps late opportunities without compaction or preserves faster slots with it', () => {
  for (const n of [3, 6]) for (const lang of ['中', 'en']) for (const mode of ['none', 'text', 'tool', 'usage']) {
    let ms = 0, input = 16_000
    const id = mode + lang + n
    const p = createProgressMiddleware({ everySteps: n }, { tiered: true, now: () => ms })
    p.startTurn(id, 1)
    p.userMessage(id, lang)
    let bytes = 0
    const trace = []
    for (let step = 1; step <= 2000; step++) {
      const cue = p.beforeStep(id)
      if (cue) {
        assert.equal(cue.language, lang === '中' ? 'zh' : 'en')
        assert.equal(p.beforeStep(id), null)
        trace.push(ms)
        bytes += Buffer.byteLength(cue.instruction)
        assert(trace.length <= 64 && bytes <= 2048)
      }
      ms += 5_000
      const marker = step % 72 === 0 ? success.replace('m00026', 'm' + (10000 + step)) : undefined
      input += 50
      if (marker && mode === 'usage') input -= 900
      const show = mode === 'usage' || mode === 'text'
      p.observeBudget(id, assistant(step, show ? marker : '', input))
      p.endStep(id, { hasVisibleText: false, tools: ['read'] })
      if (mode === 'tool' && marker) p.observeBudget(id, { ...ptc(marker), seq: step * 10 + 1 })
    }
    assert(trace.length >= 54 && trace.at(-1) >= 3000_000)
    assert(p.budgetExhausted(id))
    const at40min = trace.filter(ms => ms < 2400_000).length
    if (mode === 'usage' || mode === 'tool') assert(at40min >= 39)
    else assert(at40min <= 31 && at40min >= 29)
    for (let i = 4; i < trace.length; i++) {
      const gap = trace[i] - trace[i - 1]
      assert(gap >= 60_000 && gap <= 90_000)
    }
  }
})

test('a 39m33s task stretches the original allowance across fast and slow tool calls', () => {
  // Approximate fold positions only. Step duration and model usage here
  // are synthetic. No actual prose or requests are inferred from a receipt.
  const seconds = [313, 597, 907, 1696, 1964]
  function replay(duration, mode) {
    const folds = seconds.map(at => Math.round(at / duration))
    let ms = 0, input = 50_000, bytes = 0
    const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
    p.startTurn('long', 1)
    const asks = []
    for (let step = 1; step <= Math.floor(2373 / duration); step++) {
      const cue = p.beforeStep('long')
      if (cue) {
        assert(cue.level > 0)
        asks.push(ms / 1000)
        bytes += Buffer.byteLength(cue.instruction)
      }
      ms += duration * 1000
      const fold = folds.indexOf(step)
      const marker = fold < 0 || mode === 'none' ? '' : success.replace('m00026', 'm' + (10_000 + fold))
      input += marker && mode === 'shrink' ? -1_000 : 20
      p.observeBudget('long', assistant(step, marker, input))
      p.endStep('long', { hasVisibleText: false, tools: ['read'] })
    }
    assert(asks.at(-1) >= 2280)
    assert(bytes <= 2048)
    return { asks, bytes }
  }
  for (const duration of [2, 5, 15, 30]) {
    const control = replay(duration, 'none')
    assert.deepEqual(replay(duration, 'receipt'), control)
    const { asks } = replay(duration, 'shrink')
    assert(asks.length >= control.asks.length)
    assert.equal(asks[0], 3 * duration)
    // Fast tools must not exhaust the turn in the opening minutes.
    assert(asks.length <= 42)
    if (duration <= 15) assert(asks.length >= 37)
    for (let i = 4; i < asks.length; i++) {
      const gap = asks[i] - asks[i - 1]
      assert(gap >= 60 && gap <= 90)
    }
  }
})

test('host coordination is queried only when due and cannot spend the pending opportunity', () => {
  let checks = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => 0 })
  const denied = () => { checks++; return false }
  p.startTurn('timeline', 1)
  for (let i = 0; i < 3; i++) {
    assert.equal(p.beforeStep('timeline', {}, denied), null)
    p.endStep('timeline', { hasVisibleText: false, tools: ['read'] })
  }
  assert.equal(checks, 0)
  assert.equal(p.beforeStep('timeline', {}, denied), null)
  assert.equal(checks, 1)
  assert.equal(p.beforeStep('timeline', {}, () => true).level, 1)
  assert.equal(p.beforeStep('timeline', {}, denied), null)
  assert.equal(checks, 1)
})

test('a late step reminder at 87 seconds covers the 90-second deadline even across a fold', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('uneven', 1)
  const quiet = () => p.endStep('uneven', { hasVisibleText: false, tools: ['read'] })
  for (let i = 1; i <= 12; i++) {
    ms += 5000
    quiet()
    assert.equal(!!p.beforeStep('uneven'), i % 3 === 0)
  }
  p.endStep('uneven', { hasVisibleText: true, tools: ['read'] })
  assert.equal(p.beforeStep('uneven').trigger, 'pause')
  for (let i = 0; i < 3; i++) { ms += 29_000; quiet() }
  assert.equal(p.beforeStep('uneven').level, 1)
  ms += 3000
  quiet()
  p.observeBudget('uneven', ptc())
  assert.equal(p.beforeStep('uneven'), null)
  ms += 56_999
  assert.equal(p.beforeStep('uneven'), null)
  ms++
  assert.equal(p.beforeStep('uneven').trigger, 'time')
})

test('irregular tool durations do not bunch late reminders or bypass an actual report', () => {
  let seed = 79
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  for (let run = 0; run < 64; run++) {
    let ms = 0, issued = 0, bytes = 0, report = -Infinity, ask = -Infinity
    const p = createProgressMiddleware({ everySteps: run % 2 ? 3 : 6 }, { tiered: true, now: () => ms })
    p.startTurn('irregular', 1)
    for (let step = 1; step <= 500; step++) {
      const cue = p.beforeStep('irregular')
      if (cue) {
        issued++
        bytes += Buffer.byteLength(cue.instruction)
        if (cue.level > 0) {
          assert.ok(ms - report >= 60_000)
          if (issued > 4) assert.ok(ms - ask >= 60_000)
          ask = ms
        }
      }
      ms += Math.round(1000 + random() * 32_000)
      const visible = random() < 0.1
      if (visible) report = ms
      p.endStep('irregular', { hasVisibleText: visible, tools: ['read'] })
      if (step % 25 === 0) {
        const receipt = success.replace('m00026', 'm' + (10000 + step))
        p.observeBudget('irregular', { ...ptc(receipt), seq: step * 10 })
      }
    }
    assert(issued > 30 && issued <= 64 && bytes <= 2048)
  }
})
