import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { PointEdit } from '@shared/types'
import { maskOutline } from '@shared/maskOps'
import type { ZoomState } from './DetailView'
import { TileCache, type RegionRender } from '../tiles'
import { anchoredCam, clampCam, photoPointAt, photoRect, stepTowards, tilesInView, wheelZoom, type Anchor, type Cam, type Frame } from '../zoomMath'

/** Full-resolution tiles are this many photo pixels square. */
const TILE = 256

/** A new pin being placed: the click, and the selection candidates the model offered. */
export interface DraftState {
  x: number
  y: number
  masking: boolean
  /** Candidate selections, smallest first (once the model has answered). */
  masks?: Float32Array[]
  /** Which candidate is used. */
  pick?: number
  fallback?: boolean
  /** Made by painting with the brush (the mask is final, no model edge snapping). */
  painted?: boolean
  /** Where the prompt box opens (0..1): beside the end of the stroke. */
  ax?: number
  ay?: number
}

/** Editing a pin's selection by hand. */
export type MaskTool = 'add' | 'subtract' | 'brush' | 'erase'

interface Props {
  width: number
  height: number
  rendered: ImageData | null
  original: HTMLCanvasElement | null
  showOriginal: boolean
  pins: PointEdit[]
  selectedId: string | null
  draft: DraftState | null
  /** What the edit affects (with its blend), tinted over the photo. */
  overlayMask: Float32Array | null
  /** The selection itself; its outline is drawn so the edge is easy to judge. */
  outlineMask?: Float32Array | null
  /** Selection editing: clicks add / subtract, drags paint. */
  maskTool?: MaskTool | null
  /** Brush radius as a fraction of the photo's long edge. */
  brushSize?: number
  onBrush?: (phase: 'down' | 'move' | 'up', x: number, y: number) => void
  /** Brush-to-select: drag paints a new selection, a prompt box opens on release. */
  paintSelect?: boolean
  onPaintSelect?: (phase: 'down' | 'move' | 'up', x: number, y: number) => void
  onDraftPick?: (pick: number) => void
  /** Generated layers (full-frame transparent images), drawn over the photo in pin order. */
  genUrls: string[]
  /** Crop outline (four corners in 0-1 photo coordinates); outside it is dimmed. */
  crop?: Array<[number, number]> | null
  onClickImage: (x: number, y: number) => void
  onSelectPin: (id: string) => void
  onSubmitDraft: (text: string) => void
  onCancelDraft: () => void
  /** Full-resolution size of the photo, for 100% zoom and sharp detail. */
  fullW?: number
  fullH?: number
  /** How far the photo is zoomed in. Null (or a null zoom) fits the whole photo. */
  view?: ZoomState | null
  onView?: (v: ZoomState | null) => void
  /** Draws part of the edited photo at full resolution, for sharp detail when zoomed in. */
  renderRegion?: RegionRender
  /** Changes whenever what renderRegion draws changes. */
  renderKey?: string
}

const sameView = (a: ZoomState | null | undefined, b: ZoomState | null | undefined) =>
  (!a || a.zoom == null) && (!b || b.zoom == null) ? true : !!a && !!b && a.zoom === b.zoom && a.cx === b.cx && a.cy === b.cy && !!a.aroundMouse === !!b.aroundMouse

export function Viewer(props: Props) {
  const { width, height, rendered, original, showOriginal, pins, selectedId, draft, overlayMask } = props
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0, vw: 0, vh: 0 })
  const [text, setText] = useState('')

  useLayoutEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const pad = 32
      const cw = el.clientWidth - pad
      const ch = el.clientHeight - pad
      const s = Math.min(cw / width, ch / height)
      // The view's content area (the bottom padding keeps the caption clear).
      const vh = el.clientHeight - (parseFloat(getComputedStyle(el).paddingBottom) || 0)
      setBox({ w: Math.max(1, Math.floor(width * s)), h: Math.max(1, Math.floor(height * s)), vw: el.clientWidth, vh })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [width, height])

  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    if (showOriginal && original) ctx.drawImage(original, 0, 0)
    else if (rendered && rendered.width === width && rendered.height === height) ctx.putImageData(rendered, 0, 0)
    else if (rendered) {
      // Low-res drag proxy: stretch it over the full-size canvas.
      const tmp = document.createElement('canvas')
      tmp.width = rendered.width
      tmp.height = rendered.height
      tmp.getContext('2d')!.putImageData(rendered, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(tmp, 0, 0, width, height)
    }
    else if (original) ctx.drawImage(original, 0, 0)
  }, [rendered, original, showOriginal, width, height])

  const outlineMask = props.outlineMask ?? null
  useEffect(() => {
    const c = overlayRef.current
    if (!c) return
    const ctx = c.getContext('2d')!
    ctx.clearRect(0, 0, c.width, c.height)
    const fill = overlayMask && overlayMask.length === width * height ? overlayMask : null
    const line = outlineMask && outlineMask.length === width * height ? maskOutline(outlineMask, width, height) : null
    if (!fill && !line) return
    const id = ctx.createImageData(width, height)
    // Lightroom-style red tint where the edit applies (stronger where it applies more), and a
    // bright outline on the selection's edge so it can be judged against the photo.
    // Outline thickness scales with the canvas so it stays visible when the photo is shown small.
    const thick = Math.max(1, Math.round(Math.max(width, height) / 900))
    for (let i = 0; i < width * height; i++) {
      const a = fill ? fill[i] : 0
      id.data[i * 4] = 255
      id.data[i * 4 + 1] = 40
      id.data[i * 4 + 2] = 70
      id.data[i * 4 + 3] = Math.round(a * 125)
    }
    if (line) {
      for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) {
          if (!line[y * width + x]) continue
          for (let dy = 0; dy < thick; dy++)
            for (let dx = 0; dx < thick; dx++) {
              const xx = Math.min(width - 1, x + dx)
              const yy = Math.min(height - 1, y + dy)
              const o = (yy * width + xx) * 4
              // Alternate white / dark so the edge shows on light and dark photos alike.
              const dark = ((x + y) >> 3) & 1
              id.data[o] = dark ? 20 : 255
              id.data[o + 1] = dark ? 20 : 255
              id.data[o + 2] = dark ? 20 : 255
              id.data[o + 3] = 230
            }
        }
    }
    ctx.putImageData(id, 0, 0)
  }, [overlayMask, outlineMask, width, height])

  const painting = !!props.paintSelect || props.maskTool === 'brush' || props.maskTool === 'erase'
  const strokeFn = props.paintSelect ? props.onPaintSelect : props.onBrush
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const down = useRef(false)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  // Extending a painted selection moves focus to the photo: give it back to the prompt.
  useEffect(() => {
    if (draft?.painted) promptRef.current?.focus()
  }, [draft?.masks])
  const toPhoto = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, rw: r.width, rh: r.height }
  }

  // ---------- zoom and pan ----------
  // Zooming is part of this view, so every tool keeps working at any zoom. The photo, its edits,
  // pins and selections all sit on one stage that is moved and scaled on the GPU; pins and the
  // prompt box keep their size. Past what the working copy can show, full-resolution tiles
  // sharpen the part in view, centre first. Everything the animation reads lives in refs, so
  // moving never re-renders React.
  const stageRef = useRef<HTMLDivElement>(null)
  const hiRef = useRef<HTMLCanvasElement>(null)
  const zoomTextRef = useRef<HTMLSpanElement>(null)
  const spinnerRef = useRef<HTMLSpanElement>(null)
  const fullW = props.fullW || width
  const fullH = props.fullH || height
  const frame = useRef<Frame>({ fullW, fullH, w: 0, h: 0 })
  frame.current = { fullW, fullH, w: box.vw, h: box.vh }
  const boxW = useRef(0)
  boxW.current = box.w
  const boxH = useRef(0)
  boxH.current = box.h
  const renderFn = useRef(props.renderRegion)
  renderFn.current = props.renderRegion
  const renderKey = useRef(props.renderKey ?? '')
  renderKey.current = props.renderKey ?? ''
  const onViewRef = useRef(props.onView)
  onViewRef.current = props.onView
  const cur = useRef<Cam | null>(null)
  const target = useRef<Cam | null>(null)
  const targetFit = useRef(true)
  const anchor = useRef<Anchor | null>(null)
  const committed = useRef<ZoomState | null | undefined>(undefined)
  const mouse = useRef<{ fx: number; fy: number } | null>(null)
  const raf = useRef(0)
  const lastT = useRef(0)
  const alive = useRef(true)
  const tiles = useRef<TileCache | null>(null)
  const commitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [zoomed, setZoomed] = useState(false)
  const [panning, setPanning] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const space = useRef(false)
  const pan = useRef<{ x: number; y: number; cam: Cam; moved: boolean; forced: boolean; id: number } | null>(null)
  const suppressClick = useRef(false)

  const dpr = () => Math.min(2, window.devicePixelRatio || 1)
  /** Zoom (screen pixels per full-resolution pixel) at which the photo fits. */
  const zFit = () => (boxW.current ? boxW.current / frame.current.fullW : 1)
  const fitCam = (): Cam => ({ z: zFit(), cx: 0.5, cy: 0.5 })
  const isFitView = (v: ZoomState | null | undefined) => !v || v.zoom == null || v.zoom <= zFit() * 1.001

  const kick = () => {
    if (!raf.current && alive.current) raf.current = requestAnimationFrame(tick)
  }
  const tick = (t: number) => {
    raf.current = 0
    const dt = lastT.current ? Math.min(64, t - lastT.current) : 16
    lastT.current = t
    let moving = false
    if (cur.current && target.current) {
      const s = stepTowards(cur.current, target.current, dt, frame.current, anchor.current)
      cur.current = s.cam
      if (s.done) anchor.current = null
      moving = !s.done
    }
    place()
    const missing = drawDetail()
    pumpTiles()
    if (spinnerRef.current) spinnerRef.current.style.display = missing ? '' : 'none'
    if (zoomTextRef.current && cur.current) zoomTextRef.current.textContent = `${Math.round(cur.current.z * 100)}%`
    if (moving) kick()
    else lastT.current = 0
  }

  /** Move and scale the stage to show the current view. */
  const place = () => {
    const c = cur.current
    const st = stageRef.current
    const f = frame.current
    if (!c || !st || !boxW.current || !f.w) return
    const s = (c.z * f.fullW) / boxW.current
    if (s <= 1.0005) {
      st.style.transform = ''
      st.style.removeProperty('--inv')
      return
    }
    const r = photoRect(c, f)
    st.style.transformOrigin = '0 0'
    st.style.transform = `translate(${r.x - st.offsetLeft}px, ${r.y - st.offsetTop}px) scale(${s})`
    st.style.setProperty('--inv', String(1 / s))
  }

  const workW = useRef(width)
  workW.current = width
  const needsDetail = (c: Cam) => !!renderFn.current && c.z * dpr() > (workW.current / frame.current.fullW) * 1.25

  /** Draw the full-resolution tiles that are ready over the part of the photo in view. */
  const drawDetail = (): boolean => {
    const el = hiRef.current
    const c = cur.current
    const f = frame.current
    const cache = tiles.current
    if (!el || !c || !cache || !f.w || !needsDetail(c)) {
      if (el) el.style.display = 'none'
      return false
    }
    const r = photoRect(c, f)
    const s = (c.z * f.fullW) / boxW.current
    // The part of the photo in view (the whole view, including the strip under the caption), in
    // whole stage pixels: the layer is placed on the unscaled stage, and a fractional position
    // there would be snapped and shift the picture by up to a pixel times the zoom.
    const viewH = wrapRef.current?.clientHeight || f.h
    const L = Math.max(0, Math.floor(-r.x / s))
    const Tp = Math.max(0, Math.floor(-r.y / s))
    const R = Math.min(boxW.current, Math.ceil((f.w - r.x) / s))
    const B = Math.min(boxH.current, Math.ceil((viewH - r.y) / s))
    if (R <= L || B <= Tp) {
      el.style.display = 'none'
      return false
    }
    const d = dpr()
    el.style.display = ''
    el.style.left = `${L}px`
    el.style.top = `${Tp}px`
    el.style.width = `${R - L}px`
    el.style.height = `${B - Tp}px`
    // Screen position of the layer's corner, and its size in device pixels.
    const vx0 = r.x + L * s
    const vy0 = r.y + Tp * s
    const cw = Math.max(1, Math.round((R - L) * s * d))
    const ch = Math.max(1, Math.round((B - Tp) * s * d))
    if (el.width !== cw || el.height !== ch) {
      el.width = cw
      el.height = ch
    }
    const ctx = el.getContext('2d')!
    ctx.clearRect(0, 0, cw, ch)
    // Smooth when gently enlarging; crisp pixels when far past 100%, like Lightroom.
    ctx.imageSmoothingEnabled = c.z * d < 2
    ctx.imageSmoothingQuality = 'high'
    const k = renderKey.current
    const T = cache.size
    let missing = false
    const inView = new Set(tilesInView(c, f, T).map((q) => q.tx * 65536 + q.ty))
    // One ring more than the view, which covers the strip under the caption too.
    for (const { tx, ty } of tilesInView(c, f, T, 1)) {
      const t = cache.get(tx, ty)
      // Only tiles with the current edits: until they're ready the working copy shows through.
      if (t?.key !== k) {
        if (inView.has(tx * 65536 + ty)) missing = true
        continue
      }
      const x0 = Math.round((r.x + tx * T * c.z - vx0) * d)
      const y0 = Math.round((r.y + ty * T * c.z - vy0) * d)
      const x1 = Math.round((r.x + Math.min(f.fullW, (tx + 1) * T) * c.z - vx0) * d)
      const y1 = Math.round((r.y + Math.min(f.fullH, (ty + 1) * T) * c.z - vy0) * d)
      ctx.drawImage(t.bmp, x0, y0, x1 - x0, y1 - y0)
    }
    return missing
  }

  const pumpTiles = () => {
    const goal = target.current
    const cache = tiles.current
    const render = renderFn.current
    if (!goal || !cache || !render || !needsDetail(goal)) return
    const f = frame.current
    cache.pump([...tilesInView(goal, f, cache.size), ...tilesInView(goal, f, cache.size, 1)], renderKey.current, render, kick)
  }

  const commit = () => {
    clearTimeout(commitTimer.current)
    const t = target.current
    if (!t) return
    const v: ZoomState | null = targetFit.current ? null : { zoom: t.z, cx: t.cx, cy: t.cy }
    committed.current = v
    setZoomed(!targetFit.current)
    onViewRef.current?.(v)
  }
  const commitSoon = () => {
    clearTimeout(commitTimer.current)
    commitTimer.current = setTimeout(commit, 180)
  }
  const goTo = (t: Cam, fit: boolean, a: Anchor | null) => {
    target.current = t
    targetFit.current = fit
    anchor.current = a
    kick()
  }
  /** Zoom by a wheel or pinch step around a spot of the view (fractions 0-1). */
  const zoomAt = (fx: number, fy: number, dy: number) => {
    const c = cur.current
    const t = target.current
    const f = frame.current
    if (!c || !t) return
    const fit = zFit()
    const z = wheelZoom(t.z, dy, fit)
    if (z <= fit * 1.001) return goTo(fitCam(), true, null)
    const a = { fx, fy, ...photoPointAt(c, fx, fy, f) }
    goTo(anchoredCam(z, a, f), false, a)
  }
  /** Where a view from outside (Z, the toolbar, compare) should land. */
  const camFor = (v: ZoomState | null | undefined): { cam: Cam; fit: boolean; a: Anchor | null } => {
    if (isFitView(v)) return { cam: fitCam(), fit: true, a: null }
    const f = frame.current
    const z = v!.zoom!
    const m = mouse.current
    if (v!.aroundMouse && m && cur.current) {
      const a = { ...m, ...photoPointAt(cur.current, m.fx, m.fy, f) }
      return { cam: anchoredCam(z, a, f), fit: false, a }
    }
    return { cam: clampCam({ z, cx: v!.cx, cy: v!.cy }, f), fit: false, a: null }
  }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      cancelAnimationFrame(raf.current)
      raf.current = 0
      clearTimeout(commitTimer.current)
    }
  }, [])

  // One tile cache per photo size; tiles carry the edits they were made with.
  useEffect(() => {
    tiles.current = new TileCache(fullW, fullH, TILE)
    kick()
    return () => {
      tiles.current?.dispose()
      tiles.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullW, fullH])

  // A new size (window, panels, another photo): keep a fitted view fitted, the rest on the photo.
  useEffect(() => {
    if (!box.w || !box.vw) return
    const f = frame.current
    if (!cur.current || !target.current) {
      const { cam, fit } = camFor(props.view)
      cur.current = cam
      target.current = cam
      targetFit.current = fit
      committed.current = props.view
      setZoomed(!fit)
    } else if (targetFit.current) {
      target.current = fitCam()
      if (!anchor.current) cur.current = target.current
    } else {
      target.current = anchor.current ? anchoredCam(Math.max(zFit(), target.current.z), anchor.current, f) : clampCam({ ...target.current, z: Math.max(zFit(), target.current.z) }, f)
      cur.current = clampCam({ ...cur.current, z: Math.max(zFit(), cur.current.z) }, f)
    }
    place()
    kick()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.w, box.h, box.vw, box.vh, fullW, fullH])

  // The view changed from outside (Z, the toolbar, compare): glide there.
  useEffect(() => {
    if (sameView(committed.current, props.view)) return
    committed.current = props.view
    if (!box.w || !box.vw) return
    const { cam, fit, a } = camFor(props.view)
    setZoomed(!fit)
    goTo(cam, fit, a)
    // Report where it actually landed, so the next Z toggles from there.
    if (props.view?.aroundMouse) commit()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.view?.zoom, props.view?.cx, props.view?.cy, props.view?.aroundMouse])

  // New edits: sharpen again with them.
  useEffect(() => {
    tiles.current?.poke()
    kick()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.renderKey])

  // Wheel: a native listener so Ctrl+wheel and touchpad pinches zoom the photo, not the window,
  // and so two-finger scrolling (or the plain wheel) moves around a zoomed-in photo.
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const c = cur.current
      const t = target.current
      const f = frame.current
      if (!c || !t || !f.w) return
      const zoomKey = e.ctrlKey || e.metaKey
      if (!zoomKey && targetFit.current) return
      // The prompt box scrolls its own text.
      if (!zoomKey && (e.target as HTMLElement).closest?.('.draft-box')) return
      e.preventDefault()
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? f.h : 1
      if (!zoomKey) {
        const base = anchor.current ? c : t
        goTo(clampCam({ z: t.z, cx: base.cx + (e.deltaX * unit) / (t.z * f.fullW), cy: base.cy + (e.deltaY * unit) / (t.z * f.fullH) }, f), false, null)
      } else {
        const r = el.getBoundingClientRect()
        zoomAt((e.clientX - r.left) / f.w, (e.clientY - r.top) / f.h, e.deltaY * unit)
      }
      commitSoon()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Hold Space to move around with the mouse while a brush is active, like Photoshop and Lightroom.
  useEffect(() => {
    const typing = (e: globalThis.KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)
    }
    const down = (e: globalThis.KeyboardEvent) => {
      if (e.code !== 'Space' || typing(e) || targetFit.current) return
      e.preventDefault()
      if (!space.current) {
        space.current = true
        setSpaceHeld(true)
      }
    }
    const up = (e: globalThis.KeyboardEvent) => {
      if (e.code !== 'Space' || !space.current) return
      space.current = false
      setSpaceHeld(false)
    }
    const blur = () => {
      space.current = false
      setSpaceHeld(false)
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [])

  // Moving around a zoomed-in photo: drag with Space held or the middle button (any tool), or just
  // drag when no brush is active. A click without moving still edits where it lands.
  const onPanDown = (e: React.PointerEvent<HTMLDivElement>) => {
    suppressClick.current = false
    if (!cur.current || targetFit.current) return
    const forced = space.current || e.button === 1
    const onUi = !!(e.target as HTMLElement).closest('.pin, .draft-box')
    if (!forced && (e.button !== 0 || painting || onUi)) return
    if (forced) {
      e.stopPropagation()
      e.preventDefault()
      wrapRef.current?.setPointerCapture(e.pointerId)
      setPanning(true)
    }
    pan.current = { x: e.clientX, y: e.clientY, cam: { ...cur.current }, moved: forced, forced, id: e.pointerId }
  }
  const onPanMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = pan.current
    if (!g || e.pointerId !== g.id) return
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    if (!g.moved) {
      if (Math.hypot(dx, dy) < 4) return
      g.moved = true
      wrapRef.current?.setPointerCapture(e.pointerId)
      setPanning(true)
    }
    e.stopPropagation()
    const f = frame.current
    // The photo follows the mouse exactly: no easing while it's held.
    const c = clampCam({ z: g.cam.z, cx: g.cam.cx - dx / (g.cam.z * f.fullW), cy: g.cam.cy - dy / (g.cam.z * f.fullH) }, f)
    cur.current = c
    goTo(c, false, null)
  }
  const onPanUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const g = pan.current
    if (!g || e.pointerId !== g.id) return
    pan.current = null
    if (!g.moved) return
    e.stopPropagation()
    suppressClick.current = true
    setPanning(false)
    commit()
  }

  // A new draft starts with an empty box; extending a painted selection keeps what was typed.
  const draftKey = draft ? (draft.painted ? 'painted' : `${draft.x},${draft.y}`) : ''
  useEffect(() => {
    setText('')
  }, [draftKey])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (painting) return
    // The end of a drag that moved the photo isn't a click on it.
    if (suppressClick.current) {
      suppressClick.current = false
      return
    }
    const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = (e.clientY - r.top) / r.height
    if (x < 0 || y < 0 || x > 1 || y > 1) return
    props.onClickImage(x, y)
  }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (text.trim()) props.onSubmitDraft(text.trim())
    } else if (e.key === 'Escape') props.onCancelDraft()
  }

  return (
    <div
      className={['viewer', zoomed ? 'zoomed' : '', zoomed && spaceHeld ? 'space-pan' : '', panning ? 'panning' : ''].join(' ')}
      ref={wrapRef}
      onPointerDownCapture={onPanDown}
      onPointerMoveCapture={onPanMove}
      onPointerUpCapture={onPanUp}
      onPointerCancelCapture={onPanUp}
      onPointerMove={(e) => {
        const r = wrapRef.current!.getBoundingClientRect()
        mouse.current = { fx: (e.clientX - r.left) / (box.vw || r.width), fy: (e.clientY - r.top) / (box.vh || r.height) }
      }}
      onPointerLeave={() => (mouse.current = null)}
    >
      <div
        ref={stageRef}
        className={['stage', props.paintSelect ? 'mask-brush paint-select' : props.maskTool ? `mask-${props.maskTool}` : ''].join(' ')}
        style={{ width: box.w, height: box.h }}
        onClick={handleClick}
        onPointerDown={(e) => {
          if (!painting || e.button !== 0) return
          // Pins and the prompt box are clicked, not painted over.
          if ((e.target as HTMLElement).closest('.pin, .draft-box')) return
          const p = toPhoto(e)
          down.current = true
          ;(e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId)
          strokeFn?.('down', p.x, p.y)
        }}
        onPointerMove={(e) => {
          if (!painting) return
          const p = toPhoto(e)
          setCursor({ x: p.x, y: p.y })
          if (down.current) strokeFn?.('move', p.x, p.y)
        }}
        onPointerUp={(e) => {
          if (!painting || !down.current) return
          down.current = false
          const p = toPhoto(e)
          strokeFn?.('up', p.x, p.y)
        }}
        onPointerLeave={() => setCursor(null)}
      >
        <canvas ref={canvasRef} width={width} height={height} className="photo-canvas" />
        {!showOriginal && props.genUrls.map((u) => <img key={u} src={u} className="gen-layer" alt="" draggable={false} />)}
        <canvas ref={hiRef} className="hires-layer" style={{ display: 'none' }} />
        <canvas ref={overlayRef} width={width} height={height} className="overlay-canvas" />
        {painting && cursor && (
          <div
            className={`brush-cursor ${props.paintSelect ? 'brush' : props.maskTool}`}
            style={{
              left: `${cursor.x * 100}%`,
              top: `${cursor.y * 100}%`,
              width: `${((props.brushSize ?? 0.03) * 2 * Math.max(width, height) * box.w) / width}px`,
              height: `${((props.brushSize ?? 0.03) * 2 * Math.max(width, height) * box.w) / width}px`
            }}
          />
        )}
        {props.crop && !showOriginal && (
          <svg className="crop-shade" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden>
            <path
              fillRule="evenodd"
              d={`M0 0H1V1H0Z M${props.crop.map(([x, y]) => `${x} ${y}`).join(' L')} Z`}
              fill="rgba(0,0,0,0.62)"
            />
            <polygon points={props.crop.map(([x, y]) => `${x},${y}`).join(' ')} fill="none" stroke="rgba(255,255,255,0.7)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          </svg>
        )}
        {pins.map((p, i) => (
          <button
            key={p.id}
            className={[
              'pin',
              p.id === selectedId ? 'selected' : '',
              p.status === 'thinking' ? 'thinking' : '',
              p.status === 'error' ? 'error' : '',
              p.enabled ? '' : 'disabled'
            ].join(' ')}
            style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
            onClick={(e) => {
              e.stopPropagation()
              props.onSelectPin(p.id)
            }}
            title={p.thread[0]?.text}
          >
            {i + 1}
          </button>
        ))}
        {draft && (
          <>
            <div className="pin draft" style={{ left: `${draft.x * 100}%`, top: `${draft.y * 100}%` }}>
              +
            </div>
            <div
              className={`draft-box ${(draft.ax ?? draft.x) > 0.6 ? 'left' : ''} ${(draft.ay ?? draft.y) > 0.7 ? 'up' : ''}`}
              style={{ left: `${(draft.ax ?? draft.x) * 100}%`, top: `${(draft.ay ?? draft.y) * 100}%` }}
              onClick={(e) => e.stopPropagation()}
            >
              <textarea
                ref={promptRef}
                autoFocus
                placeholder={draft.painted ? 'What should change in the painted area? e.g. “warmer and brighter” or “make the dress red”' : 'What should change here? e.g. “sky is too bright, bring back the clouds”'}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={onKey}
                rows={3}
              />
              {!draft.masking && draft.masks && draft.masks.length > 1 && (
                <div className="draft-select" title="The red area is what this edit will change. Step through the model's other guesses.">
                  <span>Selection</span>
                  <button className="ghost small" disabled={(draft.pick ?? 0) <= 0} onClick={() => props.onDraftPick?.((draft.pick ?? 0) - 1)}>
                    Smaller
                  </button>
                  <button
                    className="ghost small"
                    disabled={(draft.pick ?? 0) >= draft.masks.length - 1}
                    onClick={() => props.onDraftPick?.((draft.pick ?? 0) + 1)}
                  >
                    Bigger
                  </button>
                </div>
              )}
              <div className="draft-actions">
                <span className="hint">{draft.masking ? 'Selecting…' : draft.fallback ? 'No object found: soft circle' : draft.painted ? 'Keep painting to add more · Enter to apply' : 'Enter to apply'}</span>
                <button className="ghost" onClick={props.onCancelDraft}>
                  Cancel
                </button>
                <button className="primary" disabled={!text.trim()} onClick={() => props.onSubmitDraft(text.trim())}>
                  Apply
                </button>
              </div>
            </div>
          </>
        )}
      </div>
      <div className="detail-zoom viewer-zoom" style={{ display: zoomed ? '' : 'none' }}>
        <span ref={spinnerRef} className="spinner" style={{ display: 'none' }} />
        <span ref={zoomTextRef} />
      </div>
    </div>
  )
}
