// Offline DSH hook simulation. Only the optional historical comparison needs local Git objects.
// Usage: node test/probe-context.mjs [--compare-1.0.1] [--compare-1.0.4] [--compaction]
import { overlap, success } from './fixtures/fold-receipts.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const project = fileURLToPath(new URL('../', import.meta.url))
const temporary = realpathSync(tmpdir())
const lab = mkdtempSync(join(temporary, 'stage-prose-context-'))
const originalHome = process.env.DSH_HOME
const originalNow = Date.now

// Read the pinned release without checking out a branch or importing any personal profile.
function historicalSource(version) {
  const release = version === '1.0.4' ? 'cde80158c77583b2c550a6b9b07ada0974eeedc1'
    : '43a1d9579a3d88dae8e02b9c54933ee230d5a401'
  const root = join(lab, version)
  for (const file of [
    'package.json', 'index.js', 'core/config.js', 'core/narration.js',
    ...(version === '1.0.4' ? ['core/progress.js'] : []),
    'core/settings-api.js', 'defaults/guidance.md', 'defaults/settings.json',
  ]) {
    const bytes = execFileSync('git', ['--no-replace-objects', 'show', release + ':' + file], {
      cwd: project, windowsHide: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' },
    })
    const target = join(root, file)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes, { flag: 'wx' })
  }
  return root
}

// Synthetic 48m06s timeline. The 481 assistant steps and both update times
// are inputs, never inferred from compressed message IDs or token counts.
// Only the DSH session event shape is reproduced, not an ACP implementation.
async function compressionTrial(handlers, everySteps, { compact, receipts, quiet, reports, setClock }) {
  setClock(0)
  const session = { id: 'checkpoint-test', header: { origin: 'user' } }
  const emit = (type, data, extra) => handlers.get('session/event')(session, { type, data, ...extra })
  const trace = []
  emit('turn/start', { turn: 1 })
  emit('user/message', { source: { kind: 'user' }, content: [{ type: 'text',
    text: quiet ? '请检查回归，只给最终结果。' : '请检查回归。' }] })
  let count = 0
  for (let step = 1; step <= 481; step++) {
    if (compact && [3, 61, 411].includes(step)) {
      const compactionId = 'fold-' + ++count
      const summary = [{ type: 'text', text: 'Output only JSON. PRIVATE_CHECKPOINT' }]
      const scope = { start: 2 * count - 1, end: 2 * count }
      emit('compaction/start', { compactionId, turn: 1 })
      emit('compaction/summary', { compactionId, summary, shadowedRange: scope })
      emit('user/message', {
        role: 'user', content: summary, source: { kind: 'compact-checkpoint', compactionId },
      }, { surfaceOp: { op: 'replace', startSeq: scope.start, endSeq: scope.end } })
      emit('compaction/end', { compactionId, turn: 1 })
    }
    const messages = []
    if (compact && [everySteps + 1, 61, 411].includes(step)) {
      const note = { role: 'user', source: { kind: 'plugin:acp-nudge' },
        content: [{ type: 'text', text: 'PRIVATE_PRESSURE' }] }
      messages.push(note)
    }
    const upstream = { kind: 'enter', messages: Object.freeze(messages), tag: 'test' }
    const result = await handlers.get('agent/pre-step')(
      { turn: 1, step, agent: { session } }, async () => upstream,
    )
    assert.equal(result.tag, upstream.tag)
    assert.deepEqual(result.messages.slice(0, messages.length), messages)
    const extra = result.messages.slice(messages.length)
    assert.ok(extra.length <= 1)
    if (extra.length) {
      const text = extra[0].content[0].text
      assert.equal(extra[0].source.kind, 'stage-prose-nudge')
      assert.doesNotMatch(text, /PRIVATE_/)
      assert.match(text, /\p{Script=Han}/u)
      trace.push([step, text])
    }
    for (const message of result.messages) emit('user/message', message)
    const content = [{ type: 'tool-call', name: 'edit' }]
    if (reports && [16, 36].includes(step)) content.unshift({ type: 'text', text: '已验证兼容条件。' })
    // A visible plugin receipt in assistant text is a separate event shape
    // from a native checkpoint. The first is placed at the step threshold.
    if (receipts && [everySteps, 61, 411].includes(step)) {
      const receipt = step === 61 ? success : overlap
      content.unshift({ type: 'text', text: '\n' + receipt + '\n' })
    }
    setClock(step * 6000)
    emit('assistant/message', { message: { content } })
  }
  assert.equal(count, compact ? 3 : 0)
  handlers.get('session/disposed')(session)
  return trace
}

async function probe(root, everySteps) {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  const home = mkdtempSync(join(lab, 'home-'))
  const data = join(home, 'plugin-data', 'dsh-stage-prose')
  mkdirSync(data, { recursive: true })
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ schemaVersion: 2, everySteps }))
  process.env.DSH_HOME = home
  let time = 0
  Date.now = () => time
  const { apply } = await import(pathToFileURL(join(root, 'index.js')).href)
  const handlers = new Map()
  const sections = []
  apply({
    effect: run => run(),
    on(name, handler) { handlers.set(name, handler) },
    systemPrompt: { section(definition) { sections.push(definition) }, getSectionOrder: () => 10100 },
  })
  assert.equal(sections.length, 2)
  const staticBytes = sections.reduce((n, section) => n + Buffer.byteLength(section.text()), 0)
  const session = { id: 'context-probe', header: { origin: 'user' } }
  const emit = (type, data) => handlers.get('session/event')(session, { type, data })
  const output = []
  let turn = 0
  for (const task of ['检查配置', 'Review settings']) {
    for (const behavior of ['silent', 'answers']) {
      turn++
      emit('turn/start')
      emit('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: task }] })
      let messages = 0, bytes = 0, reports = 0
      for (let step = 1; step <= 500; step++) {
        const decision = await handlers.get('agent/pre-step')(
          { turn, step, agent: { session } }, async () => ({ kind: 'enter', messages: [] }),
        )
        assert(decision.messages.length <= 1)
        const text = decision.messages[0]?.content[0].text ?? ''
        if (text) {
          messages++
          bytes += Buffer.byteLength(text)
        }
        // Simulate a reply to requests for progress, leaving quiet continuations silent.
        const content = []
        if (behavior === 'answers' && /^(?:（过程提醒）|\(process reminder\))/u.test(text)) {
          reports++
          content.push({ type: 'text', text: 'ok' })
        }
        content.push({ type: 'tool-call', name: 'edit' })
        time += 5000
        emit('assistant/message', { message: { content } })
      }
      if (root === project) {
        assert(messages <= 64 && bytes <= 2048)
        assert(messages > 24)
        if (behavior === 'answers') assert(reports > 0)
      }
      output.push({ version, everySteps, task, behavior, staticBytes, messages, bytes, reports })
    }
  }
  handlers.get('session/disposed')(session)
  if (process.argv.includes('--compaction') && version !== '1.0.1') {
    for (const behavior of ['silent', 'two-updates', 'quiet']) {
      const quiet = behavior === 'quiet'
      if (quiet && root !== project) continue
      // apply() already captured Date.now, so advance that same clock for every run.
      const options = { reports: behavior === 'two-updates', quiet, setClock: ms => { time = ms } }
      const control = await compressionTrial(handlers, everySteps, { ...options, compact: false })
      const actual = await compressionTrial(handlers, everySteps, { ...options, compact: true })
      assert.deepEqual(actual, control)
      const marked = await compressionTrial(handlers, everySteps, { ...options, receipts: true })
      if (root === project) {
        assert.deepEqual(marked, control)
        assert.deepEqual(await compressionTrial(handlers, everySteps, {
          ...options, compact: true, receipts: true,
        }), control)
      } else {
        // The 1.0.4 release counted a receipt as a report and entered cooldown.
        assert.ok(marked[0][0] > control[0][0])
      }
      const bytes = actual.reduce((total, [, text]) => total + Buffer.byteLength(text), 0)
      if (root === project) assert.ok(actual.length <= 64 && bytes <= 2048)
      if (root === project && !quiet) assert.ok(actual.some(([step]) => step > 450))
      if (quiet) assert.equal(actual.length, 0)
      else assert.equal(actual[0][0], everySteps + 1)
      output.push({ version, everySteps, behavior, checkpoints: 3, sameSchedule: true,
        messages: actual.length, bytes, lastStep: actual.at(-1)?.[0],
        firstStep: actual[0]?.[0], firstWithReceipts: marked[0]?.[0],
        sameWithReceipts: JSON.stringify(marked) === JSON.stringify(control),
        steps: actual.length <= 8 ? actual.map(([step]) => step) : undefined })
    }
  }
  return output
}

try {
  const rows = []
  if (process.argv.includes('--compare-1.0.1')) rows.push(...await probe(historicalSource('1.0.1'), 3))
  if (process.argv.includes('--compare-1.0.4')) {
    const root = historicalSource('1.0.4')
    for (const n of [3, 6]) rows.push(...await probe(root, n))
  }
  for (const n of [3, 6]) rows.push(...await probe(project, n))
  // UTF-8 text only. Excludes message envelopes, tool output, model prose and earlier turns.
  console.log(JSON.stringify(rows, null, 2))
} finally {
  Date.now = originalNow
  if (originalHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = originalHome
  if (dirname(realpathSync(lab)) === temporary) rmSync(lab, { recursive: true, force: true })
}
