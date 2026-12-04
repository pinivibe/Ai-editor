import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron'
import electronUpdater from 'electron-updater'
import type { FSWatcher } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { exiftool } from 'exiftool-vendored'
import type { Adjustments, CullMark, ExportRequest, InterpretRequest, PaintRequest, PhotoEdits, Settings } from '../shared/types'
import { SUPPORTED_EXTENSIONS } from '../shared/types'
import { ClaudeInterpreter, type CullInput } from './claude'
import type { AutoCorrectRequest } from '../shared/types'
import { recordUsage, usageSummary } from './usage'
import type { Geometry } from '../shared/geometry'
import { claudeCost } from '../shared/usage'
import { realPath, stateStem } from '../shared/photoKey'
import { listProjects, locateProject, projectForFolder, removeProject, updateProject } from './projects'
import {
  editedDirFor,
  genDirFor,
  getPreview,
  isRaw,
  createVirtualCopy,
  listPaths,
  loadEdits,
  removeVirtualCopy,
  setCulling,
  saveEdits,
  syncLightroomSidecar,
  watchFolder
} from './library'
import { detectPhotoshop, renderCameraRawBase, renderTrueColor, renderWithPhotoshop } from './photoshop'
import { paintWithImageAi } from './imageAi'
import {
  createStudioGallery,
  getLink,
  listStudioGalleries,
  setLink,
  studioSignIn,
  studioSignOut,
  studioStatus,
  syncProject,
  type NewGallery
} from './studio'
import type { StudioGallery, SyncOptions } from '../shared/studio'
import { exportFormats, mergeFormats } from '../shared/exportFormats'
import { deleteTemplate, exportTemplate, importTemplates, listTemplates, saveTemplate } from './templates'
import { promises as fsp } from 'node:fs'
import { getApiKey, getOpenAiKey, loadSettings, setApiKey, setOpenAiKey, updateSettings, type StoredSettings } from './settings'

protocol.registerSchemesAsPrivileged([
  { scheme: 'aiphoto', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
])

let win: BrowserWindow | null = null
let watcher: FSWatcher | null = null
/** The folder the window is showing now. */
let connectedFolder: string | null = null
/** Set by "Restart to update": after the window has saved and closed, install and relaunch. */
let installOnClose = false
const { autoUpdater } = electronUpdater
const allowedFiles = new Set<string>()

const interpreter = new ClaudeInterpreter(getApiKey, () => loadSettings().model, (kind, model, usage, photoPath) => {
  void recordUsage({
    kind,
    model,
    photoPath,
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    cost: claudeCost(model, usage)
  })
})

function createWindow(): void {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 1000,
    minHeight: 650,
    backgroundColor: '#141416',
    title: 'AI Photo Editor',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  // Touchpad pinches zoom the photo (the app handles them), never the whole window.
  win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined)
  // Let the window flush autosaves (and queue final renders) before it closes.
  let readyToClose = false
  // Only used if the renderer never answers (e.g. it crashed).
  let closeFallback: ReturnType<typeof setTimeout> | undefined
  win.on('close', (e) => {
    if (readyToClose) return
    e.preventDefault()
    send('prepare-close', null)
    clearTimeout(closeFallback)
    closeFallback = setTimeout(() => {
      readyToClose = true
      win?.close()
    }, 10_000)
  })
  ipcMain.removeHandler('ready-to-close')
  ipcMain.handle('ready-to-close', async () => {
    clearTimeout(closeFallback)
    readyToClose = true
    if (busy > 0 || pending.size > 0) {
      // Finish renders in the background, then quit.
      win?.hide()
      dropPreviews()
      await exportsIdle()
    }
    win?.close()
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

const send = (channel: string, payload: unknown) => win?.webContents.send(channel, payload)

const publicSettings = (s: StoredSettings = loadSettings()): Settings & Omit<StoredSettings, 'apiKeyEnc' | 'openaiKeyEnc'> => {
  const { apiKeyEnc: _drop, openaiKeyEnc: _drop2, ...rest } = s
  return { ...rest, hasApiKey: !!getApiKey(), hasOpenAiKey: !!getOpenAiKey() }
}

// ---------- render queue (one Photoshop job at a time) ----------

// Photoshop runs one job at a time. Editor previews (true colour, Camera Raw base) go before
// queued exports, since someone is looking at them; exports keep their order.
type PsTask = { run: () => Promise<void>; priority: number }
const psTasks: PsTask[] = []
let psRunning = false
function psSchedule(run: () => Promise<void>, priority = 0): void {
  psTasks.push({ run, priority })
  psTasks.sort((a, b) => b.priority - a.priority) // stable: same priority keeps its order
  void psPump()
}
async function psPump(): Promise<void> {
  if (psRunning) return
  const t = psTasks.shift()
  if (!t) return
  psRunning = true
  try {
    await t.run()
  } catch {
    /* each task reports its own errors */
  } finally {
    psRunning = false
    void psPump()
  }
}
let busy = 0
const idleWaiters: Array<() => void> = []
/** Resolves once no export is queued or rendering. */
const exportsIdle = () => new Promise<void>((resolve) => (busy === 0 && pending.size === 0 ? resolve() : idleWaiters.push(resolve)))
const checkIdle = () => {
  if (busy === 0 && pending.size === 0) idleWaiters.splice(0).forEach((r) => r())
}
const pending = new Map<string, ExportRequest & { asShotKelvin?: number }>()

// Generated files referenced by queued or running renders must outlive a regeneration.
const genInUse = new Map<string, number>()
const deferredPrune = new Set<string>()
const holdGen = (r: ExportRequest) => (r.genLayers ?? []).forEach((g) => genInUse.set(g.file, (genInUse.get(g.file) ?? 0) + 1))
const releaseGen = (r: ExportRequest) => {
  for (const g of r.genLayers ?? []) {
    const n = (genInUse.get(g.file) ?? 1) - 1
    if (n > 0) genInUse.set(g.file, n)
    else {
      genInUse.delete(g.file)
      if (deferredPrune.delete(g.file)) fsp.rm(g.file, { force: true }).catch(() => undefined)
    }
  }
}

function enqueueExport(req: ExportRequest & { asShotKelvin?: number }): void {
  const already = pending.has(req.photoPath)
  const replaced = pending.get(req.photoPath)
  holdGen(req)
  if (replaced) releaseGen(replaced)
  // Newest edits win if the photo is already waiting, but a PSD asked for is still made.
  pending.set(req.photoPath, replaced ? { ...req, formats: mergeFormats(replaced.formats, req.formats) } : req)
  send('export-status', { photoPath: req.photoPath, state: 'queued' })
  if (already) return
  psSchedule(async () => {
    const job = pending.get(req.photoPath)!
    pending.delete(req.photoPath)
    send('export-status', { photoPath: job.photoPath, state: 'rendering' })
    busy++
    try {
      const result = await renderWithPhotoshop(job, job.asShotKelvin)
      send('export-status', { photoPath: job.photoPath, state: result.ok ? 'done' : 'error', ...result })
    } catch (e) {
      send('export-status', { photoPath: job.photoPath, state: 'error', error: String(e) })
    } finally {
      busy--
      releaseGen(job)
      checkIdle()
    }
  })
}

// ---------- Camera Raw previews in the editor ----------
//
// 1. Camera Raw base: each raw photo rendered once by Camera Raw with the editor's sliders at
//    zero. The live engine starts from it, so the fast preview begins from Adobe's colours.
// 2. True colour: once edits settle, the exact export render of the current edits at editor
//    size, swapped in over the fast preview.
// Both are cached by the exact settings that produced them, so revisiting is instant.

const cameraRawDir = path.join(os.tmpdir(), 'ai-editor-camera-raw')
const hashOf = (v: unknown) => crypto.createHash('sha1').update(JSON.stringify(v)).digest('hex')

/** Keep the newest `keep` files of a kind in the cache. */
async function pruneCache(prefix: string, keep: number): Promise<void> {
  const files: Array<{ file: string; t: number }> = []
  for (const f of await fsp.readdir(cameraRawDir).catch(() => [] as string[])) {
    if (!f.startsWith(prefix)) continue
    const file = path.join(cameraRawDir, f)
    const st = await fsp.stat(file).catch(() => null)
    if (st) files.push({ file, t: st.mtimeMs })
  }
  files.sort((a, b) => b.t - a.t)
  for (const { file } of files.slice(keep)) await fsp.rm(file, { force: true }).catch(() => undefined)
}

const fileUrl = (file: string) => {
  allowedFiles.add(path.resolve(file))
  return 'aiphoto://file/' + encodeURIComponent(file)
}

/** What identifies a photo's pixels: its path, its modification time and its Lightroom sidecar. */
async function sourceStamp(photoPath: string): Promise<unknown> {
  const real = realPath(photoPath)
  const st = await fsp.stat(real)
  const sidecar = real.slice(0, -path.extname(real).length) + '.xmp'
  const sc = await fsp.stat(sidecar).catch(() => null)
  return [real, st.mtimeMs, st.size, sc?.mtimeMs ?? 0]
}

type PreviewOutcome = { url: string } | { superseded: true } | { error: string }
/** The newest waiting preview request per photo and kind; older ones are answered "superseded". */
const previewWaiting = new Map<string, { resolve: (o: PreviewOutcome) => void; start: () => Promise<PreviewOutcome> }>()
const previewInFlight = new Map<string, Promise<PreviewOutcome>>()

/** Forget previews nobody will look at (the window is closing). */
function dropPreviews(): void {
  for (const w of previewWaiting.values()) w.resolve({ superseded: true })
  previewWaiting.clear()
}

function requestPreview(slot: string, out: string, render: () => Promise<{ ok: boolean; error?: string; log?: string }>): Promise<PreviewOutcome> {
  if (existsSync(out)) {
    // Touch it so pruning keeps what's in use.
    const t = new Date()
    fsp.utimes(out, t, t).catch(() => undefined)
    return Promise.resolve({ url: fileUrl(out) })
  }
  const inFlight = previewInFlight.get(out)
  if (inFlight) return inFlight
  const prev = previewWaiting.get(slot)
  return new Promise<PreviewOutcome>((resolve) => {
    const start = async (): Promise<PreviewOutcome> => {
      if (existsSync(out)) return { url: fileUrl(out) }
      await fsp.mkdir(cameraRawDir, { recursive: true })
      const r = await render().catch((e) => ({ ok: false, error: String(e) }))
      if (!r.ok) {
        await fsp.rm(out, { force: true }).catch(() => undefined)
        return { error: r.error || 'Photoshop could not render the preview.' }
      }
      return existsSync(out) ? { url: fileUrl(out) } : { error: 'Photoshop finished without writing the preview.' }
    }
    if (prev) {
      // Same photo and kind already waiting: replace it (it never started), keep its place.
      prev.resolve({ superseded: true })
      previewWaiting.set(slot, { resolve, start })
      return
    }
    previewWaiting.set(slot, { resolve, start })
    psSchedule(async () => {
      const w = previewWaiting.get(slot)
      previewWaiting.delete(slot)
      if (!w) return
      const p = w.start()
      previewInFlight.set(out, p)
      try {
        w.resolve(await p)
      } finally {
        previewInFlight.delete(out)
      }
    }, 1)
  })
}

const genStem = (photoPath: string, pinId: string): string => `${stateStem(photoPath)}-${pinId.replace(/[^\w-]/g, '')}`

/** How many generated versions of a pin are kept, so undo can bring an earlier one back. */
const GEN_VERSIONS_KEPT = 8

/** Keep only the newest few generated files for a pin. */
async function pruneGen(photoPath: string, pinId: string, keep: string): Promise<void> {
  const dir = genDirFor(photoPath)
  const stem = genStem(photoPath, pinId)
  const versions: Array<{ file: string; t: number }> = []
  for (const f of await fsp.readdir(dir).catch(() => [] as string[])) {
    const file = path.join(dir, f)
    if (!f.startsWith(stem + '-') || file === keep) continue
    const st = await fsp.stat(file).catch(() => null)
    if (st) versions.push({ file, t: st.mtimeMs })
  }
  versions.sort((a, b) => b.t - a.t)
  for (const { file } of versions.slice(GEN_VERSIONS_KEPT - 1)) {
    if (genInUse.has(file)) deferredPrune.add(file)
    else await fsp.rm(file, { force: true }).catch(() => undefined)
  }
}

const newGenFile = (photoPath: string, pinId: string): string =>
  path.join(genDirFor(photoPath), `${genStem(photoPath, pinId)}-${Date.now()}.png`)

const isInside = (file: string, dir: string): boolean => {
  const rel = path.relative(path.resolve(dir), path.resolve(file))
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

// ---------- IPC ----------

function registerIpc(): void {
  ipcMain.handle('pick-folder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], defaultPath: loadSettings().lastFolder })
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('pick-files', async () => {
    const r = await dialog.showOpenDialog(win!, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Photos', extensions: SUPPORTED_EXTENSIONS }]
    })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.handle('list-paths', async (_e, paths: string[]) => {
    const entries = await listPaths(paths)
    if (paths.length === 1) await updateSettings({ lastFolder: paths[0] })
    return entries
  })
  ipcMain.handle('connect-folder', async (_e, folder: string | null) => {
    watcher?.close()
    watcher = null
    connectedFolder = folder
    if (!folder) return true
    await updateSettings({ lastFolder: folder })
    watcher = watchFolder(folder, async () => send('library-changed', await listPaths([folder])))
    return true
  })
  ipcMain.handle('get-preview', async (_e, photoPath: string) => {
    const p = await getPreview(realPath(photoPath))
    allowedFiles.add(path.resolve(p.file))
    return { ...p, url: 'aiphoto://file/' + encodeURIComponent(p.file) }
  })
  ipcMain.handle('load-edits', (_e, photoPath: string, asShotKelvin?: number) => loadEdits(photoPath, asShotKelvin))
  ipcMain.handle('save-edits', async (_e, photoPath: string, edits: PhotoEdits, asShotKelvin?: number) => {
    await saveEdits(photoPath, edits)
    if (loadSettings().syncLightroom) await syncLightroomSidecar(photoPath, edits, asShotKelvin)
    return true
  })
  // AI_EDITOR_FAKE=1 swaps both AIs for stand-ins, for automated tests without API keys.
  const fake = process.env.AI_EDITOR_FAKE === '1'
  ipcMain.handle('interpret', (_e, req: InterpretRequest) =>
    fake && /background/i.test(req.pin.thread[req.pin.thread.length - 1]?.text ?? '')
      ? {
          scope: 'local',
          adjustments: {},
          explanation: 'Test: painting a new background.',
          needsGenerative: true,
          generative: { kind: 'paint', description: 'New background', prompt: 'a jungle', target: 'background', keep: [[req.pin.x, req.pin.y]] }
        }
      : fake
      ? {
          scope: 'local',
          adjustments: {},
          explanation: 'Test: painting a red disc.',
          needsGenerative: true,
          generative: { kind: 'paint', description: 'Red disc', prompt: 'a red disc', target: 'area', size: 0.2 }
        }
      : interpreter.interpret(req)
  )
  ipcMain.handle('auto-correct', (_e, req: AutoCorrectRequest) =>
    fake
      ? { adjustments: { ...req.measured, exposure: 0.35, temperature: 8, shadows: 20, vibrance: 10 }, explanation: 'Test: warmer and brighter.', skinBoxes: [] }
      : interpreter.autoCorrect(req)
  )
  ipcMain.handle('paint', (_e, req: PaintRequest) =>
    fake
      ? { ok: true, png: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' }
      : paintWithImageAi(req, getOpenAiKey(), loadSettings().imageModel).then((r) => {
          if (r.ok) {
            const s = loadSettings()
            void recordUsage({ kind: 'image', model: s.imageModel, photoPath: req.photoPath, inputTokens: 0, outputTokens: 0, cost: s.imageEditCost })
          }
          return r
        })
  )
  ipcMain.handle('usage-summary', () => usageSummary())
  // Restart into a downloaded update (the window saves first, through the usual close flow).
  ipcMain.handle('install-update', () => {
    installOnClose = true
    win?.close()
  })
  ipcMain.handle('set-culling', (_e, marks: Array<{ key: string; mark: CullMark | null }>) => setCulling(marks))
  ipcMain.handle('ai-cull', async (_e, previews: CullInput[], bursts: number[][] = []) =>
    fake
      ? previews.map((_p, i) => ({
          stars: (i % 5) + 1,
          flag: i % 5 === 4 ? 'pick' : i % 5 === 0 ? 'reject' : 'none',
          reason: 'Test rating.',
          issues: i % 5 === 0 ? ['eyes-closed'] : [],
          best: bursts.some((b) => b.length > 1 && b[b.length - 1] === i)
        }))
      : interpreter.cull(previews, bursts)
  )
  ipcMain.handle('suggest-look', (_e, previewJpeg: string, templates: Array<{ id: string; name: string; adjustments: Partial<Adjustments> }>, photoPath?: string) =>
    fake
      ? { picks: templates.slice(0, 1).map((t) => ({ templateId: t.id, reason: 'Test pick.' })), custom: { name: 'Test glow', adjustments: { exposure: 0.2, vibrance: 15 }, explanation: 'Test look.' } }
      : interpreter.suggestLook(previewJpeg, templates, photoPath)
  )
  ipcMain.handle('suggest-fixes', (_e, previewJpeg: string, photoPath?: string, geometry?: Geometry) =>
    fake
      ? [
          { id: 'fix-a', category: 'colour', title: 'Warm up the white balance', why: 'Test: a slight blue cast.', apply: 'whole-photo', x: 0.5, y: 0.5, adjustments: { temperature: 12 } },
          { id: 'fix-b', category: 'light', title: 'Open the shadows', why: 'Test: the shadows are heavy.', apply: 'whole-photo', x: 0.3, y: 0.7, adjustments: { shadows: 25 } },
          { id: 'fix-c', category: 'remove', title: 'Remove the spot', why: 'Test: a distracting spot.', apply: 'area', x: 0.7, y: 0.3, instruction: 'remove this spot' },
          { id: 'fix-d', category: 'crop', title: 'Straighten the horizon', why: 'Test: tilted 1°.', apply: 'crop', x: 0.5, y: 0.5, geometry: { angle: 1, crop: { left: 0, top: 0, right: 1, bottom: 1 } } }
        ]
      : interpreter.suggestFixes(previewJpeg, photoPath, geometry)
  )
  ipcMain.handle('create-virtual-copy', async (_e, key: string, edits: PhotoEdits) => {
    // Generated layers are copied too, so later edits to either version never delete the other's.
    const entry0 = { ...edits, points: [] }
    const entry = await createVirtualCopy(key, entry0)
    const copied = await Promise.all(
      edits.points.map(async (p) => {
        if (!p.gen?.file || !isInside(p.gen.file, genDirFor(key)) || !existsSync(p.gen.file)) return p
        const file = newGenFile(entry.path, p.id)
        await fsp.mkdir(path.dirname(file), { recursive: true })
        await fsp.copyFile(p.gen.file, file)
        return { ...p, gen: { ...p.gen, file } }
      })
    )
    await saveEdits(entry.path, { ...edits, points: copied })
    return entry
  })
  ipcMain.handle('remove-virtual-copy', (_e, key: string) => removeVirtualCopy(key))
  ipcMain.handle('save-gen-png', async (_e, photoPath: string, pinId: string, dataUrl: string) => {
    const file = newGenFile(photoPath, pinId)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, Buffer.from(dataUrl.replace(/^data:image\/png;base64,/, ''), 'base64'))
    await pruneGen(photoPath, pinId, file)
    return file
  })
  ipcMain.handle('set-openai-key', async (_e, key: string | null) => {
    await setOpenAiKey(key)
    return publicSettings()
  })
  ipcMain.handle('gen-url', (_e, photoPath: string, file: string) => {
    if (!isInside(file, genDirFor(photoPath)) || !existsSync(file)) return null
    allowedFiles.add(path.resolve(file))
    return 'aiphoto://file/' + encodeURIComponent(file)
  })
  ipcMain.handle('export', (_e, req: Omit<ExportRequest, 'outputDir' | 'formats'> & { asShotKelvin?: number; withPsd?: boolean }) => {
    const { withPsd, ...rest } = req
    const genLayers = (rest.genLayers ?? []).filter((g) => isInside(g.file, genDirFor(rest.photoPath)))
    const formats = exportFormats(loadSettings().formats, !!withPsd)
    enqueueExport({ ...rest, genLayers, outputDir: editedDirFor(rest.photoPath), formats })
    return true
  })
  ipcMain.handle(
    'camera-raw-base',
    async (_e, photoPath: string, look: { crs?: Record<string, string>; lens?: PhotoEdits['lens'] }, width: number, height: number, asShotKelvin?: number) => {
      if (process.platform !== 'win32' || !isRaw(realPath(photoPath))) return { error: 'unavailable' }
      if (!(width > 0 && height > 0 && width <= 20000 && height <= 20000)) return { error: 'bad size' }
      const key = hashOf(['base', 1, await sourceStamp(photoPath), look.crs ?? null, look.lens ?? null, width, height, asShotKelvin ?? null])
      const out = path.join(cameraRawDir, `base-${key}.jpg`)
      const r = await requestPreview(`base\n${realPath(photoPath)}`, out, () => renderCameraRawBase(photoPath, look, asShotKelvin, out, width, height))
      if ('url' in r) pruneCache('base-', 40).catch(() => undefined)
      return r
    }
  )
  ipcMain.handle(
    'true-color',
    async (_e, req: { photoPath: string; edits: PhotoEdits; layers: ExportRequest['layers']; asShotKelvin?: number }, width: number, height: number) => {
      if (process.platform !== 'win32') return { error: 'unavailable' }
      if (!(width > 0 && height > 0 && width <= 8000 && height <= 8000)) return { error: 'bad size' }
      // Only what changes the pixels goes into the key (not pin threads, timestamps…).
      const e = req.edits
      const pins = e.points.filter((p) => req.layers.some((l) => l.pinIds.includes(p.id))).map((p) => [p.id, p.adjustments])
      const globals = e.points.filter((p) => p.enabled && p.scope === 'global').map((p) => p.adjustments)
      const key = hashOf(['true', 1, await sourceStamp(req.photoPath), e.global, globals, pins, e.crs ?? null, e.lens ?? null, req.layers, width, height, req.asShotKelvin ?? null])
      const out = path.join(cameraRawDir, `true-${key}.jpg`)
      const r = await requestPreview(`true\n${req.photoPath}`, out, () =>
        renderTrueColor({ photoPath: req.photoPath, edits: req.edits, layers: req.layers }, req.asShotKelvin, out, width, height)
      )
      if ('url' in r) pruneCache('true-', 200).catch(() => undefined)
      return r
    }
  )
  ipcMain.handle('get-settings', () => publicSettings(loadSettings()))
  ipcMain.handle('update-settings', async (_e, patch: Partial<StoredSettings>) => {
    const { apiKeyEnc: _ignored, openaiKeyEnc: _ignored2, ...safe } = patch
    return publicSettings(await updateSettings(safe))
  })
  ipcMain.handle('set-api-key', async (_e, key: string | null) => {
    await setApiKey(key)
    return publicSettings(loadSettings())
  })
  // Photos or folders passed on the command line ("Open with AI Photo Editor").
  ipcMain.handle('initial-paths', () =>
    process.argv
      .slice(1)
      .filter((a) => !a.startsWith('-') && existsSync(a) && path.resolve(a) !== path.resolve(app.getAppPath()) && path.resolve(a) !== path.resolve(process.execPath))
      .map((a) => path.resolve(a))
  )
  ipcMain.handle('detect-photoshop', () => detectPhotoshop())
  ipcMain.handle('app-version', () => app.getVersion())
  ipcMain.handle('templates-list', () => listTemplates())
  ipcMain.handle('templates-save', (_e, t: Parameters<typeof saveTemplate>[0]) => saveTemplate(t))
  ipcMain.handle('templates-delete', (_e, id: string) => deleteTemplate(id))
  ipcMain.handle('templates-import', () => importTemplates(win!))
  ipcMain.handle('templates-export', (_e, id: string) => exportTemplate(win!, id))
  ipcMain.handle('projects-list', () => listProjects())
  ipcMain.handle('projects-for-folder', (_e, folder: string) => projectForFolder(folder))
  ipcMain.handle('projects-update', (_e, id: string, patch: { name?: string; lastPhoto?: string }) => updateProject(id, patch))
  ipcMain.handle('projects-remove', (_e, id: string) => removeProject(id))
  ipcMain.handle('projects-locate', (_e, id: string) => locateProject(win!, id))
  ipcMain.handle('studio-status', () => studioStatus())
  ipcMain.handle('studio-sign-in', (_e, email: string, password: string) => studioSignIn(email, password))
  ipcMain.handle('studio-sign-out', () => studioSignOut())
  ipcMain.handle('studio-galleries', () => listStudioGalleries())
  ipcMain.handle('studio-create-gallery', (_e, g: NewGallery) => createStudioGallery(g))
  ipcMain.handle('studio-get-link', (_e, projectId: string) => getLink(projectId))
  ipcMain.handle('studio-set-link', (_e, projectId: string, g: StudioGallery | null) => setLink(projectId, g))
  ipcMain.handle('studio-sync', async (_e, projectId: string, folder: string, opts: SyncOptions) =>
    syncProject(projectId, folder, opts, (p) => send('studio-progress', p), async () => {
      // The studio dialog may outlive the project it was opened for.
      if (connectedFolder && path.resolve(connectedFolder) === path.resolve(folder)) send('library-changed', await listPaths([folder]))
    })
  )
  ipcMain.handle('show-in-folder', (_e, p: string) => shell.showItemInFolder(p))
  ipcMain.handle('open-path', (_e, p: string) => shell.openPath(p))
}

/**
 * Updates come from this app's GitHub Releases. A new version downloads in the background and
 * installs when the app closes (after edits are saved), so nothing is interrupted.
 */
function setupAutoUpdate(): void {
  if (!app.isPackaged) return
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // Every step is shown in the app, so it's clear when a new version is on its way.
  autoUpdater.on('update-available', (info) => send('update-status', { state: 'downloading', version: info.version, percent: 0 }))
  autoUpdater.on('download-progress', (p) => send('update-status', { state: 'downloading', percent: Math.round(p.percent) }))
  autoUpdater.on('update-downloaded', (info) => {
    send('update-status', { state: 'ready', version: info.version })
    send('update-ready', { version: info.version })
  })
  autoUpdater.on('error', (e) => {
    console.warn('Update check failed', e)
    send('update-status', { state: 'error' })
  })
  const check = () => autoUpdater.checkForUpdates().catch(() => undefined)
  setTimeout(check, 5_000)
  setInterval(check, 4 * 60 * 60_000)
}

app.whenReady().then(() => {
  // Serve only files the app itself handed out (previews and photos the user opened).
  protocol.handle('aiphoto', async (request) => {
    const u = new URL(request.url)
    const file = path.resolve(decodeURIComponent(u.pathname.replace(/^\//, '')))
    if (!allowedFiles.has(file)) return new Response('Not allowed', { status: 403 })
    const res = await net.fetch(pathToFileURL(file).toString())
    // CORS header so the renderer can read pixels from the preview (canvas getImageData).
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', '*')
    return new Response(res.body, { status: res.status, headers })
  })
  registerIpc()
  createWindow()
  setupAutoUpdate()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', async () => {
  watcher?.close()
  await exiftool.end()
  if (installOnClose) {
    autoUpdater.quitAndInstall(true, true)
    return
  }
  if (process.platform !== 'darwin') app.quit()
})
