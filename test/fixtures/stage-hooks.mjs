// Exercise the real plugin hooks on fixed, sanitized lead-session events.
// No provider, session directory or user profile is required.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const read = file => readFileSync(file, 'utf8')
const fixture = file => read(new URL(file, import.meta.url))
// Public updates may contain commas and escaped quotes. The fixture
// format still requires one complete record per line.
function updateFields(row) {
  if (!row.includes('"')) return row.split(',')
  const field = /(?:"((?:[^"]|"")*)"|([^",]*))(,|$)/y
  const result = []
  for (;;) {
    const part = field.exec(row)
    assert(part, 'Malformed update record')
    result.push(part[2] ?? part[1].replaceAll('""', '"'))
    if (!part[3]) return result
  }
}

export function trace(run, name, series = 107) {
  const csv = fixture('../../compat/dsh-' + series + '-' + run + '-' + name + '.csv').trim()
  if (name !== 'updates' && name !== 'rows') assert(!csv.includes('"'))
  const [columns, ...rows] = csv.split(/\r?\n/).map(updateFields)
  return rows.map(row => {
    assert.equal(row.length, columns.length)
    return Object.fromEntries(columns.map((k, i) => [k, row[i]]))
  })
}

export const tools = s => s.tools ? s.tools.split('|') : []
const origin = 1_800_000_000_000
const text = text => ({ type: 'text', text })
export const settings = { schemaVersion: 2, cooldownSeconds: 60, fallbackSeconds: 90 }
export const actual = s => +s.textChars > 0

export function loadRun(run, series) {
  const timing = trace(run, 'timing', series)
  const usage = trace(run, 'usage', series).filter(e => e.role === 'lead')
  const recorded = timing.filter(s => s.cue)
  assert.equal(usage.length, timing.length)
  return { timing, usage, recorded }
}

// "recorded" only refunds prompts at original positions. "surface" uses
// the last covered step per prefix replacement. "none" withholds all refunds.
export async function replayHooks(fixtureRun, dir, everySteps, speak, options = {}) {
  const { timing, usage, recorded, handoffs, legacy, secondTurnMs, failedCalls, boundaries } = fixtureRun
  const { sweep, refund = 'recorded' } = options
  assert(['recorded', 'surface', 'none'].includes(refund))
  const stock = fixture('./guidance-' + legacy + '.md')
  const oldHome = process.env.DSH_HOME, oldNow = Date.now
  const home = mkdtempSync(join(tmpdir(), 'stage-prose-replay-'))
  const data = join(home, 'plugin-data', 'dsh-stage-prose')
  try {
    process.env.DSH_HOME = home
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ ...settings, everySteps, debugLog: !sweep }))
    writeFileSync(join(data, 'guidance.md'), stock)
    const { apply } = await import(pathToFileURL(resolve(dir, 'index.js')).href)
    let now = 0
    Date.now = () => origin + now
    const handlers = new Map(), sections = []
    apply({
      effect: fn => fn(), on: (k, fn) => handlers.set(k, fn),
      systemPrompt: { section: s => sections.push(s) },
    })
    const normalized = s => s.replaceAll('\r\n', '\n').trim()
    assert.equal(normalized(sections[0].text()), normalized(read(resolve(dir, 'defaults/guidance.md'))))
    assert.equal(read(join(data, 'guidance.md')), stock)
    const statics = sections.map(s => Buffer.byteLength(normalized(s.text())))
    options.onSections?.(...sections.map(s => normalized(s.text())))
    const attribution = /亲自复验须等该项结果(?:返回)?再报/.test(sections[0].text())
    async function drive(visibleAt, start = 0) {
      let seq = 0, phase = +timing[start].phase
      const rows = []
      const session = { id: 'session-replay', surface: { nodes: [] } }
      const send = (type, data, extra = {}) => {
        const event = { type, seq: ++seq, data, ...extra }
        handlers.get('session/event')(session, event)
        return seq
      }
      const append = (type, data) => send(type, data, { surfaceOp: 'append' })
      const retained = new Map()
      for (let i = start; i < timing.length; i++) {
        const s = timing[i]
        const n = i + 1, step = +s.localStep, turn = +s.turn
        const where = { turn, step }
        assert.equal(+s.step, n)
        assert.equal(+s.phase, phase)
        if (step === 1) {
          now = turn === 1 ? 0 : secondTurnMs
          assert(Number.isFinite(now))
          retained.clear()
          send('turn/start', { turn })
        }
        now = +s.startMs
        const messages = []
        if (n === 1) messages.push({ role: 'user', source: { kind: 'user' }, content: [text('核对运单。')] })
        const extra = options.added?.get(n)
        // DSH may drain several queued instructions into one pre-step.
        if (extra) for (const line of Array.isArray(extra) ? extra : [extra]) {
          messages.push({ role: 'user', source: { kind: 'user' }, content: [text(line)] })
        }
        if (fixtureRun.snapshots?.has(n)) messages.push({ role: 'user', content: [text('fixture')],
          source: { kind: 'runtime-context', form: 'snapshot' } })
        if (handoffs.has(n)) messages.push({ role: 'user', content: [text('fixture')],
          source: { kind: 'subagent-settled', form: 'notice', stopReason: 'completed' } })
        const decision = await handlers.get('agent/pre-step')({ agent: { session }, ...where },
          async () => ({ kind: 'enter', messages }))
        assert.equal(decision.kind, 'enter')
        assert.deepEqual(decision.messages.slice(0, messages.length), messages)
        assert(decision.messages.length <= messages.length + 1)
        send('step/start', where)
        let cue
        for (const m of decision.messages) {
          const id = append('user/message', m)
          if (m.source.kind !== 'stage-prose-nudge') continue
          const value = m.content[0].text
          assert(!value.includes('PRIVATE'))
          options.onCue?.(n, value)
          const group = value === '先核实再汇总' || value === '合并注明来源' || value === '不必逐项报进展' || value === '同类批次合并报'
          const attributed = /自测注明来源|合并注明来源|先报交付情况/.test(value)
          cue = { n, group, attributed, bytes: Buffer.byteLength(value), live: retained.size + 1,
            scoped: value === '先报本段发现' || value === '先报单项发现', pause: value.startsWith('本次提醒已结束') }
          retained.set(n, { id, cue })
          cue.active = [...retained.values()].reduce((sum, r) => sum + r.cue.bytes, 0)
          assert(cue.active <= 2048 && cue.live <= 64)
          rows.push(cue)
        }
        const visible = s.grade === 'turnEnd' || visibleAt(s, cue)
        const calls = tools(s).map((name, j) => ({ type: 'tool-call', name, id: 'call-' + n + '-' + j }))
        const u = usage[i]
        assert.equal(+u.mainStep, n)
        now = +s.commitMs
        const prose = visible && options.prose ? options.prose[n] : '已核实。'
        if (visible) assert(typeof prose === 'string' && prose.trim())
        const content = visible ? [text(prose), ...calls] : calls
        append('assistant/message', {
          ...where, message: { source: { kind: 'model', provider: 'offline', model: 'fixture' }, content },
          usage: { inputTokens: +u.inputTokens, cacheReadTokens: +u.cacheReadTokens, cacheWriteTokens: +u.cacheWriteTokens },
          stream: visible ? [{ type: 'chunk', chunk: { type: 'text-delta', text: prose.slice(0, 1) },
            time: origin + (+s.publicMs || now) }] : [],
        })
        // The cost guard can end a recording after a call, before its result.
        if (s.endMs === '') {
          assert.equal(i, timing.length - 1)
          assert.equal(calls.length, 1)
          assert(!s.foldEndMs && !+s.failedFold)
          send('tool/call', { ...where, name: calls[0].name, callId: calls[0].id })
          break
        }
        // Use the end of the step as the receipt time. All results were
        // appended and nonempty, including the explicitly marked failures.
        for (const [j, { name, id }] of calls.entries()) {
          send('tool/call', { ...where, name, callId: id })
          if (name === 'subagent') send('subagent/catalog', { childId: id })
          now = +s.endMs
          const isError = failedCalls?.get(n) === j
          append('tool/result', { ...where, message: { toolCallId: id, isError, content: [text('PRIVATE')] } })
        }
        now = +s.endMs
        send('step/end', where)
        if (s.foldEndMs || +s.failedFold) {
          const compactionId = 'fold-' + n
          send('compaction/start', { turn, compactionId })
          if (+s.failedFold) send('compaction/end', { turn, compactionId, error: 'truncated' })
          else {
            now = +s.foldEndMs
            phase++
            send('compaction/summary', { turn, compactionId })
            const sourceEventSeqs = []
            const known = s.removedOrdinals ? s.removedOrdinals.split('|').map(k => +recorded[+k - 1].step) : []
            if (refund === 'surface') assert(boundaries.has(n))
            for (const [position, entry] of retained) {
              if (refund === 'none' || (refund === 'surface' ? position > boundaries.get(n) : !known.includes(position))) continue
              sourceEventSeqs.push(entry.id)
              entry.cue.retiredAt = n
              retained.delete(position)
            }
            const checkpoint = send('user/message', { source: { kind: 'compact-checkpoint', compactionId } },
              { surfaceOp: { op: 'replace' }, sourceEventSeqs })
            session.surface.nodes = [checkpoint, ...[...retained.values()].map(r => r.id)]
            send('compaction/end', { turn, compactionId })
          }
        }
        if (timing[n]?.turn !== s.turn) send('turn/end', { turn })
      }
      handlers.get('session/disposed')(session)
      return rows
    }

    if (sweep) return await sweep(drive)
    const rows = await drive(speak)
    const log = read(join(data, 'diagnostics.log')).split('\n').filter(s => s.includes('] nudge '))
    assert.equal(log.length, rows.length)
    for (const [i, r] of rows.entries()) {
      const d = Object.fromEntries([...log[i].matchAll(/(\w+)=([\w-]+)/g)].map(m => m.slice(1)))
      const s = timing[r.n - 1]
      assert.deepEqual([d.turn, d.step, +d.bytes, +d.live], [s.turn, s.localStep, r.active, r.live])
      assert.equal(d.scope === 'reading', r.scoped)
      assert.equal(d.trigger === 'pause', r.pause)
      assert.equal(d.trigger === 'group', r.group)
      assert.equal(+d.level === 0, r.pause || r.group)
      if (r.scoped) assert.equal(r.bytes, 18)
      Object.assign(r, { trigger: d.trigger, level: +d.level, mode: d.budget, silent: +d.silent, focus: d.focus })
    }
    return { rows, statics, attribution }
  } finally {
    Date.now = oldNow
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
