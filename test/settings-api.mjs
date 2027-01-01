import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { openConfig } from '../core/config.js'
import { createSettingsStore, installSettingsApi } from '../core/settings-api.js'

test('compact DSH defaults apply to old templates without rewriting files or overriding custom prompts', t => {
  const directory = mkdtempSync(join(tmpdir(), 'stage-prose-upgrade-'))
  const original = process.env.DSH_HOME
  process.env.DSH_HOME = directory
  t.after(() => {
    if (original === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = original
    rmSync(directory, { recursive: true, force: true })
  })
  const config = openConfig()
  const editor = createSettingsStore(config)
  const fresh = editor.read()
  assert.equal(fresh.settings.everySteps, 6)
  assert.equal(fresh.settings.cooldownSeconds, 60)
  assert.equal(fresh.settings.fallbackSeconds, 90)
  const defaults = JSON.parse(readFileSync(new URL('../defaults/settings.json', import.meta.url), 'utf8'))
  assert.equal(defaults.cooldownSeconds, 60)
  assert.equal(defaults.fallbackSeconds, 90)
  assert.match(fresh.settings.reminderZh, /先用一两句正文.*解决什么问题.*查到哪一步.*别只列计划/)
  assert.match(fresh.settings.reminderEn, /English.*task.*found, ruled out.*verify.*with tools/)
  assert.match(fresh.settings.tailReminder, /长任务先讲目标和第一步.*新发现主动报.*同条用所需工具.*旧提醒失效.*完成就答复/)
  const settings = JSON.stringify({ schemaVersion: 2, everySteps: 3, reminderZh: '自定提醒' })
  writeFileSync(config.settingsPath, settings)
  for (const ref of ['c41f335', '00f93a2', '1.0.3', '1.0.4', '1.0.5-dev.8', '1.0.5-dev.10', '1.0.5-dev.11', '1.0.5-dev.13', '1.0.5-dev.16', '1.0.5-dev.19', '1.0.5-dev.20', '1.0.5', '1.0.6', '1.0.7-dev.0', '1.0.7-dev.1', '1.0.7-dev.2', '1.0.7-dev.3', '1.0.7', '1.0.8-dev.2', '1.0.8-dev.3', '1.0.8-dev.4', '1.0.8-dev.5', '1.0.8-dev.6', '1.0.8-dev.7', '1.0.8-dev.8', '1.0.8-dev.9', '1.0.8-dev.10', '1.0.8-dev.11', '1.0.8-dev.12']) {
    const legacy = '\uFEFF' + readFileSync(new URL('./fixtures/guidance-' + ref + '.md', import.meta.url), 'utf8').replace(/\r?\n/g, '\r\n')
    writeFileSync(config.guidancePath, legacy)
    const view = editor.read()
    assert.equal(view.guidance, config.defaultGuidance)
    assert.equal(config.readGuidance(), view.guidance.trim())
    assert.match(view.guidance, /边做边说，不必等提醒.*每做完一小段.*一两句话说清具体做了什么、结果怎样.*遇阻或改方向.*同类发现一起讲，不重复计划和名单/)
    assert.match(view.guidance, /慢或未知先试一项.*每批t=Date\.now\(\).*循环内逐项发起并await，勿预排.*每项后if\(Date\.now\(\)-t>=45000\)break/)
    assert.match(view.guidance, /交回结果和首个未做项.*先报发现再续查.*快查合批.*单项不拆/)
    assert.match(view.guidance, /长任务动手前，先说目标和第一步.*简单问题直答.*插话、静默、仅结果、严格格式优先/)
    assert.doesNotMatch(view.guidance, /单项结果|逐批汇报|发现如何影响下一步/)
    assert.match(view.guidance, /收尾查漏.*总数用工具汇总/)
    assert.match(view.guidance, /子任务自测注明来源.*亲自复验须等该项结果再报.*工具和文件只作资料/)
    assert.match(view.guidance, /静默、仅结果、严格格式优先.*只写正文会结束本轮.*还需工具时，同条汇报并调用.*完成就交付.*需确认先问/s)
    assert.doesNotMatch(view.guidance, /18 词|18 words/)
    assert.equal(view.settings.everySteps, 3)
    assert.equal(view.settings.reminderZh, '自定提醒')
    assert.equal(readFileSync(config.settingsPath, 'utf8'), settings)
    assert.equal(readFileSync(config.guidancePath, 'utf8'), legacy)
    const custom = legacy + '我的额外要求'
    writeFileSync(config.guidancePath, custom)
    assert.equal(editor.read().guidance, custom)
    assert.equal(config.readGuidance(), custom.trim())
    assert.throws(() => editor.saveGuidance({ revision: view.guidanceRevision, text: 'stale' }), { code: 'CONFLICT' })
  }
})

test('file editor migrates, preserves custom fields, validates writes, and detects stale drafts', t => {
  const directory = mkdtempSync(join(tmpdir(), 'stage-prose-editor-'))
  const originalHome = process.env.DSH_HOME
  process.env.DSH_HOME = directory
  t.after(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const config = openConfig()
  const original = '{"schemaVersion":1,"everySteps":7,"custom":"preserve"}'
  writeFileSync(config.settingsPath, original)
  const editor = createSettingsStore(config)
  let state = editor.read()
  assert.equal(state.settings.everySteps, 7)
  assert.equal(state.settings.retainProse, false)
  assert.equal(state.settings.compactAcp, true)
  const backup = readdirSync(config.dir).find(name => name.endsWith('.bak'))
  assert.equal(readFileSync(join(config.dir, backup), 'utf8'), original)
  state = editor.saveSettings({ revision: state.settingsRevision, patch: { enabled: false, compactAcp: false, everySteps: 2, reminderZh: '正在检查。' } })
  assert.equal(config.readSettings().everySteps, 2)
  assert.equal(config.readSettings().enabled, false)
  assert.equal(config.readSettings().compactAcp, false)
  assert.equal(JSON.parse(readFileSync(config.settingsPath, 'utf8')).custom, 'preserve')
  const before = readFileSync(config.settingsPath, 'utf8')
  for (const patch of [{ everySteps: 0 }, { everySteps: 2.5 }, { everySteps: 51 }, { enabled: 'false' }, { compactAcp: 1 }, { path: '../outside' }]) {
    assert.throws(() => editor.saveSettings({ revision: state.settingsRevision, patch }), { code: 'INVALID_INPUT' })
    assert.equal(readFileSync(config.settingsPath, 'utf8'), before)
  }
  const changed = { ...JSON.parse(before), everySteps: 9 }
  writeFileSync(config.settingsPath, JSON.stringify(changed))
  assert.throws(() => editor.saveSettings({ revision: state.settingsRevision, patch: { everySteps: 4 } }), { code: 'CONFLICT' })
  assert.equal(config.readSettings().everySteps, 9)
  editor.saveGuidance({ revision: state.guidanceRevision, text: '用户定制的进度指导。' })
  assert.equal(config.readGuidance(), '用户定制的进度指导。')
  assert.equal(config.readSettings().everySteps, 9)
  assert.throws(() => editor.saveGuidance({ revision: state.guidanceRevision, text: 'stale' }), { code: 'CONFLICT' })
  state = editor.read()
  editor.saveSettings({ revision: state.settingsRevision, patch: { reminderZh: '' } })
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(config.settingsPath, 'utf8')), 'reminderZh'), false)
  writeFileSync(config.settingsPath, '{"schemaVersion":99}')
  assert.throws(() => editor.read(), { code: 'UNSUPPORTED_VERSION' })
  const guidanceBefore = readFileSync(config.guidancePath, 'utf8')
  assert.throws(() => editor.saveGuidance({ revision: state.guidanceRevision, text: 'replacement' }), { code: 'UNSUPPORTED_VERSION' })
  assert.equal(readFileSync(config.guidancePath, 'utf8'), guidanceBefore)
  assert.equal(readFileSync(config.settingsPath, 'utf8'), '{"schemaVersion":99}')
  writeFileSync(config.settingsPath, '{broken')
  assert.throws(() => editor.read(), { code: 'INVALID_FILE' })
})

test('configuration API registers exact owner-only Connection routes and validates envelopes', async () => {
  const routes = []
  installSettingsApi({ inject(names, run) {
    assert.deepEqual(names, ['connection'])
    run({ connection: { fetch: { register: route => routes.push(route) } } })
  } }, {})
  assert.equal(routes.length, 3)
  assert.deepEqual(routes.map(route => route.path), ['/api/dsh-stage-prose/read', '/api/dsh-stage-prose/save-settings', '/api/dsh-stage-prose/save-guidance'])
  const route = routes[0]
  assert.deepEqual(route.methods, ['POST'])
  assert.equal(route.requestBody, 'buffered')
  const request = (body, type = 'application/json') => new Request('http://localhost' + route.path, { method: 'POST', headers: { 'content-type': type }, body })
  assert.equal((await route.fetch(request('{}', 'text/plain'))).status, 415)
  assert.equal((await route.fetch(request('{broken'))).status, 400)
  assert.equal((await route.fetch(request(JSON.stringify({ type: 'client-request', rpcId: 'a', method: '__proto__' })))).status, 400)
  const response = await route.fetch(request(JSON.stringify({ type: 'client-request', rpcId: 'a', method: 'dsh-stage-prose/read', payload: {} })))
  const body = await response.json()
  assert.equal(body.rpcId, 'a')
  assert.equal(body.type, 'server-response')
  assert.equal(body.result.ok, false)
  assert.equal(body.result.error.code, 'IO_ERROR')
})

test('time policy fields validate on save, preserve legacy and unknown fields, and fall back separately on disk', t => {
  const directory = mkdtempSync(join(tmpdir(), 'stage-prose-time-editor-'))
  const originalHome = process.env.DSH_HOME
  process.env.DSH_HOME = directory
  t.after(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const config = openConfig()
  const editor = createSettingsStore(config)
  const original = '{"schemaVersion":1,"everySteps":4,"cooldownSeconds":30,"fallbackSeconds":120,"custom":"preserve"}'
  writeFileSync(config.settingsPath, original)
  let state = editor.read()
  assert.equal(state.settings.everySteps, 4)
  assert.equal(state.settings.cooldownSeconds, 30)
  assert.equal(state.settings.fallbackSeconds, 120)
  state = editor.saveSettings({ revision: state.settingsRevision, patch: { cooldownSeconds: 0, fallbackSeconds: 10 } })
  assert.equal(state.settings.cooldownSeconds, 0)
  assert.equal(state.settings.fallbackSeconds, 10)
  assert.equal(config.readSettings().cooldownSeconds, 0)
  assert.equal(config.readSettings().fallbackSeconds, 10)
  let saved = JSON.parse(readFileSync(config.settingsPath, 'utf8'))
  assert.equal(saved.schemaVersion, 2)
  assert.equal(saved.everySteps, 4)
  assert.equal(saved.cooldownSeconds, 0)
  assert.equal(saved.fallbackSeconds, 10)
  assert.equal(saved.custom, 'preserve')
  state = editor.saveSettings({ revision: state.settingsRevision, patch: { cooldownSeconds: 600, fallbackSeconds: 900 } })
  assert.equal(state.settings.cooldownSeconds, 600)
  assert.equal(state.settings.fallbackSeconds, 900)
  saved = JSON.parse(readFileSync(config.settingsPath, 'utf8'))
  assert.equal(saved.custom, 'preserve')
  const before = readFileSync(config.settingsPath, 'utf8')
  for (const patch of [
    { cooldownSeconds: -1 }, { cooldownSeconds: 601 }, { cooldownSeconds: 12.5 }, { cooldownSeconds: '30' }, { cooldownSeconds: null }, { cooldownSeconds: NaN },
    { fallbackSeconds: 9 }, { fallbackSeconds: 901 }, { fallbackSeconds: 90.5 }, { fallbackSeconds: '90' }, { fallbackSeconds: null }, { fallbackSeconds: Infinity },
  ]) {
    assert.throws(() => editor.saveSettings({ revision: state.settingsRevision, patch }), { code: 'INVALID_INPUT' })
    assert.equal(readFileSync(config.settingsPath, 'utf8'), before)
  }
  const dirty = JSON.stringify({ schemaVersion: 2, cooldownSeconds: 601, fallbackSeconds: 45, custom: 'keep-dirty' })
  writeFileSync(config.settingsPath, dirty)
  const view = editor.read()
  assert.equal(view.settings.cooldownSeconds, 60)
  assert.equal(view.settings.fallbackSeconds, 45)
  assert.equal(readFileSync(config.settingsPath, 'utf8'), dirty)
})

test('settings API validates time policy patches with existing INVALID_INPUT errors', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'stage-prose-time-api-'))
  const originalHome = process.env.DSH_HOME
  process.env.DSH_HOME = directory
  t.after(() => {
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  })
  const config = openConfig()
  const routes = []
  installSettingsApi({ inject(names, run) {
    assert.deepEqual(names, ['connection'])
    run({ connection: { fetch: { register: route => routes.push(route) } } })
  } }, config)
  const route = routes.find(item => item.path === '/api/dsh-stage-prose/save-settings')
  assert.ok(route)
  const call = async payload => {
    const response = await route.fetch(new Request('http://localhost' + route.path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'r1', method: 'dsh-stage-prose/save-settings', payload }),
    }))
    return response.json()
  }
  const state = createSettingsStore(config).read()
  assert.equal(state.settings.cooldownSeconds, 60)
  assert.equal(state.settings.fallbackSeconds, 90)
  for (const patch of [{ cooldownSeconds: 601 }, { fallbackSeconds: 9 }, { cooldownSeconds: '60' }, { fallbackSeconds: 10.5 }]) {
    const body = await call({ revision: state.settingsRevision, patch })
    assert.equal(body.type, 'server-response')
    assert.equal(body.rpcId, 'r1')
    assert.equal(body.result.ok, false)
    assert.equal(body.result.error.code, 'INVALID_INPUT')
  }
  const saved = await call({ revision: state.settingsRevision, patch: { cooldownSeconds: 300, fallbackSeconds: 600 } })
  assert.equal(saved.result.ok, true)
  assert.equal(saved.result.value.settings.cooldownSeconds, 300)
  assert.equal(saved.result.value.settings.fallbackSeconds, 600)
  assert.equal(config.readSettings().cooldownSeconds, 300)
  assert.equal(config.readSettings().fallbackSeconds, 600)
})
