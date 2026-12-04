// App settings. The API key is encrypted with the Windows user account (DPAPI via safeStorage).

import { app, safeStorage } from 'electron'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DEFAULT_MODEL } from './claude'
import { writeAtomic } from './library'

export interface StoredSettings {
  apiKeyEnc?: string
  /** OpenAI key for realistic adds/replacements (image model), encrypted like the Claude key. */
  openaiKeyEnc?: string
  imageModel: string
  model: string
  /** Render into `edited/` automatically when you move on from a photo you changed. */
  autoExport: boolean
  /** Merge global edits into Lightroom .xmp sidecars next to raw files. */
  syncLightroom: boolean
  /** Formats every export writes (JPEG and/or TIFF). The PSD is only made when asked for. */
  formats: Array<'psd' | 'tiff' | 'jpeg'>
  /** Ask on Export whether to also save a layered PSD. Off: exports are JPEG only. */
  askPsd: boolean
  /** 2 once old settings that always wrote a PSD were moved to JPEG only (Pini, 2026-12-04). */
  formatsVersion?: number
  lastFolder?: string
  /** Estimated US dollars per image AI edit (OpenAI bills these per image, not per token). */
  imageEditCost: number
}

const DEFAULTS: StoredSettings = {
  model: DEFAULT_MODEL,
  imageModel: 'gpt-image-2.6-sunburst',
  autoExport: true,
  syncLightroom: true,
  formats: ['jpeg'],
  askPsd: false,
  formatsVersion: 2,
  imageEditCost: 0.2
}

const file = () => path.join(app.getPath('userData'), 'settings.json')

let cache: StoredSettings | null = null

export function loadSettings(): StoredSettings {
  if (cache) return cache
  try {
    const saved = JSON.parse(readFileSync(file(), 'utf8')) as Partial<StoredSettings>
    cache = { ...DEFAULTS, ...saved }
    // Read the version from the saved file: DEFAULTS already says 2.
    if ((saved.formatsVersion ?? 1) < 2) {
      // Exports used to write a PSD every time; now they are JPEG only unless you ask for one.
      const rest = cache!.formats.filter((f) => f !== 'psd')
      cache = { ...cache!, formats: rest.length ? rest : ['jpeg'], formatsVersion: 2 }
    }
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

const encrypt = (key: string): string =>
  safeStorage.isEncryptionAvailable()
    ? safeStorage.encryptString(key.trim()).toString('base64')
    : 'plain:' + Buffer.from(key.trim()).toString('base64')

const decrypt = (enc: string | undefined): string | null => {
  if (!enc) return null
  try {
    if (enc.startsWith('plain:')) return Buffer.from(enc.slice(6), 'base64').toString('utf8')
    return safeStorage.decryptString(Buffer.from(enc, 'base64'))
  } catch {
    return null
  }
}

export async function setApiKey(key: string | null): Promise<void> {
  await updateSettings({ apiKeyEnc: key ? encrypt(key) : undefined })
}

export function getApiKey(): string | null {
  const enc = loadSettings().apiKeyEnc
  return enc ? decrypt(enc) : (process.env.ANTHROPIC_API_KEY ?? null)
}

export async function setOpenAiKey(key: string | null): Promise<void> {
  await updateSettings({ openaiKeyEnc: key ? encrypt(key) : undefined })
}

export function getOpenAiKey(): string | null {
  const enc = loadSettings().openaiKeyEnc
  return enc ? decrypt(enc) : (process.env.OPENAI_API_KEY ?? null)
}

/** Encrypt / decrypt any other stored secret (e.g. the studio sign-in) the same way. */
export const encryptSecret = encrypt
export const decryptSecret = decrypt
