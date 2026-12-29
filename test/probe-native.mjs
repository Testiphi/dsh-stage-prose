// Opt-in. Set DSH_TEST_CLI to the isolated DSH bin.js, and optionally
// STAGE_PROSE_TEST_PACKAGE to a locally built tarball. No profile or network.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

assert(process.env.DSH_TEST_CLI, 'Set DSH_TEST_CLI to an isolated DSH bin.js')
const require = createRequire(resolve(process.env.DSH_TEST_CLI))
const { Context } = require('@deepseek-ai/cordis')
const { Session } = require('@deepseek-ai/dsh-session-store')
const { checkSessionLog, buildSessionHeader } = require('@deepseek-ai/dsh-session')
const { ArraySessionData } = require('@deepseek-ai/dsh-session-data')
const { BasicCompactionEngine } = require('@deepseek-ai/dsh-compaction-basic')
const { TokenMeter } = require('@deepseek-ai/dsh-token-meter')
const { createUserMessage, createAssistantMessage, createToolResultMessage } = require('@deepseek-ai/dsh-llm/message')
const text = text => ({ type: 'text', text })
const ctx = new Context()
ctx.provide('sessionProjections')
ctx.set('sessionProjections', { register() {} })
ctx.provide('tokenMeter')
// Detached sessions have no pressure projection. Use DSH's own per-message
// heuristic for both sides of its "summary must be smaller" check.
ctx.set('tokenMeter', {
  estimateMessage: m => TokenMeter.prototype.estimateMessage(m),
  measure(session) {
    const messages = session.deriveMessages()
    const nodes = session.surface.nodes.map((seq, i) => {
      const tokens = TokenMeter.prototype.estimateMessage(messages[i])
      return { seq, heuristicTokens: tokens, tokens }
    })
    return { nodes }
  },
})
class LocalCompactor extends BasicCompactionEngine {
  fail = false
  async summarize() {
    if (this.fail) throw new Error('fixture failure')
    return { provider: 'local', model: 'fixture', summary: [text('已完成第一批。')] }
  }
}
const engine = new LocalCompactor(ctx, { auto: false })
const oldHome = process.env.DSH_HOME
const oldNow = Date.now
const root = mkdtempSync(join(tmpdir(), 'stage-prose-native-'))
const home = process.env.DSH_HOME = join(root, 'home')
const dir = join(home, 'plugin-data', 'dsh-stage-prose')
const archive = process.env.STAGE_PROSE_TEST_PACKAGE

try {
  if (archive) execFileSync('tar', ['-xzf', resolve(archive), '-C', root], { windowsHide: true })
  const folder = archive ? join(root, 'package') : fileURLToPath(new URL('../', import.meta.url))
  const version = JSON.parse(readFileSync(join(folder, 'package.json'))).version
  const host = JSON.parse(readFileSync(join(dirname(resolve(process.env.DSH_TEST_CLI)), '../package.json'))).version
  const { apply } = await import(pathToFileURL(join(folder, 'index.js')).href)
  const { PROGRESS_BOUNDARIES } = await import(pathToFileURL(join(folder, 'core/progress.js')).href)
  mkdirSync(dir, { recursive: true })
  const settings = options => writeFileSync(join(dir, 'settings.json'), JSON.stringify({
    schemaVersion: 2, coordinateTimeline: false, ...options,
  }))
  settings({ everySteps: 3 })
  const legacy = readFileSync(new URL('./fixtures/guidance-1.0.7-dev.3.md', import.meta.url), 'utf8')
  writeFileSync(join(dir, 'guidance.md'), legacy)
  let time = 1_820_000_000_000
  Date.now = () => time
  const handlers = new Map(), sections = []
  apply({
    effect: run => run(),
    on: (name, handler) => handlers.set(name, handler),
    systemPrompt: { section: section => sections.push(section) },
  })
  const checkGuidance = () => {
    assert.match(sections[0].text(), /子任务自测注明来源.*亲自复验须等该项结果返回再报/)
    assert.match(sections[0].text(), /本次总数就报单项.*省去已报数字、实例和计划/)
    assert.match(sections[1].text(), /平时用工具，新提醒先报新发现，不推算总数/)
    assert.deepEqual(sections.map(s => Buffer.byteLength(s.text().replaceAll('\r\n', '\n').trim())), [887, 293])
    assert.equal(readFileSync(join(dir, 'guidance.md'), 'utf8'), legacy)
  }
  checkGuidance()
  const id = 'native-fold-fixture'
  const log = checkSessionLog(id, buildSessionHeader(id), [], 0, 'create')
  const session = Session.fromData(new ArraySessionData(log, { getState() {} }), { mode: 'create' })
  const agent = { session }
  let cursor = 0
  const commit = async () => {
    for (const event of await session.readEvents(cursor)) {
      handlers.get('session/event')(session, event)
      cursor++
    }
  }
  const append = (type, data) => session.append(type, data, { surfaceOp: 'append' })
  const begin = async turn => {
    session.append('turn/start', { turn })
    append('user/message', createUserMessage({ source: { kind: 'user' }, content: [text('检查测试数据。')] }))
    await commit()
  }
  const stats = () => {
    const nudges = session.deriveMessages().filter(m => m.source?.kind === 'stage-prose-nudge')
    return [nudges.length, nudges.reduce((sum, m) => sum + Buffer.byteLength(m.content[0].text), 0)]
  }
  let sent = 0, total = 0, peak = 0, peakBytes = 0, lastStep = 0, upgrades = 0, focused = 0
  const step = async (turn, step, delay = 5_000, report = false, messages = [], name = 'read') => {
    const data = { turn, step }
    const decision = await handlers.get('agent/pre-step')({ ...data, agent }, async () => ({ kind: 'enter', messages }))
    session.append('step/start', data)
    assert.deepEqual(decision.messages.slice(0, messages.length), messages)
    assert(decision.messages.length <= messages.length + 1)
    for (const message of decision.messages) {
      append('user/message', message)
      if (message.source.kind !== 'stage-prose-nudge') continue
      lastStep = step
      sent++
      if (turn === 1 && message.content[0].text.startsWith('先报')) focused++
      if (turn === 1 && sent > 4 && Buffer.byteLength(message.content[0].text) > 33) {
        assert(step > 200)
        upgrades++
      }
      total += Buffer.byteLength(message.content[0].text)
    }
    const [live, bytes] = stats()
    assert(live <= 64 && bytes <= 2048)
    peak = Math.max(peak, live)
    peakBytes = Math.max(peakBytes, bytes)
    time += delay
    const callId = name + '-' + turn + '-' + step
    const args = { name, arguments: '{}' }
    const message = createAssistantMessage({
      content: [...(report ? [text('已核对本段。')] : []), { type: 'tool-call', id: callId, ...args }],
      source: { provider: 'local', model: 'fixture' },
    })
    append('assistant/message', { ...data, message, stream: [] })
    session.append('tool/call', { ...data, ...args, callId })
    if (name === 'subagent') session.append('subagent/catalog', { version: 3, childId: 'author',
      childCreatedAt: time, mode: 'local', label: 'fixture', name: 'sample' })
    append('tool/result', { ...data, message: createToolResultMessage({
      callId, content: [text('sample '.repeat(50))], isError: false,
    }) })
    session.append('step/end', data)
    await commit()
    return decision.messages.length - messages.length
  }
  const fold = async end => {
    const result = await engine.compactRegion(session.surface.nodes[0], end, agent)
    await commit()
    return result
  }
  await begin(1)
  const checkpoints = []
  // Leave the last three read pairs intact. A replacement node can have a
  // larger sequence number than its right neighbour on the next compaction.
  for (let i = 1; i <= 1200; i++) {
    await step(1, i)
    if (i % 200 !== 0) continue
    const before = stats()
    const nodes = session.surface.nodes
    const end = nodes.at(-7)
    const summary = await fold(end)
    assert(summary.shadowedSeqs.length > 300)
    const after = stats()
    assert(after[0] < before[0] && after[1] < before[1])
    checkpoints.push({ step: i, before, after })
  }
  assert(sent > 80 && total > 2048 && lastStep >= 1182)
  assert.equal(upgrades, 1)
  assert(focused > 30)
  const long = { sent, total, peak, peakBytes, lastStep, upgrades, focused, checkpoints }
  await fold(session.surface.nodes.at(-1))
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  // Put the entire text allowance in one committed custom reminder.
  settings({ everySteps: 1, cooldownSeconds: 0,
    reminderZh: 'x'.repeat(2048 - Buffer.byteLength('\n\n' + PROGRESS_BOUNDARIES.zh)) })
  await begin(2)
  assert.equal(await step(2, 1), 0)
  assert.equal(await step(2, 2), 1)
  assert.deepEqual(stats(), [1, 2048])
  engine.fail = true
  await assert.rejects(fold(session.surface.nodes.at(-1)), /fixture failure/)
  await commit()
  engine.fail = false
  assert.equal(await step(2, 3), 0)
  const nodes = session.surface.nodes
  const firstNudge = session.deriveMessages().findIndex(m => m.source.kind === 'stage-prose-nudge')
  await fold(nodes[firstNudge - 1])
  assert.deepEqual(stats(), [1, 2048])
  assert.equal(await step(2, 4), 0)
  await fold(session.surface.nodes.at(-1))
  assert.deepEqual(stats(), [0, 0])
  assert.equal(await step(2, 5), 1)
  assert.deepEqual(stats(), [1, 2048])
  assert.equal(await step(2, 6), 0)
  await fold(session.surface.nodes.at(-1))
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

  // Simulate a launch and two typed notifications through DSH's native
  // message constructors and session log. No agents or providers are run.
  settings({ everySteps: 3 })
  await begin(3)
  const handoffs = []
  for (let i = 1; i <= 8; i++) {
    const data = { turn: 3, step: i }
    const messages = i < 7 ? [] : [createUserMessage({
      source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'example-' + i,
        stopReason: i === 7 ? 'completed' : 'error', summary: 'sample' },
      content: [text('sample')],
    })]
    const decision = await handlers.get('agent/pre-step')({ ...data, agent }, async () => ({ kind: 'enter', messages }))
    session.append('step/start', data)
    for (const message of decision.messages) {
      append('user/message', message)
      if (message.source.kind === 'stage-prose-nudge' && i >= 6) handoffs.push(message.content[0].text)
    }
    const callId = 'root-' + i
    const args = { name: 'run_code', arguments: '{}' }
    append('assistant/message', { ...data, stream: [], message: createAssistantMessage({
      content: [{ type: 'tool-call', id: callId, ...args }], source: { provider: 'local', model: 'fixture' },
    }) })
    session.append('tool/call', { ...data, ...args, callId })
    if (i === 5) {
      session.append('subagent/catalog', { version: 3, childId: 'example-7', childCreatedAt: time,
        mode: 'local', label: 'fixture', name: 'sample' })
      session.append('tool/ptc-dispatch', { rootCallId: callId, parentCallId: callId, subCallId: 'child',
        name: 'subagent', arguments: {}, content: [text('sample')], isError: false })
    }
    append('tool/result', { ...data, message: createToolResultMessage({
      callId, content: [text('sample')], isError: false,
    }) })
    session.append('step/end', data)
    time += 90_000
    await commit()
  }
  assert.deepEqual(handoffs, ['先报分工变化', '先报交付情况', '先报实际阻碍'])
  await fold(session.surface.nodes.at(-1))
  session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })

  // Keep the final read pairs on the native surface. After eight messages,
  // two extra assistant updates must not prevent a later scheduled request.
  await begin(4)
  const stages = []
  let boundary
  for (let i = 1; i <= 45; i++) {
    const visible = (i <= 32 && i % 4 === 0) || i === 33 || i === 34
    if (await step(4, i, 20_000, visible)) {
      const cue = session.deriveMessages().findLast(m => m.source?.kind === 'stage-prose-nudge')
      const value = cue.content[0].text
      const kind = value === '先报单项发现' ? 'stage' : value === '先报具体发现' ? 'recovery' :
        value === '先报一项新发现，不累加' ? 'refresh' :
        value.startsWith('本次提醒已结束') ? 'pause' : 'standard'
      stages.push([i, kind, Buffer.byteLength(value)])
    }
    if (i === 25) boundary = session.surface.nodes.at(-1)
    if (i === 28) {
      assert.equal(stats()[0], 8)
      await fold(boundary)
      assert.equal(stats()[0], 1)
    }
  }
  assert.deepEqual(stages.filter(([, kind]) => kind === 'refresh'), [[16, 'refresh', 33],
    [20, 'refresh', 33], [24, 'refresh', 33], [28, 'refresh', 33]])
  assert.deepEqual(stages.slice(8), [[32, 'stage', 18], [38, 'stage', 18],
    [41, 'standard', 153], [44, 'recovery', 18]])
  assert.equal(stages.filter(([, kind]) => kind === 'pause').length, 1)
  await fold(session.surface.nodes.at(-1))
  session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })

  // Native prefix removal pays for a shorter retry. The later pair of
  // fast unsolicited updates coincides with a typed handoff. Ordinary
  // requests must still arrive after both quiet continuations.
  await begin(5)
  const rapid = [], replies = new Set([4, 8, 12, 21, 22, 23, 27, 28, 29, 33, 37])
  const expected = new Map([[18, '先报一句新发现，没有就继续。'], [21, '先报具体发现'],
    [24, '合并注明来源'], [30, '不必逐项报进展']])
  for (let i = 1; i <= 37; i++) {
    const messages = i === 24 ? [createUserMessage({
      source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'verified-child',
        stopReason: 'completed', summary: 'sample' }, content: [text('sample')],
    })] : []
    const delay = replies.has(i) ? 1_000 : [16, 17].includes(i) ? 15_000 :
      i >= 18 && i <= 20 ? 10_000 : 20_000
    if (await step(5, i, delay, replies.has(i), messages)) {
      const cue = session.deriveMessages().findLast(m => m.source?.kind === 'stage-prose-nudge')
      const value = cue.content[0].text
      if (expected.has(i)) assert.equal(value, expected.get(i))
      rapid.push([i, Buffer.byteLength(value)])
    }
    if (i === 8) boundary = session.surface.nodes.at(-1)
    if (i === 16) {
      assert.equal(stats()[0], 5)
      await fold(boundary)
      assert.equal(stats()[0], 2)
    }
  }
  assert.deepEqual(rapid.map(([i]) => i), [4, 5, 8, 12, 16, 18, 21, 24, 27, 30, 33, 37])
  assert.deepEqual(rapid.slice(5, 8), [[18, 42], [21, 18], [24, 18]])
  assert.deepEqual(stats(), [rapid.length - 3, rapid.slice(3).reduce((sum, row) => sum + row[1], 0)])
  await fold(session.surface.nodes.at(-1))
  assert.deepEqual(stats(), [0, 0])
  session.append('turn/end', { turn: 5, reason: { kind: 'completed' } })
  // A successful launch precedes the first due request. A second handoff
  // inside cooldown must rely on standing guidance, with no extra message.
  await begin(6)
  const attributed = []
  for (let i = 1; i <= 12; i++) {
    const messages = [5, 8].includes(i) ? [createUserMessage({
      source: { kind: 'subagent-settled', form: 'notice', senderSessionId: 'author-' + i,
        stopReason: 'completed', summary: 'sample' }, content: [text('sample')],
    })] : []
    const name = i === 2 ? 'subagent' : i === 8 ? 'verify_module' : 'read'
    if (await step(6, i, i < 8 ? 1_000 : 20_000, i === 4 || i === 5 || i === 8, messages, name)) {
      const cue = session.deriveMessages().findLast(m => m.source?.kind === 'stage-prose-nudge')
      const value = cue.content[0].text
      attributed.push([i, Buffer.byteLength(value), value.includes('自测注明来源')])
    }
    if (i === 8) checkGuidance()
  }
  assert.deepEqual(attributed.slice(0, 2), [[4, 237, true], [5, 45, true]])
  assert.deepEqual(attributed.map(([i]) => i), [4, 5, 12])
  assert.equal(attributed.at(-1)[2], false)
  session.append('turn/end', { turn: 6, reason: { kind: 'completed' } })
  handlers.get('session/disposed')(session)
  console.log(JSON.stringify({ host, version, archive: !!archive, long, stages, rapid, attributed, handoffs: handoffs.length, custom: [0, 1, 0, 0, 1, 0] }))
} finally {
  Date.now = oldNow
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  rmSync(root, { recursive: true, force: true })
}
