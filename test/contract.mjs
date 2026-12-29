import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { chromium } from 'playwright'
import { installReceiptView } from '../client/receipts.js'
import { foldReceipt } from '../core/receipts.js'
import { success, overlap, protectedLine } from './fixtures/fold-receipts.mjs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const client = new URL('../client.js', import.meta.url)
for (const version of ['0.2.1-rc.3', '0.2.2-rc.1', '0.3.0-rc.1']) {
  test('Chromium collapsed-turn contract: ' + version, async (t) => {
    const browser = await chromium.launch({ executablePath: process.env.STAGE_PROSE_CHROMIUM })
    t.after(() => browser.close())
    const page = await browser.newPage()
    await page.setContent(readFileSync(new URL('./fixtures/dsh-' + version + '.html', import.meta.url), 'utf8'))
    const visibility = (selector) => page.locator(selector).evaluate((node) => getComputedStyle(node).contentVisibility)
    assert.equal(await visibility('#prose'), 'hidden')
    await page.evaluate(() => { globalThis.__DSH_STAGE_PROSE__ = { retainProse: true } })
    await page.evaluate((name) => {
      window.__ModuleLoader__ = { load(module) {
        if (module.id !== name) throw new Error('Wrong client module ID')
        module.factory().apply({ effect(run) { window.disposeStageProse = run() } })
      } }
    }, manifest.name)
    await page.addScriptTag({ content: readFileSync(client, 'utf8') })
    assert.equal(await visibility('#prose'), 'visible')
    assert.equal(await visibility('#reasoning'), 'hidden')
    assert.equal(await visibility('#tool'), 'hidden')
    assert.equal(await visibility('#final'), 'visible')
    if (version === '0.2.2-rc.1') assert.equal(await visibility('#prose [hidden]'), 'hidden')
    await page.evaluate(() => window.disposeStageProse())
    assert.equal(await visibility('#prose'), 'hidden')
    await page.evaluate(() => { globalThis.__DSH_STAGE_PROSE__ = { retainProse: false } })
    await page.addScriptTag({ content: readFileSync(client, 'utf8') })
    assert.equal(await visibility('#prose'), 'hidden')
    assert.equal(await visibility('#final'), 'visible')
    assert.equal(await page.locator('style#dsh-stage-prose').count(), 0)
  })
}

test('the installed client compacts only plain intermediate ACP notices and restores the original text', async t => {
  const browser = await chromium.launch({ executablePath: process.env.STAGE_PROSE_CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  const row = (id, text, attrs = 'data-turn-process-member="true"', kind = 'assistant-step', part = 'response') =>
    '<div id="' + id + '" data-chat-turn="1" data-chat-flow-kind="' + kind + '" data-chat-group-part="' + part + '" ' + attrs +
    '><div data-text-interaction-source><p>' + text + '</p></div></div>'
  const original = [
    row('success', success),
    row('multiple', success + '\n' + success.split('] folded at')[0]),
    row('warning', overlap),
    row('protected', protectedLine),
    row('unknown', overlap.replace('disjoint.', 'disjoint. Partial failure.')),
    row('failure', '❌ [ACP] Compression failed.'),
    row('user', success, '', 'user'),
    row('tool', success, 'data-turn-process-member', 'tool-call'),
    row('thinking', success, 'data-turn-process-member', 'assistant-step', 'reasoning'),
    row('inline', '<code>' + success + '</code>'),
    row('mixed', success + '\n正文仍要显示。'),
    row('separate', success + '</p><p>已定位配置冲突。'),
    row('all', success, ''),
    row('following', 'tool', '', 'tool-call'),
    row('grouped', success, ''),
    '<div data-step-process><div data-step-process-content>' + row('nested', 'tool', '', 'tool-call') + '</div></div>',
    row('final', overlap, ''),
    row('other', 'tool', '', 'tool-call').replace('data-chat-turn="1"', 'data-chat-turn="2"'),
  ].join('')
  await page.setContent(original)
  await page.evaluate(() => {
    window.__DSH_STAGE_PROSE__ = { compactAcp: true }
    const cleanups = []
    const scope = {
      slots: { inject() {} },
      locale: {
        getSnapshot: () => ({ active: window.language || 'zh-CN' }),
        subscribe(fn) { window.changeLanguage = fn; return () => { delete window.changeLanguage } },
      },
      effect(run) { const stop = run(); if (stop) cleanups.push(stop) },
      inject(names, run) { run(scope) },
    }
    window.__ModuleLoader__ = { load(module) { module.factory(() => ({})).apply(scope) } }
    window.dispose = () => cleanups.reverse().forEach(stop => stop())
  })
  await page.addScriptTag({ content: readFileSync(client, 'utf8') })
  const visible = selector => page.locator(selector).isVisible()
  for (const id of ['success', 'multiple', 'warning', 'all', 'grouped']) assert.equal(await visible('#' + id + ' p'), false, id)
  for (const id of ['user', 'tool', 'thinking', 'inline', 'mixed', 'unknown', 'failure', 'protected', 'final']) {
    assert.equal(await visible('#' + id + ' p'), true, id)
  }
  assert.equal(await page.locator('#separate').innerText(), '已定位配置冲突。')
  // A live paragraph may gain an error, be interrupted or become the answer.
  await page.evaluate(text => {
    const sample = document.createElement('div')
    sample.id = 'preview'
    sample.dataset.chatFlowKind = 'assistant-step'
    sample.dataset.chatGroupPart = 'response'
    sample.innerHTML = '<div data-streaming="true"><div><div><p></p></div></div></div>'
    sample.querySelector('p').textContent = text
    document.body.append(sample)
  }, success)
  assert.equal(await visible('#preview p'), false)
  await page.evaluate(() => { document.querySelector('#preview p').firstChild.data += ' Error applying the batch.' })
  assert.equal(await visible('#preview p'), true)
  await page.evaluate(text => { document.querySelector('#preview p').textContent = text }, overlap)
  assert.equal(await visible('#preview p'), false)
  await page.evaluate(() => {
    const p = document.querySelector('#preview p')
    p.parentElement.setAttribute('data-text-interaction-source', '')
    p.closest('[data-streaming]').removeAttribute('data-streaming')
  })
  assert.equal(await visible('#preview p'), true)
  assert.equal(await page.locator('#preview button').count(), 0)
  const button = page.getByRole('button')
  assert.equal(await button.count(), 1)
  assert.match(await button.innerText(), /跳过 1 个重叠区间/)
  await button.press('Enter')
  assert.equal(await visible('#warning p'), true)
  await page.evaluate(() => { window.language = 'en'; window.changeLanguage() })
  assert.match(await button.innerText(), /skipped 1 overlapping range$/)
  assert.equal(await button.getAttribute('aria-expanded'), 'true')
  await button.press('Space')
  assert.equal(await visible('#warning p'), false)
  await page.evaluate(({ success, overlap }) => {
    document.querySelector('#success p').firstChild.data = success + ' Additional evidence.'
    document.querySelector('#warning p').textContent = 'Progress.'
    document.querySelector('#following').remove()
    document.querySelector('#nested').remove()
    document.querySelector('#final').setAttribute('data-turn-process-member', 'true')
    document.querySelector('#final p').textContent = overlap
  }, { success, overlap })
  for (const id of ['success', 'warning', 'all', 'grouped']) assert.equal(await visible('#' + id + ' p'), true, id)
  assert.equal(await page.locator('#warning button').count(), 0)
  assert.equal(await page.locator('#final button').count(), 1)
  await page.evaluate(() => document.querySelector('#final').removeAttribute('data-turn-process-member'))
  assert.equal(await visible('#final p'), true)
  assert.equal(await button.count(), 0)
  await page.evaluate(html => { document.body.innerHTML = html }, original)
  assert.equal(await button.count(), 1)
  await page.evaluate(() => window.dispose())
  assert.equal(await page.locator('[data-dsh-stage-acp], button, #dsh-stage-prose-acp').count(), 0)
  assert.equal(await page.locator('#success p').innerText(), success)
  assert.equal(await page.locator('#warning p').innerText(), overlap)
  assert.equal(await page.evaluate(() => window.changeLanguage === undefined), true)
  assert.deepEqual(errors, [])
})

test('five compression notices stay independent of later paragraphs in a long response', async t => {
  const browser = await chromium.launch({ executablePath: process.env.STAGE_PROSE_CHROMIUM })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.setContent('<div data-chat-flow-kind="assistant-step" data-chat-group-part="response" data-turn-process-member>' +
    '<div data-text-interaction-source></div></div>')
  await page.addScriptTag({ content: installReceiptView.toString() + '\n' + foldReceipt.toString() })
  const stats = await page.evaluate(async receipts => {
    let calls = 0
    const stop = window.installReceiptView(text => { calls++; return window.foldReceipt(text) }, {
      getSnapshot: () => ({ active: 'zh' }), subscribe: () => () => {},
    }, '')
    const target = document.querySelector('[data-text-interaction-source]')
    const append = text => {
      const p = document.createElement('p')
      p.textContent = text
      target.append(p)
      return p
    }
    const originals = receipts.map(append)
    await Promise.resolve()
    const first = calls
    const counts = [target.querySelectorAll('[data-dsh-stage-acp="success"]').length, target.querySelectorAll('button').length]
    for (let i = 0; i < 500; i++) {
      const p = append('普通进展 ' + i)
      await Promise.resolve()
      p.firstChild.appendData('。')
      await Promise.resolve()
    }
    const after = calls
    const intact = originals.every((p, i) => p.textContent === receipts[i])
    originals[1].remove()
    await Promise.resolve()
    const orphaned = target.querySelectorAll('button').length
    stop()
    return { first, after, counts, intact, orphaned }
  }, [
    success, overlap,
    success.replace('m00001–m00026', 'm00062–m00076, m00081–m00105').replace('1 block', '2 block'),
    success.replace('m00001–m00026', 'm00106–m00234'),
    success.replace('m00001–m00026', 'm00235–m00408'),
  ])
  assert.deepEqual(stats, { first: 5, after: 5, counts: [4, 1], intact: true, orphaned: 0 })
})
