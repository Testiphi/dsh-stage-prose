import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createProgressMiddleware } from '../core/progress.js'
import { hasReportedText, isPlanOnly } from '../core/narration.js'
import { protectedLine, success } from './fixtures/fold-receipts.mjs'

const text = text => ({ type: 'text', text })
const notice = (stopReason, patch) => ({
  source: { kind: 'subagent-settled', form: 'notice', stopReason, ...patch },
  content: [text('PRIVATE')],
})

// Use the production budget, bind/commit protocol and cooldown clock, not a
// counter seeded with synthetic "miss" state. An unanswered cue and a silent
// model step without a cue need to be distinguishable throughout the tests.
function driver({ lang = 'zh', stock = () => true, id = 'parent' } = {}) {
  let now = 0, seq = 0, step = 0, turn = 1
  const ids = [], removed = new Set()
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => now, stockGuidance: stock })
  const emit = (type, data, surfaceOp) => p.observeBudget(id, { type, data, surfaceOp, seq: ++seq })
  const begin = () => {
    step = 0
    ids.length = 0
    removed.clear()
    p.startTurn(id, turn++)
    p.userMessage(id, lang === 'zh' ? '执行任务' : 'Check this.')
  }
  begin()
  const admit = item => emit('user/message', item, 'append')
  function fold(ordinals, mode) {
    const compactionId = 'fold-' + seq
    const sourceEventSeqs = ordinals.map(n => ids[n - 1])
    const checkpoint = ++seq
    p.observeBudget(id, { type: 'user/message', data: { source: { kind: 'compact-checkpoint', compactionId } },
      surfaceOp: { op: 'replace' }, seq, sourceEventSeqs })
    if (mode !== 'retained' && mode !== 'failure') for (const n of sourceEventSeqs) removed.add(n)
    const nodes = [checkpoint, ...ids.filter(n => !removed.has(n))]
    p.observeBudget(id, { type: 'compaction/end', seq: ++seq,
      data: { turn: turn - 1, compactionId, error: mode === 'failure' ? 'failure' : undefined } }, { surface: { nodes } })
  }
  function prompt({ messages = [], overrides = {}, allowed = true, commit = true } = {}) {
    const cue = p.beforeStep(id, overrides, () => allowed, messages)
    if (!cue) return
    const diagnostics = p.budgetDiagnostics(id)
    const focus = / focus=(\w+)/.exec(diagnostics)?.[1]
    const own = 'own-' + seq
    p.bindReminder(id, own)
    if (commit) {
      for (const m of messages) admit(m)
      admit({ id: commit === 'foreign' ? 'foreign' : own, source: { kind: 'stage-prose-nudge' } })
      ids.push(seq)
    }
    const bytes = Buffer.byteLength(cue.instruction)
    if (focus) {
      if (diagnostics.includes('wording=context')) {
        assert(['finding', 'result', 'change'].includes(focus))
        assert(bytes > 18 && bytes <= 63)
        assert.match(cue.instruction, lang === 'zh' ? /^先说/ : /^(Say|Explain|Report) /)
      } else {
        assert(bytes <= 18)
        assert.match(cue.instruction, lang === 'zh' ? /^先报/ : /^Report /)
      }
    }
    assert(!diagnostics.includes('PRIVATE') && !cue.instruction.includes('PRIVATE'))
    return { ...cue, focus, bytes, context: diagnostics.includes('wording=context'), scoped: diagnostics.includes(' scope=reading') }
  }
  function respond({
    tool = 'wait_agent', ptc = [], catalog = false, prose, interrupted, source = 'model', ms = 90_000,
    result = {}, error, turnDelta = 0, stepDelta = 0, append = true, noResult = false, many = false,
  } = {}) {
    now += ms
    step++
    const call = 'call-' + step
    const content = prose ? [text(prose)] : []
    if (tool) content.push({ type: 'tool-call', name: tool, id: call })
    if (many) content.push({ type: 'tool-call', name: 'read', id: 'another' })
    const message = { content, source: { kind: source, provider: 'local', model: 'demo' } }
    const base = { turn: turn - 1, step }
    emit('assistant/message', { ...base, interrupted, message }, 'append')
    p.endStep(id, { hasVisibleText: hasReportedText(message), planOnly: isPlanOnly(message), tools: tool ? [tool] : [], interrupted })
    if (!tool) return
    emit('tool/call', { ...base, name: tool, callId: call })
    p.toolCall(id, tool)
    if (catalog) emit('subagent/catalog', { childId: 'PRIVATE' })
    for (const op of ptc) {
      const dispatch = { rootCallId: call, isError: false, content: [text('PRIVATE')],
        ...(typeof op === 'string' ? { name: op } : op) }
      emit('tool/ptc-dispatch', dispatch)
      if (!dispatch.isError) p.ptcResult(id, { name: dispatch.name })
    }
    if (!noResult) emit('tool/result', {
      turn: base.turn + turnDelta, step: step + stepDelta, error,
      message: { toolCallId: call, content: [text('PRIVATE')], isError: false, ...result },
    }, append ? 'append' : undefined)
  }
  function ready(last, commits = []) {
    respond()
    for (let i = 0; i < 4; i++) {
      const cue = prompt({ commit: commits[i] })
      assert(cue.bytes > 42 && !cue.focus)
      if (i === 0) assert(cue.bytes > 100)
      respond(i === 3 ? last : {})
    }
  }
  return { begin, admit, emit, prompt, respond, ready, fold, steer: text => p.userMessage(id, text), advance: ms => { now += ms },
    diagnostics: () => p.budgetDiagnostics(id) }
}

test('two committed unanswered cues are required, irrespective of tools and elapsed time', () => {
  for (const [commits, expected] of [
    [[false, false, false, false], undefined],
    [['foreign', false, false, true], undefined],
    [[false, false, true, true], 'change'],
  ]) {
    const d = driver()
    d.ready({ tool: 'edit', many: true }, commits)
    assert.equal(d.prompt().focus, expected)
  }
  for (const last of [{ tool: 'edit', interrupted: true }, { tool: 'edit', source: 'tool' }, { tool: '' }]) {
    const d = driver()
    d.ready(last, [false, false, true, true])
    assert.equal(d.prompt({ messages: [notice('completed')] }).focus, undefined)
  }
})

test('new tool results select short, localized cues and repeated operations do not loop on one imperative', () => {
  for (const lang of ['zh', 'en']) for (const [opts, kind] of [
    [{ tool: 'apply_patch' }, 'change'], [{ tool: 'grep' }, 'finding'],
    [{ tool: 'read_image', result: { content: [{ type: 'image' }] } }, 'finding'],
    [{ tool: 'bash' }, 'result'], [{ tool: 'run_code', ptc: ['pwsh', 'read', 'edit'] }, 'change'],
    [{ tool: 'run_code', ptc: ['ls', 'pwsh'] }, 'finding'],
    [{ tool: 'run_code', ptc: ['pwsh'] }, 'result'],
  ]) {
    const d = driver({ lang })
    d.ready(opts)
    assert.equal(d.prompt().focus, kind)
    assert(!d.prompt())
    d.respond(opts)
    assert.equal(d.prompt().focus, undefined)
    d.respond(opts)
    assert.equal(d.prompt().focus, kind)
  }
})

test('no focus from a failed or empty result, stale ID, PTC log alone, polling or an unrelated operation', () => {
  for (const opts of [
    { noResult: true }, { append: false }, { error: 'failed' }, { result: { isError: true } },
    { result: { isError: undefined } },
    { result: { content: [] } }, { result: { content: [text('   ')] } },
    { result: { toolCallId: 'other' } }, { turnDelta: 1 }, { stepDelta: -1 },
    ...['wait_agent', 'list_agents', 'job_output', 'compress', 'send_message'].map(tool => ({ tool })),
    { tool: 'subagent' }, { tool: 'run_code', ptc: ['read'], noResult: true },
    { tool: 'run_code', ptc: ['subagent'] }, { tool: 'run_code', catalog: true, ptc: ['wait_agent'] },
    { tool: 'run_code', ptc: [{ name: 'write', rootCallId: 'other' }] },
    { tool: 'run_code', ptc: [{ name: 'edit', isError: true }] },
    { tool: 'run_code', ptc: [{ name: 'read', error: 'failed' }] },
    { tool: 'run_code', ptc: ['write'], result: { isError: true } },
    { tool: 'run_code', ptc: ['read'], result: { content: [text('(run_code completed with no output)')] } },
  ]) {
    const d = driver()
    d.ready({ tool: 'write', ...opts })
    assert.equal(d.prompt().focus, undefined, JSON.stringify(opts))
  }
})

function early(options, first = {}, messages = [], overrides = {}, prepare) {
  const d = driver(options)
  d.respond({ ...first, ms: 1_000 })
  assert(!d.prompt())
  d.respond({ ms: 1_000 })
  assert(!d.prompt({ messages }))
  d.respond({ ms: 1_000 })
  prepare?.(d)
  const cue = d.prompt({ messages, overrides })
  assert.deepEqual([cue.level, cue.trigger], [1, 'steps'])
  return cue
}

test('delegate credit only rewords a due stock request, at the same UTF-8 cost in either language', () => {
  const snapshot = { source: { kind: 'runtime-context', form: 'snapshot' } }
  for (const lang of ['zh', 'en']) {
    const normal = early({ lang })
    const launch = { tool: 'subagent', catalog: true }
    const marked = early({ lang }, launch)
    assert.equal(marked.bytes, normal.bytes)
    assert.doesNotMatch(marked.instruction, /18 words/)
    assert.match(marked.instruction, lang === 'zh' ?
      /子任务自测注明来源.*自己复验.*等结果返回再报/ : /Credit other agents.*own checks only after results/)
    assert.notEqual(marked.instruction, normal.instruction)
    assert.deepEqual(early({ lang }, { tool: 'run_code', ptc: ['subagent'], catalog: true }), marked)
    assert.deepEqual(early({ lang }, {}, [snapshot, notice('completed')]), marked)
    assert.deepEqual(early({ lang }, {}, [], {}, d => d.admit(notice('completed'))), marked)
    assert.deepEqual(early({ lang, stock: () => false }, launch), normal)
    const custom = { reminderZh: '我的提醒', reminderEn: 'My own reminder' }
    assert.deepEqual(early({ lang }, launch, [], custom), early({ lang }, {}, [], custom))
    const later = { fallbackSeconds: 900 }
    assert.deepEqual(early({ lang }, launch, [], later, d => d.advance(88_000)), marked)
    assert.deepEqual(early({ lang }, launch, [], later, d => d.advance(88_001)), normal)
    assert.deepEqual(early({ lang }, launch, [], {}, d => d.admit(notice('error'))), normal)
    for (const mixed of [notice('error'), notice('cancelled'), notice('completed', { form: 'other' }),
      { source: { kind: 'user' }, content: [text('subagent-settled')] }, {}]) {
      assert.deepEqual(early({ lang }, launch, [notice('completed'), mixed]), normal)
    }
  }
})

test('unmatched launch receipts, a new turn and a previous report cannot switch the next stock request', () => {
  const normal = early()
  const launch = { tool: 'subagent', catalog: true }
  for (const patch of [{ catalog: false }, { noResult: true }, { append: false }, { stepDelta: 1 },
    { turnDelta: -1 }, { result: { toolCallId: 'other' } }, { result: { isError: true } },
    { result: { content: [] } }, { interrupted: true }, { source: 'tool' }, { error: 'failure' },
    { tool: 'run_code', ptc: [{ name: 'subagent', isError: true }] },
    { tool: 'run_code', ptc: ['subagent'], noResult: true }]) {
    assert.deepEqual(early({}, { ...launch, ...patch }), normal)
  }
  for (const restart of [true, false]) {
    const d = driver()
    d.respond({ ...launch, ms: 1_000 })
    d.admit(notice('completed'))
    if (restart) d.begin()
    else d.respond({ prose: '已收到交付。', ms: 1_000 })
    for (let i = 0; i < 3; i++) d.respond({ ms: 20_000 })
    assert.equal(d.prompt().instruction, normal.instruction)
  }
})

test('typed settlements win over tool hints, without inventing success or consuming extra prompts', () => {
  for (const lang of ['zh', 'en']) {
    const launch = { tool: 'run_code', catalog: true, ptc: ['write', 'subagent'] }
    const d = driver({ lang })
    d.ready(launch)
    assert.equal(d.prompt().focus, 'dispatch')
    d.respond({ tool: 'subagent', catalog: true })
    assert.equal(d.prompt().focus, 'dispatch')
    d.respond(launch)
    assert.equal(d.prompt({ messages: [notice('completed')] }).focus, 'review')
    d.respond(launch)
    assert.equal(d.prompt({ messages: [notice('completed'), notice('error')] }).focus, 'blocker')
    // Eight slots have been used. A notification can survive the time-only
    // wait when actually appended. It cannot open the window by itself.
    d.respond({ ms: 1000 })
    assert(!d.prompt({ messages: [notice('completed')] }))
    d.admit(notice('completed'))
    d.advance(88_999)
    assert(!d.prompt())
    d.advance(1)
    const n = d.prompt()
    assert.equal(n.focus, 'review')
    assert.equal(n.instruction, lang === 'zh' ? '先报交付情况' : 'Report handoffs.')
    assert.equal(n.bytes, lang === 'zh' ? 18 : 16)
    assert.equal(n.trigger, 'time')
    d.respond()
    assert.equal(d.prompt().focus, undefined)
  }
})

test('uncommitted notifications, text imitations and stale or folded evidence are ignored', () => {
  const d = driver()
  d.ready()
  assert(!d.prompt({ messages: [notice('error')], allowed: false }))
  const messages = [notice('completed', { form: 'text' }), notice('stopped'),
    notice('error', { kind: 'agent-message' }), { content: [text('subagent-settled error')] }]
  assert.equal(d.prompt({ messages }).focus, undefined)
  for (const ms of [90_000, 90_001]) {
    const batch = driver()
    batch.ready({ tool: 'edit' })
    batch.admit(notice('error'))
    batch.advance(ms)
    assert.equal(batch.prompt().focus, ms === 90_000 ? 'blocker' : undefined)
  }
  const folded = driver()
  folded.ready({ tool: 'edit' })
  folded.emit('tool/ptc-dispatch', { name: 'compress', isError: false,
    content: [text(success.replace('📦 [ACP] ', '['))] })
  assert.equal(folded.prompt().focus, undefined)
  const team = driver()
  team.ready({ tool: 'run_code', catalog: true, ptc: ['subagent'] })
  team.emit('tool/ptc-dispatch', { name: 'compress', isError: false,
    content: [text(success.replace('📦 [ACP] ', '['))] })
  assert.equal(team.prompt().focus, 'dispatch')
})

test('a report, user steering or new turn clears misses, but a protected notice alone does not', () => {
  const d = driver()
  d.ready({ tool: 'write', prose: protectedLine })
  assert.equal(d.prompt().focus, 'change')
  d.respond({ tool: 'read', prose: protectedLine + '\n有一个新结果。' })
  // The first public reply after consecutive misses cools locally.
  const was = d.diagnostics()
  assert.equal(d.prompt(), undefined)
  assert.equal(d.diagnostics(), was)
  d.respond({ tool: 'write' })
  assert.equal(d.prompt().focus, undefined)
  d.respond({ tool: 'read' })
  assert.equal(d.prompt().focus, undefined)
  d.respond({ tool: 'read' })
  assert.equal(d.prompt().focus, 'finding')
  d.respond({ tool: 'write' })
  d.admit({ source: { kind: 'user' } })
  assert.equal(d.prompt({ messages: [notice('error')] }).focus, undefined)
  d.begin()
  assert.equal(d.prompt(), undefined)
  d.respond({ tool: 'read' })
  assert(d.prompt().bytes > 100)
})

test('overrides, Timeline and disabled steps retain their original behavior after misses', () => {
  let stock = true
  const d = driver({ stock: () => stock })
  d.ready({ tool: 'edit' })
  const before = d.diagnostics()
  assert(!d.prompt({ allowed: false }))
  assert(!d.prompt({ overrides: { enabled: false } }))
  assert.equal(d.diagnostics(), before)
  assert.equal(d.prompt().focus, 'change')
  d.respond({ tool: 'read' })
  stock = false
  assert(d.prompt().bytes > 100)
  stock = true
  d.respond({ tool: 'write' })
  const custom = d.prompt({ overrides: { reminderZh: '自己的模板' } })
  assert.match(custom.instruction, /^自己的模板\n\n/)
  assert.equal(custom.focus, undefined)
})

test('sustained misses and repeated handoffs stay within the original per-turn caps', () => {
  for (const lang of ['zh', 'en']) {
    const d = driver({ lang })
    d.respond()
    let bytes = 0, issued = 0
    for (let i = 0; i < 300; i++) {
      const n = d.prompt({ messages: [notice(i % 2 ? 'error' : 'completed')] })
      if (n) {
        if (++issued > 4) assert(n.focus && n.bytes <= 18)
        bytes += n.bytes
        assert(issued <= 64 && bytes <= 2048)
        assert.match(d.diagnostics(), new RegExp(' live=' + issued + ' bytes=' + bytes + ' '))
      }
      d.respond({ tool: 'read' })
    }
    assert(issued >= 50)
    assert.match(d.diagnostics(), /budget=exhausted/)
  }
})

// Start the first compact request without carrying a result from a prior
// report. The only possible evidence comes from the two silent steps.
function beforeReadingRefresh(lang, batch) {
  const d = driver({ lang })
  const report = { tool: 'read', prose: 'Checked.', noResult: true, ms: 0 }
  d.respond({ tool: 'read' })
  assert(d.prompt().bytes > 100)
  d.respond(report)
  assert.equal(d.prompt().trigger, 'pause')
  for (let i = 3; i <= 4; i++) {
    d.respond({ tool: 'read' })
    assert(d.prompt().bytes > 100)
    d.respond(report)
  }
  d.respond({ ...batch, ms: 45_000 })
  assert(!d.prompt())
  d.respond({ ...batch, ms: 45_000 })
  return d
}

test('a reading refresh asks for one local fact and leaves both miss recovery steps intact', () => {
  for (const lang of ['zh', 'en']) for (const batch of [
    { tool: 'read' }, { tool: 'run_code', ptc: ['read', 'grep'] },
  ]) {
    const d = beforeReadingRefresh(lang, batch)
    const zh = lang === 'zh'
    const cue = d.prompt()
    assert.deepEqual([cue.trigger, cue.bytes, cue.focus], ['time', zh ? 33 : 34, undefined])
    assert.equal(cue.instruction, zh ? '先报一项新发现，不累加' : 'Report one new, local observation.')
    d.respond(batch)
    assert.equal(d.prompt().instruction, zh ? '先说在做什么、做到哪了' : 'Sum up the task and progress made.')
    d.respond(batch)
    assert.equal(d.prompt().focus, 'finding')
  }
})

test('no local refresh on missing evidence, mixed work, a checkpoint or a handoff', () => {
  for (const batch of [
    { tool: 'read', noResult: true }, { tool: 'read', result: { isError: true } },
    { tool: 'read', result: { content: [] } }, { tool: 'run_code', ptc: ['read', 'write'] },
    { tool: 'todo_write' }, { tool: 'wait_agent' },
  ]) {
    const d = beforeReadingRefresh('zh', batch)
    assert.equal(d.prompt().instruction, '先说在做什么、做到哪了')
  }
  for (const mode of ['fold', 'incoming', 'settled', 'stale']) {
    const d = beforeReadingRefresh('zh', { tool: 'read' })
    if (mode === 'fold') d.fold([1])
    if (mode === 'settled') d.admit(notice('completed'))
    if (mode === 'stale') d.advance(90_001)
    const messages = mode === 'incoming' ? [notice('error')] : []
    assert.equal(d.prompt({ messages }).instruction, '先说在做什么、做到哪了', mode)
  }
})

// Exhaust the eight ordinary slots with real committed events. The ninth
// request is a periodic evidence refresh even during read-only work.
function afterRefresh(options) {
  const d = driver(options)
  const report = { tool: 'read', prose: 'One example was checked.', ms: 0 }
  d.respond({ tool: 'read' })
  assert(d.prompt())
  d.respond(report)
  assert.equal(d.prompt().trigger, 'pause')
  for (let i = 3; i <= 9; i++) {
    d.respond({ tool: 'read', ms: 45_000 })
    assert(!d.prompt())
    d.respond({ tool: 'read', ms: 45_000 })
    const cue = d.prompt()
    assert(!cue.scoped)
    if (i === 9) assert.equal(cue.bytes, options?.lang === 'en' ? 34 : 33)
    d.respond(report)
  }
  return d
}

test('a read-only stage replaces one bare signal without waiting or postponing miss recovery', () => {
  for (const lang of ['zh', 'en']) for (const batch of [
    { tool: 'read' }, { tool: 'run_code', ptc: ['grep', 'read'] },
  ]) {
    const d = afterRefresh({ lang })
    d.respond({ ...batch, ms: 45_000 })
    assert(!d.prompt())
    d.respond({ ...batch, ms: 44_999 })
    assert(!d.prompt())
    d.advance(1)
    const before = d.diagnostics()
    assert(!d.prompt({ allowed: false }))
    assert(!d.prompt({ overrides: { enabled: false } }))
    assert.equal(d.diagnostics(), before)
    const cue = d.prompt()
    assert.equal(cue.instruction, lang === 'zh' ? '先报单项发现' : 'Report a new fact.')
    assert.deepEqual([cue.bytes, cue.trigger, cue.scoped, cue.focus], [18, 'time', true, undefined])
    assert(!d.prompt())
    d.respond(batch)
    const next = d.prompt()
    assert(!next.scoped && !next.focus)
    d.respond(batch)
    assert.equal(d.prompt().focus, 'finding')
  }
})

test('a local finding needs sustained read-only work and a fresh, committed result', () => {
  for (const opts of [
    { tool: 'wait_agent' }, { tool: 'todo_write' }, { tool: 'edit' },
    { tool: 'run_code', ptc: ['read', 'write'] }, { tool: 'read', noResult: true },
    { tool: 'read', turnDelta: 1 }, { tool: 'read', append: false },
    { tool: 'read', result: { isError: true } }, { tool: 'read', result: { content: [] } },
    { tool: 'run_code', ptc: ['read'], result: { content: [text('(run_code completed with no output)')] } },
  ]) {
    const d = afterRefresh()
    d.respond({ ...opts, ms: 45_000 })
    d.respond({ ...opts, ms: 45_000 })
    const cue = d.prompt()
    assert.equal(cue.instruction, '先报当前进展', JSON.stringify(opts))
    assert(!cue.scoped)
  }
  for (const mode of ['single', 'stale', 'mixed', 'fold', 'notice', 'incoming', 'steer']) {
    const d = afterRefresh()
    if (mode !== 'single') d.respond({ tool: mode === 'mixed' ? 'edit' : 'read', ms: 0 })
    d.respond({ tool: 'read' })
    if (mode === 'stale') d.advance(90_001)
    if (mode === 'notice') d.admit(notice('completed'))
    if (mode === 'steer') d.admit({ source: { kind: 'user' } })
    if (mode === 'fold') d.emit('tool/ptc-dispatch', { name: 'compress', isError: false,
      content: [text(success.replace('📦 [ACP] ', '['))] })
    const cue = d.prompt({ messages: mode === 'incoming' ? [notice('error')] : [] })
    assert(cue && !cue.scoped && !cue.focus, mode)
  }
})

test('scoped reading respects live changes to user text and stock guidance', () => {
  let stock = true
  const d = afterRefresh({ stock: () => stock })
  d.respond({ tool: 'read', ms: 45_000 })
  d.respond({ tool: 'read', ms: 45_000 })
  stock = false
  assert(!d.prompt())
  stock = true
  assert(!d.prompt({ overrides: { reminderZh: '使用自定义文案' } }))
  assert(d.prompt().scoped)
  d.begin()
  d.respond({ tool: 'read' })
  assert(d.prompt().bytes > 100)
})

// Reproduce the two accelerated prompts after a real report.
// The clock advances on tool-bearing replies. No private counter is seeded.
const visible = { tool: 'read', prose: 'One detail verified.', ms: 0 }
function silence(d, count = 3, ms = 20_000) {
  for (let i = 0; i < count; i++) d.respond({ tool: 'read', ms })
}

function pastFirstReport(options, messages) {
  const d = driver(options)
  d.respond({ tool: 'read' })
  assert(d.prompt().level > 0)
  d.respond(visible)
  const pause = d.prompt({ messages })
  assert.equal(pause.trigger, 'pause')
  return { d, pause }
}

test('a plan cannot hide later task context when no early shortening paid for it', () => {
  for (const lang of ['zh', 'en']) for (const compact of [false, true]) {
    const { d } = pastFirstReport({ lang })
    const plan = lang === 'zh' ? '接下来处理下一项。' : 'Next, I will check another item.'
    const end = compact ? 9 : 4
    for (let i = 3; i <= end; i++) {
      silence(d, 3, i > 8 ? 30_000 : 20_000)
      const cue = d.prompt()
      assert(cue.level > 0)
      d.respond({ ...visible, prose: i === end ? plan : visible.prose })
    }
    assert(!d.prompt())
    // The existing cooling and time-only windows still apply.
    silence(d, 2, 29_999)
    assert(!d.prompt())
    silence(d, 1, compact ? 30_002 : 2)
    const next = d.prompt()
    assert.equal(next.bytes, compact ? 18 : lang === 'zh' ? 33 : 34)
    assert.match(next.instruction, lang === 'zh' ? /对象和发现|说问题和进展/ : /item and what you found|work so far/)
    assert(!d.prompt())
  }
})

test('a contextual cue retains the compact retry after real retirement, never after a failed fold', () => {
  for (const mode of ['success', 'retained', 'failure']) {
    const d = driver()
    d.ready()
    const cue = d.prompt()
    assert(cue.bytes > 34 && cue.bytes < 100)
    assert(cue.context)
    d.respond({ tool: 'read' })
    d.fold([1], mode)
    const next = d.prompt()
    assert.equal(next.bytes > 100, mode === 'success', mode)
    d.respond({ tool: 'read' })
    // Without retirement, short-cue savings may still fund context,
    // but cannot pay for a full retry.
    const after = d.prompt()
    assert(after.bytes <= (after.context ? 63 : 34))
    if (mode === 'success') assert(!after.context)
  }
})

test('a report between opportunities after two actual misses receives only local cooldown', () => {
  for (const [commit, pause] of [[true, false], ['foreign', true]]) {
    const d = driver()
    d.respond()
    assert(d.prompt().level > 0)
    d.respond()
    assert(d.prompt({ commit }).level > 0)
    d.respond({ tool: 'read', ms: 1500 })
    assert(!d.prompt())
    d.respond(visible)
    assert.equal(d.prompt()?.trigger, pause ? 'pause' : undefined)
    silence(d)
    assert(d.prompt().level > 0)
  }
})

test('a spontaneous plan plus one actual finding does not quiet the next milestone', () => {
  const d = afterReadPause()
  d.respond({ ...visible, prose: '我会再验证一遍。' })
  assert(!d.prompt())
  d.respond(visible)
  assert(!d.prompt())
  d.respond(visible)
  assert.equal(d.prompt().trigger, 'group')
})

function firstMiss({ lang, fold, response, commit, after } = {}) {
  const { d } = pastFirstReport({ lang })
  for (let i = 0; i < 2; i++) {
    silence(d)
    assert(d.prompt().bytes > 100)
    d.respond(visible)
  }
  silence(d)
  assert.equal(d.prompt({ commit }).bytes, lang === 'en' ? 34 : 33)
  d.respond({ tool: 'read', ms: 15_000, ...response })
  if (fold !== 'none') d.fold([3], fold)
  d.respond({ tool: 'read', ms: 14_999, ...after })
  assert(!d.prompt())
  d.advance(1)
  return d
}

test('an overdue confirmed miss and one focused follow-up can move forward, then ordinary spacing resumes', () => {
  for (const lang of ['zh', 'en']) {
    const d = firstMiss({ lang })
    const before = d.diagnostics()
    assert(!d.prompt({ allowed: false }))
    assert(!d.prompt({ overrides: { enabled: false } }))
    assert(!d.prompt({ overrides: { everySteps: 7 } }))
    assert(!d.prompt({ overrides: { fallbackSeconds: 91 } }))
    assert.equal(d.diagnostics(), before)
    const early = d.prompt()
    assert.deepEqual([early.trigger, early.level, early.bytes], ['recovery', 2, lang === 'en' ? 38 : 42])
    assert(!d.prompt())
    silence(d, 2, 15_000)
    assert(!d.prompt()) // two steps alone cannot bypass a fresh time window
    d.respond({ tool: 'read', ms: 1 })
    const focus = d.prompt()
    assert.deepEqual([focus.trigger, focus.focus], ['recovery', 'finding'])
    assert(focus.bytes <= 18)
    assert.match(d.diagnostics(), /budget=regular live=6 /)
    silence(d, 3, 15_000)
    assert(!d.prompt())
    d.advance(14_999)
    assert(!d.prompt())
    d.advance(1)
    assert.equal(d.prompt().trigger, 'steps')
  }
})

test('a missing result, unmatched ID, failed replacement or ACP by itself cannot open recovery', () => {
  for (const opts of [
    { fold: 'failure' }, { fold: 'retained' }, { fold: 'none' },
    { response: { interrupted: true } }, { response: { source: 'other' } },
    { response: { tool: '' } }, { commit: 'foreign' }, { commit: false },
    { after: { noResult: true } }, { after: { tool: 'wait_agent' } },
    { after: { result: { isError: true } } }, { after: { result: { content: [] } } },
    { after: { stepDelta: 1 } }, { after: { tool: 'run_code', ptc: ['read'], noResult: true } },
  ]) {
    const d = firstMiss(opts)
    assert(!d.prompt({ messages: [notice('completed')] }), JSON.stringify(opts))
    d.advance(30_000)
    assert.equal(d.prompt().trigger, 'time')
  }
  const d = firstMiss()
  d.emit('tool/ptc-dispatch', { name: 'compress', isError: false,
    content: [text(success.replace('📦 [ACP] ', '['))] })
  assert(!d.prompt())
  const e = firstMiss()
  e.admit({ source: { kind: 'user' } })
  assert(!e.prompt())
})

test('a custom reminder due at its own time deadline keeps its text and schedule', () => {
  for (const lang of ['zh', 'en']) {
    const d = firstMiss({ lang })
    const cue = d.prompt({ overrides: { reminderZh: '我的规则', reminderEn: 'My rules' } })
    assert.equal(cue.trigger, 'time')
    assert.match(cue.instruction, lang === 'zh' ? /^我的规则\n/ : /^My rules\n/)
  }
})

test('a visible update immediately cancels the accelerated follow-up without delaying the next regular cue', () => {
  const d = firstMiss()
  assert.equal(d.prompt().trigger, 'recovery')
  d.respond(visible)
  silence(d, 3, 10_000)
  assert(!d.prompt())
  d.advance(30_000)
  const next = d.prompt()
  assert.equal(next.trigger, 'steps')
  assert(!next.focus && next.bytes <= 33)
})

test('a paid pair consumes one regular slot but two live messages, with at most one slot refunded', () => {
  for (const retired of [[], [7], [6], [6, 7]]) {
    const d = firstMiss()
    const first = d.prompt()
    silence(d, 3, 10_000)
    const second = d.prompt()
    assert.equal(first.bytes + second.bytes, 60)
    const bytes = () => Number(/bytes=(\d+)/.exec(d.diagnostics())[1])
    const before = bytes()
    if (retired.length) d.fold(retired)
    assert.equal(bytes(), before - (retired.includes(6) ? 42 : 0) - (retired.includes(7) ? 18 : 0))
    // One of the first five was retired. The pair was the fifth regular
    // slot in use. A refund for the follow-up alone must never mint a slot.
    const left = retired.includes(6) ? 4 : 3
    for (let i = 0; i < left; i++) {
      silence(d)
      assert(d.prompt())
    }
    assert.match(d.diagnostics(), /budget=time-only/)
    silence(d)
    assert(!d.prompt())
    d.advance(30_000)
    assert.equal(d.prompt().trigger, 'time')
  }
})

function afterReadPause(options) {
  const { d } = pastFirstReport(options)
  d.fold([1, 2])
  d.respond(visible)
  return d
}

test('repeated reads reword a due inspection without changing its width, cadence or attribution', () => {
  for (const lang of ['zh', 'en']) {
    const first = change => {
      const d = driver({ lang })
      for (let i = 0; i < 3; i++) {
        assert(!d.prompt())
        d.respond({ ms: 1000, tool: 'read', ...(i === 2 ? change : {}) })
      }
      const cue = d.prompt()
      assert.equal(cue.trigger, 'steps')
      return cue
    }
    const batch = first(), ordinary = first({ tool: 'grep' })
    assert.equal(batch.bytes, ordinary.bytes)
    assert.doesNotMatch(batch.instruction, /18 words/)
    assert.match(batch.instruction, lang === 'zh' ? /读到.*同类批次合并报.*当前任务有何影响/ : /Group updates.*useful change/)
    assert.doesNotMatch(ordinary.instruction, /同类批次|Group updates/)
    const d = afterReadPause({ lang })
    burst(d)
    const cue = d.prompt()
    assert.deepEqual([cue.trigger, cue.level, cue.bytes], ['group', 0, lang === 'zh' ? 21 : 16])
    assert.equal(cue.instruction, lang === 'zh' ? '同类批次合并报' : 'Combine updates.')
    silence(d)
    assert.equal(d.prompt().trigger, 'steps')
    d.respond(visible)
    burst(d)
    assert.equal(d.prompt({ messages: [notice('completed')] }).instruction,
      lang === 'zh' ? '合并注明来源' : 'Group. Cite source.')
  }
})

test('a batch cue requires consecutive successful single reads with matching committed results', () => {
  for (const change of [
    { tool: 'write' }, { tool: 'grep' }, { tool: 'wait_agent' }, { tool: 'run_code', ptc: ['read'] },
    { many: true }, { interrupted: true }, { source: 'tool' }, { noResult: true }, { stepDelta: 1 },
    { turnDelta: 1 }, { append: false }, { error: 'cancelled' }, { result: { isError: true } },
    { result: { isError: undefined } }, { result: { toolCallId: 'foreign' } },
    { result: { content: [] } }, { result: { content: [text('  ')] } },
  ]) {
    const d = driver()
    d.respond({ tool: 'read', ms: 1000 })
    d.respond({ tool: 'read', ms: 1000, ...change })
    d.respond({ tool: 'read', ms: 1000 })
    assert.doesNotMatch(d.prompt().instruction, /同类批次/, JSON.stringify(change))
  }
  const d = afterReadPause()
  d.respond(visible)
  d.respond({ ...visible, noResult: true })
  assert.equal(d.prompt().instruction, '不必逐项报进展')
})

test('direct answers, handoffs and failed work keep the original wording while snapshots preserve a run', () => {
  for (const interrupt of [
    d => d.steer('请补充复核新条件'), d => d.admit(notice('completed')), d => d.admit(notice('error')),
    d => d.admit(notice('stopped')), d => d.admit({ source: { kind: 'unknown' } }),
  ]) {
    const d = afterReadPause()
    d.respond(visible)
    interrupt(d)
    d.respond(visible)
    d.respond(visible)
    assert.equal(d.prompt().instruction, '不必逐项报进展')
  }
  const d = afterReadPause()
  d.respond(visible)
  d.admit({ source: { kind: 'time-context', form: 'snapshot' } })
  d.respond(visible)
  assert.equal(d.prompt().instruction, '同类批次合并报')
})

test('sustained narration never creates extra grouping slots or consumes a later reminder', () => {
  for (const options of [{}, { stock: () => false }]) {
    const d = afterReadPause(options)
    for (let i = 0; i < 32; i++) {
      d.respond({ ...visible, ms: 20_000 })
      assert(!d.prompt())
    }
    silence(d, 2)
    assert(!d.prompt())
    silence(d, 1)
    const due = d.prompt()
    assert.equal(due.trigger, 'steps')
    assert.equal(due.instruction.includes('同类批次'), !options.stock)
  }
})

function burst(d) {
  d.respond({ ...visible, ms: 1000 })
  assert(!d.prompt())
  d.respond({ ...visible, ms: 1000 })
}

test('handoff and wrap-up grouping comes only after rapid unsolicited pairs, never instead of a later cue', () => {
  for (const lang of ['zh', 'en']) for (const startWithHandoff of [false, true]) {
    const { d, pause } = pastFirstReport({ lang }, startWithHandoff ? [notice('completed')] : [])
    if (startWithHandoff) {
      assert.equal(pause.bytes, lang === 'zh' ? 45 : 37)
      assert.match(pause.instruction, lang === 'zh' ? /自测注明来源/ : /Name who ran the test/)
    }
    d.fold([1, 2])
    d.respond(visible) // immediate response to the pause does not count
    burst(d)
    const group = d.prompt({ messages: [notice('completed')] })
    assert.deepEqual([group.level, group.trigger], [0, 'group'])
    assert.equal(group.bytes, lang === 'zh' ? 18 : 19)
    assert.match(group.instruction, lang === 'zh' ? /合并注明来源/ : /Group\. Cite source\./)
    assert(!d.prompt())
    for (let i = 0; i < 6; i++) {
      d.respond({ ...visible, ms: 1000 })
      assert(!d.prompt())
    }
    silence(d)
    assert.equal(d.prompt().trigger, 'steps')
    d.respond(visible)
    burst(d)
    const end = d.prompt()
    assert.equal(end.trigger, 'group')
    assert.equal(end.instruction, lang === 'zh' ? '同类批次合并报' : 'Combine updates.')
    assert(pause.bytes + group.bytes + end.bytes <= (lang === 'zh' ? 102 : 81))
    silence(d)
    assert.equal(d.prompt().trigger, 'steps')
    d.respond(visible)
    burst(d)
    assert(!d.prompt())
    d.begin()
    burst(d)
    assert(!d.prompt())
  }
})

test('DSH context and repeated-tool notices coexist with the first pause and later handoffs', () => {
  const context = [
    { source: { kind: 'repeat-tool-reminder', form: 'notice' } },
    { source: { kind: 'runtime-context', form: 'snapshot' } },
    { source: { kind: 'time-context', form: 'snapshot' } },
    { source: { kind: 'skill-catalog', form: 'catalog' } },
  ]
  const { d, pause } = pastFirstReport({}, context)
  assert.match(pause.instruction, /同类合并/)
  d.fold([1, 2])
  d.respond(visible)
  burst(d)
  assert(!d.prompt({ messages: [...context, notice('error')] }))
  assert(!d.prompt({ messages: [{ source: { kind: 'repeat-tool-reminder', form: 'other' } }] }))
  assert.equal(d.prompt({ messages: [...context, notice('completed')] }).instruction, '合并注明来源')
  for (const interrupted of [true, false]) {
    const next = driver()
    next.respond()
    assert(next.prompt())
    next.respond({ ...visible, interrupted })
    assert(!next.prompt({ messages: interrupted ? context : [notice('error')] }))
  }
})

test('no grouping on an interruption, pure checklist, stale pair, steering, unknown notice or blocker', () => {
  for (const change of [
    { interrupted: true }, { prose: undefined }, { prose: protectedLine }, { tool: '' },
    { tool: 'todo_write' }, { ms: 15_001 },
  ]) {
    const { d } = pastFirstReport()
    d.fold([1, 2])
    d.respond(visible)
    d.respond(visible)
    d.respond({ ...visible, ...change })
    assert(!d.prompt(), JSON.stringify(change))
  }
  for (const mode of ['failure', 'retained', 'noPause']) {
    const { d } = pastFirstReport()
    d.fold(mode === 'noPause' ? [1] : [1, 2], mode)
    d.respond(visible)
    burst(d)
    assert(!d.prompt())
  }
  let stock = true
  const { d } = pastFirstReport({ stock: () => stock })
  d.fold([1, 2])
  d.respond(visible)
  burst(d)
  const before = d.diagnostics()
  for (const opts of [
    { allowed: false }, { overrides: { enabled: false } }, { overrides: { cooldownSeconds: 0 } },
    { overrides: { reminderZh: '自定义' } }, { messages: [notice('error')] },
    { messages: [notice('completed'), notice('error')] }, { messages: [notice('stopped')] },
    { messages: [{ source: { kind: 'user' } }] }, { messages: [{}] },
  ]) assert(!d.prompt(opts))
  stock = false
  assert(!d.prompt())
  stock = true
  assert.equal(d.diagnostics(), before)
  d.steer('新要求')
  assert(!d.prompt())
})
