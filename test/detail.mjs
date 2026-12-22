import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const pkg = JSON.parse(read('package.json'))

test('release metadata and pinned install commands agree with the package version', () => {
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  // During a prerelease, installation examples still point at the stable version.
  if (pkg.version.includes('-')) return
  assert.equal(JSON.parse(read('compat/ledger.json')).pluginRelease, pkg.version)
  assert.equal(read('CHANGELOG.md').match(/^## ([^\s]+)/m)?.[1], pkg.version)
  for (const file of ['README.zh.md', 'README.md']) {
    const markdown = read(file)
    for (const profile of ['desktop', 'web'])
      assert.ok(markdown.includes('dsh plugin --profile ' + profile + ' add ' + pkg.name + '@' + pkg.version + ' --save-exact'))
    assert.ok(markdown.includes('file:/absolute/path/to/' + pkg.name + '-' + pkg.version + '.tgz'))
  }
})

test('DSH display metadata covers both Chinese locale names and English', () => {
  const locale = id => JSON.parse(read('locale/' + id + '.json')).meta
  assert.deepEqual(locale('zh-CN'), locale('zh'))
  assert.ok(pkg.files.includes('locale'))
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  for (const [id, title, phrase] of [['zh', '阶段输出', '进度'], ['en', 'Stage Prose', 'progress']]) {
    const meta = locale(id)
    assert.equal(meta.title, title)
    assert.ok(meta.description.includes(phrase))
    assert.equal(meta.detail, 'docs/DETAIL.' + id + '.md')
    assert.ok(pkg.files.includes(meta.detail))
    const document = read(meta.detail)
    assert.ok(document.includes(title))
    assert.ok(document.includes('https://github.com/Testiphi/dsh-stage-prose'))
    assert.equal(/\p{Script=Han}/u.test(document), id === 'zh')
  }
})

test('README language links and the four native demo captures stay in sync', () => {
  const screenshots = JSON.parse(read('screenshots.json'))
  assert.equal(new Set(screenshots).size, 4)
  for (const [id, file, other] of [['zh', 'README.zh.md', 'README.md'], ['en', 'README.md', 'README.zh.md']]) {
    const markdown = read(file)
    assert.ok(markdown.includes('](' + other + ')'))
    for (const state of ['working', 'done']) {
      const path = 'assets/chat/' + state + '-' + id + '.png'
      assert.ok(screenshots.includes(path))
      assert.ok(markdown.includes('](' + path + ')'))
      assert.ok(readFileSync(new URL('../' + path, import.meta.url)).subarray(1, 4).equals(Buffer.from('PNG')))
    }
  }
})
