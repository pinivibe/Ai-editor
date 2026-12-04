import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { StyleTemplate } from '../shared/templates'
import type { Project } from '../shared/projects'
import type { UsageSummary } from '../shared/usage'
import type { FixSuggestion } from '../shared/fixes'
import type { Geometry } from '../shared/geometry'
import type { StudioClient, StudioGallery, StudioLink, StudioStatus, SyncOptions, SyncProgress, SyncResult } from '../shared/studio'
import type { Adjustments, AutoCorrectRequest, AutoCorrectResult, CullIssue, CullMark, ExportRequest, ExportResult, InterpretRequest, PaintRequest, PaintResult, InterpretResult, PhotoEdits, PhotoEntry, PreviewInfo, PointEdit } from '../shared/types'

export interface AppSettings {
  hasApiKey: boolean
  hasOpenAiKey: boolean
  model: string
  imageModel: string
  autoExport: boolean
  syncLightroom: boolean
  formats: Array<'psd' | 'tiff' | 'jpeg'>
  askPsd: boolean
  lastFolder?: string
  imageEditCost: number
}

/** A Camera Raw preview: its URL, or why there is none ("superseded" by a newer request). */
export type PreviewOutcome = { url: string } | { superseded: true } | { error: string }

export interface ExportStatus extends Partial<ExportResult> {
  photoPath: string
  state: 'queued' | 'rendering' | 'done' | 'error'
}

const api = {
  listProjects: (): Promise<Project[]> => ipcRenderer.invoke('projects-list'),
  projectForFolder: (folder: string): Promise<{ project: Project; list: Project[] }> => ipcRenderer.invoke('projects-for-folder', folder),
  updateProject: (id: string, patch: { name?: string; lastPhoto?: string }): Promise<Project[]> => ipcRenderer.invoke('projects-update', id, patch),
  removeProject: (id: string): Promise<Project[]> => ipcRenderer.invoke('projects-remove', id),
  locateProject: (id: string): Promise<{ list: Project[]; project?: Project }> => ipcRenderer.invoke('projects-locate', id),
  studioStatus: (): Promise<StudioStatus> => ipcRenderer.invoke('studio-status'),
  studioSignIn: (email: string, password: string): Promise<StudioStatus> => ipcRenderer.invoke('studio-sign-in', email, password),
  studioSignOut: (): Promise<StudioStatus> => ipcRenderer.invoke('studio-sign-out'),
  studioGalleries: (): Promise<{ galleries: StudioGallery[]; clients: StudioClient[] }> => ipcRenderer.invoke('studio-galleries'),
  studioCreateGallery: (g: {
    title: string
    clientId?: string
    newClient?: { name: string; email?: string; phone?: string }
  }): Promise<StudioGallery> => ipcRenderer.invoke('studio-create-gallery', g),
  studioGetLink: (projectId: string): Promise<StudioLink | null> => ipcRenderer.invoke('studio-get-link', projectId),
  studioSetLink: (projectId: string, g: StudioGallery | null): Promise<StudioLink | null> => ipcRenderer.invoke('studio-set-link', projectId, g),
  studioSync: (projectId: string, folder: string, opts: SyncOptions): Promise<{ link: StudioLink; result: SyncResult }> =>
    ipcRenderer.invoke('studio-sync', projectId, folder, opts),
  onStudioProgress: (cb: (p: SyncProgress) => void) => {
    const h = (_e: unknown, v: SyncProgress) => cb(v)
    ipcRenderer.on('studio-progress', h)
    return (): void => {
      ipcRenderer.removeListener('studio-progress', h)
    }
  },
  listTemplates: (): Promise<StyleTemplate[]> => ipcRenderer.invoke('templates-list'),
  saveTemplate: (t: Omit<StyleTemplate, 'id' | 'createdAt'> & { id?: string }): Promise<StyleTemplate[]> => ipcRenderer.invoke('templates-save', t),
  deleteTemplate: (id: string): Promise<StyleTemplate[]> => ipcRenderer.invoke('templates-delete', id),
  importTemplates: (): Promise<{ list: StyleTemplate[]; added: number; errors: string[] }> => ipcRenderer.invoke('templates-import'),
  exportTemplate: (id: string): Promise<string | null> => ipcRenderer.invoke('templates-export', id),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('pick-folder'),
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke('pick-files'),
  listPaths: (paths: string[]): Promise<PhotoEntry[]> => ipcRenderer.invoke('list-paths', paths),
  connectFolder: (folder: string | null): Promise<boolean> => ipcRenderer.invoke('connect-folder', folder),
  getPreview: (photoPath: string): Promise<PreviewInfo> => ipcRenderer.invoke('get-preview', photoPath),
  loadEdits: (photoPath: string, asShotKelvin?: number): Promise<PhotoEdits> => ipcRenderer.invoke('load-edits', photoPath, asShotKelvin),
  saveEdits: (photoPath: string, edits: PhotoEdits, asShotKelvin?: number): Promise<boolean> =>
    ipcRenderer.invoke('save-edits', photoPath, edits, asShotKelvin),
  interpret: (req: InterpretRequest): Promise<InterpretResult> => ipcRenderer.invoke('interpret', req),
  autoCorrect: (req: AutoCorrectRequest): Promise<AutoCorrectResult> => ipcRenderer.invoke('auto-correct', req),
  usageSummary: (): Promise<UsageSummary> => ipcRenderer.invoke('usage-summary'),
  setCulling: (marks: Array<{ key: string; mark: CullMark | null }>): Promise<void> => ipcRenderer.invoke('set-culling', marks),
  aiCull: (
    previews: Array<{ jpeg: string; path: string; note?: string }>,
    bursts: number[][] = []
  ): Promise<Array<{ stars: number; flag: 'pick' | 'reject' | 'none'; reason: string; issues: CullIssue[]; best: boolean } | null>> =>
    ipcRenderer.invoke('ai-cull', previews, bursts),
  suggestLook: (
    previewJpeg: string,
    templates: Array<{ id: string; name: string; adjustments: Partial<Adjustments> }>,
    photoPath?: string
  ): Promise<{ picks: Array<{ templateId: string; reason: string }>; custom: { name: string; adjustments: Partial<Adjustments>; explanation: string } }> =>
    ipcRenderer.invoke('suggest-look', previewJpeg, templates, photoPath),
  suggestFixes: (previewJpeg: string, photoPath?: string, geometry?: Geometry): Promise<FixSuggestion[]> =>
    ipcRenderer.invoke('suggest-fixes', previewJpeg, photoPath, geometry),
  createVirtualCopy: (key: string, edits: PhotoEdits): Promise<PhotoEntry> => ipcRenderer.invoke('create-virtual-copy', key, edits),
  removeVirtualCopy: (key: string): Promise<void> => ipcRenderer.invoke('remove-virtual-copy', key),
  paint: (req: PaintRequest): Promise<PaintResult> => ipcRenderer.invoke('paint', req),
  saveGenPng: (photoPath: string, pinId: string, dataUrl: string): Promise<string> => ipcRenderer.invoke('save-gen-png', photoPath, pinId, dataUrl),
  setOpenAiKey: (key: string | null): Promise<AppSettings> => ipcRenderer.invoke('set-openai-key', key),
  genUrl: (photoPath: string, file: string): Promise<string | null> => ipcRenderer.invoke('gen-url', photoPath, file),
  exportPhoto: (req: {
    photoPath: string
    edits: PhotoEdits
    layers: ExportRequest['layers']
    genLayers?: ExportRequest['genLayers']
    asShotKelvin?: number
    /** Also save a layered PSD (asked on Export when Settings › Ask about PSD is on). */
    withPsd?: boolean
  }): Promise<boolean> =>
    ipcRenderer.invoke('export', req),
  /** Camera Raw's rendering of a raw photo with the editor's sliders at zero (Windows + Photoshop). */
  cameraRawBase: (
    photoPath: string,
    look: { crs?: Record<string, string>; lens?: PhotoEdits['lens'] },
    width: number,
    height: number,
    asShotKelvin?: number
  ): Promise<PreviewOutcome> => ipcRenderer.invoke('camera-raw-base', photoPath, look, width, height, asShotKelvin),
  /** The exact export look of the current edits, rendered by Camera Raw at editor size. */
  trueColor: (
    req: { photoPath: string; edits: PhotoEdits; layers: ExportRequest['layers']; asShotKelvin?: number },
    width: number,
    height: number
  ): Promise<PreviewOutcome> => ipcRenderer.invoke('true-color', req, width, height),
  getSettings: (): Promise<AppSettings> => ipcRenderer.invoke('get-settings'),
  updateSettings: (patch: Partial<AppSettings>): Promise<AppSettings> => ipcRenderer.invoke('update-settings', patch),
  setApiKey: (key: string | null): Promise<AppSettings> => ipcRenderer.invoke('set-api-key', key),
  detectPhotoshop: (): Promise<{ ok: boolean; version?: string; error?: string }> => ipcRenderer.invoke('detect-photoshop'),
  showInFolder: (p: string): Promise<void> => ipcRenderer.invoke('show-in-folder', p),
  openPath: (p: string): Promise<string> => ipcRenderer.invoke('open-path', p),
  initialPaths: (): Promise<string[]> => ipcRenderer.invoke('initial-paths'),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  onLibraryChanged: (cb: (entries: PhotoEntry[]) => void) => {
    const h = (_e: unknown, v: PhotoEntry[]) => cb(v)
    ipcRenderer.on('library-changed', h)
    return (): void => {
      ipcRenderer.removeListener('library-changed', h)
    }
  },
  readyToClose: (): Promise<void> => ipcRenderer.invoke('ready-to-close'),
  onPrepareClose: (cb: () => void) => {
    const h = () => cb()
    ipcRenderer.on('prepare-close', h)
    return (): void => {
      ipcRenderer.removeListener('prepare-close', h)
    }
  },
  appVersion: (): Promise<string> => ipcRenderer.invoke('app-version'),
  onUpdateStatus: (cb: (v: { state: 'downloading' | 'ready' | 'error'; version?: string; percent?: number }) => void) => {
    const h = (_e: unknown, v: { state: 'downloading' | 'ready' | 'error'; version?: string; percent?: number }) => cb(v)
    ipcRenderer.on('update-status', h)
    return (): void => {
      ipcRenderer.removeListener('update-status', h)
    }
  },
  installUpdate: (): Promise<void> => ipcRenderer.invoke('install-update'),
  onUpdateReady: (cb: (v: { version: string }) => void) => {
    const h = (_e: unknown, v: { version: string }) => cb(v)
    ipcRenderer.on('update-ready', h)
    return (): void => {
      ipcRenderer.removeListener('update-ready', h)
    }
  },
  onExportStatus: (cb: (s: ExportStatus) => void) => {
    const h = (_e: unknown, v: ExportStatus) => cb(v)
    ipcRenderer.on('export-status', h)
    return (): void => {
      ipcRenderer.removeListener('export-status', h)
    }
  }
}

export type Api = typeof api
export type { PointEdit }

contextBridge.exposeInMainWorld('api', api)
