/** Native plugin-page editor backed by the host's existing configuration files. */
export function installSettingsPage(ctx, React, Switch, applyDisplay, css) {
  const h = React.createElement
  const { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } = React
  const words = {
    zh: {
      summary: '调整进度提醒、正文保留和提示词。', common: '提醒频率', display: '显示与协同', reset: '恢复默认频率', steps: '步', seconds: '秒', advanced: '高级设置',
      enabled: '静默提醒', enabledHint: '连续多步没有正文时提醒模型汇报。关闭后仍保留主提示词。',
      everySteps: '连续静默步数', cooldownSeconds: '汇报后冷却', fallbackSeconds: '时间兜底',
      preview: (n, f, c) => '连续静默 ' + [n, 2*n, 3*n].join('、') + ' 步后逐级提醒。' + (n >= 3 && n <= 6 ? 'PTC 批量操作可提前触发内置提醒。首条无回应时可提前再提醒一次，长批次结束后，PTC 和原生工具都可在冷却期外提前提醒。' : '') + '满 ' + f + ' 秒可在下一步提前提醒。' + (c ? '汇报后暂停提醒 ' + c + ' 秒。' : '汇报后不冷却。'),
      retainProse: '完成后保留阶段正文', retainProseHint: '关闭时沿用 DSH 设置',
      compactAcp: '精简 ACP 压缩通知', compactAcpHint: '隐藏过程中的压缩成功通知。重叠区间可展开查看，其他警告和错误照常显示。',
      coordinateTimeline: '与 Timeline 协同', coordinateTimelineHint: '在支持 Timeline 的会话中交由它提醒，避免重复。',
      debugLog: '调试日志', debugLogHint: '在插件数据目录记录挂载和提醒事件。',
      tailReminder: '尾部进度指导', reminderZh: '中文静默提醒', reminderEn: '英文静默提醒',
      customHint: '自定义文案用于所有级别。留空并保存可恢复分级文案。', textHint: '留空并保存可恢复默认文案。', guidance: '主提示词 guidance.md',
      guidanceHint: '单独保存指导文本。空文本使用内置指导，手动文件编辑仍然有效。',
      save: '保存设置', saveGuidance: '保存主提示词', reload: '重新读取', loading: '正在读取配置…',
      saved: '设置已保存，后续步骤生效。显示设置已应用到当前页面。',
      guidanceSaved: '主提示词已保存，后续请求生效。', external: '文件已有其他修改。请重新读取后再保存，当前草稿已保留。',
      invalid: '请输入范围内的整数。', failed: '操作失败，请检查文件权限和连接后重试。',
      invalidFile: '配置文件无法解析，请修复 settings.json 后重新读取。',
      unsupported: '配置文件版本较新，当前插件无法编辑。', discard: '放弃未保存的修改并重新读取文件？',
      dirty: '有未保存的修改', native: '原生折叠设置', final: '仅最终回答', all: '全部回复',
      completion: '完成时收起', nextInput: '下次有新消息时收起', unknown: '等待原生设置',
      standalone: '当前使用阶段输出自身的静默提醒。', timeline: 'Timeline 已加载，支持的会话使用协同提醒。',
      off: '静默提醒已关闭。',
    },
    en: {
      summary: 'Configure progress reminders, retained prose, and prompts.', common: 'Reminder timing', display: 'Display and coordination', reset: 'Reset timing', steps: 'steps', seconds: 'sec', advanced: 'Advanced settings',
      enabled: 'Silent-step reminders', enabledHint: 'Ask for progress after consecutive silent steps. Fixed narration guidance stays active.',
      everySteps: 'Consecutive silent steps', cooldownSeconds: 'After an update', fallbackSeconds: 'Time fallback',
      preview: (n, f, c) => 'Escalate after ' + [n, 2*n, 3*n].join(', ') + ' silent steps. ' + (n >= 3 && n <= 6 ? 'PTC batches can advance a built-in reminder and one retry. PTC or native batches can also advance an update after cooldown. ' : '') + 'After ' + f + 's the next step can trigger an earlier reminder. Pause for ' + c + 's after an update.',
      retainProse: 'Keep stage text after completion', retainProseHint: 'When off, follow DSH settings',
      compactAcp: 'Compact ACP compression notices', compactAcpHint: 'Hide routine successes during a task. Expand overlapping ranges for details. Other warnings and errors stay visible.',
      coordinateTimeline: 'Coordinate with Timeline', coordinateTimelineHint: 'Let Timeline own maintenance reminders in supported sessions.',
      debugLog: 'Diagnostic log', debugLogHint: 'Record mount and reminder events in the plugin data directory.',
      tailReminder: 'Tail guidance', reminderZh: 'Chinese silent-step reminder', reminderEn: 'English silent-step reminder',
      customHint: 'Custom text applies to every level. Save an empty field to restore escalation.', textHint: 'Saving an empty field restores its built-in wording.', guidance: 'Main prompt guidance.md',
      guidanceHint: 'Save guidance separately. Empty text uses built-in guidance. Manual file edits remain supported.',
      save: 'Save settings', saveGuidance: 'Save main prompt', reload: 'Reload files', loading: 'Reading configuration…',
      saved: 'Settings saved for subsequent steps. Display settings applied to this page.',
      guidanceSaved: 'Main prompt saved for subsequent requests.', external: 'The file changed elsewhere. Reload before saving. Your draft has been retained.',
      invalid: 'Enter whole numbers within the indicated ranges.', failed: 'The operation failed. Check file permissions and the connection, then retry.',
      invalidFile: 'Fix the invalid settings.json file, then reload.', unsupported: 'The configuration version is newer than this editor supports.',
      discard: 'Discard unsaved edits and reload the files?', dirty: 'Unsaved changes', native: 'Native folding',
      final: 'Final answer only', all: 'All replies', completion: 'Fold on completion', nextInput: 'Fold on next input', unknown: 'Waiting for native settings',
      standalone: 'Stage Prose is using its own silent-step reminders.', timeline: 'Timeline is loaded. Supported sessions use coordinated reminders.', off: 'Silent-step reminders are off.',
    },
  }
  const numericLimits = { everySteps: [1, 50], cooldownSeconds: [0, 600], fallbackSeconds: [10, 900] }
  function validNumber(key, value) {
    const [min, max] = numericLimits[key]
    return Number.isInteger(value) && value >= min && value <= max
  }
  const nativeForm = ctx.configForms?.get?.('ui-chat')
  const emptyNative = { value: null }
  const subscribeLocale = listener => ctx.locale.subscribe(listener)
  const readLocale = () => ctx.locale.getSnapshot()
  const subscribeNative = listener => nativeForm ? nativeForm.subscribe(listener) : () => {}
  const readNative = () => nativeForm ? nativeForm.getSnapshot() : emptyNative

  // DSH can replace the whole client module while a form is open. The
  // connection survives that reload. Never share drafts across connections,
  // settings slots or windows, and never write a draft to browser storage.
  const handoffs = globalThis[Symbol.for('dsh-stage-prose.settings.v1')] ??= new WeakMap()
  const connection = ctx.connection
  const recent = handoffs.get(connection) ?? new Map()
  function Editor({ place = 'settings.section' }) {
    const locale = useSyncExternalStore(subscribeLocale, readLocale)
    const t = words[locale.active.startsWith('zh') ? 'zh' : 'en']
    const native = useSyncExternalStore(subscribeNative, readNative).value
    const previous = recent.get(place)
    const [settings, setSettings] = useState(previous?.settings ?? null)
    const [draft, setDraft] = useState(previous?.draft ?? null)
    const [guidance, setGuidance] = useState(previous?.guidance ?? null)
    const [guidanceDraft, setGuidanceDraft] = useState(previous?.guidanceDraft ?? '')
    const [status, setStatus] = useState(previous?.status ?? {})
    const [advanced, setAdvanced] = useState(previous?.advanced ?? false)
    const [pending, setPending] = useState(previous?.pending ?? null)
    const busy = pending !== null
    const [message, setMessage] = useState(previous?.message ?? '')
    const [error, setError] = useState(previous?.error ?? '')
    const alive = useRef(false)
    const abort = useRef(null)
    const reading = useRef(false)
    const settingsDirty = settings !== null && JSON.stringify(draft) !== JSON.stringify(settings.value)
    const guidanceDirty = guidance !== null && guidanceDraft !== guidance.text
    const editing = useRef(false)
    editing.current = busy || settingsDirty || guidanceDirty

    const snapshot = useRef({}).current
    useLayoutEffect(() => {
      Object.assign(snapshot, { settings, draft, guidance, guidanceDraft, status, advanced, message, error, pending })
    })
    useLayoutEffect(() => {
      handoffs.set(connection, recent)
      clearTimeout(recent.get(place)?.expiry)
      recent.set(place, snapshot)
      return () => {
        snapshot.expiry = setTimeout(() => {
          if (recent.get(place) === snapshot) recent.delete(place)
        }, 3000)
      }
    }, [place, snapshot])

    function reportError(problem) {
      const labels = { CONFLICT: t.external, INVALID_INPUT: t.invalid, INVALID_FILE: t.invalidFile, UNSUPPORTED_VERSION: t.unsupported }
      setError(labels[problem.code] ?? t.failed)
    }
    async function request(endpoint, payload, signal) {
      const result = await connection.rpc.call('/api', 'dsh-stage-prose/' + endpoint, payload, signal)
      if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code })
      return result.value
    }
    function accept(next) {
      setSettings({ value: next.settings, revision: next.settingsRevision })
      setDraft(next.settings)
      setGuidance({ text: next.guidance, revision: next.guidanceRevision })
      setGuidanceDraft(next.guidance)
      setStatus(next.status)
      applyDisplay(next.settings)
    }
    async function reload(force = false) {
      if (reading.current) return
      reading.current = true
      try {
        const next = await request('read', {}, abort.current.signal)
        if (alive.current && (force || !editing.current)) { accept(next); setError('') }
      } catch (problem) {
        if (alive.current) reportError(problem)
      } finally { reading.current = false }
    }
    useEffect(() => {
      alive.current = true
      abort.current = new AbortController()
      if (!editing.current) reload()
      else if (settings) applyDisplay(settings.value)
      const timer = setInterval(() => { if (!editing.current && !document.hidden) reload() }, 5000)
      const focus = () => { if (!editing.current) reload() }
      window.addEventListener('focus', focus)
      return () => { alive.current = false; abort.current.abort(); clearInterval(timer); window.removeEventListener('focus', focus) }
    }, [])

    function edit(key, value) {
      setDraft(previous => ({ ...previous, [key]: value }))
      setMessage('')
    }
    // Hand over the result of an explicit save, never resubmit it on mount.
    function save(endpoint, payload) {
      setError(''); setMessage('')
      setPending(request(endpoint, payload).then(next => ({ endpoint, next }), problem => ({ problem })))
    }
    useEffect(() => {
      if (!pending) return
      let active = true
      pending.then(({ endpoint, next, problem }) => {
        if (!active) return
        setPending(null)
        if (problem) reportError(problem)
        else if (endpoint === 'save-settings') {
          setSettings({ value: next.settings, revision: next.settingsRevision }); setDraft(next.settings); setStatus(next.status)
          applyDisplay(next.settings); setMessage(t.saved)
        } else {
          setGuidance({ text: next.guidance, revision: next.guidanceRevision }); setGuidanceDraft(next.guidance); setMessage(t.guidanceSaved)
        }
      })
      return () => { active = false }
    }, [pending])
    function saveSettings(event) {
      event.preventDefault()
      if (!validTiming) { setError(t.invalid); return }
      const patch = Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== settings.value[key]))
      save('save-settings', { revision: settings.revision, patch })
    }
    function saveGuidance() {
      save('save-guidance', { revision: guidance.revision, text: guidanceDraft })
    }
    function toggle(key) {
      return h('label', { className: 'dsh-sp-row', key },
        h('span', null, h('span', { className: 'dsh-sp-label' }, t[key]), h('small', null, key === 'retainProse' ? t[key + 'Hint'] + ' · ' + nativeLabel : t[key + 'Hint'])),
        Switch
          ? h(Switch, { checked: draft[key], label: t[key], disabled: busy, onChange: value => edit(key, value) })
          : h('input', { type: 'checkbox', role: 'switch', checked: draft[key], onChange: event => edit(key, event.target.checked), 'aria-label': t[key] }))
    }
    function prompt(key) {
      return h('label', { className: 'dsh-sp-prompt', key }, h('span', { className: 'dsh-sp-label' }, t[key]),
        h('textarea', { value: draft[key], rows: 3, onChange: event => edit(key, event.target.value), 'aria-label': t[key] }), h('small', null, key === 'tailReminder' ? t.textHint : t.customHint))
    }
    function number(key) {
      const [min, max] = numericLimits[key]
      return h('label', { className: 'dsh-sp-number', key },
        h('span', null, t[key]),
        h('span', { className: 'dsh-sp-input' },
          h('input', { type: 'number', min, max, step: 1, required: true, value: draft[key], 'aria-label': t[key],
            onChange: event => edit(key, event.target.value === '' ? '' : Number(event.target.value)) }),
          h('span', null, key === 'everySteps' ? t.steps : t.seconds)),
        h('small', null, min + '–' + max))
    }
    function resetTiming() {
      setDraft(previous => ({ ...previous, everySteps: 6, fallbackSeconds: 90, cooldownSeconds: 60 }))
      setMessage('')
    }
    const validTiming = draft && Object.keys(numericLimits).every(key => validNumber(key, draft[key]))
    const nativeLabel = native ? `${native.foldedReplies === 'final' ? t.final : t.all} · ${native.collapseTiming === 'next-input' ? t.nextInput : t.completion}` : t.unknown
    const stateLabel = settings?.value.enabled === false ? t.off : status.timelineLoaded && settings?.value.coordinateTimeline ? t.timeline : t.standalone
    return h('div', { className: 'dsh-stage-prose-settings' },
      h('div', { className: 'dsh-sp-toolbar' }, h('span', null, settingsDirty || guidanceDirty ? t.dirty : stateLabel),
        h('button', { type: 'button', disabled: busy, onClick: () => { if ((!settingsDirty && !guidanceDirty) || window.confirm(t.discard)) { setMessage(''); reload(true) } } }, t.reload)),
      error && h('p', { role: 'alert' }, error), message && h('p', { role: 'status' }, message),
      !draft ? h('p', { role: 'status' }, t.loading) : h('form', { onSubmit: saveSettings },
        h('fieldset', { disabled: busy }, h('legend', null, t.common), toggle('enabled'),
          h('div', { className: 'dsh-sp-grid' }, number('everySteps'), number('fallbackSeconds'), number('cooldownSeconds')),
          h('div', { className: 'dsh-sp-preview' },
            h('small', { 'aria-live': 'polite' }, validTiming ? t.preview(draft.everySteps, draft.fallbackSeconds, draft.cooldownSeconds) : t.invalid),
            h('button', { type: 'button', onClick: resetTiming }, t.reset)),
          h('h3', null, t.display),
          toggle('retainProse'), toggle('compactAcp'), toggle('coordinateTimeline'),
          h('details', { open: advanced, onToggle: event => setAdvanced(event.currentTarget.open) },
            h('summary', null, t.advanced), prompt('tailReminder'), prompt('reminderZh'), prompt('reminderEn'), toggle('debugLog'),
            h('label', { className: 'dsh-sp-prompt' }, h('span', { className: 'dsh-sp-label' }, t.guidance),
              h('textarea', { rows: 8, value: guidanceDraft, 'aria-label': t.guidance, onChange: event => { setGuidanceDraft(event.target.value); setMessage('') } }), h('small', null, t.guidanceHint)),
            h('button', { type: 'button', disabled: !guidanceDirty, onClick: saveGuidance }, t.saveGuidance)),
          h('div', { className: 'dsh-sp-actions' }, h('button', { type: 'submit', className: 'dsh-sp-primary', disabled: !settingsDirty || !validTiming }, t.save))))
    )
  }
  function Page({ view, place }) {
    const locale = useSyncExternalStore(subscribeLocale, readLocale)
    return view === 'summary' ? h('p', null, words[locale.active.startsWith('zh') ? 'zh' : 'en'].summary) : h(Editor, { place })
  }
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = css
    document.head.append(style)
    return () => style.remove()
  }, 'stage-prose.settings-style')
  ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'dsh-stage-prose', order: 40,
    label: () => readLocale().active.startsWith('zh') ? '阶段输出' : 'Stage Prose',
  }, Editor)), 'stage-prose.settings-section')
  for (const [name, key] of [['plugins.bundle.config', 'dsh-stage-prose'], ['plugins.row.config', 'dsh-stage-prose#stage-prose']]) {
    ctx.effect(() => ctx.slots.inject(name, () => ctx.slots.register({ name, key },
      props => h(Page, { ...props, place: name }))), 'stage-prose.settings-page')
  }
}
