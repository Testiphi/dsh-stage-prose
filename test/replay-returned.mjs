// node test/replay-returned.mjs <unpacked dev.4> [candidate] [--sweep]
// Preserve the historical replies. All joined traces, dropped replies,
// changed steering positions and shorter batches are sensitivity checks.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { issue, issue4, replayIssue, repeatIssue, divideIssue } from './fixtures/issue-ptc.mjs'

const [base, candidate = '.'] = process.argv.slice(2).filter(arg => arg !== '--sweep')
assert(base, 'Supply an extracted 1.0.8-dev.4 package')
const positions = rows => rows.filter(r => r.level).map(r => r.step)
const sum = rows => rows.reduce((a, r) => a + r.bytes, 0)
const peak = rows => Math.max(...rows.map(r => r.active))
const count = (arr, predicate) => arr.filter(predicate).length
const review = result => ({
  cues: positions(result.rows), total: sum(result.rows), peak: peak(result.rows), carried: result.carried,
})

for (const frames of [issue, issue4]) {
  for (const everySteps of [3, 6]) {
    for (const silent of [false, true]) {
      const play = dir => replayIssue(dir, { frames, everySteps, silent })
      const a = await play(base), b = await play(candidate)
      checkSections(base, a.statics)
      checkSections(candidate, b.statics)
      assert.deepEqual(a.rows.map(r => r.step), b.rows.map(r => r.step).filter(
        step => silent || step !== (frames === issue ? 18 : 12)))
      const added = b.rows.filter(r => !a.rows.some(v => v.step === r.step))
      assert.deepEqual(added.map(r => [r.trigger, r.bytes]), silent ? [] : [['time', 33]])
      if (!silent) {
        assert.equal(peak(b.rows), peak(a.rows) + 33)
        assert.equal(b.carried - a.carried, (frames === issue ? 3 : 14) * 33)
      } else {
        const stats = ({ value, ...rest }) => rest
        assert.deepEqual(b.rows.map(stats), a.rows.map(stats))
      }
      console.log(JSON.stringify({ recorded: frames === issue ? 3 : 4, everySteps, silent,
        baseline: review(a), candidate: review(b) }))
    }
  }
}

for (const track of [issue, issue4]) {
  const samples = track.filter(f => f.call).map(f => f.row.commitMs - f.row.startMs).sort((a, b) => a - b)
  const median = samples[Math.floor(samples.length / 2)], p90 = samples[Math.ceil(samples.length * .9) - 1]
  for (const [delay, option] of [[median, 'standard'], [p90, 'standard'], [median, 'partial'], [median, 'tail']]) {
    const { frames, ...result } = divideIssue(track, delay, option)
    for (const everySteps of [3, 6]) {
      const { rows } = await replayIssue(candidate, { frames, everySteps })
      const inside = positions(rows).map(n => frames[n - 1]).filter(f => f.offset).map(f => [f.original, f.offset])
      assert(peak(rows) <= 2048)
      const beforeFailure = inside.filter(([step]) => step === 4)
      assert.deepEqual(beforeFailure, option === 'partial' ? [[4, 6], [4, 12]] : [])
      assert.equal(frames.length - track.length, option === 'tail' ? 4 : option === 'partial' ? 7 : 5)
      console.log(JSON.stringify({ splitModel: track === issue ? 3 : 4, everySteps, delay, option, ...result,
        requests: frames.length, withinBatch: inside, peak: peak(rows), bytes: sum(rows) }))
    }
  }
}

if (process.argv.includes('--sweep')) {
  for (const track of [issue, issue4]) for (const everySteps of [3, 6]) {
    let cases = 0, moved = 0, added = 0, maximum = 0, last = 0
    const repeat = track.length - 1, position = track === issue ? 18 : 12
    for (let steerAt = 0; steerAt <= repeat; steerAt++) {
      for (const mode of ['recorded', 'silent', 'drop', 'answered']) {
        const frames = repeatIssue(track, 5, steerAt)
        for (const f of frames) {
          if (mode === 'drop' && f.step % 5 === 1) f.reply = ''
          if (mode === 'answered' && f.step % repeat === position) {
            f.reply = '已核对一组样本，正在检查下一组。'
            f.row.publicMs = +f.row.commitMs - 10
          }
        }
        const play = dir => replayIssue(dir, { frames, everySteps, silent: mode === 'silent' })
        const a = await play(base), b = await play(candidate)
        const old = positions(a.rows), current = positions(b.rows)
        const gained = current.filter(n => !old.includes(n))
        const missing = old.filter(n => !current.includes(n))
        if (mode === 'silent') assert.deepEqual(review(b), review(a))
        if (steerAt) {
          for (let i = 1; i < 5; i++) assert(!current.includes(i * repeat + steerAt))
        }
        // A missing dev.3 output creates two chances 14.420 s apart.
        // The earlier one covers the same interval. Never count it twice.
        if (missing.length) {
          assert.equal(mode, 'drop')
          assert.equal(track, issue)
          assert.deepEqual(missing, [57])
          assert(gained.includes(56))
          assert.equal(+frames[56].row.startMs - frames[55].row.startMs, 14_420)
          moved++
        }
        if (mode === 'drop' && track === issue && steerAt === 19) {
          assert.equal(b.rows.find(r => r.step === 58)?.trigger, 'steer')
          assert(current.includes(60))
        }
        const second = n => n > frames.length / 2
        assert(count(current, second) >= count(old, second))
        assert(current.slice(8).length >= old.slice(8).length)
        assert(current.at(-1) >= old.at(-1))
        assert(gained.every(n => n % repeat === position))
        maximum = Math.max(maximum, peak(b.rows))
        last = Math.max(last, current.at(-1))
        added += current.length - old.length
        cases++
        if (mode === 'recorded' && (steerAt === 0 || steerAt === 8)) {
          console.log(JSON.stringify({ joined: track === issue ? 3 : 4, everySteps, steerAt,
            requests: frames.length, original: old.length, current: current.length, last: current.at(-1),
            secondHalf: count(current, second), afterEight: current.slice(8).length,
            peak: peak(b.rows), bytes: sum(b.rows), carried: b.carried }))
        }
      }
    }
    console.log(JSON.stringify({ sweep: track === issue ? 3 : 4, everySteps, cases, moved, added, maximum, last }))
  }
}
