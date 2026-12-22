import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createServer as createFileServer } from 'node:https'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'

// Only the optional control opens the public 1.0.5 CDN document.
const publicControl = process.env.STAGE_DETAIL_CONTROL === '1'
// Optionally keep a real catalog entry's card separate from the installed metadata.
const catalog = process.env.STAGE_DETAIL_CATALOG
  ? JSON.parse(await readFile(process.env.STAGE_DETAIL_CATALOG, 'utf8')).entry
  : null
assert(
  process.env.DSH_TEST_CLI && process.env.STAGE_PROSE_TEST_PACKAGE,
  'Set DSH_TEST_CLI and STAGE_PROSE_TEST_PACKAGE to the isolated CLI and local tarball',
)
const cli = resolve(process.env.DSH_TEST_CLI)
const tarball = resolve(process.env.STAGE_PROSE_TEST_PACKAGE)
const root = await mkdtemp(join(tmpdir(), 'stage-detail-'))
console.log(root)
const home = join(root, 'home')
const workspace = join(root, 'workspace')
await mkdir(workspace)
const env = { ...process.env, DSH_HOME: home }
for (const k in env)
  if (k !== 'DSH_HOME' && /^(ANTHROPIC_|OPENAI_|DEEPSEEK_|DSH_)|(_TOKEN|_API_KEY)$/i.test(k)) delete env[k]
const install = spawnSync(
  process.execPath,
  [cli, 'plugin', '--profile', 'web', 'add', 'file:' + tarball, '--save-exact'],
  { env, cwd: workspace, windowsHide: true, stdio: 'inherit' },
)
assert.equal(install.status, 0)
const profile = join(home, 'profiles/web')
const dir = join(profile, 'node_modules/dsh-stage-prose')
const json = async (p) => JSON.parse(await readFile(join(dir, p), 'utf8'))
const pkg = await json('package.json')
if (catalog) assert.equal(catalog.name, pkg.name)
const hostModule = (name) => import(pathToFileURL(resolve(dirname(cli), '../../dsh-' + name + '/lib/index.js')))
const { readPluginMeta } = await hostModule('app-boot')
const { readPackageDocument, localFiles, languageChain } = await hostModule('plugin-detail')
const meta = readPluginMeta(pkg.name, pathToFileURL(join(profile, 'package.json')).href)
assert(!meta.error, meta.error)
for (const lang of ['zh', 'zh-CN', 'zh-Hans-CN', 'en', 'en-US', 'fr']) {
  const expected = (await json('locale/' + (lang.startsWith('zh') ? 'zh' : 'en') + '.json')).meta
  const doc = await readPackageDocument(
    localFiles(dir, pkg.version),
    '',
    languageChain(lang),
    1048576,
    new AbortController().signal,
  )
  assert.equal(doc.origin, 'locale')
  assert.equal(doc.path, expected.detail)
  assert.equal(doc.markdown, await readFile(join(dir, expected.detail), 'utf8'))
  if (['zh', 'zh-CN', 'en'].includes(lang))
    for (const key of ['title', 'description']) assert.equal(meta[key][lang.toLowerCase()], expected[key])
  console.log(lang, doc.path)
}
// An unpublished npm version cannot be read from the public CDN. Use DSH's
// native GitLab file reader with an isolated HTTPS origin and a fixture ref.
// Only the child host trusts this one-day certificate. No public requests
// are redirected. The server exposes just the installed locale and detail files.
let files
const fetched = []
async function detailSource() {
  const certPath = join(root, 'loopback.pem')
  await writeFile(join(root, 'loopback.cnf'), '[req]\ndistinguished_name=dn\n[dn]\n')
  const cert = spawnSync(process.env.STAGE_DETAIL_OPENSSL || 'openssl', [
    'req', '-config', 'loopback.cnf', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', '-', '-out', certPath,
  ], { cwd: root, windowsHide: true })
  assert.equal(cert.status, 0, 'The offline market fixture requires OpenSSL 1.1.1+ (or set STAGE_DETAIL_OPENSSL)')
  env.NODE_EXTRA_CA_CERTS = certPath
  const commit = createHash('sha1').update(await readFile(tarball)).digest('hex')
  const allowed = new Map()
  for (const path of ['locale/zh.json', 'locale/zh-CN.json', 'locale/en.json', 'docs/DETAIL.zh.md', 'docs/DETAIL.en.md']) {
    const url = '/api/v4/projects/Testiphi%2Fdsh-stage-prose/repository/files/' + encodeURIComponent(path) + '/raw?ref=' + commit
    allowed.set(url, { path, bytes: await readFile(join(dir, path)) })
  }
  files = createFileServer({ key: cert.stdout, cert: await readFile(certPath) }, (req, res) => {
    const entry = allowed.get(req.url)
    if (req.method !== 'GET' || !entry) {
      res.writeHead(404).end()
      return
    }
    fetched.push(entry.path)
    console.log('Discover read', entry.path)
    res.end(entry.bytes)
  })
  await new Promise((r) => files.listen(0, '127.0.0.1', r))
  files.unref()
  const url = 'https://127.0.0.1:' + files.address().port + '/Testiphi/dsh-stage-prose.git'
  return { type: 'git', url, commit }
}
const server = createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(index))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
server.unref()
const base = 'http://127.0.0.1:' + server.address().port
// Discover takes the card from this index independently of the installed files.
const version = publicControl
  ? { version: '1.0.5', source: { type: 'npm' } }
  : { version: pkg.version, source: await detailSource() }
// Carry only searchable metadata. Category IDs belong to the full index.
const cardData = {
  name: pkg.name,
  title: catalog?.title ?? meta.title,
  description: catalog?.description ?? meta.description,
  ...(!catalog ? { author: pkg.author } : catalog.author ? { author: catalog.author } : {}),
  metadata: { keywords: catalog ? (catalog.metadata?.keywords ?? []) : pkg.keywords },
}
const index = {
  format: 1,
  title: 'Local fixture',
  plugins: [
    {
      ...cardData,
      versions: [{ ...version, publishTimestamp: Math.floor(Date.now() / 1000) }],
    },
  ],
}
const { parseMarketIndex } = await hostModule('plugin-market-index')
parseMarketIndex(JSON.parse(JSON.stringify(index)), base)
let browser, host, page
try {
  browser = await chromium.launch({ executablePath: process.env.STAGE_PROSE_CHROMIUM })
  for (const lang of ['zh', 'en']) {
    const patch = [
      '- id: workspace-controller',
      '  config:',
      '    documentsDirectory: ' + JSON.stringify(root),
      '- id: locale',
      '  config:',
      '    preference: ' + lang,
      '- insert:',
      '    - id: plugin-market',
      '      name: "@deepseek-ai/dsh-plugin-market"',
      '      config:',
      '        indexes: ["' + base + '/index.json"]',
      '        detailGitlabHosts: ["127.0.0.1"]',
      '    - id: ui-plugin-market',
      '      name: "@deepseek-ai/dsh-client-ui-plugin-market"',
    ]
    await writeFile(join(profile, 'cordis.patch.yml'), patch.join('\n') + '\n')
    host = spawn(process.execPath, [cli, '--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
      env,
      cwd: workspace,
      windowsHide: true,
    })
    const url = await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(Error('Host timeout')), 90000)
      host.on('exit', () => {
        clearTimeout(timer)
        reject(Error(output.replace(/token=\S+/g, 'token=...').slice(-1800)))
      })
      for (const stream of [host.stdout, host.stderr])
        stream.on('data', (c) => {
          output += c
          const match = output.match(/dsh web:\s*(http:\/\/127\.0\.0\.1:\d+\/[^\s]*)/)
          if (match) {
            clearTimeout(timer)
            resolve(match[1])
          }
        })
    })
    page = await browser.newPage({ locale: lang, viewport: { width: 1420, height: 920 } })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.setDefaultTimeout(45000)
    await page.addLocatorHandler(
      page.getByRole('dialog', { name: /开始使用|Get started|Getting started/i }),
      (dialog) => dialog.getByRole('button', { name: /关闭|Close/ }).click(),
    )
    await page.goto(url)
    await page.locator('[contenteditable=true]').last().waitFor({ timeout: 45000 })
    const notice = page.getByRole('dialog', { name: /Preview Notice|预览/ })
    if (await notice.isVisible()) await notice.getByRole('button', { name: /Continue|继续/ }).click()
    await page.getByRole('button', { name: /^(Plugins|插件)$/ }).click()
    const title = meta.title[lang],
      description = meta.description[lang]
    const localized = value => typeof value === 'string' ? value : value[lang]
    const cardTitle = localized(cardData.title)
    const cardDescription = localized(cardData.description)
    const detail = (await json('locale/' + lang + '.json')).meta.detail
    const markdown = await readFile(join(dir, detail), 'utf8')
    const heading = markdown.split(/\r?\n/)[0].slice(3)
    const example = markdown.match(/^> (.+)$/m)[1]
    async function checkBody(region) {
      await region.getByRole('heading', { name: heading, exact: true }).waitFor()
      await region.getByText(example, { exact: true }).waitFor()
      for (const [, label] of markdown.matchAll(/\[([^\]]+)\]\(https:\/\/github\.com\/[^)]+\)/g))
        await region.getByRole('link', { name: label, exact: true }).waitFor()
    }
    const panel = page.getByRole('tabpanel')
    await panel.getByText(description, { exact: true }).waitFor()
    await page.getByRole('tab', { name: /发现|Discover/ }).click()
    const card = panel.getByRole('listitem').filter({ hasText: cardDescription })
    await card.getByText(cardTitle, { exact: true }).waitFor()
    const search = panel.getByRole('searchbox')
    const terms = catalog ? [pkg.name, 'Testiphi'] : ['进度汇报', '自动折叠', '阶段输出', 'Stage Prose', 'progress updates', 'Testiphi']
    for (const term of terms) {
      await search.fill('zzzzzzzzzzzzz')
      await card.waitFor({ state: 'hidden' })
      await search.fill(term)
      await card.getByText(cardTitle, { exact: true }).waitFor()
    }
    await search.fill('')
    await card.getByText(cardTitle, { exact: true }).click()
    await panel.getByRole('heading', { name: cardTitle, exact: true }).waitFor()
    await panel.getByText(cardDescription, { exact: true }).waitFor()
    if (publicControl)
      await panel
        .getByRole('region')
        .getByRole('heading', { name: 'Stage Prose for DeepSeek Harness', exact: true })
        .waitFor()
    else {
      await checkBody(panel.getByRole('region'))
      assert(fetched.includes('locale/' + lang + '.json'))
      assert(fetched.includes(detail))
    }
    await page.screenshot({ path: join(root, 'discover-' + lang + '.png') })
    console.log(lang, 'Discover card, searches and entry ok')
    await page.getByRole('tab', { name: /已安装|Installed/ }).click()
    await panel.getByText(title, { exact: true }).click()
    await page.getByRole('heading', { name: title, exact: true }).waitFor()
    await page.getByText(description, { exact: true }).first().waitFor()
    await checkBody(page.getByRole('region'))
    await page
      .getByRole('listitem')
      .filter({ hasText: 'stage-prose' })
      .getByText(description, { exact: true })
      .waitFor()
    await page.getByRole('listitem').filter({ hasText: 'stage-prose' }).getByText(title, { exact: true }).waitFor()
    await page.screenshot({ path: join(root, lang + '.png') })
    assert.deepEqual(errors, [])
    console.log(lang, 'installed ok')
    await page.close()
    if (host.exitCode === null)
      await new Promise((r) => {
        host.once('exit', r)
        host.kill()
      })
  }
} catch (e) {
  if (page && !page.isClosed()) console.log((await page.locator('body').ariaSnapshot()).slice(-2400))
  throw e
} finally {
  host?.kill()
  await browser?.close()
  server.close()
  files?.close()
}
