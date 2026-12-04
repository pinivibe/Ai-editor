import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ADJUSTMENT_KEYS,
  DEFAULT_BLEND,
  emptyEdits,
  type AdjustmentKey,
  type Adjustments,
  type PhotoEdits,
  type PhotoEntry,
  type PointEdit,
  type PreviewInfo,
  RAW_EXTENSIONS
} from '@shared/types'
import { realPath } from '@shared/photoKey'
import { renderPreview, type PreviewLayer } from '@shared/preview'
import { effectiveGlobal } from '@shared/xmp'
import { api, type AppSettings, type ExportStatus } from './api'
import { Filmstrip, passesFilter, type CullFilter } from './components/Filmstrip'
import { TemplatesPanel } from './components/TemplatesPanel'
import { applyTemplate, learnStyle, type StyleTemplate } from '@shared/templates'
import { DEFAULT_COPY_GROUPS, captureEdits, describeCopy, normalizeGroups, pasteEdits, type CopiedEdits, type CopyGroup } from '@shared/copyEdits'
import { CopyEditsPopover } from './components/CopyEditsPopover'
import { Viewer, type DraftState, type MaskTool } from './components/Viewer'
import { DetailView, type ZoomState } from './components/DetailView'
import { renderRegion } from './detail'
import { analyzeImage, blurryFlags, burstBatches, groupBursts, type PhotoStats } from './cullAnalysis'
import { HEAL_BAKED, RETOUCH_LABEL, RETOUCH_NOTE, RETOUCH_PRESET, discMask, healSpot, maskSum, smoothSkin, multiplyMasks, skinWeight, eyeMask, teethMask, type RetouchTool } from './retouch'
import { PinPanel, type MaskOp } from './components/PinPanel'
import { FixesPanel, type FixesState } from './components/FixesPanel'
import { Sliders } from './components/Sliders'
import { SettingsDialog } from './components/SettingsDialog'
import { CropDialog } from './components/CropDialog'
import { cropCorners, isIdentity } from '@shared/geometry'
import { ProjectsDialog } from './components/ProjectsDialog'
import { StudioDialog } from './components/StudioDialog'
import type { Project } from '@shared/projects'
import type { CullFlag, CullMark } from '@shared/types'
import { autoColorPhoto } from './autoColorRun'
import { emptyHistory, normalizeRestored, record as recordHistory, redo as redoHistory, undo as undoHistory, type EditHistory } from '@shared/history'
import { adjustGenImage, areaMask, backgroundMask, boxAreaMask, compositePaint, maskCoverage, regionMask, growMask, patchLayers, preparePaintCrop, type PaintOverlay } from './generative'
import { annotatedJpeg, blendMask, exportMaskPng, featherMask, resampleMask, loadImage, maskOverlayJpeg, maskToPng, multiplyMaskPngs, pngToMask, toCanvas } from './imageUtils'
import { masksOverlap, planLayers } from '@shared/layers'
import { radialMask, segment, segmentAt, segmentSubjects, warmUp } from './sam'
import { addJob, createLimiter, quoteComment, removeJob, type AiBusy, type AiJobKind } from './aiJobs'
import { buildSelection, describeSelection, refine } from './selection'
import { brushStroke, coverage, invertMask, subtractMask, unionMasks } from '@shared/maskOps'
import { distanceFrom } from '@shared/blend'
import { AUTO_EXPORT_SETTLE_MS, keyedDebounce } from '@shared/settle'
import { Icon } from './components/Icons'

const WORKING_EDGE = 2048
const PROXY_EDGE = 640
const uid = () => Math.random().toString(36).slice(2, 10)
const now = () => new Date().toISOString()

const onWindows = typeof navigator !== 'undefined' && /Windows/.test(navigator.userAgent)
const isRawFile = (p: string) => RAW_EXTENSIONS.includes((realPath(p).split('.').pop() ?? '').toLowerCase())

interface Loaded {
  path: string
  info: PreviewInfo
  canvas: HTMLCanvasElement
  base: ImageData
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [photos, setPhotos] = useState<PhotoEntry[]>([])
  const [index, setIndex] = useState(-1)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const loadedRef = useRef<Loaded | null>(null)
  const [update, setUpdate] = useState<{ state: 'downloading' | 'ready' | 'error'; version?: string; percent?: number } | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)
  loadedRef.current = loaded
  const [loadError, setLoadError] = useState<string | null>(null)
  const [edits, setEdits] = useState<PhotoEdits | null>(null)
  const [rendered, setRendered] = useState<ImageData | null>(null)
  /** The true-colour render is on screen (see "true colour" below). */
  const holdTrue = useRef(false)
  /** Bumped to re-run the fast preview with nothing else changed. */
  const [fastTick, setFastTick] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<DraftState | null>(null)
  const [showMask, setShowMask] = useState(false)
  // Editing a pin's selection by hand.
  const [maskTool, setMaskTool] = useState<MaskTool | null>(null)
  const [maskBrush, setMaskBrush] = useState(0.03)
  const [autoMask, setAutoMask] = useState(true)
  const [maskBusy, setMaskBusy] = useState(false)
  // Brush-to-select: paint the area, a prompt box opens beside it, and the paint is the mask.
  const [paintSel, setPaintSel] = useState(false)
  const [paintSize, setPaintSize] = useState(0.025)
  const paintStroke = useRef<{ mask: Float32Array; last: { x: number; y: number }; raf: number } | null>(null)
  /** The selection while a brush stroke is under way (drawn live, committed on release). */
  const [liveMask, setLiveMask] = useState<Float32Array | null>(null)
  // Right panel: whole-photo look, point edits, or saved looks (templates).
  const [sideTab, setSideTab] = useState<'photo' | 'edits' | 'looks'>('photo')
  useEffect(() => {
    if (selectedId) setSideTab('edits')
  }, [selectedId])
  const [showOriginal, setShowOriginal] = useState(false)
  // A look being tried on (hovered or browsed with the arrow keys in Looks). Only the preview
  // shows it: the photo's saved edits don't change until it is applied.
  const [previewLook, setPreviewLook] = useState<{ path: string; t: StyleTemplate } | null>(null)
  const previewLookRef = useRef(previewLook)
  previewLookRef.current = previewLook
  // Hide the pin bubbles to see the photo clean (H). Remembered between sessions.
  const [hidePins, setHidePinsState] = useState(() => {
    try {
      return localStorage.getItem('hidePins') === '1'
    } catch {
      return false
    }
  })
  const setHidePins = (v: boolean) => {
    setHidePinsState(v)
    try {
      localStorage.setItem('hidePins', v ? '1' : '0')
    } catch {
      /* not remembered */
    }
  }
  const [showSettings, setShowSettings] = useState(false)
  const [connected, setConnected] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved')
  const [exportStatus, setExportStatus] = useState<Record<string, ExportStatus>>({})
  const [toast, setToast] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [maskVersion, setMaskVersion] = useState(0)

  // Per-photo state that must survive switching photos while AI work is in flight.
  const editsByPath = useRef(new Map<string, PhotoEdits>())
  const infoByPath = useRef(new Map<string, PreviewInfo & { workW: number; workH: number }>())
  const masksByPath = useRef(new Map<string, Map<string, Float32Array>>())
  /** The maskPng each in-memory mask was made from, so undo / redo can bring back older selections. */
  const maskSrc = useRef(new Map<string, string>())
  const draftMask = useRef<Promise<{ masks: Float32Array[]; pick: number; fallback: boolean }> | null>(null)
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const dirty = useRef(new Set<string>())
  // Automatic export: once a photo's edits have been still for a few seconds, its PSD and JPEG
  // are rendered into the edited folder, without waiting for a move to another photo.
  const autoExportTimer = useRef<ReturnType<typeof keyedDebounce> | null>(null)
  const currentPath = useRef<string | null>(null)
  const worker = useRef<Worker | null>(null)
  const jobId = useRef(0)

  const flash = useCallback((msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((t) => (t === msg ? null : t)), 5000)
  }, [])

  // ---------- background AI work ----------
  // Every AI job belongs to one photo and keeps running when another photo is opened. Its result
  // lands on (and autosaves to) its own photo; the filmstrip shows which photos are busy, and a
  // small notice says when a job finishes on a photo that isn't open.
  const [aiBusy, setAiBusy] = useState<AiBusy>({})
  const aiBusyRef = useRef<AiBusy>({})
  /** Photos whose AI results came in while another photo was open (cleared when opened). */
  const [aiFresh, setAiFresh] = useState<Set<string>>(new Set())
  const [notices, setNotices] = useState<Array<{ id: number; path: string; text: string; ok: boolean; pinId?: string }>>([])
  const noticeSeq = useRef(0)
  const photosRef = useRef<PhotoEntry[]>([])
  photosRef.current = photos
  const dismissNotice = useCallback((id: number) => setNotices((ns) => ns.filter((n) => n.id !== id)), [])
  const trackAi = useCallback(
    async <T,>(path: string, kind: AiJobKind, work: () => Promise<T>, finished: (r: T) => { ok: boolean; text: string; pinId?: string } | null) => {
      aiBusyRef.current = addJob(aiBusyRef.current, path, kind)
      setAiBusy(aiBusyRef.current)
      let result: T | undefined
      let failed = false
      try {
        result = await work()
      } catch (err) {
        failed = true
        throw err
      } finally {
        aiBusyRef.current = removeJob(aiBusyRef.current, path, kind)
        setAiBusy(aiBusyRef.current)
        // Only a photo that isn't open needs telling: the open one shows its result already.
        const outcome = failed ? { ok: false, text: 'An AI edit failed' } : finished(result as T)
        if (outcome && currentPath.current !== path) {
          const name = photosRef.current.find((p) => p.path === path)?.name ?? path.split(/[\\/]/).pop() ?? path
          const id = ++noticeSeq.current
          setNotices((ns) => [...ns.slice(-2), { id, path, text: `${outcome.text} on ${name}`, ok: outcome.ok, pinId: outcome.pinId }])
          setTimeout(() => setNotices((ns) => ns.filter((n) => n.id !== id)), outcome.ok ? 8000 : 15000)
          if (outcome.ok) setAiFresh((f) => new Set(f).add(path))
        }
      }
      return result as T
    },
    []
  )
  /** At most three image AI requests at once, across all photos; the rest wait their turn. */
  const paintQueue = useRef(createLimiter(3))

  useEffect(() => {
    api.getSettings().then((s) => {
      setSettings(s)
      if (!s.hasApiKey) setShowSettings(true)
    })
    warmUp()
    worker.current = new Worker(new URL('./previewWorker.ts', import.meta.url), { type: 'module' })
    const offLib = api.onLibraryChanged((entries) => reconcileRef.current(entries))
    const offExp = api.onExportStatus((s) => {
      setExportStatus((prev) => ({ ...prev, [s.photoPath]: s }))
      if (s.state === 'error') flash(`Export failed: ${s.error ?? 'unknown error'}`)
      // Surface render warnings (rotated Lightroom crop, 8-bit Camera Raw output).
      const warn = s.state === 'done' ? s.log?.split(' | ').find((l) => /rotated|8-bit/.test(l)) : undefined
      if (warn) flash(warn)
    })
    const offUpd = api.onUpdateStatus((u) =>
      setUpdate((prev) => (u.state === 'error' ? (prev?.state === 'ready' ? prev : null) : { ...prev, ...u, version: u.version ?? prev?.version }))
    )
    return () => {
      offLib()
      offExp()
      offUpd()
      worker.current?.terminate()
    }
  }, [flash])

  // ---------- autosave ----------

  const saveNow = useCallback(
    async (path: string) => {
      clearTimeout(saveTimers.current.get(path))
      saveTimers.current.delete(path)
      const e = editsByPath.current.get(path)
      if (!e) return
      try {
        await api.saveEdits(path, e, infoByPath.current.get(path)?.asShotKelvin)
        autoExportTimer.current?.schedule(path)
        setPhotos((ps) => ps.map((p) => (p.path === path && !p.edited ? { ...p, edited: true } : p)))
        if (!saveTimers.current.size) setSaveState('saved')
      } catch (err) {
        setSaveState('error')
        flash(`Could not save edits: ${String(err)}`)
      }
    },
    [flash]
  )

  const persist = useCallback(
    (path: string) => {
      clearTimeout(saveTimers.current.get(path))
      setSaveState('saving')
      saveTimers.current.set(
        path,
        setTimeout(() => saveNow(path), 250)
      )
    },
    [saveNow]
  )

  // Undo / redo per photo (see shared/history).
  const historyByPath = useRef(new Map<string, EditHistory>())
  const historyEpoch = useRef(new Map<string, number>())
  const epochOf = (path: string) => historyEpoch.current.get(path) ?? 0
  const [historyTick, setHistoryTick] = useState(0)

  /** The one way edits change: updates memory, records undo, marks dirty and autosaves. */
  const mutate = useCallback(
    (path: string, fn: (e: PhotoEdits) => PhotoEdits, opts?: { fold?: boolean }) => {
      const prev = editsByPath.current.get(path) ?? emptyEdits()
      const next = { ...fn(prev), updatedAt: now() }
      const h = historyByPath.current.get(path) ?? emptyHistory()
      // `fold`: a result that finishes a step already recorded (one undo for the whole step).
      const h2 = opts?.fold ? h : recordHistory(h, prev, Date.now())
      if (h2 !== h) {
        historyByPath.current.set(path, h2)
        if (h.past.length !== h2.past.length || h.future.length !== h2.future.length) setHistoryTick((t) => t + 1)
      }
      editsByPath.current.set(path, next)
      dirty.current.add(path)
      if (currentPath.current === path) setEdits(next)
      persist(path)
    },
    [persist]
  )

  /** Go one step back (or forward) in the photo's edits; the result autosaves like any change. */
  const stepHistory = useCallback(
    async (path: string, dir: 'undo' | 'redo') => {
      const cur = editsByPath.current.get(path)
      const h = historyByPath.current.get(path)
      if (!cur || !h) return
      const r = dir === 'undo' ? undoHistory(h, cur) : redoHistory(h, cur)
      if (!r) return
      historyByPath.current.set(path, r.h)
      setHistoryTick((t) => t + 1)
      // Answers still on their way belong to the state being left: drop them.
      historyEpoch.current.set(path, epochOf(path) + 1)
      // Camera Raw keys ever written stay listed, so autosave can take them out of the sidecar.
      const crsHistory = [...new Set([...(cur.crsHistory ?? []), ...Object.keys(cur.crs ?? {}), ...(r.edits.crsHistory ?? [])])]
      const next = { ...normalizeRestored(r.edits), crsHistory: crsHistory.length ? crsHistory : undefined, updatedAt: now() }
      editsByPath.current.set(path, next)
      dirty.current.add(path)
      // Pins brought back need their selection masks again.
      const info = infoByPath.current.get(path)
      const maskMap = masksByPath.current.get(path)
      if (info && maskMap) {
        let changed = false
        for (const p of next.points) {
          const k = `${path}\n${p.id}`
          if (p.maskPng && (!maskMap.has(p.id) || maskSrc.current.get(k) !== p.maskPng)) {
            maskMap.set(p.id, await pngToMask(p.maskPng, info.workW, info.workH))
            maskSrc.current.set(k, p.maskPng)
            changed = true
          }
        }
        if (changed) setMaskVersion((v) => v + 1)
      }
      if (currentPath.current === path) {
        setEdits(next)
        setSelectedId((id) => (id && next.points.some((p) => p.id === id) ? id : null))
      }
      persist(path)
    },
    [persist]
  )

  const updatePin = useCallback(
    (path: string, id: string, fn: (p: PointEdit) => PointEdit) =>
      mutate(path, (e) => ({ ...e, points: e.points.map((p) => (p.id === id ? fn(p) : p)) })),
    [mutate]
  )

  // ---------- export to edited/ ----------

  /**
   * The masked layers Photoshop stacks over the base render (see shared/layers.ts), with masks
   * at `maskW` x `maskH`. Used by the export and by the true-colour preview, so both match.
   */
  const buildLayers = useCallback(async (path: string, e: PhotoEdits, info: PreviewInfo & { workW: number; workH: number }, maskW: number, maskH: number) => {
    const fullW = maskW
    const fullH = maskH
    const pins = e.points.filter((p) => p.enabled && p.scope === 'local' && p.maskPng && Object.values(p.adjustments).some((v) => v))
    const exportMasks = new Map<string, string>()
    for (const p of pins) exportMasks.set(p.id, await exportMaskPng(p.maskPng!, p.feather, fullW, fullH))
    const previewMasks = masksByPath.current.get(path)
    // Overlaps are judged on the blended masks: two nearby selections whose fades meet need
    // a combined layer there, as in the preview.
    const blended = new Map<string, Float32Array>()
    for (const p of pins) {
      const m = previewMasks?.get(p.id)
      if (m) blended.set(p.id, blendMask(m, info.workW, info.workH, p.feather))
    }
    const overlaps = (a: string, b: string) => {
      const ma = blended.get(a)
      const mb = blended.get(b)
      return !!ma && !!mb && masksOverlap(ma, mb)
    }
    const label = (id: string) => {
      const i = e.points.findIndex((p) => p.id === id)
      return `${i + 1}. ${(e.points[i]?.thread.find((m) => m.role === 'user')?.text ?? 'Point edit').slice(0, 50)}`
    }
    const layers = []
    for (const plan of planLayers(pins.map((p) => p.id), overlaps)) {
      const masks = plan.pinIds.map((id) => exportMasks.get(id)!)
      layers.push({
        pinIds: plan.pinIds,
        maskPng: masks.length === 1 ? masks[0] : await multiplyMaskPngs(masks),
        name: plan.pinIds.length === 1 ? label(plan.pinIds[0]) : `Overlap of ${plan.pinIds.map((id) => label(id).split('.')[0]).join(' + ')}`
      })
    }
    return layers
  }, [])

  const exportSeq = useRef(new Map<string, number>())
  // A PSD asked for on Export survives a newer export of the same photo (e.g. the automatic one)
  // that takes over while masks are still being prepared.
  const psdWanted = useRef(new Set<string>())
  const exportPhoto = useCallback(
    async (path: string, quiet = false, withPsd = false) => {
      // Mask preparation is async: a newer export for the same photo must win even if this
      // one finishes preparing later.
      const seq = (exportSeq.current.get(path) ?? 0) + 1
      exportSeq.current.set(path, seq)
      if (withPsd) psdWanted.current.add(path)
      const e = editsByPath.current.get(path)
      const info = infoByPath.current.get(path)
      if (!e || !info) return
      const fullW = info.fullWidth ?? info.workW
      const fullH = info.fullHeight ?? info.workH
      const layers = await buildLayers(path, e, info, fullW, fullH)
      const previewMasks = masksByPath.current.get(path)
      // Edits made while the masks were prepared stay dirty, so they get their own render.
      if (exportSeq.current.get(path) !== seq) return
      if (editsByPath.current.get(path) === e) dirty.current.delete(path)
      const look = effectiveGlobal(e)
      const genLayers = []
      const featherFor = (q: PointEdit) => {
        const m = previewMasks?.get(q.id)
        return m ? blendMask(m, info.workW, info.workH, q.feather) : undefined
      }
      for (const [i, p] of e.points.entries()) {
        if (!p.enabled || p.gen?.status !== 'ready' || !p.gen.file) continue
        let file = p.gen.file
        const fix = patchLayers(e.points, p, look, featherFor)
        const url = fix ? await api.genUrl(path, file) : null
        if (fix && url) {
          // Match the patch to edits made after it was painted, at full resolution.
          file = await api.saveGenPng(path, `${p.id}-look`, await adjustGenImage(url, fix, fullW, fullH, info.workW, info.workH))
        }
        genLayers.push({ file, name: `${i + 1}. ${p.gen.description}`.slice(0, 60) })
      }
      if (exportSeq.current.get(path) !== seq) return
      const psd = psdWanted.current.delete(path)
      await api.exportPhoto({ photoPath: path, edits: e, layers, genLayers, asShotKelvin: info.asShotKelvin, withPsd: psd })
      if (!quiet) flash(psd ? 'Rendering the full-quality JPEG and PSD into the edited folder…' : 'Rendering a full-quality JPEG into the edited folder…')
    },
    [flash, buildLayers]
  )

  const autoExportRef = useRef(false)
  autoExportRef.current = !!settings?.autoExport
  const exportPhotoRef = useRef(exportPhoto)
  exportPhotoRef.current = exportPhoto
  if (!autoExportTimer.current) {
    autoExportTimer.current = keyedDebounce(AUTO_EXPORT_SETTLE_MS, (path) => {
      // Already rendered (moved away, or a background job exported it) or turned off: nothing to do.
      if (!autoExportRef.current || !dirty.current.has(path)) return
      exportPhotoRef.current(path, true).catch(() => undefined)
    })
  }

  // ---------- loading photos ----------

  // When a connected folder changes, keep the same photo selected (by path), or open the
  // nearest one if it was removed.
  const reconcileRef = useRef<(entries: PhotoEntry[]) => void>(() => undefined)

  /** Size of each photo's full-resolution preview, once loaded. */
  const [fullDims, setFullDims] = useState<Record<string, { w: number; h: number }>>({})
  const fullImages = useRef(new Map<string, Promise<HTMLImageElement>>())
  /** Keep a full-resolution preview for the close-up view (only the last few: they're large). */
  const keepFullImage = (key: string, p: Promise<HTMLImageElement>) => {
    fullImages.current.delete(key)
    fullImages.current.set(key, p)
    while (fullImages.current.size > 8) fullImages.current.delete(fullImages.current.keys().next().value!)
  }

  // ---------- Camera Raw colours in the editor ----------
  //
  // Raw photos: the live engine starts from Camera Raw's own rendering (every editor slider at
  // zero) instead of the camera's embedded JPEG, so even the fast preview begins from Adobe's
  // colours. The embedded JPEG shows first; Camera Raw's swaps in when ready (cached after).

  /** The Camera Raw base each photo is using, and the look (template profile, lens fixes) it was rendered for. */
  const baseApplied = useRef(new Map<string, { key: string; url: string }>())
  const baseRequested = useRef(new Map<string, string>())
  /** Photoshop failed: don't keep asking until this time. */
  const psDownUntil = useRef(0)
  const baseLookKey = (e: PhotoEdits) => JSON.stringify([e.crs ?? null, e.lens ?? null])

  /** Swap a photo's working image for Camera Raw's base, keeping the exact same size. */
  const swapBase = useCallback(async (path: string, url: string, key: string) => {
    const img = await loadImage(url)
    const info = infoByPath.current.get(path)
    if (!info) return
    const canvas = document.createElement('canvas')
    canvas.width = info.workW
    canvas.height = info.workH
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const base = ctx.getImageData(0, 0, canvas.width, canvas.height)
    baseApplied.current.set(path, { key, url })
    const next = { ...info, url }
    infoByPath.current.set(path, next)
    keepFullImage(path, Promise.resolve(img))
    const cur = loadedRef.current
    if (cur?.path === path) setLoaded({ path, info: next, canvas, base })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** Ask for (or reuse) the Camera Raw base of a raw photo; swaps it in when it arrives. */
  const ensureBase = useCallback(
    (path: string, e: PhotoEdits, width: number, height: number, asShotKelvin?: number) => {
      if (!onWindows || !isRawFile(path) || Date.now() < psDownUntil.current) return null
      const key = baseLookKey(e)
      if (baseApplied.current.get(path)?.key === key || baseRequested.current.get(path) === key) return null
      baseRequested.current.set(path, key)
      const req = api.cameraRawBase(path, { crs: e.crs, lens: e.lens }, width, height, asShotKelvin)
      req
        .then(async (r) => {
          if (baseRequested.current.get(path) === key) baseRequested.current.delete(path)
          if ('url' in r) {
            // Only if it's still the look the photo has.
            const now = editsByPath.current.get(path)
            if (!now || baseLookKey(now) === key) await swapBase(path, r.url, key)
          } else if ('error' in r && r.error !== 'unavailable') psDownUntil.current = Date.now() + 5 * 60_000
        })
        .catch(() => baseRequested.current.delete(path))
      return { key, req }
    },
    [swapBase]
  )

  /** Load a photo's preview, edits and masks into memory (used to open it, or to work on it in the background). */
  const prepare = useCallback(async (path: string) => {
    const info0 = await api.getPreview(path)
    // Already have Camera Raw's base for this photo: start from it straight away.
    const applied = baseApplied.current.get(path)
    let info = applied ? { ...info0, url: applied.url } : info0
    let img = await loadImage(info.url).catch(() => null)
    if (!img) {
      baseApplied.current.delete(path)
      info = info0
      img = await loadImage(info.url)
    }
    // The close-up view uses this same full-size image, so zooming in never waits to load it again.
    keepFullImage(path, Promise.resolve(img))
    setFullDims((d) => (d[path]?.w === img.naturalWidth && d[path]?.h === img.naturalHeight ? d : { ...d, [path]: { w: img.naturalWidth, h: img.naturalHeight } }))
    const canvas = toCanvas(img, WORKING_EDGE)
    let base = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    const full = {
      ...info,
      fullWidth: info.fullWidth ?? img.naturalWidth,
      fullHeight: info.fullHeight ?? img.naturalHeight,
      workW: canvas.width,
      workH: canvas.height
    }
    infoByPath.current.set(path, full)
    let e = editsByPath.current.get(path)
    if (!e) {
      e = await api.loadEdits(path, info.asShotKelvin)
      if (!editsByPath.current.has(path)) editsByPath.current.set(path, e)
      e = editsByPath.current.get(path)!
    }
    // Camera Raw base: if it's already rendered (cached), use it before showing anything, so
    // the photo doesn't change colour a moment after opening. Otherwise it swaps in later.
    const asked = ensureBase(path, e, img.naturalWidth, img.naturalHeight, info.asShotKelvin)
    if (asked) {
      const quick = await Promise.race([asked.req, new Promise<null>((r) => setTimeout(() => r(null), 150))]).catch(() => null)
      if (quick && 'url' in quick) {
        const cr = await loadImage(quick.url).catch(() => null)
        if (cr && cr.naturalWidth === img.naturalWidth && cr.naturalHeight === img.naturalHeight) {
          const ctx = canvas.getContext('2d')!
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(cr, 0, 0, canvas.width, canvas.height)
          base = ctx.getImageData(0, 0, canvas.width, canvas.height)
          full.url = quick.url
          baseApplied.current.set(path, { key: asked.key, url: quick.url })
          keepFullImage(path, Promise.resolve(cr))
        }
      }
    }
    // Decode stored masks at working resolution.
    const maskMap = masksByPath.current.get(path) ?? new Map<string, Float32Array>()
    for (const p of e.points) {
      if (p.maskPng && !maskMap.has(p.id)) {
        maskMap.set(p.id, await pngToMask(p.maskPng, canvas.width, canvas.height))
        maskSrc.current.set(`${path}\n${p.id}`, p.maskPng)
      }
    }
    masksByPath.current.set(path, maskMap)
    return { full, canvas, base, e }
  }, [ensureBase])

  const openIndex = useCallback(
    async (i: number, list = photos) => {
      const photo = list[i]
      if (!photo) return
      const prevPath = currentPath.current
      if (prevPath && prevPath !== photo.path && dirty.current.has(prevPath) && settings?.autoExport) {
        exportPhoto(prevPath, true).catch(() => undefined)
      }
      currentPath.current = photo.path
      setIndex(i)
      // Results that came in while away are seen now.
      setAiFresh((f) => {
        if (!f.has(photo.path)) return f
        const n = new Set(f)
        n.delete(photo.path)
        return n
      })
      setNotices((ns) => (ns.some((n) => n.path === photo.path) ? ns.filter((n) => n.path !== photo.path) : ns))
      setSelectedId(null)
      setDraft(null)
      setShowMask(false)
      setLoadError(null)
      setRendered(null)
      try {
        const { full, canvas, base, e } = await prepare(photo.path)
        if (currentPath.current !== photo.path) return
        setLoaded({ path: photo.path, info: full, canvas, base })
        setEdits(e)
      } catch (err) {
        if (currentPath.current === photo.path) setLoadError(String(err))
      }
    },
    [photos, settings?.autoExport, exportPhoto, prepare]
  )

  reconcileRef.current = (entries: PhotoEntry[]) => {
    setPhotos(entries)
    const cur = currentPath.current
    const i = cur ? entries.findIndex((p) => p.path === cur) : -1
    if (i >= 0) setIndex(i)
    else if (entries.length) openIndex(Math.min(Math.max(index, 0), entries.length - 1), entries)
    else {
      currentPath.current = null
      setIndex(-1)
      setLoaded(null)
      setEdits(null)
    }
  }

  const openPaths = useCallback(
    async (paths: string[], watch: string | null = null) => {
      if (!paths.length) return
      const entries = await api.listPaths(paths)
      if (!entries.length) {
        flash('No supported photos found there.')
        return
      }
      setPhotos(entries)
      await api.connectFolder(watch)
      setConnected(watch)
      openIndex(0, entries)
    },
    [flash, openIndex]
  )

  // ---------- projects ----------
  // Work happens in connected folders ("projects"), remembered across launches.
  const [projects, setProjects] = useState<Project[]>([])
  const [project, setProject] = useState<Project | null>(null)
  const [showProjects, setShowProjects] = useState(false)
  const [showStudio, setShowStudio] = useState(false)

  const openProject = useCallback(
    async (p: Project) => {
      if (p.missing) return
      const entries = await api.listPaths([p.folder])
      const { project: fresh, list } = await api.projectForFolder(p.folder)
      setProjects(list)
      setProject(fresh)
      setShowProjects(false)
      await api.connectFolder(p.folder)
      setConnected(p.folder)
      setPhotos(entries)
      if (!entries.length) {
        currentPath.current = null
        setIndex(-1)
        setLoaded(null)
        setEdits(null)
        flash(`“${fresh.name}” has no photos yet. New ones appear here as soon as they're added to the folder.`)
        return
      }
      const last = fresh.lastPhoto ? entries.findIndex((e) => e.path === fresh.lastPhoto) : -1
      openIndex(last >= 0 ? last : 0, entries)
    },
    [flash, openIndex]
  )

  const addProject = useCallback(async () => {
    const f = await api.pickFolder()
    if (!f) return
    const { project: p } = await api.projectForFolder(f)
    await openProject(p)
  }, [openProject])

  const locateProject = useCallback(
    async (p: Project) => {
      const r = await api.locateProject(p.id)
      setProjects(r.list)
      if (r.project && !r.project.missing) await openProject(r.project)
    },
    [openProject]
  )

  // Remember the open photo, so the project reopens right where you left it.
  const currentPhotoPath = photos[index]?.path
  useEffect(() => {
    if (project && currentPhotoPath && currentPhotoPath !== project.lastPhoto) {
      setProject((p) => (p ? { ...p, lastPhoto: currentPhotoPath } : p))
      api.updateProject(project.id, { lastPhoto: currentPhotoPath }).catch(() => undefined)
    }
  }, [project, currentPhotoPath])

  // Open whatever was passed on the command line, else reopen the last project.
  const booted = useRef(false)
  useEffect(() => {
    if (booted.current || !settings) return
    booted.current = true
    ;(async () => {
      const paths = await api.initialPaths()
      if (paths.length === 1 && !/\.[a-z0-9]{2,5}$/i.test(paths[0])) {
        const { project: p } = await api.projectForFolder(paths[0])
        return openProject(p)
      }
      if (paths.length) return openPaths(paths)
      const list = await api.listProjects()
      setProjects(list)
      if (list[0] && !list[0].missing) await openProject(list[0])
      else setShowProjects(true)
    })().catch(() => setShowProjects(true))
  }, [settings, openPaths, openProject])

  // ---------- preview rendering ----------

  /** The edits the preview shows: the photo's own, or with a look being tried on. */
  const shownEdits = useMemo(() => {
    if (!edits || !loaded || !previewLook || previewLook.path !== loaded.path) return edits
    return { ...edits, global: applyTemplate(edits, previewLook.t).global }
  }, [edits, loaded, previewLook])

  const featheredMasks = useMemo(() => {
    const out = new Map<string, Float32Array>()
    if (!loaded || !edits) return out
    const raw = masksByPath.current.get(loaded.path)
    for (const p of edits.points) {
      const m = raw?.get(p.id)
      if (m && p.scope === 'local') out.set(p.id, blendMask(m, loaded.canvas.width, loaded.canvas.height, p.feather))
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, edits?.points.map((p) => `${p.id}:${p.feather}:${p.scope}`).join('|'), maskVersion])

  // Fast low-res proxy for dragging. Rebuilt per photo; masks are resampled to match.
  const proxy = useMemo(() => {
    if (!loaded) return null
    const c = toCanvas(loaded.canvas, PROXY_EDGE)
    return { w: c.width, h: c.height, base: c.getContext('2d')!.getImageData(0, 0, c.width, c.height) }
  }, [loaded])

  const proxyMasks = useMemo(() => {
    const out = new Map<string, Float32Array>()
    if (!loaded || !proxy) return out
    for (const [id, m] of featheredMasks) out.set(id, resampleMask(m, loaded.canvas.width, loaded.canvas.height, proxy.w, proxy.h))
    return out
  }, [loaded, proxy, featheredMasks])

  // Quality of the live preview: 'proxy' while the user is changing things, 'full' once they pause.
  const [quality, setQuality] = useState<'proxy' | 'full'>('full')
  const qualityTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const bumpQuality = useCallback(() => {
    setQuality('proxy')
    clearTimeout(qualityTimer.current)
    qualityTimer.current = setTimeout(() => setQuality('full'), 200)
  }, [])

  // Worker pipeline: one job in flight, only the newest request waits behind it, and every
  // finished frame is shown (the old code dropped frames until the user stopped dragging).
  const pending = useRef<{ pixels: Uint8ClampedArray; layers: PreviewLayer[]; w: number; h: number; path: string } | null>(null)
  const busy = useRef<{ id: number; w: number; h: number; path: string } | null>(null)
  const pump = useCallback(() => {
    const w = worker.current
    if (!w || busy.current || !pending.current) return
    const job = pending.current
    pending.current = null
    const id = ++jobId.current
    busy.current = { id, w: job.w, h: job.h, path: job.path }
    setPreviewBusy(true)
    w.postMessage({ id, pixels: job.pixels, layers: job.layers }, [job.pixels.buffer])
  }, [])

  useEffect(() => {
    const w = worker.current
    if (!w) return
    const onMsg = (ev: MessageEvent<{ id: number; pixels: Uint8ClampedArray }>) => {
      const b = busy.current
      if (!b || ev.data.id !== b.id) return
      busy.current = null
      // Drop frames that belong to a photo we've since navigated away from.
      // While the true-colour render is on screen, a late fast frame mustn't cover it.
      if (b.path === currentPath.current && !holdTrue.current) setRendered(new ImageData(ev.data.pixels as Uint8ClampedArray<ArrayBuffer>, b.w, b.h))
      if (!pending.current) setPreviewBusy(false)
      pump()
    }
    w.addEventListener('message', onMsg)
    return () => w.removeEventListener('message', onMsg)
  }, [pump])

  // Trying on looks: draw the fast proxy at once, then the full preview when browsing pauses.
  useEffect(() => {
    if (previewLook) bumpQuality()
  }, [previewLook, bumpQuality])

  useEffect(() => {
    const edits = shownEdits
    if (!loaded || !edits || !proxy || !worker.current) return
    const useProxy = quality === 'proxy'
    const masks = useProxy ? proxyMasks : featheredMasks
    const layers: PreviewLayer[] = [{ adjustments: edits.global }]
    for (const p of edits.points) {
      if (!p.enabled) continue
      if (p.scope === 'global') layers.push({ adjustments: p.adjustments })
      else {
        const m = masks.get(p.id)
        if (m) layers.push({ adjustments: p.adjustments, mask: m })
      }
    }
    const base = useProxy ? proxy.base : loaded.base
    pending.current = { pixels: new Uint8ClampedArray(base.data), layers, w: base.width, h: base.height, path: loaded.path }
    holdTrue.current = false
    pump()
  }, [loaded, shownEdits, featheredMasks, proxyMasks, proxy, quality, pump, fastTick])

  // A different template profile or lens fix changes Camera Raw's base: ask for the new one.
  const baseLook = edits ? baseLookKey(edits) : ''
  useEffect(() => {
    if (!loaded || !edits) return
    const t = setTimeout(() => {
      const info = infoByPath.current.get(loaded.path)
      const dims = fullDims[loaded.path]
      if (info && dims) ensureBase(loaded.path, edits, dims.w, dims.h, info.asShotKelvin)
    }, 800)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded?.path, baseLook])

  // ---------- true colour ----------
  //
  // Once you pause, Photoshop renders exactly what the export will be (Camera Raw, same settings,
  // same masked layers) at the editor's size, and it replaces the fast preview on screen.
  const [trueOn, setTrueOnState] = useState(() => {
    try {
      return localStorage.getItem('trueColor') !== '0'
    } catch {
      return true
    }
  })
  const setTrueOn = (v: boolean) => {
    setTrueOnState(v)
    try {
      localStorage.setItem('trueColor', v ? '1' : '0')
    } catch {
      /* ignore */
    }
  }
  const [trueState, setTrueState] = useState<{ s: 'off' | 'waiting' | 'rendering' | 'shown' | 'error'; msg?: string }>({ s: 'off' })
  const trueSeq = useRef(0)
  const [trueRetry, setTrueRetry] = useState(0)
  useEffect(() => {
    const seq = ++trueSeq.current
    // While a look is being tried on, show the live fast preview of it, not the applied edits.
    const tryingLook = !!previewLook && previewLook.path === loaded?.path
    if (!trueOn || !onWindows || !loaded || !edits || tryingLook) {
      if (holdTrue.current) {
        // Put the fast preview back.
        holdTrue.current = false
        setFastTick((n) => n + 1)
      }
      setTrueState({ s: 'off' })
      return
    }
    if (Date.now() < psDownUntil.current) return
    setTrueState({ s: 'waiting' })
    const path = loaded.path
    const W = loaded.canvas.width
    const H = loaded.canvas.height
    const t = setTimeout(async () => {
      try {
        const info = infoByPath.current.get(path)
        if (!info) return
        setTrueState({ s: 'rendering' })
        const layers = await buildLayers(path, edits, info, W, H)
        if (seq !== trueSeq.current) return
        const r = await api.trueColor({ photoPath: path, edits, layers, asShotKelvin: info.asShotKelvin }, W, H)
        if (seq !== trueSeq.current || 'superseded' in r) return
        if ('error' in r) {
          if (r.error === 'unavailable') return setTrueState({ s: 'off' })
          psDownUntil.current = Date.now() + 5 * 60_000
          return setTrueState({ s: 'error', msg: r.error })
        }
        const img = await loadImage(r.url)
        if (seq !== trueSeq.current) return
        const c = document.createElement('canvas')
        c.width = W
        c.height = H
        const ctx = c.getContext('2d')!
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, W, H)
        holdTrue.current = true
        setRendered(ctx.getImageData(0, 0, W, H))
        setTrueState({ s: 'shown' })
      } catch (err) {
        if (seq === trueSeq.current) setTrueState({ s: 'error', msg: String(err) })
      }
    }, 1200)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trueOn, loaded, edits, featheredMasks, trueRetry, previewLook])

  // ---------- point comments ----------

  // ---------- one-click retouching ----------

  const [retouch, setRetouch] = useState<RetouchTool | null>(null)
  /** Brush size for healing, eyes and teeth, as a fraction of the long edge. */
  const [brush, setBrush] = useState(0.012)
  const [retouchBusy, setRetouchBusy] = useState(false)
  const retouchAt = async (tool: RetouchTool, x: number, y: number) => {
    if (!loaded) return
    const { path, canvas, base } = loaded
    const info = infoByPath.current.get(path)
    if (!info) return
    const W = canvas.width
    const H = canvas.height
    const id = uid()
    setRetouchBusy(true)
    try {
      let pin: PointEdit
      let mask: Float32Array
      const thread: PointEdit['thread'] = [
        { role: 'user', text: RETOUCH_LABEL[tool], at: now() },
        { role: 'assistant', text: RETOUCH_NOTE[tool], at: now() }
      ]
      if (tool === 'heal' || tool === 'skin') {
        const photo = await fullImage(path, info.url)
        const fw = info.fullWidth ?? photo.naturalWidth
        const fh = info.fullHeight ?? photo.naturalHeight
        // Start from the photo with earlier heals and smoothing on it, so a new retouch over
        // the same place keeps them (AI patches carry a baked look, so they're left out).
        const img = document.createElement('canvas')
        img.width = photo.naturalWidth
        img.height = photo.naturalHeight
        const ictx = img.getContext('2d')!
        ictx.imageSmoothingQuality = 'high'
        ictx.drawImage(photo, 0, 0)
        for (const p of editsByPath.current.get(path)?.points ?? []) {
          const g = p.gen
          if (!p.enabled || g?.status !== 'ready' || !g.file || !g.baked || Object.values(g.baked).some((v) => v)) continue
          const url = await api.genUrl(path, g.file)
          if (url) ictx.drawImage(await fullImage(`${path}\n${g.file}`, url), 0, 0, img.width, img.height)
        }
        let png: string | null
        if (tool === 'heal') {
          mask = discMask(W, H, x, y, brush * 1.4)
          png = await healSpot(img, x, y, brush, fw, fh)
          if (!png) {
            flash('That spot is too close to the edge to heal. Try a smaller brush.')
            return
          }
        } else {
          const sam = await segmentAt(path, canvas, x, y).catch(() => null)
          const area = sam && maskSum(sam) > 50 ? sam : discMask(W, H, x, y, 0.12)
          mask = multiplyMasks(area, skinWeight(base.data, W * H))
          png = maskSum(mask) < 20 ? null : await smoothSkin(img, mask, W, H, fw, fh)
          if (!png) {
            flash('Couldn’t find skin there. Click on a cheek or forehead.')
            return
          }
        }
        const file = await api.saveGenPng(path, id, png)
        pin = {
          id, x, y, scope: 'local', thread, adjustments: {}, maskPng: maskToPng(mask, W, H), feather: 0, enabled: true, status: 'applied',
          // Made from the unedited photo, so the whole look is applied on top (see patchLayers).
          gen: { kind: 'remove', description: tool === 'heal' ? 'Healed spot' : 'Smoothed skin', status: 'ready', file, baked: { ...HEAL_BAKED }, bakedLocal: {} }
        }
      } else {
        // Only the eye (iris and white) or the teeth connected to the click, never the skin around them.
        const found = tool === 'eyes' ? eyeMask(base.data, W, H, x, y, brush * 1.3) : teethMask(base.data, W, H, x, y, brush * 2.2)
        if (!found || maskSum(found) < 5) {
          flash(tool === 'teeth' ? 'Couldn’t find teeth there. Click right on them, or make the brush bigger.' : 'Couldn’t find an eye there. Click on the iris, and size the brush to the eye.')
          return
        }
        mask = found
        pin = { id, x, y, scope: 'local', thread, adjustments: { ...RETOUCH_PRESET[tool as 'eyes' | 'teeth'] }, maskPng: maskToPng(mask, W, H), feather: 0.0005, enabled: true, status: 'applied' }
      }
      masksByPath.current.get(path)?.set(id, mask)
      mutate(path, (e) => ({ ...e, points: [...e.points, pin] }))
      setMaskVersion((v) => v + 1)
    } catch (err) {
      flash(String(err).replace(/^Error: (Error invoking remote method '[\w-]+': )?(Error: )?/, ''))
    } finally {
      setRetouchBusy(false)
    }
  }

  const onClickImage = (x: number, y: number) => {
    if (!loaded) return
    if (maskTool && selectedId) {
      if (maskTool === 'add' || maskTool === 'subtract') maskClick(x, y)
      return
    }
    if (retouch) {
      setSelectedId(null)
      retouchAt(retouch, x, y)
      return
    }
    setSelectedId(null)
    setShowMask(false)
    setMaskTool(null)
    setDraft({ x, y, masking: true })
    const { canvas, path } = loaded
    const circle = () => ({ masks: [radialMask(canvas.width, canvas.height, x, y)], pick: 0, fallback: true })
    draftMask.current = segment(path, canvas, [{ x, y, positive: true }])
      .then((s) => {
        // An empty or near-empty selection is useless: fall back to a soft circle.
        const mask = s.masks[s.best]
        let sum = 0
        for (let i = 0; i < mask.length; i += 7) sum += mask[i]
        if (sum < 3) return circle()
        return { masks: s.masks, pick: s.best, fallback: false }
      })
      .catch((err) => {
        console.warn('Segmentation unavailable, using a soft circle', err)
        return circle()
      })
    // While the comment is typed, the selection is shown on the photo, and Smaller / Bigger
    // step through the model's other candidates.
    draftMask.current.then((r) =>
      setDraft((d) => (d && d.x === x && d.y === y ? { ...d, masking: false, masks: r.masks, pick: r.pick, fallback: r.fallback } : d))
    )
  }

  /** How a pin's AI job ended, for the notice shown when that photo isn't open. */
  const pinOutcome = useCallback((path: string, pinId: string) => {
    const pin = editsByPath.current.get(path)?.points.find((p) => p.id === pinId)
    // Deleted, or a newer request for it is still running: nothing to say yet.
    if (!pin || pin.status === 'thinking' || pin.gen?.status === 'working') return null
    const asked = quoteComment([...pin.thread].reverse().find((m) => m.role === 'user')?.text)
    if (pin.status === 'error' || pin.gen?.status === 'error') return { ok: false, text: `Edit ${asked} failed`.replace('  ', ' '), pinId }
    return { ok: true, text: `Edit ${asked} is done`.replace('  ', ' '), pinId }
  }, [])

  /** Send a pin's comment to Claude. `photo` is the photo as it was open when the comment was made. */
  const runInterpret = useCallback(
    (path: string, pinId: string, photo: Loaded) =>
      trackAi(path, 'comment', () => interpretRef.current(path, pinId, photo), () => pinOutcome(path, pinId)).catch((err) =>
        console.error('AI comment failed', err)
      ),
    [trackAi, pinOutcome]
  )

  const interpretNow = useCallback(
    async (path: string, pinId: string, photo: Loaded) => {
      const e = editsByPath.current.get(path)
      const pin = e?.points.find((p) => p.id === pinId)
      const ctx = photo.path === path ? photo : null
      if (!e || !pin || !ctx) return
      const epoch = epochOf(path)
      try {
        const mask = masksByPath.current.get(path)?.get(pinId)
        // Show Claude the photo as it currently looks (global sliders and the other pins applied),
        // without this pin's own previous values, which are sent separately as numbers.
        const W = ctx.canvas.width
        const H = ctx.canvas.height
        const layers: PreviewLayer[] = [{ adjustments: e.global }]
        const raw = masksByPath.current.get(path)
        for (const p of e.points) {
          if (!p.enabled || p.id === pinId) continue
          if (p.scope === 'global') layers.push({ adjustments: p.adjustments })
          else {
            const m = raw?.get(p.id)
            if (m) layers.push({ adjustments: p.adjustments, mask: blendMask(m, W, H, p.feather) })
          }
        }
        const pixels = new Uint8ClampedArray(ctx.base.data)
        renderPreview(pixels, layers)
        const current = document.createElement('canvas')
        current.width = W
        current.height = H
        current.getContext('2d')!.putImageData(new ImageData(pixels, W, H), 0, 0)
        const res = await api.interpret({
          photoPath: path,
          previewJpeg: annotatedJpeg(current, pin.x, pin.y),
          maskOverlayJpeg: mask ? maskOverlayJpeg(current, mask, W, H) : undefined,
          selectionCoverage: mask ? coverage(mask) : undefined,
          pin,
          global: e.global
        })
        if (epochOf(path) !== epoch) return
        const gen = res.generative
        // Claude may see that the click's selection isn't the area meant (a shirt, not the
        // person; one cloud, not the sky; one tree, not the background). Make the right one
        // before the edit is applied, and say plainly what got selected.
        let selNote = ''
        let newSel: { mask: Float32Array; png: string } | null = null
        const wantsSel = !pin.painted && res.selection && (gen ? gen.kind === 'remove' : res.scope === 'local')
        if (res.selection && wantsSel) {
          try {
            const m = await buildSelection(res.selection, {
              key: path,
              canvas: ctx.canvas,
              rgba: ctx.base.data,
              photoUrl: ctx.info.url,
              x: pin.x,
              y: pin.y
            })
            if (coverage(m) < 0.0005) throw new Error('empty')
            if (epochOf(path) !== epoch) return
            newSel = { mask: m, png: maskToPng(m, W, H) }
            selNote = `Selected ${describeSelection(res.selection.kind, m)}.`
          } catch (err) {
            console.warn('Selection failed', err)
            selNote = 'I couldn’t make the wider selection, so this uses what you clicked. Use + Add or Brush under Selection to widen it.'
          }
        }
        if (newSel) {
          masksByPath.current.get(path)?.set(pinId, newSel.mask)
          maskSrc.current.set(`${path}\n${pinId}`, newSel.png)
          setMaskVersion((v) => v + 1)
        }
        updatePin(path, pinId, (p) => ({
          ...p,
          scope: gen || pin.painted ? 'local' : res.scope,
          adjustments: res.adjustments,
          status: 'applied',
          error: undefined,
          ...(newSel ? { maskPng: newSel.png, selection: res.selection, maskEdited: false } : {}),
          gen: gen ? { ...gen, status: 'working', file: p.gen?.file } : p.gen,
          thread: [...p.thread, { role: 'assistant', text: selNote ? `${res.explanation} ${selNote}` : res.explanation, at: now() }]
        }))
        // The photo stays prepared for painting even if another photo is opened meanwhile.
        if (gen) await runGenerativeRef.current(path, pinId, ctx.canvas)
        // The photographer may have moved on while Claude was thinking: re-render that photo
        // so the edited folder includes this result.
        if (currentPath.current !== path && autoExportRef.current) exportPhotoRef.current(path, true).catch(() => undefined)
      } catch (err) {
        if (epochOf(path) !== epoch) return
        const msg = String(err).replace(/^Error: (Error invoking remote method '\w+': )?(Error: )?/, '')
        updatePin(path, pinId, (p) => ({ ...p, status: 'error', error: msg }))
      }
    },
    [updatePin]
  )
  const interpretRef = useRef(interpretNow)
  interpretRef.current = interpretNow

  // ---------- auto colour correction ----------
  // One click: the photo is measured and corrected at once (white balance from its greys,
  // exposure, tones, skin), then Claude refines it like a colourist when an API key is set.
  // The result is ordinary whole-photo sliders (look and point edits stay), one undo step.
  // It keeps running if you switch photos, with a notice when it finishes.
  const autoBusy = !!loaded && !!aiBusy[loaded.path]?.includes('auto')
  const autoColor = useCallback(async () => {
    const ctx = loaded
    if (!ctx || aiBusyRef.current[ctx.path]?.includes('auto')) return
    const path = ctx.path
    const hasKey = !!settings?.hasApiKey
    let explanation = ''
    await trackAi(
      path,
      'auto',
      async () => {
        const epoch = epochOf(path)
        let applied: Adjustments | null = null
        const apply = (adj: Partial<Adjustments>, fold: boolean) => {
          const global = { ...emptyEdits().global, ...adj }
          mutate(path, (e) => ({ ...e, global }), { fold })
          applied = global
        }
        const here = () => currentPath.current === path
        try {
          const out = await autoColorPhoto(ctx.base, path, hasKey, (adj, text) => {
            if (here()) {
              setShowOriginal(false)
              bumpQuality()
            }
            apply(adj, false)
            if (hasKey && here()) flash(`${text} Claude is refining it…`)
          })
          // Only replace the measured result if nothing was changed in the meantime.
          if (out.refined && epochOf(path) === epoch && editsByPath.current.get(path)?.global === applied) apply(out.adjustments, true)
          else if (out.refined) {
            if (here()) flash('Claude’s refinement arrived after you changed the photo, so your changes were kept.')
            return true
          }
          if (!here() && autoExportRef.current) exportPhotoRef.current(path, true).catch(() => undefined)
          if (here()) flash(out.explanation)
          return true
        } catch (err) {
          explanation = String(err).replace(/^Error: (Error invoking remote method '[\w-]+': )?(Error: )?/, '')
          if (here()) flash(explanation)
          return false
        }
      },
      (ok) => (ok ? { ok: true, text: 'Colour corrected' } : { ok: false, text: `Colour correction failed (${explanation})` })
    )
  }, [loaded, mutate, trackAi, settings, flash])

  // Auto colour for many photos at once: each photo is measured and corrected on its own
  // (never one photo's values copied to the others). A few run at the same time.
  const [autoAll, setAutoAll] = useState<{ done: number; total: number } | null>(null)
  const autoAllStop = useRef(false)
  const autoColorMany = useCallback(
    async (paths: string[]) => {
      if (!paths.length || autoAll) return
      autoAllStop.current = false
      setAutoAll({ done: 0, total: paths.length })
      setShowOriginal(false)
      let done = 0
      let refined = 0
      const failed: string[] = []
      const queue = [...paths]
      const workerFn = async () => {
        for (let path = queue.shift(); path && !autoAllStop.current; path = queue.shift()) {
          try {
            const loadedNow = loadedRef.current?.path === path ? loadedRef.current : null
            const base = loadedNow ? loadedNow.base : (await prepare(path)).base
            const epoch = epochOf(path)
            const before = editsByPath.current.get(path)?.global
            const out = await autoColorPhoto(base, path, !!settings?.hasApiKey)
            // Changes made to this photo while it was being corrected win.
            if (epochOf(path) !== epoch || editsByPath.current.get(path)?.global !== before) continue
            mutate(path, (e) => ({ ...e, global: { ...emptyEdits().global, ...out.adjustments } }))
            if (out.refined) refined++
            if (path !== currentPath.current && autoExportRef.current) {
              await saveNow(path)
              exportPhotoRef.current(path, true).catch(() => undefined)
            }
          } catch {
            failed.push(path.split(/[\\/]/).pop() ?? path)
          }
          done++
          setAutoAll({ done, total: paths.length })
        }
      }
      await Promise.all([workerFn(), workerFn(), workerFn()])
      setAutoAll(null)
      const stopped = autoAllStop.current ? ' Stopped.' : ''
      flash(
        `Auto coloured ${done - failed.length} photo${done - failed.length === 1 ? '' : 's'}, each corrected on its own${refined ? ' and refined by Claude' : ''}. Undo on any photo takes its correction back.${stopped}${failed.length ? ` Couldn’t open: ${failed.slice(0, 3).join(', ')}.` : ''}`
      )
    },
    [autoAll, mutate, saveNow, settings, flash, prepare]
  )

  // ---------- generative changes (add / remove / replace) ----------

  // A newer request for the same pin wins; older results are dropped before they're saved.
  const genRevision = useRef(new Map<string, number>())
  const runGenerative = useCallback(
    async (path: string, pinId: string, photoCanvas?: HTMLCanvasElement) => {
      const revKey = `${path}\n${pinId}`
      const rev = (genRevision.current.get(revKey) ?? 0) + 1
      genRevision.current.set(revKey, rev)
      const epoch = epochOf(path)
      const superseded = () => genRevision.current.get(revKey) !== rev || epochOf(path) !== epoch
      const e = editsByPath.current.get(path)
      const pin = e?.points.find((p) => p.id === pinId)
      const info = infoByPath.current.get(path)
      const mask = masksByPath.current.get(path)?.get(pinId)
      if (!e || !pin?.gen || !info) return
      const g = pin.gen
      const W = info.workW
      const H = info.workH
      const fullW = info.fullWidth ?? W
      const fullH = info.fullHeight ?? H
      try {
        const removing = g.kind === 'remove'
        if (removing && !mask) throw new Error('This pin has no selection to remove.')
        // Removals grow the selection a little so edges and shadows go too.
        // The area to paint: a whole zone (sky, water...) grown from the click, the selected
        // object, or a round area for something new.
        const canvas = photoCanvas ?? (loadedRef.current?.path === path ? loadedRef.current.canvas : null)
        // A painted selection is exactly the area to change, whatever target Claude named.
        const painted = !!pin.painted && !!mask
        const tgt = painted ? (g.target === 'area' ? 'area' : 'object') : g.target
        const area = painted
          ? growMask(mask!, W, H, removing ? 0.008 : 0.004)
          : !removing && g.target === 'background'
            ? await (async () => {
                if (!canvas || canvas.width !== W || canvas.height !== H) throw new Error('Open this photo to replace its background.')
                if (!g.keep?.length) throw new Error('Claude didn’t mark who to keep. Send the comment again.')
                const subject = await segmentSubjects(path, canvas, g.keep).catch((err) => {
                  console.warn('Subject segmentation failed', err)
                  throw new Error('Couldn’t find the person to keep, so nothing was changed (the cut-out model didn’t load). Check the internet connection and press Try again.')
                })
                // Snap the people's outline to the photo (hair, hands) so the new background
                // meets them cleanly instead of along the model's coarse edge.
                const base = loadedRef.current?.path === path ? loadedRef.current.base.data : null
                const exact = base ? await refine(subject, base, W, H, { keep: g.keep }).catch(() => subject) : subject
                return backgroundMask(exact, W, H)
              })()
            : !removing && g.target === 'region'
            ? await regionMask(info.url, W, H, pin.x, pin.y, g.box)
            : !removing && g.box && g.target !== 'object'
              ? boxAreaMask(W, H, g.box)
              : !removing && (g.target === 'area' || !mask)
                ? areaMask(W, H, pin.x, pin.y, g.size ?? 0.15)
                : growMask(mask!, W, H, removing ? 0.008 : 0.004)
        // Adding something (sunglasses, a hat, a sticker): only pixels that really changed are
        // kept, so a face or anything else the image AI re-drew around it stays the original.
        const addOnly = !removing && tgt !== 'region' && tgt !== 'object' && tgt !== 'background'
        const coverage = maskCoverage(area)
        if (!painted && g.target === 'background' && coverage < 0.15) {
          throw new Error('The person to keep covers almost the whole photo, so there was too little background to replace.')
        }
        const asked = [...pin.thread].reverse().find((m) => m.role === 'user')?.text ?? ''
        // Strict instructions: the image AI changes only what was asked, inside the area.
        const keep =
          'Change only what is described, and only inside the transparent area of the mask. Keep everything that was not asked for exactly as it is: unless the request itself is about them, do not change any person, face, expression, eyes, hair, skin, pose or clothing, and do not add objects, accessories, text or people that were not asked for. Match the photo\'s light, perspective, grain and focus.'
        const prompt = removing
          ? `Remove ${g.description.replace(/^removed?\s*/i, '') || 'the object'} completely. Fill the area with a seamless, natural continuation of the surrounding scene, matching texture, light, grain and focus. Add nothing new. ${keep}`
          : `${g.prompt || g.description}. ${keep}${asked ? ` The photographer's request: "${asked.slice(0, 300)}".` : ''}`
        // The patch is painted with the current whole-photo look baked in; later slider changes
        // are applied to it as a difference from these values (see genLook).
        const baked = effectiveGlobal(e)
        // Show the image AI the photo as it looks now: other pins' local adjustments and
        // generated patches included (only this pin's own previous patch left out).
        const raw = masksByPath.current.get(path)
        const local: PreviewLayer[] = []
        const bakedLocal: Record<string, Partial<Adjustments>> = {}
        const overlays: PaintOverlay[] = []
        const featherFor = (q: PointEdit) => {
          const m = raw?.get(q.id)
          return m ? blendMask(m, W, H, q.feather) : undefined
        }
        for (const p of e.points) {
          if (!p.enabled || p.id === pinId) continue
          const m = p.scope === 'local' ? featherFor(p) : undefined
          if (m) {
            local.push({ adjustments: p.adjustments, mask: m })
            bakedLocal[p.id] = { ...p.adjustments }
          }
          if (p.gen?.status === 'ready' && p.gen.file) {
            const url = await api.genUrl(path, p.gen.file)
            if (url) overlays.push({ url, layers: patchLayers(e.points, p, baked, featherFor) })
          }
        }
        const crop = await preparePaintCrop(info.url, area, W, H, baked, local, overlays)
        // Queued behind other photos' paint jobs if several are running.
        if (superseded()) return
        const res = await paintQueue.current(() =>
          superseded() ? Promise.resolve({ ok: false, error: 'superseded' }) : api.paint({ imagePng: crop.imagePng, maskPng: crop.maskPng, prompt, width: crop.width, height: crop.height, photoPath: path })
        )
        if (superseded()) return
        if (!res.ok || !res.png) throw new Error(res.error ?? 'The image AI failed.')
        const png = await compositePaint(crop, res.png, area, W, H, fullW, fullH, addOnly, tgt === 'background' || painted)
        if (superseded()) return
        const file = await api.saveGenPng(path, pinId, png)
        // Say what really changed, measured from the pixels, not what was hoped for.
        const pct = Math.max(1, Math.round(coverage * 100))
        const report = removing
          ? `Done: removed it and filled about ${pct}% of the photo around it.`
          : tgt === 'background'
            ? `Done: repainted ${pct}% of the photo, everything except who you’re keeping, who stays exactly as shot. Click “Show mask” to see the area.`
            : addOnly
              ? 'Done: added it. Only the pixels that changed were placed on the photo; click “Show mask” to see them.'
              : `Done: repainted about ${pct}% of the photo. Click “Show mask” to see the area.`
        updatePin(path, pinId, (p) =>
          p.gen
            ? {
                ...p,
                thread: [...p.thread, { role: 'assistant', text: report, at: now() }],
                gen: { ...p.gen, status: 'ready', file, baked, bakedLocal, error: undefined }
              }
            : p
        )
        if (currentPath.current !== path && autoExportRef.current) exportPhotoRef.current(path, true).catch(() => undefined)
      } catch (err) {
        if (superseded()) return
        const msg = String(err).replace(/^Error: (Error invoking remote method '[\w-]+': )?(Error: )?/, '')
        updatePin(path, pinId, (p) => (p.gen ? { ...p, gen: { ...p.gen, status: 'error', error: msg } } : p))
      }
    },
    [updatePin]
  )
  // Viewable URLs for generated layers of the current photo.
  const [genUrls, setGenUrls] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!loaded || !edits) return
    for (const p of edits.points) {
      const f = p.gen?.status === 'ready' ? p.gen.file : undefined
      if (f && !genUrls[f]) {
        api.genUrl(loaded.path, f).then((u) => u && setGenUrls((m) => ({ ...m, [f]: u })))
      }
    }
  }, [loaded, edits, genUrls])

  // Whole-photo slider changes made after a patch was painted are applied to the patch too,
  // as the difference from the look it was painted with.
  const [lookedGen, setLookedGen] = useState<Record<string, string>>({})
  const lookKey = shownEdits ? JSON.stringify(effectiveGlobal(shownEdits)) : ''
  useEffect(() => {
    const edits = shownEdits
    if (!loaded || !edits) return
    const current = effectiveGlobal(edits)
    let cancelled = false
    const t = setTimeout(async () => {
      const next: Record<string, string> = {}
      for (const p of edits.points) {
        const f = p.gen?.status === 'ready' ? p.gen.file : undefined
        const url = f ? genUrls[f] : undefined
        if (!f || !url) continue
        const fix = patchLayers(edits.points, p, current, (q) => featheredMasks.get(q.id))
        if (!fix) continue
        next[f] = await adjustGenImage(url, fix, loaded.canvas.width, loaded.canvas.height, loaded.canvas.width, loaded.canvas.height)
        if (cancelled) return
      }
      if (!cancelled) setLookedGen(next)
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, lookKey, genUrls, shownEdits?.points, featheredMasks])

  // ---------- zoom (100% and closer) and side-by-side compare ----------

  /** How far the photo is zoomed in (null, or a null zoom, fits it). Shared with compare. */
  const [zoom, setZoom] = useState<ZoomState | null>(null)
  /** Zoomed in past fitting the photo (any tool still works; Esc or Z fits it again). */
  const zoomedIn = !!zoom && zoom.zoom != null
  // Ctrl+wheel and touchpad pinches zoom photos, never the whole window.
  useEffect(() => {
    const stop = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) e.preventDefault()
    }
    window.addEventListener('wheel', stop, { passive: false })
    return () => window.removeEventListener('wheel', stop)
  }, [])
  /** Photos shown side by side (2 to 4), or null. */
  const [compare, setCompare] = useState<string[] | null>(null)
  const [comparePane, setComparePane] = useState(0)
  const [compareTick, setCompareTick] = useState(0)
  const fullImage = useCallback((key: string, url: string) => {
    let p = fullImages.current.get(key)
    if (!p) {
      p = loadImage(url)
      keepFullImage(key, p)
      p.catch(() => fullImages.current.delete(key))
    }
    return p
  }, [])
  const featherCache = useRef(new Map<string, { raw: Float32Array; feather: number; out: Float32Array }>())
  const renderDetail = useCallback(
    async (path: string, original: boolean, u0: number, v0: number, u1: number, v1: number, w: number, h: number) => {
      const saved = editsByPath.current.get(path)
      const trying = previewLookRef.current
      const e = saved && trying && trying.path === path ? { ...saved, global: applyTemplate(saved, trying.t).global } : saved
      const info = infoByPath.current.get(path)
      if (!e || !info) return null
      const img = await fullImage(path, info.url)
      const W = info.workW
      const H = info.workH
      const raw = masksByPath.current.get(path)
      const featherFor = (q: PointEdit) => {
        const m = raw?.get(q.id)
        if (!m) return undefined
        const k = `${path}\n${q.id}`
        const c = featherCache.current.get(k)
        if (c && c.raw === m && c.feather === q.feather) return c.out
        const out = blendMask(m, W, H, q.feather)
        featherCache.current.set(k, { raw: m, feather: q.feather, out })
        if (featherCache.current.size > 64) featherCache.current.delete(featherCache.current.keys().next().value!)
        return out
      }
      const layers: PreviewLayer[] = []
      const overlays: Array<{ img: HTMLImageElement; layers: PreviewLayer[] | null }> = []
      const look = effectiveGlobal(e)
      if (!original) {
        layers.push({ adjustments: e.global })
        for (const p of e.points) {
          if (!p.enabled) continue
          if (p.scope === 'global') layers.push({ adjustments: p.adjustments })
          else {
            const m = featherFor(p)
            if (m) layers.push({ adjustments: p.adjustments, mask: m })
          }
        }
        for (const p of e.points) {
          if (!p.enabled || p.gen?.status !== 'ready' || !p.gen.file) continue
          const url = await api.genUrl(path, p.gen.file)
          if (!url) continue
          overlays.push({ img: await fullImage(`${path}\n${p.gen.file}`, url), layers: patchLayers(e.points, p, look, featherFor) })
        }
      }
      return renderRegion({
        img, u0, v0, u1, v1, outW: w, outH: h, layers, mw: W, mh: H, overlays,
        sharpening: original ? 0 : look.sharpening ?? 0,
        noiseReduction: original ? 0 : look.noiseReduction ?? 0
      })
    },
    [fullImage]
  )
  // Every change to a photo's edits makes a new object, so its identity says when to redraw.
  const editIds = useRef(new WeakMap<object, number>())
  const editSeq = useRef(0)
  const editKey = (path: string): string => {
    const e = editsByPath.current.get(path)
    if (!e) return 'none'
    let id = editIds.current.get(e)
    if (id === undefined) {
      id = ++editSeq.current
      editIds.current.set(e, id)
    }
    return `${id}:${maskVersion}`
  }
  // The close-up needs each photo's full-size preview, its edits and masks.
  const detailPaths = compare ?? (zoomedIn && loaded ? [loaded.path] : [])
  const detailPathsKey = detailPaths.join('\n')
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      for (const path of detailPaths) {
        if (!editsByPath.current.has(path) || !infoByPath.current.has(path)) await prepare(path).catch(() => undefined)
        const info = infoByPath.current.get(path)
        if (!info) continue
        const img = await fullImage(path, info.url).catch(() => null)
        if (cancelled) return
        if (img) setFullDims((d) => (d[path]?.w === img.naturalWidth && d[path]?.h === img.naturalHeight ? d : { ...d, [path]: { w: img.naturalWidth, h: img.naturalHeight } }))
      }
      if (!cancelled) setCompareTick((t) => t + 1)
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailPathsKey])

  const runGenerativeRef = useRef(runGenerative)
  runGenerativeRef.current = runGenerative

  const regenerate = (pinId: string) => {
    if (!loaded) return
    updatePin(loaded.path, pinId, (p) => (p.gen ? { ...p, gen: { ...p.gen, status: 'working', error: undefined } } : p))
    const path = loaded.path
    const canvas = loaded.canvas
    trackAi(path, 'paint', () => runGenerative(path, pinId, canvas), () => pinOutcome(path, pinId)).catch((err) => console.error('AI paint failed', err))
  }

  const onSubmitDraft = async (text: string) => {
    if (!loaded || !draft) return
    const photo = loaded
    const path = loaded.path
    const { x, y } = draft
    const chosen = draft.pick
    const painted = !!draft.painted
    const id = uid()
    setDraft(null)
    const r = (await draftMask.current) ?? { masks: [radialMask(loaded.canvas.width, loaded.canvas.height, x, y)], pick: 0, fallback: true }
    const fallback = r.fallback
    const raw = r.masks[Math.min(r.masks.length - 1, chosen ?? r.pick)]
    if (fallback && !painted) flash('Couldn’t detect an object there, so the edit uses a soft circle around your click. Adjust Blend to taste.')
    // Snap the model's coarse outline onto the photo's real edges before anything uses it.
    const W0 = loaded.canvas.width
    const H0 = loaded.canvas.height
    const mask = fallback || painted ? raw : await refine(raw, loaded.base.data, W0, H0, { keep: [[x, y]] }).catch(() => raw)
    masksByPath.current.get(path)?.set(id, mask)
    const maskPng = maskToPng(mask, loaded.canvas.width, loaded.canvas.height)
    maskSrc.current.set(`${path}\n${id}`, maskPng)
    const pin: PointEdit = {
      id,
      x,
      y,
      scope: 'local',
      thread: [{ role: 'user', text, at: now() }],
      adjustments: {},
      maskPng,
      // A painted selection already has soft brush edges: no blending out past what was painted.
      feather: painted ? 0 : fallback ? DEFAULT_BLEND * 1.25 : DEFAULT_BLEND,
      ...(painted ? { painted: true, maskEdited: true } : {}),
      enabled: true,
      status: 'thinking'
    }
    mutate(path, (e) => ({ ...e, points: [...e.points, pin] }))
    setSelectedId(id)
    setMaskVersion((v) => v + 1)
    runInterpret(path, id, photo)
  }

  const onReply = (text: string) => {
    if (!loaded || !selectedId || loaded.path !== currentPath.current) return
    const path = loaded.path
    updatePin(path, selectedId, (p) => ({ ...p, status: 'thinking', thread: [...p.thread, { role: 'user', text, at: now() }] }))
    runInterpret(path, selectedId, loaded)
  }

  const deletePin = (id: string) => {
    if (!loaded || loaded.path !== currentPath.current) return
    mutate(loaded.path, (e) => ({ ...e, points: e.points.filter((p) => p.id !== id) }))
    masksByPath.current.get(loaded.path)?.delete(id)
    setSelectedId(null)
  }

  // ---------- editing a selection by hand ----------

  /** Replace a pin's selection (in memory and in its saved PNG, so undo / redo restore it). */
  const setPinMask = useCallback(
    (path: string, id: string, mask: Float32Array, w: number, h: number) => {
      masksByPath.current.get(path)?.set(id, mask)
      const png = maskToPng(mask, w, h)
      maskSrc.current.set(`${path}\n${id}`, png)
      updatePin(path, id, (p) => ({ ...p, maskPng: png, maskEdited: true }))
      setMaskVersion((v) => v + 1)
      setShowOriginal(false)
      bumpQuality()
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [updatePin]
  )

  const maskOp = async (op: MaskOp) => {
    if (!loaded || !selectedId || maskBusy) return
    const { path, canvas, base } = loaded
    const W = canvas.width
    const H = canvas.height
    const cur = masksByPath.current.get(path)?.get(selectedId)
    if (!cur) return
    setMaskBusy(true)
    try {
      let next: Float32Array
      if (op === 'invert') next = invertMask(cur)
      else if (op === 'refine') next = await refine(cur, base.data, W, H)
      else {
        // Grow or shrink by ~0.4% of the long edge, then snap the new edge to the photo.
        const r = Math.max(2, Math.round(Math.max(W, H) * 0.004))
        const src = op === 'expand' ? cur : invertMask(cur)
        const d = distanceFrom(src, W, H)
        const grown = new Float32Array(W * H)
        for (let i = 0; i < grown.length; i++) grown[i] = d[i] > 0 && d[i] <= r ? 1 : src[i]
        next = await refine(op === 'expand' ? grown : invertMask(grown), base.data, W, H, { strength: 0.6 })
      }
      // An undo / redo (or another edit) while this ran replaced the selection: drop the stale result.
      if (masksByPath.current.get(path)?.get(selectedId) !== cur) return
      setPinMask(path, selectedId, next, W, H)
      setShowMask(true)
    } finally {
      setMaskBusy(false)
    }
  }

  /** + Add / − Subtract: the thing under the click joins or leaves the selection. */
  const maskClick = async (x: number, y: number) => {
    if (!loaded || !selectedId || maskBusy || (maskTool !== 'add' && maskTool !== 'subtract')) return
    const { path, canvas, base } = loaded
    const W = canvas.width
    const H = canvas.height
    const cur = masksByPath.current.get(path)?.get(selectedId)
    if (!cur) return
    setMaskBusy(true)
    try {
      const s = await segment(path, canvas, [{ x, y, positive: true }])
      const piece = await refine(s.masks[s.best], base.data, W, H, { keep: [[x, y]] })
      if (masksByPath.current.get(path)?.get(selectedId) !== cur) return
      setPinMask(path, selectedId, maskTool === 'add' ? unionMasks(cur, piece) : subtractMask(cur, piece), W, H)
      setShowMask(true)
    } catch (err) {
      console.warn('Segmentation unavailable', err)
      flash('Couldn’t pick out anything there. Use Brush or Erase instead.')
    } finally {
      setMaskBusy(false)
    }
  }

  const stroke = useRef<{ mask: Float32Array; last: { x: number; y: number }; raf: number } | null>(null)
  const onBrush = (phase: 'down' | 'move' | 'up', nx: number, ny: number) => {
    if (!loaded || !selectedId || (maskTool !== 'brush' && maskTool !== 'erase')) return
    // Wait for a running Add / Subtract / Expand so its result and the stroke don't overwrite each other.
    if (phase === 'down' && maskBusy) return
    const { path, canvas, base } = loaded
    const W = canvas.width
    const H = canvas.height
    const pt = { x: nx * W, y: ny * H }
    const opts = {
      radius: maskBrush * Math.max(W, H),
      hardness: 0.55,
      erase: maskTool === 'erase',
      autoMask: autoMask ? { rgba: base.data } : undefined
    }
    if (phase === 'down') {
      const cur = masksByPath.current.get(path)?.get(selectedId)
      if (!cur) return
      const m = new Float32Array(cur)
      brushStroke(m, W, H, pt, pt, opts)
      stroke.current = { mask: m, last: pt, raf: 0 }
      setShowMask(true)
      setLiveMask(new Float32Array(m))
      return
    }
    const st = stroke.current
    if (!st) return
    brushStroke(st.mask, W, H, st.last, pt, opts)
    st.last = pt
    if (phase === 'move') {
      // Redraw at most once per frame.
      if (!st.raf) st.raf = requestAnimationFrame(() => {
        if (stroke.current === st) {
          st.raf = 0
          setLiveMask(new Float32Array(st.mask))
        }
      })
      return
    }
    if (st.raf) cancelAnimationFrame(st.raf)
    stroke.current = null
    setLiveMask(null)
    setPinMask(path, selectedId, st.mask, W, H)
  }

  /** Brush-to-select: drag paints a fresh selection; on release the prompt box opens beside it. */
  const onPaintSelect = (phase: 'down' | 'move' | 'up', nx: number, ny: number) => {
    if (!loaded || !paintSel) return
    const { canvas } = loaded
    const W = canvas.width
    const H = canvas.height
    const pt = { x: nx * W, y: ny * H }
    const opts = { radius: paintSize * Math.max(W, H), hardness: 0.7, erase: false }
    if (phase === 'down') {
      // Painting again while the box is open adds to the same selection.
      const prev = draft?.painted && draft.masks?.[0]
      const m = prev ? new Float32Array(prev) : new Float32Array(W * H)
      brushStroke(m, W, H, pt, pt, opts)
      paintStroke.current = { mask: m, last: pt, raf: 0 }
      setSelectedId(null)
      setShowMask(false)
      setLiveMask(new Float32Array(m))
      return
    }
    const st = paintStroke.current
    if (!st) return
    brushStroke(st.mask, W, H, st.last, pt, opts)
    st.last = pt
    if (phase === 'move') {
      if (!st.raf) st.raf = requestAnimationFrame(() => {
        if (paintStroke.current === st) {
          st.raf = 0
          setLiveMask(new Float32Array(st.mask))
        }
      })
      return
    }
    if (st.raf) cancelAnimationFrame(st.raf)
    paintStroke.current = null
    setLiveMask(null)
    // The pin sits at the middle of what was painted; the box opens where the stroke ended.
    let sx = 0
    let sy = 0
    let n = 0
    for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) if (st.mask[y * W + x] > 0.5) { sx += x; sy += y; n++ }
    if (n < 3) {
      setDraft(null)
      return
    }
    const mask = st.mask
    draftMask.current = Promise.resolve({ masks: [mask], pick: 0, fallback: false })
    setDraft({ x: sx / n / W, y: sy / n / H, ax: nx, ay: ny, masking: false, masks: [mask], pick: 0, fallback: false, painted: true })
  }

  const togglePaintSel = (on: boolean) => {
    setPaintSel(on)
    paintStroke.current = null
    setLiveMask(null)
    if (on) {
      setRetouch(null)
      setMaskTool(null)
      setSelectedId(null)
      setDraft(null)
      setShowMask(false)
    } else setDraft((d) => (d?.painted ? null : d))
  }

  // Leaving the pin (or the photo) ends selection editing.
  useEffect(() => {
    setMaskTool(null)
    setLiveMask(null)
    stroke.current = null
  }, [selectedId, loaded?.path])
  // Painting is separate: deselecting a pin must not cancel the stroke that just began.
  useEffect(() => {
    paintStroke.current = null
    setDraft((d) => (d?.painted ? null : d))
  }, [loaded?.path])
  // Only one tool at a time: picking a retouch or selection tool ends Paint to edit.
  useEffect(() => {
    if (retouch || maskTool) {
      setPaintSel(false)
      paintStroke.current = null
      setLiveMask(null)
    }
  }, [retouch, maskTool])

  // ---------- style templates ----------

  const [templates, setTemplates] = useState<StyleTemplate[]>([])
  const [templateBusy, setTemplateBusy] = useState<string | null>(null)
  useEffect(() => {
    api.listTemplates().then(setTemplates).catch(() => undefined)
  }, [])

  // Stop trying on a look when the photo, the tab or the list changes.
  useEffect(() => {
    setPreviewLook((v) => (v && (v.path !== loaded?.path || sideTab !== 'looks' || !templates.some((t) => t.id === v.t.id)) ? null : v))
  }, [loaded?.path, sideTab, templates])
  const tryLook = useCallback((t: StyleTemplate | null) => {
    const path = currentPath.current
    setPreviewLook((v) => (!t || !path ? null : v && v.path === path && v.t === t ? v : { path, t }))
  }, [])

  // Small pictures of this photo in each look, so the list itself shows what each one does.
  // Made from a tiny copy of the photo with the whole-photo edits, a few looks at a time.
  const [lookThumbs, setLookThumbs] = useState<{ path: string; urls: Record<string, string> }>({ path: '', urls: {} })
  const thumbKey = edits && sideTab === 'looks' ? JSON.stringify([edits.global, edits.points.filter((p) => p.enabled && p.scope === 'global').map((p) => p.adjustments)]) : ''
  useEffect(() => {
    if (!loaded || !edits || !thumbKey) return
    const path = loaded.path
    const small = toCanvas(loaded.canvas, 112)
    const base = small.getContext('2d')!.getImageData(0, 0, small.width, small.height)
    const pins = edits.points.filter((p) => p.enabled && p.scope === 'global').map((p) => ({ adjustments: p.adjustments }))
    const jobs: Array<[string, PhotoEdits['global']]> = [['current', edits.global], ...templates.map((t) => [t.id, applyTemplate(edits, t).global] as [string, PhotoEdits['global']])]
    let cancelled = false
    let i = 0
    const urls: Record<string, string> = {}
    const step = () => {
      if (cancelled) return
      const started = performance.now()
      while (i < jobs.length && performance.now() - started < 12) {
        const [id, global] = jobs[i++]
        const px = new Uint8ClampedArray(base.data)
        renderPreview(px, [{ adjustments: global }, ...pins])
        small.getContext('2d')!.putImageData(new ImageData(px, base.width, base.height), 0, 0)
        urls[id] = small.toDataURL('image/jpeg', 0.82)
      }
      setLookThumbs({ path, urls: { ...urls } })
      if (i < jobs.length) setTimeout(step, 0)
    }
    const t = setTimeout(step, 120)
    return () => {
      cancelled = true
      clearTimeout(t)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, thumbKey, templates])

  const saveLookAsTemplate = async (name: string) => {
    if (!loaded) return
    const e = editsByPath.current.get(loaded.path)
    if (!e) return
    setTemplates(await api.saveTemplate({ name, adjustments: effectiveGlobal(e), crs: e.crs, source: 'mine' }))
    flash(`Saved “${name}”. Apply it to any photo from Templates.`)
  }

  // Learn the typical look of every edited photo in the list (median of each slider).
  const learnTemplate = async (name: string) => {
    setTemplateBusy('Learning your style…')
    try {
      const looks: Adjustments[] = []
      for (const p of photos.filter((x) => x.edited)) {
        const e = editsByPath.current.get(p.path) ?? (await api.loadEdits(p.path).catch(() => null))
        if (!e) continue
        const look = effectiveGlobal(e)
        if (ADJUSTMENT_KEYS.some((k) => Math.abs(look[k] ?? 0) > 1e-6)) looks.push(look)
      }
      if (looks.length < 2) throw new Error('Edit the whole-photo sliders on at least 2 photos first.')
      setTemplates(await api.saveTemplate({ name, adjustments: learnStyle(looks), source: 'learned', learnedFrom: looks.length }))
      flash(`Learned “${name}” from ${looks.length} edited photos.`)
    } catch (err) {
      flash(String(err).replace(/^Error: /, ''))
    } finally {
      setTemplateBusy(null)
    }
  }

  // Apply a template to this photo or every photo. Each photo autosaves, and photos other than
  // the open one are rendered into the edited folder when auto-export is on.
  const applyTemplateTo = async (t: StyleTemplate, all: boolean) => {
    setPreviewLook(null)
    const paths = all ? photos.map((p) => p.path) : loaded ? [loaded.path] : []
    let done = 0
    const failed: string[] = []
    const limited = new Set<string>()
    for (const path of paths) {
      if (all) setTemplateBusy(`Applying “${t.name}” to ${done + 1} of ${paths.length}…`)
      try {
        if (!editsByPath.current.has(path) || !infoByPath.current.has(path)) await prepare(path)
        mutate(path, (e) => {
          const { global, unreachable } = applyTemplate(e, t)
          if (unreachable.length) limited.add(path.split(/[\\/]/).pop() ?? path)
          const crsHistory = [...new Set([...(e.crsHistory ?? []), ...Object.keys(e.crs ?? {}), ...Object.keys(t.crs ?? {})])]
          return { ...e, global, crs: t.crs, crsHistory, look: { id: t.id, name: t.name, before: e.look?.before ?? e.global } }
        })
        if (path !== currentPath.current && autoExportRef.current) {
          await saveNow(path)
          exportPhotoRef.current(path, true).catch(() => undefined)
        }
        done++
      } catch {
        failed.push(path.split(/[\\/]/).pop() ?? path)
      }
    }
    setTemplateBusy(null)
    setShowOriginal(false)
    const notes = [
      failed.length ? `Couldn’t open: ${failed.slice(0, 3).join(', ')}.` : '',
      limited.size
        ? `On ${[...limited].slice(0, 3).join(', ')} a whole-photo AI edit pulls too far the other way for the sliders to match the template; turn that edit off for the exact look.`
        : ''
    ].filter(Boolean)
    if (all || notes.length) flash([all ? `Applied “${t.name}” to ${done} photo${done === 1 ? '' : 's'}.` : '', ...notes].filter(Boolean).join(' '))
  }

  const importTemplatesFromFiles = async () => {
    const r = await api.importTemplates()
    setTemplates(r.list)
    if (r.added) flash(`Imported ${r.added} template${r.added === 1 ? '' : 's'}.${r.errors.length ? ` Skipped: ${r.errors.join('; ')}` : ''}`)
    else if (r.errors.length) flash(`Couldn’t import: ${r.errors.join('; ')}`)
  }

  // For an AI-painted pin, "Show mask" shows exactly the area the AI changed (the layer's alpha).
  const [genArea, setGenArea] = useState<{ file: string; mask: Float32Array } | null>(null)
  const selectedGenFile = edits?.points.find((p) => p.id === selectedId)?.gen
  const genAreaFile = showMask && selectedGenFile?.status === 'ready' ? selectedGenFile.file : undefined
  useEffect(() => {
    if (!genAreaFile || !loaded || !genUrls[genAreaFile] || genArea?.file === genAreaFile) return
    let cancelled = false
    loadImage(genUrls[genAreaFile])
      .then((img) => {
        const w = loaded.canvas.width
        const h = loaded.canvas.height
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        const ctx = c.getContext('2d')!
        ctx.drawImage(img, 0, 0, w, h)
        const d = ctx.getImageData(0, 0, w, h).data
        const mask = new Float32Array(w * h)
        for (let i = 0; i < mask.length; i++) mask[i] = d[i * 4 + 3] / 255
        if (!cancelled) setGenArea({ file: genAreaFile, mask })
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [genAreaFile, loaded, genUrls, genArea])

  // ---------- culling, selection, copy / paste / sync, virtual copies ----------

  const [filter, setFilter] = useState<CullFilter>('all')
  const visible = useMemo(() => photos.map((_p, i) => i).filter((i) => passesFilter(photos[i], filter) || i === index), [photos, filter, index])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const lastClicked = useRef<number>(-1)
  // A plain click opens a photo (and selects just it); Ctrl adds or removes, Shift a range.
  const onFilmstripClick = (i: number, ev: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    const key = photos[i]?.path
    if (!key) return
    if (ev.ctrlKey || ev.metaKey) {
      setSelected((s) => {
        const n = new Set(s.size ? s : current ? [current.path] : [])
        if (n.has(key)) n.delete(key)
        else n.add(key)
        return n
      })
      lastClicked.current = i
      return
    }
    if (ev.shiftKey && lastClicked.current >= 0) {
      const a = visible.indexOf(lastClicked.current)
      const b = visible.indexOf(i)
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelected(new Set(visible.slice(lo, hi + 1).map((j) => photos[j].path)))
        return
      }
    }
    lastClicked.current = i
    setSelected(new Set([key]))
    openIndex(i)
  }
  // The photos an action applies to: the selection when several are selected, else the open photo.
  const targets = (): string[] => {
    // Comparing: stars and flags go to the photo you last clicked.
    if (compare) return compare[comparePane] ? [compare[comparePane]] : []
    const keys = photos.filter((p) => selected.has(p.path)).map((p) => p.path)
    return keys.length > 1 ? keys : current ? [current.path] : []
  }

  // The pane you click is also the photo the side panel edits.
  const activatePane = (i: number) => {
    setComparePane(i)
    const path = compare?.[i]
    const at = path ? photos.findIndex((p) => p.path === path) : -1
    if (at >= 0 && at !== index) openIndex(at)
  }

  const startCompare = () => {
    const keys = photos.filter((p) => selected.has(p.path)).map((p) => p.path)
    if (keys.length < 2) {
      flash('Ctrl+click 2 to 4 photos in the strip, then press Compare (or C).')
      return
    }
    setComparePane(0)
    setZoom((z) => z ?? { zoom: null, cx: 0.5, cy: 0.5 })
    setCompare(keys.slice(0, 4))
    const first = photos.findIndex((p) => p.path === keys[0])
    if (first >= 0 && first !== index) openIndex(first)
  }

  const setMarks = useCallback(
    (keys: string[], patch: (m: CullMark, key: string) => CullMark) => {
      const updates: Array<{ key: string; mark: CullMark | null }> = []
      const next = photosRef.current.map((p) => {
        if (!keys.includes(p.path)) return p
        const m = patch({ stars: p.stars, flag: p.flag, reason: p.cullReason, issues: p.cullIssues, burst: p.burst, best: p.bestOfBurst }, p.path)
        updates.push({ key: p.path, mark: m })
        return { ...p, stars: m.stars || undefined, flag: m.flag, cullReason: m.reason, cullIssues: m.issues?.length ? m.issues : undefined, burst: m.burst, bestOfBurst: m.burst ? m.best : undefined }
      })
      photosRef.current = next
      setPhotos(next)
      api.setCulling(updates).catch(() => flash('Couldn’t save the rating.'))
    },
    [flash]
  )
  const rate = (keys: string[], stars: number) => setMarks(keys, (m) => ({ ...m, stars, reason: undefined }))
  const flagAs = (keys: string[], flag: CullFlag | undefined) => setMarks(keys, (m) => ({ ...m, flag, reason: undefined }))

  // Culling: bursts and blurry shots found locally, then Claude Sonnet rates every photo without stars.
  const [cullBusy, setCullBusy] = useState<string | null>(null)
  const aiCull = async () => {
    if (cullBusy) return
    // Copies share the original's pixels: rate originals only.
    const todo = photos.filter((p) => !p.stars && !p.copy)
    if (!todo.length) {
      flash('Every photo already has stars. Clear a rating (key 0) to have them checked again.')
      return
    }
    const useAi = !!settings?.hasApiKey
    const est = Math.max(0.01, todo.length * 0.005)
    const ask = useAi
      ? `Cull ${todo.length} photo${todo.length === 1 ? '' : 's'} without stars? The editor first finds bursts and blurry shots on your computer (free), then Claude Sonnet rates them, spots closed eyes and picks the best of each burst. About $${est.toFixed(2)}. You can change any rating afterwards.`
      : `Check ${todo.length} photo${todo.length === 1 ? '' : 's'} for bursts and blurry shots? This runs on your computer for free. Add an Anthropic API key in Settings to also get star ratings and closed-eye checks.`
    if (!window.confirm(ask)) return
    try {
      // 1. Local checks: sharpness and bursts (in shooting order, which is the list order).
      const stats: PhotoStats[] = []
      const jpegs: string[] = []
      for (let i = 0; i < todo.length; i++) {
        setCullBusy(`Checking ${i + 1} of ${todo.length}…`)
        const pv = await api.getPreview(todo[i].path)
        const img = await loadImage(pv.url)
        stats.push(analyzeImage(img))
        jpegs.push(useAi ? toCanvas(img, 640).toDataURL('image/jpeg', 0.8) : '')
      }
      const groups = groupBursts(stats)
      const blurry = blurryFlags(stats)
      // Burst numbers unique to this run, so bursts from different runs never merge.
      const base = Math.floor(Date.now() / 1000) * 1000
      const burstOf = (i: number) => (groups[i] >= 0 ? base + groups[i] + 1 : undefined)
      const sharpestOf = (members: number[]) => members.reduce((a, b) => (stats[b].sharp > stats[a].sharp ? b : a))
      const members = new Map<number, number[]>()
      groups.forEach((g, i) => g >= 0 && members.set(g, [...(members.get(g) ?? []), i]))
      const save = async (marks: Map<string, CullMark>, keep: (m: CullMark, next: CullMark) => CullMark) => {
        // Saved even if another project was opened meanwhile.
        const vis = new Set(photosRef.current.map((p) => p.path))
        const hidden = [...marks].filter(([k]) => !vis.has(k)).map(([key, mark]) => ({ key, mark }))
        if (hidden.length) await api.setCulling(hidden)
        setMarks([...marks.keys()].filter((k) => vis.has(k)), (m, key) => keep(m, marks.get(key) ?? m))
      }
      const nBursts = members.size
      const nBlurry = blurry.filter(Boolean).length
      if (!useAi) {
        const marks = new Map<string, CullMark>()
        todo.forEach((p, i) => {
          const g = groups[i]
          marks.set(p.path, { issues: blurry[i] ? ['blurry'] : [], burst: burstOf(i), best: g >= 0 && sharpestOf(members.get(g)!) === i })
        })
        // Ratings someone set meanwhile stay; only the checks are added.
        await save(marks, (m, n) => ({ ...m, issues: n.issues, burst: n.burst, best: n.best }))
        flash(`Found ${nBursts} burst${nBursts === 1 ? '' : 's'} (the sharpest of each is marked Best) and ${nBlurry} blurry photo${nBlurry === 1 ? '' : 's'}.`)
        return
      }
      // 2. Claude rates them, a burst at a time where it fits, so it can compare the frames.
      const batches = burstBatches(groups, 8)
      const bestChosen = new Map<number, Array<{ i: number; stars: number }>>()
      const savedMarks = new Map<string, CullMark>()
      let done = 0
      let withIssues = 0
      for (const batch of batches) {
        setCullBusy(`Rating ${Math.min(done + batch.length, todo.length)} of ${todo.length}…`)
        const previews = batch.map((i) => ({ jpeg: jpegs[i], path: todo[i].path, note: blurry[i] ? 'looks softer than the rest of the shoot' : undefined }))
        const local = new Map<number, number[]>()
        batch.forEach((i, k) => groups[i] >= 0 && local.set(groups[i], [...(local.get(groups[i]) ?? []), k]))
        const res = await api.aiCull(previews, [...local.values()].filter((b) => b.length > 1))
        // Exactly one best per burst: Claude's choice, or the best-rated and sharpest frame.
        for (const ks of local.values()) {
          const picked = ks.filter((k) => res[k]?.best)
          const one =
            picked.length === 1
              ? picked[0]
              : (picked.length ? picked : ks).reduce((a, b) => {
                  const sa = res[a]?.stars ?? 0
                  const sb = res[b]?.stars ?? 0
                  return sb > sa || (sb === sa && stats[batch[b]].sharp > stats[batch[a]].sharp) ? b : a
                })
          for (const k of ks) {
            const r = res[k]
            if (r) r.best = k === one
          }
        }
        const marks = new Map<string, CullMark>()
        batch.forEach((i, k) => {
          const r = res[k]
          if (!r) return
          const issues = [...new Set([...(r.issues ?? []), ...(blurry[i] && !r.issues?.includes('missed-focus') ? (['blurry'] as const) : [])])]
          if (issues.length) withIssues++
          const best = groups[i] >= 0 && r.best
          if (best) bestChosen.set(groups[i], [...(bestChosen.get(groups[i]) ?? []), { i, stars: r.stars }])
          marks.set(todo[i].path, { stars: r.stars, flag: r.flag === 'none' ? undefined : r.flag, reason: r.reason, issues, burst: burstOf(i), best })
        })
        for (const [k, m] of marks) savedMarks.set(k, m)
        // A rating someone set while the AI was working wins.
        await save(marks, (m, n) => (m.stars ? { ...m, issues: n.issues, burst: n.burst, best: n.best } : n))
        done += batch.length
      }
      // A burst longer than one batch got a best per batch: keep only the top one.
      for (const picks of bestChosen.values()) {
        if (picks.length < 2) continue
        const top = picks.reduce((a, b) => (b.stars > a.stars || (b.stars === a.stars && stats[b.i].sharp > stats[a.i].sharp) ? b : a))
        // Full marks (not just best: false), since a photo in another project is saved as given.
        const losers = new Map(picks.filter((p) => p !== top).map((p) => [todo[p.i].path, { ...(savedMarks.get(todo[p.i].path) ?? {}), best: false }]))
        await save(losers, (m) => ({ ...m, best: false }))
      }
      flash(
        `Rated ${done} photo${done === 1 ? '' : 's'}: ${nBursts} burst${nBursts === 1 ? '' : 's'} (best of each marked) and ${withIssues} with problems like closed eyes or blur. Use the filter to see them.`
      )
    } catch (err) {
      flash(String(err).replace(/^Error: (Error invoking remote method '[\w-]+': )?(Error: )?/, ''))
    } finally {
      setCullBusy(null)
    }
  }

  // ---------- copy edits to the next photo, a selection, or the whole gallery ----------
  // What travels is chosen in groups (remembered); by default the whole-photo look only.
  const [copyGroups, setCopyGroupsState] = useState<CopyGroup[]>(() => {
    try {
      return normalizeGroups(JSON.parse(localStorage.getItem('copyGroups') ?? 'null'))
    } catch {
      return [...DEFAULT_COPY_GROUPS]
    }
  })
  const setCopyGroups = (g: CopyGroup[]) => {
    setCopyGroupsState(g)
    try {
      localStorage.setItem('copyGroups', JSON.stringify(g))
    } catch {
      /* not remembered */
    }
  }
  const [clip, setClip] = useState<CopiedEdits | null>(null)
  const [copyPop, setCopyPop] = useState(false)
  const [copyBusy, setCopyBusy] = useState<string | null>(null)
  // The last paste, so every photo it touched can be put back in one click.
  // `after` is each photo's state right after the paste: a photo edited since then is left alone on undo.
  const [lastPaste, setLastPaste] = useState<{ label: string; before: Map<string, PhotoEdits>; after: Map<string, PhotoEdits> } | null>(null)
  const [undoToast, setUndoToast] = useState<string | null>(null)
  const undoToastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const showUndoToast = (msg: string) => {
    setUndoToast(msg)
    clearTimeout(undoToastTimer.current)
    undoToastTimer.current = setTimeout(() => setUndoToast(null), 10_000)
  }
  const nameOf = (path: string) => photos.find((p) => p.path === path)?.name ?? path.split(/[\\/]/).pop() ?? path

  /** Copy a photo's edits (loading them first if the photo hasn't been opened yet). */
  const captureFrom = async (path: string, groups = copyGroups): Promise<CopiedEdits | null> => {
    try {
      if (!editsByPath.current.has(path)) await prepare(path)
    } catch {
      return null
    }
    const e = editsByPath.current.get(path)
    return e ? captureEdits(e, groups, { name: nameOf(path), path }) : null
  }

  /** Decode selection masks for pins that arrived without one (pasted local edits). */
  const ensureMasks = async (path: string) => {
    const info = infoByPath.current.get(path)
    const maskMap = masksByPath.current.get(path)
    const e = editsByPath.current.get(path)
    if (!info || !maskMap || !e) return
    let added = false
    for (const p of e.points) {
      if (p.maskPng && !maskMap.has(p.id)) {
        maskMap.set(p.id, await pngToMask(p.maskPng, info.workW, info.workH))
        added = true
      }
    }
    if (added && currentPath.current === path) setMaskVersion((v) => v + 1)
  }

  const copySettings = async () => {
    if (!current) return
    const c = await captureFrom(current.path)
    if (!c) return
    setClip(c)
    flash(`Copied ${describeCopy(c)} from ${c.from}. Paste with Ctrl+Shift+V, or send it to every photo with Ctrl+Shift+A.`)
  }

  /** Paste a copy onto photos. Each photo keeps its own undo step, and the whole paste can be undone at once. */
  const pasteSettings = async (keys: string[], from: CopiedEdits | null = clip, where?: string) => {
    const c = from
    // Pasting back onto the source is allowed: it restores what was copied.
    const list = c ? keys : []
    if (!c || !list.length || copyBusy) return 0
    const before = new Map<string, PhotoEdits>()
    const after = new Map<string, PhotoEdits>()
    let n = 0
    let unmatched = 0
    for (const path of list) {
      if (list.length > 2) setCopyBusy(`Copying to ${n + 1} of ${list.length}…`)
      try {
        if (!editsByPath.current.has(path) || !infoByPath.current.has(path)) await prepare(path)
        const prev = editsByPath.current.get(path)
        if (!prev) continue
        before.set(path, prev)
        const size = infoByPath.current.get(path)
        mutate(path, (e) => pasteEdits(e, c, uid, { path, width: size?.workW, height: size?.workH }))
        const pasted = editsByPath.current.get(path)!
        after.set(path, pasted)
        const eff = effectiveGlobal(pasted)
        if (Object.entries(c.values).some(([k, v]) => Math.abs((eff[k as AdjustmentKey] ?? 0) - v) > 0.01)) unmatched++
        if (c.locals?.length) await ensureMasks(path)
        if (path !== currentPath.current && autoExportRef.current) {
          await saveNow(path)
          exportPhotoRef.current(path, true).catch(() => undefined)
        }
        n++
      } catch {
        /* skip photos that can't be opened */
      }
    }
    setCopyBusy(null)
    setShowOriginal(false)
    if (!n) {
      flash('Couldn’t open those photos to copy the edits.')
      return 0
    }
    const label = n === 1 ? `copy to ${nameOf([...before.keys()][0])}` : `copy to ${n} photos`
    setLastPaste({ label, before, after })
    const note = unmatched
      ? ` On ${unmatched === 1 ? '1 photo' : `${unmatched} photos`} a whole-photo comment edit pulls too far for the sliders to match exactly; turn that edit off for the exact look.`
      : ''
    showUndoToast(`Copied ${describeCopy(c)} from ${c.from} to ${where ?? (n === 1 ? nameOf([...before.keys()][0]) : `${n} photos`)}.${note}`)
    return n
  }

  /** Put back every photo the last paste changed (each photo can also undo it with Ctrl+Z). */
  const undoLastPaste = async () => {
    const last = lastPaste
    if (!last || copyBusy) return
    setLastPaste(null)
    setUndoToast(null)
    const kept: string[] = []
    for (const [path, e] of last.before) {
      // Edited again since the paste: undoing here would throw those later edits away.
      if (editsByPath.current.get(path) !== last.after.get(path)) {
        kept.push(nameOf(path))
        continue
      }
      mutate(path, (cur) => {
        // Camera Raw keys ever written stay listed, so autosave takes a removed preset out of the sidecar.
        const crsHistory = [...new Set([...(cur.crsHistory ?? []), ...Object.keys(cur.crs ?? {}), ...(e.crsHistory ?? [])])]
        return { ...e, crsHistory: crsHistory.length ? crsHistory : undefined }
      })
      if (path !== currentPath.current && autoExportRef.current) {
        await saveNow(path)
        exportPhotoRef.current(path, true).catch(() => undefined)
      }
    }
    flash(
      kept.length
        ? `Undid the ${last.label}, except on ${kept.slice(0, 3).join(', ')}${kept.length > 3 ? ` and ${kept.length - 3} more` : ''}, edited since. Use Ctrl+Z there.`
        : `Undid the ${last.label}.`
    )
  }

  // One-click destinations. "Next" and "all" follow the strip as filtered.
  const posInStrip = () => visible.indexOf(index)
  const copyToNext = async () => {
    if (!current || copyBusy) return
    const next = visible[posInStrip() + 1]
    if (next === undefined) {
      flash('This is the last photo in the strip.')
      return
    }
    const c = await captureFrom(current.path)
    const target = photos[next].path
    if (c && (await pasteSettings([target], c))) {
      setSelected(new Set([target]))
      openIndex(next)
    }
  }
  const copyToSelected = async () => {
    if (!current) return
    const others = targets().filter((k) => k !== current.path)
    if (!others.length) {
      flash('Ctrl+click or Shift+click photos in the strip, then copy to the selection.')
      return
    }
    const c = await captureFrom(current.path)
    if (c) await pasteSettings(others, c, `${others.length} selected photo${others.length === 1 ? '' : 's'}`)
  }
  const allOthers = () => visible.map((i) => photos[i].path).filter((k) => k !== current?.path)
  const copyToAll = async () => {
    if (!current) return
    const others = allOthers()
    if (!others.length) return
    const c = await captureFrom(current.path)
    if (c) await pasteSettings(others, c, filter === 'all' ? `all ${others.length} other photos` : `all ${others.length} other photos shown`)
  }
  const pasteFromPrevious = async () => {
    if (!current) return
    const prev = visible[posInStrip() - 1]
    if (prev === undefined) {
      flash('There’s no photo before this one in the strip.')
      return
    }
    const c = await captureFrom(photos[prev].path)
    if (c) await pasteSettings(targets(), c)
  }

  const makeVirtualCopy = async () => {
    if (!loaded || !edits || !current) return
    await saveNow(loaded.path)
    const entry = await api.createVirtualCopy(loaded.path, edits)
    const master = current.path.split('|')[0]
    let insertAt = photos.findIndex((p) => p.path === master) + 1
    while (insertAt < photos.length && photos[insertAt].path.startsWith(master + '|')) insertAt++
    const next = [...photos.slice(0, insertAt), entry, ...photos.slice(insertAt)]
    setPhotos(next)
    openIndex(insertAt, next)
    flash(`Made ${entry.name}. Edit it any way you like; the original keeps its own edits.`)
  }
  const removeCopy = async (i: number) => {
    const p = photos[i]
    if (!p?.copy) return
    if (!window.confirm(`Remove ${p.name}? Its edits are deleted; the original photo and its edits stay.`)) return
    // Forget everything held in memory for it, so a later copy that reuses its number starts clean.
    clearTimeout(saveTimers.current.get(p.path))
    saveTimers.current.delete(p.path)
    autoExportTimer.current?.cancel(p.path)
    dirty.current.delete(p.path)
    editsByPath.current.delete(p.path)
    infoByPath.current.delete(p.path)
    masksByPath.current.delete(p.path)
    historyByPath.current.delete(p.path)
    await api.removeVirtualCopy(p.path)
    const next = photos.filter((_q, j) => j !== i)
    setPhotos(next)
    if (currentPath.current === p.path) openIndex(Math.max(0, i - 1), next)
    else setIndex(next.findIndex((q) => q.path === currentPath.current))
  }
  const [photoMenu, setPhotoMenu] = useState(false)
  // Export with Settings › "Ask me if I also want a PSD" on: a small choice under the button.
  const [exportPop, setExportPop] = useState(false)
  useEffect(() => {
    if (!photoMenu && !copyPop && !exportPop) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return
      if (e.type === 'pointerdown' && (e.target as HTMLElement).closest('.menu-anchor')) return
      setPhotoMenu(false)
      setCopyPop(false)
      setExportPop(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', close)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', close)
    }
  }, [photoMenu, copyPop, exportPop])

  // ---------- crop, straighten, lens ----------
  const [showCrop, setShowCrop] = useState<{ path: string; url: string } | null>(null)
  const openCrop = () => {
    if (!loaded) return
    setShowCrop({ path: loaded.path, url: loaded.canvas.toDataURL('image/jpeg', 0.9) })
  }

  // ---------- AI suggested look (Claude Sonnet) ----------
  const suggestBusy = !!loaded && !!aiBusy[loaded.path]?.includes('look')
  type LookSuggestion = {
    path: string
    picks: Array<{ templateId: string; reason: string }>
    custom: { name: string; adjustments: Partial<Adjustments>; explanation: string }
  }
  // One per photo, so asking on another photo meanwhile doesn't replace it.
  const [suggestions, setSuggestions] = useState<Record<string, LookSuggestion>>({})
  const suggestion = loaded ? suggestions[loaded.path] ?? null : null
  const suggestLook = async () => {
    if (!loaded || aiBusyRef.current[loaded.path]?.includes('look')) return
    if (!settings?.hasApiKey) {
      flash('Add your Anthropic API key in Settings to get look suggestions.')
      return
    }
    const path = loaded.path
    const canvas = loaded.canvas
    let failure = ''
    await trackAi(
      path,
      'look',
      async () => {
        try {
          const jpeg = toCanvas(canvas, 1024).toDataURL('image/jpeg', 0.85)
          const res = await api.suggestLook(
            jpeg,
            templates.map((t) => ({ id: t.id, name: t.name, adjustments: t.adjustments })),
            path
          )
          setSuggestions((m) => ({ ...m, [path]: { path, ...res } }))
          return true
        } catch (err) {
          failure = String(err).replace(/^Error: (Error invoking remote method '[\w-]+': )?(Error: )?/, '')
          if (currentPath.current === path) flash(failure)
          return false
        }
      },
      (ok) => (ok ? { ok: true, text: 'Look ideas are ready' } : { ok: false, text: `Finding a look failed (${failure})` })
    )
  }
  const applySuggestedCustom = () => {
    if (!loaded || !suggestion || suggestion.path !== loaded.path) return
    const c = suggestion.custom
    setShowOriginal(false)
    mutate(loaded.path, (e) => ({
      ...e,
      global: { ...emptyEdits().global, ...c.adjustments },
      crs: undefined,
      look: { id: 'suggested', name: c.name, before: e.look?.before ?? e.global }
    }))
  }

  // ---------- suggested fixes (Claude Sonnet) ----------
  // Claude lists what it would fix; the photographer unticks what they don't want and applies
  // the rest in one click. Each fix becomes its own edit: a whole-photo pin, a pin at a spot
  // (run exactly like a typed comment, so removals keep every person untouched), or the crop.
  const [fixesByPath, setFixesByPath] = useState<Record<string, FixesState>>({})
  const [fixesBusy, setFixesBusy] = useState<string | null>(null)
  const [fixesApplying, setFixesApplying] = useState<string | null>(null)
  const setFixes = (path: string, fn: (s: FixesState) => FixesState) =>
    setFixesByPath((m) => (m[path] ? { ...m, [path]: fn(m[path]) } : m))
  const suggestFixes = async () => {
    if (!loaded || fixesBusy) return
    if (!settings?.hasApiKey) {
      flash('Add your Anthropic API key in Settings to get suggested fixes.')
      return
    }
    const path = loaded.path
    setFixesBusy(path)
    try {
      // Claude sees the photo as it looks now, so it doesn't suggest what's already done.
      const W = loaded.canvas.width
      const H = loaded.canvas.height
      const e = editsByPath.current.get(path)
      const pixels = new Uint8ClampedArray(loaded.base.data)
      if (e) {
        const layers: PreviewLayer[] = [{ adjustments: e.global }]
        const raw = masksByPath.current.get(path)
        for (const p of e.points) {
          if (!p.enabled) continue
          if (p.scope === 'global') layers.push({ adjustments: p.adjustments })
          else {
            const m = raw?.get(p.id)
            if (m) layers.push({ adjustments: p.adjustments, mask: blendMask(m, W, H, p.feather) })
          }
        }
        renderPreview(pixels, layers)
      }
      const c = document.createElement('canvas')
      c.width = W
      c.height = H
      const g2 = c.getContext('2d')!
      g2.putImageData(new ImageData(pixels, W, H), 0, 0)
      // Removals, retouching and other painted patches are layers of their own: lay them on too.
      for (const p of e?.points ?? []) {
        const f = p.enabled && p.gen?.status === 'ready' ? p.gen.file : undefined
        const url = f ? lookedGen[f] ?? genUrls[f] ?? (await api.genUrl(path, f)) : null
        if (url) g2.drawImage(await loadImage(url), 0, 0, W, H)
      }
      // An existing crop: dim what's outside it, and tell Claude, so it judges the finished frame.
      const geo = e?.geometry && !isIdentity(e.geometry) ? e.geometry : undefined
      if (geo) {
        const pts = cropCorners(W, H, geo).map(([u, v]) => [u * W, v * H] as [number, number])
        g2.save()
        g2.beginPath()
        g2.rect(0, 0, W, H)
        g2.moveTo(pts[0][0], pts[0][1])
        for (const [x, y] of pts.slice(1)) g2.lineTo(x, y)
        g2.closePath()
        g2.fillStyle = 'rgba(0,0,0,0.75)'
        g2.fill('evenodd')
        g2.restore()
      }
      const fixes = await api.suggestFixes(toCanvas(c, 1568).toDataURL('image/jpeg', 0.9), path, geo)
      setFixesByPath((m) => ({ ...m, [path]: { fixes, checked: fixes.map((f) => f.id), applied: {} } }))
      setSideTab('edits')
      setSelectedId(null)
    } catch (err) {
      flash(String(err).replace(/^Error: (Error invoking remote method '[\w-]+': )?(Error: )?/, ''))
    } finally {
      setFixesBusy(null)
    }
  }
  const applyFixes = async () => {
    if (!loaded || fixesApplying) return
    const path = loaded.path
    const photo = loaded
    const e0 = editsByPath.current.get(path)
    const state = e0 ? liveFixes(path, e0) : null
    if (!state) return
    // Undo or a deleted pin can take fixes back out; forget those so they can be applied again.
    setFixes(path, (s) => ({ ...s, applied: state.applied }))
    const chosen = state.fixes.filter((f) => state.checked.includes(f.id) && !state.applied[f.id])
    if (!chosen.length) return
    setFixesApplying(path)
    // Ctrl+Z while spots are still being selected cancels the rest of the batch.
    const epoch = epochOf(path)
    setShowOriginal(false)
    bumpQuality()
    const applied: Record<string, string> = {}
    try {
      // Whole-photo fixes and the crop are instant: one change, so one Ctrl+Z.
      const wholePins: PointEdit[] = []
      let geometry: PhotoEdits['geometry']
      for (const f of chosen) {
        if (f.apply === 'whole-photo' && f.adjustments) {
          const id = uid()
          wholePins.push({
            id,
            x: f.x,
            y: f.y,
            scope: 'global',
            thread: [
              { role: 'user', text: f.title, at: now() },
              { role: 'assistant', text: f.why || 'Applied.', at: now() }
            ],
            adjustments: { ...f.adjustments },
            feather: DEFAULT_BLEND,
            enabled: true,
            status: 'applied',
            suggested: true
          })
          applied[f.id] = id
        } else if (f.apply === 'crop' && f.geometry) {
          geometry = f.geometry
          applied[f.id] = 'crop'
        }
      }
      if (wholePins.length || geometry) {
        const cropBefore = geometry ? editsByPath.current.get(path)?.geometry : undefined
        mutate(path, (e) => ({ ...e, points: [...e.points, ...wholePins], geometry: geometry ?? e.geometry }))
        setFixes(path, (s) => ({ ...s, applied: { ...s.applied, ...applied }, cropBefore: geometry ? cropBefore : s.cropBefore }))
      }
      // Fixes at a spot: select what's there, then run it like a typed comment.
      const areaFixes = chosen.filter((f) => f.apply === 'area' && f.instruction)
      const started: string[] = []
      for (const f of areaFixes) {
        if (currentPath.current !== path || loadedRef.current?.path !== path) break
        const canvas = loadedRef.current.canvas
        const mask = await segmentAt(path, canvas, f.x, f.y)
          .then((m) => {
            let sum = 0
            for (let i = 0; i < m.length; i += 7) sum += m[i]
            return sum < 3 ? null : m
          })
          .catch(() => null)
        if (epochOf(path) !== epoch || currentPath.current !== path) break
        const fallback = !mask
        const sel = mask ?? radialMask(canvas.width, canvas.height, f.x, f.y)
        const id = uid()
        masksByPath.current.get(path)?.set(id, sel)
        const pin: PointEdit = {
          id,
          x: f.x,
          y: f.y,
          scope: 'local',
          thread: [{ role: 'user', text: f.instruction!, at: now() }],
          adjustments: {},
          maskPng: maskToPng(sel, canvas.width, canvas.height),
          feather: fallback ? DEFAULT_BLEND * 1.25 : DEFAULT_BLEND,
          enabled: true,
          status: 'thinking',
          suggested: true
        }
        mutate(path, (e) => ({ ...e, points: [...e.points, pin] }))
        setFixes(path, (s) => ({ ...s, applied: { ...s.applied, [f.id]: id } }))
        started.push(id)
      }
      if (started.length) setMaskVersion((v) => v + 1)
      if (epochOf(path) !== epoch) {
        // Undone: run only the spot fixes that are still on the photo.
        const still = new Set(editsByPath.current.get(path)?.points.map((p) => p.id))
        for (const id of started) if (still.has(id)) runInterpret(path, id, photo)
        return
      }
      if (started.length < areaFixes.length) flash('You moved to another photo, so some fixes weren’t applied. Open it again and press Apply.')
      // Each runs on its own; the edits list shows its progress, and a failure stays on its pin.
      for (const id of started) runInterpret(path, id, photo)
    } catch (err) {
      flash(String(err).replace(/^Error: /, ''))
    } finally {
      setFixesApplying(null)
    }
  }
  /** The fixes as they stand now: a fix counts as applied only while its edit is still there. */
  const liveFixes = (path: string, e: PhotoEdits): FixesState | null => {
    const s = fixesByPath[path]
    if (!s) return null
    const applied: Record<string, string> = {}
    for (const [fixId, target] of Object.entries(s.applied)) {
      const fix = s.fixes.find((f) => f.id === fixId)
      const live =
        target === 'crop' ? JSON.stringify(e.geometry ?? null) === JSON.stringify(fix?.geometry ?? null) : e.points.some((p) => p.id === target)
      if (live) applied[fixId] = target
    }
    return { ...s, applied }
  }
  const removeFix = (fixId: string) => {
    if (!loaded) return
    const path = loaded.path
    const state = fixesByPath[path]
    const target = state?.applied[fixId]
    if (!target) return
    if (target === 'crop') mutate(path, (e) => ({ ...e, geometry: state.cropBefore }))
    else {
      mutate(path, (e) => ({ ...e, points: e.points.filter((p) => p.id !== target) }))
      masksByPath.current.get(path)?.delete(target)
      setSelectedId((id) => (id === target ? null : id))
    }
    // The applied marker stays: whether a fix counts as applied is read from the edits
    // (see liveFixes), so Ctrl+Z after Remove shows it as applied again.
    setFixes(path, (s) => ({ ...s, checked: s.checked.filter((id) => id !== fixId) }))
  }
  /** Open the photo a finished AI job belongs to, with its edit selected. */
  const openNotice = async (n: { id: number; path: string; pinId?: string }) => {
    dismissNotice(n.id)
    const i = photos.findIndex((p) => p.path === n.path)
    if (i < 0) return
    setSelected(new Set([n.path]))
    await openIndex(i)
    if (n.pinId && currentPath.current === n.path && editsByPath.current.get(n.path)?.points.some((p) => p.id === n.pinId)) setSelectedId(n.pinId)
  }

  // What's in progress on this photo, shown on the photo so a change never seems to do nothing.
  const [slowPreview, setSlowPreview] = useState(false)
  useEffect(() => {
    if (!previewBusy) {
      setSlowPreview(false)
      return
    }
    const t = setTimeout(() => setSlowPreview(true), 250)
    return () => clearTimeout(t)
  }, [previewBusy])
  const busyLabel = (() => {
    const pts = edits?.points ?? []
    if (pts.some((p) => p.gen?.status === 'working')) return 'The image AI is painting… (about 20-60 seconds)'
    if (pts.some((p) => p.status === 'thinking')) return 'Claude is working on your comment…'
    if (autoBusy) return 'Colour correcting…'
    if (suggestBusy) return 'Finding a look…'
    if (fixesBusy && fixesBusy === loaded?.path) return 'Claude is reviewing this photo…'
    if (fixesApplying && fixesApplying === loaded?.path) return 'Applying the fixes…'
    return null
  })()

  // ---------- keyboard ----------

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const typing = (t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'range') || t.tagName === 'TEXTAREA'
      const mod = e.ctrlKey || e.metaKey
      // Undo / redo work everywhere except while typing (sliders included).
      if (!typing && mod && current && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) {
        e.preventDefault()
        stepHistory(current.path, e.key.toLowerCase() === 'y' || e.shiftKey ? 'redo' : 'undo')
        return
      }
      if (!typing && mod && e.shiftKey && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault()
        copySettings()
        return
      }
      if (!typing && mod && e.shiftKey && !e.altKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault()
        if (clip) pasteSettings(targets())
        else flash('Copy a photo’s edits first (Ctrl+Shift+C).')
        return
      }
      if (!typing && mod && e.altKey && (e.key === 'v' || e.key === 'V' || e.code === 'KeyV')) {
        e.preventDefault()
        pasteFromPrevious()
        return
      }
      if (!typing && mod && e.shiftKey && e.key === 'ArrowRight' && current) {
        e.preventDefault()
        copyToNext()
        return
      }
      if (!typing && mod && e.shiftKey && (e.key === 's' || e.key === 'S') && current) {
        e.preventDefault()
        copyToSelected()
        return
      }
      if (!typing && mod && e.shiftKey && (e.key === 'a' || e.key === 'A') && current) {
        e.preventDefault()
        copyToAll()
        return
      }
      if (!typing && mod && e.key === "'") {
        e.preventDefault()
        makeVirtualCopy()
        return
      }
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return
      if (showCrop) return
      if (e.key === 'Escape' && previewLook) {
        setPreviewLook(null)
        return
      }
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey
      const pos = visible.indexOf(index)
      if (plain && (e.key === 'z' || e.key === 'Z') && current && !compare) {
        setZoom((z) => (z && z.zoom != null ? null : { zoom: 1, cx: 0.5, cy: 0.5, aroundMouse: true }))
        return
      }
      if (plain && (e.key === 'c' || e.key === 'C') && current) {
        if (compare) setCompare(null)
        else startCompare()
        return
      }
      if (compare && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        e.preventDefault()
        activatePane(Math.max(0, Math.min(compare.length - 1, comparePane + (e.key === 'ArrowRight' ? 1 : -1))))
        return
      }
      if (e.key === 'Escape' && paintSel && !compare) {
        togglePaintSel(false)
        return
      }
      if (plain && (e.key === 'b' || e.key === 'B') && current && !compare) {
        togglePaintSel(!paintSel)
        return
      }
      if (e.key === 'Escape' && retouch && !compare) {
        setRetouch(null)
        return
      }
      if (e.key === 'Escape' && (compare || zoomedIn)) {
        if (compare) setCompare(null)
        else setZoom(null)
        return
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault()
        const next = visible[pos + 1]
        if (next !== undefined) {
          setSelected(new Set([photos[next].path]))
          openIndex(next)
        }
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault()
        const prev = visible[pos - 1]
        if (prev !== undefined) {
          setSelected(new Set([photos[prev].path]))
          openIndex(prev)
        }
      } else if (plain && /^[0-5]$/.test(e.key) && current) {
        rate(targets(), Number(e.key))
      } else if (plain && (e.key === 'p' || e.key === 'P') && current) {
        flagAs(targets(), 'pick')
      } else if (plain && (e.key === 'x' || e.key === 'X') && current) {
        flagAs(targets(), 'reject')
      } else if (plain && (e.key === 'u' || e.key === 'U') && current) {
        flagAs(targets(), undefined)
      } else if (e.key === 'Escape' && maskTool) {
        setMaskTool(null)
      } else if (plain && (e.key === 'o' || e.key === 'O') && selectedId) {
        setShowMask((v) => !v)
      } else if (e.key === 'Escape') {
        setDraft(null)
        setSelectedId(null)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId) {
        deletePin(selectedId)
      } else if (e.key === '\\') {
        setShowOriginal(true)
      } else if ((e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        setHidePins(!hidePins)
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === '\\') setShowOriginal(false)
    }
    const onBlur = () => setShowOriginal(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  })

  // Before the window closes: write any pending autosaves, queue final renders, then close.
  const closeRef = useRef<() => Promise<void>>(async () => undefined)
  closeRef.current = async () => {
    await Promise.all([...saveTimers.current.keys()].map((p) => saveNow(p)))
    if (settings?.autoExport) for (const p of [...dirty.current]) await exportPhoto(p, true).catch(() => undefined)
  }
  useEffect(
    () =>
      api.onPrepareClose(() => {
        closeRef.current().finally(() => api.readyToClose())
      }),
    []
  )

  // ---------- drag and drop ----------

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => api.pathForFile(f))
      .filter(Boolean)
    // A dropped folder becomes a project; loose photos just open.
    if (paths.length === 1 && !/\.[a-z0-9]{2,5}$/i.test(paths[0])) {
      api.projectForFolder(paths[0]).then(({ project: p }) => openProject(p))
    } else openPaths(paths)
  }

  // ---------- render ----------

  const selectedPin = edits?.points.find((p) => p.id === selectedId) ?? null
  const selectedIndex = edits?.points.findIndex((p) => p.id === selectedId) ?? -1
  const current = photos[index]
  // While another photo is loading, `loaded`/`edits` still hold the previous one: keep its
  // controls out of reach so nothing edits the wrong photo.
  const ready = !!(current && loaded && edits && loaded.path === current.path)
  const status = current ? exportStatus[current.path] : undefined

  return (
    <div
      className={dragOver ? 'app drag-over' : 'app'}
      onDragOver={(e) => {
        e.preventDefault()
        setDragOver(true)
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false)
      }}
      onDrop={onDrop}
    >
      <header className="toolbar">
        <div className="tb-section tb-left">
          <button
            className="project-switch"
            onClick={async () => {
              setProjects(await api.listProjects())
              setShowProjects(true)
            }}
            title="Your projects: every folder you've worked in"
          >
            <Icon name="folder" />
            <span className="project-switch-label">{project ? project.name : 'Projects'}</span>
            <span className="chev">
              <Icon name="chevron" size={12} />
            </span>
          </button>
          {project && (
            <button className="tb-icon" onClick={() => setShowStudio(true)} title="Client gallery: link this project to a client gallery on your studio site" aria-label="Client gallery">
              <Icon name="people" />
            </button>
          )}
          {current && (
            <>
              <div className="tb-group" role="group" aria-label="History">
                <button
                  className="tb-icon"
                  onClick={() => stepHistory(current.path, 'undo')}
                  disabled={!ready || !historyByPath.current.get(current.path)?.past.length}
                  title="Undo (Ctrl+Z)"
                  aria-label="Undo"
                  data-tick={historyTick}
                >
                  <Icon name="undo" />
                </button>
                <button
                  className="tb-icon"
                  onClick={() => stepHistory(current.path, 'redo')}
                  disabled={!ready || !historyByPath.current.get(current.path)?.future.length}
                  title="Redo (Ctrl+Y or Ctrl+Shift+Z)"
                  aria-label="Redo"
                >
                  <Icon name="redo" />
                </button>
              </div>
              <span className={`save-state ${saveState}`} title="Every change saves automatically">
                {saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Not saved' : 'Saved'}
              </span>
            </>
          )}
        </div>

        <div className="tb-section tb-center">
          {current && (
            <div className="tb-group" role="group" aria-label="View">
              <button
                className={`tb-icon ${zoomedIn && !compare ? 'active' : ''}`}
                onClick={() => setZoom((z) => (z && z.zoom != null ? null : { zoom: 1, cx: 0.5, cy: 0.5 }))}
                disabled={!ready || !!compare}
                title={zoomedIn && !compare ? 'Fit photo (Z)' : 'Zoom to 100% to check sharpness, noise and detail (Z). You can keep editing while zoomed in.'}
                aria-label="Zoom 100%"
                aria-pressed={zoomedIn && !compare}
              >
                <Icon name="zoom" />
              </button>
              <button
                className={`tb-icon ${compare ? 'active' : ''}`}
                onClick={() => (compare ? setCompare(null) : startCompare())}
                title={compare ? 'Close compare (C)' : 'Compare the selected photos side by side, zoomed together (C). Ctrl+click photos to select them.'}
                aria-label="Compare"
                aria-pressed={!!compare}
              >
                <Icon name="compare" />
              </button>
              <button
                className={`tb-icon ${showOriginal ? 'active' : ''}`}
                onPointerDown={() => setShowOriginal(true)}
                onPointerUp={() => setShowOriginal(false)}
                onPointerLeave={() => setShowOriginal(false)}
                title="Hold to see the original (or hold \\)"
                aria-label="Hold for before"
              >
                <Icon name="before" />
              </button>
              <button
                className={`tb-icon ${hidePins ? 'active' : ''}`}
                onClick={() => setHidePins(!hidePins)}
                title={hidePins ? 'Show the edit pins (H)' : 'Hide the edit pins to see the photo clean (H)'}
                aria-label={hidePins ? 'Show pins' : 'Hide pins'}
                aria-pressed={hidePins}
              >
                <Icon name={hidePins ? 'pinOff' : 'pin'} />
              </button>
            </div>
          )}
        </div>

        <div className="tb-section tb-right">
          {current && (
            <>
              <span className="menu-anchor">
                <button
                  className={`tb-text ${copyPop ? 'active' : ''}`}
                  onClick={() => {
                    setPhotoMenu(false)
                    setCopyPop((v) => !v)
                  }}
                  disabled={!ready}
                  title="Copy this photo’s colour, grading and light to the next photo, a selection or every photo"
                >
                  <Icon name="copy" />
                  Copy edits
                  <span className="chev">
                    <Icon name="chevron" size={12} />
                  </span>
                </button>
                {copyPop && current && (
                  <CopyEditsPopover
                    fromName={current.name}
                    groups={copyGroups}
                    onGroups={setCopyGroups}
                    nextName={visible[posInStrip() + 1] !== undefined ? photos[visible[posInStrip() + 1]].name : null}
                    selectedCount={targets().filter((k) => k !== current.path).length}
                    allCount={allOthers().length}
                    filtered={filter !== 'all'}
                    busy={copyBusy}
                    clipFrom={clip?.from ?? null}
                    undoLabel={lastPaste?.label ?? null}
                    onNext={() => {
                      setCopyPop(false)
                      copyToNext()
                    }}
                    onSelected={copyToSelected}
                    onAll={copyToAll}
                    onCopy={() => {
                      setCopyPop(false)
                      copySettings()
                    }}
                    onPaste={() => pasteSettings(targets())}
                    onPastePrevious={pasteFromPrevious}
                    onUndo={undoLastPaste}
                  />
                )}
              </span>
              <span className="menu-anchor">
                <button
                  className={`tb-icon ${photoMenu ? 'active' : ''}`}
                  onClick={() => {
                    setCopyPop(false)
                    setPhotoMenu((v) => !v)
                  }}
                  disabled={!ready}
                  title="Photo: copy, paste and sync edits, virtual copies"
                  aria-label="Photo menu"
                  aria-haspopup="menu"
                  aria-expanded={photoMenu}
                >
                  <Icon name="more" />
                </button>
                {photoMenu && (
                  <div className="menu align-right" role="menu" onClick={() => setPhotoMenu(false)}>
                    <button onClick={copySettings}>
                      Copy edits <kbd>Ctrl+Shift+C</kbd>
                    </button>
                    <button onClick={() => pasteSettings(targets())} disabled={!clip}>
                      Paste edits{clip ? ` from ${clip.from}` : ''} <kbd>Ctrl+Shift+V</kbd>
                    </button>
                    <button onClick={pasteFromPrevious} disabled={posInStrip() <= 0}>
                      Paste from previous photo <kbd>Ctrl+Alt+V</kbd>
                    </button>
                    <div className="menu-sep" />
                    <button onClick={copyToNext} disabled={visible[posInStrip() + 1] === undefined}>
                      Copy edits to next photo <kbd>Ctrl+Shift+→</kbd>
                    </button>
                    <button onClick={copyToSelected} disabled={targets().length < 2}>
                      Copy edits to selected photos <kbd>Ctrl+Shift+S</kbd>
                    </button>
                    <button onClick={copyToAll} disabled={!allOthers().length}>
                      Copy edits to all photos <kbd>Ctrl+Shift+A</kbd>
                    </button>
                    {lastPaste && <button onClick={undoLastPaste}>Undo {lastPaste.label}</button>}
                    <div className="menu-sep" />
                    <button onClick={makeVirtualCopy}>
                      Make a virtual copy <kbd>Ctrl+'</kbd>
                    </button>
                    {current?.copy ? <button onClick={() => removeCopy(index)}>Remove this virtual copy</button> : null}
                  </div>
                )}
              </span>
            </>
          )}
          {update?.state === 'downloading' && (
            <span className="update-pill" title="A new version is downloading in the background. Keep working.">
              <span className="spinner" /> Updating{update.percent ? ` ${update.percent}%` : '…'}
              <span className="update-bar">
                <span style={{ width: `${Math.max(4, update.percent ?? 0)}%` }} />
              </span>
            </span>
          )}
          {update?.state === 'ready' && (
            <button className="update-ready" onClick={() => api.installUpdate()} title={`Saves your work, installs the new version${update.version ? ` (${update.version})` : ''} and opens the app again`}>
              Restart to update
            </button>
          )}
          <button className="tb-icon" onClick={() => setShowSettings(true)} title="Settings" aria-label="Settings">
            <Icon name="gear" />
          </button>
          {current && (
            <>
              {status?.state === 'done' && status.files?.[0] && (
                <button className="tb-icon" onClick={() => api.showInFolder(status.files![0])} title="Show the exported file in its folder" aria-label="Show file">
                  <Icon name="check" />
                </button>
              )}
              <span className="menu-anchor">
                <button
                  className="primary tb-export"
                  onClick={() => {
                    if (!settings?.askPsd) return void exportPhoto(current.path)
                    setPhotoMenu(false)
                    setCopyPop(false)
                    setExportPop((v) => !v)
                  }}
                  disabled={!ready}
                  title={
                    settings?.askPsd
                      ? 'Export through Photoshop to the edited folder: a full-quality JPEG, and a layered PSD if you want one'
                      : 'Export a full-quality JPEG through Photoshop to the edited folder next to your originals'
                  }
                >
                  <Icon name="share" />
                  {status?.state === 'rendering' ? 'Exporting…' : 'Export'}
                </button>
                {exportPop && (
                  <div className="copy-pop export-pop" role="dialog" aria-label="Export" onPointerDown={(e) => e.stopPropagation()}>
                    <div className="copy-pop-head">
                      <div className="copy-pop-title">Also save a PSD?</div>
                      <div className="copy-pop-sub">Goes to the edited folder next to {current.name}</div>
                    </div>
                    <div className="copy-targets">
                      <button
                        className="copy-target primary-target"
                        autoFocus
                        onClick={() => {
                          setExportPop(false)
                          exportPhoto(current.path)
                        }}
                      >
                        <span className="copy-target-icon">J</span>
                        <span className="copy-target-text">
                          <span className="copy-target-name">JPEG only</span>
                          <span className="copy-target-meta">Full resolution, max quality</span>
                        </span>
                      </button>
                      <button
                        className="copy-target"
                        onClick={() => {
                          setExportPop(false)
                          exportPhoto(current.path, false, true)
                        }}
                      >
                        <span className="copy-target-icon">P</span>
                        <span className="copy-target-text">
                          <span className="copy-target-name">JPEG + layered PSD</span>
                          <span className="copy-target-meta">16-bit, each edit on its own layer</span>
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </span>
            </>
          )}
        </div>
      </header>

      <div className="main">
        <aside className="left">
          {photos.length ? (
            <Filmstrip
              photos={photos}
              visible={visible}
              index={index}
              selected={selected}
              onSelect={(i, ev) => onFilmstripClick(i, ev)}
              onStars={(i, n) => rate(selected.has(photos[i].path) && selected.size > 1 ? targets() : [photos[i].path], n)}
              onFlag={(i, f) => flagAs(selected.has(photos[i].path) && selected.size > 1 ? targets() : [photos[i].path], f)}
              onRemoveCopy={removeCopy}
              exportStatus={exportStatus}
              filter={filter}
              onFilter={setFilter}
              cullBusy={cullBusy}
              onAiCull={aiCull}
              aiBusy={aiBusy}
              aiFresh={aiFresh}
            />
          ) : (
            <div className="empty-side">No photos yet</div>
          )}
        </aside>

        <section className={(retouch || paintSel) && !compare ? "center retouching" : "center"}>
          {current && !compare && (
            <div className="tool-strip" role="toolbar" aria-label="Tools">
              <div className="tool-group">
                <span className="tool-label">Brush</span>
                <div className="tb-group">
                  <button
                    className={paintSel ? 'active' : ''}
                    onClick={() => togglePaintSel(!paintSel)}
                    disabled={!ready}
                    title="Paint over the area you want to change, then say what you want (B). Colour tweaks and AI edits change only what you painted."
                  >
                    <Icon name="brush" size={14} />
                    Paint to edit
                  </button>
                </div>
                {paintSel && (
                  <div className="tb-group sizes" role="group" aria-label="Brush size">
                    {(
                      [
                        ['S', 0.01],
                        ['M', 0.025],
                        ['L', 0.05],
                        ['XL', 0.09]
                      ] as const
                    ).map(([label, v]) => (
                      <button key={label} className={paintSize === v ? 'active' : ''} onClick={() => setPaintSize(v)} title={`Brush size ${label}`}>
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <span className="tool-divider" />
              <div className="tool-group">
                <span className="tool-label">Retouch</span>
                <div className="tb-group">
                  {(Object.keys(RETOUCH_LABEL) as RetouchTool[]).map((t) => (
                    <button
                      key={t}
                      className={retouch === t ? 'active' : ''}
                      onClick={() => setRetouch(retouch === t ? null : t)}
                      disabled={!ready}
                      title={`${RETOUCH_LABEL[t]}: click on the photo. No AI, nothing leaves your computer.`}
                    >
                      {RETOUCH_LABEL[t]}
                    </button>
                  ))}
                </div>
                {(retouch === 'heal' || retouch === 'eyes' || retouch === 'teeth') && (
                  <label className="retouch-size" title="Brush size">
                    Size
                    <input type="range" min={0.003} max={0.05} step={0.001} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
                  </label>
                )}
              </div>
              <span className="tool-hint">
                {retouch ? (
                  retouchBusy ? (
                    <>
                      <span className="spinner" /> Working…
                    </>
                  ) : (
                    'Click on the photo · Esc to stop'
                  )
                ) : paintSel ? (
                  'Paint the area · Esc to stop'
                ) : (
                  'Click the photo to comment on any spot'
                )}
              </span>
            </div>
          )}
          {!current && (
            <div className="empty">
              <h1>Drop photos or a folder here</h1>
              <p>Or use Open photos, Open folder, or Connect folder above. RAW files are supported.</p>
              <p className="muted">
                Click anywhere on a photo and say what to change. Use ← → to move between photos. Every change saves automatically, and
                finished files go to an <b>edited</b> folder next to your originals.
              </p>
            </div>
          )}
          {current && loadError && <div className="empty">Couldn’t open {current.name}: {loadError}</div>}
          {compare && (
            <div className={`compare-grid n${compare.length}`}>
              {compare.map((path, i) => {
                const entry = photos.find((p) => p.path === path)
                const dims = fullDims[path]
                if (!dims)
                  return (
                    <div key={path} className="detail-view">
                      <div className="empty">
                        <span className="spinner" /> Opening {entry?.name ?? 'photo'}…
                      </div>
                    </div>
                  )
                return (
                  <DetailView
                    key={path}
                    fullW={dims.w}
                    fullH={dims.h}
                    view={zoom ?? { zoom: null, cx: 0.5, cy: 0.5 }}
                    onView={setZoom}
                    render={(u0, v0, u1, v1, w, h) => renderDetail(path, showOriginal, u0, v0, u1, v1, w, h)}
                    renderKey={`${editKey(path)}:${showOriginal}:${compareTick}`}
                    active={i === comparePane}
                    onActivate={() => activatePane(i)}
                    label={
                      <>
                        {entry?.name ?? path}
                        {entry?.stars ? <span className="detail-stars"> {'★'.repeat(entry.stars)}</span> : null}
                        {entry?.flag === 'pick' ? <span className="detail-pick"> ⚑ Pick</span> : entry?.flag === 'reject' ? <span className="detail-reject"> ✕ Reject</span> : null}
                      </>
                    }
                  />
                )
              })}
            </div>
          )}
          {!compare && current && loaded && edits && loaded.path === current.path && (
            <Viewer
              width={loaded.canvas.width}
              height={loaded.canvas.height}
              rendered={rendered}
              original={loaded.canvas}
              showOriginal={showOriginal}
              pins={hidePins || showOriginal ? [] : edits.points}
              selectedId={selectedId}
              draft={draft}
              genUrls={edits.points
                .filter((p) => p.enabled && p.gen?.status === 'ready' && p.gen.file && genUrls[p.gen.file])
                .map((p) => lookedGen[p.gen!.file!] ?? genUrls[p.gen!.file!])}
              crop={edits.geometry && !isIdentity(edits.geometry) && !showCrop ? cropCorners(loaded.canvas.width, loaded.canvas.height, edits.geometry) : null}
              overlayMask={
                liveMask ??
                (draft?.masks && !showOriginal
                  ? draft.masks[draft.pick ?? 0] ?? null
                  : (showMask && selectedId && !hidePins && !showOriginal
                      ? genAreaFile && genArea?.file === genAreaFile
                        ? genArea.mask
                        : featheredMasks.get(selectedId) ?? null
                      : null))
              }
              outlineMask={
                liveMask ??
                (draft?.masks && !showOriginal
                  ? draft.masks[draft.pick ?? 0] ?? null
                  : showMask && selectedId && !hidePins && !showOriginal && !genAreaFile
                    ? masksByPath.current.get(loaded.path)?.get(selectedId) ?? null
                    : null)
              }
              maskTool={selectedId ? maskTool : null}
              brushSize={paintSel ? paintSize : maskBrush}
              onBrush={onBrush}
              paintSelect={paintSel}
              onPaintSelect={onPaintSelect}
              onDraftPick={(pick) => setDraft((d) => (d ? { ...d, pick } : d))}
              onClickImage={onClickImage}
              onSelectPin={(id) => {
                setDraft(null)
                setSelectedId(id)
              }}
              onSubmitDraft={onSubmitDraft}
              onCancelDraft={() => setDraft(null)}
              fullW={fullDims[loaded.path]?.w ?? loaded.info.fullWidth}
              fullH={fullDims[loaded.path]?.h ?? loaded.info.fullHeight}
              view={zoom}
              onView={setZoom}
              renderRegion={(u0, v0, u1, v1, w, h) => renderDetail(loaded.path, showOriginal, u0, v0, u1, v1, w, h)}
              renderKey={`${loaded.path}:${editKey(loaded.path)}:${showOriginal}:${previewLook?.path === loaded.path ? previewLook.t.id : ""}`}
            />
          )}
          {!compare && current && (!loaded || loaded.path !== current.path) && !loadError && (
            <div className="empty">
              <span className="spinner" /> Opening {current.name}…
            </div>
          )}
          {current && loaded?.path === current.path && (busyLabel || slowPreview) && (
            <div className="busy-chip" role="status">
              <span className="spinner" /> {busyLabel ?? 'Updating preview…'}
            </div>
          )}
          {current && loaded?.path === current.path && onWindows && !compare && !showOriginal && (
            <button
              className={`true-color-chip ${zoomedIn ? 'fast' : trueState.s}`}
              onClick={() => {
                if (trueState.s === 'error') {
                  psDownUntil.current = 0
                  setTrueRetry((n) => n + 1)
                } else setTrueOn(!trueOn)
              }}
              title={
                zoomedIn
                  ? 'Close-ups use the fast preview. Zoom back out to see the true colours from Photoshop.'
                  : trueState.s === 'error'
                    ? `Photoshop couldn't render the true colours: ${trueState.msg ?? ''} Click to try again.`
                    : trueOn
                      ? 'True colour: once you pause, Photoshop renders exactly what the export will look like and shows it here. Click to turn off.'
                      : 'Showing the fast preview only. Click to see the true colours from Photoshop once you pause.'
              }
            >
              <span className="dot" />
              {zoomedIn || previewLook?.path === current.path
                ? 'Fast preview'
                : trueState.s === 'shown'
                  ? 'True colour'
                  : trueState.s === 'rendering'
                    ? 'Fast preview · rendering true colour…'
                    : trueState.s === 'waiting'
                      ? 'Fast preview'
                      : trueState.s === 'error'
                        ? 'True colour unavailable'
                        : 'Fast preview · true colour off'}
            </button>
          )}
          {current && !compare && previewLook?.path === current.path && (
            <div className="look-hud" role="status">
              <span className="look-hud-name">{previewLook.t.name}</span>
              <span className="look-hud-keys">
                <kbd>↑</kbd>
                <kbd>↓</kbd> browse · <kbd>↵</kbd> apply · <kbd>esc</kbd> revert
              </span>
            </div>
          )}
          {current && !compare && !zoomedIn && (
            <div className="caption">
              {current.name} · {index + 1} of {photos.length}
              {loaded?.info.fullWidth ? ` · ${loaded.info.fullWidth}×${loaded.info.fullHeight}` : ''}
              {showOriginal ? ' · Showing original' : ''}
            </div>
          )}
        </section>

        <aside className="right">
          <div className="side-tabs" role="tablist">
            <button role="tab" className={sideTab === 'photo' ? 'active' : ''} onClick={() => { setSideTab('photo'); setSelectedId(null) }}>
              Whole photo
            </button>
            <button role="tab" className={sideTab === 'edits' ? 'active' : ''} onClick={() => setSideTab('edits')}>
              Point edits{edits && edits.points.length ? ` (${edits.points.length})` : ''}
            </button>
            <button role="tab" className={sideTab === 'looks' ? 'active' : ''} onClick={() => { setSideTab('looks'); setSelectedId(null) }}>
              Looks
            </button>
          </div>
          {!ready || !edits || !loaded ? (
            <p className="muted side-empty">{current ? 'Loading…' : 'Open a project to start.'}</p>
          ) : sideTab === 'edits' ? (
            selectedPin ? (
              <PinPanel
                pin={selectedPin}
                index={selectedIndex}
                onReply={onReply}
                onAdjust={(k: AdjustmentKey, v) => {
                  setShowOriginal(false)
                  bumpQuality()
                  updatePin(loaded.path, selectedPin.id, (p) => ({ ...p, adjustments: { ...p.adjustments, [k]: v } }))
                }}
                onUpdate={(patch) => updatePin(loaded.path, selectedPin.id, (p) => ({ ...p, ...patch }))}
                onDelete={() => deletePin(selectedPin.id)}
                onClose={() => setSelectedId(null)}
                showMask={showMask}
                onRegenerate={() => regenerate(selectedPin.id)}
                onToggleMask={() => setShowMask((v) => !v)}
                maskTool={maskTool}
                onMaskTool={(t) => {
                  setMaskTool(t)
                  if (t) setShowMask(true)
                }}
                brushSize={maskBrush}
                onBrushSize={setMaskBrush}
                autoMask={autoMask}
                onAutoMask={setAutoMask}
                onMaskOp={maskOp}
                maskBusy={maskBusy}
              />
            ) : (
              <div className="global-panel">
                <FixesPanel
                  state={liveFixes(loaded.path, edits)}
                  busy={fixesBusy === loaded.path}
                  applying={fixesApplying === loaded.path}
                  onSuggest={suggestFixes}
                  onToggle={(id) =>
                    setFixes(loaded.path, (s) => ({ ...s, checked: s.checked.includes(id) ? s.checked.filter((x) => x !== id) : [...s.checked, id] }))
                  }
                  onApply={applyFixes}
                  onRemove={removeFix}
                />
                {edits.points.length ? (
                  <div className="pin-list">
                    {edits.points.map((p, i) => (
                      <div key={p.id} className={p.enabled ? 'pin-list-item' : 'pin-list-item off'}>
                        <button className="pin-list-open" onClick={() => setSelectedId(p.id)} title="Open this edit">
                          <span className="pin-badge">{i + 1}</span>
                          <span className="pin-list-text">{p.thread[0]?.text}</span>
                          {p.gen && <span className="pin-kind">AI</span>}
                          {p.suggested && !p.gen && <span className="pin-kind" title="Added by Suggest fixes">Fix</span>}
                          {(p.status === 'thinking' || p.gen?.status === 'working') && <span className="muted">…</span>}
                        </button>
                        <button
                          className="icon-button"
                          onClick={() => updatePin(loaded.path, p.id, (x) => ({ ...x, enabled: !x.enabled }))}
                          title={p.enabled ? 'Hide this edit (keeps it, so you can turn it back on)' : 'Show this edit again'}
                          aria-label={p.enabled ? 'Hide edit' : 'Show edit'}
                        >
                          {p.enabled ? '◉' : '○'}
                        </button>
                        <button className="icon-button danger-hover" onClick={() => deletePin(p.id)} title="Remove just this edit (Ctrl+Z brings it back)" aria-label="Remove edit">
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="muted">No point edits yet.</p>
                )}
                <p className="muted tip">Click anywhere on the photo and say what you want there: "brighten her face", "make this sky blue", "remove the sign".</p>
              </div>
            )
          ) : sideTab === 'looks' ? (
            <div className="global-panel">
              <div className="suggest-box">
                <div className="panel-header">
                  <span className="panel-title">Suggested for this photo</span>
                  <button className="small" onClick={suggestLook} disabled={suggestBusy} title="Claude Sonnet looks at this photo and picks the best of your looks, plus one look made just for it">
                    {suggestBusy ? 'Looking…' : suggestion && suggestion.path === loaded.path ? 'Suggest again' : 'Suggest a look'}
                  </button>
                </div>
                {suggestion && suggestion.path === loaded.path ? (
                  <div className="suggest-list">
                    {suggestion.picks.map((p) => {
                      const t = templates.find((x) => x.id === p.templateId)
                      if (!t) return null
                      return (
                        <div key={p.templateId} className="suggest-item" onMouseEnter={() => tryLook(t)} onMouseLeave={() => tryLook(null)}>
                          <div>
                            <b>{t.name}</b>
                            <div className="muted">{p.reason}</div>
                          </div>
                          <button className="small" onClick={() => applyTemplateTo(t, false)}>
                            Apply
                          </button>
                        </div>
                      )
                    })}
                    <div className="suggest-item custom">
                      <div>
                        <b>{suggestion.custom.name}</b> <span className="pin-kind">New</span>
                        <div className="muted">{suggestion.custom.explanation}</div>
                      </div>
                      <button className="small" onClick={applySuggestedCustom}>
                        Apply
                      </button>
                    </div>
                    {!suggestion.picks.length && templates.length > 0 && <p className="muted">None of your saved looks suits this one well.</p>}
                  </div>
                ) : (
                  <p className="muted">Claude picks the best of your looks for this photo and designs one just for it. You can remove any look in one click.</p>
                )}
              </div>
              <TemplatesPanel
                templates={templates}
                previewId={previewLook?.path === loaded.path ? previewLook.t.id : null}
                appliedId={edits.look?.id ?? null}
                thumbs={lookThumbs.path === loaded.path ? lookThumbs.urls : {}}
                onPreview={tryLook}
                photoCount={photos.length}
                editedCount={photos.filter((p) => p.edited).length}
                busy={templateBusy}
                onSave={saveLookAsTemplate}
                onLearn={learnTemplate}
                onApply={applyTemplateTo}
                onImport={importTemplatesFromFiles}
                onShare={async (t) => {
                  const f = await api.exportTemplate(t.id)
                  if (f) flash(`Saved “${t.name}” to ${f}. Send that file to anyone using AI Photo Editor.`)
                }}
                onDelete={async (t) => setTemplates(await api.deleteTemplate(t.id))}
              />
            </div>
          ) : (
            <div className="global-panel">
              <div className="panel-header">
                <span className="panel-title">Light &amp; colour</span>
                <span className="panel-actions">
                  <button
                    className="ghost small"
                    onClick={() => mutate(loaded.path, (e) => ({ ...e, global: emptyEdits().global, crs: undefined, look: undefined }))}
                    title="Reset every whole-photo slider and remove the applied look (point edits stay)"
                  >
                    Reset
                  </button>
                </span>
              </div>
              <div className="auto-row">
                <button
                  className="small"
                  onClick={autoColor}
                  disabled={autoBusy || !!autoAll}
                  title="Measures this photo and corrects it like a pro colourist: white balance from its greys, exposure, highlights, shadows, colour and natural skin, then Claude refines it. Sets the sliders below, so you can fine-tune them."
                >
                  {autoBusy ? 'Correcting…' : 'Auto colour'}
                </button>
                {autoAll ? (
                  <button className="ghost small" onClick={() => (autoAllStop.current = true)} title="Stop after the photos already being corrected">
                    Stop {autoAll.done}/{autoAll.total}
                  </button>
                ) : (
                  <button
                    className="ghost small"
                    disabled={autoBusy || photos.length < 2}
                    onClick={() => autoColorMany(targets().length > 1 ? targets() : photos.map((p) => p.path))}
                    title="Auto colour every photo (or the Ctrl+clicked ones), each measured and corrected on its own"
                  >
                    {targets().length > 1 ? `Auto colour ${targets().length} selected` : 'Auto colour all photos'}
                  </button>
                )}
              </div>
              {edits.look && (
                <div className="look-chip">
                  <span>
                    Look: <b>{edits.look.name}</b>
                  </span>
                  <button
                    className="link-button"
                    onClick={() => {
                      setShowOriginal(false)
                      mutate(loaded.path, (e) => ({ ...e, global: e.look?.before ?? e.global, crs: undefined, look: undefined }))
                    }}
                    title="Take this look off and go back to your sliders from before it"
                  >
                    Remove look
                  </button>
                </div>
              )}
              <div className="geo-box">
                <div className="geo-row">
                  <button className="small" onClick={openCrop}>
                    Crop &amp; straighten…
                  </button>
                  {edits.geometry && !isIdentity(edits.geometry) && (
                    <>
                      <span className="muted">
                        {Math.abs(edits.geometry.angle) >= 0.05 ? `${edits.geometry.angle > 0 ? '+' : ''}${edits.geometry.angle.toFixed(1)}°` : 'Cropped'}
                      </span>
                      <button className="link-button" onClick={() => mutate(loaded.path, (e) => ({ ...e, geometry: undefined }))}>
                        Remove crop
                      </button>
                    </>
                  )}
                </div>
                <label className="check" title="Camera Raw's lens profile: fixes the dark corners and, when there are no point edits, the barrel distortion of your lens">
                  <input
                    type="checkbox"
                    checked={!!edits.lens?.profile}
                    onChange={(e) => mutate(loaded.path, (x) => ({ ...x, lens: { profile: e.target.checked, chromatic: !!x.lens?.chromatic } }))}
                  />
                  Lens profile corrections
                </label>
                <label className="check" title="Removes purple and green fringes along high-contrast edges">
                  <input
                    type="checkbox"
                    checked={!!edits.lens?.chromatic}
                    onChange={(e) => mutate(loaded.path, (x) => ({ ...x, lens: { profile: !!x.lens?.profile, chromatic: e.target.checked } }))}
                  />
                  Remove colour fringing
                </label>
                {(edits.lens?.profile || edits.lens?.chromatic) && <p className="muted small-note">Lens fixes are applied by Camera Raw in the exported file.</p>}
              </div>
              <Sliders
                values={edits.global}
                onChange={(k, v) => {
                  setShowOriginal(false)
                  bumpQuality()
                  mutate(loaded.path, (e) => ({ ...e, global: { ...e.global, [k]: v } }))
                }}
                onReset={(ks) => {
                  setShowOriginal(false)
                  mutate(loaded.path, (e) => ({ ...e, global: { ...e.global, ...Object.fromEntries(ks.map((k) => [k, 0])) } }))
                }}
              />
            </div>
          )}
        </aside>
      </div>

      {showProjects && (
        <ProjectsDialog
          projects={projects}
          activeId={project?.id ?? null}
          onOpen={openProject}
          onLocate={locateProject}
          onAdd={addProject}
          onRename={async (p, name) => {
            const list = await api.updateProject(p.id, { name })
            setProjects(list)
            if (project?.id === p.id) setProject(list.find((x) => x.id === p.id) ?? project)
          }}
          onRemove={async (p) => setProjects(await api.removeProject(p.id))}
          onClose={photos.length ? () => setShowProjects(false) : undefined}
        />
      )}
      {showStudio && project && <StudioDialog project={project} onClose={() => setShowStudio(false)} />}
      {showCrop && loaded && edits && loaded.path === showCrop.path && (
        <CropDialog
          url={showCrop.url}
          width={loaded.canvas.width}
          height={loaded.canvas.height}
          initial={edits.geometry}
          onApply={(g) => mutate(showCrop.path, (e) => ({ ...e, geometry: g }))}
          onClose={() => setShowCrop(null)}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
      {notices.length > 0 && (
        <div className="ai-notices" role="status">
          {notices.map((n) => (
            <div key={n.id} className={n.ok ? 'ai-notice' : 'ai-notice failed'}>
              <span className="ai-notice-dot" />
              <span className="ai-notice-text">{n.text}</span>
              <button className="small" onClick={() => openNotice(n)}>
                View
              </button>
              <button className="ai-notice-close" onClick={() => dismissNotice(n.id)} aria-label="Dismiss">
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      {undoToast && !toast && (
        <div className="toast with-action">
          <span>{undoToast}</span>
          {lastPaste && (
            <button className="small" onClick={undoLastPaste} disabled={!!copyBusy}>
              Undo
            </button>
          )}
        </div>
      )}
      {copyBusy && !copyPop && (
        <div className="toast">
          <span className="spinner" /> {copyBusy}
        </div>
      )}
      {showSettings && settings && <SettingsDialog settings={settings} onChange={setSettings} onClose={() => setShowSettings(false)} />}
    </div>
  )
}
