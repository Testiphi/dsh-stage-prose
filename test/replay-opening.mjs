// node test/replay-opening.mjs <extracted dev.5> [candidate] [--sweep]
// Replay the real public replies first. All later alternatives change
// synthetic inputs only. Nothing here can measure model compliance.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { divideIssue, issue, issue4, issue5, replayIssue, repeatIssue } from './fixtures/issue-ptc.mjs'

const [base, candidate = '.'] = process.argv.slice(2).filter(s => s !== '--sweep')
assert(base, 'Provide the extracted 1.0.8-dev.5 package')
assert.equal(JSON.parse(readFileSync(resolve(base, 'package.json'), 'utf8')).version, '1.0.8-dev.5')
const tracks = [[3, issue], [4, issue4], [5, issue5]]
const plan = '我先查候选项目的维护情况，再找还没人接手的问题。'
const report = '这批项目有维护记录，我继续核对剩下的版本。'
const positions = rows => rows.filter(r => r.level).map(r => r.step)
const stats = ({ value, ...rest }) => rest
const peak = rows => Math.max(0, ...rows.map(r => r.active))
const output = data => console.log(JSON.stringify(data))
const summary = ({ rows, carried }) => ({
  requests: positions(rows), bytes: rows.reduce((n, r) => n + r.bytes, 0), peak: peak(rows), carried,
})
function speak(frame, reply) {
  frame.reply = reply
  frame.row.publicMs = +frame.row.commitMs - 10
}
async function compare(frames, everySteps) {
  const play = dir => replayIssue(dir, { frames, everySteps })
  const a = await play(base), b = await play(candidate)
  checkSections(base, a.statics)
  checkSections(candidate, b.statics)
  return [a, b]
}

for (const [version, track] of tracks) {
  const delays = track.filter(f => f.call).map(f => f.row.commitMs - f.row.startMs).sort((a, b) => a - b)
  const median = delays[Math.floor(delays.length / 2)], p90 = delays[Math.ceil(delays.length * .9) - 1]
  for (const everySteps of [3, 6]) {
    const [a, b] = await compare(track, everySteps)
    assert.deepEqual(b.rows.map(stats), a.rows.map(stats))
    assert.deepEqual(summary(b), summary(a))
    assert.deepEqual(b.rows.filter(r => /慢操作分批发出|慢查逐项等结果/.test(r.value)).map(r => r.step), [3])
    assert.deepEqual(b.rows.filter(r => /慢请求(?:分批发出|逐组发)|慢查逐项等待/.test(r.value)).map(r => r.step), [4])
    output({ recorded: version, everySteps, ...summary(b) })
    const opened = structuredClone(track)
    speak(opened[0], plan)
    const [old, next] = await compare(opened, everySteps)
    assert.deepEqual(next.rows.map(stats), old.rows.map(stats))
    assert.match(next.rows[0].value, /(?:点名对象|说说刚查到什么|说说查到什么新线索).*(?:慢操作分批发出|慢查逐项等结果)/)
    assert.match(next.rows[1].value, /慢请求(?:分批发出|逐组发)|慢查逐项等待/)
  }
  for (const option of ['clock', 'bounded']) for (const delay of [median, p90]) {
    const { frames, split, longest, original, shift } = divideIssue(track, delay, option)
    const archive = version === 3 ? 17 : version === 4 ? 21 : 16
    assert.deepEqual(split.filter(([step]) => step === archive).map(pair => pair[1]), [4, 8])
    assert.deepEqual(split[0], [2, 6])
    assert.equal(frames.length - track.length, option === 'clock' ? 5 : version === 5 ? 11 : 7)
    assert(longest < original)
    const failures = frames.filter(f => +f.row.rootError)
    if (option === 'clock') assert(failures.every(f => !f.offset))
    // In this variant only the opening is synthetic. Do not move any
    // of the original reports to a new intermediate request.
    speak(frames[0], plan)
    for (const everySteps of [3, 6]) {
      const [a, b] = await compare(frames, everySteps)
      assert.deepEqual(positions(b.rows), positions(a.rows))
      assert.equal(b.rows[0].step, 3)
      assert.equal(b.rows[0].trigger, 'follow')
      assert.equal(b.rows[0].bytes, 237)
      if (everySteps === 3) output({ hypothetical: version, option, delay, extra: split.length, shift,
        percent: +(shift * 100 / track.at(-1).row.endMs).toFixed(2),
        longestEligibleMs: longest, longestAnyMs: Math.max(...frames.filter(f => f.call).map(f => f.row.toolEndMs - f.call)),
        failures: failures.length, firstChanceMs: frames[2].row.startMs, ...summary(b) })
    }
  }
}

// Pressure test only. Use the first four measured archive calls as the
// first tool group, or shorten the index pass to five pages and make its
// cached first lookup 3.2 s slower. The latter brackets 45 s after setup.
// No task outcome or claim about the underlying project is reused here.
function openingVariant(frames, type) {
  speak(frames[0], plan)
  if (type === 'archive') {
    const first = frames[0], sample = issue5[15].ops.slice(0, 4)
    const offset = first.call - sample[0].start
    first.ops = sample.map(o => ({ ...o, start: o.start + offset, end: o.end + offset }))
    first.row.endMs = first.row.toolEndMs = first.ops.at(-1).end + 3
    const lag = first.row.endMs + 2 - frames[1].row.startMs
    for (const f of frames.slice(1)) {
      for (const key of ['startMs', 'publicMs', 'commitMs', 'toolEndMs', 'endMs', 'foldStartMs', 'failedFoldEndMs', 'foldEndMs']) {
        if (f.row[key]) f.row[key] = +f.row[key] + lag
      }
      if (f.call) f.call += lag
      for (const o of f.ops) { o.start += lag; o.end += lag }
    }
  }
  if (type === 'setup') {
    const next = frames[1]
    next.ops = next.ops.slice(0, 5)
    next.ops[0].end += 3200
    for (const o of next.ops.slice(1)) { o.start += 3200; o.end += 3200 }
    next.row.endMs = next.row.toolEndMs = next.ops.at(-1).end + 1
    frames[2].row.startMs = next.row.endMs + 5
  }
}

if (process.argv.includes('--sweep')) {
  const counts = { cases: 0, opened: 0, regular: 0, afterEight: 0, secondHalf: 0, steered: 0, peak: 0, peakMessages: 0 }
  for (const [version, track] of tracks) for (const everySteps of [3, 6]) {
    for (const type of ['archive', 'plain', 'setup', 'clock']) {
      const block = type === 'clock' ? divideIssue(track, 1740, 'clock').frames : track
      for (const mode of ['recorded', 'silent', 'drop', 'reply']) for (let at = 0; at < block.length; at++) {
        const frames = repeatIssue(block, 5, at)
        openingVariant(frames, type)
        if (at > 1) frames[at - 1].row.notices = 'user'
        for (const f of frames.slice(1)) {
          if (mode === 'silent' || (mode === 'drop' && f.step % 5 === 1)) f.reply = ''
        }
        if (mode === 'reply') speak(frames[1], report)
        const label = [version, everySteps, type, mode, at].join('/')
        const [a, b] = await compare(frames, everySteps)
        const early = b.rows.filter(r => r.trigger === 'opening')
        const regular = b.rows.filter(r => r.trigger !== 'opening')
        const schedule = rows => rows.filter(r => r.level).map(r => [r.step, r.trigger, r.level])
        assert.deepEqual(schedule(regular), schedule(a.rows), label)
        assert(early.length <= 1, label)
        for (const r of early) {
          assert.equal(r.step, type === 'archive' ? 2 : 3, label)
          assert(type === 'archive' || type === 'setup')
          assert.equal(r.bytes, 33)
          assert(!a.rows.some(p => p.step === r.step), label)
        }
        const after = positions(regular)
        const steers = frames.filter(f => f.step > 1 && f.row.notices === 'user')
        for (const f of steers) {
          assert(!b.rows.some(r => r.step === f.step), label)
          assert.equal(positions(b.rows).find(n => n > f.step), positions(a.rows).find(n => n > f.step), label)
        }
        counts.cases++
        counts.opened += early.length
        counts.regular += after.length
        counts.steered += steers.length
        counts.secondHalf += after.filter(n => n > frames.length / 2).length
        counts.afterEight += after.slice(8).length
        counts.peak = Math.max(counts.peak, peak(b.rows))
        counts.peakMessages = Math.max(counts.peakMessages, ...b.rows.map(r => r.live))
      }
    }
  }
  assert.equal(counts.cases, 2200)
  assert.equal(counts.opened, 850)
  output({ pressure: counts, capacity: await capacity() })
}

// Use a real four-item sample to exercise the extra cue before a
// deliberately unresponsive tail. Each scheduled cut leaves three steps.
// A synthetic cut is not evidence of DSH's automatic compression cadence.
async function capacity() {
  const totals = { cases: 0, beforeCut: 0, noCut: 0, peak: 0 }
  for (const everySteps of [3, 6]) for (const duration of [5000, 30_000]) {
    for (const interval of [0, 100, 200, 300]) for (const steer of [false, true]) {
      const sample = issue5[15].ops.slice(0, 4), offset = 300 - sample[0].start
      const frames = [{ step: 1, call: 300, reply: plan, usage: {},
        ops: sample.map(o => ({ ...o, start: o.start + offset, end: o.end + offset })),
        row: { startMs: 1, publicMs: 180, commitMs: 280, toolEndMs: 46_700, endMs: 46_702, notices: 'user' } }]
      let now = 46_705
      for (let step = 2; step <= 1200; step++, now += duration) {
        const row = { startMs: now, commitMs: now + 50, toolEndMs: now + duration - 25, endMs: now + duration - 20,
          notices: steer && step % 137 === 36 ? 'user' : '' }
        if (interval && step % interval === 0) {
          Object.assign(row, { foldStartMs: row.endMs + 1, foldEndMs: row.endMs + 12, replacedThrough: step - 3 })
        }
        frames.push({ step, reply: '', usage: {}, call: now + 60, row,
          ops: [{ name: 'read', ok: true, start: now + 80, end: row.toolEndMs - 30 }] })
      }
      const [a, b] = await compare(frames, everySteps)
      assert.deepEqual(b.rows.filter(r => r.trigger === 'opening').map(r => r.step), [2])
      assert(!b.rows.some(r => frames[r.step - 1].row.notices === 'user'))
      const old = positions(a.rows), current = positions(b.rows).slice(1)
      const missing = old.filter(n => !current.includes(n))
      assert.deepEqual(current, old.filter(n => !missing.includes(n)))
      assert(missing.length <= 1)
      if (missing.length) {
        const before = b.rows.findLast(r => r.step < missing[0])
        assert.equal(before.live, 64)
        if (interval) {
          assert(missing[0] < interval)
          totals.beforeCut++
        } else {
          assert.equal((old.at(-1) - current.at(-1)) * duration, 90_000)
          totals.noCut++
        }
      }
      if (interval) assert.equal(current.at(-1), old.at(-1))
      totals.cases++
      totals.peak = Math.max(totals.peak, peak(b.rows))
    }
  }
  return totals
}
