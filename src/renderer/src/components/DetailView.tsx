import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import {
  MAX_ZOOM,
  anchoredCam,
  clampCam,
  fitZoom,
  photoPointAt,
  photoRect,
  stepTowards,
  tilesInView,
  wheelZoom,
  type Anchor,
  type Cam,
  type Frame
} from '../zoomMath'

export interface ZoomState {
  /** Screen pixels per photo pixel (1 = 100%), or null to fit the photo in the view. */
  zoom: number | null
  /** Centre of the view in 0-1 photo coordinates. */
  cx: number
  cy: number
  /** Zoom in around the mouse (when it's over the photo) rather than around (cx, cy). */
  aroundMouse?: boolean
}

interface Props {
  /** Full-resolution size of the photo. */
  fullW: number
  fullH: number
  view: ZoomState
  onView: (v: ZoomState) => void
  /** Draw the region (0-1 coordinates) at the given size. Null while the photo isn't ready. */
  render: (u0: number, v0: number, u1: number, v1: number, w: number, h: number) => Promise<ImageData | null>
  /** Changes whenever the photo's edits change, so the view redraws. */
  renderKey: string
  /** A ready, smaller picture of the whole photo, shown the instant the view opens. */
  placeholder?: ImageData | null
  /** Ease in from the fitted photo when the view first opens. */
  animateIn?: boolean
  /** A pinch or Ctrl+wheel that opened this view: carry it on from the fitted photo, around that spot. */
  startGesture?: { fx: number; fy: number; deltaY: number } | null
  /** Pinching out further when the photo already fits (used to go back to editing). */
  onPinchOutAtFit?: () => void
  label?: ReactNode
  active?: boolean
  onActivate?: () => void
}

/** Full-resolution tiles are this many photo pixels square. Small enough to draw within a frame. */
const TILE = 256
/** Extra photo pixels rendered around each tile so sharpening has no seams. */
const PAD = 4

interface Bitmap {
  bmp: ImageBitmap
  key: string
}

/**
 * A photo you can zoom (to 100% and beyond) and pan, like Lightroom: moving is a GPU redraw of
 * pictures already made, so it keeps up with the mouse. A whole-photo picture at screen size
 * shows at once; full-resolution tiles then sharpen the part in view, centre first, and the
 * tiles around it are made ahead so panning stays sharp.
 */
export function DetailView({ fullW, fullH, view, onView, render, renderKey, placeholder, animateIn, startGesture, onPinchOutAtFit, label, active, onActivate }: Props) {
  const wrap = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const zoomText = useRef<HTMLSpanElement>(null)
  const spinner = useRef<HTMLSpanElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [zoomedIn, setZoomedIn] = useState(view.zoom != null)
  const [dragging, setDragging] = useState(false)

  // Everything the animation loop reads lives in refs, so moving never re-renders React.
  const frame = useRef<Frame>({ fullW, fullH, w: 0, h: 0 })
  frame.current = { fullW, fullH, w: size.w, h: size.h }
  const renderFn = useRef(render)
  renderFn.current = render
  const key = useRef(renderKey)
  key.current = renderKey
  const cur = useRef<Cam | null>(null)
  const target = useRef<Cam | null>(null)
  const targetFit = useRef(view.zoom == null)
  const anchor = useRef<Anchor | null>(null)
  const committed = useRef<ZoomState | null>(null)
  const base = useRef<(Bitmap & { w: number }) | null>(null)
  const ph = useRef<ImageBitmap | null>(null)
  const tiles = useRef(new Map<number, Bitmap>())
  const busy = useRef(false)
  const retryAt = useRef(0)
  const raf = useRef(0)
  const lastT = useRef(0)
  const drag = useRef<{ x: number; y: number; cam: Cam; moved: boolean } | null>(null)
  const commitTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const alive = useRef(true)

  const dpr = () => Math.min(2, window.devicePixelRatio || 1)
  const fitCam = (): Cam => ({ z: fitZoom(frame.current), cx: 0.5, cy: 0.5 })
  const camFor = (v: ZoomState): Cam => (v.zoom == null ? fitCam() : clampCam({ z: v.zoom, cx: v.cx, cy: v.cy }, frame.current))
  /** Scale (device pixels per photo pixel) of the whole-photo picture. */
  const baseScale = () => Math.min(1, fitZoom(frame.current) * dpr())
  const needsTiles = (c: Cam) => c.z * dpr() > baseScale() * 1.25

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
    draw()
    pump()
    if (moving) kick()
    else lastT.current = 0
  }

  const draw = () => {
    const el = canvas.current
    const c = cur.current
    const f = frame.current
    if (!el || !c || !f.w || !f.h) return
    const d = dpr()
    const cw = Math.round(f.w * d)
    const ch = Math.round(f.h * d)
    if (el.width !== cw || el.height !== ch) {
      el.width = cw
      el.height = ch
    }
    const ctx = el.getContext('2d', { alpha: false })!
    ctx.fillStyle = '#111'
    ctx.fillRect(0, 0, cw, ch)
    const r = photoRect(c, f)
    // Smooth when shrinking or gently enlarging; crisp pixels when far past 100%, like Lightroom.
    ctx.imageSmoothingEnabled = c.z * d < 2
    ctx.imageSmoothingQuality = 'high'
    const k = key.current
    const b = base.current
    const fresh = b?.key === k
    const under = fresh ? b!.bmp : ph.current ?? b?.bmp
    if (under) ctx.drawImage(under, r.x * d, r.y * d, r.w * d, r.h * d)
    let missing = false
    if (needsTiles(c)) {
      const s = c.z * d
      for (const { tx, ty } of tilesInView(c, f, TILE)) {
        const tile = tiles.current.get(tx * 65536 + ty)
        if (tile?.key !== k) missing = true
        // Old tiles still beat a blurry picture, unless the blurry one already shows the new edits.
        if (!tile || (tile.key !== k && fresh)) continue
        const x0 = Math.round(r.x * d + tx * TILE * s)
        const y0 = Math.round(r.y * d + ty * TILE * s)
        const x1 = Math.round(r.x * d + Math.min(fullW, (tx + 1) * TILE) * s)
        const y1 = Math.round(r.y * d + Math.min(fullH, (ty + 1) * TILE) * s)
        ctx.drawImage(tile.bmp, x0, y0, x1 - x0, y1 - y0)
      }
    } else if (!fresh) missing = true
    if (zoomText.current) zoomText.current.textContent = `${Math.round(c.z * 100)}%`
    if (spinner.current) spinner.current.style.display = missing ? '' : 'none'
  }

  /** Start the next piece of rendering, most useful first. One at a time, so the screen keeps up. */
  const pump = () => {
    if (busy.current || !cur.current || !target.current || !frame.current.w) return
    if (Date.now() < retryAt.current) return
    const k = key.current
    const f = frame.current
    const wantW = Math.max(1, Math.round(f.fullW * baseScale()))
    const baseOk = base.current?.key === k && base.current.w >= wantW * 0.9
    const goal = target.current
    const job = (): (() => Promise<boolean>) | null => {
      if (!baseOk && !needsTiles(goal)) return () => makeBase(k, wantW)
      if (needsTiles(goal)) {
        for (const t of tilesInView(goal, f, TILE)) if (tiles.current.get(t.tx * 65536 + t.ty)?.key !== k) return () => makeTile(t.tx, t.ty, k)
      }
      if (!baseOk) return () => makeBase(k, wantW)
      if (needsTiles(goal)) {
        for (const t of tilesInView(goal, f, TILE, 2)) if (tiles.current.get(t.tx * 65536 + t.ty)?.key !== k) return () => makeTile(t.tx, t.ty, k)
      }
      return null
    }
    const next = job()
    if (!next) return
    busy.current = true
    next()
      .then((ok) => {
        // The photo isn't ready yet: try again shortly rather than spin.
        if (!ok) retryAt.current = Date.now() + 250
      })
      .catch(() => {
        retryAt.current = Date.now() + 1000
      })
      .finally(() => {
        busy.current = false
        if (!alive.current) return
        if (retryAt.current > Date.now()) setTimeout(kick, retryAt.current - Date.now())
        kick()
      })
  }

  const makeBase = async (k: string, w: number): Promise<boolean> => {
    const h = Math.max(1, Math.round((w * fullH) / fullW))
    const img = await renderFn.current(0, 0, 1, 1, w, h)
    if (!img || !alive.current) return false
    const bmp = await createImageBitmap(img)
    if (!alive.current) return (bmp.close(), true)
    base.current?.bmp.close()
    base.current = { bmp, key: k, w }
    return true
  }

  const makeTile = async (tx: number, ty: number, k: string): Promise<boolean> => {
    const x0 = tx * TILE
    const y0 = ty * TILE
    const x1 = Math.min(fullW, x0 + TILE)
    const y1 = Math.min(fullH, y0 + TILE)
    const px0 = Math.max(0, x0 - PAD)
    const py0 = Math.max(0, y0 - PAD)
    const px1 = Math.min(fullW, x1 + PAD)
    const py1 = Math.min(fullH, y1 + PAD)
    const img = await renderFn.current(px0 / fullW, py0 / fullH, px1 / fullW, py1 / fullH, px1 - px0, py1 - py0)
    if (!img || !alive.current) return false
    const bmp = await createImageBitmap(img, x0 - px0, y0 - py0, x1 - x0, y1 - y0)
    if (!alive.current) return (bmp.close(), true)
    const id = tx * 65536 + ty
    tiles.current.get(id)?.bmp.close()
    tiles.current.set(id, { bmp, key: k })
    return true
  }

  const commit = () => {
    clearTimeout(commitTimer.current)
    const t = target.current
    if (!t) return
    const v: ZoomState = targetFit.current ? { zoom: null, cx: 0.5, cy: 0.5 } : { zoom: t.z, cx: t.cx, cy: t.cy }
    committed.current = v
    setZoomedIn(!targetFit.current)
    onView(v)
  }
  const commitSoon = () => {
    clearTimeout(commitTimer.current)
    commitTimer.current = setTimeout(commit, 180)
  }

  /** Zoom by a wheel or pinch step, keeping the photo point under (fx, fy) of the view in place. */
  const zoomAt = (fx: number, fy: number, dy: number) => {
    const c = cur.current
    const t = target.current
    const f = frame.current
    if (!c || !t) return
    const fit = fitZoom(f)
    const z = wheelZoom(t.z, dy, fit)
    const p = photoPointAt(c, fx, fy, f)
    const isFit = z <= fit * 1.001
    goTo(isFit ? fitCam() : anchoredCam(z, { fx, fy, ...p }, f), isFit, isFit ? null : { fx, fy, ...p })
  }

  const onPinchOutRef = useRef(onPinchOutAtFit)
  onPinchOutRef.current = onPinchOutAtFit

  const goTo = (t: Cam, fit: boolean, a: Anchor | null) => {
    target.current = t
    targetFit.current = fit
    anchor.current = a
    kick()
  }

  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      cancelAnimationFrame(raf.current)
      raf.current = 0
      clearTimeout(commitTimer.current)
      base.current?.bmp.close()
      base.current = null
      ph.current?.close()
      ph.current = null
      for (const t of tiles.current.values()) t.bmp.close()
      tiles.current.clear()
    }
  }, [])

  // A new size (window, panels, first layout): keep a fitted view fitted, and the rest on the photo.
  useEffect(() => {
    if (!size.w || !size.h || !fullW) return
    if (!cur.current || !target.current) {
      const t = camFor(view)
      target.current = t
      targetFit.current = view.zoom == null
      cur.current = animateIn && view.zoom != null ? fitCam() : t
      if (startGesture && view.zoom == null) {
        zoomAt(startGesture.fx, startGesture.fy, startGesture.deltaY)
        commitSoon()
      }
    } else {
      if (targetFit.current) target.current = fitCam()
      // Mid-zoom around a point: aim for where that point now lands, so the glide still finishes.
      else if (anchor.current) target.current = anchoredCam(target.current.z, anchor.current, frame.current)
      else target.current = clampCam(target.current, frame.current)
      const wasFit = Math.abs(cur.current.z - target.current.z) < 1e-9 || targetFit.current
      cur.current = wasFit && !anchor.current ? target.current : clampCam(cur.current, frame.current)
    }
    draw()
    kick()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size.w, size.h, fullW, fullH])

  // The view changed from outside (Z, another compared photo): glide there.
  useEffect(() => {
    const c = committed.current
    if (c && c.zoom === view.zoom && c.cx === view.cx && c.cy === view.cy) return
    committed.current = view
    setZoomedIn(view.zoom != null)
    if (!frame.current.w) return
    goTo(camFor(view), view.zoom == null, null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.zoom, view.cx, view.cy])

  // New edits: redraw (pictures with the old edits stay up until the new ones are ready).
  useEffect(() => {
    retryAt.current = 0
    kick()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renderKey])

  useEffect(() => {
    let cancelled = false
    if (!placeholder) {
      ph.current?.close()
      ph.current = null
      return
    }
    createImageBitmap(placeholder)
      .then((bmp) => {
        if (cancelled || !alive.current) return bmp.close()
        ph.current?.close()
        ph.current = bmp
        kick()
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeholder])

  // Wheel: a native listener so Ctrl+wheel and trackpad pinch zoom the photo, not the window.
  useEffect(() => {
    const el = wrap.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      const c = cur.current
      const t = target.current
      const f = frame.current
      if (!c || !t || !f.w) return
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? f.h : 1
      const dx = e.deltaX * unit
      const dy = e.deltaY * unit
      const zoomKey = e.ctrlKey || e.metaKey
      if (!zoomKey && targetFit.current) return
      e.preventDefault()
      if (!zoomKey) {
        // Plain wheel (or two-finger scroll) pans when zoomed in.
        const base = anchor.current ? c : t
        goTo(clampCam({ z: t.z, cx: base.cx + dx / (t.z * f.fullW), cy: base.cy + dy / (t.z * f.fullH) }, f), false, null)
        commitSoon()
        return
      }
      const r = el.getBoundingClientRect()
      if (dy > 0 && targetFit.current && Math.abs(c.z - t.z) < 1e-6) {
        onPinchOutRef.current?.()
        return
      }
      zoomAt((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, dy)
      commitSoon()
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onDown = (e: RPointerEvent) => {
    if (e.button !== 0 || !cur.current) return
    onActivate?.()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, y: e.clientY, cam: { ...cur.current }, moved: false }
  }
  const onMove = (e: RPointerEvent) => {
    const g = drag.current
    if (!g) return
    const dx = e.clientX - g.x
    const dy = e.clientY - g.y
    if (!g.moved && Math.hypot(dx, dy) < 3) return
    if (targetFit.current) return
    if (!g.moved) {
      g.moved = true
      setDragging(true)
    }
    const f = frame.current
    // The photo follows the mouse exactly: no easing while it's held.
    const c = clampCam({ z: g.cam.z, cx: g.cam.cx - dx / (g.cam.z * f.fullW), cy: g.cam.cy - dy / (g.cam.z * f.fullH) }, f)
    cur.current = c
    goTo(c, false, null)
  }
  const onUp = (e: RPointerEvent) => {
    const g = drag.current
    drag.current = null
    if (!g) return
    if (g.moved) {
      setDragging(false)
      commit()
      return
    }
    const c = cur.current
    if (!c) return
    // A click zooms to 100% around that spot (it stays under the mouse), or back out to fit.
    const r = wrap.current!.getBoundingClientRect()
    const fx = (e.clientX - r.left) / r.width
    const fy = (e.clientY - r.top) / r.height
    const f = frame.current
    if (!targetFit.current) goTo(fitCam(), true, null)
    else {
      const fit = fitZoom(f)
      const z = fit < 1 ? 1 : Math.min(MAX_ZOOM, fit * 2)
      const a = { fx, fy, ...photoPointAt(c, fx, fy, f) }
      goTo(anchoredCam(z, a, f), false, a)
    }
    commit()
  }

  return (
    <div
      ref={wrap}
      className={['detail-view', zoomedIn ? 'zoomed' : '', active ? 'active' : '', dragging ? 'dragging' : ''].join(' ')}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => {
        if (drag.current?.moved) commit()
        drag.current = null
        setDragging(false)
      }}
    >
      <canvas ref={canvas} className="detail-canvas" />
      {label && <div className="detail-label">{label}</div>}
      <div className="detail-zoom">
        <span ref={spinner} className="spinner" style={{ display: 'none' }} />
        <span ref={zoomText} />
      </div>
    </div>
  )
}
