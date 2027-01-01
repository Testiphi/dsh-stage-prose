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
import { PROGRESS_BOUNDARIES } from '../core/progress.js'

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
  check('long tasks open with a goal before tools', main.text().includes('长任务动手前，先说目标和第一步。'))
  check('stock guidance groups concrete progress without repeating plans', main.text().includes('不必等提醒') && main.text().includes('一两句话说清具体做了什么、结果怎样') && main.text().includes('同类发现一起讲，不重复计划和名单') && main.text().includes('先报发现再续查') && main.text().includes('收尾查漏'))
  check('parent verification waits for its own result', main.text().includes('子任务自测注明来源，亲自复验须等该项结果再报。'))
  check('tail section order follows WEB_SURFACE', tail?.order === 10150, String(tail?.order))
  check('tail section keeps task and progress together', typeof tail?.text === 'function' &&
    tail.text().startsWith('长任务先讲目标和第一步。新发现主动报，同条用所需工具。旧提醒失效。完成就答复。'))
  check('tail includes a boundary against repeating internal instructions', tail.text().endsWith(PROGRESS_BOUNDARIES.zh))

  check('session/event listener registered', events.session.length === 1)
  check('agent/pre-step listener registered', events.preStep.length === 1)
  const injections = []
  events.index[0](injections)
  check('legacy settings default to native completion folding', injections[0]?.value.retainProse === false)
  check('legacy settings use compact ACP notices', injections[0]?.value.compactAcp === true)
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
  check('stock Chinese reminder relies on the registered boundary', !reminder.content[0].text.includes(PROGRESS_BOUNDARIES.zh))
  check('reminder is not the user kind', reminder.source.kind !== 'user')
  check('no repeat without another response', (await preStep(1, 5)).messages.length === 0)

  narrated()
  check('narrated step resets the counter', (await preStep(1, 6)).messages.length === 0)
  silent(); silent()
  check('silence below threshold again', (await preStep(1, 8)).messages.length === 0)

  // A compression notice can arrive as assistant text immediately before or
  // after a reminder. It must neither start cooldown nor consume the quiet hint.
  emit({ type: 'turn/start' })
  const receipt = '\n📦 [ACP] Compressed m00001–m00017 → 1 block(s), ~802 tokens saved.] folded at 2026-12-17 09:17:00\n'
  const folded = (prose = '') => emit({ type: 'assistant/message', data: { message: { content: [
    { type: 'text', text: receipt + prose }, { type: 'tool-call', name: 'read' },
  ] } } })
  silent(); silent(); folded()
  check('a fold at threshold leaves the reminder due', (await preStep(1, 4)).messages.length === 1)
  folded()
  check('a receipt alone does not request a quiet continuation', (await preStep(1, 5)).messages.length === 0)
  silent(); silent()
  check('an unanswered reminder still escalates after a fold', (await preStep(1, 7)).messages.length === 1)
  folded('发现了重复键。')
  check('real prose beside a receipt still counts', (await preStep(1, 8)).messages[0]?.content[0]?.text.includes('本次提醒已结束'))

  emit({ type: 'turn/start' })
  check('turn/start resets the counter', (await preStep(2, 1)).messages.length === 0)

  userSays('please fix the failing test')
  silent(); silent(); silent()
  decision = await preStep(2, 4)
  check('English session gets the English reminder',
    decision.messages.length === 1 && decision.messages[0].content[0].text.startsWith('(process reminder)'),
    decision.messages[0]?.content[0]?.text)
  check('the first stock English reminder carries its English boundary', decision.messages[0].content[0].text.endsWith(PROGRESS_BOUNDARIES.en))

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
  emit({ type: 'turn/start' })
  silent(); silent()
  decision = await preStep(10, 3)
  check('everySteps from settings.json applies', decision.messages.length === 1)

  const timeline = { disabled: false, options: { name: '@deepseek-ai/dsh-timeline' } }
  loaderEntries.push(timeline)
  silent(); silent()
  check('Timeline owns maintenance reminders while enabled', (await preStep(10, 5)).messages.length === 0)
  tools = { get: () => undefined }
  check('a session without Timeline planning tools keeps its own reminder', (await preStep(10, 5)).messages.length === 1)
  emit({ type: 'turn/start' })
  tools = { get: name => name === 'run_code' ? { name } : undefined }
  const sdk = { name: 'tools:sdk', text: 'interface ToolArgsMap {\n  timeline_tree: { title: string };\n}' }
  session.readonlyView = () => ({ getState: key => key === 'systemSections' ? { value: { sections: [sdk] } } : undefined })
  silent(); silent()
  check('Timeline in the PTC SDK owns maintenance reminders', (await preStep(10, 7)).messages.length === 0)
  sdk.text = 'interface ToolArgsMap {\n  /** Use timeline_tree if installed. */\n  read: {};\n}'
  check('PTC without a Timeline binding keeps its pending reminder', (await preStep(10, 7)).messages.length === 1)
  tools = { get: () => { throw new Error('Registry unloaded') } }
  silent(); silent()
  check('a disappearing registry cannot break the host step', (await preStep(10, 9)).messages.length === 1)
  delete session.readonlyView
  tools = undefined
  silent(); silent()
  timeline.disabled = true
  check('disabled Timeline leaves Stage Prose reminders active', (await preStep(10, 6)).messages.length === 1)
  timeline.disabled = false
  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 2, enabled: true, everySteps: 2, coordinateTimeline: false }))
  silent(); silent()
  check('Timeline coordination can be disabled explicitly', (await preStep(10, 8)).messages.length === 1)

  emit({ type: 'turn/start' })
  silent(); silent()
  const finalOnly = { kind: 'enter', messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '只给最终结果' }] }] }
  const quiet = await events.preStep[0]({ agent: { session }, turn: 10, step: 9 }, async () => finalOnly)
  check('pending human opt-out wins before same-step reminder injection', quiet === finalOnly)
  const blocked = { kind: 'stop', reason: 'approval-required' }
  const stopped = await events.preStep[0]({ agent: { session }, turn: 10, step: 9 }, async () => blocked)
  check('other plugin stop decisions pass through unchanged', stopped === blocked)
  const contextMessage = { id: 'context-plugin-message', role: 'user', content: [{ type: 'text', text: 'Compacted context' }], source: { kind: 'context-test' } }
  const upstream = { kind: 'enter', messages: [contextMessage], marker: 'preserve upstream fields' }
  const combined = await events.preStep[0]({ agent: { session }, turn: 10, step: 10 }, async () => upstream)
  check('upstream context and decision fields survive reminder injection', combined.messages[0] === contextMessage && combined.marker === upstream.marker && combined.messages.length === 2)
  check('upstream message array is not mutated', upstream.messages.length === 1)
  emit({ type: 'turn/start' })
  silent(); silent()
  const blocks = { source: { kind: 'user' }, content: [
    { type: 'text', text: '只输出合法 JSON。' }, { type: 'text', text: '查一下每个模块的状态。' },
  ] }
  const followup = { source: { kind: 'user' }, content: [{ type: 'text', text: '包含全部子目录。' }] }
  const pending = { kind: 'enter', messages: [blocks, followup] }
  check('format constraint in an earlier text block suppresses the same step',
    await events.preStep[0]({ agent: { session }, turn: 11, step: 3 }, async () => pending) === pending)
  emit({ type: 'user/message', data: blocks })
  emit({ type: 'user/message', data: followup })
  check('the committed format constraint persists through tool calls', (await preStep(11, 4)).messages.length === 0)
  emit({ type: 'turn/start' })
  silent(); silent()
  check('the next turn starts without the format constraint', (await preStep(12, 3)).messages.length === 1)
  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 2, enabled: true, everySteps: 6, coordinateTimeline: false }))
  emit({ type: 'turn/start' })
  silent(); silent()
  const dispatch = isError => emit({ type: 'tool/ptc-dispatch', data: { isError } })
  for (let i = 0; i < 5; i++) dispatch(false)
  dispatch(true); dispatch(undefined)
  emit({ type: 'tool/ptc-dispatch-start', data: { isError: false } })
  check('failed, unconfirmed and starting PTC calls do not advance progress', (await preStep(13, 3)).messages.length === 0)
  dispatch(false)
  check('the host forwards successful PTC results', (await preStep(13, 3)).messages.length === 1)
  check('an accepted PTC nudge is not repeated', (await preStep(13, 3)).messages.length === 0)
  emit({ type: 'turn/start' })
  userSays('检查当前实现')
  const toolReply = name => emit({ type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name }] } } })
  const readFile = file_path => emit({
    type: 'tool/ptc-dispatch',
    data: { name: 'read', arguments: { file_path }, isError: false, content: [{ type: 'text', text: 'PRIVATE_RESULT' }] },
  })
  toolReply('run_code')
  toolReply('run_code')
  for (let i = 0; i < 6; i++) readFile('PRIVATE_FILENAME.MD')
  check('a PTC batch of docs allows one more step', (await preStep(14, 3)).messages.length === 0)
  toolReply('run_code')
  readFile('PRIVATE_FILENAME.js')
  const readNudge = (await preStep(14, 4)).messages[0]?.content[0]?.text
  check('PTC uses the inspection reminder without retaining file or result text', readNudge?.includes('先说在查什么') && readNudge.includes('读到了什么条件') && !readNudge.includes('PRIVATE_'))
  emit({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '发现了重复写入。' }, { type: 'tool-call', name: 'edit' }] } } })
  check('a report with tools ends the current reminder', (await preStep(14, 5)).messages[0]?.content[0]?.text.includes('本次提醒已结束'))
  emit({ type: 'turn/start' })
  for (let i = 0; i < 6; i++) toolReply('read')
  check('native reads use the same inspection reminder', (await preStep(15, 7)).messages[0]?.content[0]?.text === readNudge)
  emit({ type: 'turn/start' })
  toolReply('run_code')
  emit({ type: 'tool/ptc-dispatch', data: { name: 'check', isError: false, content: [{ type: 'text', text: 'PRIVATE_RESULT' }] } })
  toolReply('run_code')
  for (let i = 0; i < 5; i++) readFile('PRIVATE_FILENAME.js')
  const mixed = (await preStep(16, 3)).messages[0]?.content[0]?.text
  check('PTC reads after earlier work keep the result cue without copying data', mixed?.includes('解决什么问题') && mixed.includes('查到哪一步') && !mixed.includes('PRIVATE_'))
  // A completed PTC dispatch says nothing about the underlying assertions.
  // Keep both the aggregate and its (possibly partial) details out of the cue.
  const guidance = main.text()
  const ending = tail.text()
  for (const failed of [0, 9]) {
    emit({ type: 'turn/start' })
    const fail = Array.from({ length: Math.min(failed, 6) }, (_, i) => ({ id: 'PRIVATE_CASE_' + i }))
    const content = [{ type: 'text', text: JSON.stringify({ count: 9, failed, fail }) }]
    for (let i = 0; i < 2; i++) {
      toolReply('run_code')
      for (let j = 0; j < 3; j++) {
        emit({ type: 'tool/ptc-dispatch', data: { name: 'run_tests', isError: false, content } })
      }
      emit({ type: 'tool/result', data: { message: { isError: false, content } } })
    }
    const batch = (await preStep(17, 3)).messages
    check(`stock PTC reminder is independent of test results (failed=${failed})`,
      batch.length === 1 && batch[0].source.kind === 'stage-prose-nudge' &&
      batch[0].content.length === 1 && batch[0].content[0].text === mixed &&
      main.text() === guidance && tail.text() === ending)
    for (const [name, expected] of [['read', readNudge], ['load_card', mixed]]) {
      emit({ type: 'turn/start' })
      for (let i = 0; i < 6; i++) {
        toolReply(name)
        emit({ type: 'tool/call', data: { name } })
        emit({ type: 'tool/result', data: { message: { isError: false, content } } })
      }
      const native = (await preStep(18, 7)).messages
      check(`stock native cue depends on tool type, not result (${name}, failed=${failed})`,
        native.length === 1 && native[0].source.kind === 'stage-prose-nudge' &&
        native[0].content.length === 1 && native[0].content[0].text === expected &&
        main.text() === guidance && tail.text() === ending)
    }
  }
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
  emit({ type: 'turn/start' })
  userSays('Please check the release status')
  silent(); silent()
  const customReminder = await preStep(11, 3)
  check('custom reminder retains the output boundary', customReminder.messages[0]?.content[0]?.text === `Custom progress instruction\n\n${PROGRESS_BOUNDARIES.en}`)

  emit({ type: 'user/message', data: { content: [{ type: 'text', text: '[attachment: notes.md]' }, { type: 'text', text: '请帮我核查发布状态' }], source: { kind: 'user' } } })
  silent(); silent()
  const zhMultiBlock = await preStep(12, 3)
  check('multi-block user message uses last text block for Chinese language detection', zhMultiBlock.messages[0]?.content[0]?.text.startsWith('（过程提醒）'))

  emit({ type: 'user/message', data: { content: [{ type: 'text', text: '附件上下文' }, { type: 'text', text: 'Please check the release status' }], source: { kind: 'user' } } })
  silent(); silent()
  const enMultiBlock = await preStep(13, 3)
  check('multi-block user message uses last text block for English language detection', enMultiBlock.messages[0]?.content[0]?.text.endsWith(PROGRESS_BOUNDARIES.en))

  // An exhausted turn should not read the host registry on every later step.
  let lookups = 0
  fakeCtx.get = () => { lookups++; return undefined }
  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 2, debugLog: true, everySteps: 1, cooldownSeconds: 0 }))
  emit({ type: 'turn/start' })
  userSays('检查配置。')
  let sent = 0
  for (let step = 1; step <= 8; step++) {
    silent()
    sent += (await preStep(20, step + 1)).messages.length
    narrated()
  }
  check('eight reminders use the shared budget even across progress updates', sent === 8)
  const lookupsAtCap = lookups
  for (let step = 10; step <= 100; step++) {
    silent()
    sent += (await preStep(20, step)).messages.length
  }
  check('exhausted turns skip further reminders and host lookups', sent === 8 && lookupsAtCap > 0 && lookups === lookupsAtCap)
  writeFileSync(SETTINGS_PATH, JSON.stringify({ schemaVersion: 2, everySteps: 2 }))
  emit({ type: 'turn/start' })
  silent()
  const first = await preStep(21, 2)
  silent()
  const second = await preStep(21, 3)
  check('the next turn uses the current settings', !first.messages.length && second.messages.length === 1)

  const log = readFileSync(join(data, 'diagnostics.log'), 'utf8')
  check('the eighth reminder marks the switch to time-only updates', (log.match(/ turn=20 .*budget=time-only/g) ?? []).length === 1)
  check('nudge logged', log.includes('nudge session=main'))
  check('no paths or results in the log', !log.includes('PRIVATE_'))
  check('no unexpected files in home', readdirSync(home).every(name => name === 'plugin-data'), readdirSync(home).join(','))

  check('JSON.stringify(decision) is lossless',
    JSON.stringify(JSON.parse(JSON.stringify(decision))) === JSON.stringify(decision))
} finally {
  rmSync(home, { recursive: true, force: true })
}

console.log(failures === 0 ? '\nall checks passed' : `\n${failures} check(s) failed`)
process.exitCode = failures === 0 ? 0 : 1
