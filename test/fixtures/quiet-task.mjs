// One 16m58s lead turn. Only relative times and structural flags survive.
// steps: [request ms, reply ms, root result ms, PTC operations, notice kinds].
// Each operation is [kind, commit ms, success, discovery]. A plan is
// represented by a generic sentence, never by the user's or model's text.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const quietTask = JSON.parse(readFileSync(new URL('quiet-task.json', import.meta.url)))
const forms = { 'runtime-context': 'snapshot', 'time-context': 'snapshot',
  'skill-catalog': 'catalog', 'agent-instructions': 'instructions' }
const text = text => ({ type: 'text', text })
const origin = 1_800_000_000_000

export async function replayQuietTask(dir, {
  everySteps = 3, cooldownSeconds = 60, responseAt = quietTask.plan[0],
  reply = '接下来核对两个断言，然后再跑测试。', settings, edits = new Map(),
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'stage-quiet-'))
  const old = { now: Date.now, home: process.env.DSH_HOME }
  const root = join(home, 'plugin-data', 'dsh-stage-prose')
  let now = 0
  try {
    process.env.DSH_HOME = home
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'settings.json'), JSON.stringify({
      schemaVersion: 2, everySteps, cooldownSeconds, debugLog: true, ...settings,
    }))
    const { apply } = await import(pathToFileURL(resolve(dir, 'index.js')).href)
    Date.now = () => origin + now
    const handlers = new Map(), sections = [], rows = []
    apply({ effect: f => f(), on: (name, fn) => handlers.set(name, fn),
      systemPrompt: { section: s => sections.push(s) } })
    const statics = sections.map(s => Buffer.byteLength(s.text().replaceAll('\r\n', '\n').trim()))
    const session = { id: 'session-quiet-replay', surface: { nodes: [] } }
    let seq = 0, bytes = 0
    const send = (type, data, append = false) => {
      const e = { type, data, seq: ++seq, time: Date.now() }
      if (append) {
        e.surfaceOp = 'append'
        session.surface.nodes.push(seq)
      }
      handlers.get('session/event')(session, e)
    }
    const turn = 1
    send('turn/start', { turn })
    for (const [index, frame] of quietTask.steps.entries()) {
      const [at, commit, end, children, notices] = frame
      const step = index + 1, where = { turn, step }, last = end == null
      const messages = notices.map(kind => ({ role: 'user', source: { kind, form: forms[kind] },
        content: [text(kind === 'user' ? '筛选候选，核实并解决问题。' : 'sample')] }))
      if (edits.has(step)) messages.push({ role: 'user', source: { kind: 'user' }, content: [text(edits.get(step))] })
      now = at
      const decision = await handlers.get('agent/pre-step')({ agent: { session }, ...where },
        async () => ({ kind: 'enter', messages }))
      assert.equal(decision.kind, 'enter')
      assert.deepEqual(decision.messages.slice(0, messages.length), messages)
      assert(decision.messages.length <= messages.length + 1)
      send('step/start', where)
      for (const m of decision.messages) {
        send('user/message', m, true)
        if (m.source.kind !== 'stage-prose-nudge') continue
        const value = m.content[0].text
        assert(!edits.has(step) && !value.includes('PRIVATE'))
        const size = Buffer.byteLength(value)
        bytes += size
        rows.push({ step, at, size, bytes, value })
        assert(bytes <= 2048 && rows.length <= 64)
      }
      const id = 'call-' + step
      const content = []
      const report = step === responseAt && !!reply
      // Only the actual response has a recorded first visible delta.
      // A moved response becomes visible at its own synthetic commit.
      const visibleAt = step === quietTask.plan[0] ? quietTask.plan[1] : commit
      if (last || report) content.push(text(last ? '结束。' : reply))
      if (!last) content.push({ type: 'tool-call', name: 'run_code', id })
      now = commit
      send('assistant/message', { ...where, message: { source: { kind: 'model', provider: 'local', model: 'fixture' }, content },
        usage: { inputTokens: 10000 }, stream: report ? [{ type: 'text-chunks', time0: origin + visibleAt,
          texts: [reply], dt: [0] }] : [] }, true)
      if (!last) {
        send('tool/call', { ...where, name: 'run_code', callId: id })
        const receipt = '[Compressed m' + String(step).padStart(5, '0') + '–m' +
          String(step + 1).padStart(5, '0') + ' → 1 block(s), ~4000 tokens saved.]'
        let compressed = false
        for (const [name, time, ok, discovery] of children) {
          now = time
          if (name === 'compress' && ok) compressed = true
          send('tool/ptc-dispatch', { name, rootCallId: id, isError: !ok,
            arguments: discovery ? { path: 'sample.md' } : {},
            content: [text(name === 'compress' ? receipt : 'PRIVATE')] })
        }
        now = end
        send('tool/result', { ...where, message: { role: 'tool', toolCallId: id,
          isError: quietTask.failed.includes(step),
          content: [text(compressed ? receipt : quietTask.empty.includes(step) ? '' : 'PRIVATE')] } }, true)
      }
      send('step/end', where)
    }
    send('turn/end', { turn })
    handlers.get('session/disposed')(session)
    const lines = readFileSync(join(root, 'diagnostics.log'), 'utf8').split('\n').filter(l => l.includes('] nudge '))
    assert.equal(lines.length, rows.length)
    for (const [i, line] of lines.entries()) {
      const d = Object.fromEntries([...line.matchAll(/(\w+)=([a-z0-9-]+)/ig)].map(m => m.slice(1)))
      assert.deepEqual([+d.step, +d.live, +d.bytes], [rows[i].step, i + 1, rows[i].bytes])
      assert(!line.includes('PRIVATE'))
      Object.assign(rows[i], { level: +d.level, trigger: d.trigger, acp: +d.acp, focus: d.focus, wording: d.wording })
    }
    return { rows, statics, bytes }
  } finally {
    Date.now = old.now
    if (old.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old.home
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
