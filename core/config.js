import { copyFileSync, constants, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULTS } from './narration.js'
import { TIME_POLICY_BOUNDS, validSeconds } from './progress.js'

const defaults = new URL('../defaults/', import.meta.url)
// Previously shipped guidance.md templates. Keep user files intact.
const legacyGuidance = new Set([
  'd56e07faf39f321b9ff5ddcd86c62fccf29018bf261c2bae01c1e22922b0d8b5',
  'c98fea351f8f0881e58c42795cba7a87c289e5a0d6e1f537a15dbbf5b6a981bb',
  '134ee07f18466da79d3560eaf459224be7e8d5909e6fa61de0ad17bf00e5d9f2',
  '9554cf8b6b5c9dff59642c759880ac5da36b2cefc70c7f2c3f71e3c9ea298d81',
  '42058cd1fb69ec3057a5b52b5ebc91aa4492af6fec0fbc9fc4d627024f3221a6',
  '9f2785853420eacf08cf58b4ef27c5c8c3c6ca3f0b80f072422fec8f691b7c5b',
  'ad9bad818189219757aef0b2761fd199db492a80eb55e31d7a1176b43d8bae72',
  '75bc5190e6a06ae9b3a47b651b49c793f712ec9db8749a358bbdb895f57af186',
  '8a3eb2b63c7cbe00dc6aca1127574dbefd719f0780a4a065b9526fc1eab35573',
  'a457585119ddc95e1b0c801d3fe83ea0b900fce93709f0537782437542f92bd8',
  'f5ef610a64ada59a630a95b19ad3a91075b083eece40c45aae43194b29743840',
  '77a2edeb0e7fc5d3c5fc282f7a25b624288a4779c1bc2439561a8874818a0cff',
  'd59a696175ab89363036886ad9bdc86aa46b9a86e7aae2c7f94aea21aef4ab07',
  'fa039189d3955355f284b29956e701a073c448508efddcedc869e957c979e07f',
  '3ec3c86499b7b34f17c1155780d1fd8cca4cefcfb7aae2beabf92b7baa237b50',
  '33ca7d9bf43d62cf427041f5452bd8db8513b224c97be77b10440255f1280ea5',
  '438988017850d7739a7b1b13e0e3e8dad2ac72742e822e381483dc12ec4e5fcc',
  '67374ed6c9a9d398fc808a8767811a515906459edbc16859dab1cd12735fbe23',
  '5a269403fdf6d8bbaa71d9fb38b7aa8b272a9e22948264198f0164f0a6f22d07',
  '27b8979b78a8ae6866b8ec4d4fc267f42d7481d041ac36f0cef8efa5c087fb1c',
  '04a5d76ea6a346b3f22bd1e52281da021c22b3d705e92aaa780d0886e9994ed3',
  '4197c5323f94def891fa19f788168fb4b51feab6e2782d76252d81db5cab2e92',
  '19631ba5d24cd1f1cf0ca5beb98459b75df77855b7c6e55e9072735315606296',
  '049a3ac6960c68a12bbc4d30839e7439d4963abf3d9ed8e48854f376c7fb0d31',
  'df62fcc5b66becfc4dcfd85d078b8a6b11f6246d6ee23f5c3ca5b71f6b1880a4',
  'e349ec62e4f8711a4b5fa4f6d7e280ae6523146b01f9022366e7eb2f9d6e77b3',
  '795a985e420c9c3c3f1d15edd74e3936ed6e4c53d8c5050b2228aeb747e74329',
  '9ffd9e114e68b385116a3a50a13e6417d65021ada373fad26a7a5c56ad19c395',
  '61051cb49a2d7e2c2ab4b5cc7310b6ed4200f8a0d49c37d6ba029f98ca2072ae',
])

export function effectiveGuidance(text, fallback) {
  const digest = createHash('sha256').update(text.replaceAll('\r\n', '\n').trim()).digest('hex')
  return legacyGuidance.has(digest) ? fallback : text
}

const currentVersion = 2
const migrations = {
  0: (value) => ({ ...value, schemaVersion: 1 }),
  1: (value) => ({ ...value, retainProse: value.retainProse ?? false, schemaVersion: 2 }),
}

export function dataDirectory(home = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  return join(home, 'plugin-data', 'dsh-stage-prose')
}

function seed(source, target) {
  try { copyFileSync(source, target, constants.COPYFILE_EXCL) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
}

export function initializeData(dir, legacyDir) {
  mkdirSync(dir, { recursive: true })
  for (const name of ['settings.json', 'guidance.md']) {
    const target = join(dir, name)
    if (legacyDir) {
      try { seed(join(legacyDir, name), target); continue }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    seed(new URL(name, defaults), target)
  }
}

export function settingsFrom(parsed) {
  const settings = { ...DEFAULTS }
  for (const key of ['enabled', 'debugLog', 'retainProse', 'compactAcp', 'coordinateTimeline']) {
    if (typeof parsed[key] === 'boolean') settings[key] = parsed[key]
  }
  if (Number.isInteger(parsed.everySteps) && parsed.everySteps >= 1 && parsed.everySteps <= 50) {
    settings.everySteps = parsed.everySteps
  }
  for (const key of Object.keys(TIME_POLICY_BOUNDS)) {
    if (validSeconds(key, parsed[key])) settings[key] = parsed[key]
  }
  for (const key of ['tailReminder', 'reminderZh', 'reminderEn']) {
    if (typeof parsed[key] === 'string' && parsed[key].trim()) settings[key] = parsed[key]
  }
  return settings
}

function migrate(path, original, value) {
  const version = value.schemaVersion ?? 0
  if (!Number.isSafeInteger(version) || version < 0 || version > currentVersion) return undefined
  if (version === currentVersion) return value
  for (let from = version; from < currentVersion; from++) value = migrations[from](value)
  const backup = path + '.v' + version + '.' + randomUUID() + '.bak'
  const temporary = path + '.' + randomUUID() + '.tmp'
  try {
    if (readFileSync(path, 'utf8') !== original) return undefined
    writeFileSync(backup, original, { flag: 'wx' })
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' })
    if (readFileSync(path, 'utf8') === original) renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
  return value
}

export function openConfig() {
  const dir = dataDirectory()
  const settingsPath = join(dir, 'settings.json')
  const guidancePath = join(dir, 'guidance.md')
  const defaultGuidance = readFileSync(new URL('guidance.md', defaults), 'utf8')
  try { initializeData(dir) } catch { /* Read-only home: retain packaged defaults. */ }

  let cachedText
  let cachedSettings = DEFAULTS
  function readSettings() {
    try {
      const text = readFileSync(settingsPath, 'utf8')
      if (text === cachedText) return cachedSettings
      const value = JSON.parse(text.replace(/^\uFEFF/, ''))
      if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULTS
      const parsed = migrate(settingsPath, text, value)
      if (!parsed) return DEFAULTS
      cachedText = text
      cachedSettings = settingsFrom(parsed)
      return cachedSettings
    } catch { return DEFAULTS }
  }
  let previousGuidance, cachedGuidance
  function readGuidance() {
    try {
      const source = readFileSync(guidancePath, 'utf8')
      if (source === previousGuidance) return cachedGuidance
      cachedGuidance = effectiveGuidance(source, defaultGuidance).trim() || defaultGuidance
      previousGuidance = source
      return cachedGuidance
    }
    catch { return defaultGuidance }
  }
  return { dir, settingsPath, guidancePath, defaultGuidance, readSettings, readGuidance }
}
