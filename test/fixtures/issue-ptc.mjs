// Single-agent runs. All times relative to turn/start. The first
// element of each start row is the root tool call; the rest are dispatch
// starts in the order of the matching completions in the timing table.
// No tool arguments, result bodies, provider IDs or analysis blocks.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { trace } from './stage-hooks.mjs'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const origin = 1_800_000_000_000
const fields = s => s ? s.split('|') : []
const text = text => ({ type: 'text', text })
const add = { surfaceOp: 'append' }
export const issue = recording('dev3-issue', JSON.parse(read('./issue-ptc-starts.json')))
export const issue4 = recording('dev4-issue') // dispatch starts included in timing.csv
export const issue5 = recording('dev5-issue')
// The last request returned a progress summary without a tool. Keep it
// out of the intermediate updates and replay that stop, not a fake success.
export const issue6 = recording('dev6-issue', undefined, JSON.parse(read('./issue6-stop.json')))
export const issue7 = recording('dev7-issue')
export const issue8 = recording('dev8-issue')
export const issue9 = recording('dev9-issue')
export const issue10 = recording('dev10-issue')
export const issue11 = recording('dev11-issue')

function recording(run, starts, stop) {
  const table = name => trace(run, name, 108)
  const prose = new Map(table('updates').map(r => [+r.step, r.publicText]))
  const usage = table('usage').filter(r => r.role === 'lead')
  return framesFrom(table('timing'), prose, usage, starts, stop)
}

// The two reference runs share CSVs. Only tool-bearing prose is public
// progress. A compaction replacement of an old result isn't a new call.
export function pairedIssue(version) {
  const table = name => trace('dev12-vs-100', name, 108).filter(r => r.version === version)
  const prose = new Map(table('rows').map(r => [+r.step, r.text]))
  const usage = table('receipts').filter(r => r.role === 'assistant/message')
  const tools = table('tools')
  const timing = table('timing').map((r, i) => {
    assert.equal(tools[i].step, r.step)
    return { ...tools[i], startMs: r.startMs, commitMs: r.committedMs, publicMs: r.textMs,
      textChars: +r.final ? 0 : r.publicChars, rootError: r.toolError, ptcCount: r.subcalls }
  })
  assert(timing.length && timing.length === tools.length && timing.length === usage.length)
  return framesFrom(timing, prose, usage)
}

function framesFrom(timing, prose, usage, starts, stop) {
  return timing.map((row, i) => {
    const step = +row.step, reply = prose.get(step) ?? ''
    const [call, ...begins] = starts?.[i] ?? (row.rootStartMs ? [+row.rootStartMs, ...fields(row.ptcStartMs).map(Number)] : [])
    const ends = fields(row.ptcEndMs).map(Number)
    const failed = fields(row.ptcFailed).map(Number)
    const ops = fields(row.operations).map((name, j) => ({
      name, start: begins[j], end: ends[j], ok: !failed.includes(j + 1),
    }))
    assert.equal(step, i + 1)
    assert.equal(step, +usage[i].step)
    assert.equal([...reply].length, +row.textChars)
    assert(ops.length === +row.ptcCount && ops.length === begins.length && ops.length === ends.length)
    assert(ops.every(s => +row.commitMs <= call && call <= s.start && s.start <= s.end && s.end <= +row.toolEndMs))
    const frame = { row, step, call, ops, reply, usage: usage[i] }
    if (stop?.step === step) {
      assert(!call && !reply && row.response === 'final' && step === usage.length)
      assert(+row.startMs <= stop.firstTextMs && stop.firstTextMs <= +row.commitMs)
      frame.stop = { ...stop, beforeCommit: +row.commitMs - stop.firstTextMs }
    }
    return frame
  })
}

// A model *could* return after a page, a whole repository (3 or 4 operations)
// or a check. No partial tool calls, no retries priced as saved. Keep the
// timeout intact by default. Never look ahead at future item durations.
export function divideIssue(track, delay, option = 'standard', eligibleSteps) {
  let groups
  // dev.10 already stopped after pages 6 and 9, two repositories,
  // and each archive slice. Only the 15 details were queued together.
  // dev.11 launched each operation only after the preceding one returned.
  // Keep each Issue/PR pair together. Only the bounded variant separates
  // the validation/archive loop, retaining its last error and the retry.
  if (track === issue11) groups = new Map([[2, 1], [4, 1], [6, 2]])
  else if (track === issue10) groups = new Map([[3, 1], [4, 1], [7, 3], [8, 3], [21, 1], [22, 1], [23, 1]])
  else if (track === issue9) groups = new Map([[2, 1], [8, 1], [9, 1], [16, 1], [17, 1], [18, 1]])
  else if (track === issue8) groups = new Map([[2, 1], [7, 3], [26, 1]]) // pages, cached candidates, archives
  else if (track === issue7) groups = new Map([[2, 1], [8, 3], [9, 3], [10, 3], [11, 3], [12, 3], [13, 1],
    [21, 1], [22, 1], [23, 1]]) // page, three queries per project, discussion, deck
  else if (track === issue6) groups = new Map([[7, 4]]) // details, activity, issues, pulls
  else if (track === issue5) groups = new Map([[2, 1], [6, 1], [8, 2], [9, 2], [16, 1]])
  else if (track === issue) groups = new Map([[2, 1], [7, 3], [8, 3], [9, 3], [10, 3], [17, 1]])
  else groups = new Map([[2, 1], [9, 3], [10, 3], [11, 3], [12, 3], [21, 1]])
  // Only these what-ifs assume the failed loops submitted one group at
  // a time. Preserve the failure on the final, possibly incomplete group.
  // The clock-only case cannot stop work already in flight.
  if (option === 'partial' || option === 'bounded') {
    if (track === issue11) {
      if (option === 'bounded') groups.set(13, 1)
    } else if (track === issue10) groups.set(5, 1)
    else if (track === issue9) {
      // One repository spans activity, issues and pulls. The recorded
      // submissions were already queued, so only the bounded case can yield.
      for (const step of [5, 6, 7]) groups.set(step, 3)
    } else if (track === issue8) {
      groups.set(5, 3)
      groups.set(8, 3)
    } else if (track === issue7) {
      // Both timeouts returned after two queries on an incomplete project.
      groups.set(5, 3)
      groups.set(6, 3)
    } else if (track === issue6) groups.set(6, 4)
    else if (track === issue5 && option === 'bounded') {
      groups.set(4, 1)
      groups.set(7, 2)
    } else groups.set(4, 3)
  }
  const clock = option === 'clock' || option === 'bounded'
  const frames = [], split = [], last = new Map()
  let shift = 0, longest = 0, original = 0
  for (const f of track) {
    const { row, call, step, ops } = f
    const unit = (!eligibleSteps || eligibleSteps.has(step)) && groups.get(step)
    const moved = v => v === '' ? '' : +v + shift
    const emit = (lo, hi, startMs, root, end) => {
      const part = ops.slice(lo, hi).map(s => ({ ...s, start: moved(s.start), end: moved(s.end) }))
      if (unit) {
        assert((+row.rootError && hi === ops.length) || part.every(op => op.ok))
        assert(part.every(op => op.start >= root && op.end <= end))
        longest = Math.max(longest, end - root)
      }
      const done = hi === ops.length
      const next = { startMs, commitMs: lo ? root : moved(row.commitMs), notices: lo ? '' : row.notices,
        publicMs: lo ? '' : moved(row.publicMs), toolEndMs: end, endMs: done ? moved(row.endMs) : end,
        rootError: done ? row.rootError : 0 }
      if (done) {
        for (const key of ['foldStartMs', 'failedFoldEndMs', 'foldEndMs']) next[key] = moved(row[key])
        next.replacedThrough = last.get(+row.replacedThrough)
      }
      frames.push({ row: next, step: frames.length + 1, call: root, ops: part, original: step, offset: lo,
        reply: lo ? '' : f.reply, usage: lo ? {} : f.usage, stop: f.stop })
    }
    let lo = 0, start = moved(row.startMs), root = call && moved(call)
    if (unit) {
      original = Math.max(original, +row.toolEndMs - call)
      for (let hi = unit; hi < ops.length; hi += unit) {
        const stop = moved(ops[hi - 1].end), elapsed = stop - root
        const previous = stop - (hi - unit === lo ? root : moved(ops[hi - unit - 1].end))
        // The 45 s clock checks only the just-completed item.
        // For the historical dev.5 rule:
        // Near a minute, finish the item in hand. Estimate the next one
        // from the one just observed, with a 45 s floor for a useful batch.
        if (elapsed < 45_000 || (!clock && elapsed + previous < 60_000)) continue
        // Sensitivity to keeping one likely quick last item together.
        if (option === 'tail' && ops.length - hi === unit && previous <= 15_000 && elapsed + previous <= 75_000) continue
        if (clock) assert(ops[hi].start + 1 >= ops[hi - 1].end, 'in-flight call at split')
        emit(lo, hi, start, root, stop)
        split.push([step, hi / unit])
        shift += delay + Math.max(0, ops[hi - 1].end - ops[hi].start)
        start = stop
        root = start + delay
        lo = hi
      }
    }
    emit(lo, ops.length, start, root, moved(row.toolEndMs))
    last.set(step, frames.length)
  }
  const signature = f => f.ops.map(op => [op.name, op.end - op.start, op.ok])
  assert.deepEqual(frames.flatMap(signature), track.flatMap(signature))
  assert.deepEqual(frames.map(f => f.reply).filter(Boolean), track.map(f => f.reply).filter(Boolean))
  assert.deepEqual(frames.filter(f => +f.row.rootError).map(f => f.original),
    track.filter(f => +f.row.rootError).map(f => f.step))
  return { frames, split, shift, longest, original }
}

// Stress only. Join recorded tool portions into one turn, offset all
// clocks and checkpoint positions, and keep just the final answer.
export function repeatIssue(issue, cycles, steerAt = 0) {
  const frames = []
  for (let i = 0; i < cycles; i++) {
    const offset = frames.length, elapsed = i * +issue.at(-1).row.endMs
    const move = t => t ? +t + elapsed : t
    for (const f of i + 1 < cycles ? issue.slice(0, -1) : issue) {
      const row = { ...f.row }
      if (i && f.step === 1) row.notices = 'runtime-context'
      if (i && f.step === steerAt) row.notices = 'user'
      for (const k of ['startMs', 'publicMs', 'commitMs', 'toolEndMs', 'endMs',
        'foldStartMs', 'failedFoldEndMs', 'foldEndMs']) row[k] = move(row[k])
      if (row.replacedThrough) row.replacedThrough = +row.replacedThrough + offset
      frames.push({ ...f, row, step: f.step + offset, call: move(f.call),
        ops: f.ops.map(s => ({ ...s, start: move(s.start), end: move(s.end) })) })
    }
  }
  return frames
}

// Drive the plugin's real hooks. The fixed prose cannot react to new
// instructions; compare scheduling, UTF-8 bytes and evidence only.
export async function replayIssue(dir, { everySteps = 3, silent = false, startsKnown = true, frames = issue } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'stage-prose-ptc-'))
  const data = join(home, 'plugin-data', 'dsh-stage-prose')
  const old = { now: Date.now, home: process.env.DSH_HOME }
  const rows = [], sections = [], handlers = new Map()
  // Long pressure runs can exceed the host plugin's 64 KiB diagnostic
  // rotation. Collect only this fixture's temporary log in small chunks.
  const log = [], path = join(data, 'diagnostics.log')
  function collect() {
    if (log.length === rows.length) return
    log.push(...readFileSync(path, 'utf8').split('\n').filter(l => l.includes('] nudge ')))
    assert.equal(log.length, rows.length)
    if (log.length % 128 === 0) writeFileSync(path, '')
  }
  const session = { id: 'session-ptc', surface: { nodes: [] } }
  const active = new Map()
  const turn = 1
  let now = 0, seq = 0, carried = 0
  try {
    process.env.DSH_HOME = home
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'settings.json'), JSON.stringify({ schemaVersion: 2, everySteps, debugLog: true }))
    const history = read('./guidance-1.0.7.md')
    writeFileSync(join(data, 'guidance.md'), history)
    const { apply } = await import(pathToFileURL(resolve(dir, 'index.js')).href)
    Date.now = () => origin + now
    apply({ effect: f => f(), on: (name, fn) => handlers.set(name, fn), systemPrompt: { section: s => sections.push(s) } })
    // No synthetic user input to restart a stopped turn.
    assert(!handlers.has('agent/turn-stopping'))
    const statics = sections.map(s => Buffer.byteLength(s.text().replaceAll('\r\n', '\n').trim()))
    assert.equal(readFileSync(join(data, 'guidance.md'), 'utf8'), history)
    const send = (type, data, extra = {}) => {
      const event = { type, data, time: Date.now(), seq: ++seq, ...extra }
      if (extra.surfaceOp === 'append') session.surface.nodes.push(seq)
      handlers.get('session/event')(session, event)
      return seq
    }
    send('turn/start', { turn })
    for (const { row, step, call, ops, reply, usage, stop } of frames) {
      const where = { turn, step }, id = 'root-' + step
      const messages = fields(row.notices).map(kind => ({ role: 'user',
        source: kind === 'user' ? { kind } : { kind, form: 'snapshot' },
        content: [text(kind === 'user' ? '筛选仓库，修复问题，运行测试并生成补丁。' : 'sample')] }))
      now = +row.startMs
      const decision = await handlers.get('agent/pre-step')({ ...where, agent: { session } },
        async () => ({ kind: 'enter', messages }))
      assert.equal(decision.kind, 'enter')
      assert.deepEqual(decision.messages.slice(0, messages.length), messages)
      assert(decision.messages.length <= messages.length + 1)
      send('step/start', where)
      for (const message of decision.messages) {
        const node = send('user/message', message, add)
        if (message.source.kind !== 'stage-prose-nudge') continue
        const value = message.content[0].text
        const cue = { step, value, bytes: Buffer.byteLength(value) }
        active.set(step, { node, cue })
        rows.push(cue)
        if (rows.length - log.length === 128) collect()
      }
      const bytes = [...active.values()].reduce((sum, e) => sum + e.cue.bytes, 0)
      assert(bytes <= 2048 && active.size <= 64)
      carried += bytes
      if (stop) assert(!call && !reply && step === frames.at(-1).step)
      const spoken = stop?.publicText ?? (!silent && reply)
      const visibleAt = stop ? +row.commitMs - stop.beforeCommit : +row.publicMs
      const content = spoken ? [text(spoken)] : call ? [] : [text('已完成。')]
      if (call) content.push({ type: 'tool-call', name: 'run_code', id })
      now = +row.commitMs
      send('assistant/message', { ...where,
        message: { source: { kind: 'model', provider: 'local', model: 'fixture' }, content },
        usage: usage.inputTokens ? { inputTokens: +usage.inputTokens, cacheReadTokens: +usage.cacheReadTokens } : undefined,
        stream: spoken ? [{ type: 'text-chunks', time0: origin + visibleAt, texts: [spoken], dt: [0] }] : [] }, add)
      if (call) {
        now = call
        send('tool/call', { ...where, name: 'run_code', callId: id })
        // Starts can overtake a preceding dispatch's log entry by 1 ms.
        const events = ops.flatMap(({ name, start, end, ok }, j) => {
          const item = { rootCallId: id, subCallId: id + '-' + j, name }
          return [[start, 'tool/ptc-dispatch-start', item],
            [end, 'tool/ptc-dispatch', { ...item, isError: !ok, content: [text('sample')] }]]
        })
        for (const [time, kind, entry] of events.sort((a, b) => a[0] - b[0])) {
          now = time
          if (startsKnown || kind === 'tool/ptc-dispatch') send(kind, entry)
        }
        now = +row.toolEndMs
        send('tool/result', { ...where, message: { role: 'tool', toolCallId: id,
          isError: !!+row.rootError, content: [text('sample')] } }, add)
      }
      now = +row.endMs
      send('step/end', where)
      if (row.foldStartMs) {
        const meta = { turn, compactionId: 'cut-' + step }
        now = +row.foldStartMs
        send('compaction/start', meta)
        if (row.failedFoldEndMs) {
          now = +row.failedFoldEndMs
          send('compaction/end', { ...meta, error: 'truncated' })
        } else {
          now = +row.foldEndMs
          send('compaction/summary', meta)
          const removed = []
          for (const [n, entry] of active) {
            if (n > +row.replacedThrough) continue
            removed.push(entry.node)
            active.delete(n)
          }
          const cp = send('user/message', { source: { kind: 'compact-checkpoint', compactionId: meta.compactionId } },
            { surfaceOp: { op: 'replace' }, sourceEventSeqs: removed })
          session.surface.nodes = [cp, ...[...active.values()].map(e => e.node)]
          send('compaction/end', meta)
        }
      }
    }
    send('turn/end', { turn })
    handlers.get('session/disposed')(session)
    collect()
    for (const [i, line] of log.entries()) {
      const d = Object.fromEntries([...line.matchAll(/(\w+)=([\w-]+)/g)].map(m => m.slice(1)))
      assert.equal(+d.step, rows[i].step)
      Object.assign(rows[i], { level: +d.level, trigger: d.trigger, live: +d.live, active: +d.bytes })
    }
    return { rows, statics, carried, remaining: active.size }
  } finally {
    Date.now = old.now
    if (old.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old.home
    rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  }
}
