// Photo library: listing folders, extracting previews, and storing edits.
//
// Originals are never modified. Edit state lives in `<folder>/edited/.aiedit/<file>.json`,
// rendered files go to `<folder>/edited/`, and (optionally) Camera Raw settings are merged
// into the raw file's `.xmp` sidecar so Lightroom picks the edits up.

import { CULL_ISSUES, DEFAULT_BLEND, ZERO_ADJUSTMENTS } from '@shared/types'
import { liftColorSettings, lookExtras } from '../shared/templates'
import { copyKey, copyNumber, realPath, stateStem } from '../shared/photoKey'
import { lensSettings } from '../shared/geometry'
import { promises as fs, existsSync, watch, type FSWatcher } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { exiftool } from 'exiftool-vendored'
import {
  RAW_EXTENSIONS,
  SUPPORTED_EXTENSIONS,
  emptyEdits,
  type CullMark,
  type PhotoEdits,
  type PhotoEntry,
  type PreviewInfo
} from '../shared/types'
import { alreadyApplied, buildXmp, effectiveGlobal, mergeXmp, parseCrs, toCrsSettings } from '../shared/xmp'

export const EDITED_DIR = 'edited'
const STATE_DIR = '.aiedit'

const ext = (p: string): string => path.extname(p).slice(1).toLowerCase()
export const isRaw = (p: string): boolean => RAW_EXTENSIONS.includes(ext(p))
export const isSupported = (p: string): boolean => SUPPORTED_EXTENSIONS.includes(ext(p))

export const editedDirFor = (photoPath: string): string => path.join(path.dirname(photoPath), EDITED_DIR)
/** Where generated content (transparent full-res PNGs) for a photo is kept. */
export const genDirFor = (photoPath: string): string => path.join(editedDirFor(photoPath), STATE_DIR, 'gen')
/** Edit state for a photo key (a file path, or a virtual copy "<path>|<n>"). */
const statePathFor = (key: string): string => path.join(editedDirFor(realPath(key)), STATE_DIR, stateStem(key) + '.json')

/** Virtual copy numbers of a photo, from the state files that exist. */
async function copiesOf(file: string): Promise<number[]> {
  const dir = path.join(editedDirFor(file), STATE_DIR)
  const prefix = path.basename(file) + '.copy'
  const names = await fs.readdir(dir).catch(() => [] as string[])
  return names
    .filter((n) => n.startsWith(prefix) && n.endsWith('.json'))
    .map((n) => Number(n.slice(prefix.length, -'.json'.length)))
    .filter((n) => Number.isInteger(n) && n > 0)
    .sort((a, b) => a - b)
}

// ---------- culling (stars and flags), one small file per folder ----------

const cullFileFor = (folder: string): string => path.join(folder, EDITED_DIR, STATE_DIR, 'culling.json')

async function readCulling(folder: string): Promise<Record<string, CullMark>> {
  try {
    return JSON.parse(await fs.readFile(cullFileFor(folder), 'utf8')) as Record<string, CullMark>
  } catch {
    return {}
  }
}

const cullChains = new Map<string, Promise<unknown>>()

/** Set (or clear, with null) the stars/flag of several photos. Keys may be in different folders. */
export async function setCulling(marks: Array<{ key: string; mark: CullMark | null }>): Promise<void> {
  const byFolder = new Map<string, typeof marks>()
  for (const m of marks) {
    const folder = path.dirname(realPath(m.key))
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), m])
  }
  await Promise.all(
    [...byFolder].map(([folder, ms]) => {
      const run = (cullChains.get(folder) ?? Promise.resolve()).then(async () => {
        const all = await readCulling(folder)
        for (const { key, mark } of ms) {
          const stem = stateStem(key)
          const clean: CullMark = {}
          if (mark?.stars) clean.stars = Math.max(0, Math.min(5, Math.round(mark.stars)))
          if (mark?.flag) clean.flag = mark.flag
          if (mark?.reason) clean.reason = mark.reason
          const issues = (mark?.issues ?? []).filter((i) => (CULL_ISSUES as readonly string[]).includes(i))
          if (issues.length) clean.issues = issues
          if (mark?.burst && Number.isFinite(mark.burst)) clean.burst = Math.round(mark.burst)
          if (mark?.burst && mark.best) clean.best = true
          if (Object.keys(clean).length) all[stem] = clean
          else delete all[stem]
        }
        await writeAtomic(cullFileFor(folder), JSON.stringify(all, null, 2))
      })
      cullChains.set(folder, run.catch(() => undefined))
      return run
    })
  )
}

async function entryFor(file: string, n: number, cull: Record<string, CullMark>): Promise<PhotoEntry> {
  const key = copyKey(file, n)
  const name = path.basename(file)
  const m = cull[stateStem(key)] ?? {}
  return {
    path: key,
    name: n ? `${name} (copy ${n})` : name,
    isRaw: isRaw(file),
    edited: existsSync(statePathFor(key)),
    ...(n ? { copy: n } : {}),
    ...(m.stars ? { stars: m.stars } : {}),
    ...(m.flag ? { flag: m.flag } : {}),
    ...(m.reason ? { cullReason: m.reason } : {}),
    ...(m.issues?.length ? { cullIssues: m.issues } : {}),
    ...(m.burst ? { burst: m.burst } : {}),
    ...(m.burst && m.best ? { bestOfBurst: true } : {})
  }
}

async function entriesFor(file: string, cull: Record<string, CullMark>): Promise<PhotoEntry[]> {
  return Promise.all([0, ...(await copiesOf(file))].map((n) => entryFor(file, n, cull)))
}

export async function listFolder(folder: string): Promise<PhotoEntry[]> {
  const names = await fs.readdir(folder)
  const photos = names.filter((n) => isSupported(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const cull = await readCulling(folder)
  return (await Promise.all(photos.map((name) => entriesFor(path.join(folder, name), cull)))).flat()
}

export async function listPaths(paths: string[]): Promise<PhotoEntry[]> {
  const out: PhotoEntry[] = []
  for (const p of paths) {
    const st = await fs.stat(p).catch(() => null)
    if (!st) continue
    if (st.isDirectory()) out.push(...(await listFolder(p)))
    else if (isSupported(p)) out.push(...(await entriesFor(p, await readCulling(path.dirname(p)))))
  }
  return out
}

/** Make a virtual copy of a photo starting from the given edits. Returns its library entry. */
let copyChain: Promise<unknown> = Promise.resolve()

/** One at a time, so two quick requests never pick the same copy number. */
export function createVirtualCopy(key: string, edits: PhotoEdits): Promise<PhotoEntry> {
  const run = copyChain.then(() => createVirtualCopyNow(key, edits))
  copyChain = run.catch(() => undefined)
  return run
}

async function createVirtualCopyNow(key: string, edits: PhotoEdits): Promise<PhotoEntry> {
  const file = realPath(key)
  const taken = await copiesOf(file)
  const n = (taken[taken.length - 1] ?? 0) + 1
  await saveEdits(copyKey(file, n), edits)
  return entryFor(file, n, await readCulling(path.dirname(file)))
}

/** Remove a virtual copy (its edits). The master photo can't be removed this way. */
export async function removeVirtualCopy(key: string): Promise<void> {
  if (!copyNumber(key)) throw new Error('Only virtual copies can be removed.')
  await fs.rm(statePathFor(key), { force: true })
  await setCulling([{ key, mark: null }])
}

/** Watch a "connected" folder and report when photos are added or removed. */
export function watchFolder(folder: string, onChange: () => void): FSWatcher {
  let timer: NodeJS.Timeout | undefined
  return watch(folder, (_event, file) => {
    if (file && !isSupported(file.toString())) return
    clearTimeout(timer)
    timer = setTimeout(onChange, 400)
  })
}

// ---------- previews ----------

const cacheDir = path.join(os.tmpdir(), 'ai-editor-previews')

async function numericTag(tags: Record<string, unknown>, ...names: string[]): Promise<number | undefined> {
  for (const n of names) {
    const v = tags[n]
    if (typeof v === 'number' && Number.isFinite(v)) return v
    if (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v)) return Number(v)
  }
  return undefined
}

/**
 * Get a displayable preview. For raw files we pull the camera's embedded full-size JPEG
 * (instant, and what Lightroom shows before it renders). Bitmaps are shown directly.
 */
export async function getPreview(photoPath: string): Promise<Omit<PreviewInfo, 'url'> & { file: string }> {
  const tags = (await exiftool.read(photoPath)) as unknown as Record<string, unknown>
  const fullWidth = await numericTag(tags, 'ImageWidth', 'ExifImageWidth')
  const fullHeight = await numericTag(tags, 'ImageHeight', 'ExifImageHeight')
  const asShotKelvin = await numericTag(tags, 'ColorTempAsShot', 'WhiteBalanceTemperature', 'ColorTemperature')
  const e = ext(photoPath)
  if (['jpg', 'jpeg', 'png'].includes(e)) {
    return { file: photoPath, width: fullWidth ?? 0, height: fullHeight ?? 0, fullWidth, fullHeight }
  }
  await fs.mkdir(cacheDir, { recursive: true })
  const st = await fs.stat(photoPath)
  const key = crypto.createHash('sha1').update(photoPath + st.mtimeMs).digest('hex')
  const out = path.join(cacheDir, key + '.jpg')
  if (!existsSync(out)) {
    let extracted = false
    for (const fn of ['extractJpgFromRaw', 'extractPreview'] as const) {
      try {
        await exiftool[fn](photoPath, out)
        const s = await fs.stat(out)
        if (s.size > 10_000) {
          // Embedded previews usually lack the rotation flag; copy it so portrait shots are
          // shown (and masked) the same way Camera Raw renders them.
          await exiftool
            .write(out, {}, { writeArgs: ['-tagsFromFile', photoPath, '-Orientation', '-overwrite_original'] })
            .catch(() => undefined)
          extracted = true
          break
        }
      } catch {
        /* try next */
      }
    }
    if (!extracted) {
      // JPEG/PNG load directly. Anything else (e.g. a TIFF without an embedded preview) is
      // decoded to a JPEG preview, since the browser can't display it.
      if (['jpg', 'jpeg', 'png'].includes(ext(photoPath))) {
        return { file: photoPath, width: fullWidth ?? 0, height: fullHeight ?? 0, fullWidth, fullHeight, asShotKelvin }
      }
      const { default: sharp } = await import('sharp')
      await sharp(photoPath, { limitInputPixels: false })
        .rotate()
        .resize(4096, 4096, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 92 })
        .toFile(out)
    }
  }
  return { file: out, width: 0, height: 0, fullWidth, fullHeight, asShotKelvin }
}

// ---------- edit state (autosaved) ----------

const sidecarPathFor = (photoPath: string): string => photoPath.slice(0, -path.extname(photoPath).length) + '.xmp'

export async function loadEdits(photoPath: string, asShotKelvin?: number): Promise<PhotoEdits> {
  try {
    const raw = await fs.readFile(statePathFor(photoPath), 'utf8')
    const parsed = JSON.parse(raw) as PhotoEdits
    if (parsed.version === 1) {
      // A request that was still running when the app closed will never answer: let the
      // photographer send it again instead of leaving the pin stuck.
      parsed.points = parsed.points.map((p) => {
        let q = p.status === 'thinking' ? { ...p, status: 'error' as const, error: 'The app closed before the AI finished. Send your comment again.' } : p
        if (q.gen?.status === 'working') q = { ...q, gen: { ...q.gen, status: 'error', error: 'The app closed before the image AI finished. Try again.' } }
        // Edits saved before blending existed used tight default edges (0.4% / 2%) that left
        // visible boundaries. Converted once; a value chosen afterwards is kept.
        if (!parsed.blend && (q.feather === 0.004 || q.feather === 0.02)) q = { ...q, feather: DEFAULT_BLEND }
        return q
      })
      parsed.blend = true
      // Colour mixer / grading from an older template lived in `crs`; it has sliders now.
      const { item, adjustments } = liftColorSettings(parsed, parsed.global)
      return { ...item, global: { ...ZERO_ADJUSTMENTS, ...parsed.global, ...adjustments } }
    }
  } catch {
    /* no edits yet */
  }
  const edits = emptyEdits()
  photoPath = realPath(photoPath)
  // Start from the photographer's existing Lightroom settings, if any.
  const sidecar = sidecarPathFor(photoPath)
  if (isRaw(photoPath) && existsSync(sidecar)) {
    const xml = await fs.readFile(sidecar, 'utf8').catch(() => '')
    Object.assign(edits.global, parseCrs(xml, { isRaw: true, asShotKelvin }))
  } else if (!isRaw(photoPath) || ext(photoPath) === 'dng') {
    // Lightroom keeps DNG, JPEG and TIFF edits inside the file rather than in a sidecar.
    // A JPEG or TIFF that Lightroom or Photoshop saved already has its settings in the pixels.
    const xml = await embeddedXmp(photoPath)
    if (!alreadyApplied(xml)) Object.assign(edits.global, parseCrs(xml, { isRaw: isRaw(photoPath), asShotKelvin }))
  }
  return edits
}

/** The XMP packet embedded in a file (empty string if there is none). */
export async function embeddedXmp(file: string): Promise<string> {
  try {
    const tags = (await exiftool.readRaw(file, { readArgs: ['-XMP', '-b'] })) as Record<string, unknown>
    const v = typeof tags.XMP === 'string' ? tags.XMP : ''
    return v.startsWith('base64:') ? Buffer.from(v.slice(7), 'base64').toString('utf8') : v
  } catch {
    return ''
  }
}

const writeChains = new Map<string, Promise<void>>()
let tmpCounter = 0

/**
 * Atomic write so a crash mid-save never corrupts the edit history. Writes to the same file are
 * queued so they land in order, and each uses its own temp name so they can never collide.
 */
export function writeAtomic(file: string, data: string): Promise<void> {
  const key = path.resolve(file)
  const prev = writeChains.get(key) ?? Promise.resolve()
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp-${process.pid}-${++tmpCounter}`
      try {
        await fs.writeFile(tmp, data, 'utf8')
        await fs.rename(tmp, file)
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => undefined)
        throw err
      }
    })
  writeChains.set(key, next)
  next
    .finally(() => {
      if (writeChains.get(key) === next) writeChains.delete(key)
    })
    .catch(() => undefined)
  return next
}

export async function saveEdits(photoPath: string, edits: PhotoEdits): Promise<void> {
  await writeAtomic(statePathFor(photoPath), JSON.stringify({ ...edits, updatedAt: new Date().toISOString() }, null, 2))
}

/**
 * Merge the global adjustments into the raw file's Lightroom sidecar. The first time we
 * touch an existing sidecar we keep a backup copy, so Lightroom edits are never lost.
 */
export async function syncLightroomSidecar(photoPath: string, edits: PhotoEdits, asShotKelvin?: number): Promise<string | null> {
  // Lightroom has one sidecar per file, which belongs to the master photo, not a virtual copy.
  if (copyNumber(photoPath) || !isRaw(photoPath) || ext(photoPath) === 'dng') return null
  const sidecar = sidecarPathFor(photoPath)
  const settings = {
    ...lookExtras(edits.crs ?? {}),
    ...lensSettings(edits.lens, edits.points.some((p) => p.enabled && p.scope === 'local')),
    ...toCrsSettings(effectiveGlobal(edits), { isRaw: true, asShotKelvin })
  }
  let xml: string
  if (existsSync(sidecar)) {
    const existing = await fs.readFile(sidecar, 'utf8')
    const backup = path.join(editedDirFor(photoPath), STATE_DIR, path.basename(sidecar) + '.original')
    if (!existsSync(backup) && !existing.includes('x:xmptk="AI Photo Editor"')) {
      await fs.mkdir(path.dirname(backup), { recursive: true })
      await fs.writeFile(backup, existing, 'utf8')
    }
    // Settings an earlier template wrote and the current one doesn't have go back to what
    // Lightroom had before (from the backup), or are removed.
    const stale = (edits.crsHistory ?? []).filter((k) => !(k in settings))
    const original = existsSync(backup) ? await fs.readFile(backup, 'utf8') : ''
    const restore: Record<string, string> = {}
    for (const k of stale) {
      const v = /^\w+$/.test(k) ? new RegExp(`crs:${k}="([^"]*)"`).exec(original)?.[1] : undefined
      if (v !== undefined) restore[k] = v.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&')
    }
    xml = mergeXmp(existing, { ...restore, ...settings }, stale)
  } else {
    xml = buildXmp(settings)
  }
  await writeAtomic(sidecar, xml)
  return sidecar
}
