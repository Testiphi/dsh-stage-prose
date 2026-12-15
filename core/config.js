import { copyFileSync, constants, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEFAULTS } from './narration.js'
import { TIME_POLICY_BOUNDS, validSeconds } from './progress.js'

const defaults = new URL('../defaults/', import.meta.url)
// Previously shipped guidance.md templates. Keep user files intact.
const legacyGuidance = new Set([
  '8a3eb2b63c7cbe00dc6aca1127574dbefd719f0780a4a065b9526fc1eab35573',
  'a457585119ddc95e1b0c801d3fe83ea0b900fce93709f0537782437542f92bd8',
  'f5ef610a64ada59a630a95b19ad3a91075b083eece40c45aae43194b29743840',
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
  for (const key of ['enabled', 'debugLog', 'retainProse', 'coordinateTimeline']) {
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
  function readGuidance() {
    try { return effectiveGuidance(readFileSync(guidancePath, 'utf8'), defaultGuidance).trim() || defaultGuidance }
    catch { return defaultGuidance }
  }
  return { dir, settingsPath, guidancePath, defaultGuidance, readSettings, readGuidance }
}
