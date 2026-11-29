import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell } from 'electron'
import type { FSWatcher } from 'node:fs'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { exiftool } from 'exiftool-vendored'
import type { ExportRequest, InterpretRequest, PhotoEdits, Settings } from '../shared/types'
import { SUPPORTED_EXTENSIONS } from '../shared/types'
import { ClaudeInterpreter } from './claude'
import {
  editedDirFor,
  getPreview,
  listPaths,
  loadEdits,
  saveEdits,
  syncLightroomSidecar,
  watchFolder
} from './library'
import { detectPhotoshop, renderWithPhotoshop } from './photoshop'
import { getApiKey, loadSettings, setApiKey, updateSettings, type StoredSettings } from './settings'

protocol.registerSchemesAsPrivileged([
  { scheme: 'aiphoto', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }
])

let win: BrowserWindow | null = null
let watcher: FSWatcher | null = null
const allowedFiles = new Set<string>()

const interpreter = new ClaudeInterpreter(getApiKey, () => loadSettings().model)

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
      await queue
    }
    win?.close()
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(path.join(__dirname, '../renderer/index.html'))
}

const send = (channel: string, payload: unknown) => win?.webContents.send(channel, payload)

const publicSettings = (s: StoredSettings): Settings & Omit<StoredSettings, 'apiKeyEnc'> => {
  const { apiKeyEnc: _drop, ...rest } = s
  return { ...rest, hasApiKey: !!getApiKey() }
}

// ---------- render queue (one Photoshop job at a time) ----------

let queue: Promise<unknown> = Promise.resolve()
let busy = 0
const pending = new Map<string, ExportRequest & { asShotKelvin?: number }>()

function enqueueExport(req: ExportRequest & { asShotKelvin?: number }): void {
  const already = pending.has(req.photoPath)
  pending.set(req.photoPath, req) // newest edits win if the photo is already waiting
  send('export-status', { photoPath: req.photoPath, state: 'queued' })
  if (already) return
  queue = queue.then(async () => {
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
    }
  })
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
    if (!folder) return true
    await updateSettings({ lastFolder: folder })
    watcher = watchFolder(folder, async () => send('library-changed', await listPaths([folder])))
    return true
  })
  ipcMain.handle('get-preview', async (_e, photoPath: string) => {
    const p = await getPreview(photoPath)
    allowedFiles.add(path.resolve(p.file))
    return { ...p, url: 'aiphoto://file/' + encodeURIComponent(p.file) }
  })
  ipcMain.handle('load-edits', (_e, photoPath: string, asShotKelvin?: number) => loadEdits(photoPath, asShotKelvin))
  ipcMain.handle('save-edits', async (_e, photoPath: string, edits: PhotoEdits, asShotKelvin?: number) => {
    await saveEdits(photoPath, edits)
    if (loadSettings().syncLightroom) await syncLightroomSidecar(photoPath, edits, asShotKelvin)
    return true
  })
  ipcMain.handle('interpret', (_e, req: InterpretRequest) => interpreter.interpret(req))
  ipcMain.handle('export', (_e, req: Omit<ExportRequest, 'outputDir' | 'formats'> & { asShotKelvin?: number }) => {
    enqueueExport({ ...req, outputDir: editedDirFor(req.photoPath), formats: loadSettings().formats })
    return true
  })
  ipcMain.handle('get-settings', () => publicSettings(loadSettings()))
  ipcMain.handle('update-settings', async (_e, patch: Partial<StoredSettings>) => {
    const { apiKeyEnc: _ignored, ...safe } = patch
    return publicSettings(await updateSettings(safe))
  })
  ipcMain.handle('set-api-key', async (_e, key: string | null) => {
    await setApiKey(key)
    return publicSettings(loadSettings())
  })
  // Photos or folders passed on the command line ("Open with AI Photo Editor").
  ipcMain.handle('initial-paths', () =>
    process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && existsSync(a))
  )
  ipcMain.handle('detect-photoshop', () => detectPhotoshop())
  ipcMain.handle('show-in-folder', (_e, p: string) => shell.showItemInFolder(p))
  ipcMain.handle('open-path', (_e, p: string) => shell.openPath(p))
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
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', async () => {
  watcher?.close()
  await exiftool.end()
  if (process.platform !== 'darwin') app.quit()
})
