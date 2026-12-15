import test from 'node:test'
import assert from 'node:assert/strict'
import { createProgressMiddleware, PROGRESS_BOUNDARIES } from 'dsh-stage-prose/progress'

const silent = { hasVisibleText: false }

test('a simulated agent injects once on request four without scheduling extra requests', () => {
  const progress = createProgressMiddleware()
  const responses = [
    { calls: ['read', 'read', 'list'] },
    { calls: ['search'], text: '  ' },
    { calls: ['read'] },
    { calls: ['write'], text: 'Found the issue.' },
    { text: 'Done.' },
  ]
  const requests = []
  progress.startTurn('task')
  progress.userMessage('task', 'Find and fix the issue')
  for (const response of responses) {
    const reminder = progress.beforeStep('task')
    requests.push(reminder?.instruction ?? null)
    progress.endStep('task', { hasVisibleText: Boolean(response.text?.trim()) })
    if (!response.calls?.length) break
  }
  assert.deepEqual(requests.map(Boolean), [false, false, false, true, false])
  assert.ok(requests[3].endsWith(PROGRESS_BOUNDARIES.en))
})

test('interleaved sessions keep independent counters and languages until disposal', () => {
  const p = createProgressMiddleware({ everySteps: 2 })
  p.userMessage('a', 'Continue')
  p.userMessage('b', '继续')
  p.endStep('a', silent)
  p.endStep('b', silent)
  p.startTurn('a')
  p.userMessage('a', ' ')
  p.endStep('a', silent)
  p.endStep('b', silent)
  assert.equal(p.beforeStep('a'), null)
  assert.equal(p.beforeStep('b').language, 'zh')
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a').language, 'en')
  p.endStep('a', silent)
  p.dispose('a')
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a').language, 'zh')
})

test('visible updates reset silence and suppressed requests preserve pending reminders', () => {
  const p = createProgressMiddleware({ everySteps: 2 })
  p.endStep('a', silent)
  p.endStep('a', { hasVisibleText: true })
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
  assert.equal(p.beforeStep('a', { everySteps: 1, enabled: false }), null)
  const result = p.beforeStep('a', { everySteps: 1, reminderZh: '进度' })
  assert.equal(result.instruction, '进度\n\n' + PROGRESS_BOUNDARIES.zh)
  assert.equal(p.beforeStep('a', { everySteps: 1 }), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
})

test('missing identity, unknown visibility and invalid thresholds cannot trigger a nudge', () => {
  const p = createProgressMiddleware({ everySteps: 1 })
  for (const id of ['', ' ', undefined]) {
    p.endStep(id, silent)
    assert.equal(p.beforeStep(id), null)
  }
  p.endStep('a', {})
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  for (const everySteps of [0, -1, 0.5, NaN]) assert.equal(p.beforeStep('a', { everySteps }), null)
  assert.ok(p.beforeStep('a'))
})

test('DSH escalates across ignored reminders and caps at level three', () => {
  for (const everySteps of [3, 6]) {
    const p = createProgressMiddleware({ everySteps }, { tiered: true, now: () => 0 })
    p.startTurn('a')
    for (let i = 1; i <= 4 * everySteps; i++) {
      p.endStep('a', silent)
      const result = p.beforeStep('a')
      if (i % everySteps) assert.equal(result, null)
      else {
        assert.equal(result.level, Math.min(3, i / everySteps))
        assert.equal(result.silent, i)
        assert.equal(result.trigger, 'steps')
        if (result.level === 3) assert.match(result.instruction, /若还要调用工具/)
        assert.equal(p.beforeStep('a'), null)
      }
    }
  }
})

test('time fallback requires a new response and respects suppression and cooldown', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.userMessage('a', 'Continue')
  ms = 90_000
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a', { enabled: false }), null)
  const first = p.beforeStep('a')
  assert.equal(first.trigger, 'time')
  assert.equal(first.level, 2)
  assert.match(first.instruction, /If work remains/)
  ms += 90_000
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a').level, 3)
  p.endStep('a', { hasVisibleText: true })
  for (let i = 0; i < 6; i++) p.endStep('a', silent)
  ms += 59_999
  assert.equal(p.beforeStep('a'), null)
  ms++
  assert.equal(p.beforeStep('a').level, 1)
  p.startTurn('a')
  p.endStep('a', silent)
  ms += 89_999
  assert.equal(p.beforeStep('a'), null)
  ms++
  const custom = p.beforeStep('a', { reminderEn: 'Custom' })
  assert.equal(custom.instruction, 'Custom\n\n' + PROGRESS_BOUNDARIES.en)
})

test('fast DSH chain keeps accumulated silence through cooldown without a burst', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('chain')
  const nudges = []
  for (let step = 1; step <= 106; step++) {
    ms = step <= 7 ? (step - 1) * 1000 : 6000 + Math.floor((step - 7) * 60000 / 89)
    const decision = p.beforeStep('chain')
    if (decision) nudges.push([step, decision.level, decision.silent])
    assert.equal(p.beforeStep('chain'), null)
    p.endStep('chain', { hasVisibleText: [7, 96, 106].includes(step) })
  }
  assert.deepEqual(nudges, [[4, 1, 3], [7, 2, 6], [96, 3, 88]])
})

test('a simultaneous time and step trigger consumes one reminder in its own session', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('slow')
  for (let i = 0; i < 3; i++) p.endStep('slow', silent)
  ms = 89_999
  p.startTurn('other')
  p.endStep('other', silent)
  ms++
  const r = p.beforeStep('slow')
  assert.equal(r.trigger, 'time')
  assert.equal(r.level, 2)
  assert.equal(p.beforeStep('slow'), null)
  assert.equal(p.beforeStep('other'), null)
  p.dispose('slow')
  p.startTurn('slow')
  p.endStep('slow', silent)
  assert.equal(p.beforeStep('slow'), null)
  ms += 89_999
  assert.equal(p.beforeStep('other').level, 2)
  assert.equal(p.beforeStep('slow'), null)
})

test('a soft nudge cannot postpone the explicit deadline, but a firm one renews it', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 3 }, { tiered: true, now: () => ms })
  p.startTurn('task')
  for (const [at, level] of [[25000], [55000], [89000, 1], [91000, 2], [92000], [181000, 3]]) {
    ms = at
    p.endStep('task', silent)
    assert.equal(p.beforeStep('task')?.level, level)
    assert.equal(p.beforeStep('task'), null)
  }
  p.startTurn('task')
  p.endStep('task', silent)
  assert.equal(p.beforeStep('task'), null)
})

test('configured fallbackSeconds and cooldownSeconds use the simulated clock', () => {
  let ms = 1_000
  const timed = createProgressMiddleware({ everySteps: 10, fallbackSeconds: 15, cooldownSeconds: 45 }, { tiered: true, now: () => ms })
  timed.startTurn('a')
  timed.endStep('a', silent)
  ms = 1_000 + 14_999
  assert.equal(timed.beforeStep('a'), null)
  ms = 1_000 + 15_000
  const fallback = timed.beforeStep('a')
  assert.equal(fallback.trigger, 'time')
  assert.equal(fallback.level, 2)
  assert.equal(fallback.silent, 1)

  let clock = 0
  const cooled = createProgressMiddleware({ everySteps: 6, cooldownSeconds: 45, fallbackSeconds: 900 }, { tiered: true, now: () => clock })
  cooled.startTurn('b')
  cooled.endStep('b', { hasVisibleText: true })
  for (let i = 0; i < 9; i++) cooled.endStep('b', silent)
  clock = 44_999
  assert.equal(cooled.beforeStep('b'), null)
  clock = 45_000
  const bySteps = cooled.beforeStep('b')
  assert.equal(bySteps.trigger, 'steps')
  assert.equal(bySteps.level, 1)

  let zeroClock = 0
  const zero = createProgressMiddleware({ everySteps: 1, cooldownSeconds: 0, fallbackSeconds: 900 }, { tiered: true, now: () => zeroClock })
  zero.startTurn('c')
  zero.endStep('c', { hasVisibleText: true })
  zero.endStep('c', silent)
  const immediate = zero.beforeStep('c')
  assert.equal(immediate.trigger, 'steps')
  assert.equal(immediate.level, 1)
})

test('hot-updated cooldown and fallback thresholds apply to the current silent cycle', () => {
  let ms = 100_000
  const timed = createProgressMiddleware({ everySteps: 6, cooldownSeconds: 60, fallbackSeconds: 90 }, { tiered: true, now: () => ms })
  timed.startTurn('a')
  timed.endStep('a', silent)
  ms = 150_000
  assert.equal(timed.beforeStep('a'), null)
  const lowered = timed.beforeStep('a', { fallbackSeconds: 40 })
  assert.equal(lowered.trigger, 'time')
  assert.equal(lowered.level, 2)

  timed.startTurn('b')
  timed.endStep('b', silent)
  ms = 250_000
  assert.equal(timed.beforeStep('b', { fallbackSeconds: 120 }), null)
  assert.equal(timed.beforeStep('b', { fallbackSeconds: 40 }).trigger, 'time')

  let clock = 0
  const cooled = createProgressMiddleware({ everySteps: 6, cooldownSeconds: 60, fallbackSeconds: 900 }, { tiered: true, now: () => clock })
  cooled.startTurn('c')
  cooled.endStep('c', { hasVisibleText: true })
  for (let i = 0; i < 6; i++) cooled.endStep('c', silent)
  clock = 30_000
  assert.equal(cooled.beforeStep('c'), null)
  assert.equal(cooled.beforeStep('c', { cooldownSeconds: 30 }).trigger, 'steps')

  cooled.startTurn('d')
  cooled.endStep('d', { hasVisibleText: true })
  for (let i = 0; i < 6; i++) cooled.endStep('d', silent)
  clock = 30_000 + 119_999
  assert.equal(cooled.beforeStep('d', { cooldownSeconds: 120 }), null)
  clock = 30_000 + 120_000
  assert.equal(cooled.beforeStep('d', { cooldownSeconds: 120 }).trigger, 'steps')
})

test('concurrent sessions keep independent time-policy state', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 4, cooldownSeconds: 30, fallbackSeconds: 60 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.startTurn('b')
  p.userMessage('a', 'Continue')
  p.userMessage('b', '继续')
  p.endStep('a', { hasVisibleText: true })
  p.endStep('a', silent)
  for (let i = 0; i < 4; i++) p.endStep('b', silent)
  ms = 30_000
  assert.equal(p.beforeStep('a'), null)
  const bFirst = p.beforeStep('b')
  assert.equal(bFirst.language, 'zh')
  assert.equal(bFirst.trigger, 'steps')
  assert.equal(bFirst.level, 1)
  p.endStep('b', silent)
  ms = 60_000
  const aFirst = p.beforeStep('a')
  assert.equal(aFirst.language, 'en')
  assert.equal(aFirst.trigger, 'time')
  assert.equal(aFirst.level, 2)
  const bSecond = p.beforeStep('b')
  assert.equal(bSecond.trigger, 'time')
  assert.equal(bSecond.level, 2)
  p.dispose('a')
  p.endStep('a', silent)
  assert.equal(p.beforeStep('a'), null)
  assert.equal(p.beforeStep('b'), null)
})

test('time fallback takes precedence when time and steps trigger together', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 2, cooldownSeconds: 0, fallbackSeconds: 10 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.endStep('a', silent)
  p.endStep('a', silent)
  ms = 10_000
  const both = p.beforeStep('a')
  assert.equal(both.trigger, 'time')
  assert.equal(both.level, 2)
  assert.equal(both.silent, 2)

  p.startTurn('b')
  for (let i = 0; i < 6; i++) p.endStep('b', silent)
  ms = 20_000
  const high = p.beforeStep('b')
  assert.equal(high.trigger, 'time')
  assert.equal(high.level, 3)
  assert.equal(high.silent, 6)

  p.startTurn('c')
  p.endStep('c', silent)
  p.endStep('c', silent)
  ms = 29_999
  const stepsOnly = p.beforeStep('c')
  assert.equal(stepsOnly.trigger, 'steps')
  assert.equal(stepsOnly.level, 1)
})

test('non-tiered reminders ignore time thresholds and keep custom wording', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 2, cooldownSeconds: 0, fallbackSeconds: 10 }, { now: () => ms })
  p.startTurn('a')
  p.endStep('a', { hasVisibleText: true })
  p.endStep('a', silent)
  ms = 10_000
  assert.equal(p.beforeStep('a'), null)
  p.endStep('a', silent)
  ms = 20_000
  const result = p.beforeStep('a', { reminderZh: '自定义进度' })
  assert.deepEqual(Object.keys(result).sort(), ['instruction', 'language'])
  assert.equal(result.instruction, '自定义进度\n\n' + PROGRESS_BOUNDARIES.zh)
  assert.equal(p.beforeStep('a'), null)
})

test('invalid time overrides fall back to built-in defaults per field', () => {
  let ms = 0
  const p = createProgressMiddleware({ everySteps: 6, fallbackSeconds: 30, cooldownSeconds: 30 }, { tiered: true, now: () => ms })
  p.startTurn('a')
  p.endStep('a', silent)
  ms = 59_999
  assert.equal(p.beforeStep('a', { fallbackSeconds: -1, cooldownSeconds: 'bad' }), null)
  ms = 90_000
  const fallback = p.beforeStep('a', { fallbackSeconds: NaN, cooldownSeconds: undefined })
  assert.equal(fallback.trigger, 'time')
  assert.equal(fallback.level, 2)
})
