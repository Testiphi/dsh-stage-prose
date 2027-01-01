// Sanitized Web fixtures. Each turn records request start / assistant commit
// offsets in ms. null is a stopped request with no committed response.
// Freeze the observed replies even when a different cue would have been sent.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const recordings = JSON.parse(readFileSync(new URL('followup-107.json', import.meta.url), 'utf8'))
const text = text => ({ type: 'text', text })
const user = input => ({ role: 'user', source: { kind: 'user' }, content: [input].flat().map(text) })

// The host commits user messages after pre-step. Replay the original order,
// including the final text on steps before a same-turn continuation.
export async function replay(run, dir = '.', { atCommit = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'stage-prose-followup-'))
  const data = join(home, 'plugin-data', 'dsh-stage-prose')
  const old = { home: process.env.DSH_HOME, now: Date.now }
  const handlers = new Map(), sections = [], cues = []
  const session = { id: 'session-followup' }
  const agent = { session }
  let seq = 0, now = 0
  const send = (type, data, surfaceOp) =>
    handlers.get('session/event')(session, { type, data, surfaceOp, seq: ++seq })
  try {
    process.env.DSH_HOME = home
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ schemaVersion: 2,
      everySteps: run.n, cooldownSeconds: run.cooldown, debugLog: true, ...run.settings }))
    const { apply } = await import(pathToFileURL(resolve(dir, 'index.js')).href)
    Date.now = () => 1_800_000_000_000 + now
    apply({
      effect: fn => fn(),
      on: (key, fn) => handlers.set(key, fn),
      systemPrompt: { section: s => sections.push(s) },
    })
    const statics = sections.map(s => Buffer.byteLength(s.text().replaceAll('\r\n', '\n').trim()))
    for (const [i, t] of run.turns.entries()) {
      const turn = i + 1
      now = t.at
      send('turn/start', { turn })
      let bytes = 0
      const events = []
      for (const [j, [start, commit]] of t.timing.entries()) {
        const step = j + 1, where = { turn, step }
        assert(t.at + start >= now && (commit === null || commit >= start))
        now = t.at + start
        const messages = t.inputs[step] ? [user(t.inputs[step])] : []
        const decision = await handlers.get('agent/pre-step')({ agent, ...where },
          async () => ({ kind: 'enter', messages }))
        if (messages.length) assert.deepEqual(decision.messages, messages)
        send('step/start', where)
        for (const message of decision.messages) {
          send('user/message', message, 'append')
          if (message.source.kind !== 'stage-prose-nudge') continue
          assert(!t.inputs[step])
          const size = Buffer.byteLength(message.content[0].text)
          bytes += size
          events.push({ step, size, bytes })
          assert(bytes <= 2048 && events.length <= 64)
        }
        if (commit !== null) {
          const content = [], stream = []
          const id = 'call-' + seq
          if (t.reports.includes(step) || t.answers.includes(step)) {
            content.push(text('已核对。'))
            stream.push({ type: 'chunk', time: Date.now(), chunk: { type: 'text-delta', text: '已' } })
          }
          const tool = !t.answers.includes(step)
          if (tool) content.push({ type: 'tool-call', id, name: 'stage_sample' })
          now = t.at + commit
          send('assistant/message', { ...where, stream: atCommit ? [] : stream,
            message: { source: { kind: 'model', provider: 'local', model: 'fixture' }, content } }, 'append')
          if (tool) {
            send('tool/call', { ...where, callId: id, name: 'stage_sample' })
            send('tool/result', { ...where, message: { toolCallId: id,
              content: [text('sample')], isError: false } }, 'append')
          }
        }
        send('step/end', where)
      }
      send('turn/end', { turn })
      cues.push(events)
    }
    handlers.get('session/disposed')(session)
    const lines = readFileSync(join(data, 'diagnostics.log'), 'utf8').split('\n').filter(s => s.includes('] nudge '))
    assert.equal(lines.length, cues.flat().length)
    let index = 0
    const turns = cues.map((rows, i) => rows.map(({ step, size, bytes }, j) => {
      const row = Object.fromEntries([...lines[index++].matchAll(/(\w+)=([\w-]+)/g)].map(m => m.slice(1)))
      assert.deepEqual([+row.turn, +row.step, +row.bytes, +row.live], [i + 1, step, bytes, j + 1])
      return [step, +row.level, row.trigger, size]
    }))
    return { turns, statics }
  } finally {
    Date.now = old.now
    if (old.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old.home
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
