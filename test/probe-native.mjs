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
  let time = 1_820_000_000_000
  Date.now = () => time
  const handlers = new Map()
  apply({
    effect: run => run(),
    on: (name, handler) => handlers.set(name, handler),
    systemPrompt: { section() {} },
  })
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
  let sent = 0, total = 0, peak = 0, peakBytes = 0, lastStep = 0, upgrades = 0
  const step = async (turn, step) => {
    const data = { turn, step }
    const decision = await handlers.get('agent/pre-step')({ ...data, agent }, async () => ({ kind: 'enter', messages: [] }))
    session.append('step/start', data)
    assert(decision.messages.length <= 1)
    for (const message of decision.messages) {
      append('user/message', message)
      lastStep = step
      sent++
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
    time += 5_000
    const callId = 'read-' + turn + '-' + step
    const args = { name: 'read', arguments: '{}' }
    const message = createAssistantMessage({
      content: [{ type: 'tool-call', id: callId, ...args }],
      source: { provider: 'local', model: 'fixture' },
    })
    append('assistant/message', { ...data, message, stream: [] })
    session.append('tool/call', { ...data, ...args, callId })
    append('tool/result', { ...data, message: createToolResultMessage({
      callId, content: [text('sample '.repeat(50))], isError: false,
    }) })
    session.append('step/end', data)
    await commit()
    return decision.messages.length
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
  const long = { sent, total, peak, peakBytes, lastStep, upgrades, checkpoints }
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
  handlers.get('session/disposed')(session)
  console.log(JSON.stringify({ host, version, archive: !!archive, long, custom: [0, 1, 0, 0, 1, 0] }))
} finally {
  Date.now = oldNow
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  rmSync(root, { recursive: true, force: true })
}
