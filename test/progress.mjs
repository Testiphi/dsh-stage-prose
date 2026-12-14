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
