// Old release experiments intentionally required identical wording and
// byte counts. Keep those assertions when reproducing these old builds.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Check the exact footprint of each build, including historical replays.
export function checkSections(dir, sizes) {
  const { version } = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
  assert.deepEqual(sizes, [['1.0.8-dev.9', '1.0.8-dev.10', '1.0.8-dev.11', '1.0.8-dev.12', '1.0.8-dev.13', '1.0.8'].includes(version) ? 821 : 887, 293], version)
}

export function contextualBuild(dir) {
  const { version } = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))
  const [major, minor, patch, dev] = version.split(/-dev\.|\./).map(Number)
  return major > 1 || minor > 0 || patch > 8 || (patch === 8 && (dev === undefined || dev >= 3))
}

// Reallocated text can be longer at one step and shorter at another.
// Match all progress opportunities and evidence timing. Only a previously
// scheduled quiet message may be left out. Also compare cumulative text
// at every old position, including positions no longer sending a pause.
export function sameProgress(now, old, label = 'fixed trace') {
  const asking = r => !r.pause && !r.group
  const schedule = rows => rows.filter(asking).map(r =>
    [r.n, r.trigger, r.level, r.silent, r.retiredAt])
  assert.deepEqual(schedule(now), schedule(old), label)
  const byStep = new Map(now.map(r => [r.n, r]))
  assert.equal(byStep.size, now.length, label)
  let before = 0, after = 0
  for (const prev of old) {
    const r = byStep.get(prev.n)
    before += prev.bytes
    if (!r) {
      assert(!asking(prev), label)
      continue
    }
    byStep.delete(r.n)
    assert.equal(r.pause, prev.pause, label)
    assert.equal(r.group, prev.group, label)
    if (!asking(r)) assert.equal(r.bytes, prev.bytes, label)
    assert(r.live <= prev.live && r.live <= 64 && r.active <= 2048, label + ' live at ' + r.n)
    after += r.bytes
    assert(after <= before, label + ' cumulative bytes at ' + r.n + ' (' + after + ' > ' + before + ')')
  }
  assert.equal(byStep.size, 0, label)
}
