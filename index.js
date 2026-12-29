import { appendFileSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openConfig } from './core/config.js'
import { installSettingsApi } from './core/settings-api.js'
import { createProgressMiddleware, PROGRESS_BOUNDARIES, detectLanguage } from './core/progress.js'
import { firstVisibleAt, hasReportedText, isSubagent, reminderMessage, messageRequestsSilence, sessionKey, userText } from './core/narration.js'

/** Cordis plugin name. */
export const name = 'stage-prose'

/** The prompt registry this row contributes to. */
export const inject = ['systemPrompt']

/** Section placements: after the deployment persona, before plan policy. */
const MAIN_SECTION_ORDER = 450
/** Tail reminder placement: after WEB_SURFACE (10100) and before the persona suffix (10200). */
const TAIL_SECTION_ORDER = 10150
const TAIL_OFFSET_FROM_WEB_SURFACE = 50

const LOG_MAX_BYTES = 64 * 1024

function timelineLoaded(ctx) {
  return [...(ctx.get?.('loader')?.entries() ?? [])].some(entry =>
    !entry.disabled && ['@deepseek-ai/dsh-timeline', '@magolor/dsh-timeline'].includes(entry.options?.name?.replace(/^cordis:/u, ''))
  )
}

function timelineAvailable(ctx, agent) {
  if (!timelineLoaded(ctx)) return false
  try {
    const tools = ctx.get?.('tools')
    if (!tools || tools.get('timeline_tree', agent) !== undefined) return true
    if (!tools.get('run_code', agent)) return false
    // The PTC root exposes only run_code. Check the host's last committed
    // binding declarations for this session, never user or tool-result text.
    const state = agent?.session?.readonlyView?.().getState?.('systemSections')?.value
    const sdk = state?.sections?.find(section => section.name === 'tools:sdk')
    return !state?.needsRebuild && /^  timeline_tree:/mu.test(sdk?.text ?? '')
  } catch {
    return false
  }
}

/** Append one diagnostic line, rotating the file when it outgrows its bound. */
function createLogger(dir) {
  return (line) => {
    try {
      const path = join(dir, 'diagnostics.log')
      const stamp = new Date().toISOString()
      try {
        if (statSync(path).size > LOG_MAX_BYTES) writeFileSync(path, '')
      } catch {
        // Absent file: nothing to rotate.
      }
      appendFileSync(path, `[${stamp}] ${line}\n`)
    } catch {
      // Logging must never break the host plugin.
    }
  }
}

/** Resolve the tail placement against the running host, tolerating order-name drift. */
function tailOrder(systemPrompt) {
  try {
    const base = systemPrompt.getSectionOrder('WEB_SURFACE')
    if (Number.isFinite(base)) return base + TAIL_OFFSET_FROM_WEB_SURFACE
  } catch {
    // Older or future hosts may not name this placement.
  }
  return TAIL_SECTION_ORDER
}

/**
 * Register the narration contract, the tail reminder, and the silent-step nudge.
 * @param ctx - host context carrying the prompt registry and the agent events.
 */
export function apply(ctx) {
  const config = openConfig()
  const { dir, settingsPath, readSettings, readGuidance } = config
  const settings = readSettings()
  const log = createLogger(dir)
  installSettingsApi(ctx, config, () => ({ timelineLoaded: timelineLoaded(ctx) }))

  ctx.effect(() => ctx.on('webserver/index-inject', (table) => {
    const { retainProse, compactAcp } = readSettings()
    table.push({ kind: 'global', name: '__DSH_STAGE_PROSE__', value: { retainProse, compactAcp } })
  }), 'stage-prose.client-settings')

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'deployment:stage-report',
    order: MAIN_SECTION_ORDER,
    text: readGuidance,
  }), 'stage-prose.section()')

  ctx.effect(() => ctx.systemPrompt.section({
    name: 'deployment:stage-report-tail',
    order: tailOrder(ctx.systemPrompt),
    text: () => {
      const tail = readSettings().tailReminder
      return `${tail}\n\n${PROGRESS_BOUNDARIES[detectLanguage(tail)] ?? PROGRESS_BOUNDARIES.zh}`
    },
  }), 'stage-prose.tail()')

  const stock = config.defaultGuidance.trim().replaceAll('\r\n', '\n')
  const progress = createProgressMiddleware({}, {
    tiered: true,
    stockGuidance: () => readGuidance().trim().replaceAll('\r\n', '\n') === stock,
  })
  const quietTurns = new Set()

  ctx.effect(() => ctx.on('session/event', (session, event) => {
    const id = sessionKey(session)
    if (event?.type === 'turn/start') {
      quietTurns.delete(id)
      progress.startTurn(id, event.data?.turn)
    } else if (event?.type === 'user/message' && event.data?.source?.kind === 'user') {
      const text = userText(event.data)
      if (messageRequestsSilence(event.data)) quietTurns.add(id)
      progress.userMessage(id, text)
    }
    // A real report may start cooldown while normal slots are empty.
    // Keep observing commits so a later checkpoint can retire old reminders.
    if (!event || quietTurns.has(id)) return
    progress.observeBudget(id, event, session)
    if (event.type === 'assistant/message') {
      const message = event.data?.message
      const tools = Array.isArray(message?.content)
        ? message.content.filter(block => block?.type === 'tool-call').map(block => block.name)
        : []
      const hasVisibleText = hasReportedText(message)
      const visibleAt = hasVisibleText && tools.length ? firstVisibleAt(event.data.stream) : undefined
      progress.endStep(id, { hasVisibleText, tools, visibleAt, interrupted: event.data?.interrupted })
    } else if (event.type === 'tool/call') {
      progress.toolCall(id, event.data?.name)
    } else if (event.type === 'tool/ptc-dispatch' && event.data?.isError === false) {
      const { name, arguments: args } = event.data
      // Only classify the latest batch. These hints never become prompt data.
      const path = args?.file_path ?? args?.path
      const discovery = name === 'glob' || name === 'ls' || name === 'list' ||
        (name === 'read' && typeof path === 'string' && /\.(?:mdx?|txt|rst|json|ya?ml)$/iu.test(path))
      progress.ptcResult(id, { name, discovery })
    }
  }), 'stage-prose.session-events')

  ctx.effect(() => ctx.on('session/disposed', (session) => {
    quietTurns.delete(sessionKey(session))
    progress.dispose(sessionKey(session))
  }), 'stage-prose.session-gc')

  ctx.effect(() => ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter' || !Array.isArray(decision.messages)) return decision
    const agent = payload?.agent
    const session = agent?.session
    const id = sessionKey(session)
    // Skip disk and registry lookups while waiting for time or a checkpoint.
    if (quietTurns.has(id) || progress.skipStep(id) || isSubagent(session)) return decision
    // Leave new human instructions last, including steering during a burst.
    // The host commits them after this hook and records any turn-wide opt-out.
    if (decision.messages.some(message => message?.source?.kind === 'user')) return decision
    const current = readSettings()
    const reminder = progress.beforeStep(id, current,
      () => !current.coordinateTimeline || !timelineAvailable(ctx, agent), decision.messages)
    if (!reminder) return decision
    const message = reminderMessage(reminder.instruction)
    progress.bindReminder(id, message.id)
    if (current.debugLog) log(`nudge session=${id.replace(/^session-/, '').slice(0, 8)} turn=${payload.turn} step=${payload.step} everySteps=${current.everySteps} lang=${reminder.language} level=${reminder.level} trigger=${reminder.trigger} silent=${reminder.silent} ${progress.budgetDiagnostics(id)}`)
    return { ...decision, messages: [...decision.messages, message] }
  }, { prepend: true }), 'stage-prose.nudge')

  if (settings.debugLog) log(`mount main=${MAIN_SECTION_ORDER} tail=${tailOrder(ctx.systemPrompt)} everySteps=${settings.everySteps} guidanceChars=${readGuidance().length} settings=${settingsPath}`)
}
