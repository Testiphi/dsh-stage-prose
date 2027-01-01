// node test/replay-followup.mjs [extracted-1.0.7-dir] [candidate-dir]
// Without paths, compare the worktree with the captured baseline. With
// one directory, verify that an old build reproduces that baseline.
import assert from 'node:assert/strict'
import { checkSections } from './fixtures/replay-policy.mjs'
import { isDeepStrictEqual } from 'node:util'
import { recordings, replay } from './fixtures/followup-hooks.mjs'

const [reference, candidate = reference ? undefined : '.'] = process.argv.slice(2)
const baseline = [], current = [], changes = []
let requests = 0
for (const run of recordings) {
  const expected = run.turns.map(t => t.cues)
  const old = reference ? await replay(run, reference) : undefined
  if (old) {
    assert.deepEqual(old.turns, expected, run.name)
    assert.deepEqual(old, await replay(run, reference, { atCommit: true }))
  }
  baseline.push(...expected)
  requests += run.turns.reduce((sum, t) => sum + t.timing.length, 0)
  if (!candidate) continue
  const next = await replay(run, candidate)
  checkSections(candidate, next.statics)
  if (old) checkSections(reference, old.statics)
  assert.deepEqual(next, await replay(run, candidate, { atCommit: true }))
  current.push(...next.turns)
  for (const [i, cues] of next.turns.entries()) {
    if (isDeepStrictEqual(cues, expected[i])) continue
    changes.push({ run: run.name, turn: i + 1, before: expected[i], after: cues })
  }
}
const summary = rows => ({
  turns: rows.length, progress: rows.flat().filter(r => r[1]).length,
  quiet: rows.flat().filter(r => !r[1]).length,
  progressBytes: rows.flat().reduce((sum, r) => sum + (r[1] ? r[3] : 0), 0),
  quietBytes: rows.flat().reduce((sum, r) => sum + (r[1] ? 0 : r[3]), 0),
  bytes: rows.flat().reduce((sum, r) => sum + r[3], 0),
  peak: Math.max(...rows.map(row => row.reduce((sum, r) => sum + r[3], 0))),
})
assert.equal(requests, 615)
assert.equal(baseline.length, 65)
console.log(JSON.stringify({ requests, baseline: summary(baseline),
  candidate: candidate ? summary(current) : undefined, changes }, null, 2))
