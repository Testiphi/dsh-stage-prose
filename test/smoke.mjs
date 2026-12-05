/**
 * Offline smoke test for the host half: a fake Cordis context captures the two
 * prompt sections and the two event listeners, then committed session events and
 * pre-step calls drive the silent-step nudge. No DSH install is required.
 *
 * Usage: node test/smoke.mjs
 */
import { readFileSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PROGRESS_BOUNDARIES } from '../core/narration.js'

const PLUGIN_DIR = join(fileURLToPath(import.meta.url), '..', '..')
const INDEX_URL = pathToFileURL(join(PLUGIN_DIR, 'index.js')).href

let failures = 0
const check = (name, condition, detail) => {
  if (condition) {
    console.log(`ok   ${name}`)
    return
  }
  failures += 1
  console.log(`FAIL ${name}${detail === undefined ? '' : ` :: ${detail}`}`)
}

const home = mkdtempSync(join(tmpdir(), 'stage-prose-test-'))
process.env.DSH_HOME = home

const data = join(home, 'plugin-data', 'dsh-stage-prose')
const SETTINGS_PATH = join(data, 'settings.json')
mkdirSync(data, { recursive: true })

try {
  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 1, enabled: true, everySteps: 3, debugLog: true }, null, 2))

  const sections = []
  const events = { session: [], preStep: [], disposed: [], index: [] }
  const loaderEntries = []
  let tools
  const fakeCtx = {
    get(name) { return name === 'loader' ? { entries: () => loaderEntries } : name === 'tools' ? tools : undefined },
    systemPrompt: {
      section(definition) { sections.push(definition); return () => {} },
      getSectionOrder(name) { return name === 'WEB_SURFACE' ? 10100 : undefined },
    },
    effect(run) { return run() },
    on(name, handler) {
      const bucket = name === 'session/event' ? events.session
        : name === 'agent/pre-step' ? events.preStep
          : name === 'session/disposed' ? events.disposed
            : name === 'webserver/index-inject' ? events.index : undefined
      if (bucket !== undefined) bucket.push(handler)
      return () => {}
    },
  }

  const module = await import(INDEX_URL)
  module.apply(fakeCtx)

  check('two prompt sections registered', sections.length === 2, sections.map(s => s.name).join(','))
  const main = sections.find(s => s.name === 'deployment:stage-report')
  const tail = sections.find(s => s.name === 'deployment:stage-report-tail')
  check('main section order', main?.order === 450, String(main?.order))
  check('main section text', typeof main?.text === 'function' && main.text().includes('过程说明'))
  check('tail section order follows WEB_SURFACE', tail?.order === 10150, String(tail?.order))
  check('tail section text', typeof tail?.text === 'function' && tail.text().includes('汇报提醒'))
  check('tail includes a boundary against repeating internal instructions', tail.text().endsWith(PROGRESS_BOUNDARIES.zh))

  check('session/event listener registered', events.session.length === 1)
  check('agent/pre-step listener registered', events.preStep.length === 1)
  const injections = []
  events.index[0](injections)
  check('legacy settings default to native completion folding', injections[0]?.value.retainProse === false)
  check('mount log written', existsSync(join(data, 'diagnostics.log'))
    && readFileSync(join(data, 'diagnostics.log'), 'utf8').includes('mount'))

  const session = { id: 'session-main', header: { origin: 'user', delegationDepth: 0 } }
  const emit = (event) => events.session[0](session, event)
  const silent = () => emit({ type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'thinking' }] } } })
  const narrated = (text = 'working on it') => emit({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })
  const userSays = (text) => emit({ type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind: 'user' } } })
  const preStep = async (turn = 1, step = 1) => events.preStep[0](
    { agent: { session }, turn, step },
    async () => ({ kind: 'enter', messages: [] }),
  )

  emit({ type: 'turn/start' })
  silent(); silent()
  let decision = await preStep(1, 3)
  check('two silent steps stay below threshold', decision.messages.length === 0)

  silent()
  decision = await preStep(1, 4)
  check('third silent step injects one reminder', decision.messages.length === 1)
  const reminder = decision.messages[0]
  check('reminder is user-role with plugin source', reminder.role === 'user' && reminder.source.kind === 'stage-prose-nudge')
  check('reminder carries text', reminder.content[0].type === 'text' && reminder.content[0].text.includes('过程提醒'))
  check('Chinese reminder includes the output boundary', reminder.content[0].text.endsWith(PROGRESS_BOUNDARIES.zh))
  check('reminder is not the user kind', reminder.source.kind !== 'user')
  check('counter resets after the reminder', (await preStep(1, 5)).messages.length === 0)

  narrated()
  check('narrated step resets the counter', (await preStep(1, 6)).messages.length === 0)
  silent(); silent()
  check('silence below threshold again', (await preStep(1, 8)).messages.length === 0)

  emit({ type: 'turn/start' })
  check('turn/start resets the counter', (await preStep(2, 1)).messages.length === 0)

  userSays('please fix the failing test')
  silent(); silent(); silent()
  decision = await preStep(2, 4)
  check('English session gets the English reminder',
    decision.messages.length === 1 && decision.messages[0].content[0].text.startsWith('(process reminder)'),
    decision.messages[0]?.content[0]?.text)
  check('English reminder includes the output boundary', decision.messages[0].content[0].text.endsWith(PROGRESS_BOUNDARIES.en))

  const child = { id: 'session-child', header: { origin: 'subagent', delegationDepth: 1 } }
  const childEvents = []
  childEvents.push(events.session[0])
  events.session[0](child, { type: 'turn/start' })
  events.session[0](child, { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', id: 'c1', name: 'read', arguments: {} }] } } })
  events.session[0](child, { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'x' }] } } })
  events.session[0](child, { type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: 'y' }] } } })
  const childDecision = await events.preStep[0](
    { agent: { session: child }, turn: 1, step: 4 },
    async () => ({ kind: 'enter', messages: [] }),
  )
  check('subagent sessions get no reminder', childDecision.messages.length === 0)

  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 1, enabled: false, everySteps: 3, debugLog: true }))
  silent(); silent(); silent()
  decision = await preStep(9, 5)
  check('enabled:false disables the nudge', decision.messages.length === 0)

  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 1, enabled: true, everySteps: 2, debugLog: true }))
  silent(); silent()
  decision = await preStep(10, 3)
  check('everySteps from settings.json applies', decision.messages.length === 1)

  const timeline = { disabled: false, options: { name: '@deepseek-ai/dsh-timeline' } }
  loaderEntries.push(timeline)
  silent(); silent()
  check('Timeline owns maintenance reminders while enabled', (await preStep(10, 5)).messages.length === 0)
  tools = { get: () => undefined }
  check('a session without Timeline planning tools keeps its own reminder', (await preStep(10, 5)).messages.length === 1)
  tools = undefined
  silent(); silent()
  timeline.disabled = true
  check('disabled Timeline leaves Stage Prose reminders active', (await preStep(10, 6)).messages.length === 1)
  timeline.disabled = false
  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 2, enabled: true, everySteps: 2, coordinateTimeline: false }))
  silent(); silent()
  check('Timeline coordination can be disabled explicitly', (await preStep(10, 8)).messages.length === 1)

  silent(); silent()
  const blocked = { kind: 'stop', reason: 'approval-required' }
  const stopped = await events.preStep[0]({ agent: { session }, turn: 10, step: 9 }, async () => blocked)
  check('other plugin stop decisions pass through unchanged', stopped === blocked)
  const contextMessage = { id: 'context-plugin-message', role: 'user', content: [{ type: 'text', text: 'Compacted context' }], source: { kind: 'context-test' } }
  const upstream = { kind: 'enter', messages: [contextMessage], marker: 'preserve upstream fields' }
  const combined = await events.preStep[0]({ agent: { session }, turn: 10, step: 10 }, async () => upstream)
  check('upstream context and decision fields survive reminder injection', combined.messages[0] === contextMessage && combined.marker === upstream.marker && combined.messages.length === 2)
  check('upstream message array is not mutated', upstream.messages.length === 1)
  const sideSession = { id: 'session-side-chat', header: { origin: 'user' } }
  events.session[0](sideSession, { type: 'turn/start' })
  const sideDecision = await events.preStep[0]({ agent: { session: sideSession }, turn: 1, step: 1 }, async () => ({ kind: 'enter', messages: [] }))
  check('a separate side conversation does not inherit the main silence counter', sideDecision.messages.length === 0)

  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 2, enabled: true, everySteps: 2, coordinateTimeline: false, tailReminder: 'Custom tail', reminderEn: 'Custom progress instruction' }))
  writeFileSync(join(data, 'guidance.md'), 'Custom guidance')
  check('custom guidance remains intact', main.text() === 'Custom guidance')
  check('custom English tail retains the English output boundary', tail.text() === `Custom tail\n\n${PROGRESS_BOUNDARIES.en}`)
  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 2, enabled: true, everySteps: 2, coordinateTimeline: false, tailReminder: '自定义尾部提醒', reminderEn: 'Custom progress instruction' }))
  check('custom Chinese tail retains the Chinese output boundary', tail.text() === `自定义尾部提醒\n\n${PROGRESS_BOUNDARIES.zh}`)
  silent(); silent()
  const customReminder = await preStep(11, 3)
  check('custom reminder retains the output boundary', customReminder.messages[0]?.content[0]?.text === `Custom progress instruction\n\n${PROGRESS_BOUNDARIES.en}`)

  emit({ type: 'user/message', data: { content: [{ type: 'text', text: '[attachment: notes.md]' }, { type: 'text', text: '请帮我核查发布状态' }], source: { kind: 'user' } } })
  silent(); silent()
  const zhMultiBlock = await preStep(12, 3)
  check('multi-block user message uses last text block for Chinese language detection', zhMultiBlock.messages[0]?.content[0]?.text.endsWith(PROGRESS_BOUNDARIES.zh))

  emit({ type: 'user/message', data: { content: [{ type: 'text', text: '附件上下文' }, { type: 'text', text: 'Please check the release status' }], source: { kind: 'user' } } })
  silent(); silent()
  const enMultiBlock = await preStep(13, 3)
  check('multi-block user message uses last text block for English language detection', enMultiBlock.messages[0]?.content[0]?.text.endsWith(PROGRESS_BOUNDARIES.en))

  const log = readFileSync(join(data, 'diagnostics.log'), 'utf8')
  check('nudge logged', log.includes('nudge session=session-'))
  check('no unexpected files in home', readdirSync(home).every(name => name === 'plugin-data'), readdirSync(home).join(','))

  check('JSON.stringify(decision) is lossless',
    JSON.stringify(JSON.parse(JSON.stringify(decision))) === JSON.stringify(decision))
} finally {
  rmSync(home, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exitCode = failures === 0 ? 0 : 1
