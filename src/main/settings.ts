// App settings. The API key is encrypted with the Windows user account (DPAPI via safeStorage).

import { app, safeStorage } from 'electron'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_MODEL } from './claude'
import { writeAtomic } from './library'

export interface StoredSettings {
  apiKeyEnc?: string
  model: string
  /** Render into `edited/` automatically when you move on from a photo you changed. */
  autoExport: boolean
  /** Merge global edits into Lightroom .xmp sidecars next to raw files. */
  syncLightroom: boolean
  formats: Array<'psd' | 'tiff' | 'jpeg'>
  lastFolder?: string
}

const DEFAULTS: StoredSettings = {
  model: DEFAULT_MODEL,
  autoExport: true,
  syncLightroom: true,
  formats: ['psd', 'jpeg']
}

const file = () => path.join(app.getPath('userData'), 'settings.json')

let cache: StoredSettings | null = null

export function loadSettings(): StoredSettings {
  if (cache) return cache
  try {
    cache = { ...DEFAULTS, ...JSON.parse(readFileSync(file(), 'utf8')) }
  } catch {
    cache = { ...DEFAULTS }
  }
  return cache!
}

export async function updateSettings(patch: Partial<StoredSettings>): Promise<StoredSettings> {
  cache = { ...loadSettings(), ...patch }
  const snapshot = cache
  // Queued and atomic: overlapping updates (e.g. typing in a field) can't interleave or leave a
  // half-written file that would reset settings and lose the saved API key.
  await writeAtomic(file(), JSON.stringify(snapshot, null, 2))
  return snapshot
}

export async function setApiKey(key: string | null): Promise<void> {
  if (!key) return void (await updateSettings({ apiKeyEnc: undefined }))
  const enc = safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(key.trim()).toString('base64')
    : 'plain:' + Buffer.from(key.trim()).toString('base64')
  await updateSettings({ apiKeyEnc: enc })
}

export function getApiKey(): string | null {
  const enc = loadSettings().apiKeyEnc
  if (!enc) return process.env.ANTHROPIC_API_KEY ?? null
  try {
    if (enc.startsWith('plain:')) return Buffer.from(enc.slice(6), 'base64').toString('utf8')
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  } catch {
    return null
  }
}
