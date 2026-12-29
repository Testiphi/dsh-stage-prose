// Lead-session structure only. A key is the global step completing a native
// replacement. Its value is the final step covered by that prefix, even when
// it belongs to an earlier turn. Failed calls use zero-based positions.
import assert from 'node:assert/strict'
import { loadRun, tools } from './stage-hooks.mjs'

const metadata = {
  official: {
    boundaries: [[14, 7], [17, 11], [22, 15], [25, 19], [28, 23], [31, 25], [35, 29], [39, 33],
      [43, 36], [46, 39], [50, 43], [55, 47], [60, 54], [64, 57], [66, 60], [70, 64], [73, 66]],
    handoffs: [4, 5, 50], snapshots: [1, 15, 23, 29, 36, 44, 56, 65, 74],
    failedCalls: [], secondTurnMs: 753284,
  },
  confirm: {
    boundaries: [[18, 8], [22, 13], [27, 18], [32, 22], [38, 30], [44, 34], [48, 41], [57, 46],
      [64, 55], [71, 61], [76, 67], [82, 72], [87, 79], [93, 83], [97, 92], [101, 99]],
    handoffs: [5, 6, 50], snapshots: [1, 19, 33, 45, 58, 72, 83, 94, 102],
    failedCalls: [[1, 1], [51, 0], [98, 0]],
  },
  live2: {
    boundaries: [[21, 11], [26, 17], [32, 22], [38, 30], [43, 34], [47, 38], [52, 43], [61, 50],
      [67, 58], [73, 63], [78, 69], [83, 74], [88, 79], [92, 83], [96, 86], [99, 94]],
    handoffs: [5, 8, 52], snapshots: [1, 22, 33, 44, 62, 74, 84, 97],
    failedCalls: [[1, 1], [54, 0], [98, 0]], secondTurnMs: 670278,
  },
  live3: {
    boundaries: [[17, 7], [22, 13], [28, 18], [32, 22], [37, 27], [42, 32], [47, 39], [53, 43],
      [61, 51], [65, 55], [68, 59], [74, 65], [80, 71], [85, 76], [90, 81], [95, 87], [99, 95]],
    handoffs: [4, 5, 51], snapshots: [1, 18, 29, 43, 54, 66, 81, 91, 100],
    failedCalls: [[96, 0], [101, 0], [103, 0], [104, 0]],
  },
}

export function stageRun(name, legacy) {
  const run = loadRun(name)
  const { boundaries, handoffs, snapshots, failedCalls, secondTurnMs } = metadata[name]
  assert.deepEqual(run.timing.filter(s => s.foldEndMs).map(s => +s.step), boundaries.map(([n]) => n))
  for (const [n, i] of failedCalls) assert(tools(run.timing[n - 1])[i])
  // Only the current turn can receive a refund. Check the projection
  // against the recorded removals before using it for a different schedule.
  let last = 0
  for (const [n, end] of boundaries) {
    const step = run.timing[n - 1]
    assert(end > last && end <= n && !+step.failedFold)
    const removed = run.recorded.filter(s => last < +s.step && +s.step <= end)
    const sameTurn = removed.filter(s => s.turn === step.turn)
    assert.equal(sameTurn.map(s => s.ordinal).join('|'), step.removedOrdinals)
    assert.equal(sameTurn.reduce((sum, s) => sum + +s.bytes, 0), +step.returnedBytes)
    if (step.priorOrdinalsRemoved !== undefined) {
      assert.equal(removed.filter(s => s.turn !== step.turn).map(s => s.ordinal).join('|'), step.priorOrdinalsRemoved)
    }
    last = end
  }
  return {
    ...run, legacy, secondTurnMs, handoffs: new Set(handoffs), snapshots: new Set(snapshots),
    failedCalls: new Map(failedCalls), boundaries: new Map(boundaries),
  }
}
