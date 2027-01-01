// node test/replay-continuation.mjs <extracted dev.6 through dev.12> [candidate] [--sweep | --csv]
// No provider, no credentials. Only the scheduler varies in the first pass.
// A text-only stop stays a stop, regardless of what the new cue says.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { divideIssue, issue, issue4, issue5, issue6, issue7, issue8, issue9, issue10, issue11, replayIssue, repeatIssue } from './fixtures/issue-ptc.mjs'

const csv = process.argv.includes('--csv')
const [base, candidate = '.'] = process.argv.slice(2).filter(x => x !== '--sweep' && x !== '--csv')
assert(base, 'Supply the extracted dev.6 through dev.12 package')
const version = dir => JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8')).version
const previousVersion = version(base)
const cursor = version(candidate) === '1.0.8-dev.8'
const pacing = version(candidate) === '1.0.8-dev.9' && previousVersion === '1.0.8-dev.8'
const byItem = version(candidate) === '1.0.8-dev.10' && previousVersion === '1.0.8-dev.9'
const queued = version(candidate) === '1.0.8-dev.11' && previousVersion === '1.0.8-dev.10'
const correction = version(candidate) === '1.0.8-dev.12' && previousVersion === '1.0.8-dev.11'
const prose = ['1.0.8-dev.13', '1.0.8'].includes(version(candidate)) && previousVersion === '1.0.8-dev.12'
const latest = byItem || queued || correction || prose
const pairedBaseline = previousVersion === '1.0.8-dev.6'
assert(latest || pacing || pairedBaseline || (previousVersion === '1.0.8-dev.7' && cursor))
const traces = [[3, issue], [4, issue4], [5, issue5], [6, issue6]]
if (cursor || pacing || latest) traces.push([7, issue7])
if (pacing || latest) traces.push([8, issue8])
if (latest) traces.push([9, issue9])
if (queued || correction || prose) traces.push([10, issue10])
if (correction || prose) traces.push([11, issue11])
if (csv) assert(latest && !process.argv.includes('--sweep'), 'Use --csv with consecutive builds from dev.9 onward on the fixed histories')
const output = value => console.log(JSON.stringify(value))
const shape = ({ value, ...row }) => row
const progress = rows => rows.filter(r => r.level)
const max = values => Math.max(0, ...values)
const elapsed = f => f.call ? f.row.toolEndMs - f.call : 0


// Compare informative requests independently from optional scheduling notes.
// Even a discounted grouping message must never pay for a new progress slot.
function comparePacing(old, now, frames) {
  assert.deepEqual(old.statics, [887, 293])
  assert.deepEqual(now.statics, [821, 293])
  const saved = old.statics[0] - now.statics[0]
  assert(now.carried <= old.carried + frames.length * saved)
  const schedule = rows => progress(rows).map(r => [r.step, r.trigger, r.level, r.bytes])
  assert.deepEqual(schedule(now.rows), schedule(old.rows))
  const previous = new Map(old.rows.map(r => [r.step, r]))
  const changed = []
  let last = 0, livePace = 0, count = 0
  for (const r of now.rows) {
    assert(r.step > last)
    for (let s = Math.max(0, last - 1); s < r.step - 1; s++) {
      const through = +frames[s].row.replacedThrough
      if (through >= livePace) livePace = 0
    }
    last = r.step
    const before = previous.get(r.step)
    previous.delete(r.step)
    if (r.trigger === 'pace') {
      count++
      assert(!livePace && count <= 2)
      assert(!before || before.trigger === 'group')
      assert.equal(r.level, 0)
      assert.equal(r.bytes, 62)
      assert.match(r.value, /逐组发.*重试.*满45秒.*结果和断点/)
      const adjacent = frames.slice(r.step - 3, r.step - 1)
      assert.equal(adjacent.length, 2)
      const jobs = adjacent.map(f => f.ops.filter(s => s.name !== 'todo_write'))
      const [a, b] = jobs.map(j => j.length).sort((x, y) => x - y)
      assert(b >= 3)
      if (a !== 1) {
        assert(a >= 3 && !adjacent[1].reply)
        const [first, second] = jobs.map(group => group.reduce((n, op) => n + op.end - op.start, 0))
        assert(first + second >= 45_000 && second >= first + 5_000)
      }
      assert.equal(new Set(jobs.flat().map(op => op.name)).size, 1)
      assert(adjacent.every(f => !+f.row.rootError && f.ops.every(op => op.ok)))
      assert(jobs.flat().every(op => op.end - op.start >= 5_000))
      assert(jobs.flat().reduce((n, op) => n + op.end - op.start, 0) >= 30_000)
      changed.push([r.step, 'pace'])
      livePace = r.step
    } else if (r.value !== before?.value) {
      if (r.value.includes('别提前断言')) {
        assert(livePace && r.level && r.bytes === (r.level === 1 ? 237 : 216))
        assert.match(r.value, /条件未齐.*待核.*工具原值.*不心算.*同条调用/)
        changed.push([r.step, 'evidence'])
      } else if (r.value === '用工具时同条报单项结果') {
        assert(livePace && r.trigger === 'time' && r.bytes === 33)
        assert.equal(before.value, '若需工具，同条先报进展')
        changed.push([r.step, 'item'])
      } else {
        assert.fail('unplanned rewrite at step ' + r.step + ' (' + r.trigger + ')')
      }
    }
  }
  for (const r of previous.values()) assert(count > 0 && r.trigger === 'group')
  if (!count) assert.deepEqual(now.rows, old.rows)
  return { ...now, changed, paired: [] }
}

// dev.10 through dev.12 preserve the previous envelope sizes. Limit
// wording changes to the relevant stock cue, even in synthetic bursts.
function compareItems(old, now, frames) {
  assert.deepEqual(old.statics, [821, 293])
  assert.deepEqual(now.statics, old.statics)
  assert.deepEqual(now.rows.map(shape), old.rows.map(shape))
  assert.equal(now.remaining, old.remaining)
  assert.equal(now.carried, old.carried)
  // A stock guidance change must not alter any dynamic message or its budget.
  if (prose) assert.deepEqual(now.rows, old.rows)
  const changed = []
  for (const [i, r] of now.rows.entries()) {
    const before = old.rows[i].value
    if (before === r.value) continue
    let kind
    if (correction) {
      assert.equal(r.trigger, 'time')
      assert.equal(r.bytes, 33)
      assert(i < 4)
      const prev = frames[r.step - 2]
      assert(prev.call && prev.reply && !+prev.row.rootError && elapsed(prev) >= 90_000)
      assert(prev.ops.every(o => o.ok && o.name === prev.ops[0].name))
      assert(prev.ops.filter(o => o.start - prev.call >= 45_000).length >= 2)
      if (!changed.length) {
        assert.equal(before, i ? '若需工具，同条先报进展' : '同条报发现，逐项等结果')
        assert.equal(r.value, '同条报发现，满45s就交回')
        kind = 'overrun'
      } else {
        assert.equal(before, '若需工具，同条先报进展')
        assert.equal(r.value, '同条报具体对象和新发现')
        kind = 'evidence'
      }
    } else if (queued) {
      if (r.trigger === 'pace') {
        assert.equal(r.bytes, 62)
        assert.match(r.value, /逐项查.*勿预排.*同项可并行.*满45秒.*断点/)
        kind = 'pace'
      } else if (before.includes('慢查逐项等结果')) {
        assert.match(r.value, /说说.*同条用工具继续.*慢查逐项等结果，别预排.*每项查本批耗时.*首个未做项/)
        kind = 'split'
      } else if (before.includes('刚核实的对象')) {
        assert.match(r.value, /刚核实的对象.*实际影响.*工具汇总.*同条调用.*首个未做项逐项续查.*别从头重跑/)
        kind = 'evidence'
      } else {
        assert.equal(before, '若需工具，同条先报进展')
        assert.equal(r.value, '同条报发现，逐项等结果')
        assert.equal(r.trigger, 'time')
        const prev = frames[r.step - 2]
        assert(prev.call && prev.reply && !+prev.row.rootError && elapsed(prev) >= 90_000)
        assert(prev.ops.every(o => o.ok && o.name === prev.ops[0].name))
        assert(prev.ops.filter(o => o.start - prev.call >= 45_000).length >= 2)
        kind = 'overrun'
      }
    } else if (r.trigger === 'pace') {
      assert.equal(r.bytes, 62)
      assert.match(r.value, /逐项查.*同项内可并行.*满45秒.*结果和断点/)
      kind = 'pace'
    } else if (before.startsWith('慢请求逐组发')) {
      assert.equal(r.trigger, 'pause')
      assert.match(r.value, /慢查逐项等待.*满四十五秒.*首个未做项/)
      kind = 'resume'
    } else if (before.includes('慢操作分批发出')) {
      assert.match(r.value, /点名对象和新发现.*同条用工具继续.*慢查逐项等结果.*每项查本批耗时.*首个未做项.*快操作合批/)
      kind = 'split'
    } else if (before.includes('刚核实的对象')) {
      assert.match(r.value, /具体发现和实际影响.*工具汇总.*没给就讲查到哪.*别心算.*同条调用.*首个未做项逐项发/)
      kind = 'evidence'
    } else if (before.includes('条件未齐就说待核')) {
      assert.match(r.value, /核对原条件.*待核.*工具汇总.*不心算.*同条调用/)
      kind = 'check'
    } else {
      assert.equal(before, '用工具时同条报单项结果')
      assert.equal(r.bytes, 33)
      assert.equal(r.trigger, 'time')
      if (r.value === '同条报发现，逐项等结果') {
        const prev = frames[r.step - 2]
        assert.equal(now.rows[i - 1]?.step, r.step - 1)
        assert.equal(now.rows[i - 1].trigger, 'pace')
        assert(prev.call && !+prev.row.rootError && prev.ops.every(o => o.ok))
        assert(prev.ops.some(o => o.start - prev.call >= 45_000 && o.end - o.start >= 5000))
        kind = 'overrun'
      } else {
        assert.equal(r.value, '续查同条说进展，别累加')
        kind = 'item'
      }
    }
    changed.push([r.step, kind])
  }
  return { ...now, changed, paired: [], baseline: old.rows }
}

async function compare(frames, everySteps) {
  const play = dir => replayIssue(dir, { frames, everySteps })
  const old = await play(base), now = await play(candidate)
  if (latest) return compareItems(old, now, frames)
  if (pacing) return comparePacing(old, now, frames)
  assert.deepEqual(now.statics, [887, 293])
  assert.deepEqual(now.statics, old.statics)
  assert.deepEqual(now.rows.map(shape), old.rows.map(shape))
  assert.equal(now.remaining, old.remaining)
  assert.equal(now.carried, old.carried)
  const paired = [], changed = []
  for (const [i, r] of now.rows.entries()) {
    const before = old.rows[i].value
    if (before === r.value) continue
    const previous = frames[r.step - 2]
    if (cursor && /首个未做项/.test(r.value)) {
      assert(previous?.call && !+previous.row.rootError && previous.ops.length)
      assert(previous.ops.every(op => op.ok))
      if (r.trigger === 'pause') {
        assert.equal(r.bytes, 60)
        assert.match(before, /^(慢请求|本次提醒已结束)/)
        assert.match(r.value, /^慢请求逐组发.*满四十五秒.*首个未做项/)
        changed.push([r.step, 'pace'])
      } else if (r.value.includes('慢操作分批发出')) {
        assert.match(before, /慢操作分批发出|点名在查什么对象|点名一个具体对象|让没看到工具的人知道|先用一两句正文让用户跟上/)
        assert.match(r.value, /同条用工具继续.*满四十五秒.*结果和首个未做项/)
        assert(previous.ops.length >= 3 && elapsed(previous) >= 45_000)
        changed.push([r.step, before.includes('慢操作分批发出') ? 'split' : 'earlier'])
      } else {
        assert.equal(r.level, 1)
        assert.equal(r.bytes, 237)
        assert(previous.ops.length >= 3)
        assert.match(before, /点名一个具体对象|先用一两句正文让用户跟上/)
        assert.match(r.value, /具体发现和实际影响.*工具明示.*别心算.*同条调用/)
        changed.push([r.step, 'evidence'])
      }
    } else if (before.includes('慢操作分批发出')) {
      assert.match(r.value, /同条用工具继续.*慢操作分批发出.*满四十五秒.*结果和断点/)
    } else if (before.startsWith('慢请求分批发出')) {
      assert.match(r.value, /慢请求逐组发.*满四十五秒/)
    } else {
      assert(pairedBaseline)
      assert(previous.reply && previous.call && !+previous.row.rootError)
      assert.equal(r.trigger, 'time')
      assert.equal(r.value, { '先说在做什么、做到哪了': '若需工具，同条先报进展', '先报当前进展': '调工具前先报' }[before])
      paired.push(r.step)
    }
  }
  return { ...now, paired, changed }
}

// The CSV contains timing and categories only. A checkpoint retires
// reminders after the request whose tools produced it, never before it.
function exportRows(version, every, track, result) {
  const { rows, baseline, changed } = result
  const kind = new Map(changed)
  const active = new Map()
  const clock = r => +/满四十五秒|满45秒|满45s/.test(r?.value ?? '')
  let carried = 0
  for (const { step, call, reply, row, ops } of track) {
    const old = baseline.find(r => r.step === step)
    const cue = rows.find(r => r.step === step)
    if (cue) active.set(step, cue.bytes)
    const live = [...active.values()].reduce((sum, n) => sum + n, 0)
    if (cue) assert.equal(live, cue.active)
    carried += live
    const order = +/逐项等|逐项查|逐项发|逐项续查/.test(cue?.value ?? '')
    console.log([version, every, step, +!!call, +!!(reply && call), call ? row.toolEndMs - call : 0,
      ops.length, ops.filter(o => o.start - call >= 45_000).length, +!!+row.rootError,
      cue?.trigger ?? '', cue?.level ?? '', clock(old), clock(cue), order, kind.get(step) ?? 'unchanged',
      old?.bytes ?? 0, cue?.bytes ?? 0, live, row.replacedThrough ?? ''].join(','))
    if (row.foldEndMs) for (const at of active.keys()) if (at <= +row.replacedThrough) active.delete(at)
  }
  assert.equal(carried, result.carried)
  assert.equal(active.size, result.remaining)
}

if (csv) console.log('sourceDev,everySteps,step,hasTool,publicWithTool,rootMs,subcalls,after45s,rootFailed,' +
  'trigger,level,oldClock,newClock,newItemOrder,change,oldBytes,newBytes,liveBytes,originalFoldThrough')
for (const [version, track] of traces) {
  const delays = track.filter(f => f.call).map(f => f.row.commitMs - f.row.startMs).sort((a, b) => a - b)
  const p50 = delays[Math.floor(delays.length / 2)], p90 = delays[Math.ceil(delays.length * .9) - 1]
  for (const every of [3, 6]) {
    const result = await compare(track, every)
    const { rows, paired, carried, changed } = result
    const continued = track.filter(f => f.reply && f.call).map(f => f.step)
    const stopped = track.filter(f => f.stop && !f.call).map(f => f.step)
    if (correction) {
      const expected = { 10: [[6, 'overrun']], 11: [[5, 'overrun'], [7, 'evidence']] }
      assert.deepEqual(changed, expected[version] ?? [])
    }
    if (version === 6) {
      assert.deepEqual(continued, [1, 3, 4, 6, 7])
      assert.deepEqual(stopped, [8])
      assert.deepEqual(paired, pairedBaseline ? [8] : [])
      assert.equal(rows.length, (pacing || latest) ? 2 : 1)
      if (queued) assert.deepEqual(changed, [[6, 'pace']])
      else if (pacing || byItem) assert.deepEqual(changed, [[6, 'pace'], [8, 'item']])
    }
    if (version === 7) {
      if (!correction && !prose) assert.deepEqual(changed, latest ? [[5, 'pace'], [24, 'evidence']] : pacing ? [[5, 'pace']] : [[24, 'evidence']])
      assert.deepEqual(progress(rows).map(r => r.step), [24])
      assert.equal(continued.length, 23)
    }
    if (version === 8) {
      if (queued) assert.deepEqual(changed, [[5, 'pace'], [26, 'pace']])
      else if (byItem) assert.deepEqual(changed, [[5, 'pace'], [9, 'check'], [20, 'check'], [26, 'pace'], [27, 'overrun']])
      else if (!correction && !prose) assert.deepEqual(changed, [[5, 'pace'], [9, 'evidence'], [20, 'evidence'], [26, 'pace'], [27, 'item']])
      assert.deepEqual(progress(rows).map(r => r.step), [9, 20, 27])
      assert.equal(continued.length, 19)
    }
    if (version === 9) {
      if (!correction && !prose) assert.deepEqual(changed, queued ? [[5, 'pace']] : [[5, 'pace'], [6, 'overrun'], [7, 'item'], [8, 'item']])
      assert.deepEqual(progress(rows).map(r => r.step), [6, 7, 8])
      assert.equal(continued.length, 20)
      assert.equal(carried, 2539)
    }
    if (version === 10) {
      if (!correction && !prose) assert.deepEqual(changed, [[6, 'overrun'], [8, 'split']])
      assert.deepEqual(progress(rows).map(r => r.step), [6, 8])
      assert.equal(continued.length, 22)
      assert.equal(carried, 3036)
    }
    if (version === 11) {
      assert.deepEqual(progress(rows).map(r => r.step), [4, 5, 7])
      assert.equal(continued.length, 12)
      assert.equal(carried, 3534)
    }
    if (csv) {
      exportRows(version, every, track, result)
      continue
    }
    output({ recorded: version, every, steps: track.length, operations: track.flatMap(f => f.ops).length,
      continued, stopped, paired, changed, asks: progress(rows).map(r => r.step), peak: max(rows.map(r => r.active)), carried })
  }
  if (csv) continue
  // Extra requests cost time. Preserve observed failures, and never fill
  // inserted steps with invented progress or credit them as model replies.
  const modes = ['clock', 'bounded']
  if ((pacing || byItem) && version >= 6) modes.push('anticipated')
  for (const mode of modes) for (const delay of [p50, p90]) {
    const { frames, split, shift } = mode === 'anticipated'
      ? divideIssue(track, delay, 'bounded', new Set({ 6: [6], 7: [5], 8: [5, 26], 9: [5] }[version]))
      : divideIssue(track, delay, mode)
    const { rows, carried, changed } = await compare(frames, 3)
    assert.equal(frames.length, track.length + split.length)
    assert(!frames.some(f => f.offset && f.reply))
    const pct = Number((100 * shift / +track.at(-1).row.endMs).toFixed(2))
    output({ simulated: version, mode, delay, extra: split.length, shift, pct,
      previousMs: max(track.map(elapsed)), longestMs: max(frames.map(elapsed)),
      failures: frames.filter(f => +f.row.rootError).length, cues: rows.length, carried, changed })
  }
}

if (process.argv.includes('--sweep')) {
  // Repeat only the tool portion. Insert a work request at each possible
  // offset in later cycles, also testing two back-to-back instructions.
  const totals = { cases: 0, asks: 0, afterEight: 0, secondHalf: 0, inserted: 0, next: 0, paired: 0,
    earlier: 0, evidence: 0, pace: 0, item: 0, overrun: 0, narrow: 0, peak: 0, maxLive: 0 }
  for (const [, track] of traces) {
    const divided = divideIssue(track, 2_500, 'bounded').frames
    for (const sample of [track, divided]) for (const every of [3, 6]) {
      for (const variant of ['recorded', 'silent', 'bursts']) for (let at = 0; at < sample.length; at++) {
        const frames = repeatIssue(sample, 5, at)
        const steers = []
        for (const f of frames) {
          if (variant === 'silent' && f.step > 1) f.reply = ''
          if (variant === 'bursts' && steers.at(-1) === f.step - 1 && f.step < frames.length) {
            f.row.notices = 'user|user'
          }
          if (f.step > 1 && f.row.notices === 'user') steers.push(f.step)
        }
        const { rows, paired, changed } = await compare(frames, every)
        const asks = progress(rows)
        assert(!rows.some(r => frames[r.step - 1].row.notices?.split('|').includes('user')))
        // Adjacent instructions form one burst. Count at most one first
        // opportunity per burst, stopping at the next burst or turn end.
        for (const [i, n] of steers.entries()) {
          const next = asks.find(r => r.step > n)
          if (next && next.step < (steers[i + 1] ?? Infinity)) totals.next++
        }
        totals.cases++
        totals.asks += asks.length
        totals.afterEight += asks.slice(8).length
        totals.secondHalf += asks.filter(r => r.step > frames.length / 2).length
        totals.inserted += steers.length
        totals.paired += paired.length
        totals.earlier += changed.filter(([, kind]) => kind === 'earlier').length
        totals.evidence += changed.filter(([, kind]) => kind === 'evidence').length
        totals.pace += changed.filter(([, kind]) => kind === 'pace').length
        totals.overrun += changed.filter(([, kind]) => kind === 'overrun').length
        totals.item += changed.filter(([, kind]) => kind === 'item').length
        totals.narrow += rows.filter(r => r.value === '调工具前先报').length
        totals.peak = Math.max(totals.peak, max(rows.map(r => r.active)))
        totals.maxLive = Math.max(totals.maxLive, max(rows.map(r => r.live)))
      }
    }
  }
  assert(totals.afterEight && totals.secondHalf && totals.inserted && totals.next && totals.narrow)
  assert(pairedBaseline ? totals.paired : !totals.paired)
  if (correction) assert(totals.overrun && totals.evidence && !totals.pace)
  if (queued) assert(totals.pace && totals.overrun && totals.evidence)
  if (cursor) assert(totals.earlier && totals.evidence)
  if (byItem) assert(totals.pace && totals.item && totals.overrun && totals.evidence)
  if (pacing) assert(totals.pace && totals.evidence && totals.item)
  assert(totals.peak <= 2048 && totals.maxLive <= 64)
  output({ stress: totals })
  if (pacing || latest) await pressure()
}

// Start with the actual two slow samples, then make every later reply
// silent. A real extra envelope can crowd out one late request at 64.
// Keep that cost visible rather than granting an unearned refund.
async function pressure() {
  const summary = { cases: 0, cappedEarlier: 0, lost: 0, peak: 0, maxLive: 0 }
  for (const everySteps of [3, 6]) for (const ms of [5000, 30_000]) {
    for (const period of [0, 100, 200, 300]) for (const steer of [false, true]) {
      const frames = issue8.slice(0, 4)
      let now = +frames.at(-1).row.endMs + 3
      for (let step = 5; step <= 1200; step++, now += ms) {
        const row = { startMs: now, commitMs: now + 50, toolEndMs: now + ms - 25, endMs: now + ms - 20,
          notices: steer && step % 137 === 36 ? 'user' : '' }
        if (period && step % period === 0) {
          Object.assign(row, { foldStartMs: row.endMs + 1, foldEndMs: row.endMs + 12, replacedThrough: step - 3 })
        }
        frames.push({ step, reply: '', call: now + 60, usage: {}, row,
          ops: [{ name: 'read', ok: true, start: now + 80, end: row.toolEndMs - 30 }] })
      }
      const play = dir => replayIssue(dir, { everySteps, frames })
      const old = await play(base), nowPlayed = await play(candidate)
      if (latest) compareItems(old, nowPlayed, frames)
      const notes = nowPlayed.rows.filter(r => r.trigger === 'pace')
      assert.deepEqual(notes.map(r => r.step), [5])
      const after = progress(nowPlayed.rows)
      const before = progress(old.rows)
      const positions = new Set(after.map(r => r.step))
      const lost = before.filter(r => !positions.has(r.step))
      assert(lost.length <= 1)
      for (const r of lost) {
        assert.equal(r.live, 64)
        assert(!period || r.step < period)
        assert.equal(nowPlayed.rows.findLast(s => s.step < r.step).live, 64)
      }
      const stats = r => [r.step, r.level, r.trigger, r.bytes]
      assert.deepEqual(after.map(stats), before.filter(r => positions.has(r.step)).map(stats))
      assert(!nowPlayed.rows.some(r => frames[r.step - 1].row.notices === 'user'))
      if (period) assert.equal(after.at(-1).step, before.at(-1).step)
      summary.cases++
      summary.cappedEarlier += Number(after.at(-1).step < before.at(-1).step)
      summary.lost += lost.length
      summary.peak = Math.max(summary.peak, ...nowPlayed.rows.map(r => r.active))
      summary.maxLive = Math.max(summary.maxLive, ...nowPlayed.rows.map(r => r.live))
    }
  }
  assert(summary.maxLive <= 64 && summary.peak <= 2048)
  if (latest) assert.equal(summary.lost, 0)
  output({ pressure: summary })
}
